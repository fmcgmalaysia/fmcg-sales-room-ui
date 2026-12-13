const paymentTime = payment => Date.parse(payment?.at);
const productKey = (barcode, ea, packing) =>
  JSON.stringify([String(barcode).trim(), ea, String(packing).trim().replace(/\s+/g, ' ').toUpperCase()]);
const companyIds = new Set(['NCT', 'GHR']);

function confirmedSupplierPayment(finance) {
  const payments = (Array.isArray(finance?.payments) ? finance.payments : []).filter(payment =>
    payment.confirmed === true && (!payment.direction || payment.direction === 'PAYMENT') &&
    Number.isSafeInteger(payment.cents) && payment.cents > 0 &&
    payment.proof?.linked === true && payment.proof.fileId && payment.proof.sha256 &&
    Number.isFinite(paymentTime(payment)));
  return payments.reduce((first, payment) => !first || paymentTime(payment) < paymentTime(first) ? payment : first, null);
}

export function malaysiaCutoff(asOf) {
  const date = new Date(new Date(asOf).getTime() + 8 * 60 * 60 * 1000);
  if (!Number.isFinite(date.getTime())) throw Error('Invalid purchase history date.');
  const previousYear = date.getUTCFullYear() - 1;
  const month = date.getUTCMonth();
  const endOfMonth = new Date(Date.UTC(previousYear, month + 1, 0)).getUTCDate();
  return Date.UTC(previousYear, month, Math.min(date.getUTCDate(), endOfMonth)) - 8 * 60 * 60 * 1000;
}

function confirmedLine(purchase, line, verifiedCosting) {
  if (!purchase.taskIds?.includes(line.id) || line.company !== purchase.company ||
      line.po !== purchase.number || line.supplierId !== purchase.supplierId ||
      line.openingStock === true || line.costCurrency !== purchase.currency ||
      !line.barcode || !line.packing || !Number.isSafeInteger(line.ea) || line.ea < 1 ||
      !line.procurement?.costing || (line.procurement.supplierId && line.procurement.supplierId !== purchase.supplierId)) return null;
  const saved = line.procurement.costing;
  if (saved.mode === 'FOC' && saved.paidCtn === 0) return null;
  try {
    const expected = verifiedCosting(saved, line.procurement.totalCtn, line.ea);
    if (expected.amountCents !== saved.amountCents || !Number.isFinite(saved.averageCostCtn) ||
        Math.abs(expected.averageCostCtn - saved.averageCostCtn) > 0.000001) return null;
    return saved;
  } catch {
    return null;
  }
}

export function createSettledPurchaseReferenceReader({ readRecentRecords, readWorkspace, projectPurchaseOrders,
  verifiedCosting, isLocked, now = () => new Date() }) {
  return async function readSettledPurchaseReferences({ company, staff, products, customerId = undefined, workspace: prepared = undefined,
    includePurchaseDetails = false }) {
    if (!companyIds.has(company) || !staff?.staffId) throw Error('Purchase reference access could not be confirmed.');
    if (!products.length) return [];
    const asOf = now();
    const records = (await readRecentRecords(company, new Date(malaysiaCutoff(asOf))))
      .filter(record => record.company === company && record.details && isLocked(record.details) &&
        confirmedSupplierPayment(record.details.finance) && Array.isArray(record.details.taskIds));
    if (!records.length) return [];
    const workspace = prepared ?? await readWorkspace(company, staff);
    if (workspace.company !== company) throw Error('Purchase reference company could not be confirmed.');
    const candidates = new Set(records.flatMap(record => record.details.taskIds || []));
    const keys = new Set(products.map(({ barcode, ea, packing }) => productKey(barcode, ea, packing)));
    const matching = workspace.tasks.filter(line => candidates.has(line.id) && (!customerId || line.customerId === customerId) &&
      keys.has(productKey(line.barcode, line.ea, line.packing)));
    if (!matching.length) return [];
    const wanted = new Set(matching.map(line => line.id));
    const payableRecords = records.filter(record => record.details.taskIds?.some(id => wanted.has(id)));
    const paidGroups = new Set(matching.map(line => JSON.stringify([line.po, line.supplierId])));
    const filteredWorkspace = { ...workspace, tasks: workspace.tasks.filter(line => paidGroups.has(JSON.stringify([line.po, line.supplierId]))) };
    const purchases = projectPurchaseOrders({ company, workspace: filteredWorkspace, records: payableRecords, now: asOf });
    return projectSettledPurchaseReferences({ company, purchases, lines: matching.map(line => ({ ...line, company })),
      products, asOf, verifiedCosting, includePurchaseDetails });
  };
}

