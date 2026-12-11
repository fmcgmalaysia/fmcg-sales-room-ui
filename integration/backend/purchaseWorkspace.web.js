// Master site only. Staff/Supplier field IDs require fresh native readback before deployment.
import { webMethod, Permissions } from 'wix-web-module';
import wixData from 'wix-data';
import { PURCHASE_COLLECTIONS, projectPurchaseWorkspace } from 'backend/purchaseProjection.js';
import { getPurchaseStaffContext } from 'backend/purchaseAccess.js';
import { applyPurchaseProgress } from 'backend/purchaseProgress.js';
import { purchaseOrderList, purchaseOrderReadResult } from 'backend/purchaseOrderWorkflow.js';
import { readPurchaseMargins } from 'backend/purchaseMarginRefresh.js';
import { readCustomerShortNames } from 'backend/customerNamesClient.js';
import { purchaseReceiptInfo } from 'backend/purchaseReceiptInfo.js';
import { operationId } from 'backend/purchaseOperationJournal.js';
import { indexWarehouseCbm, warehouseCbm } from 'backend/warehouseCbm.js';
import { projectPurchaseDisplayOrder } from 'backend/purchaseDisplayOrder.js';
import { purchaseDeskDates } from 'backend/purchaseDeskDates.js';
import { calculatePlanCosting } from 'backend/purchasePlan.js';
import { projectSupplierSplitDefaults } from 'backend/settledPurchaseReference.js';
const options = { suppressAuth: true, consistentRead: true };
async function all(query) {
  let page = await query.limit(1000).find(options), rows = [...page.items];
  while (page.hasNext()) { page = await page.next(); rows.push(...page.items); }
  return rows;
}
async function purchaseActivity(collection) {
  // Save/result recovery still reads its original receipts directly. The task
  // projection needs result receipts only for confirmed historical row ordering.
  const rows = await all(wixData.query(collection).ne('action','PURCHASE_OPERATION_RESULT').ne('action','CUSTOMER_ACCOUNT_DOCUMENT_SAVED').ne('action','CUSTOMER_ACCOUNT_ALLOCATION_SAVED').or(wixData.query(collection).isEmpty('action')));
  const legacyResults = [...new Set(rows.filter(row=>row.action==='PURCHASE_OPERATION_PREPARED'&&row.details?.plan?.displayOrder).map(row=>operationId(row.title,'RESULT')))];
  for(let index=0;index<legacyResults.length;index+=100) rows.push(...await all(wixData.query(collection).hasSome('title',legacyResults.slice(index,index+100))));
  return rows;
}
function applyInitialPurchaseOrder(workspace, activity) {
  const groups = [], rowsByOrder = new Map(), remainingBatches = new Map();
  // A historical backfill is separate from the immutable intake receipt.
  const backfills = new Map();
  for (const event of activity) {
    const receiptId = event.details?.receiptId;
    if (event.action === 'PURCHASE_INTAKE_ORDER_BACKFILLED' && event.result === 'SAVED' &&
        event.company === workspace.company && receiptId) {
      backfills.set(receiptId, backfills.has(receiptId) ? null : event);
    }
  }
  for (const event of activity) {
    if (event.action !== 'ORDER_RECEIVED' || event.result !== 'ACCEPTED') continue;
    let saved = event.details?.purchaseIntakeOrder;
    if (!saved) {
      const backfill = backfills.get(event._id);
      const original = event.details?.taskIds;
      const candidate = backfill?.details?.purchaseIntakeOrder;
      if (backfill?.description === event.description &&
          Array.isArray(original) && Array.isArray(candidate?.taskIds) &&
          candidate.taskIds.length === original.length) {
        const orderedIds = new Set(candidate.taskIds);
        if (orderedIds.size === original.length && original.every(id => orderedIds.has(id))) saved = candidate;
      }
    }
    if (!Array.isArray(saved?.taskIds) || !Number.isFinite(Date.parse(saved.submittedAt))) continue;
    const orderId = event.description;
    groups.push({ ...saved, orderId, batchNumber: event.details?.batchNumber || 0 });
    if (!rowsByOrder.has(orderId)) rowsByOrder.set(orderId, new Map());
    remainingBatches.set(orderId, (remainingBatches.get(orderId) || 0) + 1);
  }
  if (!groups.length) return workspace;

  const tasks = [];
  for (const row of workspace.tasks) {
    const group = rowsByOrder.get(row.orderId);
    if (group) group.set(row.id, row);
    else tasks.push(row);
  }
  groups.sort((left, right) => left.submittedAt.localeCompare(right.submittedAt) ||
    left.orderId.localeCompare(right.orderId) || left.batchNumber - right.batchNumber);
  for (const group of groups) {
    const pendingRows = rowsByOrder.get(group.orderId);
    for (const id of group.taskIds) {
      const row = pendingRows.get(id);
      if (!row) continue;
      tasks.push(row);
      pendingRows.delete(id);
    }
    const left = remainingBatches.get(group.orderId) - 1;
    remainingBatches.set(group.orderId, left);
    if (!left) tasks.push(...pendingRows.values());
  }
  const purchaseDisplayOrder = projectPurchaseDisplayOrder(workspace.company, tasks, workspace.shipmentPlans, activity);
  return { ...workspace, tasks, purchaseDisplayOrder };
}

