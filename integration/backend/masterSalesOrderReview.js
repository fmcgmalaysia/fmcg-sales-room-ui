import { canQuoteManagedCustomer, canUseSalesRoomCustomer } from 'backend/staffManagementPolicy.js';
import { calculateGrossProfitMargin, calculateNetCartonCost } from 'backend/grossProfitMargin.js';

const orderKey = /^[A-Za-z0-9_-]{1,160}$/;
const reviewActions = new Set(['read', 'submit', 'reconcile', 'refresh-price', 'remove-item']);
const statusThreshold = 0.06;

function matchingQuote(line, quote) {
  return quote && quote.id === line.selectionId && quote.ea === line.ea &&
    quote.barcode === line.barcode && quote.packing === line.packing;
}

function latestPriceCents(line, quote, currency) {
  if (!matchingQuote(line, quote)) return null;
  const price = quote.draft ?? (quote.published?.enabled ? quote.published : null);
  return price?.currency === currency && Number.isFinite(price.priceCtn) && price.priceCtn > 0
    ? Math.round(price.priceCtn * 100) : null;
}

function reviewRows(source, quotes, costs, rate) {
  const bySelection = new Map(quotes.map(quote => [quote.id, quote]));
  return source.lines.map(line => {
    const quote = bySelection.get(line.selectionId), cost = costs[line.barcode];
    const usableCost = cost?.costStatus === 'CAPTURED' && cost.costCurrency === 'MYR' &&
      cost.unitBarcode === line.barcode && cost.eaPerCtn === line.ea;
    const margin = usableCost ? calculateGrossProfitMargin({ eaPerCtn: line.ea,
      sellingPricePc: line.priceCents / 100 / line.ea, rateToMyr: rate,
      netCostCtn: calculateNetCartonCost(cost) }) : null;
    const latest = latestPriceCents(line, quote, source.currency);
    return {
      lineId: line.lineId, barcode: line.barcode, name: line.name, packing: line.packing,
      qtyCtn: line.qtyCtn, priceCents: line.priceCents, state: line.state,
      status: margin === null ? 'check' : margin >= statusThreshold ? 'healthy' : 'low',
      marginPercent: margin === null ? null : Math.round(margin * 1000) / 10,
      priceRefreshAvailable: line.state === 'pending' && latest !== null && latest !== line.priceCents
    };
  });
}

export function createMasterSalesOrderReview({ readIdentity, readCustomer, request, readQuotes, readCosts, readRate }) {
  return async (action, customerId, input) => {
    if (!reviewActions.has(action) || !orderKey.test(customerId || '') || !orderKey.test(input?.orderId || '')) {
      throw Error('Invalid order review request.');
    }
    const { member, record } = await readIdentity();
    const permission = action === 'submit' || action === 'reconcile' ? 'SUBMIT_ORDER'
      : action === 'refresh-price' || action === 'remove-item' ? 'EDIT_REVIEW_QTY' : 'VIEW';
    if (!canUseSalesRoomCustomer(record, permission, customerId)) return { accessDenied: true };
    const customer = await readCustomer(customerId);
    if (customer?.customerId !== customerId || !canQuoteManagedCustomer(record, customer)) return { accessDenied: true };
    const staff = { staffId: record.title, staffName: record.staffName, loginEmail: member.loginEmail };
    const base = { orderId: input.orderId, customerId, staff };
    const priceCommand = action === 'refresh-price';
    const quoteRows = async () => readQuotes({ customer, staffId: record.title });
    let source, quotes;
    if (priceCommand) {
      [source, quotes] = await Promise.all([request({ ...base, action: 'read' }), quoteRows()]);
      const line = source.lines.find(row => row.lineId === input.lineId && row.state === 'pending');
      const quote = line && quotes.find(row => row.id === line.selectionId);
      const priceCents = line && latestPriceCents(line, quote, source.currency);
      if (!priceCents) throw Error('A current quotation matching the packed item is required.');
      if (priceCents !== line.priceCents) {
        source = await request({ ...base, action, lineId: input.lineId, requestId: input.requestId,
          previousQty: input.previousQty, previousCents: input.previousCents, priceCents });
      }
    } else {
      const fields = action === 'remove-item' ? { lineId: input.lineId, requestId: input.requestId,
        previousQty: input.previousQty, previousCents: input.previousCents }
        : action === 'submit' || action === 'reconcile'
          ? { destination: input.destination, batchRequest: input.batchRequest } : {};
      [source, quotes] = await Promise.all([request({ ...base, action, ...fields }), quoteRows().catch(() => [])]);
    }
    const requiredBarcodes = [...new Set(source.lines.map(line => line.barcode))];
    const [costs, rate] = await Promise.all([
      readCosts(requiredBarcodes).catch(() => ({})),
      readRate(source.currency).catch(() => null)
    ]);
    return { orderId: source.orderId, customerId: source.customerId, companyName: source.companyName,
      currency: source.currency, destination: source.destination, locked: source.locked,
      editable: source.editable, pendingBatch: source.pendingBatch, batchReceived: source.batchReceived === true,
      canSubmit: canUseSalesRoomCustomer(record, 'SUBMIT_ORDER', customerId),
      canEdit: canUseSalesRoomCustomer(record, 'EDIT_REVIEW_QTY', customerId),
      lines: reviewRows(source, quotes, costs, rate) };
  };
}
