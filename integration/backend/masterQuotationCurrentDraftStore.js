import { createHash } from 'crypto';

const readOptions = { suppressAuth: true, consistentRead: true };
const writeOptions = { suppressAuth: true };
const collection = 'MasterQuotationCurrentDrafts';
const batchSize = 100;

export const draftConflictMessage = 'This quotation changed. Review the current staff draft.';

function draftId(customerId, selectionId) {
  const hash = createHash('sha256').update(JSON.stringify([customerId, selectionId])).digest('hex');
  return `mq_draft_${hash.slice(0, 24)}`;
}

function matches(item, next) {
  return item?._id === next._id && item.customerId === next.customerId && item.selectionId === next.selectionId &&
    item.selectionEpoch === next.selectionEpoch && item.revision === next.revision &&
    item.requestId === next.requestId && item.fingerprint === next.fingerprint;
}

// patchItem must apply the filter atomically in Wix Data. A read followed by
// wixData.update would allow two staff members to overwrite the same draft.
export function createMasterQuotationCurrentDraftStore(wixData, patchItem) {
  const byCustomer = customerId => wixData.query(collection).eq('customerId', customerId);

  async function latest(customerId, selectionId) {
    const result = await byCustomer(customerId).eq('_id', draftId(customerId, selectionId)).limit(1).find(readOptions);
    return result.items[0] ?? null;
  }

  async function latestFor(customerId, selectionIds) {
    const ids = [...new Set(selectionIds)];
    const drafts = new Map();
    for (let offset = 0; offset < ids.length; offset += batchSize) {
      const batch = ids.slice(offset, offset + batchSize);
      const result = await byCustomer(customerId).hasSome('selectionId', batch).limit(batchSize).find(readOptions);
      for (const item of result.items) {
        if (item.customerId !== customerId || item._id !== draftId(customerId, item.selectionId) || !batch.includes(item.selectionId)) {
          throw Error('Unexpected quotation draft.');
        }
        drafts.set(item.selectionId, item);
      }
    }
    return drafts;
  }

  async function write({ expectedRevision, ...draft }) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
      throw Error('Invalid quotation draft version.');
    }
    const { customerId, selectionId } = draft;
    const _id = draftId(customerId, selectionId);
    const next = { ...draft, _id, revision: expectedRevision + 1 };
    let cause;
    try {
      const saved = expectedRevision === 0
        ? await wixData.insert(collection, next, writeOptions)
        : await patchItem(collection, _id, Object.entries(next).filter(([name]) => name !== '_id').map(([fieldPath, value]) =>
          ({ fieldPath, action: 'SET_FIELD', value })), { condition: { revision: { $eq: expectedRevision } } });
      if (matches(saved, next)) return saved;
    } catch (error) { cause = error; }
    const current = await latest(customerId, selectionId);
    if (matches(current, next)) return current;
    if ((current?.revision ?? 0) !== expectedRevision) throw Error(draftConflictMessage);
    throw cause ?? Error('The price save could not be confirmed.');
  }

  return { latest, latestFor, write };
}
