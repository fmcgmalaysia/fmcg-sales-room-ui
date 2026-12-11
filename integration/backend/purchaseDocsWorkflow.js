import { operationId } from 'backend/purchaseOperationJournal.js';

export function receiptDocumentSnapshot(row) {
  const lines = row.receiptLines || [];
  if (!lines.length || lines.some(line => !line.hasReceipt || !Number.isSafeInteger(line.accepted) || line.accepted < 0)) return null;
  const quantities = lines.map(line => [line.taskId, line.accepted]).sort();
  const quantity = quantities.reduce((total, line) => total + line[1], 0);
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return null;
  return { quantity, version: operationId(row.company, row.id, quantities) };
}

export function purchaseDocsStatus(row, details = {}) {
  const docs = row.documents.filter(doc => doc.linked === true && !doc.superseded && doc.fileId);
  const receipt = receiptDocumentSnapshot(row);
  const notes = docs.filter(doc => doc.type === 'GRN');
  const grn = notes.length === 1 ? notes[0] : null;
  const invoices = docs.filter(doc => doc.type === 'INV');
  const finance = details.finance || {};
  const verified = invoices.map(doc => (finance.amounts || []).filter(entry => entry.fileId === doc.fileId && entry.sha256 === doc.sha256));
  const piReady = verified.length > 0 && verified.every(entries => entries.length === 1 &&
    Number.isSafeInteger(entries[0].quantity) && entries[0].quantity > 0 && Number.isSafeInteger(entries[0].cents));
  const pi = piReady ? {
    quantity: verified.reduce((total, [entry]) => total + entry.quantity, 0),
    cents: verified.reduce((total, [entry]) => total + entry.cents, 0)
  } : null;
  const current = Boolean(grn && receipt && grn.receiptVersion === receipt.version && grn.receiptQuantity === receipt.quantity);
  const discrepancy = Boolean(grn && pi && (grn.declaredCents !== pi.cents || grn.receiptQuantity !== pi.quantity));
  return { receipt, grn: grn && { fileId: grn.fileId, name: grn.name, cents: grn.declaredCents, quantity: grn.receiptQuantity, number: grn.number },
    current, pi, discrepancy, ambiguous: notes.length > 1 };
}
