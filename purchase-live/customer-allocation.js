/* Customer allocation UI uses the same pure planner and original save journal. */
(() => {
 function allocationSummary(row,quote,esc,quantity,borrowed=0){
  const total=quote.assigned+quote.useFree+borrowed;
  const stat=(label,value)=>'<div class="alloc-source"><span>'+label+'</span><strong>'+quantity(value)+' CTN</strong></div>';
  return '<section class="alloc-summary"><div class="alloc-product"><b>'+esc(row?.name||'')+'</b><span>'+esc(row?.packing||'')+'</span></div>'+
    '<div class="alloc-sources">'+stat('Customer demand',quote.demand)+stat('Covered',quote.assigned)+'</div>'+
    (total!==quote.assigned?'<div class="alloc-sources">'+(quote.useFree?stat('Use stock',quote.useFree):'')+(borrowed?stat('Borrow',borrowed):'')+stat('After change',total)+'</div>':'')+
    '<details class="alloc-stock-details"><summary>Stock details</summary><p>Incoming <strong>'+quantity(quote.waiting||0)+' CTN</strong></p><p>Available stock <strong>'+quantity(quote.freeQuantity)+' CTN</strong></p></details></section>';
 }
 function loanActions(loan,esc){
  const id=esc(loan.id);
  return '<button class="btn" data-repay-loan="'+id+'">Repay with received stock</button> <button class="btn" data-return-loan="'+id+'">Return original cartons</button>';
 }
 function loanDirection(loan,name,esc,quantity){
  return '<strong>'+esc(name(loan.borrowerTaskId))+'</strong> owes <strong>'+esc(name(loan.lenderTaskId))+'</strong> '+quantity(loan.outstanding)+' CTN';
 }
 function borrowQuote(context,taskId){
  if(!context||!window.customerAllocationPlan)return null;
  try{
   const input={taskId,batchId:"WHOLE",version:context.version,fulfilNow:true};
   const quote=window.customerAllocationPlan.quoteCustomerAllocation(context,input);
   const donor=!quote.waiting&&quote.shortage>0&&quote.donors.find(item=>item.quantity>=quote.shortage);
   if(!donor)return null;
   window.customerAllocationPlan.planCustomerAllocation(context,{...input,borrow:true,donorTaskId:donor.taskId});
   return quote;
  }catch{return null;}
 }
 function remainderActions(context,taskId,missing){
  const planner=window.customerAllocationPlan;
  if(!context||!planner||!Number.isSafeInteger(missing)||missing<=0)return {stock:false,borrow:false};
  const input={taskId,batchId:'WHOLE',version:context.version};
  try{
   const quote=planner.quoteCustomerAllocation(context,input);
   const canPlan=changes=>{
    try{planner.planCustomerAllocation(context,{...input,...changes});return true;}catch{return false;}
   };
   const stock=quote.useFree>0&&quote.useFree<=missing&&canPlan({});
   const borrow=quote.shortage>0&&quote.useFree+quote.shortage<=missing&&quote.donors.some(donor=>
    donor.quantity>=quote.shortage&&canPlan({borrow:true,donorTaskId:donor.taskId}));
   return {stock,borrow};
  }catch{return {stock:false,borrow:false};}
 }
 function create(hooks){
  let selection=null;
  const {workspace,dialog,esc,quantity,mutate,status,blocked}=hooks;
  const name=(context,id)=>{const task=context.tasks.find(row=>row.id===id);return workspace().customers.find(row=>row.id===task?.customerId)?.name||task?.customerId||id;};
  function open(taskId,batchId='WHOLE',borrowing=false,fulfilNow=false,shortfallRemainderRevision=''){
   if(blocked()){status('Finish or cancel the current edit first.',true);return;}
   const context=workspace().allocationContext,api=window.customerAllocationPlan;
   if(!context||!api){status('Allocation details are unavailable. Refresh and try again.',true);return;}
   try{
    const row=workspace().tasks.find(row=>row.id===taskId),handoff=row?.customerShortfall;
    if(handoff?.route==='SUPPORT_SPLIT'&&(!handoff.arranged||!handoff.remainder||shortfallRemainderRevision!==handoff.revision||fulfilNow)){
      status('Sent to Support for splitting. Arrange stock from the remainder row after confirmation.',true);return;
    }
    const input={action:'ALLOCATE',planMode:'CUSTOMER',version:context.version,taskId,batchId,fulfilNow,...(shortfallRemainderRevision?{shortfallRemainderRevision}:{})},quote=api.quoteCustomerAllocation(context,input);
    selection={input,context,quote};
    const debts=context.loans.filter(loan=>loan.outstanding>0&&(loan.borrowerTaskId===taskId||loan.lenderTaskId===taskId));
    const early=quote.waiting>0&&!shortfallRemainderRevision?(fulfilNow?'<p>Use received stock now. Outstanding borrowed stock must be repaid.</p>':'<p>Waiting for '+quantity(quote.waiting)+' CTN to arrive <button class="btn" id="chooseEarlyAllocation">Use Stock Now</button></p>'):'';
    const summary=allocationSummary(row,quote,esc,quantity)+early+debts.map(loan=>'<p>'+loanDirection(loan,id=>name(context,id),esc,quantity)+'</p><p>'+loanActions(loan,esc)+'</p>').join('');
    if(borrowing){
     const donors=quote.shortage>0?quote.donors.filter(donor=>donor.quantity>=quote.shortage):[];
     dialog('Borrow Stock',name(context,taskId),allocationSummary(row,quote,esc,quantity,donors.length?quote.shortage:0)+'<label class="alloc-lender">Borrow from<select id="borrowCustomer" required><option value="">Select a customer</option>'+donors.map(donor=>'<option value="'+esc(donor.taskId)+'">'+esc(name(context,donor.taskId))+' · Available to borrow: '+quantity(donor.quantity)+' CTN</option>').join('')+'</select></label><p>'+(donors.length?'Borrow <strong>'+quantity(quote.shortage)+' CTN</strong>. This quantity must be repaid.':'There is insufficient received stock to borrow. Wait for stock or arrange replenishment.')+'</p>',donors.length?'<button class="btn primary" id="confirmCustomerBorrow" disabled>Borrow '+quantity(quote.shortage)+' CTN</button>':'','task');
     const borrower=document.querySelector('#borrowCustomer'),confirm=document.querySelector('#confirmCustomerBorrow');
     if(confirm)borrower.addEventListener('change',()=>{confirm.disabled=!borrower.value;});
    }else{
     const receivable=debts.some(loan=>loan.lenderTaskId===taskId),canSave=!receivable&&quote.useFree>0;
     dialog(debts.length?'Borrowed Stock':'Use Stock',name(context,taskId),summary+'<div class="alloc-outcome '+(quote.shortage>0?'has-gap':'covered')+'"><div><span>Still short</span><strong>'+quantity(quote.shortage)+' CTN</strong></div>'+(quote.shortage>0&&!receivable?'<button class="btn alloc-borrow" id="chooseCustomerBorrow">Borrow</button>':'')+'</div>'+(receivable?'<p>Use received replacement stock to repay, or return the original cartons before loading.</p>':''),(canSave?'<button class="btn primary" id="confirmCustomerAllocation">Use '+quantity(quote.useFree)+' CTN</button>':''),'task');
    }
   }catch(error){status(error.message,true);}
  }
  function repayment(loanId,returning=false){
   if(blocked())return;const context=workspace().allocationContext,loan=context?.loans.find(row=>row.id===loanId);if(!loan?.outstanding)return;
   selection={context,input:{action:'ALLOCATE',planMode:returning?'RETURN':'REPAY',version:context.version,loanId}};
   dialog(returning?'Return Borrowed Stock':'Repay Borrowed Stock',name(context,loan.lenderTaskId),'<p>'+loanDirection(loan,id=>name(context,id),esc,quantity)+'</p><label>Quantity<input id="repayQuantity" type="number" min="1" max="'+loan.outstanding+'" step="1" value="'+loan.outstanding+'"></label><p>'+(returning?'Return unshipped cartons to their original source. First release the unstarted Desk instruction.':'Use received, unassigned stock to repay. Repayment requires confirmation.')+'</p>','<button class="btn primary" id="confirmCustomerRepayment">Confirm</button>','task');
  }
  function correction(sourceId,taskId,batchId){
   if(blocked())return;const context=workspace().allocationContext,source=context.sources.find(row=>row.id===sourceId);if(!source)return;
   if(!taskId){
    dialog('Review Quarantined Stock','Select the affected customer batch','<p>Usable stock in this source: '+quantity(source.usableReceived)+' CTN, allocated: '+quantity(source.targets.reduce((n,row)=>n+row.quantity,0))+' CTN. Select the allocation to reduce.</p>'+source.targets.filter(target=>target.quantity>0).map(target=>{const task=context.tasks.find(row=>row.id===target.taskId);return task.batches.map(batch=>'<p>'+esc(name(context,task.id))+' <button class="btn" data-reconcile-task="'+esc(task.id)+'" data-reconcile-source="'+esc(sourceId)+'" data-allocation-batch="'+esc(batch.id)+'">'+esc(batch.id==='WHOLE'?'This order':batch.id.split('|').at(-1))+'</button></p>').join('');}).join(''),'','task');return;
   }
   const task=context.tasks.find(row=>row.id===taskId),target=source.targets.find(row=>row.taskId===taskId),before=task.batches.length===1?target.quantity:target.batches?.find(row=>row.id===batchId)?.quantity||0;
   selection={context,input:{action:'ALLOCATE',planMode:'RECONCILE',version:context.version,sourceTaskId:sourceId,taskId,batchId}};
   dialog('Reconcile Allocation',name(context,taskId),'<p>Current batch allocation: '+quantity(before)+' CTN. Receipt and quarantine history are retained separately.</p><label>Correct allocation<input id="reconcileQuantity" type="number" min="0" max="'+before+'" step="1" value="'+before+'"></label><label>Reason<textarea id="reconcileReason" maxlength="2000"></textarea></label>','<button class="btn primary" id="confirmCustomerReconciliation">Confirm</button>','task');
  }
  function stockDetail(taskId,sourceId,batchId=''){
   if(blocked()){status('Finish or cancel the current edit first.',true);return;}
   const data=workspace(),row=data.tasks.find(item=>item.id===taskId),source=data.tasks.find(item=>item.id===sourceId);
   const entry=row&&window.purchaseTaskGrid.stockCoverage(row,data.tasks,data.allocations||[],batchId).entries.find(item=>item.sourceTaskId===sourceId);
   if(!entry){status('Stock allocation has changed. Refresh and review the task.',true);return;}
   const context=data.allocationContext,position=context?.sources.find(item=>item.id===sourceId);
   const loans=(context?.loans||[]).filter(loan=>loan.borrowerTaskId===taskId&&loan.sources.some(item=>item.sourceTaskId===sourceId));
   const date=value=>value&&Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',dateStyle:'medium',timeStyle:'short'}).format(new Date(value)):'';
   const origin=loans.length?window.purchaseTaskInfo?.model(taskId,batchId,'',data)?.sources.filter(item=>item.id===sourceId):null,breakdown=origin?.length>0&&origin.reduce((sum,item)=>sum+item.quantity,0)===entry.quantity?origin:[];
   const fields=[['Customer source',quantity(entry.quantity)+' CTN'],['Original P.O. quantity',quantity(source?.procurement?.totalCtn)+' CTN'],['Original supplier',data.suppliers.find(item=>item.id===source?.supplierId)?.name||''],['Source P.O.',source?.po||''],['Receiving updated',date(source?.warehouse?.updatedAt)],['Source allocation updated',date(entry.at)],['Updated by',entry.by||''],...breakdown.map(item=>[item.kind+(item.repaid?' · Repaid':''),quantity(item.quantity)+' CTN'])];
   dialog('Stock Source',row.name,'<table class="rowlist"><tbody>'+fields.map(([label,value])=>'<tr><td>'+label+'</td><td>'+esc(value)+'</td></tr>').join('')+'</tbody></table>'+(position?.quarantined?'<p>Stock requires review before loading.</p>':'')+loans.map(loan=>'<p>Borrowed from <strong>'+esc(name(context,loan.lenderTaskId))+'</strong> · Outstanding '+quantity(loan.outstanding)+' CTN'+(loan.outstanding===0?' · Repaid':'')+'</p>').join('')+'<p>To change an allocation, use its original task. Loaded cartons cannot be returned here.</p>','','task');
  }
  function handle(control){
   if(control.dataset.stockDetail){stockDetail(control.dataset.stockDetail,control.dataset.stockSource,control.dataset.stockBatch||'');return true;}

   if(control.dataset.reconcileTask){correction(control.dataset.reconcileSource,control.dataset.reconcileTask,control.dataset.allocationBatch);return true;}
   if(control.dataset.reconcileSource){
    if(blocked()){status('Finish or cancel the current edit first.',true);return true;}
    const context=workspace().allocationContext,source=context?.sources.find(row=>row.id===control.dataset.reconcileSource);
    if(!source||!Number.isSafeInteger(source.usableReceived)||source.targets.reduce((n,row)=>n+row.quantity,0)<=source.usableReceived){status('Allocation details changed. Review the latest stock.',true);return true;}
    correction(source.id);return true;
   }
   if(control.dataset.customerBorrow){const revision=control.dataset.shortfallRemainder||'';open(control.dataset.customerBorrow,'WHOLE',true,!revision,revision);return true;}
   if(control.dataset.customerAllocate){open(control.dataset.customerAllocate,control.dataset.allocationBatch||'WHOLE',false,false,control.dataset.shortfallRemainder||'');return true;}
   if(control.dataset.repayLoan){repayment(control.dataset.repayLoan);return true;}
   if(control.dataset.returnLoan){repayment(control.dataset.returnLoan,true);return true;}
   if(control.id==='chooseEarlyAllocation'&&selection){open(selection.input.taskId,selection.input.batchId,false,true);return true;}
   if(control.id==='chooseCustomerBorrow'&&selection){open(selection.input.taskId,selection.input.batchId,true,selection.input.fulfilNow,selection.input.shortfallRemainderRevision);return true;}
   if(!['confirmCustomerAllocation','confirmCustomerBorrow','confirmCustomerRepayment','confirmCustomerReconciliation'].includes(control.id))return false;
   if(!selection||blocked())return true;
   const input={...selection.input},api=window.customerAllocationPlan;
   try{
    if(control.id==='confirmCustomerReconciliation'){input.quantity=Number(document.querySelector('#reconcileQuantity').value);input.reason=document.querySelector('#reconcileReason').value.trim();api.planCustomerReconciliation(selection.context,input);}
    else if(control.id==='confirmCustomerRepayment'){input.quantity=Number(document.querySelector('#repayQuantity').value);(input.planMode==='RETURN'?api.planCustomerReturn:api.planCustomerRepayment)(selection.context,input);}
    else{input.borrow=control.id==='confirmCustomerBorrow';if(input.borrow)input.donorTaskId=document.querySelector('#borrowCustomer').value;api.planCustomerAllocation(selection.context,input);}
    mutate('PURCHASE_SAVE_REQUEST',{operation:'ALLOCATE',input});
   }catch(error){document.querySelector('#dialogError').textContent=error.message;}
   return true;
  }
  return {open,handle};
 }
 function outstanding(workspace,esc,quantity){
  const context=workspace.allocationContext,loans=context?.loans.filter(row=>row.outstanding>0)||[];if(!loans.length)return '';
  const name=id=>{const task=context.tasks.find(row=>row.id===id);return workspace.customers.find(row=>row.id===task?.customerId)?.name||task?.customerId||id;};
  return '<section class="panel reallocation-panel"><h3>Outstanding Borrowing 待补回借货</h3><table class="rowlist"><thead><tr><th>Product 产品</th><th>Borrower 借货客户</th><th>Return to 补回客户</th><th>Outstanding</th><th></th></tr></thead><tbody>'+loans.map(loan=>'<tr><td>'+esc(workspace.tasks.find(row=>row.id===loan.borrowerTaskId)?.name||'')+'</td><td>'+esc(name(loan.borrowerTaskId))+'</td><td>'+esc(name(loan.lenderTaskId))+'</td><td>'+quantity(loan.outstanding)+' CTN</td><td>'+loanActions(loan,esc)+'</td></tr>').join('')+'</tbody></table><p>本项与客户缺货对应同一补货责任。请先核对在途采购；到货后再确认补回。</p></section>';
 }
 function actions(workspace,esc,quantity){
  const context=workspace.allocationContext,issues=(context?.sources||[]).filter(source=>source.company===context.company&&Number.isSafeInteger(source.usableReceived)&&source.targets.reduce((n,target)=>n+target.quantity,0)>source.usableReceived);
  const loans=outstanding(workspace,esc,quantity);
  const review=issues.length?'<section class="panel reallocation-panel"><h3>Allocation Review 分配异常</h3><div class="tablewrap"><table class="rowlist"><thead><tr><th>Product 产品</th><th>Source P.O.</th><th>Usable 可用实物</th><th>Assigned 已分配</th><th>Excess 超出</th><th></th></tr></thead><tbody>'+issues.map(source=>{const task=workspace.tasks.find(row=>row.id===source.id),assigned=source.targets.reduce((n,target)=>n+target.quantity,0);return '<tr><td><b>'+esc(task?.name||source.barcode)+'</b><small>'+esc(source.barcode)+' · '+esc(source.packing)+'</small></td><td>'+esc(task?.po||'—')+'</td><td>'+quantity(source.usableReceived)+'</td><td>'+quantity(assigned)+'</td><td>'+quantity(assigned-source.usableReceived)+'</td><td><button class="btn" data-reconcile-source="'+esc(source.id)+'">Review 处理</button></td></tr>';}).join('')+'</tbody></table></div></section>':'';
  return '<p class="reallocation-note">Use ALLOC on the customer task to allocate stock. 请从客户任务 ALLOC 分配库存。</p>'+loans+review+(!loans&&!review?'<section class="panel reallocation-panel"><p>No outstanding borrowing or allocation review. 暂无待补回借货或分配异常。</p></section>':'');
 }
 window.purchaseCustomerAllocation={create,outstanding,actions,borrowQuote,remainderActions};
})();
