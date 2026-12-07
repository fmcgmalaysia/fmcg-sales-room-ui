import { createMasterQuotationCurrentDraftStore } from 'backend/masterQuotationCurrentDraftStore.js';
import { createMasterQuotationWixStore } from 'backend/masterQuotationWixStore.js';
import { createQuotationHistoryRowStore, idFor, prepareQuotationHistoryRow } from 'backend/masterQuotationHistoryRow.js';

const collection = 'MasterQuotationProductHistory';
const legacyCollection = 'MasterQuotationRevisions';
const readOptions = { suppressAuth: true, consistentRead: true };
const writeOptions = { suppressAuth: true };

export function createMasterQuotationHistoryWixStore(wixData, patchItem) {
  const legacy = createMasterQuotationWixStore(wixData, legacyCollection);
  const legacyDrafts = createMasterQuotationCurrentDraftStore(wixData, patchItem);

  async function read(id) {
    return (await wixData.query(collection).eq('_id', id).limit(1).find(readOptions)).items[0] ?? null;
  }

  const store = createQuotationHistoryRowStore({
    read,
    compareAndSet: (row, generation, changedFields) => patchItem(collection, row._id,
      changedFields.map(fieldPath =>
        ({ fieldPath, action: 'SET_FIELD', value: row[fieldPath] })),
      { condition: { generation: { $eq: generation } } })
  });

  async function allLegacy(customerId, selectionId) {
    let page = await wixData.query(legacyCollection).eq('customerId', customerId).eq('selectionId', selectionId)
      .ascending('revision').limit(100).find(readOptions);
    const rows = [...page.items];
    while (page.hasNext()) {
      page = await page.next();
      rows.push(...page.items);
    }
    return rows;
  }

  // Initialize only when a protected write begins. New readers remain compatible with legacy data.
  // Enable this writer only when every production writer for these stores has been switched.
  async function ensure(customerId, selectionId) {
    if (await store.latestRow(customerId, selectionId)) return;
    const [existing, draft] = await Promise.all([
      allLegacy(customerId, selectionId), legacyDrafts.latest(customerId, selectionId)
    ]);
    const row = prepareQuotationHistoryRow(customerId, selectionId, existing, draft);
    try { await wixData.insert(collection, row, writeOptions); }
    catch (error) {
      if (!await store.latestRow(customerId, selectionId)) throw error;
    }
  }

  async function summaries(customerId, selectionIds, field, legacyStore) {
    const ids = [...new Set(selectionIds)];
    const found = new Map();
    const migrated = new Set();
    for (let offset = 0; offset < ids.length; offset += 100) {
      const batch = ids.slice(offset, offset + 100);
      const keys = batch.map(id => idFor(customerId, id));
      const page = await wixData.query(collection).eq('customerId', customerId).hasSome('_id', keys)
        .fields('_id', 'customerId', 'selectionId', field).limit(batch.length).find(readOptions);
      for (const row of page.items) {
        if (row.customerId !== customerId || !batch.includes(row.selectionId) ||
            row._id !== idFor(customerId, row.selectionId) || migrated.has(row.selectionId)) {
          throw Error('Unexpected quotation history.');
        }
        migrated.add(row.selectionId);
        if (row[field]) found.set(row.selectionId, row[field]);
      }
    }
    const missing = ids.filter(id => !migrated.has(id));
    if (missing.length) {
      const fallback = await legacyStore.latestFor(customerId, missing);
      for (const [id, value] of fallback) found.set(id, value);
    }
    return found;
  }

  return {
    revisions: {
      ...legacy,
      async latest(customerId, selectionId) {
        const row = await store.latestRow(customerId, selectionId);
        return row ? row.quote : legacy.latest(customerId, selectionId);
      },
      async at(customerId, selectionId, revision) {
        const row = await store.latestRow(customerId, selectionId);
        return row ? row.quotationRevisions[revision - 1] ?? null : legacy.at(customerId, selectionId, revision);
      },
      async append(input) {
        await ensure(input.customerId, input.selectionId);
        return store.append(input);
      },
      latestFor: (customerId, ids) => summaries(customerId, ids, 'quote', legacy)
    },
    currentDrafts: {
      async latest(customerId, selectionId) {
        const row = await store.latestRow(customerId, selectionId);
        return row ? row.draft : legacyDrafts.latest(customerId, selectionId);
      },
      async write(input) {
        await ensure(input.customerId, input.selectionId);
        return store.writeDraft(input);
      },
      latestFor: (customerId, ids) => summaries(customerId, ids, 'draft', legacyDrafts)
    }
  };
}
