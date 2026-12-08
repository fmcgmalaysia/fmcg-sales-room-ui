import wixData from 'wix-data';
import { auth } from '@wix/essentials';
import { items } from '@wix/data';
import { createHash } from 'crypto';
import { getSecret } from 'wix-secrets-backend';
import { createFmcgSalesOrderReceiver } from 'backend/masterQuoteTransport.js';
import { readAcceptedSalesBatches, submitNctSalesOrder } from 'backend/nctSalesIntake.js';

const ORDERS = 'WixBuyerOrders', LINES = 'WixBuyerOrderLines', AUDIT = 'WixOrderAudit';
const readOptions = { suppressAuth: true, consistentRead: true }, writeOptions = { suppressAuth: true };
const text = value => String(value ?? '').trim();
const parse = record => JSON.parse(record.payload);
const cartons = line => line.effectiveRequestedQtyCtn ?? line.requestedQtyCtn ?? line.quantityCtn;
const cents = line => Math.round((line.salesAgreedCartonPrice ?? line.lockedPriceCtn ?? line.lockedUnitPrice) * 100);
const amount = line => cartons(line) * cents(line);
const orderLocked = order => Boolean(order.destination || order.submittedAt || order.masterReceipt);
const reviewable = order => !order.receiptOnly && order.isComplete === true &&
  ['CONFIRMED', 'PROFORMA REQUESTED'].includes(text(order.status).toUpperCase());

async function one(query) {
  const { items: records } = await query.limit(2).find(readOptions);
  if (records.length > 1) throw Error('Order record is ambiguous.');
  return records[0] || null;
}

async function scopedOrders(customerId, orderId) {
  const record = await one(wixData.query(ORDERS).eq('customerId', customerId).eq('orderId', orderId));
  if (!record) throw Error('Order is unavailable in this customer account.');
  const data = parse(record);
  if (data.customerId !== customerId || data.orderId !== orderId || data.receiptOnly || data.isComplete !== true) {
    throw Error('Order identity could not be confirmed.');
  }
  return { record, data };
}

async function scopedLines(customerId, orderId) {
  let page = await wixData.query(LINES).eq('customerId', customerId).eq('orderId', orderId).limit(1000).find(readOptions);
  const result = [];
  while (true) {
    for (const record of page.items) {
      const data = parse(record);
      if (data.customerId !== customerId || data.orderId !== orderId) throw Error('Order line identity changed.');
      if (!data.addedToOrderId) result.push({ record, data });
    }
    if (!page.hasNext()) break;
    page = await page.next();
  }
  result.sort((a, b) => text(a.data.lineId).localeCompare(text(b.data.lineId)));
  if (new Set(result.map(row => row.data.lineId)).size !== result.length) throw Error('Duplicate order line.');
  return result;
}

async function readReview(input) {
  const { data: order } = await scopedOrders(input.customerId, input.orderId);
  const [entries, batches, lock] = await Promise.all([
    scopedLines(input.customerId, input.orderId),
    readAcceptedSalesBatches(order),
    one(wixData.query(AUDIT).eq('_id', 'ORDER-LOCK-' + input.orderId))
  ]);
  const transferred = new Map(batches.flatMap(batch => batch.lineIds.map(lineId => [lineId, batch.receipt])));
  const held = lock && parse(lock), prepared = held?.preparedBody;
  if (prepared && (prepared.orderId !== input.orderId || prepared.customerId !== input.customerId)) {
    throw Error('Pending order identity could not be confirmed.');
  }
  return {
    orderId: input.orderId, customerId: input.customerId, companyName: text(order.companyName),
    currency: text(order.currency), destination: order.destination || batches[0]?.receipt.destination || prepared?.destination || '',
    editable: reviewable(order) && !lock, locked: orderLocked(order), pendingBatch: prepared?.batchNumber !== undefined ? {
      destination: prepared.destination, requestId: prepared.batchRequestId,
      selection: prepared.lines.map(line => ({ lineId: line.sourceLineId, qtyCtn: line.qtyCtn,
        priceCents: Math.round(line.sellingPricePc * line.eaPerCtn * 100) }))
    } : null,
    lines: entries.map(({ data: line }) => ({
      lineId: line.lineId, selectionId: text(line.itemId), barcode: text(line.barcode), name: text(line.itemName),
      packing: text(line.packingSize), ea: line.eaPerCtn, qtyCtn: cartons(line), priceCents: cents(line),
      state: line.salesCancelledAt ? 'cancelled' : orderLocked(order) || transferred.has(line.lineId) ? 'submitted' : 'pending'
    }))
  };
}

