import { operationId } from 'backend/purchaseOperationJournal.js';
import { PROCUREMENT_SAVE_PENDING } from 'backend/purchasePlan.js';
import { webMethod, Permissions } from 'wix-web-module';
import { getManagedDepartmentContext } from 'backend/staffManagementAccess.js';
import wixData from 'wix-data';
import { requireWarehouseStaff, projectWarehouseOrders, createWarehouseOperations } from 'backend/warehouseReceiving.js';
import { PURCHASE_COLLECTIONS, projectPurchaseWorkspace } from 'backend/purchaseProjection.js';
import { projectPurchaseOrders } from 'backend/purchaseOrderWorkflow.js';
import { readCustomerShortNames } from 'backend/customerNamesClient.js';
import { projectWarehouseCustomerReadiness } from 'backend/warehouseCustomerReadiness.js';
import { projectPreparation, createPreparationOperations } from 'backend/warehousePreparation.js';
import { indexWarehouseCbm, warehouseCbm, createWarehouseCbmCapture } from 'backend/warehouseCbm.js';
import { incomingCbmBaseline, incomingCbmView, recordIncomingCbm } from 'backend/warehouseIncomingCbm.js';
import { capturePointbaseCosts } from 'backend/pointbaseCostClient.js';
import { requestPurchaseDocument } from 'backend/purchaseDocumentClient.js';
import { projectWarehouseReceivingOrder } from 'backend/warehouseDeliveryView.js';
const options={suppressAuth:true,consistentRead:true};
const store={
  async all(collection){let page=await wixData.query(collection).limit(1000).find(options),rows=[...page.items];while(page.hasNext()){page=await page.next();rows.push(...page.items);}return rows;},
  async read(collection,id){const page=await wixData.query(collection).eq('_id',id).limit(2).find(options);if(page.items.length>1)throw Error('Duplicate record.');return page.items[0]||null;},
  insert:(collection,row)=>wixData.insert(collection,row,{suppressAuth:true}),
  remove:(collection,id)=>wixData.remove(collection,id,{suppressAuth:true})
};
async function staffContext(company,action='VIEW'){return getManagedDepartmentContext('WAREHOUSE',company,action);}
async function readWarehouseData(company,staff,includePreparation=true,checkCbm=false){
  const names=PURCHASE_COLLECTIONS[company];if(!names)throw Error('Select NCT or GHR.');
  const [orders,tasks,activity,suppliers,records]=await Promise.all([store.all(names.orders),store.all(names.tasks),store.all(names.activity),store.all('SharedSuppliers'),store.all('PurchaseOrders')]);
  const workspace=projectPurchaseWorkspace({company,orders,tasks,activity,suppliers,staff,confirmedState:undefined});
  const cbmEvidence=includePreparation?indexWarehouseCbm(activity):null;
  const receiptHistoryReview=[];
  const projected=projectWarehouseOrders({company,purchaseOrders:projectPurchaseOrders({company,workspace,records}),tasks:workspace.tasks,activity,receiptHistoryReview});
  let receivingOrders = projected;
  let captured = 0;
  let missingCbm = new Map();
  if (!includePreparation && (projected.length || checkCbm)) {
    const history = await incomingCbmBaseline(company, projected, activity, names.activity, store, checkCbm);
    const incoming = incomingCbmView(company, projected, workspace.tasks, activity, history);
    receivingOrders = incoming.orders;
    missingCbm = incoming.missing;
    if (checkCbm && incoming.missing.size) {
      const barcodes = [...new Set([...incoming.missing.values()].map(task => task.barcode))];
      const records = await capturePointbaseCosts(barcodes);
      captured = await recordIncomingCbm(company, incoming.missing, records, names.activity, store,
        async () => (await readWarehouseData(company,staff,false)).missingCbm);
    }
  }
  return {missingCbm,captured,orders:receivingOrders,receiptHistoryReview,customerLines:projectWarehouseCustomerReadiness(workspace),deliveryTasks:includePreparation?projectPreparation({...workspace,activity}).map(item=>{const task=workspace.tasks.find(t=>t.id===item.taskId);return {...item,sourceLineId:task?.sourceLineId,cbmPerCtn:task?warehouseCbm(company,task,cbmEvidence):null};}):[]};
}
async function readOrders(company,staff){return (await readWarehouseData(company,staff)).orders;}
const operations=createWarehouseOperations({store,names:PURCHASE_COLLECTIONS,readOrders,documentService:requestPurchaseDocument});
export const getWarehouseOrders=webMethod(Permissions.SiteMember,async company=>{
  const staff=await staffContext(company),{orders,customerLines,receiptHistoryReview}=await readWarehouseData(company,staff,false);let names=[];
  try{names=await readCustomerShortNames([...new Set([...orders.flatMap(row=>row.customerIds||[row.customerId]),...customerLines.map(row=>row.customerId)])]);}catch(_){}
  return {company,staff:{staffId:staff.staffId,staffName:staff.staffName},deliveryTasks:[],customerLines:[],receiptHistoryReview,orders:orders.map(row=>projectWarehouseReceivingOrder({...row,fullCustomerName:row.customerName,customerName:(row.customers||[{id:row.customerId,name:row.customerName}]).map(customer=>names.find(item=>item.customerId===customer.id)?.shortName||customer.name).join(' / ')})),readAt:new Date().toISOString()};
});
export const saveWarehouseReceipt=webMethod(Permissions.SiteMember,async(company,requestId,input)=>{
  const staff=await staffContext(company,'EDIT');
  try{return await operations.save({company,staff,requestId,input});}
  catch(error){if(error?.message===PROCUREMENT_SAVE_PENDING)return {ok:false,requestId,retryable:true,error:PROCUREMENT_SAVE_PENDING};const message=String(error?.message||'');const safe=/^(Select a |Purchase order or receipts changed|A receipt line|Enter whole cartons|Accepted cartons|Enter a reason|Confirm that|Rejected carton|A save is still processing|Warehouse )/.test(message);return {ok:false,requestId,retryable:!safe||message.startsWith('A save is still processing')||/^Warehouse photo (allocation|upload) is unconfirmed\./.test(message),error:safe?message:'Receipt save could not be confirmed. Retry the same save. 收货保存尚未确认，请重试同一次保存。'};}
});


