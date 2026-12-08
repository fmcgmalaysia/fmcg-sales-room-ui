// Install only in the FMCGMALAYSIA source site backend. Existing auth and payload writers are injected.
import wixData from 'wix-data';
import { fetch } from 'wix-fetch';
import { getSecret } from 'wix-secrets-backend';
import { createHash } from 'crypto';
import { auth } from '@wix/essentials';
import { items } from '@wix/data';
import { createNctSubmissionDelivery } from 'backend/nctSubmissionDelivery.js';

const ORDERS = 'WixBuyerOrders', LINES = 'WixBuyerOrderLines', AUDIT = 'WixOrderAudit';
const MASTER_ENDPOINT = 'https://fmcg999.wixstudio.com/master/_functions/nctIntake';
const options = { suppressAuth: true, consistentRead: true };
const text = value => String(value == null ? '' : value).trim();
const data = row => row ? JSON.parse(row.payload) : null;
const lockId = id => 'ORDER-LOCK-' + id;
// Optional display metadata is captured once, before the immutable Submit request.
function submissionImage(value, depth = 0) {
  if (depth > 5 || value == null) return '';
  if (typeof value === 'object') {
    for (const candidate of [value.url, value.src, value.id, value.fileName, value.image, value.imageInfo?.url, value.imageInfo?.id, value.media?.url, value.media?.id]) {
      const resolved = submissionImage(candidate, depth + 1); if (resolved) return resolved;
    }
    return '';
  }
  const raw = text(value);
  try {
    if (raw.startsWith('{')) return submissionImage(JSON.parse(raw), depth + 1);
    const media = /^(?:wix:)?image:\/\/v1\/([^/#?]+)/i.exec(raw);
    if (media) return 'https://static.wixstatic.com/media/' + encodeURIComponent(decodeURIComponent(media[1]));
    if (/^[A-Za-z0-9_.~-]+\.(?:avif|gif|jpeg|jpg|png|webp)$/i.test(raw)) return 'https://static.wixstatic.com/media/' + encodeURIComponent(raw);
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch (_) { return ''; }
}
async function withSubmissionImages(lines, customerId) {
  // Order itemId is a selection-record ID, not the catalogue product ID.
  const byIds = async (collection, ids) => {
    const records = [];
    for (let i = 0; i < ids.length; i += 100) {
      const result = await wixData.query(collection).hasSome('_id', ids.slice(i, i + 100)).limit(100).find(options);
      records.push(...result.items);
    }
    return records;
  };
  try {
    const selections = await byIds('WixBuyerListItems', [...new Set(lines.map(line => text(line.itemId)).filter(Boolean))]);
    const owned = new Map();
    for (const record of selections) {
      let selected; try { selected = typeof record.payload === 'object' ? record.payload : data(record); } catch (_) { continue; }
      if (text(selected?.customerId) === text(customerId)) owned.set(record._id, selected);
    }
    const products = new Map((await byIds('FMCGMALAYSIA', [...new Set([...owned.values()].map(item => text(item.productId)).filter(Boolean))])).map(item => [item._id, item]));
    return lines.map(line => {
      const selected = owned.get(text(line.itemId)), product = products.get(text(selected?.productId));
      const productImageUrl = product ? submissionImage(product.image || product.productImage || product.mainImage || product.wixImageUrl) : '';
      return productImageUrl ? { ...line, productImageUrl } : line;
    });
  } catch (_) { return lines; } // Images never block an otherwise valid order.
}
async function one(collection, field, value) {
  const result = await wixData.query(collection).eq(field, value).limit(2).find(options);
  if (result.items.length > 1) throw new Error('Duplicate operational record. Admin review is required.');
  return result.items[0] || null;
}
async function ownLock(id) {
  const record = await one(AUDIT, '_id', lockId(id));
  return { record, value: data(record) };
}

function submissionAuditId(destination, orderId, batchNumber) {
  const identity = batchNumber === undefined ? orderId : destination + '-' + orderId + '-' + batchNumber;
  return destination + '-SUBMITTED-' + createHash('sha256').update(identity).digest('hex').slice(0, 32);
}

// The existing accepted-audit collection is the durable source of batch receipts.
// A retry writes the same receipt key; it never overwrites the order header.
export async function readAcceptedSalesBatchIndex(orders) {
  const byId = new Map(), index = new Map(), ids = [];
  for (const order of orders) {
    if (order.masterReceipt || order.destination || order.submittedAt || order.receiptOnly) continue;
    for (const company of ['NCT', 'GHR']) {
      const id = submissionAuditId(company, order.orderId, 1);
      byId.set(id, order);
      ids.push(id);
    }
  }
  for (let offset = 0; offset < ids.length; offset += 100) {
    const result = await wixData.query(AUDIT).hasSome('_id', ids.slice(offset, offset + 100)).limit(100).find(options);
    for (const row of result.items) {
      const order = byId.get(row._id);
      if (!order || index.has(order.orderId)) throw new Error('Source batch company conflict.');
      index.set(order.orderId, await readSalesBatchChain(order, data(row)));
    }
  }
  return index;
}

export async function readAcceptedSalesBatches(order) {
  return (await readAcceptedSalesBatchIndex([order])).get(order.orderId) || [];
}

async function readSalesBatchChain(order, saved) {
  const batches = [];
  const destination = saved?.detail?.destination;
  if (!['NCT', 'GHR'].includes(destination)) throw new Error('Invalid saved batch company.');
  while (saved) {
    const detail = saved.detail, number = batches.length + 1;
    if (saved.action !== 'ORDER_SUBMITTED' || saved.orderId !== order.orderId || saved.customerId !== order.customerId ||
        detail.batchNumber !== number || detail.destination !== destination || detail.masterReceipt?.ok !== true ||
        detail.submissionId !== destination + '-' + order.orderId + '-' + number ||
        detail.masterReceipt.submissionId !== detail.submissionId || detail.masterReceipt.destination !== destination ||
        detail.masterReceipt.orderId !== order.orderId || !Array.isArray(detail.lineIds) ||
        !detail.lineIds.length || detail.masterReceipt.taskIds?.length !== detail.lineIds.length ||
        typeof detail.requestId !== 'string' || typeof detail.digest !== 'string') throw new Error('Invalid saved source batch.');
    batches.push({ submissionId: detail.submissionId, requestId: detail.requestId, digest: detail.digest,
      submittedAt: saved.at, lineIds: detail.lineIds, receipt: detail.masterReceipt });
    saved = data(await one(AUDIT, '_id', submissionAuditId(destination, order.orderId, number + 1)));
  }
  return batches;
}

export async function submitNctSalesOrder({ orderId, staff, authorizeCustomer, readPayloadRows, putPayload, lockedOrderEntry, initialError, destination = 'NCT', reconcileOnly = false, batchRequest }) {
  const id = text(orderId);
  if (!id || !text(staff?.staffId) || !text(staff.staffName)) throw new Error('Verified order and staff are required.');
  let firstRead = true;
  const store = {
    async readOrder(key) {
      let entry;
      if (firstRead && lockedOrderEntry) entry = lockedOrderEntry;
      else {
        const matches = (await readPayloadRows(ORDERS)).filter(row => text(row.data.orderId) === key);
        if (matches.length > 1) throw new Error('Duplicate operational order. Admin review is required.');
        entry = matches[0];
      }
      firstRead = false;
      if (!entry) return null;
      const batches = await readAcceptedSalesBatches(entry.data);
      return batches.length ? { ...entry, data: { ...entry.data, masterBatches: batches } } : entry;
    },
    async readLock(key) { return (await ownLock(key)).value; },
    async insertLock(key, proposal) {
      if (lockedOrderEntry) {
        // The protected withSalesOrderMutation already acquired this exact ordinary Sales lock.
        const current = await ownLock(key);
        if (!current.record || current.value.action !== 'ORDER_MUTATION_LOCK' || current.value.source ||
            current.value.orderId !== key || current.value.customerId !== proposal.customerId) throw new Error('Existing Sales lock changed.');
        const record = await wixData.update(AUDIT, { ...current.record, payload: JSON.stringify(proposal) }, { suppressAuth: true });
        return data(record);
      }
      const record = await wixData.insert(AUDIT, {
        _id: lockId(key), title: lockId(key), payload: JSON.stringify(proposal)
      }, { suppressAuth: true });
      return data(record);
    },
    async savePrepared(key, proposal) {
      const current = await ownLock(key);
      if (!current.record || current.value.source !== 'NCT MASTER INTAKE' || current.value.orderId !== key ||
          current.value.customerId !== proposal.customerId || current.value.preparedBody) throw new Error('Submission lock changed.');
      await wixData.update(AUDIT, { ...current.record, payload: JSON.stringify(proposal) }, { suppressAuth: true });
    },
    async releaseOwnLock(key, submissionId) {
      if (lockedOrderEntry) return; // The original Sales wrapper owns cleanup for this call.
      const current = await ownLock(key);
      if (!current.record) return;
      if (current.value.source !== 'NCT MASTER INTAKE' || current.value.orderId !== key ||
          (current.value.preparedBody && current.value.preparedBody.submissionId !== submissionId)) return;
      if (!batchRequest) {
        await wixData.remove(AUDIT, current.record._id, { suppressAuth: true });
        return;
      }
      if (submissionId && current.value.preparedBody?.submissionId !== submissionId) return;
      // A delayed retry can share the old lock ID with a newer batch. Use the
      // payload read above as the condition in the deletion itself.
      const remove = auth.elevate(items.bulkRemove);
      await remove(AUDIT, [current.record._id], { condition: { payload: { $eq: current.record.payload } } });
      const after = await ownLock(key);
      if (after.record?.payload === current.record.payload) throw new Error('The submitted batch lock could not be released.');
    },
    async writeAcceptedAuditOnce(body, receipt) {
      const eventId = submissionAuditId(body.destination, body.orderId, body.batchNumber);
      const proposed = { auditId: eventId, action: 'ORDER_SUBMITTED', orderId: body.orderId,
        customerId: body.customerId, at: body.submittedAt, actorStaffId: body.submittedByStaffId,
        actorName: body.submittedByStaffName, actorEmail: body.submittedByEmail,
        detail: { destination: body.destination, submissionId: body.submissionId, masterReceipt: receipt,
          submittedFxSnapshot: body.fxRate, transactionCurrency: body.transactionCurrency,
          ...(body.batchNumber === undefined ? {} : { batchNumber: body.batchNumber,
            requestId: body.batchRequestId, digest: body.batchRequestDigest, lineIds: body.lines.map(line => line.sourceLineId) }) } };
      let existing = await one(AUDIT, '_id', eventId);
      if (!existing) {
        try { existing = await wixData.insert(AUDIT, { _id: eventId, title: eventId,
          payload: JSON.stringify(proposed) }, { suppressAuth: true }); }
        catch (error) { existing = await one(AUDIT, '_id', eventId); if (!existing) throw error; }
      }
      const saved = data(existing);
      if (saved.orderId !== body.orderId || saved.detail?.submissionId !== body.submissionId ||
          saved.detail?.masterReceipt?.receiptId !== receipt.receiptId ||
          saved.detail?.digest !== body.batchRequestDigest) throw new Error('Submission audit identity conflict.');
    },
    async saveTransferred(key, body, receipt) {
      const current = await store.readOrder(key);
      if (!current || current.data.customerId !== body.customerId) throw new Error('Source order identity changed.');
      if (body.batchNumber !== undefined) {
        const saved = current.data.masterBatches?.find(batch => batch.submissionId === body.submissionId);
        if (saved?.receipt.receiptId !== receipt.receiptId || saved?.digest !== body.batchRequestDigest) {
          throw new Error('Source batch receipt could not be confirmed.');
        }
        return;
      }
      if (current.data.masterReceipt) {
        if (current.data.masterReceipt.receiptId !== receipt.receiptId) throw new Error('Source receipt conflict.');
        return;
      }
      if (current.data.destination || current.data.submittedAt) throw new Error('Order was transferred without this receipt.');
      await putPayload(ORDERS, current.record.title, { ...current.data, status: 'SUBMITTED TO ' + body.destination,
        destination: body.destination, submittedAt: body.submittedAt, submittedBy: body.submittedByEmail,
        submittedByStaffId: body.submittedByStaffId, submittedByStaffName: body.submittedByStaffName,
        nctSubmissionBody: body, masterReceipt: receipt });
    }
  };
  if (reconcileOnly) {
    const current = await store.readOrder(id);
    if (!current) throw new Error('Order was not found.');
    await authorizeCustomer(current.data.customerId);
    const held = await store.readLock(id), body = current.data.nctSubmissionBody || held?.preparedBody;
    const prior = batchRequest && current.data.masterBatches?.find(batch => batch.requestId === batchRequest.requestId);
    if (!prior && (!body || (!batchRequest && body.batchNumber !== undefined))) return null;
    destination = prior ? prior.receipt.destination : body.destination;
  }
  const submit = createNctSubmissionDelivery({ store,
    async lookupReceipt(body) {
      const secret = await getSecret('MASTER_INTAKE_SHARED_SECRET');
      if (!secret) throw new Error('Master intake credential is not configured.');
      const result = await fetch(MASTER_ENDPOINT, { method: 'post', headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer ' + secret
      }, body: JSON.stringify({ action: 'READ_RECEIPT', submission: body }) });
      if (!result.ok) throw new Error('Master receipt could not be checked. Keep this same order.');
      return result.json();
    },
    async loadSnapshot(order, batchRequest) {
      const currency = text(order.currency).toUpperCase();
      const [rateResult, lineRows, auditRows] = await Promise.all([
        wixData.query('WixFxRates').eq('currency', currency).limit(2).find(options),
        readPayloadRows(LINES), batchRequest ? Promise.resolve([]) : readPayloadRows(AUDIT)
      ]);
      if (rateResult.items.length !== 1 || rateResult.items[0].active !== true) throw new Error('Current Admin FX rate is unavailable.');
      const wanted = batchRequest && new Set(batchRequest.selection.map(line => line.lineId));
      const lines = lineRows.map(row => row.data).filter(line =>
        text(line.orderId) === id && !line.addedToOrderId && (!wanted || wanted.has(text(line.lineId))))
        .sort((a, b) => text(a.lineId).localeCompare(text(b.lineId)));
      return { currentAdminRate: rateResult.items[0],
        lines: await withSubmissionImages(lines, order.customerId),
        history: auditRows.map(row => row.data).filter(event => text(event.orderId) === id && event.action !== 'ORDER_MUTATION_LOCK') };
    },
    async deliver(body) {
      const secret = await getSecret('MASTER_INTAKE_SHARED_SECRET');
      if (!secret) throw new Error('Master intake credential is not configured.');
      const result = await fetch(MASTER_ENDPOINT, { method: 'post', headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer ' + secret
      }, body: JSON.stringify(body) });
      if (!result.ok) throw new Error('Master did not acknowledge this submission.');
      return result.json();
    }
  });
  if (initialError) {
    // A regular Buyer/Sales lock is never bypassed. Only an existing NCT snapshot or receipt can resume.
    const current = await ownLock(id), order = await store.readOrder(id);
    const prior = batchRequest && order?.data.masterBatches?.some(batch => batch.requestId === batchRequest.requestId);
    if (!(current.value?.source === 'NCT MASTER INTAKE' && current.value.preparedBody) && !order?.data.masterReceipt && !prior) throw initialError;
  }
  try { return await submit({ orderId: id, staff, authorizeCustomer, destination, reconcileOnly, batchRequest }); }
  catch (error) {
    if (lockedOrderEntry) {
      try { error.keepOrderMutationLock = Boolean((await ownLock(id)).value?.preparedBody); }
      catch (_) { error.keepOrderMutationLock = true; }
    }
    throw error;
  }
}
