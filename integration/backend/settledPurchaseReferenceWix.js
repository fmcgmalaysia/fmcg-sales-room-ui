import { readFulfilmentContext } from 'backend/customerFulfilmentService.js';
import { procurementContentLock } from 'backend/paymentHandoff.js';
import { PURCHASE_ORDER_COLLECTION, projectPurchaseOrders } from 'backend/purchaseOrderWorkflow.js';
import { calculatePlanCosting } from 'backend/purchasePlan.js';
import { normalizeStaffAccess } from 'backend/staffManagementPolicy.js';
import { readCustomerShipments } from 'backend/customerShipmentLedger.js';
import wixData from 'wix-data';
import { createSettledPurchaseReferenceReader, projectPurchaseReferenceCustomers } from 'backend/settledPurchaseReference.js';

const readOptions = { suppressAuth: true, consistentRead: true };
const validProduct = ({ barcode, ea } = { barcode: '', ea: 0 }) => typeof barcode === 'string' && /^[0-9]{6,22}$/.test(barcode) &&
  Number.isSafeInteger(ea) && ea > 0;
const productKey = ({ barcode, ea }) => `${barcode}|${ea}`;

const readReferences = createSettledPurchaseReferenceReader({
  async readRecentRecords(company, oldest) {
    let page = await wixData.query(PURCHASE_ORDER_COLLECTION).eq('company', company).ge('_updatedDate', oldest)
      .limit(1000).find(readOptions);
    const records = [...page.items];
    while (page.hasNext()) {
      page = await page.next();
      records.push(...page.items);
    }
    return records;
  },
  readWorkspace: readFulfilmentContext, projectPurchaseOrders, verifiedCosting: calculatePlanCosting,
  isLocked: procurementContentLock
});

export async function readQuotationPaidPurchaseCosts({ record, customerId, products, readSelections }) {
  if (!Array.isArray(products) || products.length > 1000 || products.some(product => !product || !validProduct(product))) {
    throw Error('Invalid quotation purchase history request.');
  }
  if (!products.length) return [];
  const keys = new Set(products.map(productKey));
  const selected = await readSelections(customerId);
  if (!Array.isArray(selected) || selected.some(row => row.customerId !== customerId || row.removed)) {
    throw Error('Quotation selection scope could not be confirmed.');
  }
  const eligible = new Map();
  for (const row of selected) {
    const key = productKey(row);
    if (!keys.has(key) || !validProduct(row) || !row.packing) continue;
    if (!eligible.has(key)) eligible.set(key, new Map());
    const packing = String(row.packing).trim().replace(/\s+/g, ' ').toUpperCase();
    eligible.get(key).set(packing, { barcode: row.barcode, ea: row.ea, packing });
  }
  const requested = [...eligible.values()].filter(packings => packings.size === 1).flatMap(packings => [...packings.values()]);
  const companies = String(record.role).trim().toUpperCase() === 'SUPER ADMIN'
    ? ['NCT', 'GHR'] : normalizeStaffAccess(record.staffAccess ?? {}).companyIds;
  const staff = { staffId: record.title, staffName: record.staffName };
  const history = (await Promise.all(companies.map(company => readReferences({ company, staff, products: requested, customerId })))).flat();
  const groups = new Map();
  for (const entry of history) {
    const key = productKey(entry);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return [...groups.values()].flatMap(entries => {
    entries.sort((a, b) => b.lockedAt.localeCompare(a.lockedAt));
    const first = entries[0];
    if (entries.some(entry => entry.lockedAt === first.lockedAt && entry.netCostCtn !== first.netCostCtn)) return [];
    return [{ barcode: first.barcode, ea: first.ea, netCostMyrCtn: first.netCostCtn, purchasedAt: first.lockedAt,
      history: entries.map(entry => ({ company: entry.company, netCostMyrCtn: entry.netCostCtn, purchasedAt: entry.lockedAt })) }];
  });
}

export async function readSupplierSplitPaidPurchaseCosts({ company, staff, task, workspace }) {
  if (!task || task.archived || !validProduct(task) || !task.packing) throw Error('Purchase reference task is unavailable.');
  const entries = await readReferences({ company, staff, products: [task], workspace, includePurchaseDetails: true });
  if (!entries.length) return [];
  const customers = projectPurchaseReferenceCustomers(workspace, readCustomerShipments(workspace.activity),
    new Set(entries.map(entry => entry.sourceTaskId)));
  return entries.map(({ sourceTaskId, supplierId, supplierName, purchaseOrderNo, purchaseDate, netCostCtn,
    lockedAt, boughtCtn, paidCtn, freeCtn, listPriceCtn, disc1, disc2, disc3 }) =>
    ({ supplierId, supplierName, purchaseOrderNo, purchaseDate, netCostCtn, lockedAt, boughtCtn, paidCtn, freeCtn,
      listPriceCtn, disc1, disc2, disc3, customers: customers.get(sourceTaskId) || [] }));
}
