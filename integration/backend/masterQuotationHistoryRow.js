import { createHash } from 'crypto';
import { Buffer } from 'buffer';

// Keep enough room for Wix-managed fields and a recoverable publication acknowledgement.
const maxBytes = 400 * 1024;
const slotLimit = 330 * 1024;
const conflict = () => Error('This quotation changed. Review the current staff draft.');

export function idFor(customerId, selectionId) {
  return 'mq_product_' + createHash('sha256').update(JSON.stringify([customerId, selectionId])).digest('hex').slice(0, 24);
}

function belongs(row, customerId, selectionId) {
  return row?.customerId === customerId && row.selectionId === selectionId;
}

export function prepareQuotationHistoryRow(customerId, selectionId, revisions, draft = null) {
  if (!customerId || !selectionId || !Array.isArray(revisions)) throw Error('Invalid quotation history.');
  const ordered = revisions.slice().sort((a, b) => a.revision - b.revision);
  if (ordered.some((row, index) => row.revision !== index + 1 || !belongs(row, customerId, selectionId) ||
      !row.commandId || !row.fingerprint || !row.snapshot) ||
      (draft && (!belongs(draft, customerId, selectionId) || !Number.isSafeInteger(draft.revision) || draft.revision < 1 ||
        !draft.requestId || !draft.fingerprint || !draft.draft))) {
    throw Error('Quotation history is inconsistent. Review the stored revisions.');
  }
  const history = {
    _id: idFor(customerId, selectionId), customerId, selectionId, generation: 1,
    quote: ordered.at(-1) || null, quotationRevisions: ordered,
    draft, draftRevisions: draft ? [draft] : []
  };
  assertCapacity(history, maxBytes);
  return history;
}

function assertCapacity(row, limit) {
  if (Buffer.byteLength(JSON.stringify(row), 'utf8') > limit) {
    throw Error('Quotation history needs archiving before another change can be saved.');
  }
}

function sameWrite(previous, next, key) {
  return previous?.revision === next.revision && previous[key] === next[key] && previous.fingerprint === next.fingerprint;
}

// The repository must apply replacement atomically only when generation equals expectedGeneration.
// A migration may seed the row from legacy data before any production consumer switches.
export function createQuotationHistoryRowStore({ read, compareAndSet }) {
  async function latestRow(customerId, selectionId) {
    const id = idFor(customerId, selectionId);
    const row = await read(id);
    if (row && (row._id !== id || !belongs(row, customerId, selectionId))) throw Error('Unexpected quotation history.');
    return row;
  }

  async function commit(input, draftWrite) {
    const { customerId, selectionId, expectedRevision } = input;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
      throw Error('Invalid quotation version.');
    }
    const versionKey = draftWrite ? 'draft' : 'quote';
    const historyKey = draftWrite ? 'draftRevisions' : 'quotationRevisions';
    const commandKey = draftWrite ? 'requestId' : 'commandId';
    const { expectedDraftRevision, expectedQuoteRevision, expectedRevision: ignoredRevision, ...entry } = input;
    if (!customerId || !selectionId || !entry[commandKey] || !entry.fingerprint ||
        !(draftWrite ? entry.draft : entry.snapshot)) throw Error('Invalid quotation history update.');
    const next = { ...entry, revision: expectedRevision + 1 };
    const row = await latestRow(customerId, selectionId);
    if (!row) throw Error('Quotation history has not been initialized.');
    const historical = current => current?.[historyKey].find(event => event.revision === next.revision);
    if (sameWrite(historical(row), next, commandKey)) return historical(row);
    if ((row[versionKey]?.revision ?? 0) !== expectedRevision ||
        (expectedDraftRevision !== undefined && (row.draft?.revision ?? 0) !== expectedDraftRevision) ||
        (expectedQuoteRevision !== undefined && (row.quote?.revision ?? 0) !== expectedQuoteRevision) ||
        (draftWrite && row.quote?.snapshot?.pending)) throw conflict();

    const updated = { ...row, generation: row.generation + 1, [versionKey]: next, [historyKey]: [...row[historyKey], next] };
    const acknowledgement = !draftWrite && Boolean(row.quote?.snapshot?.pending) && !next.snapshot?.pending &&
      row.quote.commandId === next.commandId;
    assertCapacity(updated, acknowledgement ? maxBytes : slotLimit);

    let failure;
    try {
      const saved = await compareAndSet(updated, row.generation, [versionKey, historyKey, 'generation']);
      if (sameWrite(historical(saved), next, commandKey)) return historical(saved);
    } catch (error) { failure = error; }
    const current = await latestRow(customerId, selectionId);
    if (sameWrite(historical(current), next, commandKey)) return historical(current);
    if (current?.generation !== row.generation) throw conflict();
    throw failure ?? Error('The quotation change could not be confirmed.');
  }

  return {
    latestRow,
    async latest(customerId, selectionId) {
      return (await latestRow(customerId, selectionId))?.quote ?? null;
    },
    async at(customerId, selectionId, revision) {
      const row = await latestRow(customerId, selectionId);
      return row?.quotationRevisions[revision - 1] ?? null;
    },
    append: input => commit(input, false),
    writeDraft: input => commit(input, true)
  };
}
