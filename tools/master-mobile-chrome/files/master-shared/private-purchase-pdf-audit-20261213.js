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
  function previewPdf(result) {
    const bytes = Uint8Array.from(atob(result.base64), char => char.charCodeAt(0));
    window.poTaskLanes.previewFile(new File([bytes],result.name || 'document.pdf',{type:'application/pdf'}));
  }
  function previewControl(row, file, content) {
    return '<button type="button" class="btn private-purchase-file" data-private-pdf="'+esc(file.fileId)+
      '" data-pdf-company="'+esc(row.company)+'" data-pdf-po="'+esc(row.id)+
      '" data-private-pdf-preview="true">'+content+'</button><small class="private-pdf-status" role="status"></small>';
  }
  function settle(requestId, success) {
    const waiter = waiters.get(requestId);
    if (!waiter) return;
    clearTimeout(waiter.timeout);
    waiters.delete(requestId);
    waiter.button.disabled = false;
    waiter.message.textContent = success ? (waiter.preview ? '' : 'PDF downloaded') : 'Unable to open this PDF. Check access or ask Finance to verify the file.';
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
    const preview = button.dataset.privatePdfPreview === 'true';
    message.textContent = preview ? 'Opening…' : 'Downloading…';
    waiters.set(requestId, {company, button, message, preview, timeout: setTimeout(() => settle(requestId,false), 35000)});
    window.parent.postMessage({type:'PRIVATE_PURCHASE_PDF_REQUEST', company, requestId,
      poId:button.dataset.pdfPo, fileId:button.dataset.privatePdf, paymentId:button.dataset.pdfPayment||null}, parentOrigin);
  });
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== parentOrigin) return;
    const reply = event.data;
    const waiter = waiters.get(reply?.requestId);
    if (reply?.type !== 'PRIVATE_PURCHASE_PDF_RESULT' || !waiter || waiter.company !== reply.company) return;
    if (!waiter.button.isConnected || !reply.ok) return settle(reply.requestId,false);
    try { (waiter.preview ? previewPdf : download)(reply.result); settle(reply.requestId,true); } catch (_) { settle(reply.requestId,false); }
  });
  window.privatePurchasePdf = {control,previewControl};
})();
