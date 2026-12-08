/** Internal source backend mapper. Call only after existing staff/customer authorization. */
const text = value => String(value == null ? '' : value).trim();
const clone = value => JSON.parse(JSON.stringify(value));
export function buildNctSubmission({ order, lines, staff, currentAdminRate, submittedAt, submissionId, history, destination = 'NCT', batch }) {
  if (!['NCT', 'GHR'].includes(destination)) throw new Error('Invalid receiving company.');
  if (!order || order.receiptOnly || order.isComplete !== true ||
      !['CONFIRMED', 'PROFORMA REQUESTED'].includes(text(order.status).toUpperCase())) throw new Error('Open a complete, unsubmitted order.');
  if (order.destination || order.submittedAt) throw new Error('Order has already been transferred.');
  if (!batch && (order.masterBatches?.length || lines?.some(line => line.salesCancelledAt))) {
    throw new Error('Open the batch review for this order.');
  }
  if (batch && order.masterBatches?.some(entry => entry.receipt?.destination !== destination)) {
    throw new Error('The order already belongs to a different receiving company.');
  }
  const currency = text(order.currency).toUpperCase();
  if (text(currentAdminRate?.currency).toUpperCase() !== currency || currentAdminRate.active === false ||
      !Number.isFinite(currentAdminRate.rateToMyr) || currentAdminRate.rateToMyr <= 0) throw new Error('Current Admin FX rate is unavailable.');
  if (!text(staff?.staffId) || !text(staff.staffName || staff.title) || !text(submissionId) ||
      !Number.isFinite(Date.parse(submittedAt))) throw new Error('Verified submitting staff and stable submission identity are required.');
  if (!Array.isArray(lines) || !lines.length) throw new Error('No submitted product lines.');
  const transferred = new Set((order.masterBatches || []).flatMap(entry => entry.lineIds));
  const selected = batch ? new Map(batch.selection.map(entry => [entry.lineId, entry])) : null;
  const selectedLines = batch ? lines.filter(line => selected.has(text(line.lineId))) : lines;
  if (batch && (selectedLines.length !== selected.size || new Set(selectedLines.map(line => text(line.lineId))).size !== selected.size)) {
    throw new Error('The selected lines changed. Refresh this order.');
  }
  const mapped = selectedLines.map(line => {
    if (text(line.orderId) !== text(order.orderId) || text(line.customerId) !== text(order.customerId) || line.addedToOrderId) throw new Error('Order line identity mismatch.');
    const qty = line.effectiveRequestedQtyCtn ?? line.requestedQtyCtn ?? line.quantityCtn;
    const ea = line.eaPerCtn;
    let pc = line.lockedUnitPriceEa;
    if (batch) {
      const lineId = text(line.lineId), expected = selected.get(lineId);
      const cartonPrice = line.salesAgreedCartonPrice ?? line.lockedPriceCtn ?? line.lockedUnitPrice;
      const priceCents = Number.isFinite(cartonPrice) ? Math.round(cartonPrice * 100) : 0;
      if (line.salesCancelledAt || transferred.has(lineId) || qty < 1 ||
          priceCents < 1 || priceCents !== expected.priceCents || qty !== expected.qtyCtn) {
        throw new Error('A selected item changed or is no longer available for submission. Refresh this order.');
      }
      pc = (priceCents / 100) / ea;
    }
    if (!Number.isSafeInteger(qty) || qty < 0 || !Number.isSafeInteger(ea) || ea <= 0 ||
        !Number.isFinite(pc) || pc <= 0) throw new Error('Order line requires its locked EA, selling price per piece and current carton quantity.');
    if (text(line.currency).toUpperCase() !== currency) throw new Error('Order line transaction currency mismatch.');
    return { sourceLineId: text(line.lineId), unitBarcode: text(line.barcode), itemName: text(line.itemName),
      packingSize: text(line.packingSize), eaPerCtn: ea, qtyCtn: qty, sellingPricePc: pc,
      ...(/^https:\/\/[^\s<>"']+$/i.test(text(line.productImageUrl)) ? { productImageUrl: text(line.productImageUrl) } : {}) };
  }).filter(line => line.qtyCtn > 0);
  if (!mapped.length) throw new Error('All order lines have zero quantity.');
  return {
    ...(batch ? { batchNumber: batch.number, batchRequestId: batch.requestId, batchRequestDigest: batch.digest } : {}),
    sourceSiteId: '5292b63a-30e5-4c0e-8762-a1b127bbc651', destination,
    orderId: text(order.orderId), customerId: text(order.customerId), customerCompanyName: text(order.companyName),
    submissionId: text(submissionId), submittedAt, submittedByStaffId: text(staff.staffId),
    submittedByStaffName: text(staff.staffName || staff.title), submittedByEmail: text(staff.loginEmail), transactionCurrency: currency,
    fxRate: currentAdminRate.rateToMyr, customerPoNumber: text(order.customerPoNumber),
    estimatedShipmentDate: text(order.estimatedShipmentDate), buyerReceivedBy: text(order.confirmedBy), lines: mapped,
    sourceSnapshot: batch ? { lines: clone(selectedLines), adminFx: clone(currentAdminRate) }
      : { order: clone(order), lines: clone(lines), history: clone(history || []), adminFx: clone(currentAdminRate) }
  };
}