function sortPurchaseCustomerTasks(tasks, storedTasks) {
  const sortIds = new Map(storedTasks.map(task => [task.title,
    String(task.originalCostSnapshot?.sortNo || task.latestCostReference?.sortNo || '').trim()]));
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  const sorted = tasks.slice();
  const byCustomer = new Map();
  for (const [index, task] of tasks.entries()) {
    if (task.archived || task.procurementSource || task.specialPurchase || !sortIds.get(task.id)) continue;
    if (!byCustomer.has(task.customerId)) byCustomer.set(task.customerId, []);
    byCustomer.get(task.customerId).push({ index, task, sortId: sortIds.get(task.id) });
  }
  for (const group of byCustomer.values()) {
    const ordered = group.slice().sort((left, right) => collator.compare(left.sortId, right.sortId));
    group.forEach(({ index }, position) => { sorted[index] = ordered[position].task; });
  }
  return sorted;
}

export const getPurchaseWorkspace = webMethod(Permissions.SiteMember, async company => {
  if (!PURCHASE_COLLECTIONS[company]) throw Error('Select NCT or GHR.');
  const staff = await getPurchaseStaffContext(company,'VIEW');
  const ids = PURCHASE_COLLECTIONS[company];
  const [orders, tasks, activity, suppliers, purchaseRecords] = await Promise.all([
    all(wixData.query(ids.orders)), all(wixData.query(ids.tasks)), purchaseActivity(ids.activity),
    all(wixData.query('SharedSuppliers')), all(wixData.query('PurchaseOrders').eq('company',company))
  ]);
  const workspace = projectPurchaseWorkspace({ company, orders, tasks, activity, suppliers, staff, confirmedState: undefined });
  let customerNamesError='';
  const [customerNames,margins]=await Promise.all([
    readCustomerShortNames(workspace.customers.map(row=>row.id)).catch(()=>{customerNamesError='客户 Short Name 暂时无法读取，请核对客户资料。';return [];}),
    readPurchaseMargins({ company, orders, tasks, workspace, activity })
  ]);
  workspace.customers=workspace.customers.map(row=>({...row,shortName:customerNames.find(item=>item.customerId===row.id)?.shortName||''}));
  const purchaseOrders=purchaseOrderList({company,workspace,records:purchaseRecords,staff});
  applyPurchaseProgress(workspace,activity,purchaseOrders);
  const receiptInfo = purchaseReceiptInfo(purchaseOrders, activity);
  const purchaseOrdersResult=purchaseOrderReadResult({company,rows:purchaseOrders,names:customerNames,customerNamesError:customerNamesError?'客户 Short Name 暂时无法读取，采购单保留已保存名称。':customerNames.some(row=>!row.shortName)?'客户 Short Name 尚未填写；该客户暂显示已保存名称。':''});
  const cbmEvidence=indexWarehouseCbm(activity);
  const display = applyInitialPurchaseOrder(workspace, activity);
  let dates;
  try { dates = purchaseDeskDates(display, activity); }
  catch (error) { console.warn('Purchase Desk dates unavailable',error.message); }
  let splitDefaults = new Map();
  try {
    splitDefaults = projectSupplierSplitDefaults({ company, workspace: display, purchases: purchaseOrders,
      storedTasks: tasks, asOf: new Date(), verifiedCosting: calculatePlanCosting });
  } catch (error) { console.warn('Supplier split recommendation unavailable', error.message); }
  return { ...display, customerNamesError, purchaseOrders:purchaseOrdersResult, tasks: sortPurchaseCustomerTasks(display.tasks, tasks).map(row => ({ ...row, purchaseDeskDates: dates ? (dates.has(row.id) ? dates.get(row.id) : []) : null, ...(!row.archived&&!row.procurementSource&&!row.specialPurchase&&cbmEvidence.has(row.id)?{cbmPerCtn:warehouseCbm(company,row,cbmEvidence)}:{}), receiptHistory: receiptInfo.get(row.id) || [], gp: margins.get(row.id) ?? null, sourceGp: margins.get('SOURCE:'+row.id) ?? null, ...(splitDefaults.has(row.id) ? { splitPriceDefault: splitDefaults.get(row.id) } : {}) })) };
});
