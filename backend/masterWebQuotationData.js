import wixData from 'wix-data';
import { readBuyerExcelActivity } from 'backend/buyerExcelActivity.js';
import { createMasterQuoteProjection, matchesPublishedCartonPrice, presentMasterQuote } from 'backend/masterQuoteProjection.js';
import { isWebQuotationCustomer, isWebQuotationReady } from 'backend/webQuotationCustomer.js';

const readOptions = { suppressAuth: true, consistentRead: true };
const writeOptions = { suppressAuth: true };
const revisionCollection = 'MasterWebQuotePublications';
const queryCustomer = () => wixData.query('WixCustomers');
const querySelection = () => wixData.query('WixBuyerListItems');
const queryQuotes = customerId => wixData.query(revisionCollection).eq('customerId', customerId);
const text = value => String(value ?? '').trim();
const cartonQuantity = value => {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const quantity = Number(value);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
};

async function rows(query) {
  const result = [];
  let page = await query.limit(1000).find(readOptions);
  result.push(...page.items);
  while (page.hasNext()) {
    page = await page.next();
    result.push(...page.items);
  }
  return result;
}

async function one(query) {
  const { items } = await query.limit(2).find(readOptions);
  if (items.length > 1) throw Error('Duplicate quotation data requires review.');
  return items[0] ?? null;
}

export async function readBuyerSignInSample(customerIds) {
  if (!customerIds.length) return null;
  try {
    const row = await one(wixData.query('BuyerLoginRegionPilot').eq('_id', 'buyer-login-region-pilot-20261205'));
    if (!row || !customerIds.includes(row.customerId)) return null;
    const at = row.loginAt instanceof Date ? row.loginAt.getTime() : Date.parse(row.loginAt);
    if (!Number.isFinite(at) || !/^[A-Z]{2}$/.test(row.countryCode) ||
        ['XX', 'ZZ'].includes(row.countryCode) || typeof row.timeZone !== 'string' || !row.timeZone) return null;
    new Intl.DateTimeFormat('en', { timeZone: row.timeZone });
    return { customerId: row.customerId, loginAt: new Date(at).toISOString(),
      timeZone: row.timeZone, countryCode: row.countryCode };
  } catch {
    return null;
  }
}

function payload(record) {
  if (record.payload && typeof record.payload === 'object') return record.payload;
  return JSON.parse(record.payload || '{}');
}

function customerView(customer) {
  if (!isWebQuotationReady(customer)) return null;
  const preferredCurrency = text(customer.preferredCurrency || customer.tradingCurrency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(preferredCurrency)) return null;
  return { customerId: customer.customerId, name: text(customer.customerShortName || customer.title),
    fullName: text(customer.title), preferredCurrency, assignedStaffId: text(customer.assignedStaffId),
    quotationMode: 'WEB', webQuotationStatus: 'READY', accessStatus: 'ACTIVE' };
}

export function selectionEpoch(data) {
  return text(data.requoteRequestedAt || data.recoveredAt || data.selectionEpoch);
}

function selectionView(record, customerId, includeRemoved = false) {
  const data = payload(record);
  const barcode = text(data.unitBarcode || data.barcode);
  const removed = Boolean(record.removed || data.removed);
  if (data.customerId !== customerId || (!includeRemoved && removed) || !/^[0-9]{6,22}$/.test(barcode)) return null;
  return { id: record._id, customerId, barcode, name: text(data.itemName), packing: text(data.packingSize),
    imageUrl: text(data.imageUrl), selectionEpoch: selectionEpoch(data), productId: text(data.productId),
    fallbackEa: cartonQuantity(data.productReference?.eaPerCtn) ?? cartonQuantity(data.ea), removed };
}

async function packSelections(selections) {
  const products = new Map();
  const ids = [...new Set(selections.map(row => row.productId).filter(Boolean))];
  const batches = [];
  for (let index = 0; index < ids.length; index += 100) {
    batches.push(ids.slice(index, index + 100));
  }
  const concurrentBatches = 3;
  for (let index = 0; index < batches.length; index += concurrentBatches) {
    const pages = await Promise.all(batches.slice(index, index + concurrentBatches).map(batch =>
      wixData.query('FMCGMALAYSIA').hasSome('_id', batch).limit(100).find(readOptions)
    ));
    for (const { items } of pages) {
      for (const item of items) products.set(item._id, item);
    }
  }
  return selections.map(({ productId, fallbackEa, ...row }) => {
    const product = products.get(productId);
    const matches = product && text(product.barcode) === row.barcode;
    const ea = matches ? cartonQuantity(product.ea) ?? cartonQuantity(product.price) ?? fallbackEa : fallbackEa;
    return { ...row, ea,
      ...(matches && Number.isFinite(Number(product.m3Ctn)) && Number(product.m3Ctn) > 0 ? { cbmPerCtn: Number(product.m3Ctn) } : {}),
      ...(matches && text(product.pointBaseSortId) ? { sortId: text(product.pointBaseSortId) } : {}) };
  });
}

async function readContext(customerId, selectionId, includeRemoved = false) {
  const customer = customerView(await one(queryCustomer().eq('customerId', customerId)));
  if (!customer) return {};
  const record = await one(querySelection().eq('customerId', customerId).eq('_id', selectionId));
  const selection = record && selectionView(record, customerId, includeRemoved);
  return { customer, selection: selection ? (await packSelections([selection]))[0] : null };
}

