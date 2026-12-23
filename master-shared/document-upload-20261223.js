// Local-only PDF preparation. Preserve signed originals and keep selection identity on retries.
(() => {
  const target=100*1024, limit=3*1024*1024;
  let loading, selection;
  function library() {
    if(window.PDFLib)return Promise.resolve(window.PDFLib);
    if(!loading)loading=new Promise((resolve,reject)=>{
      const tag=document.createElement('script');
      tag.src='../purchase-live/pdf-lib-1.17.1.min.js';
      tag.onload=()=>window.PDFLib?resolve(window.PDFLib):reject(Error('PDF preparation unavailable'));
      tag.onerror=()=>reject(Error('PDF preparation unavailable'));
      document.head.append(tag);
    }).catch(e=>{loading=null;throw e});
    return loading;
  }
  async function pixels(stream,filter,width,height,channels) {
    if(filter==='/DCTDecode'){
      const bitmap=await createImageBitmap(new Blob([stream.contents],{type:'image/jpeg'}),{imageOrientation:'none'});
      if(bitmap.width===width&&bitmap.height===height)return bitmap;
      bitmap.close();return;
    }
    // Bound decoded size before using a raw RGB or greyscale scan.
    if(filter!=='/FlateDecode'||!window.DecompressionStream)return;
    const raw=new Uint8Array(width*height*channels);
    const reader=new Blob([stream.contents]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    let pos=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(pos+value.length>raw.length){await reader.cancel();return;}
      raw.set(value,pos);pos+=value.length;
    }
    if(pos!==raw.length)return;
    const image=new ImageData(width,height);
    for(let i=0,j=0;i<raw.length;i+=channels,j+=4){
      image.data[j]=raw[i];image.data[j+1]=raw[i+(channels===3?1:0)];
      image.data[j+2]=raw[i+channels-1];image.data[j+3]=255;
    }
    return createImageBitmap(image);
  }
  async function optimise(stream,lib,budget) {
    const key=k=>lib.PDFName.of(k),value=k=>String(stream.dict.get(key(k)));
    if(value('Subtype')!=='/Image'||value('BitsPerComponent')!=='8'||stream.contents.length<32000||
       ['Mask','SMask','DecodeParms','Decode','ImageMask','Alternates'].some(k=>stream.dict.has(key(k))))return;
    const width=Number(value('Width')),height=Number(value('Height')),space=value('ColorSpace');
    if(!['/DeviceRGB','/DeviceGray'].includes(space)||!(width>0&&height>0&&width*height<=8000000))return;
    const bitmap=await pixels(stream,value('Filter'),width,height,space==='/DeviceGray'?1:3);
    if(!bitmap)return;
    const canvas=document.createElement('canvas');
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    try{
      ctx.drawImage(bitmap,0,0);
      const source=ctx.getImageData(0,0,width,height).data;
      let best;
      for(const quality of [0.93,0.87,0.81,0.76,0.72]){
        ctx.drawImage(bitmap,0,0);
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
        if(!blob||blob.size>=(best?.size||stream.contents.length))continue;
        const check=await createImageBitmap(blob);
        ctx.drawImage(check,0,0);check.close();
        const result=ctx.getImageData(0,0,width,height).data;
        let err=0,ink=0,outliers=0;
        for(let i=0;i<source.length;i+=4){
          const diff=Math.abs(0.299*(source[i]-result[i])+0.587*(source[i+1]-result[i+1])+0.114*(source[i+2]-result[i+2]));
          if(diff>48)outliers++;
          if(Math.min(source[i],source[i+1],source[i+2])<220){ink++;err+=diff*diff;}
        }
        if(err>ink*42||outliers>ink*0.0002)break;
        best=blob;
        if(blob.size<=budget*1.08)break;
      }
      if(!best)return;
      const dict=stream.dict.clone();
      dict.set(key('Filter'),key('DCTDecode'));
      dict.set(key('ColorSpace'),key('DeviceRGB'));
      return lib.PDFRawStream.of(dict,new Uint8Array(await best.arrayBuffer()));
    }finally{bitmap.close();canvas.width=canvas.height=1;}
  }
  async function compact(original) {
    if(original.size<=target)return original;
    const data=new Uint8Array(await original.arrayBuffer());
    if(/\/ByteRange\b|\/Sig\b|\/DocMDP\b|\/Encrypt\b/.test(new TextDecoder('latin1').decode(data)))return original;
    const lib=await library();
    const pdf=await lib.PDFDocument.load(data,{updateMetadata:false,throwOnInvalidObject:true});
    const key=lib.PDFName.of;
    if(pdf.catalog.has(key('AcroForm'))||pdf.catalog.has(key('Perms')))return original;
    const objects=pdf.context.enumerateIndirectObjects();
    if(objects.some(([,obj])=>obj instanceof lib.PDFDict&&(obj.has(key('ByteRange'))||String(obj.get(key('Type')))==='/Sig')))return original;
    const images=objects.filter(([,obj])=>obj instanceof lib.PDFRawStream&&String(obj.dict.get(key('Subtype')))==='/Image');
    if(!images.length||images.length>24)return original;
    let changed=false;
    for(const [ref,img] of images){
      const next=await optimise(img,lib,target/images.length);
      if(next){pdf.context.assign(ref,next);changed=true;}
    }
    if(!changed)return original;
    const bytes=await pdf.save({updateFieldAppearances:false});
    if(bytes.length>=original.size)return original;
    const check=await lib.PDFDocument.load(bytes,{updateMetadata:false,throwOnInvalidObject:true});
    if(check.getPageCount()!==pdf.getPageCount())return original;
    return new Blob([bytes],{type:'application/pdf'});
  }
  const encoder = new TextEncoder();

  function imagePdf(bytes, width, height) {
    const scale = Math.min(595 / width, 842 / height, 1);
    const pageWidth = (width * scale).toFixed(3);
    const pageHeight = (height * scale).toFixed(3);
    const drawing = 'q '+pageWidth+' 0 0 '+pageHeight+' 0 0 cm /Image Do Q\n';
    const parts = [encoder.encode('%PDF-1.4\n')];
    const offsets = [0];
    let length = parts[0].length;
    function append(value) {
      const data = typeof value === 'string' ? encoder.encode(value) : value;
      parts.push(data);
      length += data.length;
    }
    function object(number, ...pieces) {
      offsets.push(length);
      append(number+' 0 obj\n');
      pieces.forEach(append);
      append('\nendobj\n');
    }
    object(1,'<< /Type /Catalog /Pages 2 0 R >>');
    object(2,'<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    object(3,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+pageWidth+' '+pageHeight+
      '] /Resources << /XObject << /Image 4 0 R >> >> /Contents 5 0 R >>');
    object(4,'<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+bytes.length+' >>\nstream\n',bytes,'\nendstream');
    object(5,'<< /Length '+drawing.length+' >>\nstream\n'+drawing+'endstream');
    const index = length;
    append('xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(pos=>String(pos).padStart(10,'0')+' 00000 n \n').join('')+
      'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+index+'\n%%EOF\n');
    return new Blob(parts,{type:'application/pdf'});
  }


  const types='.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp';
  const pending=new WeakMap(), selections=new WeakMap();
  const sessions=new WeakMap();
  function track(field){
    const dialog=field.closest('dialog');
    if(!dialog)return;
    if(!sessions.has(dialog)){
      const fields=new Set();
      sessions.set(dialog,fields);
      dialog.addEventListener('close',()=>{
        if(dialog.open)return;
        for(const input of fields)clear(input);
        fields.clear();
      });
    }
    sessions.get(dialog).add(field);
  }
  const size=file=>(file.size/1024).toFixed(1)+' KB';
  const maxInput=25*1024*1024;
  function pictureKind(bytes) {
    const text=(i,n)=>String.fromCharCode(...bytes.subarray(i,i+n));
    if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'jpeg';
    if(bytes[0]===137&&text(1,7)==='PNG\r\n\x1a\n')return 'png';
    if(text(0,4)==='RIFF'&&text(8,4)==='WEBP')return 'webp';
    throw Error('Choose a PDF, JPG, PNG or WebP file.');
  }
  async function picture(file,kind) {
    const bytes=new Uint8Array(await file.arrayBuffer());
    const view=new DataView(bytes.buffer);
    if(kind!=='jpeg'){
      for(let p=kind==='png'?8:12;p+8<=bytes.length;){
        const png=kind==='png', i=png?p+4:p, key=String.fromCharCode(...bytes.subarray(i,i+4));
        if(key==='acTL'||key==='ANIM'||key==='ANMF')throw Error('Choose a still image. Animated images cannot be attached.');
        if(key==='IDAT')break;
        const n=view.getUint32(png?p:p+4,!png);
        p+=n+(png?12:8+(n%2));
      }
    }
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/'+kind}),{imageOrientation:'from-image'})
      .catch(()=>{throw Error('Cannot read this image. Select another file.');});
    const canvas=document.createElement('canvas');
    try{
      const scale=Math.min(1,2200/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));
      canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.96));
      if(!jpeg)throw Error('Cannot prepare this image.');
      return imagePdf(new Uint8Array(await jpeg.arrayBuffer()),canvas.width,canvas.height);
    }finally{bitmap.close();canvas.width=canvas.height=1;}
  }
  async function prepare(file) {
    if(!file||file.size<5||file.size>maxInput)throw Error('Choose a PDF or image up to 25 MiB.');
    const head=new Uint8Array(await file.slice(0,12).arrayBuffer());
    const isPdf=String.fromCharCode(...head.slice(0,5))==='%PDF-';
    const original=isPdf?file:await picture(file,pictureKind(head));
    let result=original;
    try{result=await compact(original);}catch{ /* Never force a conversion of a protected or unreadable PDF. */ }
    return {file,original,result,current:result,isPdf};
  }
  function entry(file) {
    if(!file)throw Error('Select a file.');
    if(!pending.has(file))pending.set(file,prepare(file));
    return pending.get(file);
  }
  async function selected(file) {
    const item=await entry(file);
    if(item.current.size>limit)throw Error('Prepared PDF must be 3 MiB or smaller.');
    return item.current;
  }
  function clear(field) {
    const batch=selections.get(field);
    if(!batch)return;
    selections.delete(field);
    sessions.get(field.closest('dialog'))?.delete(field);
    for(const url of batch.urls)URL.revokeObjectURL(url);
    batch.list.replaceChildren();
  }
  function show(field,list,files=Array.from(field.files),max=1){
    clear(field);
    const batch={list,files,urls:new Set(),items:[]};
    selections.set(field,batch);track(field);
    const valid=()=>selections.get(field)===batch;
    list.setAttribute('aria-live','polite');
    list.style.cssText='grid-column:1/-1;min-width:0;max-width:100%;overflow-wrap:anywhere;white-space:normal;font-size:12px;line-height:1.5;text-align:left';
    list.textContent=files.length?'Preparing local preview…':'';
    batch.ready=(async()=>{
      if(files.length>max)throw Error('Select up to '+max+' files.');
      for(const file of files){
        if(!valid())return;
        batch.items.push(await entry(file));
      }
      if(!valid())return;
      list.replaceChildren();
      const warning=document.createElement('div');warning.style.color='#b51624';
      const total=()=>{
        const bytes=batch.items.reduce((n,i)=>n+i.current.size,0);
        warning.textContent=bytes>limit?'Prepared files must total at most 3 MiB. Select fewer or smaller files.':'';
      };
      for(const item of batch.items){
        const line=document.createElement('div'), link=document.createElement('a');
        link.target='_blank';link.rel='noopener';link.style.cssText='color:#1356bc;text-decoration:underline;white-space:normal;overflow-wrap:anywhere';
        let url;
        function update(){
          if(url){URL.revokeObjectURL(url);batch.urls.delete(url);}
          url=URL.createObjectURL(item.current.slice(0,item.current.size,'application/pdf'));
          batch.urls.add(url);link.href=url;
          link.textContent=item.file.name+' · '+size(item.file)+' → '+size(item.current)+' · Preview';
          total();
        }
        update();line.append(link);
        if(item.original!==item.result){
          const label=document.createElement('label'), box=document.createElement('input');
          label.style.cssText='display:flex;align-items:center;gap:6px;font:inherit;cursor:pointer;white-space:normal';
          box.type='checkbox';box.style.cssText='width:16px;height:16px;min-width:16px;margin:0';
          box.checked=item.current===item.original;
          label.append(box,item.isPdf?'Use uncompressed PDF':'Use higher quality PDF');
          box.addEventListener('change',()=>{item.current=box.checked?item.original:item.result;update();});
          line.append(label);
        }
        list.append(line);
      }
      if(batch.items.some(i=>i.original!==i.result||!i.isPdf))list.append('Check the details in Preview before saving.');
      list.append(warning);
    })().catch(error=>{batch.error=error;if(valid())list.textContent=error.message;});
    return batch;
  }
  async function prepared(field) {
    const batch=selections.get(field);
    if(!batch)throw Error('Select the files again.');
    await batch.ready;
    if(selections.get(field)!==batch)throw Error('Selection changed. Check the files.');
    if(batch.error)throw batch.error;
    const result=batch.items.map(i=>i.current);
    if(!result.length||result.reduce((n,file)=>n+file.size,0)>limit)throw Error('Prepared files must total at most 3 MiB. Select fewer or smaller files.');
    return result;
  }
  function bind(field,files,max=1){
    let list=selections.get(field)?.list;
    if(!list){
      list=document.createElement('div');list.className='local-document-preview';
      (field.closest('label')||field).after(list);
    }
    return show(field,list,files,max);
  }
  window.localDocuments={types,selected,show,clear,prepared,bind};
})();
