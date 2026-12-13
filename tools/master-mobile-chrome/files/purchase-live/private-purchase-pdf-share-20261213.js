(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const waiters = new Map();
  let parentOrigin;
  try { parentOrigin = new URL(document.referrer).origin; } catch (_) {}

  function control(row, file, paymentId, label = 'Download PDF') {
    return '<button type="button" class="btn private-purchase-file" data-private-pdf="' + esc(file.fileId) +
      '" data-pdf-company="' + esc(row.company) + '" data-pdf-po="' + esc(row.id) +
      '" data-pdf-payment="' + esc(paymentId) + '">' + esc(label) + '</button><small class="private-pdf-status" role="status"></small>';
  }
  function download(result) {
    const bytes = Uint8Array.from(atob(result.base64), char => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], {type:'application/pdf'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = result.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function settle(requestId, success) {
    const waiter = waiters.get(requestId);
    if (!waiter) return;
    clearTimeout(waiter.timeout);
    waiters.delete(requestId);
    waiter.button.disabled = false;
    waiter.message.textContent = success ? 'PDF downloaded' : 'Unable to open this PDF. Check access or ask Finance to verify the file.';
  }
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-private-pdf]');
    if (!button || button.disabled) return;
    const message = button.nextElementSibling;
    if (!parentOrigin || parentOrigin === 'null' || window.parent === window) {
      message.textContent = 'Open this page from your MASTER workroom.';
      return;
    }
    const company = button.dataset.pdfCompany;
    const requestId = crypto.randomUUID();
    button.disabled = true;
    message.textContent = 'Downloading…';
    waiters.set(requestId, {company, button, message, timeout: setTimeout(() => settle(requestId,false), 35000)});
    window.parent.postMessage({type:'PRIVATE_PURCHASE_PDF_REQUEST', company, requestId,
      poId:button.dataset.pdfPo, fileId:button.dataset.privatePdf, paymentId:button.dataset.pdfPayment||null}, parentOrigin);
  });
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== parentOrigin) return;
    const reply = event.data;
    const waiter = waiters.get(reply?.requestId);
    if (reply?.type !== 'PRIVATE_PURCHASE_PDF_RESULT' || !waiter || waiter.company !== reply.company) return;
    if(waiter.resolve){
      clearTimeout(waiter.timeout);
      waiters.delete(reply.requestId);
      try{
        if(!reply.ok)throw new Error('PDF unavailable.');
        const {base64,name}=reply.result;
        const bytes=Uint8Array.from(atob(base64),char=>char.charCodeAt(0));
        if(!name?.endsWith('.pdf')||String.fromCharCode(...bytes.subarray(0,5))!=='%PDF-')throw new Error('PDF unavailable.');
        waiter.resolve(new File([bytes],name,{type:'application/pdf'}));
      }catch(error){waiter.reject(error);}
      return;
    }
    if (!waiter.button.isConnected || !reply.ok) return settle(reply.requestId,false);
    try { download(reply.result); settle(reply.requestId,true); } catch (_) { settle(reply.requestId,false); }
  });
  function readFile(row,file){
    if(!parentOrigin||parentOrigin==='null'||window.parent===window)return Promise.reject(new Error('Open the MASTER workroom.'));
    return new Promise((resolve,reject)=>{
      const requestId=crypto.randomUUID(),company=row.company;
      const timeout=setTimeout(()=>{
        waiters.delete(requestId);
        reject(new Error('PDF read timed out.'));
      },35000);
      waiters.set(requestId,{company,timeout,resolve,reject});
      window.parent.postMessage({type:'PRIVATE_PURCHASE_PDF_REQUEST',company,requestId,
        poId:row.id,fileId:file.fileId,paymentId:null},parentOrigin);
    });
  }
  window.privatePurchasePdf = {control,readFile};
})();
