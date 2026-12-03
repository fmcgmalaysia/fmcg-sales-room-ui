const KEY = /^[A-Za-z0-9_-]{1,120}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIRECTORY = new Set(['customers', 'selection-counts', 'dashboard']);
const ACTIONS = new Set([...DIRECTORY, 'dashboard-risk', 'quotes', 'quote-current-costs', 'purchase-history', 'cost', 'cost-status', 'draft', 'save-note', 'publish']);

function editInput(action, input) {
  if (!input || typeof input.selectionId !== 'string' || !KEY.test(input.selectionId) ||
      !Number.isSafeInteger(input.revision) || input.revision < 0 ||
      typeof input.requestId !== 'string' || !UUID.test(input.requestId)) return null;

  const write = { selectionId: input.selectionId, revision: input.revision, requestId: input.requestId };
  if (action !== 'save-note' && input.draftRevision !== undefined) {
    if (!Number.isSafeInteger(input.draftRevision) || input.draftRevision < 0) return null;
    write.draftRevision = input.draftRevision;
  }
  const { selectionEpoch } = input;
  if (selectionEpoch !== undefined) {
    if (typeof selectionEpoch !== 'string' || selectionEpoch.length > 30 ||
        (selectionEpoch && !Number.isFinite(Date.parse(selectionEpoch)))) return null;
    write.selectionEpoch = selectionEpoch;
  }
  if (action === 'publish') return typeof input.enabled === 'boolean' ? { ...write, enabled: input.enabled } : null;
  if (action === 'save-note') return typeof input.text === 'string' && input.text.length <= 160 &&
    typeof input.previousText === 'string' && input.previousText.length <= 160
    ? { ...write, text: input.text, previousText: input.previousText } : null;
  const fields = input.input;
  if (!fields || !['EA', 'GP'].includes(fields.mode) || !Number.isFinite(fields.value)) return null;
  return { ...write, input: { mode: fields.mode, value: fields.value } };
}

// Use this only on the dedicated Quotations component, with the page's server
// action. The server action must independently check staff and customer access.
export function connectMasterQuotationFrame(frame, run) {
  frame.onMessage(async ({ data }) => {
    if (data?.type !== 'MASTER_QUOTATION_REQUEST' ||
        typeof data.requestId !== 'string' || !UUID.test(data.requestId) || !ACTIONS.has(data.action) ||
        typeof data.customerId !== 'string' ||
        (DIRECTORY.has(data.action) ? data.customerId !== '' : !KEY.test(data.customerId))) return;

    const { requestId, customerId, action } = data;
    const envelope = { type: 'MASTER_QUOTATION_RESULT', requestId, customerId, action };
    const editing = action === 'draft' || action === 'save-note' || action === 'publish';
    const costRead = action === 'cost' || action === 'cost-status';
    let input = editing ? editInput(action, data.input) : costRead && UUID.test(data.input?.requestId || '') ? { requestId: data.input.requestId } : undefined;
    if (action === 'quotes' && data.input?.deferCosts === true) input = { deferCosts: true };
    if (action === 'purchase-history') {
      const products = data.input?.products;
      if (!Array.isArray(products) || products.length > 1000 || products.some(product =>
        typeof product?.barcode !== 'string' || !/^[0-9]{6,22}$/.test(product.barcode) ||
        !Number.isSafeInteger(product.ea) || product.ea < 1)) return;
      input = { products: products.map(({ barcode, ea }) => ({ barcode, ea })) };
    }
    if ((editing || costRead) && !input) {
      frame.postMessage({ ...envelope, ok: false, error: 'Review the quotation inputs and try again.' });
      return;
    }
    try {
      const result = action === 'dashboard' || action === 'dashboard-risk'
        ? await run(action, customerId)
        : await run(action, customerId, input);
      if (result?.accessDenied === true) {
        frame.postMessage({ ...envelope, ok: false, accessDenied: true, error: 'Your staff access could not be confirmed.' });
        return;
      }
      frame.postMessage({ ...envelope, ok: true, result });
    } catch (error) {
      if (costRead) {
        const code = String(error?.code || '');
        console.warn('MASTER_QUOTATION_COST_CONFIRMING', requestId,
          /^[A-Z][A-Z0-9_]{2,63}$/.test(code) ? code : 'UNCONFIRMED');
        frame.postMessage({ ...envelope, ok: true, result: { pending: true } });
        return;
      }
      const priceMessage = action !== 'save-note' && [
        'This quotation changed. Review the current staff draft.',
        'Reload Quotations to use the current draft version.'
      ].includes(error?.message) ? error.message : 'The quotation action could not be confirmed.';
      frame.postMessage({ ...envelope, ok: false, error: priceMessage });
    }
  });
}
