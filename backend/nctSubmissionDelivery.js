import { buildNctSubmission } from 'backend/nctSubmissionPayload.js';
import { createHash } from 'crypto';

const clone = value => JSON.parse(JSON.stringify(value));
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
function verifiedReceipt(receipt, body) {
  if (receipt?.ok !== true || receipt.destination !== body.destination || receipt.orderId !== body.orderId ||
      receipt.submissionId !== body.submissionId || typeof receipt.receiptId !== 'string' || !receipt.receiptId ||
      !Number.isFinite(Date.parse(receipt.masterReceivedAt)) || !Array.isArray(receipt.taskIds) ||
      receipt.taskIds.length !== body.lines.length || new Set(receipt.taskIds).size !== body.lines.length ||
      receipt.taskIds.some(id => typeof id !== 'string' || !id) ||
      !Number.isSafeInteger(receipt.costErrorTaskCount) || receipt.costErrorTaskCount < 0 ||
      receipt.costErrorTaskCount > body.lines.length) throw new Error('Master has not confirmed complete receipt. Retry Submit to NCT for this same order.');
  return clone(receipt);
}

function normalizeBatchRequest(request) {
  if (!request || !/^[A-Za-z0-9_-]{16,80}$/.test(request.requestId || '') ||
      !Array.isArray(request.selection) || !request.selection.length || request.selection.length > 1000) {
    throw new Error('Select the products for this batch.');
  }
  const selection = request.selection.map(line => {
    if (typeof line?.lineId !== 'string' || !line.lineId.trim() || !Number.isSafeInteger(line.qtyCtn) ||
        line.qtyCtn <= 0 || !Number.isSafeInteger(line.priceCents) || line.priceCents <= 0) {
      throw new Error('Invalid reviewed order line.');
    }
    return { lineId: line.lineId.trim(), qtyCtn: line.qtyCtn, priceCents: line.priceCents };
  }).sort((a, b) => a.lineId.localeCompare(b.lineId));
  if (new Set(selection.map(line => line.lineId)).size !== selection.length) throw new Error('Duplicate selected order line.');
  return { requestId: request.requestId, selection,
    digest: createHash('sha256').update(JSON.stringify(selection)).digest('hex') };
}
function assertBatchRequest(body, request) {
  if (body.batchRequestId !== request?.requestId || body.batchRequestDigest !== request?.digest) {
    throw new Error('A different batch is being confirmed. Reopen this order before submitting.');
  }
}

/** Backend only. The caller must run existing active staff/customer authorization on EVERY call.
 * The adapter uses the existing ORDER-LOCK key so Buyer additions and Sales edits are blocked
 * while an uncertain delivery is outstanding. It never replaces another workflow's lock.
 */
