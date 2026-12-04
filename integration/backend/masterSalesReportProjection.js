import { projectCustomerAccount } from 'backend/customerDebtor.js';
import { readCustomerShipments } from 'backend/customerShipmentLedger.js';

const validCompany = company => company === 'NCT' || company === 'GHR';
const validYear = year => Number.isInteger(year) && year >= 2000 && year <= 9999;
const validMoney = amount => Number.isSafeInteger(amount);
const validOrderId = id => typeof id === 'string' && Boolean(id.trim()) && id.trim() === id;

function toMyr(cents, currency, rateToMyr) {
  if (!validMoney(cents)) return null;
  const rate = currency === 'MYR' ? 1 : rateToMyr;
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const result = Math.round(cents * rate);
  return validMoney(result) ? result : null;
}

function issuedCost(lines) {
  let amount = 0;
  for (const line of lines) {
    const { costSources, quantity } = line;
    if (!Array.isArray(costSources) || !costSources.length ||
        costSources.some(source => !Number.isSafeInteger(source.quantity) || source.quantity <= 0 ||
          !Number.isFinite(source.netCostCtn) || source.netCostCtn < 0) ||
        costSources.reduce((sum, source) => sum + source.quantity, 0) !== quantity) return null;
    amount += costSources.reduce((sum, source) => sum + source.quantity * source.netCostCtn, 0);
  }
  const cents = Math.round(amount * 100);
  return validMoney(cents) ? cents : null;
}

function totalsFor(rows) {
  const orders = new Set();
  let knownSalesCents = 0;
  let knownProfitCents = 0;
  let orderIdentityPending = 0;
  let salesPending = 0;
  let profitPending = 0;
  for (const row of rows) {
    for (const orderId of row.orders) orders.add(JSON.stringify([row.customerId, orderId]));
    if (row.orderIdentityPending) orderIdentityPending++;
    if (row.salesCents === null) salesPending++;
    else knownSalesCents += row.salesCents;
    if (row.profitCents === null) profitPending++;
    else knownProfitCents += row.profitCents;
  }
  if (!validMoney(knownSalesCents) || !validMoney(knownProfitCents)) throw Error('Report total exceeds monetary precision.');
  return { orders: orderIdentityPending ? null : orders.size, knownOrders: orders.size, orderIdentityPending,
    knownSalesCents, knownProfitCents, salesPending, profitPending,
    netSalesCents: salesPending ? null : knownSalesCents,
    grossProfitCents: profitPending ? null : knownProfitCents,
    margin: salesPending || profitPending || knownSalesCents <= 0 ? null : knownProfitCents / knownSalesCents };
}

function periodSummary(rows) {
  const byCustomer = new Map();
  for (const row of rows) {
    if (!byCustomer.has(row.customerId)) byCustomer.set(row.customerId, []);
    byCustomer.get(row.customerId).push(row);
  }
  return { ...totalsFor(rows), customers: [...byCustomer].map(([customerId, customerRows]) => ({
    customerId, ...totalsFor(customerRows)
  })).sort((a, b) => b.knownSalesCents - a.knownSalesCents || a.customerId.localeCompare(b.customerId)) };
}

// The caller must derive the report scope and historical owners on MASTER.
// Ownership is accepted only as an explicit saved transaction assignment.
export function projectMasterSalesReport({ company, year, activity, scope, transactionOwners }) {
  if (!validCompany(company) || !validYear(year) || !['company', 'personal'].includes(scope?.type) ||
      (scope.type === 'personal' && !scope.staffId) || typeof transactionOwners?.get !== 'function') {
    throw Error('Sales report scope could not be confirmed.');
  }
  const account = projectCustomerAccount({ company, activity });
  const shipments = new Map(readCustomerShipments(activity)
    .filter(row => row.company === company && ['INVOICED', 'DISPATCHED'].includes(row.status)).map(row => [row.id, row]));
  const yearPrefix = year + '-';
  const rows = [];
  const attributionReview = [];
  for (const invoice of account.invoicePayments.invoices) {
    if (invoice.kind !== 'GOODS') continue;
    const shipment = shipments.get(invoice.id);
    if (!shipment || !shipment.lines.length || shipment.customerId !== invoice.customerId) {
      throw Error('Issued invoice could not be reconciled.');
    }
    const lineOrders = shipment.lines.map(line => line.orderId);
    const orders = [...new Set(lineOrders.filter(validOrderId))];
    const orderIdentityPending = lineOrders.some(id => !validOrderId(id));
    const owners = new Set(orders.map(orderId => transactionOwners.get(JSON.stringify([company, invoice.customerId, orderId]))));
    const staffId = !orderIdentityPending && owners.size === 1 ? [...owners][0] : null;
    const relevant = invoice.date.startsWith(yearPrefix) || invoice.adjustments.some(doc => doc.date.startsWith(yearPrefix));
    if (!staffId && relevant && scope.type === 'company') {
      attributionReview.push({ customerId: invoice.customerId, invoiceNumber: invoice.number, invoiceDate: invoice.date,
        orderIds: orders, reason: orderIdentityPending ? 'Missing order reference' :
          owners.size > 1 ? 'Review order ownership' : 'Salesperson unconfirmed' });
    }
    if (scope.type === 'personal' && staffId !== scope.staffId) continue;
    if (invoice.date.startsWith(yearPrefix)) {
      const salesCents = toMyr(invoice.amountCents, invoice.currency, shipment.invoice.rateToMyr);
      const cost = issuedCost(shipment.lines);
      rows.push({ date: invoice.date, customerId: invoice.customerId, orders, orderIdentityPending, salesCents,
        profitCents: salesCents === null || cost === null ? null : salesCents - cost });
    }
    for (const adjustment of invoice.adjustments.filter(doc => doc.date.startsWith(yearPrefix))) {
      const signedCents = adjustment.amountCents * (adjustment.type === 'SALES_CN' ? -1 : 1);
      rows.push({ date: adjustment.date, customerId: invoice.customerId, orders: [],
        salesCents: toMyr(signedCents, invoice.currency), profitCents: null });
    }
  }
  // Until Finance matches a credit/debit, its goods-revenue treatment is unknown.
  if (scope.type === 'company') {
    const unapplied = new Map(account.invoicePayments.unapplied.map(row => [row.documentId, row]));
    for (const entry of account.entries) {
      const remainder = unapplied.get(entry.id)?.amountCents;
      if (!['SALES_CN', 'DEBIT_NOTE'].includes(entry.type) || !(remainder > 0) || !entry.date.startsWith(yearPrefix)) continue;
      rows.push({ date: entry.date, customerId: entry.customerId, orders: [], salesCents: null, profitCents: null });
    }
  }
  const months = Array.from({ length: 12 }, (_, index) => {
    const month = String(index + 1).padStart(2, '0');
    return { month, ...totalsFor(rows.filter(row => row.date.slice(5, 7) === month)) };
  });
  const quarters = Array.from({ length: 4 }, (_, index) => ({
    quarter: index + 1,
    ...periodSummary(rows.filter(row => Math.ceil(Number(row.date.slice(5, 7)) / 3) === index + 1))
  }));
  attributionReview.sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate) || a.invoiceNumber.localeCompare(b.invoiceNumber));
  return { company, year, ...(scope.type === 'company' ? { attributionPending: attributionReview.length, attributionReview } : {}),
    annual: periodSummary(rows), months, quarters };
}
