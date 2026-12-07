import { fulfilmentStore, readFulfilmentContext } from 'backend/customerFulfilmentService.js';
import { PURCHASE_COLLECTIONS } from 'backend/purchaseProjection.js';
import { createPackingListOperations, projectPackingWorkroom } from 'backend/packingListOperations.js';
import { projectPackingContext } from 'backend/packingListContext.js';
import { packingAvailability } from 'backend/packingListModel.js';
import { requestPurchaseDocument } from 'backend/purchaseDocumentClient.js';
import { projectDeskDeliverySummaries, pendingDeskAuthorizations, deskLineReadiness, deskOpeningLotPlan } from 'backend/deskDelivery.js';
import { readSupportDesks, currentSupportDeskState, readSupportDeskLocks, supportDeskBatchId, deskReceiptsComplete } from 'backend/supportDesk.js';
import { projectWarehouseDeliveryList, projectWarehouseDeliveryReceipt, currentDeskDeliveries } from 'backend/warehouseDeliveryView.js';
import { createShortloadResolutionOperations, pendingShortloadResolutions } from 'backend/shortloadResolution.js';
import { deskTaskPortions, readShortloadResolutions, readDeskCommitments } from 'backend/shortloadResolutionModel.js';
import { readPhysicalOutflows, deskLoadedInvoiceQuantity } from 'backend/physicalOutflow.js';
import { indexWarehouseCbm, validCbm, warehouseCbm } from 'backend/warehouseCbm.js';
import { readWarehouseProductIndex } from 'backend/warehouseStockProductIndex.js';
const readContext=async(company,staff,options)=>projectPackingContext(await readFulfilmentContext(company,staff,options));
const saveDeskOperation=createPackingListOperations({store:fulfilmentStore,names:PURCHASE_COLLECTIONS,readContext,documentService:requestPurchaseDocument});
const resolveShortload=createShortloadResolutionOperations({store:fulfilmentStore,names:PURCHASE_COLLECTIONS,readContext});
export async function savePackingOperation(request){if(request.input?.action==='DESK_RESOLVE')return resolveShortload(request);if(!['DESK_SEND','DESK_LOAD','DESK_RECALL','DESK_PHOTOS','DESK_EXPIRY'].includes(request.input?.action))throw Error('Desk delivery must be authorized from Support ENTRY. The standalone Packing List is retired.');const result=await saveDeskOperation(request);return request.staff.packingDepartment==='WAREHOUSE'?projectWarehouseDeliveryReceipt(result):result;}
function orderDeliveryRows(list,taskIds){
 if(!taskIds)return list;
 const ranks=new Map(taskIds.map((id,i)=>[id,i]));
 return {...list,lines:[...list.lines].sort((a,b)=>(ranks.get(a.taskId)??ranks.size)-(ranks.get(b.taskId)??ranks.size)||(a.taskId<b.taskId?-1:a.taskId>b.taskId?1:0))};
}
function issuedDeliveryRows(list,invoice){
 const order=invoice?.snapshot.rowOrder;
 if(!order)return list;
 const ids=new Set(order);
 return orderDeliveryRows({...list,lines:list.lines.filter(line=>ids.has(line.taskId)||line.loaded>0)},order);
}
const deliverySortCollator=new Intl.Collator('en',{numeric:true,sensitivity:'base'});
const deliveryBarcode=line=>String(line.barcode??'').trim();
function sortDeliveryByPointbase(list,products){
 if(!products.size)return list;
 const sortId=line=>products.get(deliveryBarcode(line))?.sortId;
 return {...list,lines:[...list.lines].sort((a,b)=>{
  const left=sortId(a),right=sortId(b);
  if(left&&right)return deliverySortCollator.compare(left,right);
  return Number(Boolean(right))-Number(Boolean(left));
 })};
}
export async function readPackingWorkroom(company,staff,{activityRead=undefined}={}){
 const context=await readContext(company,staff,{includeSuppliers:false,activityRead}),view=projectPackingWorkroom(context,staff.packingDepartment),locks=readSupportDeskLocks(context.physicalContext),desks=readSupportDesks(context.physicalContext.activity,company).map(state=>currentSupportDeskState(context.physicalContext,state,locks)),issued=locks.filter(row=>row.status==='ISSUED'),lists=view.lists.filter(list=>list.desk).map(list=>{const state=desks.find(row=>row.customerId===list.customerId);const currentAuthorization=Boolean(state?.deliveryHolds?.some(hold=>hold.listId===list.id));const awaitingDeskArchive=currentAuthorization&&issued.some(row=>row.archiveRequired===true&&row.customerId===list.customerId&&row.desk===list.desk.number&&row.snapshot.batchId===list.desk.batchId);return {...list,currentAuthorization,awaitingDeskArchive,batchComplete:list.status!=='CANCELLED'&&!currentAuthorization&&issued.some(row=>row.customerId===list.customerId&&row.desk===list.desk.number&&(row.snapshot.batchId||supportDeskBatchId({company,customerId:list.customerId},list.desk.number))===(list.desk.batchId||supportDeskBatchId({company,customerId:list.customerId},list.desk.number))),currentDesk:currentAuthorization?{references:state?.references?.find(row=>row.desk===list.desk.number)||null,shipment:state?.shipments.find(row=>row.desk===list.desk.number)||null}:{references:list.desk.references||null,shipment:list.desk.shipment||null}};});
 const common={company,version:view.version,readAt:view.readAt,deskDeliveryVersion:2,staff:{staffName:staff.staffName},department:staff.packingDepartment};
 if(staff.packingDepartment==='WAREHOUSE'){
  const cbmEvidence=indexWarehouseCbm(context.physicalContext.activity);
  const orderTasks=new Map(context.physicalContext.tasks.map(task=>[task.id,task]));
  const openLists=currentDeskDeliveries(lists,desks).filter(list=>list.lines.length);
  const sortable=list=>!list.awaitingDeskArchive&&!list.batchComplete&&list.status!=='COMPLETED';
  const barcodes=[...new Set(openLists.filter(sortable).flatMap(list=>list.lines.map(deliveryBarcode)).filter(Boolean))];
  let products=new Map();
  if(barcodes.length){
   try{({products}=await readWarehouseProductIndex(barcodes,{snapshotOnly:true}));}
   catch(error){console.warn('Warehouse delivery Sort ID snapshot is unavailable.',error.message);}
  }
  const authorized=openLists.map(list=>{
   const available=new Map(packingAvailability(context,list.id).map(row=>[row.taskId,row]));
   const state=desks.find(row=>row.customerId===list.customerId),batchId=list.desk.batchId||supportDeskBatchId(state,list.desk.number);
   const invoice=issued.find(row=>row.customerId===list.customerId&&row.desk===list.desk.number&&row.snapshot.batchId===batchId);
   const lines=list.lines.map(line=>{
    const stock=available.get(line.taskId),orderTask=orderTasks.get(line.taskId);
    const productImageUrl=line.productImageUrl||(orderTask&&orderTask.customerId===list.customerId?orderTask.productImageUrl:'');
    const canFillCbm=!invoice&&list.status!=='COMPLETED'&&!list.batchComplete&&orderTask&&orderTask.customerId===list.customerId&&!orderTask.archived&&!orderTask.procurementSource&&!orderTask.specialPurchase;
    const confirmed=cbmEvidence.get(line.taskId)?.some(event=>event.details?.supportRefresh===true);
    const cbm=canFillCbm&&(!validCbm(line.cbm)||confirmed)?warehouseCbm(company,orderTask,cbmEvidence):null;
    const readiness=deskLineReadiness(context,list,line,stock);
    if(readiness.state==='AWAITING_ALLOCATION'&&orderTask?.customerShortfall?.splitRequired===true&&
     orderTask.customerId===list.customerId&&(line.resolution?.maximum??line.quantity)>0)readiness.needsSupportDecision=true;
    const openingPick=readiness.ready?deskOpeningLotPlan(context,list,line):null;
    return {...line,...(productImageUrl?{productImageUrl}:{}),...(validCbm(cbm)?{cbm}:{}),...openingPick,readiness,readyQuantity:stock&&!stock.review?Math.max(0,Math.min((line.resolution?.maximum??line.quantity)-line.loaded,stock.readyToArrange)):0};
   });
   if(invoice?.snapshot.rowOrder)return projectWarehouseDeliveryList(issuedDeliveryRows({...list,lines},invoice));
   const order=state?.rowOrders?.find(row=>row.desk===list.desk.number&&row.batchId===batchId)?.taskIds??[];
   const ordered=orderDeliveryRows({...list,lines},order);
   return projectWarehouseDeliveryList(!invoice&&sortable(list)?sortDeliveryByPointbase(ordered,products):ordered);
  });
  return {...common,lists:authorized,completedLists:lists.filter(list=>list.batchComplete).map(list=>{
   const batchId=list.desk.batchId||supportDeskBatchId({company,customerId:list.customerId},list.desk.number);
   const invoice=issued.find(row=>row.customerId===list.customerId&&row.desk===list.desk.number&&row.snapshot.batchId===batchId);
   return projectWarehouseDeliveryList(issuedDeliveryRows(list,invoice));
  })};
 }
 const physical=context.physicalContext;
 const resolved=new Set([...readShortloadResolutions(physical.activity).map(row=>row.taskId),...desks.flatMap(state=>state.assignments.filter(row=>row.parts).map(row=>row.taskId))]),flows=readPhysicalOutflows(physical.activity);
 const portions=physical.tasks.filter(task=>!task.archived&&!task.procurementSource&&!task.specialPurchase&&(resolved.has(task.id)||(()=>{const commitment=readDeskCommitments(physical.activity,company,task.id);return commitment.quantity>0&&commitment.quantity<(task.requested??task.ord);})())).flatMap(task=>deskTaskPortions(physical.activity,desks.find(row=>row.customerId===task.customerId),task,flows).map(part=>({...part,taskId:task.id,customerId:task.customerId,invoiced:deskLoadedInvoiceQuantity(physical,task.id,part.desk).reserved})));
 const receiptReadiness=desks.flatMap(state=>[1,2,3].filter(desk=>deskReceiptsComplete(physical,state,state.customerId,desk,flows)).map(desk=>({customerId:state.customerId,desk,batchId:supportDeskBatchId(state,desk),revision:state.revision})));
 const sources=new Map(physical.tasks.map(task=>[task.id,task]));
 const tasks=view.tasks.map(task=>{
  const source=sources.get(task.taskId);
  if(!source)return task;
  const forecast={allocated:source.inc??0,incoming:source.supplyAllocation?.waiting??0};
  if(!source.customerShortfall)return {...task,forecast};
  const customerShortfall=source.customerShortfall;
  const decision=staff.packingDepartment==='SUPPORT'&&customerShortfall.stage==='SOURCING'
   ? source.quantityCases?.find(item=>item.kind==='UNPLACED'&&item.decision?.revision===customerShortfall.revision)?.decision
   : null;
  return {...task,forecast,customerShortfall:decision?.reason?{...customerShortfall,purchaseSourcingReason:decision.reason}:customerShortfall};
 });
 return {...view,...common,tasks,lists,portions,receiptReadiness,deskSummaries:projectDeskDeliverySummaries(physical.activity),pendingResolutions:pendingShortloadResolutions(physical.activity,company,staff.memberId),pendingAuthorizations:pendingDeskAuthorizations(physical.activity,company,staff.memberId)};
}