// Receives the existing server-side Purchase and Finance projections after staff access checks.
// Products are exact identities from selected quote or purchase lines, never display names.
export function projectSettledPurchaseReferences({ company, purchases, lines, products, asOf, verifiedCosting,
  includePurchaseDetails = false, includeSplitInputs = false }) {
  if (!companyIds.has(company)) throw Error('Invalid company.');
  const timestamp = new Date(asOf).getTime();
  const cutoff = malaysiaCutoff(asOf);
  const requested = new Set(products.map(({ barcode, ea, packing }) => productKey(barcode, ea, packing)));
  const byId = new Map();
  for (const line of lines) {
    // A duplicate task ID is unresolved evidence and cannot establish a price.
    byId.set(line.id, byId.has(line.id) ? null : line);
  }
  const results = new Map();
  for (const purchase of purchases) {
    if (purchase.company !== company || purchase.currency !== 'MYR' || !purchase.number || !purchase.supplierId ||
        !purchase.id || purchase.procurementSavePending === true) continue;
    if (purchase.procurementContentLocked !== true || !(purchase.finance?.cashPaidCents > 0)) continue;
    if (includeSplitInputs && Number.isFinite(purchase.finance.paidCents) && purchase.finance.paidCents <= 0) continue;
    const payment = confirmedSupplierPayment(purchase.finance);
    if (!payment) continue;
    const at = paymentTime(payment);
    if (at < cutoff || at > timestamp) continue;
    for (const id of new Set(purchase.taskIds || [])) {
      const line = byId.get(id);
      if (!line) continue;
      const key = productKey(line.barcode, line.ea, line.packing);
      if (!requested.has(key)) continue;
      const cost = confirmedLine(purchase, line, verifiedCosting);
      if (!cost) continue;
      const source = JSON.stringify([company, purchase.id, id]);
      if (results.has(source)) continue;
      results.set(source, {
        company, barcode: line.barcode, ea: line.ea, packing: line.packing, supplierId: purchase.supplierId,
        supplierName: purchase.supplierName, purchaseOrderNo: purchase.number, currency: purchase.currency,
        netCostCtn: cost.averageCostCtn, boughtCtn: cost.totalCtn, paidCtn: cost.paidCtn, freeCtn: cost.freeCtn,
        lockedAt: new Date(at).toISOString(),
        ...(includeSplitInputs ? {
          purchaseDate: purchase.createdAt || null,
          prices: cost.moneySource === 'PRICES' ? splitPrices(cost.prices) : null,
          transportMode: ['SELF_COLLECT', 'SUPPLIER_DELIVER'].includes(line.procurement.transportMode)
            ? line.procurement.transportMode : ''
        } : {}),
        ...(includePurchaseDetails ? {
          sourceTaskId: id,
          purchaseDate: purchase.createdAt || null,
          listPriceCtn: cost.prices.lpCtn,
          disc1: cost.prices.disc1,
          disc2: cost.prices.disc2,
          disc3: cost.prices.disc3
        } : {})
      });
    }
  }
  return [...results.values()].sort((a, b) => b.lockedAt.localeCompare(a.lockedAt) ||
    a.purchaseOrderNo.localeCompare(b.purchaseOrderNo));
}

const splitPriceFields = ['lpPc', 'lpCtn', 'disc1', 'disc2', 'disc3'];
function splitPrices(record) {
  if (!record || splitPriceFields.some(key => !Number.isFinite(record[key]) || record[key] < 0) ||
      record.disc1 > 1 || record.disc2 > 1 || record.lpCtn * (1 - record.disc1) * (1 - record.disc2) - record.disc3 <= 0) return null;
  return Object.fromEntries(splitPriceFields.map(key => [key, record[key]]));
}

