import { requireConfirmedProcurement } from 'backend/purchasePlan.js';
import { STOCK_ADJUSTMENT_SAVED } from 'backend/stockAdjustmentState.js';
import { operationId, createOperationJournal, canonical } from 'backend/purchaseOperationJournal.js';
import { packingGuardVersion } from 'backend/packingListGuards.js';

import { readCustomerShipments } from 'backend/customerShipmentLedger.js';
import { readStockExceptions } from 'backend/inventoryExceptions.js';
import { readPhysicalOutflows } from 'backend/physicalOutflow.js';
import { customerAllocationContext, readAllocationLoans } from 'backend/customerAllocationContext.js';
import { planCustomerAllocation, planCustomerRepayment, planCustomerReturn, planCustomerReconciliation } from 'backend/customerAllocationPlan.js';
const qty=value=>Number.isSafeInteger(value)&&value>=0&&value<=9999;
export function readAllocations(activity){
 const pending=activity.filter(event=>event.action==='PLANNER_ALLOCATION_SAVED'&&event.result==='SAVED').flatMap(event=>{
  if(!event.details?.allocations)return [event];
  const changes=event.details.allocations;
  if(!Array.isArray(changes)||!changes.length||new Set(changes.map(row=>row.sourceTaskId)).size!==changes.length)throw Error('Grouped allocation identity requires review.');
  return changes.map(change=>({...event,title:event.title+'|'+change.sourceTaskId,imageAltText:change.sourceTaskId,details:change}));
 }).concat(activity.filter(event=>['SALES_ORDER_ADJUSTMENT_SAVED','DESK_SHORTLOAD_RESOLVED',STOCK_ADJUSTMENT_SAVED].includes(event.action)&&event.result==='SAVED').flatMap(event=>(event.details.allocations||[]).map(change=>({...event,title:event.title+'|'+change.sourceTaskId,imageAltText:change.sourceTaskId,details:change})))),sources=new Map();
  while(pending.length){
    const candidates=pending.filter(event=>(sources.get(event.imageAltText)?.revision||'')===event.details?.beforeRevision);
    if(!candidates.length||new Set(candidates.map(event=>event.imageAltText)).size!==candidates.length)throw Error('Allocation history requires review.');
    for(const event of candidates){
      const detail=event.details;
      if(!event.title||!event.imageAltText||!Array.isArray(detail.targets)||new Set(detail.targets.map(row=>row.taskId)).size!==detail.targets.length||detail.targets.some(row=>!row.taskId||!qty(row.quantity)))throw Error('Allocation identity requires review.');
      sources.set(event.imageAltText,{sourceTaskId:event.imageAltText,revision:event.title,targets:detail.targets,at:new Date(event.activityTime).toISOString(),by:event.initiatedByStaffName});
      if(detail.receivedTotalAtSave!==undefined){if(!qty(detail.receivedTotalAtSave))throw Error('Allocation receipt checkpoint requires review.');sources.get(event.imageAltText).receivedTotalAtSave=detail.receivedTotalAtSave;}
      pending.splice(pending.indexOf(event),1);
    }
  }
  return [...sources.values()];
}
export function allocatedTo(taskId,activity,allocations=readAllocations(activity)){
  const sources=allocations.filter(source=>source.targets.some(row=>row.taskId===taskId));
  return {quantity:sources.reduce((total,source)=>total+(source.targets.find(row=>row.taskId===taskId)?.quantity||0),0),at:sources.map(source=>source.at).sort().at(-1)||null,sources};
}
export function allocationVersion(workspace,activity){
  return packingGuardVersion({...workspace,activity},operationId(workspace.company,workspace.tasks.map(row=>[row.id,row.editVersion,row.ord,row.warehouse,row.salesInvoiceNumber,row.procurement,row.batchEntitlements,row.supplyAllocation]),readAllocations(activity),readCustomerShipments(activity),readStockExceptions(activity),readAllocationLoans(activity),readPhysicalOutflows(activity),activity.filter(row=>['CUSTOMER_SHIPMENT_PLAN_SAVED','SUPPORT_DESK_SAVED'].includes(row.action))));
}
// Use Stock adds free cartons. Borrowing and reallocations continue to use the
// workroom version because they can change existing customer claims.
export function useStockVersions(context,allocations){
 const products=new Map(),productsByTask=new Map();
 const productKey=row=>JSON.stringify([row.barcode,row.packing,row.ea]);
 for(const task of context.tasks){
  const key=productKey(task);
  if(!products.has(key))products.set(key,{tasks:[],sources:[],loans:[]});
  const product=products.get(key);
  product.tasks.push(task);
  productsByTask.set(task.id,product);
 }
 const revisions=new Map(allocations.map(row=>[row.sourceTaskId,row.revision]));
 for(const source of context.sources){
  const product=products.get(productKey(source));
  if(product)product.sources.push({...source,allocationRevision:revisions.get(source.id)||''});
 }
 for(const loan of context.loans){
  if(!loan.outstanding)continue;
  const involved=new Set([productsByTask.get(loan.lenderTaskId),productsByTask.get(loan.borrowerTaskId)]);
  for(const product of involved)if(product)product.loans.push(loan);
 }
 const byId=(a,b)=>a.id.localeCompare(b.id);
 const versions=Object.create(null);
 for(const [key,product] of products){
  product.tasks.sort(byId);
  product.sources.sort(byId);
  product.loans.sort(byId);
  const version=operationId('USE_STOCK_V1',context.company,key,canonical(product));
  for(const task of product.tasks)versions[task.id]=version;
 }
 return versions;
}
function requireShortfallAllocation(workspace,input){
 const handoff=workspace.tasks.find(row=>row.id===input.taskId)?.customerShortfall;
 if(input.planMode!=='CUSTOMER'||handoff?.route!=='SUPPORT_SPLIT')return;
 if(!handoff.arranged||!handoff.remainder||input.shortfallRemainderRevision!==handoff.revision||input.fulfilNow===true)
  throw Error('This line was sent to Support for splitting. Arrange additional stock from its current remainder row.');
}
export function createPlannerAllocationOperations({store,names,readWorkspace,now=()=>new Date()}){
  const journal=createOperationJournal({store,now});
  return async({company,staff,requestId,input})=>{
    if(!names[company]||input?.action!=='ALLOCATE')throw Error('Select a receiving line to allocate.');
    const collection=names[company].activity;
    const scoped=input.planMode==='CUSTOMER'&&input.borrow!==true&&input.borrowLot===undefined&&input.useStockVersion!==undefined;
    async function readState(){
      const workspace=await readWorkspace(company,staff,true);
      // A version must describe the same activity rows as the projected stock.
      const activity=workspace.activity??await store.all(collection);
      const version=workspace.allocationVersion??allocationVersion(workspace,activity);
      const allocations=workspace.allocations??readAllocations(activity);
      const context=workspace.allocationContext??customerAllocationContext(workspace,activity,allocations,version);
      const expectedVersion=scoped?(context.useStockVersions??useStockVersions(context,allocations))[input.taskId]:version;
      return {workspace,allocations,context,expectedVersion};
    }
    const recoverCompleted=async(plan,phase)=>{
      const event=plan.event,id=operationId(company,requestId,staff.memberId,'ALLOCATION');
      if(!event||event._id!==id||event.title!==id||event.action!=='PLANNER_ALLOCATION_SAVED'||event.result!=='SAVED'||event.details?.company!==company||event.initiatedByStaffId!==staff.staffId||event.initiatedByStaffName!==staff.staffName)return null;
      if(phase!=='CLEANUP'){const saved=await store.read(collection,id);if(!saved||Object.keys(event).some(key=>canonical(saved[key])!==canonical(event[key])))return null;}
      return {ok:true,company,requestId,sourceTaskId:event.imageAltText,savedAt:event.activityTime};
    };
    return journal({collection,scope:company+'/PURCHASE',requestId,staff,input:{allocation:input},recoverCompleted,prepare:async()=>{
      const {workspace,allocations:prior,context,expectedVersion}=await readState();
      requireShortfallAllocation(workspace,input);
      if(!expectedVersion||(scoped?input.useStockVersion:input.version)!==expectedVersion)throw Error('Stock or allocations changed. Refresh before allocating.');
      if(input.planMode){
        if(!['CUSTOMER','REPAY','RETURN','RECONCILE'].includes(input.planMode))throw Error('Select a customer allocation action.');
        const result=input.planMode==='CUSTOMER'?planCustomerAllocation(context,scoped?{...input,version:context.version}:input):input.planMode==='RETURN'?planCustomerReturn(context,input):input.planMode==='RECONCILE'?planCustomerReconciliation(context,input):planCustomerRepayment(context,input);
        requireConfirmedProcurement(workspace,[input.taskId,...result.changes.flatMap(change=>[change.sourceTaskId,...change.targets.map(target=>target.taskId)])]);
        for(const change of result.changes){const source=context.sources.find(row=>row.id===change.sourceTaskId);if(!source||change.targets.reduce((n,target)=>n+target.quantity,0)>source.usableReceived)throw Error('Allocate no more than usable received stock.');for(const target of change.targets){const before=source.targets.find(row=>row.taskId===target.taskId);if(target.quantity<(before?.protectedQuantity||0))throw Error('Loaded or invoiced cartons cannot be removed.');}}
        const id=operationId(company,requestId,staff.memberId,'ALLOCATION'),at=now().toISOString();
        const changes=result.changes.map(change=>({...change,receivedTotalAtSave:context.sources.find(source=>source.id===change.sourceTaskId).receivedTotal,targets:change.targets.map(target=>{const task=workspace.tasks.find(row=>row.id===target.taskId),{protectedQuantity,...claim}=target;return {...claim,orderId:task.orderId,sourceLineId:task.sourceLineId,customerId:task.customerId};}),beforeRevision:prior.find(row=>row.sourceTaskId===change.sourceTaskId)?.revision||''}));
        const loan=result.loan?{...result.loan,id:result.loan.id||operationId(id,'BORROWING')}:null;
        const beforeLoan=loan&&context.loans.find(row=>row.id===loan.id);if(loan)delete loan.revision;
        return {expectedVersion,event:{_id:id,title:id,description:input.taskId||loan?.borrowerTaskId,image:context.tasks.find(row=>row.id===(input.taskId||loan?.borrowerTaskId))?.customerId||'',action:'PLANNER_ALLOCATION_SAVED',result:'SAVED',actorType:'STAFF',initiatedByStaffId:staff.staffId,initiatedByStaffName:staff.staffName,activityTime:at,message:input.planMode==='REPAY'?'Borrowed stock repaid':'Customer received stock allocated',details:{company,mode:input.planMode,allocations:changes,loanChanges:loan?[{id:loan.id,beforeRevision:beforeLoan?.revision||'',state:loan}]:[],reason:input.planMode==='RECONCILE'?String(input.reason).trim():input.planMode==='REPAY'?'Explicit received stock repayment':input.planMode==='RETURN'?'Unshipped borrowed stock returned':'Customer allocation confirmed',taskId:input.taskId,batchId:input.batchId}}};
      }
      throw Error('Reload Purchase to use the customer allocation and borrowing workflow.');
    },apply:async plan=>{
      const existing=await store.read(collection,plan.event._id);
      if(!existing){
        const {workspace,expectedVersion}=await readState();
        requireConfirmedProcurement(workspace,[plan.event.details.taskId,...plan.event.details.allocations.flatMap(change=>[change.sourceTaskId,...change.targets.map(target=>target.taskId)])]);
        requireShortfallAllocation(workspace,input);
        if(expectedVersion!==plan.expectedVersion)return {ok:false,company,requestId,retryable:false,error:'Stock or allocations changed while saving. Review current stock before making a new allocation.'};
        await store.insert(collection,{...plan.event,activityTime:new Date(plan.event.activityTime)});
      }else if(operationId(existing.details)!==operationId(plan.event.details))throw Error('Allocation receipt conflict.');
      return {ok:true,company,requestId,sourceTaskId:plan.event.imageAltText,savedAt:plan.event.activityTime};
    }});
  };
}
