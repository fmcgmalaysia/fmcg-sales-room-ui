import { PROCUREMENT_SAVE_PENDING } from 'backend/purchasePlan.js';
import { createPurchaseSourceOperations } from 'backend/purchaseSources.js';
import { createQuantityCaseOperations } from 'backend/purchaseQuantityCases.js';
import { webMethod, Permissions } from 'wix-web-module';
import wixData from 'wix-data';
import { getPurchaseStaffContext } from 'backend/purchaseAccess.js';
import { PURCHASE_COLLECTIONS, projectPurchaseWorkspace } from 'backend/purchaseProjection.js';
import { createPlannerAllocationOperations } from 'backend/plannerAllocation.js';
import { createShortageOperations } from 'backend/purchaseShortage.js';
import { createPurchaseOperations } from 'backend/purchaseOperations.js';
import { createSharedSupplierOperations } from 'backend/sharedSupplierOperations.js';
import { operationId } from 'backend/purchaseOperationJournal.js';
import { getPointbaseBrands } from 'backend/pointbaseBrandClient.js';
import { capturePointbaseCosts } from 'backend/pointbaseCostClient.js';
import { readSupplierSplitPaidPurchaseCosts } from 'backend/settledPurchaseReferenceWix.js';
const options={suppressAuth:true,consistentRead:true};
const store={
 async all(collection,criteria={}){let query=wixData.query(collection);for(const [key,value] of Object.entries(criteria))query=query.eq(key,value);let page=await query.limit(1000).find(options),items=[...page.items];while(page.hasNext()){page=await page.next();items.push(...page.items);}return items;},
 async one(collection,criteria){let query=wixData.query(collection);for(const [key,value] of Object.entries(criteria))query=query.eq(key,value);const page=await query.limit(2).find(options);if(page.items.length>1)throw Error('Duplicate operational record.');return page.items[0]||null;},
 async read(collection,id){return this.one(collection,{_id:id});},
 insert:(collection,row)=>wixData.insert(collection,row,{suppressAuth:true}),
 update:(collection,row)=>wixData.update(collection,row,{suppressAuth:true}),
 remove:(collection,id)=>wixData.remove(collection,id,{suppressAuth:true})
};
const operate=async request=>{
    const started=Date.now(),steps=[],enabled=request.operation==='PLAN';
    const key=operationId(request.company+'/PURCHASE',request.requestId,request.staff?.memberId);
    const labels=new Map([[key,'JOURNAL_PREPARED'],[operationId(key,'RESULT'),'JOURNAL_RESULT'],[operationId(request.company+'/PURCHASE','LOCK'),'JOURNAL_LOCK'],[operationId(request.company,request.input?.taskId,'COST_LOCK'),'TASK_LOCK']]);
    const measured=enabled?Object.fromEntries(Object.keys(store).map(method=>[method,async(...args)=>{
     const at=Date.now(),step={method,collection:args[0],label:method==='read'?labels.get(args[1])||'ENTITY_OR_EVENT':method==='all'||method==='one'?args[1]?.action||Object.keys(args[1]||{}).sort().join(',')||'COLLECTION':args[1]?.action||args[1]?.details?.kind||'ENTITY',startMs:at-started};let value,failed=true;
     try{value=await store[method](...args);failed=false;return value;}
     finally{try{steps.push({...step,elapsedMs:Date.now()-at,rows:Array.isArray(value)?value.length:value&&typeof value==='object'?1:0,failed});}catch(_){/* Timing must not affect persistence. */}}
    }])):store;
    try{return await createPurchaseOperations({store:measured})(request);}
    finally{if(enabled)try{console.info('MASTER_SAVE_STEPS '+JSON.stringify({company:request.company,requestId:request.requestId,operation:request.operation,totalMs:Date.now()-started,steps}));}catch(_){/* Timing must not affect the save outcome. */}}
   },suppliers=createSharedSupplierOperations({store,brandOptions:getPointbaseBrands});
