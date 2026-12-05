(() => {
  const query = new URLSearchParams(location.search), company = query.get('company');
  if (query.get('embedded') !== 'warehouse' || !['NCT', 'GHR'].includes(company)) return;
  const button = document.getElementById('warehouse-opening-lots');
  const dialog = document.getElementById('opening-lots-dialog');
  const form = dialog.querySelector('form'), rows = form.querySelector('[data-lot-rows]');
  const status = form.querySelector('[role=status]'), heading = form.querySelector('[data-lot-product]');
  const storageKey = 'warehouse-opening-lots:' + company;
  let current = null, pending = null, timer, inflight = false, readRequest = null;

  function renderState() {
    form.elements.barcode.disabled = inflight || Boolean(pending);
    form.elements.check.disabled = inflight || Boolean(pending);
    form.querySelector('[data-lot-edit]').disabled = inflight || !current?.canRecord || Boolean(pending);
    form.querySelector('[data-lot-edit]').hidden = !current?.canRecord;
    form.elements.save.disabled = inflight || (!pending && !current?.canRecord);
    form.elements.save.hidden = !pending && !current?.canRecord;
    form.elements.save.textContent = pending && !inflight ? 'Retry same save' : inflight ? 'Checking save…' : 'Save batches';
  }

  function addRow() {
    if (rows.children.length >= 100) return;
    const row = document.createElement('div');
    row.className = 'opening-lot-line';
    row.innerHTML = '<label>Batch number<input data-number required maxlength="80"></label>'+
      '<label>Expiry date<input data-expiry required type="date"></label>'+
      '<label>Cartons<input data-count required type="number" min="1" max="9999" step="1" inputmode="numeric"></label>'+
      '<button type="button" data-remove aria-label="Remove batch">×</button>';
    rows.append(row);
  }
  function post(type, requestId, input) {
    parent.postMessage({type:'WAREHOUSE_OPENING_LOTS_'+type+'_REQUEST',company,requestId,input},location.origin);
  }
  function sendSave() {
    inflight = true;
    status.textContent = 'Waiting for save confirmation…';
    renderState();
    post('SAVE', pending.requestId, pending.input);
    timer = setTimeout(() => {
      inflight = false;
      status.textContent = 'Save confirmation has not arrived. Retry the same save.';
      renderState();
    }, 15000);
  }

  button.hidden = false;
  button.onclick = () => {
    current = null; readRequest = null; heading.textContent = ''; form.reset(); rows.replaceChildren();
    try { pending = JSON.parse(sessionStorage.getItem(storageKey)); } catch { pending = null; }
    if (pending) {
      form.elements.barcode.value = pending.input.barcode;
      status.textContent = 'A previous save needs confirmation.';
    } else status.textContent = '';
    renderState();
    dialog.showModal();
  };
  form.elements.close.onclick = () => dialog.close();
  form.elements.add.onclick = addRow;
  rows.onclick = event => {
    const remove = event.target.closest('[data-remove]');
    if (remove && rows.children.length > 1) remove.closest('.opening-lot-line').remove();
  };
  form.elements.check.onclick = () => {
    if (!form.elements.barcode.reportValidity()) return;
    current = null;
    heading.textContent = '';
    status.textContent = 'Checking opening stock…';
    renderState();
    readRequest = crypto.randomUUID();
    post('PREVIEW', readRequest, {barcode:form.elements.barcode.value.trim()});
  };
  form.elements.barcode.oninput = () => {
    current = null; readRequest = null; heading.textContent = ''; status.textContent = ''; renderState();
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (inflight) return;
    if (!pending) {
      if (!current?.canRecord || !form.reportValidity()) return;
      const lots = Array.from(rows.children, row => ({
        number:row.querySelector('[data-number]').value.trim(), expiryDate:row.querySelector('[data-expiry]').value,
        quantity:row.querySelector('[data-count]').valueAsNumber
      }));
      if (lots.reduce((total,lot) => total+lot.quantity,0) !== current.quantity) {
        status.textContent = 'Batch counts must add up to '+current.quantity+' CTN.';
        return;
      }
      pending = {requestId:crypto.randomUUID(),input:{barcode:current.barcode,version:current.version,lots}};
      try { sessionStorage.setItem(storageKey, JSON.stringify(pending)); }
      catch { pending = null; status.textContent = 'This browser cannot retain the save request. Enable session storage.'; return; }
    }
    sendSave();
  };
  window.addEventListener('message', ({source,origin,data}) => {
    if (source !== parent || origin !== location.origin || data?.company !== company) return;
    const result = data.result;
    if (data.type === 'WAREHOUSE_OPENING_LOTS_PREVIEW_RESULT' && data.requestId === readRequest) {
      readRequest = null;
      if (data.ok && result?.ok) {
        current = result;
        heading.textContent = result.name+' · '+result.packing+' · '+result.quantity+' CTN';
        rows.replaceChildren();
        if (result.canRecord) addRow();
        status.textContent = result.canRecord ? 'Enter the batches for these cartons.' :
          (result.lots.length ? result.lots.map(lot=>lot.number+' · '+lot.expiryDate+' · '+lot.quantity+' CTN').join(' | ') :
            'This stock has history and needs review before recording batches.');
      } else status.textContent = result?.error||data.error||'Opening stock could not be checked.';
      renderState();
    }
    if (data.type !== 'WAREHOUSE_OPENING_LOTS_SAVE_RESULT' || data.requestId !== pending?.requestId) return;
    clearTimeout(timer); inflight = false;
    if (data.ok && (result?.ok || result?.rejected)) {
      sessionStorage.removeItem(storageKey);
      pending = null;
      status.textContent = result.ok?'Opening stock batches saved.':result.error;
      if (result.ok) { current = null; parent.postMessage({type:'WAREHOUSE_OPENING_LOTS_REFRESH',company},location.origin); }
    } else status.textContent = data.error||'Save remains unconfirmed. Retry the same save.';
    renderState();
  });
})();
