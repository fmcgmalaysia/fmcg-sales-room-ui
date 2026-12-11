(() => {
  'use strict';
  const company = new URLSearchParams(location.search).get('company');
  const button = document.getElementById('stock-adjustment');
  const dialog = document.getElementById('stock-adjustment-dialog');
  const openingDialog = document.getElementById('opening-stock-dialog');
  const form = dialog.querySelector('form');
  const field = name => form.elements.namedItem(name);
  const details = dialog.querySelector('[data-adjustment-details]');
  const previewText = dialog.querySelector('[data-adjustment-preview]');
  const notice = dialog.querySelector('[data-adjustment-feedback]');
  const fields = dialog.querySelector('fieldset');
  const sourceLabel = dialog.querySelector('[data-adjustment-source]');
  const costLabel = dialog.querySelector('[data-adjustment-cost]');
  let storageKey, pending, draft, request, timer;

  function enable() {
    const recoveryScope = button.dataset.recoveryScope;
    if (!/^[a-f0-9]{32}$/.test(recoveryScope || '')) return;
    storageKey = 'finance-stock-adjustment:' + recoveryScope;
    button.hidden = false;
  }

  function refresh() {
    const kind = field('kind').value;
    const source = draft?.sources.find(item => item.id === field('stockSource').value);
    const count = field('quantity').valueAsNumber;
    const adding = kind === 'ADD';
    const reserved = source?.targets.reduce((n, target) => n + target.quantity, 0) ?? 0;
    const release = Math.max(0, reserved - count);
    const actualCountValid = Number.isSafeInteger(count) && count >= 0;
    const issue = source?.blocked || (release > 0 && source?.targets.find(target => target.protectedReason)?.protectedReason) ||
      (release > 0 && count !== 0 && source?.targets.length > 1 ? 'Several customer reservations need review.' : '') ||
      (release > 0 && count !== 0 && source?.targets[0]?.batches?.length !== 1 ? 'Review the shipment batches before reducing this reservation.' : '');
    const valid = !!draft && actualCountValid && (adding ? count > 0 && count <= 9999
      : source && count < source.onHand && !issue);
    fields.hidden = !draft || !!pending;
    sourceLabel.hidden = adding;
    costLabel.hidden = !adding;
    field('cost').disabled = !adding;
    field('cost').required = adding;
    field('stockSource').required = !adding;
    field('quantity').max = adding ? 9999 : 999999;
    dialog.querySelector('[data-adjustment-quantity-label]').textContent = adding ? 'Cartons to add (CTN)' : 'Actual count for this source (CTN)';
    details.textContent = draft ? [draft.name, draft.barcode, draft.packing].join(' · ') : '';
    const summary = adding ? (valid ? 'Add ' + count + ' CTN as a new stock source.' : '') : source ?
      'On hand ' + source.onHand + ' CTN · Available ' + source.available + ' CTN' : 'Select a stock source.';
    const releaseText = !adding && valid && release > 0 ? ' · Release ' + (count === 0
      ? source.targets.map(target => target.quantity + ' CTN from ' + target.customer).join(', ')
      : release + ' CTN from ' + source.targets[0].customer) : '';
    previewText.textContent = !draft ? '' : summary + (issue && !adding ? ' · ' + issue : releaseText);
    field('barcode').disabled = !!request || !!pending;
    field('lookup').disabled = !!request || !!pending;
    field('save').disabled = !valid || !!request || !!pending || !field('confirmed').checked;
    field('save').hidden = !!pending;
    field('retry').hidden = !pending;
    field('retry').disabled = !!request;
  }

  function send(kind, input, requestId = crypto.randomUUID()) {
    if (request) return;
    request = { kind, requestId };
    notice.textContent = kind === 'PREVIEW' ? 'Checking stock…' : 'Saving adjustment…';
    refresh();
    parent.postMessage({ type: 'FINANCE_OPENING_STOCK_' + kind + '_REQUEST', input, requestId, company }, location.origin);
    timer = setTimeout(() => {
      request = null;
      notice.textContent = kind === 'SAVE' ? 'Save unconfirmed. Retry the same adjustment.' : 'Stock check timed out.';
      refresh();
    }, 35000);
  }

  button.addEventListener('stock-adjustment-access', enable);
  enable();
  button.addEventListener('click', () => {
    if (!storageKey || openingDialog.open) return;
    form.reset();
    draft = null;
    pending = null;
    try { pending = JSON.parse(sessionStorage.getItem(storageKey)); } catch (_) { /* No readable pending receipt. */ }
    notice.textContent = pending ? 'A previous adjustment is unconfirmed. Retry the same adjustment.' : '';
    refresh();
    dialog.showModal();
  });
  field('close').addEventListener('click', () => { if (!request) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (request) event.preventDefault(); });
  form.addEventListener('input', event => {
    if (event.target === field('barcode')) {
      draft = null;
      for (const name of ['quantity', 'cost', 'reason']) field(name).value = '';
      notice.textContent = '';
    }
    if (event.target !== field('confirmed')) field('confirmed').checked = false;
    refresh();
  });
  field('lookup').addEventListener('click', () => {
    if (field('barcode').reportValidity()) {
      draft = null;
      field('confirmed').checked = false;
      send('PREVIEW', { barcode: field('barcode').value.trim(), stockAdjustment: true });
    }
  });
  field('retry').addEventListener('click', () => { if (pending) send('SAVE', pending.input, pending.requestId); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!draft || request || pending || field('save').disabled || !form.reportValidity()) return;
    const kind = field('kind').value;
    const input = { mode: 'STOCK_ADJUSTMENT', kind, barcode: draft.barcode, adjustmentVersion: draft.version,
      reason: field('reason').value.trim(), confirmed: true };
    if (kind === 'ADD') Object.assign(input, { added: field('quantity').valueAsNumber,
      unitCostScaled: field('cost').value ? Math.round(field('cost').valueAsNumber * 10000) : null });
    else Object.assign(input, { sourceId: field('stockSource').value, counted: field('quantity').valueAsNumber, confirmRelease: true });
    pending = { requestId: crypto.randomUUID(), input };
    try { sessionStorage.setItem(storageKey, JSON.stringify(pending)); }
    catch (_) { pending = null; notice.textContent = 'Cannot retain the save receipt in this browser.'; return; }
    send('SAVE', input, pending.requestId);
  });

  window.addEventListener('message', event => {
    const reply = event.data;
    if (event.source !== parent || event.origin !== location.origin || !request ||
        reply?.company !== company || reply.requestId !== request.requestId ||
        reply.type !== 'FINANCE_OPENING_STOCK_' + request.kind + '_RESULT') return;
    const kind = request.kind;
    request = null;
    clearTimeout(timer);
    if (kind === 'PREVIEW') {
      draft = reply.ok ? reply.result : null;
      field('stockSource').replaceChildren(new Option('Select stock source', ''), ...(draft?.sources || []).map(source =>
        new Option(source.label + ' · ' + source.onHand + ' CTN', source.id)));
      notice.textContent = reply.ok ? '' : reply.error || 'Stock could not be checked.';
    } else if (reply.ok && reply.result?.ok) {
      sessionStorage.removeItem(storageKey);
      pending = null;
      draft = null;
      notice.textContent = 'Saved · ' + reply.result.quantity + ' CTN ' + (reply.result.kind === 'ADD' ? 'added' : 'removed') +
        (reply.result.released ? ' · ' + reply.result.released + ' CTN reservation released' : '');
      parent.postMessage({ type: 'FINANCE_OPENING_STOCK_REFRESH', company }, location.origin);
    } else if (reply.result?.rejected) {
      sessionStorage.removeItem(storageKey);
      pending = null;
      draft = null;
      notice.textContent = reply.error || 'Adjustment rejected. Check the stock again.';
    } else notice.textContent = reply.error || 'Save unconfirmed. Retry the same adjustment.';
    refresh();
  });
})();
