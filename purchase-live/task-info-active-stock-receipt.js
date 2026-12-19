/* Read-only receipt and allocation details; all stock writers remain unchanged. */
(() => {
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const qty=value=>Number.isSafeInteger(value)?String(value):'';
  const date=value=>value&&Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)).replaceAll('/','-').replace(',',''):'';
  let context=null,company='',opened=null,infoDialog=null;
  function setContext(next){
    const selected=document.getElementById('companySelect')?.value||'';
    if(company!==selected&&infoDialog?.open){infoDialog.close();opened=null;}
    company=selected;context=next;
  }
  function model(taskId,batchId='',sourceId='',data=context){
    const task=data?.tasks.find(row=>row.id===taskId);if(!task)return null;
    const own=data.tasks.filter(row=>row.id===task.id||row.customerDemandTaskId===task.id),group=sourceId?own.filter(row=>row.id===sourceId):own;
    const physical=group.filter(row=>row.warehouse?.hasPhysicalReceipt===true&&Number.isSafeInteger(row.warehouse.accepted));
    const received=physical.length?physical.reduce((n,row)=>n+row.warehouse.accepted,0):null;
    const seen=new Set(),receipts=group.flatMap(row=>(row.receiptHistory||[]).map(entry=>({...entry,sourceTaskId:row.id}))).filter(entry=>{const key=JSON.stringify([entry.id,entry.sourceTaskId]);if(seen.has(key))return false;seen.add(key);return true;}).sort((a,b)=>String(a.at).localeCompare(String(b.at))||a.id.localeCompare(b.id));
    const receiptCount=new Set(receipts.filter(entry=>entry.kind!=='CORRECTION'&&(entry.received>0||entry.rejected>0)).map(entry=>JSON.stringify([entry.poId,entry.id]))).size;
    const adjusted=receipts.some(entry=>entry.kind==='CORRECTION');
    const sources=(data.allocations||[]).flatMap(allocation=>{
      const target=allocation.targets?.find(row=>row.taskId===taskId);if(!target)return [];
      const quantity=batchId?(target.batches||[]).filter(row=>row.id===batchId).reduce((n,row)=>n+row.quantity,0):target.quantity;
      if(!Number.isSafeInteger(quantity)||quantity<=0)return [];
      const source=data.tasks.find(row=>row.id===allocation.sourceTaskId),local=own.some(row=>row.id===allocation.sourceTaskId);
      const loans=(data.allocationContext?.loans||[]).filter(loan=>loan.borrowerTaskId===taskId&&loan.sources.some(row=>row.sourceTaskId===allocation.sourceTaskId));
      const replenished=!local&&(data.allocationContext?.loans||[]).some(loan=>loan.lenderTaskId===taskId&&loan.borrowerTaskId===(source?.customerDemandTaskId||source?.id)&&loan.quantity-loan.outstanding>=quantity);
      const common={id:allocation.sourceTaskId,po:source?.po||'',customerId:source?.customerId||'',at:allocation.at,by:allocation.by||''},kind=local?'PO':replenished?'Replenished':'Stock';
      if(!loans.length)return [{...common,quantity,kind,repaid:false,loans:[]}];
      const origins=loans.map(loan=>({loan,origin:data.allocationOrigins?.loans?.find(row=>row.loanId===loan.id)}));
      const known=data.allocationOrigins?.known===true&&origins.every(({origin})=>origin?.known===true&&(!batchId||origin.batchKnown===true));
      const borrowed=known?origins.filter(({origin})=>!batchId||origin.borrowerBatchId===batchId).map(({loan,origin})=>({loan,repaid:origin.repaid,quantity:origin.sources.filter(row=>row.sourceTaskId===allocation.sourceTaskId).reduce((n,row)=>n+row.quantity,0)})):[];
      const total=borrowed.reduce((n,row)=>n+row.quantity,0);
      if(!known||!Number.isSafeInteger(total)||total<0||total>quantity)return [{...common,quantity,kind:'Source',repaid:false,loans}];
      return [...(quantity>total?[{...common,quantity:quantity-total,kind,repaid:false,loans:[]}]:[]),...borrowed.filter(row=>row.quantity>0).map(row=>({...common,quantity:row.quantity,kind:'Borrowed',repaid:row.repaid,loans:[row.loan]}))];
    });
    const allocated=batchId?task.batchEntitlements?.find(row=>row.id===batchId)?.metrics?.received:task.inc;
    const sourceTotal=sources.reduce((n,row)=>n+row.quantity,0),consistent=Number.isSafeInteger(allocated)&&sourceTotal===allocated;
    const supply=batchId?task.supplyAllocation?.batches?.find(row=>row.id===batchId):task.supplyAllocation;
    return {task,group,received,receipts,receiptCount,adjusted,sources,allocated,consistent,batchId,sourceId,supply};
  }
  function receiptView(m,aggregate=false){
    const planned=m.group.reduce((n,row)=>n+(row.procurement?.totalCtn||0),0),problem=m.group.some(row=>row.warehouse?.issue||(row.warehouse?.stock?.cases||[]).some(item=>item.status!=='RESOLVED'));
    const rejected=m.receipts.some(row=>row.rejected!==0),partial=Number.isSafeInteger(m.received)&&planned>0&&m.received<planned;
    const info=!aggregate&&(Boolean(m.batchId&&!m.sourceId)||m.receipts.length>1||m.adjusted||rejected||problem||partial);
    const split=info&&!m.batchId&&!m.adjusted&&!rejected&&m.receipts.length===2&&m.receipts.every(row=>row.received>0)&&new Set(m.receipts.map(row=>row.poId)).size===1;
    const defaultZero=m.received===null&&!m.receipts.length&&m.group.every(row=>row.warehouse?.hasPhysicalReceipt!==true);
    const value=defaultZero?'0':split?m.receipts.map(row=>qty(row.received)).join(' + '):qty(m.received);
    const at=!info&&m.receipts.length===1?m.receipts[0].at:'';
    let day='';if(at&&Number.isFinite(Date.parse(at))){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'2-digit',year:'2-digit'}).formatToParts(new Date(at)).map(part=>[part.type,part.value]));day=parts.day+'-'+parts.month+'-'+parts.year;}
    const complete=!problem&&planned>0&&m.received===planned&&m.group.every(row=>Number.isSafeInteger(row.procurement?.totalCtn));
    return {value,info,date:day,defaultZero,complete};
  }
  function receiptSummary(m){return receiptView(m).date;}
  function allocationView(m,data=context,summary=false){
    const delivery=data?.deskDeliveries?.find(row=>row.taskId===m.task.id),outstanding=m.sources.some(row=>row.loans.some(loan=>loan.outstanding>0));
    const displayed=(summary||m.task.customerShortfall&&!m.batchId?m.supply?.received:m.supply?.planned)??m.allocated;
    const defaultZero=displayed==null&&m.sources.length===0;
    const awaiting=m.supply?.waiting>0&&m.supply.received===0&&!m.sources.length&&!(m.received>0);
    const physical=m.supply?.received??((m.received>0||m.sources.length)?m.allocated:0);
    const sourceMismatch=!awaiting&&!defaultZero&&physical>0&&(m.sources.reduce((sum,source)=>sum+source.quantity,0)!==physical||m.sources.some(source=>source.kind==='Source'));
    return {value:defaultZero?'0':qty(displayed),defaultZero,sourceMismatch,info:sourceMismatch||outstanding,settled:delivery?.confirmed===true&&Number.isSafeInteger(displayed)&&delivery.loadedQty===displayed&&!delivery.issue&&!delivery.pending};
  }
  function sourceSummary(m){
    if(!m.consistent)return '';
    const grouped=new Map();
    for(const source of m.sources){const key=source.kind+(source.repaid?' · Repaid':'');grouped.set(key,(grouped.get(key)||0)+source.quantity);}
    return [...grouped].map(([label,value])=>'<span class="purchase-info-source '+(label.includes('Borrowed')&&!label.includes('Repaid')?'loan':'')+'">'+esc(label.split(' · ')[0])+' '+value+(label.includes('Repaid')?' · Repaid':'')+'</span>').join(' + ');
  }
  function infoButton(kind,m){const button=document.createElement('button');button.type='button';button.className='purchase-info-link';button.textContent='Info';button.dataset.purchaseInfo=kind;button.dataset.infoTask=m.task.id;button.dataset.infoBatch=m.batchId;button.dataset.infoSource=m.sourceId;button.setAttribute('aria-label',(kind==='receipts'?'Receipt':'Allocation')+' info '+m.task.barcode);return button;}
  const metric=(label,value)=>'<span>'+label+' <b>'+qty(value)+'</b></span>';
  function quantityBreakdown(row,data){
    if(!row.matches('[data-purchase-customer-qty],[data-purchase-supplier-qty]'))return;
    const orders=data.purchaseOrders?.orders??data.orders;
    const grid=window.purchaseTaskGrid;
    if(!grid)return;
    const task=data.tasks.find(item=>item.id===(row.dataset.sourceId||row.dataset.id));
    if(row.hasAttribute('data-purchase-customer-qty')){
      const demand=task?.requested??task?.ord,onHand=task?.supplyAllocation?.received;
      const known=Number.isSafeInteger(demand)&&Number.isSafeInteger(onHand)&&onHand>=0&&onHand<=demand;
      const amounts=known?metric('Allocated',onHand):'<span>Review customer coverage</span>';
      const allocated=row.querySelector('.allocated-quantity'),card=row.querySelector('.mobile-card-amounts');
      if(allocated&&!row.hasAttribute('data-source-summary')){
        allocated.querySelector('.customer-quantity-summary')?.remove();
        allocated.insertAdjacentHTML('afterbegin','<span class="customer-quantity-summary">'+amounts+'</span>');
      }
      if(card){
        row.querySelector('.mobile-card-description')?.append(card);
        card.innerHTML=(Number.isSafeInteger(demand)?metric('Requested',demand):'')+amounts;
      }
      return;
    }
    const receipt=row.querySelector('.received-quantity');
    if(!receipt)return;
    const delivery=task?grid.supplierDelivery(task,orders):null;
    const parent=task?.customerDemandTaskId?data.tasks.find(item=>item.id===task.customerDemandTaskId):task;
    const supplierDue=delivery?.due>0&&!delivery.stopped;
    const supplierBalanceStopped=delivery?.stopped&&delivery.due>0;
    const issue=delivery?.issue,button=issue&&[...receipt.querySelectorAll('[data-quantity-case]')].find(control=>control.dataset.quantityCase===issue.id);
    const receiptText=supplierBalanceStopped&&Number.isSafeInteger(delivery.received)
      ?'<span class="stock-fulfilled-pill" aria-label="Received '+qty(delivery.received)+' CTN"><span aria-hidden="true">✓ </span>'+qty(delivery.received)+'</span>'
      :Number.isSafeInteger(delivery?.received)?metric('Received',delivery.received):
      '<span>'+(delivery&&!delivery.hasReceipt?'No receipt yet':'Review receipt quantity')+'</span>';
    const dueText=supplierDue?(button?'':metric('Supplier due',delivery.due)):
      supplierBalanceStopped?'':
      delivery?.due===null?'<span>'+(delivery.issued||!delivery.knownOrder?'Review supplier balance':'P.O. not issued')+'</span>':'';
    if(button){
      const confirmShort=supplierDue&&issue?.receivingIssue===true&&issue.accepted>0;
      button.toggleAttribute('data-short-receipt-confirm',confirmShort);
      button.textContent=confirmShort?'−'+qty(delivery.due):supplierDue?'Supplier due '+qty(delivery.due):supplierBalanceStopped?'Receipt details':'Review receipt';
      button.setAttribute('aria-label',confirmShort?'Stop waiting for '+qty(delivery.due)+' cartons':button.textContent);
      button.classList.add('supplier-quantity-action');
      button.classList.toggle('supplier-receipt-review-link',Boolean(supplierBalanceStopped));
    }
    const previousSummary=receipt.querySelector('.supplier-quantity-summary');
    const reviewWasNested=button&&previousSummary?.contains(button);
    previousSummary?.remove();
    if(supplierBalanceStopped){
      receipt.insertAdjacentHTML('afterbegin','<span class="supplier-quantity-summary supplier-stopped-summary"><span class="supplier-receipt-main">'+receiptText+'</span>'+dueText+'</span>');
      if(button){
        receipt.querySelector('.supplier-receipt-main').append(button);
        for(const note of receipt.querySelectorAll('.purchase-info-note:has([data-purchase-info="receipts"])'))note.remove();
      }
    }else{
      if(reviewWasNested)receipt.append(button);
      const complete=delivery?.due===0&&!button&&receipt.hasAttribute('data-purchase-receipt-complete')&&
        Boolean(receipt.querySelector('.purchase-receipt-date'));
      if(!complete)receipt.insertAdjacentHTML('afterbegin','<span class="supplier-quantity-summary">'+receiptText+dueText+'</span>');
    }
    const forecast=parent&&delivery?grid.expectedStock(parent,task,data.tasks,delivery):0;
    for(const note of row.querySelectorAll('[data-stock-forecast]')){
      note.hidden=forecast===0;
      note.textContent=forecast?'+'+qty(forecast)+' Stock':'';
      if(forecast)note.insertAdjacentHTML('beforeend','<span class="purchase-stock-qualifier">Expected</span>');
    }
  }
  function decorate(table,receiptsOnly=false,renderQuantities=null,quantityData=context){
    if(!context)return;
    const header=table.tHead?.rows[0];
    if(header&&!header.dataset.purchaseInfoReady){
      const receipt=[...header.cells].find(cell=>cell.textContent.trim().toLowerCase()==='rcv qty'),allocation=[...header.cells].find(cell=>cell.textContent.trim().toLowerCase()==='alloc qty');
      if(receipt)receipt.textContent='Rcv Qty';
      if(allocation)allocation.textContent='Alloc Qty';
      header.dataset.purchaseInfoReady='true';
    }
    for(const row of table.tBodies[0]?.rows||[]){
      if(row.dataset.purchaseInfoReady&&!receiptsOnly)continue;
      const rootId=row.dataset.splitParent||row.dataset.id,sourceId=row.dataset.sourceId||row.dataset.receiptSourceId||'';
      const source=context.tasks.find(task=>task.id===sourceId),taskId=rootId||source?.customerDemandTaskId||sourceId;
      if(!taskId)continue;
      const m=model(taskId,row.dataset.splitBatch||'',sourceId);if(!m)continue;
      const receipt=row.querySelector('.received-quantity'),allocated=row.querySelector('.allocated-quantity');
      if(receipt&&row.hasAttribute('data-source-summary'))receipt.replaceChildren();
      if(receipt&&!row.hasAttribute('data-source-summary')){
        if(receiptsOnly){
          receipt.querySelectorAll('.purchase-info-note').forEach(node=>node.remove());
          if(renderQuantities){const fresh=document.createElement('tr'),scoped=sourceId?source:m.task;fresh.innerHTML=renderQuantities({...scoped,procurementSource:Boolean(sourceId),quantityCases:m.group.flatMap(item=>item.quantityCases||[])});receipt.querySelectorAll('[data-quantity-case]').forEach(node=>node.remove());for(const button of fresh.querySelectorAll('.received-quantity [data-quantity-case]'))receipt.append(button);}
        }
        const view=receiptView(m,row.dataset.draftHasSources==='true');
        // Customer source share is not the PO's cumulative physical receipt.
        const contributionText=(row.querySelector('.order-quantity .source-actual,.order-quantity-slots>span:last-child')||row.querySelector('.order-quantity'))?.textContent.trim(),contribution=/^\d+$/.test(contributionText||'')?Number(contributionText):null;
        if(m.sourceId&&Number.isSafeInteger(contribution)&&Number.isSafeInteger(m.received)&&contribution!==m.received){view.value='';view.info=true;view.date='';}
        receipt.dataset.purchaseQuantityEmpty=String(view.defaultZero);
        receipt.toggleAttribute('data-purchase-receipt-complete',view.complete&&Boolean(view.value)&&(!m.batchId||Boolean(m.sourceId)));
        if(Number.isSafeInteger(m.received))receipt.dataset.purchaseReceiptTotal=String(m.received);
        if(!m.batchId||m.sourceId){
          receipt.querySelectorAll('.extra-stock,small').forEach(node=>node.remove());
          const primary=receipt.querySelector('.quantity-reference,.draft-receipt-shortfall');
          if(primary){primary.textContent=view.value;primary.dataset.purchaseReceiptTotal=String(m.received);primary.dataset.purchaseQuantityEmpty=String(view.defaultZero);primary.classList.toggle('purchase-quantity-zero',view.value==='0');if(primary.tagName==='SPAN')primary.classList.add('quantity-reference','purchase-info-total');}
          else{for(const node of [...receipt.childNodes])if(node.nodeType===3)node.remove();if(view.value){const value=document.createElement('span');value.className='quantity-reference purchase-info-total'+(view.value==='0'?' purchase-quantity-zero':'');value.dataset.purchaseQuantityEmpty=String(view.defaultZero);value.textContent=view.value;value.dataset.purchaseReceiptTotal=String(m.received);receipt.prepend(value);}}
        }
        if(view.info){const line=document.createElement('small');line.className='purchase-info-note';line.append(infoButton('receipts',m));receipt.append(line);}
        else if(view.date){const line=document.createElement('small');line.className='purchase-info-note purchase-receipt-date task-received-date';line.textContent=view.date;receipt.append(line);}
      }
      if(rootId&&allocated&&!receiptsOnly){
        const view=allocationView(m,context,row.hasAttribute('data-source-summary'));allocated.dataset.purchaseQuantityEmpty=String(view.defaultZero);
        for(const node of [...allocated.childNodes])if(node.nodeType===3&&/^\s*\d[\d,]*\s*$/.test(node.textContent)){const value=document.createElement('span');value.className='quantity-reference receipt-complete purchase-info-total';value.textContent=node.textContent.trim();node.replaceWith(value);}
        if(!allocated.querySelector('.purchase-info-total')&&view.value!==''){const value=document.createElement('span');value.className='quantity-reference purchase-info-total purchase-info-pending';value.textContent=view.value;allocated.prepend(value);}
        const requested = m.batchId ? m.task.batchEntitlements?.find(batch=>batch.id===m.batchId)?.quantity : m.task.requested??m.task.ord;
        const fullyAllocated = Number.isSafeInteger(requested) && requested>0 && m.allocated===requested &&
          m.consistent && view.value===qty(requested) && !view.info && !m.supply?.waiting && !m.supply?.gap;
        allocated.querySelectorAll('span.purchase-info-total').forEach(value=>{
          value.textContent=view.value;
          value.classList.toggle('purchase-quantity-zero',view.value==='0');
          value.classList.toggle('purchase-allocation-complete',fullyAllocated);
          if(fullyAllocated)value.setAttribute('aria-label',view.value+' CTN · Fully allocated');
          value.dataset.purchaseQuantityEmpty=String(view.defaultZero);
        });
        allocated.toggleAttribute('data-purchase-info-settled',view.settled);
        const delivery=!m.batchId?context.deskDeliveries?.find(item=>item.taskId===m.task.id):null;
        const showDelivery=delivery?.issue||Number.isSafeInteger(delivery?.loadedQty)&&delivery.loadedQty>0;
        if(showDelivery||view.info&&!allocated.querySelector('.purchase-info-pending,.purchase-quantity-zero')){const line=document.createElement('small');line.className='purchase-info-note';const button=infoButton('allocation',m.batchId?m:{...m,sourceId:''});
          button.textContent=view.sourceMismatch?'Review source':'View source';
          if(showDelivery&&!view.sourceMismatch)button.textContent=delivery.issue?'Review loading':'Info';
          button.setAttribute('aria-label',button.textContent+' '+m.task.barcode);line.append(button);allocated.append(line);}
      }
      quantityBreakdown(row,quantityData);
      row.dataset.purchaseInfoReady='true';
    }
  }
  function show(selection){
    const m=model(selection.taskId,selection.batchId,selection.sourceId);if(!m)return;
    const receipts=selection.kind==='receipts';
    let body;
    if(receipts){
      body=m.receipts.length?receiptHistoryTable(m.receipts):'<p>'+(m.received===null?'No receipts.':'Receipt details unavailable. Refresh to check.')+'</p>';
    }else{
      const name=id=>context.customers?.find(row=>row.id===id)?.shortName||context.customers?.find(row=>row.id===id)?.name||id;
      body=m.sources.length?'<table class="rowlist"><thead><tr><th>Source</th><th>P.O.</th><th>Qty</th><th>From</th><th>Recorded</th></tr></thead><tbody>'+m.sources.map(row=>'<tr><td>'+esc(row.kind)+(row.repaid?' · Repaid':'')+'</td><td>'+esc(row.po)+'</td><td>'+qty(row.quantity)+'</td><td>'+esc(name(row.customerId))+'</td><td>'+esc(date(row.at))+'<small>'+esc(row.by||'—')+'</small></td></tr>').join('')+'</tbody></table>':'<p>'+(m.allocated===0?'Not allocated.':'Physical allocation is recorded, but its source is not available for review.')+'</p>';
      const loans=[...new Map(m.sources.flatMap(row=>row.loans).map(loan=>[loan.id||JSON.stringify([loan.borrowerTaskId,loan.lenderTaskId]),loan])).values()];
      body+=loans.map(loan=>'<p class="purchase-info-balance">Outstanding '+qty(loan.outstanding)+' CTN · '+esc(name(context.tasks.find(task=>task.id===loan.lenderTaskId)?.customerId||''))+'</p>').join('');
      if(!m.consistent&&m.sources.length)body+='<p>Source total differs. Review allocation.</p>';
      const delivery=!m.batchId&&!m.sourceId?context.deskDeliveries?.find(item=>item.taskId===m.task.id):null;
      if(Number.isSafeInteger(delivery?.loadedQty))body+='<p><strong>Loaded 已装</strong> '+qty(delivery.loadedQty)+' CTN'+(delivery.issue?' · Loading issue 装货异常':'')+'</p>';
    }
    if(!infoDialog){infoDialog=document.createElement('dialog');infoDialog.className='purchase-info-dialog';infoDialog.setAttribute('aria-labelledby','purchaseInfoTitle');document.body.append(infoDialog);infoDialog.addEventListener('click',event=>{if(event.target.closest('[data-info-close]'))infoDialog.close();});infoDialog.addEventListener('close',()=>opened=null);}
    infoDialog.innerHTML='<div class="dialoghead"><div><h2 id="purchaseInfoTitle">'+(receipts?'Receipts':'Allocation')+'</h2><small>'+esc(m.task.name)+(receipts&&selection.batchId?' · PO-level receipts':'')+'</small></div><button type="button" class="purchase-info-close" data-info-close aria-label="Close">×</button></div><div class="dialogbody">'+body+'</div><div class="dialogfoot"><small>Read only · CTN</small><button type="button" class="btn" data-info-close>Close</button></div>';
    opened=selection;if(!infoDialog.open)infoDialog.showModal();
  }
  function receiptHistoryTable(receipts){
    return '<table class="rowlist purchase-info-receipts"><thead><tr><th scope="col">P.O.</th><th scope="col">Received CTN</th><th scope="col">Status</th><th scope="col">Recorded</th></tr></thead><tbody>'+receipts.map(receiptRow).join('')+'</tbody></table>';
  }
  function receiptRow(row){
    const statuses={
      SHORT:row.shortfall>0?'Short '+qty(row.shortfall)+' CTN':'Short delivery',
      DAMAGED:'Damaged',WRONG:'Wrong product',OTHER:'Receiving issue',
      PARTIAL:row.followUp?'Partial follow-up':'Partial delivery',
      DELIVERY:row.followUp?'Follow-up receipt':'Received',
      CORRECTION:'Correction',
    };
    const issue=['SHORT','DAMAGED','WRONG','OTHER'].includes(row.kind)||row.rejected>0;
    const recordedStatus=Object.hasOwn(statuses,row.kind)?statuses[row.kind]:'Status unavailable';
    const status=row.rejected>0&&['DELIVERY','PARTIAL'].includes(row.kind)
      ? 'Received with rejection' : recordedStatus;
    const rejected=Number.isSafeInteger(row.rejected)&&row.rejected!==0
      ? '<small>Rejected '+qty(row.rejected)+'</small>' : '';
    return '<tr><td>'+esc(row.po)+'</td><td>'+qty(row.received)+rejected+'</td><td><strong'+(issue?' class="receipt-status-issue"':'')+'>'+esc(status)+'</strong>'+
      (row.reason?'<small class="receipt-reason">'+esc(row.reason)+'</small>':'')+'</td><td>'+esc(date(row.at))+
      (row.by?'<small>'+esc(row.by)+'</small>':'')+'</td></tr>';
  }
  if(typeof document!=='undefined')document.getElementById('app')?.addEventListener('click',event=>{const button=event.target.closest('[data-purchase-info]');if(!button)return;event.preventDefault();event.stopPropagation();show({kind:button.dataset.purchaseInfo,taskId:button.dataset.infoTask,batchId:button.dataset.infoBatch||'',sourceId:button.dataset.infoSource||''});});
  function refreshReceipts(next,renderQuantities,quantityData){setContext(next);const table=document.querySelector('#taskRows')?.closest('table');if(table)decorate(table,true,renderQuantities,quantityData);}
  window.purchaseTaskInfo={refreshReceipts,setContext,decorate,model,receiptSummary,receiptHistoryTable,sourceSummary,receiptView,allocationView};
})();
