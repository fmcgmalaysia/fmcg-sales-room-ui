import { fetch } from 'wix-fetch';
import { getSecret } from 'wix-secrets-backend';
import { applyMasterQuantities } from 'backend/masterQuantityProjection.js';
import { readAcceptedSalesBatchIndex } from 'backend/nctSalesIntake.js';
const endpoint = 'https://fmcg999.wixstudio.com/master/_functions/purchaseQuantities';

export async function withMasterQuantities(customerId, orders) {
  const accepted = [];
  const batchesByOrder = await readAcceptedSalesBatchIndex(orders.filter(order => order.lines?.length));
  for (const order of orders) {
    if (['NCT', 'GHR'].includes(order.destination) && order.masterReceipt?.submissionId) {
      accepted.push(order);
      continue;
    }
    if (!order.lines?.length || order.receiptOnly) continue;
    const batches = batchesByOrder.get(order.orderId);
    if (!batches?.length) continue;
    const sourceLines = new Map(order.lines.map(line => [line.lineId, line]));
    for (const batch of batches) {
      const lines = batch.lineIds.map(id => sourceLines.get(id));
      if (lines.some(line => !line)) throw Error('A submitted order item is missing.');
      accepted.push({ orderId: order.orderId, lines, masterReceipt: batch.receipt,
        destination: batch.receipt.destination, submittedAt: batch.submittedAt });
    }
  }
  if (!accepted.length) return orders;

  const bySubmission = new Map();
  for (const company of ['NCT', 'GHR']) {
    const companyOrders = accepted.filter(order => order.destination === company);
    for (let offset = 0; offset < companyOrders.length; offset += 100) {
      const batch = companyOrders.slice(offset, offset + 100), secret = await getSecret('MASTER_INTAKE_SHARED_SECRET');
      if (!secret) throw Error('Master quantity connection is not configured.');
      const result = await fetch(endpoint, { method: 'post',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
        body: JSON.stringify({ company, customerId,
          orders: batch.map(order => ({ orderId: order.orderId, submissionId: order.masterReceipt.submissionId })) }) });
      if (!result.ok) throw Error('Current purchase quantities could not be confirmed. Please refresh.');
      for (const order of applyMasterQuantities(customerId, batch, await result.json())) {
        bySubmission.set(order.masterReceipt.submissionId, order);
      }
    }
  }
  return orders.map(order => {
    const batches = batchesByOrder.get(order.orderId);
    if (!batches) return bySubmission.get(order.masterReceipt?.submissionId) || order;
    const projectedLines = new Map(), history = [];
    for (const batch of batches) {
      const projected = bySubmission.get(batch.submissionId);
      for (const line of projected.lines) {
        if (projectedLines.has(line.lineId)) throw Error('A submitted order item has multiple receipts.');
        projectedLines.set(line.lineId, line);
      }
      history.push(...projected.masterQuantityHistory);
    }
    return { ...order, lines: order.lines.map(line => projectedLines.get(line.lineId) || line), masterQuantityHistory: history };
  });
}
