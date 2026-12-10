(() => {
  const query = new URLSearchParams(location.search), company = query.get('company');
  if (query.get('embedded') !== 'warehouse' || !['NCT', 'GHR'].includes(company)) return;
  const button = document.getElementById('warehouse-opening-lots');
  const dialog = document.getElementById('opening-lots-dialog');
  const form = dialog.querySelector('form'), rows = form.querySelector('[data-lot-rows]');
  const status = form.querySelector('[role=status]'), heading = form.querySelector('[data-lot-product]');
  const storageKey = 'warehouse-opening-lots:' + company;
  let current = null, pending = null, timer, readTimer, inflight = false, readRequest = null, refreshOnClose = false;
  try { pending = JSON.parse(sessionStorage.getItem(storageKey)); } catch { pending = null; }

  function renderState() {
    button.hidden = !pending;
    form.querySelector('[data-lot-edit]').disabled = inflight || !current?.canRecord || Boolean(pending);
    form.querySelector('[data-lot-edit]').hidden = !current?.canRecord;
    form.elements.save.disabled = inflight || (!pending && !current?.canRecord);
    form.elements.save.hidden = !pending && !current?.canRecord;
    form.elements.save.textContent = pending && !inflight ? 'Retry same save 重试保存' : inflight ? 'Saving… 正在保存…' : 'Save 保存';
  }

  function addRow() {
    if (rows.children.length >= 100) return;
    const row = document.createElement('div');
    row.className = 'opening-lot-line';
    row.innerHTML = '<label>Batch no. 批号<input data-number required maxlength="80"></label>'+
      '<label>Expiry date 到期日<input data-expiry required type="date"></label>'+
      '<label>Cartons 箱数<input data-count required type="number" min="1" max="9999" step="1" inputmode="numeric"></label>'+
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

  function open(barcode) {
    if (dialog.open || (!pending && !/^\d{6,24}$/.test(barcode))) return;
    current = null; readRequest = null; heading.textContent = ''; form.reset(); rows.replaceChildren();
    dialog.showModal();
    if (pending) {
      heading.textContent = pending.input.barcode;
      status.textContent = 'Confirm the previous save. 请确认上一笔保存。';
    } else {
      status.textContent = 'Checking opening stock… 正在核对期初库存…';
      readRequest = crypto.randomUUID();
      post('PREVIEW', readRequest, {barcode});
      readTimer = setTimeout(() => {
        readRequest = null;
        status.textContent = 'Could not check stock. Close and try again. 尚未核对库存，请关闭后重试。';
      }, 15000);
    }
    renderState();
  }
  renderState();
  button.onclick = () => { if (pending) open(pending.input.barcode); };
  dialog.addEventListener('open-stock-batches', event => open(event.detail));
  dialog.addEventListener('close', () => {
    clearTimeout(readTimer);
    readRequest = null;
    if (refreshOnClose) {
      refreshOnClose = false;
      parent.postMessage({type:'WAREHOUSE_OPENING_LOTS_REFRESH',company},location.origin);
    }
  });
  form.elements.close.onclick = () => dialog.close();
  form.elements.add.onclick = addRow;
  rows.onclick = event => {
    const remove = event.target.closest('[data-remove]');
    if (remove && rows.children.length > 1) remove.closest('.opening-lot-line').remove();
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
        status.textContent = 'Batch counts must total '+current.quantity+' CTN. 各批箱数合计须为 '+current.quantity+' 箱。';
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
      clearTimeout(readTimer);
      readRequest = null;
      if (data.ok && result?.ok) {
        current = result;
        heading.textContent = result.name+' · '+result.packing+' · '+result.quantity+' CTN';
        rows.replaceChildren();
        if (result.canRecord) addRow();
        status.textContent = result.canRecord ? '' :
          (result.lots.length ? result.lots.map(lot=>lot.number+' · '+lot.expiryDate+' · '+lot.quantity+' CTN').join(' | ') :
            'This stock needs review before batches can be recorded. 请先核对这批库存。');
      } else status.textContent = result?.error||data.error||'Opening stock could not be checked.';
      renderState();
    }
    if (data.type !== 'WAREHOUSE_OPENING_LOTS_SAVE_RESULT' || data.requestId !== pending?.requestId) return;
    clearTimeout(timer); inflight = false;
    if (data.ok && (result?.ok || result?.rejected)) {
      sessionStorage.removeItem(storageKey);
      pending = null;
      status.textContent = result.ok?'Saved 已保存':result.error;
      if (result.ok) {
        current = null;
        if (dialog.open) refreshOnClose = true;
        else parent.postMessage({type:'WAREHOUSE_OPENING_LOTS_REFRESH',company},location.origin);
      }
    } else status.textContent = data.error||'Save remains unconfirmed. Retry the same save.';
    renderState();
  });
})();