export function projectSupplierSplitDefaults({ company, workspace, purchases, storedTasks, asOf, verifiedCosting }) {
  const targets = workspace.tasks.filter(row => !row.archived && !row.procurementSource && !row.specialPurchase &&
    !row.openingStock && !row.procurementSavePending && !row.po && !row.supplierId && !row.salesInvoiceLocked &&
    !row.salesInvoiceNumber && !row.procurement?.revision && !row.procurement?.totalCtn && !row.manualCostField?.length &&
    typeof row.barcode === 'string' && /^[0-9]{6,22}$/.test(row.barcode) && row.packing && Number.isSafeInteger(row.ea) && row.ea > 0);
  if (!targets.length) return new Map();
  const keyFor = row => productKey(row.barcode, row.ea, row.packing);
  const products = new Map(targets.map(row => [keyFor(row), row]));
  const suppliers = new Set(workspace.suppliers.map(row => row.id));
  const history = projectSettledPurchaseReferences({ company, purchases,
    lines: workspace.tasks.filter(row => row.po && products.has(keyFor(row))).map(row => ({ ...row, company })),
    products: [...products.values()], asOf, verifiedCosting, includeSplitInputs: true });
  const latest = new Map();
  for (const entry of history) {
    const key = keyFor(entry), current = latest.get(key);
    const at = Date.parse(entry.purchaseDate) || Date.parse(entry.lockedAt);
    const terms = JSON.stringify([entry.supplierId, entry.prices, entry.transportMode]);
    if (!current || at > current.at) latest.set(key, { entry, at, terms, conflicting: false });
    else if (at === current.at && terms !== current.terms) current.conflicting = true;
  }
  const storedById = new Map(storedTasks.map(row => [row.title, row]));
  const defaults = new Map();
  for (const row of targets) {
    const best = latest.get(keyFor(row));
    if (best && !best.conflicting && best.entry.prices && suppliers.has(best.entry.supplierId)) {
      const { supplierId, supplierName, prices, transportMode, purchaseDate, lockedAt } = best.entry;
      defaults.set(row.id, { source: 'PAID_PURCHASE', supplierId, supplierName, prices, transportMode, at: purchaseDate || lockedAt });
      continue;
    }
    const stored = storedById.get(row.id);
    const snapshot = stored?.latestCostReference || stored?.originalCostSnapshot;
    // Pointbase accepts a carton price without a piece price. Use the order's verified carton size.
    const derivePiecePrice = snapshot && snapshot.lpPc == null &&
      (snapshot.eaPerCtn == null || snapshot.eaPerCtn === row.ea);
    const prices = splitPrices(derivePiecePrice ? { ...snapshot, lpPc: snapshot.lpCtn / row.ea } : snapshot);
    if (prices && snapshot.unitBarcode === row.barcode && snapshot.costCurrency === 'MYR' &&
        Number.isFinite(Date.parse(snapshot.capturedAt)) && (snapshot.costStatus === 'CAPTURED' ||
        (snapshot.costStatus === 'ERROR' && snapshot.productStatus === 'ACTIVE' && Array.isArray(snapshot.costIssues) && snapshot.costIssues.length &&
          snapshot.costIssues.every(issue => issue === 'UNAVAILABLE_CBMPERCTN')))) {
      defaults.set(row.id, { source: 'POINTBASE', prices, at: snapshot.capturedAt });
    } else defaults.set(row.id, null);
  }
  return defaults;
}

export function projectPurchaseReferenceCustomers(workspace, shipments, sourceIds) {
  const names = new Map(workspace.customers.map(customer => [customer.id, customer.shortName || customer.name]));
  const taskCustomers = new Map(workspace.tasks.map(task => [task.id, task.customerId]));
  const customersBySource = new Map();
  function add(sourceId, customerId, quantity, field) {
    if (!sourceIds.has(sourceId) || !customerId || !Number.isSafeInteger(quantity) || quantity <= 0) return;
    if (!customersBySource.has(sourceId)) customersBySource.set(sourceId, new Map());
    const customers = customersBySource.get(sourceId);
    const counts = customers.get(customerId) || { customerName: names.get(customerId) || customerId, soldCtn: 0, allocatedCtn: 0 };
    counts[field] += quantity;
    customers.set(customerId, counts);
  }

  for (const allocation of workspace.allocations || []) {
    for (const target of allocation.targets) {
      add(allocation.sourceTaskId, taskCustomers.get(target.taskId), target.quantity, 'allocatedCtn');
    }
  }
  for (const shipment of shipments) {
    if (shipment.company !== workspace.company || !['INVOICED', 'DISPATCHED'].includes(shipment.status) || !shipment.invoice?.number) continue;
    for (const line of shipment.lines) {
      for (const source of line.sources) {
        add(source.sourceTaskId, shipment.customerId, source.quantity, 'soldCtn');
      }
    }
  }
  return new Map([...customersBySource].map(([id, customers]) => [id, [...customers.values()]
    .map(customer => ({ ...customer, allocatedCtn: Math.max(0, customer.allocatedCtn - customer.soldCtn) }))
    .sort((a, b) => b.soldCtn - a.soldCtn || a.customerName.localeCompare(b.customerName))]));
}