async function applyLineReview(input) {
  const { customerId, orderId, lineId, staff, action, requestId } = input;
  const { data: before } = await scopedOrders(customerId, orderId);
  if (!reviewable(before) || orderLocked(before)) throw Error('This order is already locked.');
  const id = 'ORDER-LOCK-' + orderId, at = new Date().toISOString();
  const lock = await wixData.insert(AUDIT, { _id: id, title: id, payload: JSON.stringify({
    action: 'ORDER_MUTATION_LOCK', source: 'MASTER ORDER REVIEW', orderId, customerId, requestId, at
  }) }, writeOptions);
  let keepLock = false;
  try {
    const entry = await scopedOrders(customerId, orderId);
    if (!reviewable(entry.data) || orderLocked(entry.data)) throw Error('This order is already locked.');
    const [lines, batches] = await Promise.all([scopedLines(customerId, orderId), readAcceptedSalesBatches(entry.data)]);
    const row = lines.find(item => item.data.lineId === lineId);
    const line = row?.data;
    if (!line || batches.some(batch => batch.lineIds.includes(lineId))) throw Error('This item is already locked.');
    const auditId = 'SALE-REVIEW-' + createHash('sha256').update(JSON.stringify([orderId, action, lineId, requestId])).digest('hex').slice(0, 24);
    const existing = await one(wixData.query(AUDIT).eq('_id', auditId));
    if (existing) return;
    if (line.salesCancelledAt || cartons(line) !== input.previousQty || cents(line) !== input.previousCents) {
      throw Error('This item was changed. Refresh the order.');
    }
    const cancelled = action === 'remove-item';
    const nextCents = cancelled ? cents(line) : input.priceCents;
    const qty = cancelled ? 0 : cartons(line);
    const next = { ...line, ...(cancelled ? { salesCancelledAt: at, salesCancelledQtyCtn: cartons(line), originalQuantityCtn: line.originalQuantityCtn ?? line.quantityCtn,
      effectiveRequestedQtyCtn: 0, effectiveLineCbm: 0 } : { salesAgreedCartonPrice: nextCents / 100,
      originalLockedPriceCtn: line.originalLockedPriceCtn ?? cents(line) / 100,
      lockedPriceCtn: nextCents / 100, lockedUnitPrice: nextCents / 100, lockedUnitPriceEa: nextCents / 100 / line.eaPerCtn }),
      effectiveLineAmount: qty * nextCents / 100, updatedAt: at };
    const active = lines.map(item => item === row ? next : item.data);
    const nextOrder = { ...entry.data,
      effectiveTotalCartons: active.reduce((sum, item) => sum + cartons(item), 0),
      effectiveEstimatedTotal: active.reduce((sum, item) => sum + amount(item), 0) / 100,
      effectiveTotalCbm: active.reduce((sum, item) => sum + Number(item.effectiveLineCbm ?? item.totalCbm ?? item.lineCbm ?? 0), 0),
      revision: (Number(entry.data.revision) || 0) + 1, updatedAt: at };
    try {
      await wixData.update(LINES, { ...row.record, payload: JSON.stringify(next) }, writeOptions);
      await wixData.update(ORDERS, { ...entry.record, payload: JSON.stringify(nextOrder) }, writeOptions);
      await wixData.insert(AUDIT, { _id: auditId, title: auditId, payload: JSON.stringify({ auditId,
        action: cancelled ? 'SALES_ORDER_ITEM_REMOVED' : 'SALES_ORDER_PRICE_REFRESHED',
        orderId, customerId, actorStaffId: staff.staffId, actorName: staff.staffName, at,
        detail: { lineId, previousQuantityCtn: cartons(line), newQuantityCtn: qty,
          previousPriceCents: cents(line), newPriceCents: nextCents } }) }, writeOptions);
    } catch (error) {
      try {
        const saved = await one(wixData.query(AUDIT).eq('_id', auditId));
        if (saved) return;
        await wixData.update(LINES, row.record, writeOptions);
        await wixData.update(ORDERS, entry.record, writeOptions);
      } catch {
        keepLock = true;
        throw Error('This order change needs Admin review.');
      }
      throw error;
    }
  } finally {
    if (!keepLock) {
      await auth.elevate(items.bulkRemove)(AUDIT, [id], { condition: { payload: { $eq: lock.payload } } });
    }
  }
}

async function operate(input) {
  const { orderId, customerId, staff, action, destination, batchRequest } = input;
  if (action === 'read') return readReview(input);
  if (action === 'refresh-price' || action === 'remove-item') {
    await applyLineReview(input);
    return readReview(input);
  }
  const readPayloadRows = async collection => collection === ORDERS ? [await scopedOrders(customerId, orderId)]
    : collection === LINES ? scopedLines(customerId, orderId) : [];
  const receipt = await submitNctSalesOrder({ orderId, staff, destination, batchRequest,
    reconcileOnly: action === 'reconcile', readPayloadRows,
    authorizeCustomer: async id => { if (id !== customerId) throw Error('Order customer scope changed.'); },
    putPayload: async () => { throw Error('Legacy order mutation is unavailable in this workflow.'); }
  });
  return { ...await readReview(input), batchReceived: Boolean(receipt) };
}

export const receiveMasterSalesOrderReview = createFmcgSalesOrderReceiver({
  getSecret: () => getSecret('MASTER_WEB_QUOTATION_SHARED_SECRET'),
  operate
});
