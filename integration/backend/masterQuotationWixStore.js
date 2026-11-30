import { createMasterQuotationRevisionStore } from 'backend/masterQuotationRevisionStore.js';
import { createHash } from 'crypto';

const READ = { suppressAuth: true, consistentRead: true };
const WRITE = { suppressAuth: true };
const BATCH_SIZE = 100;

function noteRecord(customerId, selectionId, selectionEpoch, text) {
  const _id = 'qn_' + createHash('sha256').update(JSON.stringify([customerId, selectionId])).digest('hex').slice(0, 29);
  return { _id, customerId, selectionId, selectionEpoch, text };
}

// Pass the name of the preconfigured private collection at deployment, never from the browser.
export function createMasterQuotationWixStore(wixData, collection) {
  const byCustomer = customerId => wixData.query(collection).eq('customerId', customerId);
  const store = createMasterQuotationRevisionStore({
    insert: row => wixData.insert(collection, row, WRITE),
    read: async id => (await wixData.query(collection).eq('_id', id).limit(1).find(READ)).items[0] ?? null,
    latest: async (customerId, selectionId) => (await byCustomer(customerId).eq('selectionId', selectionId)
      .descending('revision').limit(1).find(READ)).items[0] ?? null
  });

  return {
    ...store,
    async notesFor(customerId, selectionIds) {
      const result = new Map();
      const ids = [...new Set(selectionIds)];
      for (let start = 0; start < ids.length; start += BATCH_SIZE) {
        const page = await wixData.query('MasterQuotationNotes').eq('customerId', customerId)
          .hasSome('selectionId', ids.slice(start, start + BATCH_SIZE)).limit(BATCH_SIZE).find(READ);
        for (const item of page.items) result.set(item.selectionId, item);
      }
      return result;
    },
    async writeNote(customerId, selectionId, selectionEpoch, text) {
      await wixData.save('MasterQuotationNotes', noteRecord(customerId, selectionId, selectionEpoch, text), WRITE);
    },
    async preserveLegacyNote(customerId, selectionId, note) {
      const record = noteRecord(customerId, selectionId, note.selectionEpoch ?? '', note.text);
      try { await wixData.insert('MasterQuotationNotes', record, WRITE); }
      catch (error) {
        const saved = (await wixData.query('MasterQuotationNotes').eq('_id', record._id).limit(1).find(READ)).items[0];
        if (saved?.customerId !== customerId || saved.selectionId !== selectionId) throw error;
      }
    },
    async latestFor(customerId, selectionIds) {
      const ids = [...new Set(selectionIds)];
      const versions = new Map();
      for (let i = 0; i < ids.length; i += BATCH_SIZE) {
        const batch = ids.slice(i, i + BATCH_SIZE);
        const remaining = new Set(batch);
        let result = await byCustomer(customerId).hasSome('selectionId', batch).descending('revision').limit(1000).find(READ);
        while (true) {
          for (const row of result.items) {
            if (row.customerId !== customerId) throw Error('Unexpected customer quotation.');
            if (!remaining.delete(row.selectionId)) continue;
            versions.set(row.selectionId, row);
          }
          if (!remaining.size || !result.hasNext()) break;
          result = await result.next();
        }
      }
      return versions;
    }
  };
}
