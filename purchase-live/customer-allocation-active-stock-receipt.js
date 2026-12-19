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
 function lotFields(lots,esc,quantity){
  return '<fieldset class="alloc-lots"><legend>Stock batches</legend>'+lots.map(lot=>
   '<label><span><strong>'+esc(lot.number)+'</strong> · Expiry '+esc(lot.expiryDate)+' · '+quantity(lot.quantity)+' CTN available</span>'+
   '<input type="number" min="0" max="'+lot.quantity+'" step="1" inputmode="numeric" data-stock-lot="'+esc(lot.sourceId)+'" aria-label="Use cartons from batch '+esc(lot.number)+'" placeholder="0"></label>').join('')+'</fieldset>';
 }
 function stockFields(quote,esc,quantity,canUseLegacy,canUseLots){
  const lots=quote.availableLots||[];
  const rows=lots.map(lot=>'<tr><td><strong>'+quantity(lot.quantity)+' CTN</strong><small>'+esc(lot.number)+' · Expiry '+esc(lot.expiryDate)+'</small></td>'+
   '<td>'+(canUseLots?'<input type="number" min="0" max="'+lot.quantity+'" step="1" inputmode="numeric" data-stock-lot="'+esc(lot.sourceId)+
   '" aria-label="Qty to use from batch '+esc(lot.number)+'">':'')+'</td></tr>');
  if(quote.freeQuantity>0)rows.push('<tr><td><strong>'+quantity(quote.freeQuantity)+' CTN</strong><small class="stock-expiry-unknown">Expiry not recorded</small></td>'+
   '<td>'+(canUseLegacy?'<label class="stock-legacy-choice"><input type="checkbox" id="selectLegacyStock"> Use '+quantity(quote.useFree)+' CTN</label>':'')+'</td></tr>');
  if(!rows.length)rows.push('<tr><td><strong>0 CTN</strong></td><td></td></tr>');
  return '<table class="stock-use-table"><thead><tr><th scope="col">Available Stock</th><th scope="col">Qty to Use</th></tr></thead><tbody>'+
   rows.join('')+'</tbody></table>'+(canUseLegacy?'<p class="stock-expiry-instruction">Check expiry with Warehouse before using stock without a recorded expiry.</p>':'');
 }
 function selectedLots(){
  return Array.from(document.querySelectorAll('#modal [data-stock-lot]')).filter(field=>field.value!=='')
   .map(field=>({sourceId:field.dataset.stockLot,quantity:field.valueAsNumber})).filter(row=>row.quantity!==0);
 }
 function borrowQuote(context,taskId){
  if(!context||!window.customerAllocationPlan)return null;
  try{
   const input={taskId,batchId:"WHOLE",version:context.version,fulfilNow:true};
   const quote=window.customerAllocationPlan.quoteCustomerAllocation(context,input);
   const donor=!quote.waiting&&quote.demand>quote.assigned&&quote.borrowSources?.[0];
   if(!donor)return null;
   window.customerAllocationPlan.planCustomerAllocation(context,{...input,borrow:true,donorTaskId:donor.taskId,
    borrowLot:{sourceId:donor.sourceId,batchId:donor.batchId,quantity:1}});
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
   const firstLot=quote.availableLots?.[0];
   const stock=quote.useFree>0&&quote.useFree<=missing&&canPlan({})||
    missing>0&&Boolean(firstLot)&&canPlan({stockLots:[{sourceId:firstLot.sourceId,quantity:1}]});
   const borrow=quote.shortage>0&&quote.useFree+quote.shortage<=missing&&quote.donors.some(donor=>
    donor.quantity>=quote.shortage&&canPlan({borrow:true,donorTaskId:donor.taskId}));
   return {stock,borrow};
  }catch{return {stock:false,borrow:false};}
 }
 function mountMobileStockControls(table,confirm,remaining,legacyQuantity){
  if(!window.matchMedia('(max-width: 640px)').matches)return;
  table.classList.add('mobile-stock-table');
  confirm.classList.add('purchase-mobile-hide');
  const rows=[...table.querySelectorAll('tbody tr')];
  const legacy=table.querySelector('#selectLegacyStock');
  for(const row of rows){
   const cell=row.cells[1],field=cell.querySelector('[data-stock-lot]'),usesLegacy=Boolean(cell.querySelector('#selectLegacyStock'));
   if(!field&&!usesLegacy)continue;
   const cap=field?Math.min(remaining,Number(field.max)):legacyQuantity;
   const display=document.createElement('span');
   const controls=document.createElement('div');
   const edit=document.createElement('button');
   const tick=document.createElement('button');
   const input=document.createElement('input');
   controls.className='mobile-stock-batch-actions';
   display.className='mobile-stock-suggestion';
   display.textContent=cap;
   input.type='text';
   input.inputMode='numeric';
   input.value=String(cap);
   input.hidden=true;
   input.setAttribute('aria-label','Cartons to use');
   edit.type='button';
   edit.className='btn';
   edit.textContent='✎';
   edit.setAttribute('aria-label','Edit stock quantity');
   tick.type='button';
   tick.className='btn primary';
   tick.textContent='✓';
   const valid=()=>/^\d+$/.test(input.value)&&Number(input.value)>0&&Number(input.value)<=cap;
   const update=()=>{tick.disabled=!valid();tick.setAttribute('aria-label','Reserve '+input.value+' cartons');};
   update();
   edit.addEventListener('click',()=>{display.hidden=true;input.hidden=false;input.focus();input.select();});
   input.addEventListener('focus',()=>input.select());
   input.addEventListener('input',update);
   tick.addEventListener('click',()=>{
    if(!valid())return;
    for(const other of table.querySelectorAll('[data-stock-lot]'))other.value='';
    if(legacy)legacy.checked=usesLegacy;
    if(field)field.value=input.value;
    table.dispatchEvent(new Event('input',{bubbles:true}));
    if(confirm.disabled)return;
    confirm.click();
   });
   controls.append(display,input,tick);
   if(field)controls.append(edit);
   cell.append(controls);
  }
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
    const debtActions=debts.map(loan=>'<p>'+loanDirection(loan,id=>name(context,id),esc,quantity)+'</p><p>'+loanActions(loan,esc)+'</p>').join('');
    if(borrowing){
     const options=(quote.borrowSources||[]).map((offer,index)=>'<option value="'+index+'">'+esc(name(context,offer.taskId))+
      (offer.number?' · '+esc(offer.number)+' · Expiry '+esc(offer.expiryDate):' · Source '+esc(offer.sourceId))+
      ' · '+quantity(offer.quantity)+' CTN</option>').join('');
     const remaining=quote.demand-quote.assigned;
     dialog('Borrow Stock',name(context,taskId),'<p>Still short <strong>'+quantity(remaining)+' CTN</strong></p>'+
      '<label>Customer and stock source<select id="borrowLotSource"><option value="">Select source</option>'+options+
      '</select></label><label>Cartons to borrow<input id="borrowLotAmount" type="number" min="1" max="'+remaining+
      '" step="1" inputmode="numeric"></label>',options?'<button class="btn primary" id="confirmCustomerBorrow">Confirm Borrow</button>':'','task');
    }else{
     const receivable=debts.some(loan=>loan.lenderTaskId===taskId),canSave=!receivable&&quote.useFree>0;
     if(receivable){
      dialog('Borrowed Stock',name(context,taskId),allocationSummary(row,quote,esc,quantity)+early+debtActions+
       '<div class="alloc-outcome '+(quote.shortage>0?'has-gap':'covered')+'"><div><span>Still short</span><strong>'+quantity(quote.shortage)+' CTN</strong></div></div>'+
       '<p>Use received replacement stock to repay, or return the original cartons before loading.</p>','','task');
      return;
     }
     const remaining=quote.demand-quote.assigned;
     const canUseLots=remaining>0&&Boolean(quote.availableLots?.length);
     const confirmId=canUseLots?'confirmOpeningLots':'confirmCustomerAllocation';
     dialog(debts.length&&!canUseLots?'Borrowed Stock':'Use Stock',name(context,taskId),
      '<section class="alloc-summary"><div class="alloc-product stock-use-product"><b>'+esc(row?.name||'')+'</b><span>'+esc(row?.packing||'')+'</span></div>'+
      stockFields(quote,esc,quantity,canSave,canUseLots)+'</section>'+early+debtActions+
      '<div class="alloc-outcome '+(remaining>0?'has-gap':'covered')+'"><div><span>Still to Arrange</span><strong id="lotRemaining" aria-live="polite">'+
      quantity(remaining)+' CTN</strong></div>'+(remaining>0&&quote.borrowSources?.length?'<button class="btn alloc-borrow" id="chooseCustomerBorrow">Borrow</button>':'')+'</div>',
      canSave||canUseLots?'<button class="btn primary" id="'+confirmId+'" disabled>Use selected stock</button>':'','task');
     if(!canSave&&!canUseLots)return;
     const confirm=document.querySelector('#'+confirmId),legacy=document.querySelector('#selectLegacyStock');
     const fields=[...document.querySelectorAll('.stock-use-table [data-stock-lot]')];
     const borrowButton=document.querySelector('#chooseCustomerBorrow');
     const outcome=document.querySelector('#lotRemaining');
     document.querySelector('.stock-use-table').addEventListener('input',()=>{
      const useLegacy=Boolean(legacy?.checked),lots=selectedLots();
      if(legacy)legacy.disabled=lots.length>0;
      for(const field of fields)field.disabled=useLegacy;
      let preview=useLegacy?quote:null;
      let error='';
      if(lots.length&&!useLegacy){
       try{preview=api.quoteCustomerAllocation(context,{...input,stockLots:lots});}
       catch(failure){error=failure.message;}
      }
      document.querySelector('#dialogError').textContent=error;
      confirm.disabled=!preview;
      confirm.textContent=preview?'Use '+quantity(preview.useFree)+' CTN':'Use selected stock';
      const stillToArrange=preview?.shortage??remaining,footer=outcome.closest('.alloc-outcome');
      outcome.textContent=quantity(stillToArrange)+' CTN';
      footer.classList.toggle('has-gap',stillToArrange>0);
      footer.classList.toggle('covered',stillToArrange===0);
      if(borrowButton){
       borrowButton.hidden=preview?.shortage===0;
       borrowButton.disabled=useLegacy||lots.length>0;
       borrowButton.title=borrowButton.disabled?'Confirm or clear the stock selection first.':'';
      }
     });
     mountMobileStockControls(document.querySelector('.stock-use-table'),confirm,remaining,quote.useFree);
    }
   }catch(error){status(error.message,true);}
  }
  function repayment(loanId,returning=false){
   if(blocked())return;const context=workspace().allocationContext,loan=context?.loans.find(row=>row.id===loanId);if(!loan?.outstanding)return;
   selection={context,input:{action:'ALLOCATE',planMode:returning?'RETURN':'REPAY',version:context.version,loanId}};
   const lots=returning?[]:window.customerAllocationPlan.repaymentLots(context,loanId);
   dialog(returning?'Return Borrowed Stock':'Repay Borrowed Stock',name(context,loan.lenderTaskId),'<p>'+loanDirection(loan,id=>name(context,id),esc,quantity)+'</p><label>Quantity<input id="repayQuantity" type="number" min="1" max="'+loan.outstanding+'" step="1" value="'+loan.outstanding+'"></label><p>'+(returning?'Return unshipped cartons to their original source. First release the unstarted Desk instruction.':'Use received, unassigned stock to repay. Repayment requires confirmation.')+'</p>'+(lots.length?lotFields(lots,esc,quantity):''),'<button class="btn primary" id="confirmCustomerRepayment">Confirm</button>','task');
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
  function stockDetail(taskId,sourceIds,batchId=''){
   if(blocked()){status('Finish or cancel the current edit first.',true);return;}
   const data=workspace(),row=data.tasks.find(item=>item.id===taskId);
   const entries=row?window.purchaseTaskGrid.stockCoverage(row,data.tasks,data.allocations||[],batchId).entries:[];
   const selected=sourceIds.map(sourceId=>entries.find(item=>item.sourceTaskId===sourceId));
   if(!selected.length||selected.some(entry=>!entry)){status('Stock allocation has changed. Refresh and review the task.',true);return;}
   const grouped=selected.length>1;
   const details=selected.map((entry,index)=>{
     const sourceId=entry.sourceTaskId,source=data.tasks.find(item=>item.id===sourceId);
     const context=data.allocationContext,position=context?.sources.find(item=>item.id===sourceId);
     const loans=(context?.loans||[]).filter(loan=>loan.borrowerTaskId===taskId&&loan.sources.some(item=>item.sourceTaskId===sourceId));
     const date=value=>value&&Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',dateStyle:'medium',timeStyle:'short'}).format(new Date(value)):'';
     const origin=loans.length?window.purchaseTaskInfo?.model(taskId,batchId,'',data)?.sources.filter(item=>item.id===sourceId):null,breakdown=origin?.length>0&&origin.reduce((sum,item)=>sum+item.quantity,0)===entry.quantity?origin:[];
     const fields=[['Customer source',quantity(entry.quantity)+' CTN'],['Original P.O. quantity',quantity(source?.procurement?.totalCtn)+' CTN'],['Original supplier',data.suppliers.find(item=>item.id===source?.supplierId)?.name||''],['Source P.O.',source?.po||''],['Receiving updated',date(source?.warehouse?.updatedAt)],['Source allocation updated',date(entry.at)],['Updated by',entry.by||''],...breakdown.map(item=>[item.kind+(item.repaid?' · Repaid':''),quantity(item.quantity)+' CTN'])];
     return (grouped?'<h3>Source '+(index+1)+'</h3>':'')+'<table class="rowlist"><tbody>'+fields.map(([label,value])=>'<tr><td>'+label+'</td><td>'+esc(value)+'</td></tr>').join('')+'</tbody></table>'+(position?.quarantined?'<p>Stock requires review before loading.</p>':'')+loans.map(loan=>'<p>Borrowed from <strong>'+esc(name(context,loan.lenderTaskId))+'</strong> · Outstanding '+quantity(loan.outstanding)+' CTN'+(loan.outstanding===0?' · Repaid':'')+'</p>').join('');
   }).join('');
   const total=grouped?'<p>Total allocated · '+quantity(selected.reduce((sum,entry)=>sum+entry.quantity,0))+' CTN</p>':'';
   dialog(grouped?'Stock Sources':'Stock Source',row.name,total+details+'<p>To change an allocation, use its original task. Loaded cartons cannot be returned here.</p>','','task');
  }
  function handle(control){
   if(control.dataset.stockDetail){
    const sourceIds=control.dataset.stockSources?JSON.parse(control.dataset.stockSources):[control.dataset.stockSource];
    stockDetail(control.dataset.stockDetail,sourceIds,control.dataset.stockBatch||'');
    return true;
   }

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
   if(!['confirmCustomerAllocation','confirmOpeningLots','confirmCustomerBorrow','confirmCustomerRepayment','confirmCustomerReconciliation'].includes(control.id))return false;
   if(!selection||blocked())return true;
   const input={...selection.input},api=window.customerAllocationPlan;
   try{
    if(control.id==='confirmCustomerReconciliation'){input.quantity=Number(document.querySelector('#reconcileQuantity').value);input.reason=document.querySelector('#reconcileReason').value.trim();api.planCustomerReconciliation(selection.context,input);}
    else if(control.id==='confirmCustomerRepayment'){
     input.quantity=Number(document.querySelector('#repayQuantity').value);
     if(input.planMode==='REPAY'){
      const lots=selectedLots();
      if(lots.length)input.stockLots=lots;
     }
     (input.planMode==='RETURN'?api.planCustomerReturn:api.planCustomerRepayment)(selection.context,input);
    }
    else{
     input.borrow=control.id==='confirmCustomerBorrow';
     if(control.id==='confirmOpeningLots'&&!document.querySelector('#selectLegacyStock')?.checked)input.stockLots=selectedLots();
     if(input.borrow){
      const source=document.querySelector('#borrowLotSource');
      if(source){
       const offer=source.value===''?null:selection.quote.borrowSources?.[Number(source.value)];
       if(!offer)throw Error('Select a customer and stock source.');
       input.donorTaskId=offer.taskId;
       input.borrowLot={sourceId:offer.sourceId,batchId:offer.batchId,quantity:document.querySelector('#borrowLotAmount').valueAsNumber};
      }else input.donorTaskId=document.querySelector('#borrowCustomer').value;
     }
     api.planCustomerAllocation(selection.context,input);
     const useStockVersion=selection.context.useStockVersions?.[input.taskId];
     if(!input.borrow&&useStockVersion)input.useStockVersion=useStockVersion;
    }
    if(input.planMode==='CUSTOMER'&&!input.borrow&&hooks.queueStock){
      hooks.queueStock(input,selection.context);
      selection=null;
    }else mutate('PURCHASE_SAVE_REQUEST',{operation:'ALLOCATE',input});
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