export const attachWarehouseReceiptPhoto=webMethod(Permissions.SiteMember,async(company,requestId,input)=>{
  const staff=await staffContext(company,'EDIT');
  return operations.attachPhoto({company,staff,requestId,input});
});

const savePreparation=createPreparationOperations({store,names:PURCHASE_COLLECTIONS,readContext:async(company,staff)=>{
 const names=PURCHASE_COLLECTIONS[company];if(!names)throw Error('Select NCT or GHR.');
 const [orders,tasks,activity,suppliers]=await Promise.all([store.all(names.orders),store.all(names.tasks),store.all(names.activity),store.all('SharedSuppliers')]);
 return {...projectPurchaseWorkspace({company,orders,tasks,activity,suppliers,staff,confirmedState:undefined}),activity};
},documentService:requestPurchaseDocument});
export const saveWarehousePreparation=webMethod(Permissions.SiteMember,async(company,requestId,input)=>{
 const staff=await staffContext(company,'EDIT');
 if(['PACK','LOAD'].includes(input?.action))return {ok:false,requestId,retryable:false,error:'Warehouse use Delivery Task authorized by Support Desk. The old preparation entry is retired.'};
 try{return await savePreparation({company,staff:{...staff,canPrepareWarehouse:true},requestId,input});}
 catch(error){if(error?.message===PROCUREMENT_SAVE_PENDING)return {ok:false,requestId,retryable:true,error:PROCUREMENT_SAVE_PENDING};const message=String(error?.message||''),safe=message.startsWith('Warehouse ');return {ok:false,requestId,retryable:!safe||/unconfirmed|processing/.test(message),error:safe?message:'Warehouse save is unconfirmed. Retry the same save.'};}
});

// The automatic check is separate from the read and from quantity/photo saves.
const recentCbmChecks = new Map();
export const checkIncomingCartonVolumes=webMethod(Permissions.SiteMember,async company=>{
  if(!['NCT','GHR'].includes(company))throw Error('Select NCT or GHR.');
  const staff=await staffContext(company,'EDIT');
  const last=recentCbmChecks.get(company);
  if(last && (last.running || Date.now()-last.at<60000))return {checked:false};
  const check={running:true,at:Date.now()};
  recentCbmChecks.set(company,check);
  try {
    const {captured}=await readWarehouseData(company,staff,false,true);
    return {checked:true,captured};
  } finally {check.running=false;check.at=Date.now();}
});

const captureCbm=createWarehouseCbmCapture({store,names:PURCHASE_COLLECTIONS,readData:readWarehouseData,captureCosts:capturePointbaseCosts});
export const captureWarehouseCbm=webMethod(Permissions.SiteMember,async(company,requestId,taskId)=>captureCbm({company,requestId,taskId,staff:await staffContext(company,'EDIT')}));

// Proposed append to warehouseReceiving.web.js, using its existing private store and staffContext.
export const getWarehouseReceiptStatus=webMethod(Permissions.SiteMember,async(company,requestId,poId)=>{
 const names=PURCHASE_COLLECTIONS[company];
 if(!names||!/^[a-f0-9-]{36}$/i.test(requestId||'')||typeof poId!=='string'||!poId||poId.length>160)throw Error('Invalid receiving identity.');
 const staff=await staffContext(company);
 if(!staff?.staffId||!staff.memberId)throw Error('Verified Warehouse employee is required.');
 const key=operationId(company+'/PURCHASE',requestId,staff.memberId);
 const receipt=await store.read(names.activity,operationId(key,'RESULT'));
 const outcome=receipt?.details?.outcome;
 const expectedReceipt=operationId(company,requestId,staff.memberId,'WAREHOUSE_RECEIPT');
 if(receipt?.action==='PURCHASE_OPERATION_RESULT'&&receipt.details.actorMemberId===staff.memberId&&
    receipt.details.actorStaffId===staff.staffId&&receipt.details.requestId===requestId&&
    outcome?.ok===true&&outcome.company===company&&outcome.requestId===requestId&&
    outcome.poId===poId&&outcome.receiptId===expectedReceipt){
  return {ok:true,company,requestId,poId};
 }
 return {ok:false,pending:true,company,requestId};
});
