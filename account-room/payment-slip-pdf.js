// Finance only. Retain text, vector artwork, page geometry and image pixel dimensions.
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
  async function prepare(file) {
    if(file.size<5||file.size>25*1024*1024)throw Error('Select a PDF or JPG file up to 25 MiB.');
    const isPdf=await file.slice(0,5).text()==='%PDF-';
    const original=isPdf?file:await window.prepareSupplierDocument(file);
    let result=original;
    try{result=await compact(original);}catch{ /* Keep the readable original if conversion fails. */ }
    return {original,result};
  }
  const size=f=>(f.size/1024).toFixed(1)+' KB';
  function clear(){
    selection?.urls.forEach(url=>URL.revokeObjectURL(url));selection=null;
  }
  function select(field,list){
    clear();
    const files=Array.from(field.files), batch={field,files,urls:[],items:[]};
    selection=batch;
    const submit=field.closest('dialog')?.querySelector('#settlementSubmit');
    if(submit)submit.disabled=true;
    list.textContent='Preparing local preview…';
    batch.ready=(async()=>{
      if(files.length>6)throw Error('Select up to six files.');
      for(const file of files){
        if(selection!==batch)return;
        batch.items.push(await prepare(file));
      }
      if(selection!==batch)return;
      list.replaceChildren();
      for(const [i,item] of batch.items.entries()){
        const line=document.createElement('div');
        line.style.overflowWrap='anywhere';
        const link=document.createElement('a'),useOriginal=document.createElement('input');
        link.target='_blank';link.rel='noopener';useOriginal.type='checkbox';
        let lastUrl;
        const update=()=>{
          if(lastUrl)URL.revokeObjectURL(lastUrl);
          const current=useOriginal.checked?item.original:item.result;
          item.current=current;
          link.textContent=files[i].name+' · '+size(files[i])+' → '+size(current)+' · Preview';
          lastUrl=URL.createObjectURL(current);link.href=lastUrl;batch.urls.push(lastUrl);
        };
        update();line.append(link);
        if(item.original!==item.result){
          const label=document.createElement('label');label.style.display='block';
          label.append(useOriginal,' Use uncompressed PDF');line.append(label);
          useOriginal.addEventListener('change',update);
        }
        list.append(line);
      }
      if(batch.items.some(i=>i.original!==i.result))list.append('Check amount, date, account and reference before saving.');
    })().catch(e=>{batch.error=e;if(selection===batch)list.textContent=e.message;}).finally(()=>{
      if(selection===batch&&submit)submit.disabled=!!batch.error;
    });
  }
  async function prepared(field) {
    const batch=selection;
    if(!batch||batch.field!==field)throw Error('Please select the payment files again.');
    await batch.ready;
    if(selection!==batch)throw Error('Selection changed. Check the files.');
    if(batch.error)throw batch.error;
    const result=batch.items.map(item=>item.current);
    if(!result.length||result.reduce((n,f)=>n+f.size,0)>limit)throw Error('Prepared files must total at most 3 MiB. Select fewer files or a smaller original.');
    return result;
  }
  window.paymentSlipPdf={select,prepared,clear};
})();