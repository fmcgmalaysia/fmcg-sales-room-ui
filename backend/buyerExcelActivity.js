import { createHash } from 'crypto';
import wixData from 'wix-data';

const collection = 'BuyerExcelActivity';
const retentionMs = 30 * 86400000;
const writeOptions = { suppressAuth: true };
const readOptions = { suppressAuth: true, consistentRead: true };
const requestIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function writeBuyerExcelActivity(buyer, requestId) {
  if (buyer.actorType !== 'CUSTOMER_USER' || !buyer.customerId || !buyer.actorUserId ||
      typeof requestId !== 'string' || !requestIdPattern.test(requestId)) {
    return false;
  }
  const _id = createHash('sha256')
    .update(JSON.stringify([buyer.customerId, buyer.actorUserId, requestId.toLowerCase()]))
    .digest('hex').slice(0, 32);
  const name = String(buyer.actorName || '').trim();
  const event = {
    _id,
    customerId: buyer.customerId,
    buyerName: name && !name.includes('@') ? name.slice(0, 100) : '',
    occurredAt: new Date()
  };
  try {
    await wixData.insert(collection, event, writeOptions);
  } catch (error) {
    const existing = await wixData.get(collection, _id, readOptions).catch(() => null);
    if (!existing || existing.customerId !== buyer.customerId) throw error;
  }
  return true;
}

export async function readBuyerExcelActivity(customerIds, now = Date.now()) {
  const permitted = new Set(customerIds);
  const cutoff = now - retentionMs;
  const events = [];
  try {
    const ids = [...permitted];
    for (let offset = 0; offset < ids.length; offset += 100) {
      let page = await wixData.query(collection).hasSome('customerId', ids.slice(offset, offset + 100))
        .ge('occurredAt', new Date(cutoff)).le('occurredAt', new Date(now))
        .descending('occurredAt').limit(500).find(readOptions);
      for (;;) {
        for (const row of page.items) {
          const occurredAt = new Date(row.occurredAt).getTime();
          if (permitted.has(row.customerId) && occurredAt >= cutoff && occurredAt <= now) {
            events.push({ customerId: row.customerId, occurredAt, buyerName: String(row.buyerName || '') });
          }
        }
        if (!page.hasNext()) break;
        page = await page.next();
      }
    }
  } catch (error) {
    console.warn('Buyer Excel activity could not be read.', error?.code || '');
    return [];
  }
  return events;
}

export async function removeExpiredBuyerExcelActivity() {
  const cutoff = new Date(Date.now() - retentionMs);
  const { items } = await wixData.query(collection).lt('occurredAt', cutoff)
    .ascending('occurredAt').limit(500).find(readOptions);
  if (items.length) await wixData.bulkRemove(collection, items.map(event => event._id), writeOptions);
}
