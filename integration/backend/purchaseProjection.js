// Explicit procurement projection. Never return original order rows or intake snapshots.
import { readSalesShipmentDate } from 'backend/customerShipmentPlan.js';
import { projectPurchaseDisplayOrder } from 'backend/purchaseDisplayOrder.js';
import { taskEditVersion, acceptedSpecialTask } from 'backend/purchaseTaskIdentity.js';
import { readPurchasePlan, readPurchaseShares, confirmedPurchaseState, canWithdrawPurchasePlan } from 'backend/purchasePlan.js';
import { readWarehouseTask } from 'backend/warehouseReceiving.js';
import { readAllocations, allocationVersion, useStockVersions } from 'backend/plannerAllocation.js';
import { readShortage, shortageVersion } from 'backend/purchaseShortage.js';
import { projectQuantityCases, quantityCasesVersion, customerCaseFeedback, customerShortfallRoute } from 'backend/purchaseQuantityCases.js';
import { readCustomerShipments } from 'backend/customerShipmentLedger.js';
import { readShipmentPlans } from 'backend/customerShipmentPlan.js';
import { readSalesDemand } from 'backend/salesOrderAdjustment.js';
import { resolveBatchEntitlements, preferredSourceBatch, purchaseBatchVersion, resolveBatchStock, allocateBatchSources, batchEntries } from 'backend/shipmentBatchAllocation.js';
import { readCreditTransfers } from 'backend/supplierCredit.js';
import { acceptedPurchaseSource, attachPurchaseSourceTotals, purchaseSourcesVersion } from 'backend/purchaseSources.js';
import { projectDeskDeliverySummaries } from 'backend/deskDelivery.js';
import { customerAllocationContext, readAllocationLoans, projectSupplyAllocation } from 'backend/customerAllocationContext.js';
import { allocationOriginInfo } from 'backend/allocationOriginInfo.js';
import { readSupportDesks } from 'backend/supportDesk.js';
import { deskTaskPortions } from 'backend/shortloadResolutionModel.js';
import { readPhysicalOutflows } from 'backend/physicalOutflow.js';
import { projectOpeningStockSources } from 'backend/openingStockState.js';
const text = value => String(value ?? '').trim();
const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const stamp = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : null;
export const PURCHASE_COLLECTIONS = Object.freeze({
  NCT: { orders: 'NCTOrders', tasks: 'NCTTasks', activity: 'NCTActivity' },
  GHR: { orders: 'NCTOrders1', tasks: 'NCTTasks1', activity: 'NCTActivity1' }
});
export function requirePurchaseStaff(member, records) {
  const email = text(member?.loginEmail).toLowerCase();
  if (!member?._id || !email || member.status !== 'APPROVED') throw Error('Please sign in with your approved Master staff account.');
  const matches = records.filter(row => text(row.staffEmail).toLowerCase() === email);
  if (matches.length !== 1) throw Error('Master staff access is not configured.');
  const row = matches[0], role = text(row.role).toUpperCase();
  const departments = Array.isArray(row.departments) ? row.departments.map(value => text(value).toUpperCase()) : [];
  if (!text(row.title) || text(row.description) !== member._id || !text(row.staffName) || text(row.staffStatus).toUpperCase() !== 'ACTIVE' ||
      !(departments.includes('PURCHASE') || role === 'SUPER ADMIN' || role === 'TOP MANAGEMENT')) throw Error('Purchase access is not authorized.');
  return { staffId: text(row.title), staffName: text(row.staffName), role };
}
export function projectPurchaseWorkspace({ company, orders, tasks, activity, suppliers, staff, confirmedState }) {
  if (!PURCHASE_COLLECTIONS[company]) throw Error('Select NCT or GHR.');
  const confirmed=confirmedState||confirmedPurchaseState({company,tasks,activity});
  tasks=confirmed.tasks;activity=confirmed.activity;
  let shipmentPlans;
  const getShipmentPlans = () => (shipmentPlans ??= readShipmentPlans(activity));
  const accepted = new Map(), receiptByTask = new Map();
  for (const event of activity) {
    if (event.action !== 'ORDER_RECEIVED' || event.result !== 'ACCEPTED') continue;
    const orderId = text(event.description), submissionId = text(event.details?.submissionId), ids = event.details?.taskIds;
    if (!orderId || !submissionId || !Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw Error('Master receipt requires review.');
    const batch = event.details.batchNumber, known = accepted.get(orderId) || new Map();
    if (batch !== undefined && (!Number.isSafeInteger(batch) || batch < 1 ||
        submissionId !== company + '-' + orderId + '-' + batch)) throw Error('Invalid Master batch receipt.');
    if (known.has(batch) || (known.size && batch === undefined) || known.has(undefined) ||
        ids.some(id => receiptByTask.has(id))) throw Error('Duplicate Master receipt requires review.');
    const receipt = { orderId, submissionId, ids: new Set(ids), receivedAt: stamp(event.activityTime) };
    known.set(batch, receipt);
    accepted.set(orderId, known);
    ids.forEach(id => receiptByTask.set(id, receipt));
  }
  const rows = [], seen = new Set(), customers = new Map();let allocations=readAllocations(activity);
  for (const task of tasks) {
    if (!accepted.has(text(task.description))) continue;
    const specialEvent=activity.filter(event=>event.action==='SPECIAL_PURCHASE_ADDED'&&event.imageAltText===task.title&&event.result==='SAVED');
    const sourceEvent=activity.filter(event=>event.action==='PURCHASE_SOURCE_ADDED'&&event.imageAltText===task.title&&event.result==='SAVED');
    const receipt = receiptByTask.get(text(task.title)) ||
      (specialEvent.length === 1 ? receiptByTask.get(specialEvent[0].details?.parentTaskId) : null) ||
      (sourceEvent.length === 1 ? receiptByTask.get(task.customerDemandTaskId) : null);
    if (!receipt || receipt.orderId !== text(task.description)) continue;
    if (seen.has(task.title)) throw Error('Duplicate task identity requires review.');
    const matched = orders.filter(row => row.title === task.description && row.sourceLineId === task.imageAltText && row.submissionId === receipt.submissionId);
    if (matched.length !== 1) throw Error('Accepted task has no unique order line.');
    const order = matched[0];
    if(!receipt.ids.has(text(task.title)) && !acceptedSpecialTask(task,order,receipt,specialEvent[0],tasks.find(row=>row.title===specialEvent[0]?.details?.parentTaskId)) && !acceptedPurchaseSource(task,order,receipt,sourceEvent[0],tasks.find(row=>row.title===task.customerDemandTaskId))) continue;
    if (!text(order.customerId) || !text(order.customerCompanyName) || !text(order.description) || !text(order.image)) throw Error('Accepted product identity is incomplete.');
    seen.add(task.title);
    customers.set(order.customerId, { id: order.customerId, name: order.customerCompanyName });
    const snapshot = task.latestCostReference || task.originalCostSnapshot || {};
    const procurement=confirmed.plans.get(task.title)||readPurchasePlan(task,activity),warehouse=readWarehouseTask(task,activity,allocations);
    if(procurement.withdrawn&&task.procurementSource)continue;
    if(canWithdrawPurchasePlan(task,procurement,warehouse,allocations))procurement.withdrawable=true;
    const shipmentDate=readSalesShipmentDate(task.description,order.customerId,order.submissionId,order.estimatedShipmentDate,activity);
    const salesDemand=!task.procurementSource&&!task.specialPurchase?readSalesDemand(task.title,order.orderQtyInCtn,activity):null;
    rows.push({
      procurementSource:task.procurementSource===true,customerDemandTaskId:task.procurementSource?task.customerDemandTaskId:null,
      id: task.title, qtyEdited: activity.some(event=>event.imageAltText===task.title&&event.action==='PURCHASE_QTY_REDUCED'&&event.result==='SAVED'), editVersion:taskEditVersion(task), orderId: task.description, sourceLineId: task.imageAltText,
      customerId: order.customerId, barcode: order.description, name: order.image, packing: text(order.imageAltText), brandName:text(snapshot.brandName),
      productImageUrl: /^https:\/\/[^\s<>"']+$/i.test(order.productImageUrl || '') ? order.productImageUrl : '',
      ea: number(order.orderId), ord: salesDemand?.revision?salesDemand.requested:number(task.purchaseQtyInCtn), requested: task.specialPurchase&&specialEvent.length===1?number(specialEvent[0].details?.extraQty):salesDemand?.requested??number(order.orderQtyInCtn), salesDemandRevision:salesDemand?.revision||'',originalCommitment:number(task.purchaseQtyInCtn), inc: warehouse?warehouse.customerReceived:number(task.receivedQtyInCtn),
      procurement: {...procurement,updatedAt:stamp(procurement.updatedAt),expectedExtra:procurement.extraCtn??(procurement.totalCtn===null?null:Math.max(0,procurement.totalCtn-task.purchaseQtyInCtn)),availableCtn:warehouse?(warehouse.stock?.usableReceived??warehouse.accepted)-(allocations.find(row=>row.sourceTaskId===task.title)?.targets||[]).reduce((sum,row)=>sum+row.quantity,0):null,allocationEnabled:Boolean(warehouse?.accepted)},
      warehouse:warehouse?{hasPhysicalReceipt:warehouse.hasPhysicalReceipt,accepted:warehouse.accepted,rejected:warehouse.rejected,issue:warehouse.issue,stock:warehouse.stock,updatedAt:warehouse.at}:null,
      ...(sourceEvent[0]?.details?.supplyPurpose?{supplyPurpose:sourceEvent[0].details.supplyPurpose,replacementLimit:sourceEvent[0].details.replacementLimit}:{}),supplierId: text(task.supplierId), po: text(task.ourPoNumber), customerPo: text(order.customerPoNumber), salesInvoiceNumber: text(order.salesInvoiceNumber), salesInvoiceLocked: Boolean(text(order.financialLockedBy)),
      transactionCurrency: text(order.transactionCurrency), costCurrency: 'MYR',
      lpPc: number(task.lpPc), lpCtn: number(task.lpCtn), disc1: number(task.disc1), disc2: number(task.disc2), disc3: number(task.disc3),
      netCostCtn: ['lpCtn','disc1','disc2','disc3'].every(key=>number(task[key])!==null)?Number((task.lpCtn*(1-task.disc1)*(1-task.disc2)-task.disc3).toFixed(2)):number(snapshot.netCostCtn), cbmPerCtn: number(order.cbmCtn),
      costStatus: text(task.costStatus), costErrorReason: text(task.costErrorReason), costCapturedAt: stamp(task.lastCostCaptureTime),
      manualCostField:Array.isArray(task.manualCostField)?task.manualCostField:[],
      stage: text(task.purchaseStage), risk: task.risk === true, riskReason: text(task.riskReason),
      archived: task.purchaseStage === 'SHIPPED' && Boolean(text(order.salesInvoiceNumber)),
      specialPurchase: task.specialPurchase === true, specialPurchaseReason: text(task.specialPurchaseReason),
      rowPosition: number(task.rowPosition), masterReceivedAt: stamp(order.masterReceivedTime) || receipt.receivedAt,
      submittedAt: stamp(order.salesSubmissionTime), submittedByName: text(order.submittedByStaffName),
      estimatedShipmentDate: shipmentDate.date || null,
      shipmentDate,
      history: activity.filter(event => event.description === task.description &&
        ['ORDER_RECEIVED', 'COST_CAPTURE', 'COST_RETRY_ATTEMPT', 'COST_RETRY_CAPTURED', 'COST_RETRY_RESULT','PURCHASE_PRICE_SAVED','PURCHASE_AVERAGE_COST_APPLIED','PURCHASE_PLAN_SAVED','PURCHASE_ROW_MOVED','PURCHASE_PO_ASSIGNED','PURCHASE_QTY_REDUCED','SPECIAL_PURCHASE_ADDED','PURCHASE_SOURCE_ADDED'].includes(event.action) &&
        (event.imageAltText === task.title || (event.action === 'ORDER_RECEIVED' && event.details?.submissionId === receipt.submissionId))).map(event => ({
          id: text(event.title), action: text(event.action), time: stamp(event.activityTime),
          requestId: text(event.details?.requestId), retryOutcome: event.action === 'COST_RETRY_RESULT' ? {
            ok: event.details?.outcome?.ok === true, error: text(event.details?.outcome?.error)
          } : null,
          actor: event.actorType === 'SYSTEM' ? 'System' : text(event.initiatedByStaffName),
          taskId:task.title,planTransportMode:event.action==='PURCHASE_PLAN_SAVED'?event.details?.transportMode:undefined,commercialChanged:event.details?.commercialChanged,amendment:event.details?.amendment,commercialBefore:event.details?.commercialBefore||null,commercialAfter:event.details?.commercialAfter||null,
          initiatedBy: text(event.initiatedByStaffName), result: text(event.result), message: text(event.message)
          ,changes:['PURCHASE_PRICE_SAVED','PURCHASE_AVERAGE_COST_APPLIED','PURCHASE_PLAN_SAVED','PURCHASE_ROW_MOVED','PURCHASE_PO_ASSIGNED','PURCHASE_QTY_REDUCED'].includes(event.action)?{before:event.details?.before??null,after:event.details?.after??null,reason:text(event.details?.reason),...(event.action==='PURCHASE_AVERAGE_COST_APPLIED'?{calculation:event.details?.calculation}:{} )}:event.action==='SPECIAL_PURCHASE_ADDED'?{parentTaskId:text(event.details?.parentTaskId),extraQty:number(event.details?.extraQty),reason:text(event.details?.reason)}:null
        })).sort((a, b) => String(a.time).localeCompare(String(b.time)))
    });
  }
  const invoicedShipments=readCustomerShipments(activity).filter(shipment=>shipment.company===company&&['INVOICED','DISPATCHED'].includes(shipment.status));
  for(const row of rows.filter(row=>row.procurementSource)){row.requested=0;row.procurement.expectedExtra=row.procurement.extraCtn??0;}
  attachPurchaseSourceTotals(rows);
  for(const root of rows.filter(row=>!row.procurementSource&&!row.specialPurchase)){
    const sources=rows.filter(row=>row.id===root.id||row.customerDemandTaskId===root.id);
    const fixed=readPurchaseShares(root.id,activity);
    if(fixed.shares){if(fixed.shares.length!==sources.length)throw Error('Supplier allocation save requires confirmation. Retry the original request.');for(const source of sources){const share=fixed.shares.find(item=>item.taskId===source.id);if(!share||share.totalCtn!==(source.procurement.totalCtn||0))throw Error('Supplier allocation save requires confirmation. Retry the original request.');/** @type {typeof source.procurement & {customerCtn:number}} */ (source.procurement).customerCtn=share.customerCtn;source.procurement.expectedExtra=share.totalCtn-share.customerCtn;}/** @type {typeof root & {sourcing:{unplacedCtn:number}}} */ (root).sourcing.unplacedCtn=Math.max(0,root.ord-fixed.shares.reduce((sum,share)=>sum+share.customerCtn,0));continue;}
    if(!sources.some(row=>row.procurement.totalCtn>0))continue;
    let extra=Math.max(0,sources.reduce((sum,row)=>sum+(row.procurement.totalCtn||0),0)-root.ord);
    for(const source of sources.filter(row=>row.procurementSource)){source.procurement.expectedExtra=Math.min(extra,source.procurement.extraCtn||0);extra-=source.procurement.expectedExtra;}
    root.procurement.expectedExtra=extra;
  }
  for(const root of rows.filter(row=>row.salesDemandRevision)){
    const sources=rows.filter(row=>row.id===root.id||row.customerDemandTaskId===root.id);let remaining=root.requested,planned=0;
    const plan=getShipmentPlans().find(plan=>plan.customerId===root.customerId&&plan.orderId===root.orderId&&plan.batches.some(batch=>batch.lines.some(line=>line.taskId===root.id))),baseline=plan?.sourceBaselines?.find(row=>row.taskId===root.id),matrix=plan?allocateBatchSources(batchEntries(plan,root.id),sources.map(source=>{const held=baseline?.sources.find(row=>row.id===source.id),total=source.procurement.totalCtn||0,customer=Math.max(0,total-(source.procurement.expectedExtra||0));return {id:source.id,quantity:held?Math.min(customer,held.customerCtn+Math.max(0,total-held.totalCtn)):customer,batchId:preferredSourceBatch(source.id,activity)};})):null;
    for(const source of sources){const customer=source.supplyPurpose==='STOCK'?0:matrix?matrix.reduce((sum,batch)=>sum+(batch.find(row=>row.id===source.id)?.quantity||0),0):Math.max(0,(source.procurement.totalCtn||0)-(source.procurement.expectedExtra||0));const kept=Math.min(customer,remaining);remaining-=kept;planned+=kept;source.procurement.customerCtn=kept;source.procurement.expectedExtra=(source.procurement.totalCtn||0)-kept;}
    root.salesCommittedQty=Math.min(root.requested,sources.some(row=>row.procurement.totalCtn>0)?planned:root.originalCommitment);root.sourcing.unplacedCtn=Math.max(0,root.requested-planned);
  }
  // A formal replacement PO takes over only the proven missing customer share.
  // Original PO totals, receipt histories, supplier obligations and costs remain intact.
  for(const root of rows.filter(row=>!row.procurementSource&&!row.specialPurchase)){
    const group=rows.filter(row=>row.id===root.id||row.customerDemandTaskId===root.id);
    for(const source of group){source.procurement.customerCtn=source.supplyPurpose==='STOCK'?0:source.procurement.customerCtn??Math.max(0,(source.procurement.totalCtn||0)-(source.procurement.expectedExtra||0));source.procurement.expectedExtra=(source.procurement.totalCtn||0)-source.procurement.customerCtn;}
    for(const replacement of group.filter(row=>row.po&&row.supplyPurpose==='REPLACE_GAP')){
      if(!Number.isSafeInteger(replacement.replacementLimit)||replacement.replacementLimit<1)throw Error('Replacement supply history requires review.');
      let remaining=Math.min(replacement.procurement.totalCtn,replacement.replacementLimit)-replacement.procurement.customerCtn;
      for(const source of group.filter(row=>row.id!==replacement.id&&row.supplyPurpose!=='REPLACE_GAP'&&(row.warehouse?.issue||row.warehouse?.stock?.excluded>0))){
        const usable=source.warehouse.stock?.usableReceived??source.warehouse.accepted,missing=Math.max(0,source.procurement.customerCtn-usable),take=Math.min(Math.max(0,remaining),missing);
        source.procurement.customerCtn-=take;source.procurement.expectedExtra+=take;replacement.procurement.customerCtn+=take;replacement.procurement.expectedExtra-=take;remaining-=take;
      }
    }
  }
  for(const row of rows){const invoices=invoicedShipments.filter(shipment=>shipment.lines.some(line=>line.taskId===row.id));row.salesFulfilment={invoicedQty:invoices.reduce((sum,shipment)=>sum+shipment.lines.find(line=>line.taskId===row.id).quantity,0),invoices:invoices.map(shipment=>({shipmentId:shipment.id,number:shipment.invoice.number,date:shipment.invoice.date,quantity:shipment.lines.find(line=>line.taskId===row.id).quantity,at:shipment.invoice.at,dispatched:shipment.status==='DISPATCHED'})),sourceInvoicedQty:invoicedShipments.flatMap(shipment=>shipment.lines).flatMap(line=>line.sources).filter(source=>source.sourceTaskId===row.id).reduce((sum,source)=>sum+source.quantity,0)};}
  // Resolve existing automatic customer earmarks only from verified physical
  // receipts. Legacy quantities without receipt evidence retain their review path.
  rows.push(...projectOpeningStockSources(company,activity));
  const physicalAllocation=customerAllocationContext({company,tasks:rows},activity,allocations,'');
  const automatic=physicalAllocation.sources.filter(source=>(source.implicit||source.automaticDelta>0)&&source.targets.length).map(source=>({...allocations.find(row=>row.sourceTaskId===source.id),sourceTaskId:source.id,revision:allocations.find(row=>row.sourceTaskId===source.id)?.revision||'',targets:source.targets.map(({protectedQuantity,...target})=>target),automatic:true}));
  allocations=allocations.filter(source=>!automatic.some(auto=>auto.sourceTaskId===source.sourceTaskId)).concat(automatic);
  for(const row of rows.filter(row=>!row.procurementSource&&!row.specialPurchase))if(row.warehouse?.hasPhysicalReceipt||physicalAllocation.sources.some(source=>source.targets.some(target=>target.taskId===row.id)))row.inc=allocations.reduce((n,source)=>n+(source.targets.find(target=>target.taskId===row.id)?.quantity||0),0);
  for(const row of rows){row.procurement.amendmentCount=new Set(row.history.filter(event=>event.amendment===true).map(event=>event.requestId||event.id)).size;row.shortage=readShortage(row.id,activity);row.shortageVersion=shortageVersion(row,activity);row.demandReviewRequired=activity.some(event=>event.imageAltText===row.id&&event.action==='PURCHASE_QTY_REDUCED'&&event.result==='SAVED'&&event.details?.authorizedRole!=='SUPER ADMIN');}
  const quantityCases=projectQuantityCases({company,tasks:rows},activity);
  for(const row of rows){
    row.quantityCases=quantityCases.filter(item=>item.taskId===row.id);
    const related=quantityCases.filter(item=>item.customerDemandTaskId===(row.customerDemandTaskId||row.id));
    if(related.some(item=>item.revision)){
      const feedback=customerCaseFeedback(related),receipt=row.quantityCases.find(item=>item.kind==='RECEIPT');
      row.shortage={...feedback,supplierDecision:receipt?.decision?.supplierDecision||'PENDING',financeRequired:Boolean(receipt),scopedCases:true};
    }
  }
  if ([...receiptByTask.keys()].some(id => !seen.has(id))) throw Error('Accepted receipt is missing a task. Please contact Admin.');
  for(const root of rows.filter(row=>!row.procurementSource&&!row.specialPurchase)){
    const plan=getShipmentPlans().find(plan=>plan.customerId===root.customerId&&plan.orderId===root.orderId&&plan.batches.some(batch=>batch.lines.some(line=>line.taskId===root.id)));
    if(plan){const sources=rows.filter(row=>row.id===root.id||row.customerDemandTaskId===root.id).map(row=>({id:row.id,quantity:Math.max(0,(row.procurement.totalCtn||0)-(row.procurement.expectedExtra||0)),batchId:preferredSourceBatch(row.id,activity)}));root.batchEntitlements=resolveBatchEntitlements(plan,root.id,{committed:root.salesCommittedQty??root.ord,received:Math.max(0,root.inc||0)},sources);}
  }
  rows.sort((a, b) => a.customerId.localeCompare(b.customerId) || (a.rowPosition ?? Infinity) - (b.rowPosition ?? Infinity) || String(a.masterReceivedAt).localeCompare(String(b.masterReceivedAt)) ||
    a.orderId.localeCompare(b.orderId) || a.id.localeCompare(b.id));
  for(const root of rows.filter(row=>row.batchEntitlements)){
    const plan=getShipmentPlans().find(plan=>plan.batches.some(batch=>batch.lines.some(line=>line.taskId===root.id)));
    const stock=allocations.flatMap(allocation=>{const quantity=allocation.targets.find(target=>target.taskId===root.id)?.quantity;return quantity?[{id:allocation.sourceTaskId,quantity,batchId:preferredSourceBatch(allocation.sourceTaskId,activity)}]:[];});
    if(stock.length&&root.batchEntitlements.some(row=>row.coverage)){const received=resolveBatchStock(plan,root.id,stock);root.batchEntitlements.forEach((row,index)=>{row.metrics.received=Math.min(row.metrics.committed,received[index]);});}
    const bound=allocations.flatMap(source=>{const target=source.targets.find(row=>row.taskId===root.id);return target?.batches?[target]:[];});
    if(bound.length){
      if(allocations.some(source=>{const target=source.targets.find(row=>row.taskId===root.id);return target?.quantity>0&&!target.batches;}))throw Error('Customer allocation batch binding requires review.');
      for(const batch of root.batchEntitlements){const received=bound.reduce((n,target)=>n+(target.batches.find(row=>row.id===batch.id)?.quantity||0),0);if(received>batch.quantity)throw Error('Customer batch allocation exceeds demand.');batch.metrics.received=received;}
    }
    root.batchAllocationVersion=purchaseBatchVersion({tasks:rows},root);
  }
  const supply=projectSupplyAllocation({company,tasks:rows},physicalAllocation);
  for(const row of rows){const allocation=supply.find(item=>item.taskId===row.id);if(allocation)row.supplyAllocation=allocation;}
  const workspace={company,tasks:rows};
  const handoffs=rows.flatMap(row=>{const route=customerShortfallRoute(workspace,row);return route?[[row,route]]:[];});
  if(handoffs.length){
    const hasRoute=handoffs.some(([,route])=>route.revision);
    const desks=hasRoute?readSupportDesks(activity,company):[],flows=hasRoute?readPhysicalOutflows(activity):[];
    for(const [row,route] of handoffs){
      const desk=route.revision?desks.find(state=>state.customerId===row.customerId):null;
      const assignment=desk?.assignments.find(item=>item.taskId===row.id);
      const handled=Boolean(route.revision&&assignment?.shortfallRevision===route.revision);
      const pending=handled?deskTaskPortions(activity,desk,row,flows).find(part=>part.desk===0):null;
      const splitQuantity=route.splitQuantity??route.received;
      const waitingForRemainder=route.stage==='SOURCING'?0:route.waiting;
      const missing=pending?Math.min(route.toArrange,Math.max(0,pending.quantity-pending.allocated-waitingForRemainder)):0;
      row.customerShortfall={...route,
        splitRequired:route.route==='SUPPORT_SPLIT'&&!handled&&splitQuantity>0&&splitQuantity<route.demand&&route.toArrange>0,
        arranged:handled,
        remainder:missing>0?{quantity:pending.quantity,covered:pending.allocated,missing}:null
      };
    }
  }
  const borrowing=readAllocationLoans(activity);
  for(const row of rows){row.borrowingPayable=borrowing.filter(loan=>loan.borrowerTaskId===row.id).reduce((n,loan)=>n+loan.outstanding,0);row.borrowingReceivable=borrowing.filter(loan=>loan.lenderTaskId===row.id).reduce((n,loan)=>n+loan.outstanding,0);row.borrowingOutstanding=row.borrowingPayable+row.borrowingReceivable;if(row.borrowingOutstanding>0)row.archived=false;}
  const pendingRoots=new Set(confirmed.pending.map(item=>item.rootId));
  const pendingIds=new Set(rows.filter(row=>pendingRoots.has(row.customerDemandTaskId||row.id)).map(row=>row.id));
  // A borrower may depend on this source even though it belongs to another customer.
  for(const source of allocations)if(pendingIds.has(source.sourceTaskId))for(const target of source.targets||[])pendingIds.add(target.taskId);
  for(const row of rows)if(pendingIds.has(row.id))row.procurementSavePending=true;
  const version = allocationVersion({company,tasks:rows},activity);
  const allocationContext = customerAllocationContext({company,tasks:rows},activity,allocations,version);
  return {
    company, staff: { staffId: staff.staffId, staffName: staff.staffName, memberId:staff.memberId, canEditCustomerDemand:staff.role==='SUPER ADMIN' }, fetchedAt: new Date().toISOString(),sourcesVersion:purchaseSourcesVersion({company,tasks:rows}),allocationVersion:version,allocations,creditTransfers:readCreditTransfers(activity),
    customers: [...customers.values()].sort((a, b) => a.name.localeCompare(b.name)), tasks: rows,quantityCasesVersion:quantityCasesVersion({company,tasks:rows},activity),
    suppliers: suppliers.map(row => ({ id: text(row.title), name: text(row.companyName), shortName: text(row.shortName), brands:Array.isArray(row.brands)?row.brands.filter(value=>typeof value==='string').map(text):[] }))
      .filter(row => row.id && row.name).sort((a, b) => a.name.localeCompare(b.name)),
    shipmentPlans: getShipmentPlans(),
    purchaseDisplayOrder:projectPurchaseDisplayOrder(company,rows,getShipmentPlans(),activity),
    paymentRequestsConnected: false,
    allocationOrigins:allocationOriginInfo(activity),
    deskDeliveries:projectDeskDeliverySummaries(activity),
    allocationContext:{...allocationContext,useStockVersions:useStockVersions(allocationContext,allocations)}
  };
}
