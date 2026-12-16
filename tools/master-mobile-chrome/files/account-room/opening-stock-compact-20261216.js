(() => {
  'use strict';
  const params = new URLSearchParams(location.search);
  const company = params.get('company');
  if (params.get('embedded') !== 'account' || !['NCT', 'GHR'].includes(company)) return;

  const trigger = document.getElementById('opening-stock');
  const dialog = document.getElementById('opening-stock-dialog');
  const form = dialog.querySelector('form');
  const field = name => form.elements.namedItem(name);
  const previewButton = field('preview');
  const saveButton = field('save');
  const retryButton = field('retry');
  const detail = dialog.querySelector('[data-product]');
  const summary = dialog.querySelector('[data-quantities]');
  const notice = dialog.querySelector('[data-feedback]');
  const countFields = dialog.querySelector('[data-count-fields]');
  const costFields = dialog.querySelector('[data-cost-fields]');
  const confirmation = dialog.querySelector('.opening-confirmation');
  const origin = location.origin === 'null' ? '*' : location.origin;
  let pending = null;
  let preview = null;
  let timer;
  let sessionKey;
  let unresolved = null;
  let saved = false;
  const status = message => { notice.textContent = message; };
  const number = value => value === null ? 'Review required' : Number(value).toLocaleString('en-GB');

  function refreshForm() {
    const busy = Boolean(pending);
    const saving = pending?.kind === 'SAVE';
    dialog.toggleAttribute('data-saved', saved);
    const adding = preview && !preview.opening;
    const missingCost = preview?.opening?.costPending;
    const counted = field('counted').valueAsNumber;
    const validCount = adding && Number.isSafeInteger(counted) && counted >= preview.onHand && counted <= 999999;
    const toAdd = validCount ? counted - preview.onHand : null;
    const needsCost = Boolean(missingCost || adding && toAdd !== 0);
    const uncertain = Boolean(unresolved) && !saving;
    countFields.hidden = !adding || uncertain;
    costFields.hidden = (!adding && !missingCost) || uncertain;
    countFields.disabled = saved || busy || uncertain;
    costFields.disabled = saved || busy || uncertain;
    field('countConfirmed').disabled = saved || busy || uncertain;
    dialog.querySelector('[data-cost-input]').hidden = !needsCost;
    dialog.querySelector('[data-cost-help]').hidden = !needsCost;
    dialog.querySelector('[data-cost-help]').textContent = missingCost
      ? 'Enter the verified amount. Enter 0 for verified free stock (FOC).'
      : 'Enter 0 for verified free stock (FOC). Leave it blank if cost is pending.';
    confirmation.hidden = !validCount || uncertain;
    previewButton.disabled = saved || busy || Boolean(unresolved);
    field('barcode').disabled = saved || busy || Boolean(unresolved);
    retryButton.hidden = !unresolved || saving;
    retryButton.disabled = busy;
    saveButton.hidden = !saved && !saving && (Boolean(unresolved) || !adding && !missingCost);
    saveButton.disabled = saved || busy || (adding && (!validCount || !field('countConfirmed').checked));
    saveButton.textContent = saved ? '✓ Saved' : saving ? 'Saving…' : missingCost ? 'Confirm cost' : toAdd === null ? 'Post opening stock' :
      toAdd === 0 ? 'Record count' : 'Post ' + number(toAdd) + ' CTN';
    dialog.querySelector('.opening-count-result').hidden = !adding;
    if (!preview) { detail.textContent = ''; summary.textContent = ''; return; }
    detail.textContent = [preview.name, preview.barcode, preview.packing].join(' · ');
    summary.textContent = 'On hand ' + number(preview.onHand) + ' CTN · Reserved ' + number(preview.reserved) +
      ' CTN · Available ' + number(preview.available) + ' CTN · Isolated ' + number(preview.isolated) + ' CTN';
    if (adding && preview.incoming) summary.textContent += ' · Open P.O. ' + number(preview.incoming) + ' CTN';
    if (adding) {
      dialog.querySelector('[data-on-hand]').textContent = number(preview.onHand);
      dialog.querySelector('[data-to-add]').textContent = toAdd === null ? '—' : number(toAdd);
      dialog.querySelector('[data-confirm-label]').textContent = toAdd === 0 ? 'I confirm this count' :
        'I confirm the cartons to add qualify as opening stock';
      dialog.querySelector('[data-confirm-help]').textContent = toAdd === 0 ? 'This records the count without adding stock.' :
        'These cartons are sellable, unallocated and have no pending receipt.';
    }
    if (adding && Number.isSafeInteger(counted) && counted < preview.onHand) {
      summary.textContent += ' · A lower count requires Stock Take review.';
    }
    if (preview.opening) summary.textContent += ' · Opening count ' + number(preview.opening.counted) +
      ' CTN · Added ' + number(preview.opening.added) + ' CTN · ' + preview.opening.reference;
  }

  function send(kind, input = {}, requestId = crypto.randomUUID()) {
    if (pending) return;
    pending = { kind, requestId };
    refreshForm();
    if (kind !== 'ACCESS') status(kind === 'PREVIEW' ? 'Checking current stock…' : 'Waiting for the Finance receipt…');
    parent.postMessage({ type: 'FINANCE_OPENING_STOCK_' + kind + '_REQUEST', company, requestId, input }, origin);
    timer = setTimeout(() => {
      pending = null;
      refreshForm();
      if (kind !== 'ACCESS') status(kind === 'SAVE' ? 'Receipt unconfirmed. Retry the same save.' : 'Stock read timed out. Try again.');
    }, 35000);
  }

  function reset() {
    form.reset();
    saved = false;
    preview = null;
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16);
    field('countedAt').value = today;
    status(unresolved ? 'A previous save has no confirmed receipt. Check the same save first.' : '');
    refreshForm();
  }

  function openDialog(anchor, barcode = '') {
    if (trigger.hidden || pending || dialog.open) return;
    reset();
    // Parent Finance expands this iframe to the full stock table. Anchor the
    // dialog to the visible part of the frame instead of its document centre.
    const anchorTop = anchor.getBoundingClientRect().top;
    const frameTop = window.frameElement?.getBoundingClientRect().top ?? 0;
    const viewportHeight = window.parent.innerHeight;
    const visibleTop = Math.max(0, -frameTop);
    const visibleBottom = Math.min(window.innerHeight, viewportHeight - frameTop);
    const top = Math.max(visibleTop + 12, Math.min(anchorTop - 40, visibleBottom - 280));
    dialog.style.setProperty('--opening-top', top + 'px');
    dialog.style.setProperty('--opening-height', Math.max(220, visibleBottom - top - 12) + 'px');
    dialog.showModal();
    if (barcode && !unresolved) {
      field('barcode').value = barcode;
      previewButton.click();
    }
  }
  trigger.addEventListener('click', () => openDialog(trigger));
  document.getElementById('stock-rows').addEventListener('click', event => {
    const button = event.target.closest('[data-opening-cost]');
    if (button) openDialog(button, button.dataset.openingCost);
  });
  field('barcode').addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    previewButton.click();
  });
  field('close').addEventListener('click', () => { if (!pending) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
  field('barcode').addEventListener('input', () => {
    field('counted').value = field('counted').defaultValue;
    field('unitCost').value = '';
    field('reference').value = '';
    field('countConfirmed').checked = false;
    status('');
    preview = null;
    refreshForm();
  });
  field('counted').addEventListener('input', () => {
    field('countConfirmed').checked = false;
    refreshForm();
  });
  field('countConfirmed').addEventListener('change', refreshForm);
  previewButton.addEventListener('click', () => {
    if (!saved && !pending && !unresolved && field('barcode').reportValidity()) {
      field('countConfirmed').checked = false;
      preview = null;
      send('PREVIEW', { barcode: field('barcode').value.trim() });
    }
  });
  retryButton.addEventListener('click', () => { if (unresolved) send('SAVE', unresolved.input, unresolved.requestId); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!preview || saved || pending || unresolved || saveButton.disabled) return;
    const isCost = Boolean(preview.opening?.costPending);
    const costApplies = isCost || field('counted').valueAsNumber > preview.onHand;
    const requiredFields = isCost ? ['unitCost', 'reference'] : ['counted', 'countedAt', 'countConfirmed', 'reference'];
    if (!isCost && costApplies) requiredFields.push('unitCost');
    if (requiredFields.some(name => !field(name).reportValidity())) return;
    const unitCost = costApplies ? field('unitCost').value.trim() : '';
    if (isCost && !unitCost) { status('Enter the verified cost in MYR per carton.'); return; }
    const input = { mode: isCost ? 'CONFIRM_COST' : 'POST', barcode: preview.barcode, version: preview.version,
      reference: field('reference').value.trim(), unitCostScaled: unitCost ? Math.round(Number(unitCost) * 10000) : null };
    if (!isCost) Object.assign(input, { counted: field('counted').valueAsNumber, countConfirmed: field('countConfirmed').checked,
      countedAt: new Date(field('countedAt').value + ':00+08:00').toISOString() });
    unresolved = { input, requestId: crypto.randomUUID() };
    try { sessionStorage.setItem(sessionKey, JSON.stringify(unresolved)); }
    catch (_) { unresolved = null; status('The browser cannot retain a save receipt. Enable session storage to continue.'); return; }
    send('SAVE', unresolved.input, unresolved.requestId);
  });
  window.addEventListener('message', event => {
    const message = event.data;
    if (event.source !== parent || event.origin !== location.origin || !message || message.company !== company ||
        !pending || message.requestId !== pending.requestId ||
        message.type !== 'FINANCE_OPENING_STOCK_' + pending.kind + '_RESULT') return;
    const kind = pending.kind;
    clearTimeout(timer);
    pending = null;
    if (kind === 'ACCESS') {
      if (message.ok && message.result?.allowed === true && /^[a-f0-9]{32}$/.test(message.result.recoveryScope || '')) {
        sessionKey = 'finance-opening-stock-pending:' + message.result.recoveryScope;
        try { unresolved = JSON.parse(sessionStorage.getItem(sessionKey)); } catch (_) { /* New session. */ }
        if (!unresolved?.requestId || !unresolved?.input) unresolved = null;
        trigger.hidden = false;
        if (message.result.stockAdjustment === true) {
          const adjustment = document.getElementById('stock-adjustment');
          adjustment.dataset.recoveryScope = message.result.recoveryScope;
          adjustment.dispatchEvent(new Event('stock-adjustment-access'));
        }
      }
    } else if (kind === 'PREVIEW') {
      preview = message.ok ? message.result : null;
      status(!message.ok ? message.error : preview.opening ?
        preview.opening.costPending ? 'Opening stock recorded. Cost is pending.' : 'Opening stock has already been recorded.' :
        'Enter the physical count from your cutover record.');
    } else {
      if (message.ok && message.result?.ok === true) {
        const receipt = unresolved;
        sessionStorage.removeItem(sessionKey);
        unresolved = null;
        saved = true;
        field('close').focus();
        status(receipt.input.mode === 'CONFIRM_COST' ? (receipt.input.unitCostScaled === 0
          ? 'Opening cost confirmed at MYR 0.0000 per CTN.' : 'Opening cost confirmed.') :
          number(message.result.added) + ' CTN added. Opening count ' + number(message.result.counted) + ' CTN.');
        parent.postMessage({ type: 'FINANCE_OPENING_STOCK_REFRESH', company }, origin);
      } else if (message.result?.rejected === true) {
        sessionStorage.removeItem(sessionKey);
        unresolved = null;
        preview = null;
        status(message.error);
      } else {
        status(message.error || 'Receipt unconfirmed. Retry the same save.');
      }
    }
    refreshForm();
  });
  send('ACCESS');
})();