export function createNctSubmissionDelivery({ store, loadSnapshot, deliver, lookupReceipt, now = () => new Date() }) {
  return async function submit({ orderId, staff, authorizeCustomer, destination = 'NCT', reconcileOnly = false, batchRequest }) {
    if (!['NCT', 'GHR'].includes(destination)) throw new Error('Invalid receiving company.');
    const initial = await store.readOrder(orderId);
    if (!initial || initial.data.orderId !== orderId || initial.data.receiptOnly) throw new Error('Open the active order, not its addition receipt.');
    await authorizeCustomer(initial.data.customerId);
    const request = batchRequest === undefined ? null : normalizeBatchRequest(batchRequest);
    const batches = initial.data.masterBatches || [];
    if (batches.length && !request) throw new Error('Open the batch review for this order.');
    if (batches.some(batch => batch.receipt.destination !== destination)) throw new Error('The order already belongs to a different receiving company.');
    const prior = request && batches.find(batch => batch.requestId === request.requestId);
    if (prior) {
      if (prior.digest !== request.digest) throw new Error('This batch request was already used for different lines.');
      const receipt = verifiedReceipt(prior.receipt, { orderId, destination, submissionId: prior.submissionId, lines: prior.lineIds });
      const lock = await store.readLock(orderId);
      if (lock?.preparedBody?.submissionId === receipt.submissionId) await store.releaseOwnLock(orderId, receipt.submissionId);
      return receipt;
    }
    if (initial.data.masterReceipt) {
      if (request) throw new Error('Order has already been transferred.');
      if (initial.data.destination !== destination || initial.data.nctSubmissionBody?.destination !== destination) throw new Error('Stored Master receipt identity conflict.');
      const receipt = verifiedReceipt(initial.data.masterReceipt, initial.data.nctSubmissionBody);
      await store.releaseOwnLock(orderId, receipt.submissionId);
      return receipt;
    }
    if (initial.data.destination || initial.data.submittedAt) throw new Error('Order has already been transferred.');
    if (reconcileOnly) {
      const saved = await store.readLock(orderId), body = saved?.preparedBody;
      if (!body) return null;
      if (saved.source !== 'NCT MASTER INTAKE' || saved.orderId !== orderId || saved.customerId !== initial.data.customerId ||
          body.orderId !== orderId || body.customerId !== initial.data.customerId || body.destination !== destination) throw new Error('Prepared submission identity conflict.');
      assertBatchRequest(body, request);
      const found = await lookupReceipt(clone(body));
      if (found?.ok === false && found.pending === true) return null;
      const receipt = verifiedReceipt(found, body);
      await store.writeAcceptedAuditOnce(body, receipt);
      await store.saveTransferred(orderId, body, receipt);
      await store.releaseOwnLock(orderId, body.submissionId);
      return receipt;
    }
    let lock, created = false;
    const proposal = { action: 'ORDER_MUTATION_LOCK', source: 'NCT MASTER INTAKE',
      orderId, customerId: initial.data.customerId, at: now().toISOString(), preparedBody: null };
    try { lock = await store.insertLock(orderId, proposal); created = true; }
    catch (error) { lock = await store.readLock(orderId); if (!lock) throw error; }
    if (lock.source !== 'NCT MASTER INTAKE' || lock.orderId !== orderId ||
        lock.customerId !== initial.data.customerId || (!created && !lock.preparedBody)) {
      throw new Error('This order is being updated or prepared. Retry this same order shortly.');
    }
    let body = lock.preparedBody, preparedWriteStarted = false;
    if (created) {
      try {
        const current = await store.readOrder(orderId);
        if (!current || current.data.customerId !== initial.data.customerId) throw new Error('Order identity changed.');
        const snapshot = await loadSnapshot(current.data, request);
        const batch = request ? { ...request, number: (current.data.masterBatches || []).length + 1 } : undefined;
        body = buildNctSubmission({ ...snapshot, order: current.data, staff, batch,
          submittedAt: lock.at, submissionId: destination + '-' + orderId + (batch ? '-' + batch.number : ''), destination });
        preparedWriteStarted = true;
        await store.savePrepared(orderId, { ...lock, preparedBody: clone(body) });
        // A confirmed readback is required BEFORE any request can reach Master.
        const saved = await store.readLock(orderId);
        if (!same(saved?.preparedBody, body)) throw new Error('The submission snapshot was not saved.');
      } catch (error) {
        // An uncertain snapshot write may already be visible to another retry. Never erase it.
        if (!preparedWriteStarted) await store.releaseOwnLock(orderId, '');
        else {
          try {
            const saved = await store.readLock(orderId);
            if (saved && !saved.preparedBody && saved.source === 'NCT MASTER INTAKE') {
              await store.releaseOwnLock(orderId, '');
            }
          } catch (_) { /* Preserve the lock until a confirmed read is available. */ }
        }
        throw error;
      }
    }
    body = clone(body);
    if (body.orderId !== orderId || body.customerId !== initial.data.customerId || body.destination !== destination) throw new Error('Prepared submission identity conflict. Retry the original receiving company.');
    assertBatchRequest(body, request);
    let receipt;
    try { receipt = verifiedReceipt(await deliver(body), body); }
    catch (error) {
      // Keep the saved snapshot and existing mutation lock. Do not guess whether Master received it.
      throw new Error('Master receipt is not confirmed. The order and its submitted quantities are preserved. Retry Submit to ' + destination + ' for this same order.');
    }
    await store.writeAcceptedAuditOnce(body, receipt);
    await store.saveTransferred(orderId, body, receipt);
    await store.releaseOwnLock(orderId, body.submissionId);
    return receipt;
  };
}
