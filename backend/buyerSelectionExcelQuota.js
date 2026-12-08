import { createHash, randomUUID } from 'crypto';

export const buyerSelectionExportWindowMs = 30 * 86400000;
const readOptions = { suppressAuth: true, consistentRead: true };

export function buyerSelectionExportLimit(customer) {
  const limit = Number(customer.selectionLimit);
  return [100, 300, 500, 700].includes(limit) ? limit : 100;
}

export function planBuyerSelectionExport({ activeIds, eligibleIds, usage, limit, now }) {
  const recent = new Map();
  for (const [id, exportedAt] of Object.entries(usage)) {
    if (!id || !Number.isFinite(exportedAt) || exportedAt > now) {
      throw Error('Excel export quota could not be verified.');
    }
    if (exportedAt > now - buyerSelectionExportWindowMs) recent.set(id, exportedAt);
  }
  const previousIds = [...recent.keys()].filter(id => eligibleIds.has(id)).slice(0, limit);
  const available = Math.max(0, limit - recent.size);
  const newIds = [...new Set(activeIds)]
    .filter(id => eligibleIds.has(id) && !recent.has(id)).slice(0, available);

  for (const id of [...previousIds, ...newIds]) recent.set(id, now);
  return { previousIds, newIds, usage: Object.fromEntries(recent) };
}

export function createBuyerSelectionExportQuota({ data, patch, collection, now = Date.now }) {
  async function read(key) {
    const result = await data.query(collection).eq('_id', key).limit(1).find(readOptions);
    const row = result.items[0];
    if (row && (!Number.isSafeInteger(row.version) || row.version < 1 || !row.usage || typeof row.usage !== 'object' || Array.isArray(row.usage))) {
      throw Error('Excel export quota could not be verified.');
    }
    return row;
  }

  return async function prepareBuyerSelectionExport(customerId, prepare) {
    const key = createHash('sha256').update('buyer-selection-excel:' + customerId).digest('hex').slice(0, 32);
    for (let attempt = 0; attempt < 6; attempt++) {
      const row = await read(key);
      const version = row?.version ?? 0;
      const previousUsage = row?.usage ?? {};
      const prepared = await prepare(previousUsage, now());
      const fields = { version: version + 1, usage: prepared.usage, denials: {}, nextAlertAt: 0, reservationId: randomUUID() };
      if (!version) {
        try {
          await data.insert(collection, { _id: key, ...fields }, { suppressAuth: true });
          return prepared.file;
        } catch (error) {
          if (await read(key)) continue;
          throw error;
        }
      }
      const updates = Object.entries(fields).map(([fieldPath, value]) => ({ fieldPath, action: 'SET_FIELD', value }));
      try {
        const saved = await patch(collection, key, updates, { condition: { version: { $eq: version } } });
        if (saved?.version === fields.version && saved.reservationId === fields.reservationId) return prepared.file;
      } catch (error) {
        const current = await read(key);
        if (current?.version === fields.version && current.reservationId === fields.reservationId) return prepared.file;
        if (!current || current.version === version) throw error;
      }
    }
    throw Error('Another company member is downloading this list. Please try again.');
  };
}
