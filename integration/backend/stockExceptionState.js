import { canonical } from 'backend/purchaseOperationJournal.js';
export function readStockResolutions(activity){
 const pending=activity.filter(event=>event.action==='STOCK_EXCEPTION_RESOLUTION_SAVED'&&event.result==='SAVED'),states=new Map();
 while(pending.length){
  const next=pending.filter(event=>(states.get(event.description)?.revision||'')===event.details?.beforeRevision);
  if(!next.length||new Set(next.map(event=>event.description)).size!==next.length)throw Error('Stock resolution history requires review.');
  for(const event of next){
   const previous=states.get(event.description);
   for(const field of ['writeOff','release','inspection','disposal','archived']){
    if(previous?.[field] && canonical(previous[field])!==canonical(event.details.state?.[field]))throw Error('Confirmed stock history cannot be rewritten.');
   }
   if(previous?.archived){
    const {revision,replacements,varianceApproval,financeApproval,...physical}=previous;
    const {replacements:nextReplacements,varianceApproval:nextVariance,financeApproval:nextFinance,...after}=event.details.state||{};
    if(canonical(physical)!==canonical(after)||!['REPLACEMENT','APPROVE_VARIANCE','CLOSE'].includes(event.details.action))throw Error('Archived stock movements cannot be rewritten.');
   }
   if(previous?.financeApproval && event.details.action==='ARCHIVE'){
    const {revision,...before}=previous,{archived,...after}=event.details.state;
    if(previous.archived||!archived?.byStaffId||!archived.at||canonical(before)!==canonical(after))throw Error('Closed stock history cannot be rewritten.');
   }else if(previous?.financeApproval){
    const {revision,...before}=previous,{disposal,...after}=event.details.state||{},approval=previous.financeApproval;
    if(event.details.action!=='DISPOSE'||previous.disposal||approval.outcome!=='LOSS'||approval.stockTakeConfirmed!==true||approval.goodsStatus!=='PRESENT'||disposal?.quantity!==approval.quantity||!disposal.reference||!disposal.byStaffId||!Number.isFinite(Date.parse(disposal.at))||canonical(before)!==canonical(after))throw Error('Closed stock history cannot be rewritten.');
   }
   if(!event.title||!event.description||event.details.state?.caseId!==event.description||!event.initiatedByStaffId||!Number.isFinite(Date.parse(event.activityTime)))throw Error('Stock resolution identity requires review.');
   states.set(event.description,{...event.details.state,revision:event.title});pending.splice(pending.indexOf(event),1);
  }
 }
 return states;
}

export function quarantinePosition(quantity,state={}){
 const returned=(state.returns||[]).reduce((total,row)=>total+row.quantity,0);
 const approval=state.financeApproval;
 const writtenOff=state.writeOff?.quantity??(approval?.outcome==='LOSS'&&approval.stockTakeConfirmed?approval.quantity:0);
 const released=state.release?.quantity??(approval?.outcome==='RELEASED'?quantity:0);
 const remaining=quantity-returned-writtenOff-released;
 if(![returned,writtenOff,released,remaining].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('Stock case quantity requires review.');
 const loss=state.writeOff||approval;
 const disposalPending=writtenOff&&loss.goodsStatus==='PRESENT'&&!state.disposal?writtenOff:0;
 return {returned,writtenOff,released,remaining,disposalPending};
}
export function nextStockWorkingDay(at){
 const date=new Date(new Date(at).getTime()+8*3600000);
 do{date.setUTCDate(date.getUTCDate()+1);}while([0,6].includes(date.getUTCDay()));
 return date.toISOString().slice(0,10);
}
export function quarantineTask(item,state,at){
 const stock=quarantinePosition(item.quantity,state);
 const claimOpen=['REFUND','CREDIT','REPLACE'].includes(state.decision?.value)&&!state.financeApproval
  && !(state.archived&&state.decision.disposition==='RETURN'&&stock.returned===0);
 let step='PLAN',since=at;
 if(state.archived){step=claimOpen?'CLAIM':'ARCHIVED';since=state.archived.at;}
 else if(stock.disposalPending){step='DISPOSE';since=state.writeOff?.at||state.financeApproval?.at;}
 else if(!stock.remaining){step='ARCHIVE';since=state.disposal?.at||state.release?.at||state.writeOff?.at||state.returns?.at(-1)?.at||at;}
 else if(state.inspection){step='VERIFY_RELEASE';since=state.inspection.at;}
 else if(state.plan&&state.plan.returnCount===(state.returns||[]).length){step=state.plan.next;since=state.plan.at;}
 else if(!state.returns?.length && state.decision?.value==='PENDING'){since=state.decision.at;}
 else if(!state.returns?.length && state.decision?.disposition==='RETURN'){step='RETURN';since=state.decision.at;}
 else if(state.returns?.length){since=state.returns.at(-1).at;}
 const department=({PLAN:'PURCHASE',RETURN:'WAREHOUSE',INSPECT:'WAREHOUSE',LOSS:'ACCOUNT',VERIFY_RELEASE:'ACCOUNT',DISPOSE:'WAREHOUSE',ARCHIVE:'ACCOUNT',CLAIM:'ACCOUNT'})[step]||null;
 const dueDate=step==='ARCHIVED'?null:state.plan?.next===step&&state.plan.at===since?state.plan.dueDate:nextStockWorkingDay(since);
 return {...stock,step,department,dueDate,claimOpen};
}
