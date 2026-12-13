import { projectStockControlPage, validateStockListInput } from 'backend/stockControlService.js';
import { requireAccountStaff } from 'backend/accountPurchaseReview.js';
import { calculatePlanCosting } from 'backend/purchasePlan.js';

// Finance-only enrichment of the existing quantity projection. No stock writes,
// new balances, reference prices, payment amounts or alternative outflow rules.
export function sourceCost(task) {
  if (task?.openingStock === true) return Number.isFinite(task.netCostCtn) && task.netCostCtn >= 0
    ? { status: 'CONFIRMED', unit: task.netCostCtn } : { status: 'COST_UNCONFIRMED', unit: null };
  // PO assignment confirms the source without rewriting the earlier plan event's draft flag.
  if (!task?.po || task.costCurrency !== 'MYR') return { status: 'COST_UNCONFIRMED', unit: null };
  const plan = task.procurement, saved = plan?.costing;
  if (!saved) return { status: 'COST_UNCONFIRMED', unit: null };
  try {
    const cost = calculatePlanCosting(saved, plan.totalCtn, task.ea);
    if (cost.amountCents !== saved.amountCents || !Number.isFinite(saved.averageCostCtn)
      || Math.abs(cost.averageCostCtn - saved.averageCostCtn) > 0.000001) return { status: 'COST_REQUIRES_REVIEW', unit: null };
    // Receipts do not yet identify the paid/free composition of partial FOC lots.
    if (cost.paidCtn > 0 && cost.freeCtn > 0 && task.warehouse.accepted < plan.totalCtn) return { status: 'FOC_RECEIPT_UNCONFIRMED', unit: null };
    return { status: 'CONFIRMED', unit: cost.averageCostCtn };
  } catch (_) { return { status: 'COST_REQUIRES_REVIEW', unit: null }; }
}
const cents = value => Math.round(value * 100);
const productOrder = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
function totals(rows) {
  const sources = rows.flatMap(row => row.sources);
  return { currency: 'MYR', basis: 'REMAINING_SOURCE_NET_PURCHASE_COST',
    knownValueCents: sources.reduce((sum, source) => sum + (source.valuation.valueCents ?? 0), 0),
    knownIsolatedValueCents: sources.reduce((sum, source) => sum + (source.valuation.isolatedValueCents ?? 0), 0),
    valuedQuantity: sources.reduce((sum, source) => sum + (source.valuation.valueCents === null ? 0 : source.onHand), 0),
    unvaluedQuantity: sources.reduce((sum, source) => sum + (source.valuation.valueCents === null ? source.onHand ?? 0 : 0), 0),
    unknownQuantitySources: sources.filter(source => source.onHand === null).length,
    unvaluedProducts: rows.filter(row => row.valuation.status !== 'CONFIRMED').length,
    complete: sources.every(source => source.valuation.valueCents !== null) };
}
function reservedFor(sources, customerId, tasks) {
  let quantity = 0, review = false;
  for (const source of sources) {
    let selected = 0, total = 0;
    for (const entry of source.reservations) {
      total += entry.outstandingQuantity;
      if (tasks.get(entry.taskId)?.customerId === customerId) selected += entry.outstandingQuantity;
    }
    if (!selected || source.reservedUsable === 0) continue;
    // A short source shared by different customers has no confirmed split of usable cartons.
    if (source.reservedUsable === total) quantity += selected;
    else if (selected === total && Number.isSafeInteger(source.reservedUsable) &&
      source.reservedUsable > 0 && source.reservedUsable < total) quantity += source.reservedUsable;
    else review = true;
  }
  return { quantity, review };
}

export function projectStockValuationPage(context, input = {}, readAt = new Date().toISOString()) {
  const tasks = new Map(context.tasks.map(task => [task.id, task]));
  const customers = new Map((context.customers || []).map(row => [row.id, row.shortName || row.name]));
  const customerId = input.reservedForCustomerId ?? '';
  if (typeof customerId !== 'string' || customerId.length > 128 || (customerId && !customers.has(customerId))) {
    throw Error('Select a customer for this company.');
  }
  const query = customerId ? { ...input, filter: 'ALL' } : input;
  return projectStockControlPage(context, query, readAt, {
    sortVersion: ['PRODUCT_NAME_ASC', customerId, query.search ?? '', query.filter ?? 'ON_HAND', query.pageSize ?? 50],
    compare: (left, right) => productOrder.compare(left.name, right.name) ||
      productOrder.compare(left.packing, right.packing) || left.barcode.localeCompare(right.barcode) ||
      left.key.localeCompare(right.key),
    select(all, visible) {
      const options = new Set(customerId ? [customerId] : []);
      for (const row of all) for (const source of row.sources) for (const entry of source.reservations) {
        const id = tasks.get(entry.taskId)?.customerId;
        if (customers.get(id)) options.add(id);
      }
      return {
        rows: customerId ? visible.filter(row => row.customerReserved.quantity > 0 || row.customerReserved.review) : visible,
        details: {
          reservationCustomers: [...options].map(id => ({ id, name: customers.get(id) }))
            .sort((a, b) => productOrder.compare(a.name, b.name) || a.id.localeCompare(b.id)),
          reservedForCustomerId: customerId
        }
      };
    },
    item(row) {
      const sources = row.sources.map(source => {
        const cost = sourceCost(tasks.get(source.sourceTaskId));
        const known = source.onHand !== null && (source.onHand === 0 || cost.unit !== null);
        return { ...source, valuation: { status: source.onHand === null ? 'QUANTITY_UNCONFIRMED' : source.onHand === 0 ? 'CONFIRMED' : cost.status,
          unitCost: cost.unit, valueCents: known ? cents(source.onHand * (cost.unit ?? 0)) : null,
          isolatedValueCents: source.isolated !== null && (source.isolated === 0 || cost.unit !== null) ? cents(source.isolated * (cost.unit ?? 0)) : null } };
      });
      const complete = sources.every(source => source.valuation.valueCents !== null);
      const knownValueCents = sources.reduce((sum, source) => sum + (source.valuation.valueCents ?? 0), 0);
      const openingCostPending = sources.some(source => source.onHand > 0 && source.valuation.unitCost === null &&
        tasks.get(source.sourceTaskId)?.openingStock === true);
      return { ...row, sources, openingCostPending,
        customerReserved: customerId ? reservedFor(sources, customerId, tasks) : null,
        valuation: { status: complete ? 'CONFIRMED' : 'REQUIRES_REVIEW', currency: 'MYR',
        averageCost: complete && row.onHand > 0 ? sources.reduce((sum, source) => sum + source.onHand * (source.valuation.unitCost ?? 0), 0) / row.onHand : null,
        valueCents: complete ? knownValueCents : null, knownValueCents } };
    },
    summary: rows => ({
      valuation: totals(rows),
      ...(customerId ? { customerReserved: {
        quantity: rows.reduce((sum, row) => sum + row.customerReserved.quantity, 0),
        reviewProducts: rows.filter(row => row.customerReserved.review).length
      } } : {})
    })
  });
}
export function createStockValuationReader({ readMember, readStaffRecords, readContext, now = () => new Date() }) {
  return async (company, input = {}) => {
    if (!['NCT', 'GHR'].includes(company)) throw Error('Select NCT or GHR.');
    validateStockListInput(input);
    const staff = requireAccountStaff(await readMember(), await readStaffRecords());
    const context = await readContext(company, staff);
    if (context.company !== company) throw Error('Stock company mismatch.');
    return { ...projectStockValuationPage(context, input, now().toISOString()), staff: { staffName: staff.staffName } };
  };
}
