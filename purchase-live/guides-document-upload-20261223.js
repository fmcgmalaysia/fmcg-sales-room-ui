(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const money = cents => Number.isSafeInteger(cents)
    ? 'MYR ' + (cents / 100).toLocaleString('en-MY', {minimumFractionDigits:2, maximumFractionDigits:2})
    : 'Not recorded';
  const cents = value => /^\d{1,10}(\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : null;
  const accept = '.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp';
  const live = doc => doc.linked && !doc.superseded && !doc.deletion;
  const fileLink = (row, doc, label='View') => '<button type="button" class="btn" data-lane-pdf="'+esc(doc.fileId)+
    '" data-lane-order="'+esc(row.id)+'">'+esc(label)+'</button><small role="status"></small>';
  const libraryUrl=new URL('pdf-lib-1.17.1.min.js',document.currentScript.src).href;
  let library;
  function getPdfLibrary() {
    if(window.PDFLib)return Promise.resolve(window.PDFLib);
    if(!library)library=new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src=libraryUrl;
      script.onload=()=>window.PDFLib?resolve(window.PDFLib):reject(Error('PDF preview unavailable.'));
      script.onerror=()=>reject(Error('PDF preview unavailable.'));
      document.head.append(script);
    }).catch(error=>{library=null;throw error;});
    return library;
  }
  async function previewPacket(row, items) {
    const {PDFDocument}=await getPdfLibrary();
    const output=await PDFDocument.create();
    for(const item of items){
      const file=item.file?await window.localDocuments.selected(item.file):await window.privatePurchasePdf.readFile(row,item.doc);
      const pdf=await PDFDocument.load(await file.arrayBuffer());
      for(const page of await output.copyPages(pdf,pdf.getPageIndices()))output.addPage(page);
    }
    const bytes=await output.save();
    return new File([bytes],'Supplier Documents.pdf',{type:'application/pdf'});
  }

  async function encode(file) {
    const bytes = new Uint8Array(await (await window.localDocuments.selected(file)).arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 16384)
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
    return btoa(binary);
  }

  function steps(root, labels, step) {
    root.innerHTML = labels.map((label, index) =>
      '<li'+(index===step?' aria-current="step"':'')+(index<step?' class="done"':'')+
      '><span aria-hidden="true">'+(index<step?'✓':index+1)+'</span>'+esc(label)+'</li>').join('');
  }

  function keyboard(root) {
    const inputs = () => [...root.querySelectorAll('[data-guide-field]')].filter(el =>
      !el.disabled && !el.readOnly && el.getClientRects().length);
    const format = field => {
      if (!field.matches('[data-guide-money]')) return;
      const amount = cents(field.value.trim());
      if (amount !== null) field.value = (amount / 100).toFixed(2);
    };
    root.addEventListener('focusout', event => format(event.target));
    root.addEventListener('keydown', event => {
      const field = event.target;
      if (!field.matches('[data-guide-field]') || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const all = inputs(), index = all.indexOf(field);
      let next;
      if (event.key === 'Enter') next = all[index + 1];
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const left=event.key==='ArrowLeft';
        if (left ? field.selectionEnd!==0 : field.selectionStart!==field.value.length) return;
        const neighbor=all[index+(left?-1:1)];
        if(neighbor&&Math.abs(neighbor.getBoundingClientRect().top-field.getBoundingClientRect().top)<6)next=neighbor;
      }
      else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        const box = field.getBoundingClientRect(), down = event.key === 'ArrowDown';
        const candidates = all.map(el => ({el, box:el.getBoundingClientRect()}))
          .filter(item => down ? item.box.top > box.top + 5 : item.box.top < box.top - 5);
        candidates.sort((a,b) => Math.abs(a.box.top-box.top)-Math.abs(b.box.top-box.top) ||
          Math.abs(a.box.left-box.left)-Math.abs(b.box.left-box.left));
        next = candidates[0]?.el;
      }
      if (!next && event.key !== 'Enter') return;
      event.preventDefault();
      format(field);
      next?.focus();
      next?.select();
      field.dispatchEvent(new Event('input', {bubbles:true}));
    });
  }

  function mount(formDialog, row, title, body, supplier=row.supplierName) {
    formDialog(title, row.number, '<section class="document-guide">'+body+'</section>', '', 'po-upload', supplier);
    const root = document.querySelector('#dialogContent .document-guide');
    root.closest('dialog').querySelector('.dialoghead #closeModal').setAttribute('type','button');
    keyboard(root);
    return root;
  }

  function paymentSummary(row) {
    const paid = row.finance?.paidCents;
    const requested = row.procurementHandoff?.submission?.paymentRequest?.requestedCents;
    const status = paid > 0 ? (row.paymentCompleted || Number.isSafeInteger(requested) && paid >= requested ? 'Paid' : 'Partially paid')
      : row.procurementHandoff?.stage==='RETURNED' ? 'Payment request returned'
      : row.procurementHandoff?.submitted ? 'Awaiting payment' : 'No payment request';
    const payments = (row.finance?.payments||[]).filter(entry=>entry.confirmed && entry.direction!=='REFUND' && entry.cents > 0);
    const paidQty = payments.length && payments.every(entry=>Number.isSafeInteger(entry.paidQuantity) && entry.paidQuantity>0)
      ? payments.reduce((total,entry)=>total+entry.paidQuantity,0) : null;
    return esc(status)+(paid>0?' · '+money(paid):Number.isSafeInteger(requested)&&row.procurementHandoff?.submitted?' · Requested '+money(requested):'')
      +' <span>Paid quantity · '+(paidQty===null?'Not recorded':paidQty+' CTN')+'</span>';
  }

  function finalInvoice(row, grnAmount, grnQty) {
    const docs = row.documents.filter(doc=>live(doc) && doc.type==='INV');
    if (!docs.length) return '<p class="guide-note">Final Invoice pending</p>';
    const amounts = docs.map(doc=>row.finance?.amounts?.find(a=>a.fileId===doc.fileId && a.sha256===doc.sha256) ?? {cents:doc.declaredCents});
    if (!amounts.every(a=>Number.isSafeInteger(a.cents))) return '<p class="guide-note">Final Invoice amount pending</p>';
    const total = amounts.reduce((sum,a)=>sum+a.cents,0);
    const difference = total-grnAmount;
    const invoiceQty = amounts.every(a=>Number.isSafeInteger(a.quantity)) ? amounts.reduce((sum,a)=>sum+a.quantity,0) : null;
    const lines=row.reviewLines||[];
    const ordered=lines.length&&lines.every(line=>Number.isSafeInteger(line.qty)) ? lines.reduce((sum,line)=>sum+line.qty,0) : null;
    const sameCoverage = invoiceQty===grnQty || invoiceQty===null && row.docsWorkflow?.receipt?.quantity===grnQty && ordered===grnQty;
    const differenceLabel = difference===0 ? 'Amounts match' : difference>0 ? 'Invoice amount above GRN' : 'GRN amount above invoice';
    return '<dt>Supplier Final Invoice amount</dt><dd>'+money(total)+'</dd><dt class="'+(sameCoverage&&difference?'guide-danger':'')+'">'+
      (sameCoverage?differenceLabel:'Amount difference · check invoice coverage')+'</dt><dd>'+money(Math.abs(difference))+'</dd>';
  }

  const grnDrafts = new Map();
  function openGrn({row, formDialog, save, busy, connected, replace, issueId}) {
    const receipt = row.docsWorkflow?.receipt;
    const prefix = row.company+'-GRN-';
    const key = row.company+'/'+row.id+'/'+row.version+'/'+(replace?.fileId||'')+'/'+(issueId||'');
    const draft = grnDrafts.get(key) || {files:[], pdf:null};
    const evidence = row.documents.filter(doc=>live(doc) && replace?.stampedDoFileIds?.includes(doc.fileId));
    const blocker = row.supplierAccount?.closed || row.invoiceChecked || row.state==='HISTORY' ||
      ['PROCESSING','UNKNOWN'].includes(row.procurementHandoff?.stage) || (replace && !issueId &&
      row.documentIssues?.some(issue=>issue.fileId===replace.fileId && issue.status!=='RESOLVED'));
    const allowed = connected && receipt && !blocker;
    const root = mount(formDialog,row,'Goods Received Note',
      '<ol class="guide-steps" aria-label="GRN steps"></ol><p class="guide-payment">'+paymentSummary(row)+'</p>'+
      '<div data-guide-panel="0"><h3>Upload stamped Supplier DO</h3><p>Use the supplier delivery order stamped by our warehouse.</p>'+
      '<p class="guide-note">Warehouse received · '+esc(receipt?.quantity??'Not recorded')+' CTN</p>'+
      evidence.map(doc=>'<p>'+esc(doc.name)+' '+fileLink(row,doc)+'</p>').join('')+
      (allowed?'<label class="field">Supplier delivery order<input type="file" data-do accept="'+accept+'" multiple></label><p data-do-name></p>':'')+'</div>'+
      '<div data-guide-panel="1" hidden><h3>Upload AutoCount GRN</h3><label class="field">AutoCount GRN<input type="file" data-grn-pdf accept="'+accept+'"></label><p data-grn-name></p>'+
      '<div class="guide-grid"><label class="field guide-number">GRN number<span class="guide-prefix"><span>'+esc(prefix)+'</span>'+
      '<input data-guide-field data-grn-no maxlength="100" placeholder="000000/A" autocomplete="off"></span></label>'+
      '<label class="field">GRN quantity (CTN)<input data-guide-field data-grn-qty inputmode="numeric"></label>'+
      '<label class="field">GRN amount (MYR)<input data-guide-field data-guide-money data-grn-money inputmode="decimal" placeholder="0.00"></label></div>'+
      '<details><summary>Document date</summary><label class="field">Date on AutoCount GRN<input type="date" data-grn-date></label></details></div>'+
      '<div data-guide-panel="2" hidden><h3>Review goods received note</h3><div data-grn-review></div></div>'+
      '<p class="error" role="alert" data-guide-error></p><div class="guide-actions"><button type="button" class="btn" id="closeModal">Close</button>'+
      '<button type="button" class="btn" data-guide-back hidden>Back</button><span class="guide-spacer"></span>'+
      '<button type="button" class="btn" data-grn-draft hidden>Save draft</button><button type="button" class="btn primary" data-guide-next'+
      (allowed?'':' hidden')+'>Continue</button></div>');
    if (!allowed) {
      root.querySelector('[data-guide-panel="0"]').insertAdjacentHTML('beforeend','<p class="guide-note">'+
        esc(blocker?'Finance has locked these documents.':!receipt?'Awaiting Warehouse receipt.':'Upload connection pending.')+'</p>'+
        (replace?fileLink(row,replace):''));
      root.querySelector('.guide-steps').hidden=true;
      return;
    }
    const number = root.querySelector('[data-grn-no]'), qty = root.querySelector('[data-grn-qty]'), amount = root.querySelector('[data-grn-money]');
    const documentDate=root.querySelector('[data-grn-date]');
    const oldNumber = replace?.number || '';
    number.value = draft.number ?? (oldNumber.toUpperCase().startsWith(prefix) ? oldNumber.slice(prefix.length) : oldNumber);
    qty.value = draft.qty ?? replace?.declaredQuantity ?? replace?.receiptQuantity ?? '';
    amount.value = draft.amount ?? (replace?.declaredCents ? (replace.declaredCents/100).toFixed(2):'');
    documentDate.value=draft.date??replace?.date??'';
    const next = root.querySelector('[data-guide-next]'), back = root.querySelector('[data-guide-back]'),
      draftButton = root.querySelector('[data-grn-draft]'), error = root.querySelector('[data-guide-error]');
    if(draft.files.length)window.localDocuments.bind(root.querySelector('[data-do]'),draft.files,Infinity);
    if(draft.pdf)window.localDocuments.bind(root.querySelector('[data-grn-pdf]'),[draft.pdf]);
    let step = draft.step ?? 0;
    const totalQty = () => /^[0-9]+$/.test(qty.value.trim()) ? Number(qty.value) : null;
    const detailsReady = () => /^[A-Za-z0-9][A-Za-z0-9/-]{0,99}$/.test(number.value.trim()) &&
      Number.isSafeInteger(totalQty()) && totalQty()>0 && cents(amount.value.trim())>0 && (draft.pdf||replace);
    function update() {
      const names = draft.files.length ? draft.files.map(file=>file.name) : evidence.map(doc=>doc.name);
      root.querySelector('[data-do-name]').textContent = draft.files.length ? names.join(' · ') : '';
      root.querySelector('[data-grn-name]').innerHTML = draft.pdf ? esc(draft.pdf.name) : replace ? esc(replace.name)+' '+fileLink(row,replace) : '';
      next.disabled = busy() || (step===0 ? !names.length : !detailsReady());
      next.textContent = step===2?'Submit GRN':'Continue';
      back.hidden=step===0;
      draftButton.hidden=step!==2;
      root.querySelectorAll('[data-guide-panel]').forEach((el,index)=>el.hidden=index!==step);
      steps(root.querySelector('.guide-steps'), ['Supplier DO','AutoCount GRN','Review & submit'],step);
      if(step===2) root.querySelector('[data-grn-review]').innerHTML =
        '<p>'+esc(names.join(' · '))+'</p><p>'+esc(draft.pdf?.name||replace?.name)+'</p><dl class="guide-totals">'+
        '<dt>GRN number</dt><dd>'+esc(prefix+number.value.trim())+'</dd><dt>GRN quantity</dt><dd>'+totalQty()+' CTN</dd>'+
        '<dt>GRN amount</dt><dd>'+money(cents(amount.value.trim()))+'</dd>'+finalInvoice(row,cents(amount.value.trim()),totalQty())+'</dl>'+
        (totalQty()!==receipt.quantity?'<p class="guide-danger">GRN quantity differs from the Warehouse receipt · '+receipt.quantity+' CTN</p>':'');
    }
    root.addEventListener('input', update);
    root.querySelector('[data-do]').addEventListener('change',event=>{
      draft.files=[...event.target.files];window.localDocuments.bind(event.target,draft.files,Infinity); update();
    });
    root.querySelector('[data-grn-pdf]').addEventListener('change',event=>{
      draft.pdf=event.target.files[0]||null;window.localDocuments.bind(event.target); update();
    });
    back.onclick=()=>{step--; update();};
    draftButton.onclick=()=>{
      grnDrafts.set(key,{...draft,step,number:number.value,qty:qty.value,amount:amount.value,date:documentDate.value});
      root.closest('dialog').close();
      save.note('GRN draft kept in this tab.');
    };
    next.onclick=()=>{
      if (step<2) { step++; update(); return; }
      const values={number:prefix+number.value.trim(),declaredQuantity:totalQty(),declaredCents:cents(amount.value.trim()),date:documentDate.value};
      save.background(root, async()=>({
        action:'DOCUMENT', type:'GRN', ...values, reason:'Uploaded AutoCount GRN and stamped supplier delivery orders.',
        receiptVersion:receipt.version, receiptQuantity:receipt.quantity,
        ...(replace?{replaceFileId:replace.fileId}:{}), ...(issueId?{issueId}:{}),
        ...(draft.pdf?{base64:await encode(draft.pdf)}:{}),
        stampedDeliveryOrders:draft.files.length
          ? await Promise.all(draft.files.map(async file=>({number:file.name.replace(/\.[^.]+$/,''),base64:await encode(file)})))
          : evidence.map(doc=>({fileId:doc.fileId}))
      }),error,()=>grnDrafts.delete(key));
    };
    update();
  }

  function openPo({row, formDialog, save, busy, connected, issueId, blocked}) {
    const current = row.documents.find(doc=>live(doc) && doc.type==='PO');
    const canUpload = connected && !blocked;
    const root = mount(formDialog,row,'Upload P.O. PDF','<h3>Upload P.O. PDF</h3>'+
      (current?'<p>'+esc(current.name)+' '+fileLink(row,current)+'</p>':'')+
      (canUpload?'<label class="field">Choose P.O. PDF or image<input type="file" data-po-pdf accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"></label>':
        '<p class="guide-note">'+esc(blocked?'P.O. Locked':'Upload connection pending')+'</p>')+
      '<p class="error" role="alert" data-guide-error></p><div class="guide-actions">'+
      '<button type="button" class="btn" id="closeModal">Close</button><span class="guide-spacer"></span>'+
      (canUpload?'<button type="button" class="btn primary" data-save-po disabled>Save P.O. PDF</button>':'')+'</div>');
    if (!canUpload) return;
    const input=root.querySelector('[data-po-pdf]'), button=root.querySelector('[data-save-po]');
    input.onchange=()=>{window.localDocuments.bind(input);button.disabled=busy()||!input.files.length;};
    button.onclick=()=>{
      const file=input.files[0];
      if(!file)return;
      save.background(root,async()=>({action:'DOCUMENT',type:'PO',number:row.number,base64:await encode(file),
        reason:'Uploaded P.O. PDF.',...(issueId?{issueId}:{} )}),root.querySelector('[data-guide-error]'));
    };
  }

  window.purchaseDocumentGuides={mount,steps,encode,fileLink,previewPacket,openGrn,openPo};
})();