const readPlannerWorkspace=async(company,staff,includeActivity=false)=>{
 const names=PURCHASE_COLLECTIONS[company];const [orders,tasks,activity,suppliers]=await Promise.all([store.all(names.orders),store.all(names.tasks),store.all(names.activity),store.all('SharedSuppliers')]);
 const workspace=projectPurchaseWorkspace({company,orders,tasks,activity,suppliers,staff,confirmedState:undefined});
 return includeActivity?{...workspace,activity}:workspace;
};
const addSource=createPurchaseSourceOperations({store,names:PURCHASE_COLLECTIONS,readWorkspace:readPlannerWorkspace});
const decideQuantityCase=createQuantityCaseOperations({store,names:PURCHASE_COLLECTIONS,readWorkspace:readPlannerWorkspace});
const allocate=createPlannerAllocationOperations({store,names:PURCHASE_COLLECTIONS,readWorkspace:readPlannerWorkspace});
const decideShortage=createShortageOperations({store,names:PURCHASE_COLLECTIONS,readWorkspace:readPlannerWorkspace});
export const savePurchaseOperation=webMethod(Permissions.SiteMember,async(company,requestId,operation,input)=>{
 let operationStarted=false,staffFinishedAt=0,saveThrew=false;const saveStartedAt=Date.now();
 try { const staff=await getPurchaseStaffContext(company,'EDIT');operationStarted=true;staffFinishedAt=Date.now();if(company==='GHR'&&operation==='ADD_SOURCE'&&String(input?.poNumber||'').trim())throw Error('Save the supplier plan before assigning a GHR P.O.');return operation==='QUANTITY_CASE'?await decideQuantityCase({company,requestId,input,staff:{...staff,canDecideQuantityCase:true}}):operation==='ADD_SOURCE'?await addSource({company,requestId,input:{...input,action:'ADD_SOURCE'},staff:{...staff,canAddPurchaseSource:true}}):operation==='SHORTAGE'?await decideShortage({company,requestId,input,staff}):operation==='ALLOCATE'?await allocate({company,requestId,input,staff}):await operate({company,requestId,operation,input,staff}); }
 catch(error) {if(error?.message===PROCUREMENT_SAVE_PENDING)return {ok:false,requestId,retryable:true,error:PROCUREMENT_SAVE_PENDING}; saveThrew=true;if(['Original save recovery is pending. Retain this request.','Original save is still processing. Retain this request.','Original save recovery is still processing. Retain this request.','Original save recovery requires review. Retain this request.'].includes(error?.message))return {ok:false,pending:true,requestId,error:error.message};if(error?.code==='WDE0118'||/\bWDE0118\b/.test(String(error?.message||''))){console.warn('Purchase save result unconfirmed',{errorCode:'WDE0118',company,operation,requestId,phase:operationStarted?'OPERATION':'STAFF_LOOKUP'});if(!operationStarted)return {ok:false,pending:true,attemptNotStarted:true,requestId,errorCode:'WDE0118',error:'This save attempt did not start. Master CMS connection failed (WDE0118). Input retained. 本次保存尝试尚未开始，输入已保留。'};return {ok:false,pending:true,requestId,errorCode:'WDE0118',error:'Master CMS connection is not confirmed (WDE0118). Input retained; refresh Master, then retry the same save / CMS连接未确认，输入保留；刷新Master后重试同一次保存。'};} if(['Procurement handoff is permanently locked after the first confirmed payment.','Procurement handoff is locked by final Finance reconciliation.','Select Supplier Deliver or Self Collect before saving.','Procurement handoff has locked this purchase order. Withdraw or request Finance return before editing.','Check cost and discount values.','EA is unavailable.','Row order changed. Refresh before saving.','Row order must include every active task for this customer.','Check supplier costs and discounts.','Supplier quantity must be between 1 and 9999 cartons.','A procurement reason is required.','Confirm extra cartons and whether they are free goods or paid procurement.','Procurement plan changed. Refresh before saving; your input is retained.','Select an active supplier before saving the purchase plan.','Supplier is locked to the confirmed procurement source.','P.O. quantity is locked after the first physical receipt. Resolve the remaining cartons through the receiving issue.','Supplier total cannot be below the warehouse received quantity.','Procurement quantity and supplier cost have not changed.','Confirm the supplier has agreed to this P.O. quantity.','Quantity case changed. Refresh before saving.','Quantity case changed while saving.','Enter an internal reason and a customer-safe update.','Select the supplier shortage resolution.',"Purchase sources changed. Refresh before saving.","Select an existing customer demand with a confirmed first supplier purchase.","Enter whole cartons and the additional purchase reason.","Additional supplier quantities exceed customer demand.","Select an active supplier.","Enter a new distinct supplier P.O. number.","Confirm the supplier prices and discounts.","Source order is unavailable or invoice locked.","Purchase sources changed while saving.",'Only Super Admin may change customer demand / 只有最高权限 Admin 可修改客户需求。','Net cost cannot be negative.','Enter the P.O. number after the company prefix.','Save the supplier plan before assigning a GHR P.O.','Automatic P.O. numbers are only assigned to new GHR orders.','GHR monthly P.O. numbers are exhausted.','Confirm a new GHR P.O. to assign its number automatically.','An automatically numbered P.O. keeps its number.','This P.O. is unavailable for adding products.','Select a P.O. with the same delivery method.','This P.O. has saved records. Select all its tasks when changing its number.','Two purchase orders with saved records cannot be merged.','P.O. number has not changed.','Stock or allocations changed. Refresh before allocating.','Warehouse receipt and source P.O. are required.','Enter an allocation reason.','Select distinct customer task allocations.','Allocate only matching products to active customer tasks.','Allocated cartons exceed customer demand.','Invoiced allocation must be corrected through Support.','Invoiced allocation cannot be removed.','Allocate no more than the actual accepted cartons.','Allocation has not changed.','An active supplier P.O. is required.','Quantity or shortage decision changed. Refresh before saving.','This task has no outstanding quantity or receiving issue.','Enter an internal reason and customer-facing update.','Select customer waiting and supplier resolution separately.','Enter the expected replenishment date.'].includes(error?.message))return {ok:false,requestId,error:error.message}; throw error; }
 finally {try{const finishedAt=Date.now();console.info?.('MASTER_SAVE_TIMING',{company,requestId,operation,startedAt:new Date(saveStartedAt).toISOString(),staffMs:operationStarted?staffFinishedAt-saveStartedAt:finishedAt-saveStartedAt,operationMs:operationStarted?finishedAt-staffFinishedAt:null,totalMs:finishedAt-saveStartedAt,threw:saveThrew});}catch(_){/* Diagnostics must never change a save result. */}}
});
export const getSupplierProfile=webMethod(Permissions.SiteMember,async supplierId=>{
 await getPurchaseStaffContext(undefined,'VIEW');if(typeof supplierId!=='string'||supplierId.length>100)throw Error('Invalid supplier.');return suppliers.profile(supplierId);
});
// Reference-only: no retry journal, CMS updates, P.O. creation or supplier-price confirmation.
export const getPurchaseReferenceCost=webMethod(Permissions.SiteMember,async(company,taskId)=>{
 const staff=await getPurchaseStaffContext(company,'VIEW');
 if(!PURCHASE_COLLECTIONS[company]||!/^[a-f0-9]{32}$/i.test(taskId||''))throw Error('Invalid reference task.');
 const workspace=await readPlannerWorkspace(company,staff),task=workspace.tasks.find(row=>row.id===taskId);
 if(!task||task.archived)throw Error('Accepted purchase task is unavailable.');
 const costs=await capturePointbaseCosts([task.barcode]);let cost=costs?.[task.barcode];
 if(cost&&cost.lpPc==null&&Number.isFinite(cost.lpCtn)&&cost.lpCtn>0&&Number.isSafeInteger(cost.eaPerCtn)&&cost.eaPerCtn>0)cost={...cost,lpPc:cost.lpCtn/cost.eaPerCtn};
 if(cost?.unitBarcode===task.barcode&&cost.productStatus==='ACTIVE'){
  const missing=['disc1','disc2','disc3'].flatMap((field,index)=>Number.isFinite(cost[field])?[]:['Disc. '+(index+1)]);
  if(missing.length)throw Error('Pointbase has no confirmed '+missing.join(', ')+'.');
 }
 if(!cost||cost.unitBarcode!==task.barcode||cost.costCurrency!=='MYR'||(cost.costStatus!=='CAPTURED'&&!(cost.costStatus==='ERROR'&&cost.productStatus==='ACTIVE'&&Array.isArray(cost.costIssues)&&cost.costIssues.length>0&&cost.costIssues.every(issue=>issue==='UNAVAILABLE_CBMPERCTN')&&['lpPc','lpCtn','disc1','disc2','disc3'].every(key=>typeof cost[key]==='number'&&Number.isFinite(cost[key]))))||!Number.isFinite(Date.parse(cost.capturedAt)))throw Error('POINTBASE reference is unavailable; current inputs are retained.');
 const prices=Object.fromEntries(['lpPc','lpCtn','disc1','disc2','disc3'].map(key=>[key,typeof cost[key]==='number'&&Number.isFinite(cost[key])?cost[key]:null]));
 return {company,taskId,barcode:task.barcode,capturedAt:cost.capturedAt,prices};
});
// Staff-only reference. No price, stock, P.O., or settlement writes.
export const getPurchasePaidHistory=webMethod(Permissions.SiteMember,async(company,taskId)=>{
 const staff=await getPurchaseStaffContext(company,'VIEW');
 if(!PURCHASE_COLLECTIONS[company]||typeof taskId!=='string'||!/^[a-f0-9]{32}$/i.test(taskId))throw Error('Invalid reference task.');
 const workspace=await readPlannerWorkspace(company,staff,true),task=workspace.tasks.find(row=>row.id===taskId);
 const entries=await readSupplierSplitPaidPurchaseCosts({company,staff,task,workspace});
 return {company,taskId,entries};
});
export const getSupplierBrandOptions=webMethod(Permissions.SiteMember,async()=>{await getPurchaseStaffContext(undefined,'VIEW');return getPointbaseBrands();});
export const saveSupplierProfile=webMethod(Permissions.SiteMember,async(requestId,supplierId,expectedVersion,values,saveMemberId)=>{
 const staff=await getPurchaseStaffContext(undefined,'EDIT');
 if(saveMemberId!==undefined&&staff.memberId!==saveMemberId)return {ok:false,pending:true,requestId,error:'Original supplier save requires the original signed-in employee.'};
 return suppliers.save({requestId,supplierId,expectedVersion,values,staff});
});
export const getPurchaseSaveResult=webMethod(Permissions.SiteMember,async(company,requestId,supplierId,saveMemberId)=>{
 const staff=await getPurchaseStaffContext(company,'VIEW');if(!/^[a-f0-9-]{36}$/i.test(requestId||'')||!PURCHASE_COLLECTIONS[company])throw Error('Invalid save identity.');
 if(supplierId!==null&&saveMemberId!==undefined&&staff.memberId!==saveMemberId)return {ok:false,pending:true,company,requestId};
 const isSupplier=supplierId!==null,identity=isSupplier?(supplierId||'SUP-'+operationId(requestId,staff.memberId).slice(0,16).toUpperCase()):null;
 const scope=isSupplier?'SUPPLIER/'+identity:company+'/PURCHASE',collection=isSupplier?'SharedSupplierActivity':PURCHASE_COLLECTIONS[company].activity;
 const key=operationId(scope,requestId,staff.memberId),record=await store.read(collection,operationId(key,'RESULT'));
 if(record?.details?.recovered||record?.details?.outcome?.ok===true){const lock=await store.read(collection,operationId(scope,'LOCK'));if(lock?.details?.owner===key&&(record.details.recovered||(await store.read(collection,key))?.details?.plan?.event?.action==='PLANNER_ALLOCATION_SAVED'))return {ok:false,pending:true,company,requestId,error:'Original save recovery is pending. Retain this request.'};}
 return record?.details?.outcome || {ok:false,pending:true,company,requestId,
  ...(isSupplier&&typeof saveMemberId==='string'&&saveMemberId&&saveMemberId===staff.memberId?{sameEmployee:true}:{})};
});