export async function readMasterWebQuotationData({ action, customerId, customerIds, selectionId }) {
  if (action === 'dashboard-selections') {
    const scope = new Set(customerIds);
    const batch = [];
    const selectedAt = new Map();
    const [records, buyerSignIn, buyerExcelActivity] = await Promise.all([
      rows(querySelection().hasSome('customerId', [...scope])),
      readBuyerSignInSample([...scope]),
      readBuyerExcelActivity([...scope])
    ]);
    for (const record of records) {
      if (!scope.has(record.customerId) || record.removed) continue;
      const selection = selectionView(record, record.customerId);
      if (!selection) continue;
      const data = payload(record);
      const timestamp = Date.parse(data.selectedAt);
      if (data.selectedByType === 'CUSTOMER_USER' && Number.isFinite(timestamp)) selectedAt.set(record._id, timestamp);
      batch.push(selection);
    }
    const selections = await packSelections(batch);
    return { selections: selections.map(({ id, customerId, barcode, ea, selectionEpoch }) => ({
      id, customerId, barcode, ea, selectionEpoch, selectedAt: selectedAt.get(id) ?? null
    })), ...(buyerSignIn ? { buyerSignIn } : {}), buyerExcelActivity };
  }
  if (action === 'selection-counts') {
    const ids = [...new Set(customerIds)];
    const counts = new Map(ids.map(id => [id, 0]));
    for (let index = 0; index < ids.length; index += 100) {
      const group = new Set(ids.slice(index, index + 100));
      const records = await rows(querySelection().hasSome('customerId', [...group]));
      for (const record of records) {
        if (!group.has(record.customerId) || record.removed) continue;
        const data = payload(record);
        if (data.customerId === record.customerId && !data.removed) {
          counts.set(record.customerId, counts.get(record.customerId) + 1);
        }
      }
    }
    return { counts: [...counts].map(([customerId, selectionCount]) => ({ customerId, selectionCount })) };
  }
  if (action === 'customers') {
    if (customerIds?.length === 0) return { customers: [] };
    const active = () => queryCustomer().eq('quotationMode', 'WEB').eq('webQuotationStatus', 'READY');
    const customers = [];
    if (customerIds === null) customers.push(...await rows(active()));
    else for (let index = 0; index < customerIds.length; index += 100) {
      customers.push(...await rows(active().hasSome('customerId', customerIds.slice(index, index + 100))));
    }
    return { customers: customers.map(customerView).filter(Boolean) };
  }
  if (action === 'selection') return readContext(customerId, selectionId);
  const customer = customerView(await one(queryCustomer().eq('customerId', customerId)));
  if (action === 'customer') return { customer };
  if (action !== 'selections' || !customer) throw Error('Quotation data is unavailable.');
  const selections = (await rows(querySelection().eq('customerId', customerId))).map(row => selectionView(row, customerId)).filter(Boolean);
  return { customer, selections: await packSelections(selections) };
}

export const acceptMasterWebQuotation = createMasterQuoteProjection({
  readContext: (customerId, selectionId) => readContext(customerId, selectionId, true),
  read: id => one(wixData.query(revisionCollection).eq('_id', id)),
  latest: async (customerId, selectionId) => (await queryQuotes(customerId).eq('selectionId', selectionId)
    .descending('version').limit(1).find(readOptions)).items[0] ?? null,
  insert: row => wixData.insert(revisionCollection, row, writeOptions)
});

export async function applyWebQuotations(customer, selections) {
  if (!isWebQuotationCustomer(customer)) return selections;
  if (!isWebQuotationReady(customer)) throw Error('Your web quotation workspace is not ready.');
  const { customerId } = customer;
  const ids = [...new Set(selections.filter(row => !row.removed).map(row => row.id))];
  const quotes = new Map();
  for (let index = 0; index < ids.length; index += 100) {
    const group = ids.slice(index, index + 100);
    const remaining = new Set(group);
    let page = await queryQuotes(customerId).hasSome('selectionId', group).descending('version').limit(1000).find(readOptions);
    while (true) {
      for (const quote of page.items) {
        if (quote.customerId !== customerId) throw Error('Unexpected quotation customer.');
        if (remaining.delete(quote.selectionId)) quotes.set(quote.selectionId, quote);
      }
      if (!remaining.size || !page.hasNext()) break;
      page = await page.next();
    }
  }
  const currency = text(customer.preferredCurrency || customer.tradingCurrency).toUpperCase();
  return selections.map(row => {
    const quote = quotes.get(row.id);
    const base = { ...row, quoteActive: false, quoteStatus: row.removed ? 'REMOVED' : 'RFQ',
      vipPriceEa: 0, vipPriceCtn: 0, vipPrice: 0, quotePerPc: 0, quotePerCtn: 0, vipCurrency: '', quoteEffectiveAt: '' };
    const ea = row.catalogueEa ?? row.ea;
    if (!quote?.enabled || currency !== quote.currency || !matchesPublishedCartonPrice(quote, ea)) return base;
    const result = presentMasterQuote({ ...base, selectionEpoch: selectionEpoch(row) }, quote);
    if (!result.quoteActive) return base;
    const { selectionEpoch: _epoch, ...released } = result;
    const createdAt = quote._createdDate instanceof Date ? quote._createdDate.getTime()
      : typeof quote._createdDate === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(quote._createdDate) ? Date.parse(quote._createdDate) : NaN;
    return { ...released, quoteEffectiveAt: `WEB-${quote.version}`,
      quotePublishedAt: Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : '' };
  });
}
