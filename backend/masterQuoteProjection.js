import { createHash } from 'crypto';
import { isWebQuotationReady } from 'backend/webQuotationCustomer.js';

const idPattern = /^[A-Za-z0-9_-]{1,120}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const fields = ['customerId', 'selectionId', 'barcode', 'requestId', 'version', 'enabled', 'currency', 'priceEa', 'priceCtn'];
const validMoney = value => Number.isFinite(value) && value > 0;

export function matchesPublishedCartonPrice(quote, ea) {
  if (!Number.isSafeInteger(ea) || ea < 1) return false;
  const product = quote.priceEa * ea;
  const original = Number(product.toFixed(6));
  const rounded = Math.round(Math.round(product * 1e6) / 1e4) / 100;
  return validMoney(quote.priceCtn) && (quote.priceCtn === original || quote.priceCtn === rounded);
}

function priceInstruction(command) {
  const keys = Object.prototype.hasOwnProperty.call(command || {}, 'selectionEpoch') ? [...fields, 'selectionEpoch'] : fields;
  if (!command || Object.keys(command).length !== keys.length || keys.some(key => !Object.prototype.hasOwnProperty.call(command, key)) ||
      typeof command.customerId !== 'string' || !idPattern.test(command.customerId) ||
      typeof command.selectionId !== 'string' || !idPattern.test(command.selectionId) ||
      typeof command.barcode !== 'string' || !/^[0-9]{6,22}$/.test(command.barcode) ||
      typeof command.requestId !== 'string' || !uuid.test(command.requestId) ||
      !Number.isSafeInteger(command.version) || command.version < 1 || typeof command.enabled !== 'boolean' ||
      typeof command.currency !== 'string' || !/^[A-Z]{3}$/.test(command.currency) ||
      !validMoney(command.priceEa) || !validMoney(command.priceCtn) ||
      (command.selectionEpoch !== undefined && (typeof command.selectionEpoch !== 'string' || command.selectionEpoch.length > 30 ||
        (command.selectionEpoch && !Number.isFinite(Date.parse(command.selectionEpoch)))))) throw Error('Invalid quotation projection.');
  return Object.fromEntries(keys.map(key => [key, command[key]]));
}

// Called only after authenticating MASTER at the server endpoint. Keep the
// quote versions separate from selections so retries cannot overwrite a more
// recent price or a buyer's independent selection edit.
export function createMasterQuoteProjection({ readContext, latest, read, insert }) {
  return async function receive(command) {
    const quote = priceInstruction(command);
    const { customerId, selectionId, version, requestId } = quote;
    const _id = createHash('sha256').update(JSON.stringify([customerId, selectionId, version])).digest('hex').slice(0, 32);
    const fingerprint = createHash('sha256').update(JSON.stringify(quote)).digest('hex');
    const row = { _id, ...quote, fingerprint };
    let stored = await read(_id);
    if (!stored) {
      const { customer, selection } = await readContext(customerId, selectionId) || {};
      if (customer?.customerId !== customerId || !isWebQuotationReady(customer) || selection?.id !== selectionId ||
          selection.customerId !== customerId || selection.barcode !== quote.barcode) throw Error('Quotation selection is unavailable.');
      const currentEpoch = selection.selectionEpoch || '';
      const submittedEpoch = quote.selectionEpoch || '';
      const older = Boolean(currentEpoch) && (!submittedEpoch || Date.parse(currentEpoch) > Date.parse(submittedEpoch));
      if (currentEpoch !== submittedEpoch && !older) throw Error('Quotation selection is unavailable.');
      const superseded = Boolean(selection.removed) || older;
      if (!superseded && quote.enabled && (customer.preferredCurrency !== quote.currency ||
          !matchesPublishedCartonPrice(quote, selection.ea))) throw Error('Quotation selection is unavailable.');
      const current = await latest(customerId, selectionId);
      if ((current?.version ?? 0) + 1 !== version) throw Error('Quotation version is out of order.');
      try { stored = await insert(superseded ? { ...row, superseded: true } : row); }
      catch (error) {
        stored = await read(_id);
        if (!stored) throw error;
      }
    }
    if (stored._id !== _id || stored.fingerprint !== fingerprint || fields.some(key => stored[key] !== row[key]) ||
        (stored.selectionEpoch || '') !== (quote.selectionEpoch || '')) {
      throw Error('Quotation version conflicts with its receipt.');
    }
    const storedAt = Date.parse(stored._createdDate);
    return { ok: true, customerId, selectionId, version, requestId,
      ...(quote.enabled && !stored.superseded && Number.isFinite(storedAt) ? { publishedAt: new Date(storedAt).toISOString() } : {}),
      ...(stored.superseded ? { superseded: true } : {}) };
  };
}

export function presentMasterQuote(selection, quote) {
  if (!quote || quote.superseded || selection.removed || selection.customerId !== quote.customerId || selection.id !== quote.selectionId ||
      (selection.unitBarcode || selection.barcode) !== quote.barcode || (selection.selectionEpoch || '') !== (quote.selectionEpoch || '')) return selection;
  const vipPriceEa = quote.enabled ? quote.priceEa : 0;
  const vipPriceCtn = quote.enabled ? quote.priceCtn : 0;
  return { ...selection, quoteActive: quote.enabled, quoteStatus: quote.enabled ? 'VIEW QUOTE' : 'RFQ',
    vipPriceEa, vipPriceCtn, vipPrice: vipPriceCtn, quotePerPc: vipPriceEa, quotePerCtn: vipPriceCtn,
    vipCurrency: quote.enabled ? quote.currency : '' };
}
