/* Supplier planning dialog. Saves use the existing serial PLAN / ADD_SOURCE journal. */
(() => {
  const priceKeys=['lpPc','lpCtn','disc1','disc2','disc3'];
  const displayPrice=(value,key)=>Number.isFinite(value)?(key==='disc1'||key==='disc2'?value*100:value).toFixed(2):'';
  const copy=value=>JSON.parse(JSON.stringify(value));
  const net=prices=>priceKeys.every(key=>Number.isFinite(prices[key]))?prices.lpCtn*(1-prices.disc1)*(1-prices.disc2)-prices.disc3:null;
  function values(row){return Object.fromEntries(priceKeys.map(key=>[key,row.originalRaw?.[key]===row.raw[key]&&Number.isFinite(row.originalPrices?.[key])?row.originalPrices[key]:row.originalRaw?.[key]===row.raw[key]&&!row.edited?.includes(key)?NaN:row.raw[key]===''?NaN:Number(row.raw[key])/(key==='disc1'||key==='disc2'?100:1)]));}
  function calculation(row){const prices=values(row),paid=row.mode==='FOC'?Number(row.paid):Number(row.qty),free=row.mode==='FOC'?Number(row.free):0,total=paid+free,cost=net(prices),amountCents=row.moneySource==='TOTAL'?Math.round(Number(row.amount)*100):Number.isFinite(cost)?Math.round(cost*paid*100):NaN;
    return {schema:1,mode:row.mode||'NORMAL',moneySource:row.moneySource||'PRICES',paidCtn:paid,freeCtn:free,totalCtn:total,prices,amountCents,averageCostCtn:total?amountCents/100/total:null,manualFields:row.manual,reference:row.reference||null};}
  const basis=value=>JSON.stringify([value.mode,value.moneySource,value.paidCtn,value.freeCtn,priceKeys.map(key=>value.prices?.[key]),value.moneySource==='TOTAL'?value.amountCents:null]);
  function changed(draft,saved){const prices=values(draft),costing=calculation(draft);return !saved?.procurement?.revision||draft.supplierId!==saved.supplierId||(draft.transportMode||'')!==(saved.procurement?.transportMode||'')||Number(draft.qty)!==saved.procurement.totalCtn||(saved.procurement.costing?basis(costing)!==basis(saved.procurement.costing):draft.mode==='FOC'||draft.moneySource==='TOTAL'||priceKeys.some(key=>prices[key]!==saved[key]));}
  function rowDraft(source,key){const costing=source?.procurement?.costing,original=costing?.prices||source||{},raw=Object.fromEntries(priceKeys.map(name=>[name,displayPrice(original[name],name)]));return {key,taskId:source?.id||null,version:source?.editVersion||null,supplierId:source?.supplierId||'',transportMode:source?.procurement?.transportMode||'',qty:String(source?.procurement?.totalCtn??source?.ord??''),mode:costing?.mode||'NORMAL',moneySource:costing?.moneySource||'PRICES',paid:String(costing?.paidCtn??source?.procurement?.totalCtn??source?.ord??''),free:String(costing?.freeCtn??0),amount:costing?.amountCents!==undefined?(costing.amountCents/100).toFixed(2):'',raw,originalRaw:{...raw},originalPrices:Object.fromEntries(priceKeys.map(name=>[name,Number.isFinite(original[name])?original[name]:name.startsWith('disc')?0:null])),manual:costing?.manualFields?.slice()||source?.manualCostField?.slice()||[],reference:costing?.reference||null,extraKind:source?.procurement?.extraKind||'',supplyPurpose:source?.supplyPurpose||'',status:'draft'};}
  const receiptQuantityLocked=saved=>Boolean(saved?.warehouse?.hasPhysicalReceipt&&((saved.warehouse.accepted||0)>0||(saved.warehouse.rejected||0)>0||(saved.receiptHistory||[]).some(entry=>entry.received>0||entry.rejected>0)));
  function needsReason(state,workspace){const revisions=state.rows.filter(row=>row.supplierId&&row.status!=='saved'&&changed(row,workspace.tasks.find(item=>item.id===row.taskId)));if(revisions.length&&revisions.every(row=>row.amending&&workspace.tasks.find(item=>item.id===row.taskId)?.po))return false;const parent=workspace.tasks.find(row=>row.id===state.rootId);return state.rows.some(row=>{const saved=workspace.tasks.find(item=>item.id===row.taskId);return row.supplierId&&row.status!=='saved'&&saved&&(saved.procurement?.revision||saved.po)&&changed(row,saved);})||state.rows.filter(row=>row.supplierId).reduce((sum,row)=>sum+(Number(row.qty)||0),0)>(parent?.ord??0);}
  function submissionState(state,workspace,key){
    if(!key)return state;
    const target=state.rows.find(row=>row.key===key);
    return {...state,rows:state.rows.map(row=>row===target?row:workspace.tasks.find(saved=>saved.id===row.taskId)).filter(row=>row===target||row?.procurement?.totalCtn>0).map(row=>row===target?row:({...rowDraft(row,row.id),status:'saved'}))};
  }
  function ordinarySurplus(state,parent){
    if(state.batchId||parent?.supplyAllocation?.gap>0)return 0;
    const planned=state.rows.filter(row=>row.supplierId&&row.supplyPurpose!=='STOCK')
      .reduce((sum,row)=>sum+(Number(row.qty)||0),0);
    return Math.max(0,planned-(parent?.ord||0));
  }
  function openingClaim(parent,workspace,batchId=''){
    const entries=window.purchaseTaskGrid.stockCoverage(parent,workspace.tasks,workspace.allocations||[],batchId).entries;
    return entries.reduce((sum,entry)=>sum+(workspace.tasks.some(row=>row.id===entry.sourceTaskId&&row.openingLot)?entry.quantity:0),0);
  }
  function validate(state,workspace){
    const parent=workspace.tasks.find(row=>row.id===state.rootId);if(!parent)return 'This customer task is no longer available.';
    let total=0,chosen=0;
    for(const row of state.rows){
      if(row.status==='saved'){total+=Number(row.qty);continue;}
      if(!row.supplierId){if(row.taskId)return 'Select a supplier for each existing source.';continue;}
      chosen++;const qty=Number(row.qty),prices=values(row),calc=calculation(row),cost=calc.averageCostCtn;
      if(row.qty===''||!Number.isSafeInteger(qty)||qty<1||qty>9999)return 'Enter a whole number from 1 to 9,999 CTN.';
      if(!workspace.suppliers.some(s=>s.id===row.supplierId))return 'The selected supplier is unavailable. Check the supplier list.';
      if(!Number.isSafeInteger(calc.paidCtn)||calc.paidCtn<1||!Number.isSafeInteger(calc.freeCtn)||calc.freeCtn<0||calc.totalCtn!==qty)return 'Check the paid and FOC carton quantities.';
      if(row.moneySource==='TOTAL'&&(row.amount===''||!Number.isFinite(Number(row.amount))||Math.abs(Number(row.amount)*100-Math.round(Number(row.amount)*100))>.00001))return 'Enter the actual total for this row to two decimal places.';
      if(!Number.isFinite(cost)||cost<=0||priceKeys.some(key=>prices[key]<0)||prices.disc1>1||prices.disc2>1)return 'Enter a confirmed cost.';
      const saved=workspace.tasks.find(item=>item.id===row.taskId);
      if((!saved||changed(row,saved))&&!['SUPPLIER_DELIVER','SELF_COLLECT'].includes(row.transportMode))return 'Choose Supplier Deliver or Self Collect.';
      if(row.taskId&&!saved)return 'This purchase source is no longer available. Refresh the task.';
      if(!row.taskId&&parent.supplyAllocation?.gap>0&&!['REPLACE_GAP','STOCK'].includes(row.supplyPurpose))return 'Select Replace gap or Additional stock for the new supplier source.';
      if(saved&&changed(row,saved)){
        if(saved.archived||saved.salesInvoiceLocked||saved.salesInvoiceNumber)return 'Invoiced or archived sources are read-only.';
        if(saved.editVersion!==row.version)return 'The purchase source changed. Your draft is retained. Review the latest values.';
        if(qty!==saved.procurement?.totalCtn&&receiptQuantityLocked(saved))return 'P.O. quantity is locked after receipt. Resolve the receiving remainder separately.';
        if(qty<(saved.warehouse?.accepted??saved.inc??0))return 'Supplier quantity cannot be below the quantity already received.';
        if(saved.po&&row.supplierId!==saved.supplierId)return 'The supplier cannot change after a P.O. is issued.';
      }
      total+=qty;
    }
    const confirmedOpening=openingClaim(parent,workspace,state.batchId);
    const forCustomer=state.rows.filter(row=>row.supplierId&&row.supplyPurpose!=='STOCK').reduce((sum,row)=>sum+(Number(row.qty)||0),0);
    if(!state.batchId&&confirmedOpening&&forCustomer>parent.ord-confirmedOpening)
      return 'The supplier draft exceeds demand after allocating opening stock. Check the carton quantities.';
    if(total>parent.ord&&state.rows.some(row=>!row.taskId&&row.supplierId&&!row.supplyPurpose)){
      if(state.batchId||parent.supplyAllocation?.gap>0)return 'Select Additional Stock or Replace Gap for the extra cartons before saving.';
      const extra=ordinarySurplus(state,parent);
      if(extra&&!state.reason.trim())return 'Add a reason for the '+extra+' surplus CTN.';
    }
    if(!chosen&&!state.rows.some(row=>row.status==='saved'))return 'Add at least one supplier.';

    if(state.reason.trim().length>2000)return 'The reason must be 2,000 characters or fewer.';
    return '';
  }
  function create(api){
    let state=null,referenceRequest=null,referenceSession={},confirmedSourceId=null,closePaidHistory=null;
    const caughtRows=new Set();
    const sourceLocked=row=>{const saved=workspace().tasks.find(item=>item.id===row.taskId);return Boolean(state?.batchId&&saved?.procurement?.totalCtn>0||saved?.archived||saved?.salesInvoiceLocked||saved?.salesInvoiceNumber||saved?.financeSubmitted||api.financeLocked?.(row.taskId));};
    const rowLocked=row=>sourceLocked(row)||Boolean(workspace().tasks.find(item=>item.id===row.taskId)?.po&&!row.amending);
    const removableDraft=(row,saved)=>Boolean(row.supplierId&&row.status!=='saved'&&(!row.taskId||
      row.taskId===state.rootId&&saved&&!saved.supplierId&&!saved.procurement?.revision&&!saved.procurement?.totalCtn&&!saved.po&&!sourceLocked(row)));
    const parkedDrafts=new Map();
    const esc=api.esc,money=api.num;
    const workspace=()=>api.workspace();
    const rootTask=()=>workspace()?.tasks.find(row=>row.id===state?.rootId);
    const draftKey=context=>context.rootId+(context.batchId?'|'+context.batchId:'');
    const batchTask=()=>rootTask()?.batchEntitlements?.find(row=>row.id===state?.batchId);
    const pendingBatch=()=>Math.max(0,(batchTask()?.quantity||0)-(batchTask()?.sources||[]).reduce((sum,row)=>sum+row.quantity,0));
    function stockNotice(root){
      const context=workspace().allocationContext,planner=window.customerAllocationPlan;
      if(!context||!planner||root.archived)return '';
      try{
        const quote=planner.quoteCustomerAllocation(context,{taskId:root.id,batchId:state.batchId||'WHOLE'});
        const quantity=quote.freeQuantity+(quote.availableLots||[]).reduce((sum,lot)=>sum+lot.quantity,0);
        return quantity>0&&quote.demand>quote.assigned?'<div class="supplier-stock-notice"><strong>Unallocated stock · '+quantity+' CTN</strong>'+
          '<button type="button" class="btn review-stock-btn" data-customer-allocate="'+esc(root.id)+'" data-allocation-batch="'+esc(state.batchId||'WHOLE')+'">Review Stock</button></div>':'';
      }catch{return '';}
    }
    function remainingRow(){
      const root=rootTask();if(!root||state.running)return;
      const confirmedOpening=openingClaim(root,workspace(),state.batchId);
      const untouched=state.rows.find(row=>row.taskId===root.id&&!row.supplierId&&!root.procurement?.revision);
      if(!state.batchId&&confirmedOpening&&untouched&&!state.dirty){untouched.qty=String(Math.max(0,root.ord-confirmedOpening));untouched.paid=untouched.qty;}
      const filled=state.rows.filter(row=>row.supplierId||row.taskId),sum=filled.filter(row=>row.supplyPurpose!=='STOCK').reduce((n,row)=>n+(Number(row.qty)||0),0),remaining=state.batchId?Math.max(0,pendingBatch()-filled.filter(row=>!row.taskId).reduce((n,row)=>n+(Number(row.qty)||0),0)-filled.filter(row=>row.taskId&&!workspace().tasks.find(task=>task.id===row.taskId)?.procurement?.totalCtn).reduce((n,row)=>n+(Number(row.qty)||0),0)):Math.max(0,root.ord-confirmedOpening-sum);
      const pendingReplacement=filled.reduce((n,row)=>{const saved=workspace().tasks.find(task=>task.id===row.taskId);return n+(saved?.supplyPurpose==='REPLACE_GAP'&&!saved.po?Math.min(saved.procurement.totalCtn,saved.replacementLimit):!saved&&row.supplyPurpose!=='STOCK'?Number(row.qty)||0:0);},0);
      const availableGap=Math.max(0,(root.supplyAllocation?.gap||0)-pendingReplacement),left=Math.max(remaining,availableGap);
      let empty=state.rows.find(row=>!row.taskId&&!row.supplierId&&row.auto);
      if(left>0&&!empty){empty={...rowDraft(null,'draft-'+(++state.counter)),qty:String(left),auto:true};state.rows.push(empty);}
      if(empty){empty.qty=String(left);empty.hidden=left===0;}
    }
    function open(id,batchId=''){
      const data=workspace(),source=data.tasks.find(row=>row.id===id),root=source?.procurementSource?data.tasks.find(row=>row.id===source.customerDemandTaskId):source;
      if(!root)return;
      if(batchId&&!root.batchEntitlements?.some(row=>row.id===batchId)){api.status('The shipment batch changed. Refresh and review the batch.',true);return;}
      const key=draftKey({rootId:root.id,batchId});
      if(state&&draftKey(state)!==key){
        if(state.running||state.current||api.savePending()){api.status('The save is pending. You can browse while it is confirmed.',true);return;}
        if(state.dirty){parkedDrafts.set(draftKey(state),state);const task=data.tasks.find(item=>item.id===state.rootId);api.status((api.rowLabel?.(state.rootId)||state.rowLabel||'Product')+' · '+(task?.barcode||state.rootId)+' has an unfinished draft. You can continue working on other tasks.');}
        state=parkedDrafts.get(key)||null;parkedDrafts.delete(key);
      }
      if(!state&&parkedDrafts.has(key)){state=parkedDrafts.get(key);parkedDrafts.delete(key);}
      if(!state||draftKey(state)!==key||!state.dirty&&!state.running){const sources=[root,...data.tasks.filter(row=>row.customerDemandTaskId===root.id)];state={company:data.company,rootId:root.id,batchId,batchVersion:root.batchAllocationVersion,counter:0,reason:'',rows:sources.map(row=>rowDraft(row,row.id)),dirty:false,running:false,current:null,issue:'',reopen:true};if(batchId){for(const row of state.rows){const saved=data.tasks.find(task=>task.id===row.taskId);if(saved?.procurement?.totalCtn>0)row.status='saved';else {row.qty=String(pendingBatch());row.paid=row.qty;}}}}
      referenceSession={};caughtRows.clear();if(state.issue==='Refreshing cost. Please wait.…'){state.issue='';state.issueTone='';}
      state.rowLabel=api.rowLabel?.(root.id)||state.rowLabel||'';state.reopen=true;remainingRow();render(true);api.cache();
    }
    function render(explicitOpen=false){
      if(!explicitOpen&&(!api.modal().open||!api.modal().classList.contains('supplier-allocation-dialog')))return;
      const root=rootTask();if(!root||!state)return;
      closePaidHistory?.(false);
      const customer=workspace().customers.find(row=>row.id===root.customerId);
      const lockedRows=state.rows.filter(row=>workspace().tasks.find(item=>item.id===row.taskId)?.po&&sourceLocked(row));
      const readOnly=lockedRows.length===state.rows.length;
      const sourcing=root.quantityCases?.find(item=>item.kind==='UNPLACED'&&item.status==='OPEN');
      const cover=root.supplyAllocation;
      const canStop=sourcing&&cover?.gap===0&&cover.unplaced>0&&cover.received+cover.waiting>0&&!state.batchId&&!state.running&&!state.dirty;
      api.dialog('Supplier Split',(customer?.shortName||customer?.name||root.customerId)+(state.batchId?' · '+batchTask().label+' · Pending '+pendingBatch()+' CTN · Saved supplier totals are read-only':''),
        '<section class="supplier-allocation"><div class="allocation-product">'+(/^https:\/\/[^\s<>"']+$/i.test(root.productImageUrl||'')?'<img class="allocation-product-image" src="'+esc(root.productImageUrl)+'" alt="'+esc(root.name)+'" loading="lazy" referrerpolicy="no-referrer">':'')+'<div class="allocation-product-title"><span class="allocation-product-barcode">'+esc(root.barcode)+'</span><strong aria-description="'+esc(root.name)+'">'+esc(root.name)+'</strong><span class="allocation-product-packing">'+esc(root.packing)+'</span><button type="button" class="btn paid-history-trigger" data-open-paid-history>Price History 采购价历史</button></div><div>Demand<strong>'+esc(root.ord)+' CTN</strong></div></div>'+stockNotice(root)+'<p class="allocation-scroll-hint">Swipe to see cost and P.O. details →</p><div class="allocation-scroll" tabindex="0" role="region" aria-label="Supplier costs and P.O. details"><table class="allocation-table"><colgroup><col style="width:3%"><col style="width:16%"><col style="width:6%"><col style="width:5%"><col style="width:5%"><col style="width:6%"><col style="width:6%"><col style="width:6%"><col style="width:5%"><col style="width:7%"><col style="width:5%"><col style="width:8%"><col style="width:11%"><col style="width:11%"></colgroup><thead><tr><th></th><th>Supplier</th><th>Method</th><th>CTN</th>'+[['LP/Pc','MYR'],['LP/Ctn','MYR'],['Disc.1','%'],['Disc.2','%'],['Disc.3','MYR'],['Net Cost','MYR/CTN'],['Action',''],['Amount','MYR']].map(([label,unit])=>'<th>'+label+'<small>'+unit+'</small></th>').join('')+'<th>Transport</th><th>PO</th></tr></thead><tbody id="allocationRows"></tbody></table></div><div class="allocation-confirmations" id="allocationConfirmations"></div><div id="allocationSummary" class="allocation-summary" aria-live="polite"></div>'+(canStop?'<div class="allocation-confirmations"><button type="button" class="btn stop-sourcing-action" data-allocation-stop="'+esc(sourcing.id)+'">Stop Sourcing '+cover.unplaced+' CTN</button></div>':'')+'<div id="allocationHistory" class="allocation-history"></div></section>',
        '<div class="allocation-save-actions"><div id="allocationIssue" class="allocation-issue '+(state.running||state.current?'pending':state.issueTone||'')+'" role="status">'+esc(state.issue)+'</div><div class="allocation-save-buttons"><button class="btn" id="discardSupplierAllocation" '+(state.running?'disabled':'')+'>Cancel</button><button class="btn primary" id="applySupplierAllocation" '+(state.running?'disabled':'')+'>Save</button></div></div>','task');
      api.modal().classList.add('supplier-allocation-dialog');renderRows();
      const paidHistory=api.modal().querySelector('[data-open-paid-history]');
      paidHistory.onclick=()=>void showPaidHistory(paidHistory,root,state);
      const thumbnail=api.modal().querySelector('.allocation-product-image');
      if(thumbnail){
        thumbnail.style.cursor='zoom-in';
        let preview;
        thumbnail.onpointermove=event=>{
          if(event.pointerType!=='mouse'||!thumbnail.complete||!thumbnail.naturalWidth)return;
          if(!preview){
            preview=thumbnail.cloneNode();preview.removeAttribute('class');preview.removeAttribute('loading');preview.alt='';preview.setAttribute('aria-hidden','true');
            preview.style.cssText='position:fixed;z-index:5;box-sizing:border-box;width:min(172px,calc(100vw - 24px));height:min(172px,calc(100vh - 24px));object-fit:contain;padding:10px;background:#fff;border:1px solid #b8c4d0;border-radius:10px;box-shadow:0 16px 38px rgba(23,43,77,.18);pointer-events:none';
            thumbnail.after(preview);
          }
          const {width,height}=preview.getBoundingClientRect();
          const tile=thumbnail.getBoundingClientRect(),gap=10,edge=12;
          const left=tile.right+gap+width<=innerWidth-edge?tile.right+gap:tile.left-gap-width;
          preview.style.left=Math.max(edge,Math.min(left,innerWidth-width-edge))+'px';
          preview.style.top=Math.max(edge,Math.min(tile.top,innerHeight-height-edge))+'px';
        };
        thumbnail.onpointerleave=()=>{preview?.remove();preview=null;};
      }

      if(readOnly){document.querySelector('#applySupplierAllocation').hidden=true;document.querySelector('#discardSupplierAllocation').textContent='Close';}
    }
    function savedPoLabel(saved){
      if(!saved?.po)return '';
      const time=(saved.history||[]).find(event=>event.action==='PURCHASE_PO_ASSIGNED'&&event.result==='SAVED')?.time;
      return '<span class="allocation-saved-po">'+esc(saved.po)+'</span>'+
        (time?'<small class="allocation-po-time">'+esc(api.shortTime?.(time)||time)+'</small>':'');
    }
    function rowMarkup(row,index){
      const saved=workspace().tasks.find(item=>item.id===row.taskId),locked=state.running&&(!state.allowDraftInput||row.key===state.current||row.status==='saved')||rowLocked(row);
      if(saved?.po&&(sourceLocked(row)||!row.amending)){
        const supplier=workspace().suppliers.find(item=>item.id===row.supplierId),calc=calculation(row);
        const fixed=sourceLocked(row),revisionCount=saved.procurement?.amendmentCount;
        const action=fixed?'<span aria-label="Purchase order locked">🔒</span>':'<button type="button" class="allocation-hand allocation-pencil" data-allocation-amend="'+esc(row.key)+'" '+(state.running||state.current||api.savePending()?'disabled':'')+' aria-label="Amend P.O."><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16-1 5 5-1L21 7l-4-4Z M14 6l4 4"/></svg>'+(revisionCount>0?'<b class="allocation-revision-count">'+revisionCount+'</b>':'')+'</button>';
        const values=[supplier?.shortName||supplier?.name||row.supplierId,row.mode==='FOC'?'FOC':'Standard',row.qty,...priceKeys.map(key=>row.raw[key]+(['disc1','disc2'].includes(key)?' %':'')),money(calc.averageCostCtn),'',money(calc.amountCents/100),row.transportMode==='SELF_COLLECT'?'Self Collect':row.transportMode==='SUPPLIER_DELIVER'?'Supplier Deliver':'—'];
        return '<tr data-allocation-row="'+esc(row.key)+'" class="allocation-locked"><td><span class="allocation-person complete" aria-hidden="true"><svg viewBox="0 0 20 20"><circle cx="10" cy="5" r="3"/><path d="M4 18v-3a6 6 0 0 1 12 0v3z"/></svg><b>'+(index+1)+'</b></span></td>'+values.map((value,position)=>'<td>'+(position===9?action:'<span class="allocation-readonly">'+esc(value)+'</span>'+(position===2&&row.mode==='FOC'?'<small class="allocation-foc-caption">» '+esc(row.paid)+' FOC '+esc(row.free)+'</small>':''))+'</td>').join('')+'<td class="allocation-po-cell">'+savedPoLabel(saved)+'</td></tr>';
      }
      const supplierLocked=locked||saved?.po||saved?.procurement?.revision&&!saved.procurement.draftPlan;
      const person='<span class="allocation-person '+(saved?.procurement?.revision&&row.supplierId===saved.supplierId?'complete':'pending')+'" '+(row.transportMode==='SELF_COLLECT'?'data-self-collect="true"':'')+' aria-hidden="true"><svg viewBox="0 0 20 20"><circle cx="10" cy="5" r="3"/><path d="M4 18v-3a6 6 0 0 1 12 0v3z"/></svg><b>'+(index+1)+'</b></span>';
      const root=rootTask(),shortfall=root.customerShortfall;
      if(!state.batchId&&row.auto&&!row.taskId&&!row.supplierId&&shortfall?.stage==='SOURCING'&&shortfall.arranged===true&&!root.supplyAllocation?.gap){
        const quantity=shortfall.remainder?.quantity??row.qty;
        return '<tr data-allocation-row="'+esc(row.key)+'" class="allocation-waiting" '+(row.hidden?'hidden':'')+'><td></td><td><span class="allocation-readonly">Sourcing stopped</span></td><td><span class="allocation-readonly">Unassigned</span></td><td><span class="allocation-readonly">'+esc(quantity)+'</span></td><td colspan="10"></td></tr>';
      }
      const suppliers=workspace().suppliers.filter(s=>state.batchId||rootTask().supplyAllocation?.gap>0||s.id===row.supplierId||!state.rows.some(other=>other.key!==row.key&&other.supplierId===s.id));
      const supplierPrompt=suppliers.some(s=>s.id===row.supplierId)?'':'<option value="" selected disabled hidden>WAITING</option>';
      const supplier='<select data-allocation-field="supplierId" aria-label="Supplier '+(index+1)+'" '+(supplierLocked?'disabled':'')+'>'+supplierPrompt+suppliers.map(s=>'<option value="'+esc(s.id)+'" '+(s.id===row.supplierId?'selected':'')+'>'+esc(s.shortName||s.name)+'</option>').join('')+'</select>';
      const quantityLocked=receiptQuantityLocked(saved);
      const method=row.supplierId?'<select data-allocation-field="mode" '+(locked||quantityLocked?'disabled':'')+' aria-label="Supplier '+(index+1)+' costing mode"><option value="NORMAL" '+(row.mode!=='FOC'?'selected':'')+'>Standard</option><option value="FOC" '+(row.mode==='FOC'?'selected':'')+'>FOC</option></select>':'<span class="allocation-waiting-label">WAITING</span>';
      const clean=saved&&!changed(row,saved),ready=['SUPPLIER_DELIVER','SELF_COLLECT'].includes(row.transportMode)&&Number.isFinite(calculation(row).averageCostCtn)&&calculation(row).averageCostCtn>0;

      const save=row.supplierId?'<button type="button" class="allocation-save'+(!clean&&ready?' needs-save':'')+'" data-allocation-save="'+esc(row.key)+'" '+(locked||!ready||clean||row.status==='saved'?'disabled':'')+' '+(clean||row.status==='saved'?'hidden':'')+'>Save Source</button>':'';

      const transportPrompt=['SUPPLIER_DELIVER','SELF_COLLECT'].includes(row.transportMode)?'':'<option value="" selected disabled hidden>Select Transport</option>';
      const transport=row.supplierId?'<select class="'+(!row.transportMode||!saved?.procurement?.revision?'allocation-required':'')+'" data-allocation-field="transportMode" aria-label="Supplier '+(index+1)+' Transport" required '+(locked?'disabled':'')+'>'+transportPrompt+'<option value="SUPPLIER_DELIVER" '+(row.transportMode==='SUPPLIER_DELIVER'?'selected':'')+'>Supplier Deliver</option><option value="SELF_COLLECT" '+(row.transportMode==='SELF_COLLECT'?'selected':'')+'>Self Collect</option></select>':'';
      const purpose=!saved&&row.supplierId?'<select class="allocation-purpose '+(!row.supplyPurpose&&rootTask().supplyAllocation?.gap>0?'allocation-required':'')+'" data-allocation-field="supplyPurpose" aria-label="Supply purpose" '+(locked?'disabled':'')+'><option value="">'+(rootTask().supplyAllocation?.gap>0?'Supply purpose':'Customer order')+'</option><option value="REPLACE_GAP" '+(row.supplyPurpose==='REPLACE_GAP'?'selected':'')+'>Replace gap</option><option value="STOCK" '+(row.supplyPurpose==='STOCK'?'selected':'')+'>Additional stock</option></select>':'';
      const quantity='<div class="allocation-number"><input type="text" inputmode="numeric" data-allocation-field="qty" value="'+esc(row.qty)+'" '+(locked?'disabled':'')+' '+(!row.supplierId||row.mode==='FOC'||receiptQuantityLocked(saved)?'readonly':'')+' aria-label="Supplier '+(index+1)+' quantity"></div>';
      const revisionCount=saved?.procurement?.amendmentCount;
      const referenceAction=saved?.po?'<button type="button" class="allocation-hand allocation-pencil" data-allocation-amend="'+esc(row.key)+'" '+(state.running||state.current||api.savePending()||sourceLocked(row)||row.amending?'disabled':'')+' aria-label="Amend P.O."><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16-1 5 5-1L21 7l-4-4Z M14 6l4 4"/></svg>'+(Number.isSafeInteger(revisionCount)&&revisionCount>0?'<b class="allocation-revision-count">'+revisionCount+'</b>':'')+'</button>':'<button type="button" class="allocation-hand" data-allocation-catch="'+esc(row.key)+'" '+(locked?'disabled':'')+' aria-label="Catch Cost reference '+(index+1)+'" aria-description="Refresh reference cost">'+api.handIcon()+'</button>';
      const prices=row.supplierId||row.taskId===state.rootId?priceKeys.map(key=>'<td><div class="allocation-number"><input type="text" inputmode="decimal" data-allocation-field="'+key+'" value="'+esc(row.raw[key]||(['lpPc','lpCtn','disc3'].includes(key)?'0.00':''))+'" '+(locked||!row.supplierId?'disabled':'')+' aria-label="Supplier '+(index+1)+' '+key+'">'+(['disc1','disc2'].includes(key)?'<span>%</span>':'')+'</div></td>').join('')+'<td class="amount"><b data-allocation-net>—</b></td><td class="allocation-catch">'+referenceAction+'</td><td class="amount"><b data-allocation-amount>—</b></td>':'<td colspan="8" class="allocation-waiting-space"></td>';
      const input=(field,value,label)=>'<label>'+label+'<input type="text" inputmode="'+(field==='amount'?'decimal':'numeric')+'" data-allocation-field="'+field+'" value="'+esc(field==='amount'?(value||'0.00'):value)+'" '+(locked||quantityLocked&&['paid','free'].includes(field)?'disabled':'')+'></label>';
      const detail=row.supplierId&&(row.mode==='FOC'||row.moneySource==='TOTAL')?'<tr data-allocation-row="'+esc(row.key)+'" class="allocation-detail"><td></td><td colspan="13"><div class="allocation-detail-fields">'+(row.mode==='FOC'?input('paid',row.paid,'Paid CTN')+'<span>＋</span>'+input('free',row.free,'FOC CTN')+'<span data-allocation-total>= '+esc(row.qty)+' CTN</span>':'')+(row.moneySource==='TOTAL'?input('amount',row.amount,'Actual total MYR'):'')+'</div></td></tr>':'';
      const remove=removableDraft(row,saved)?'<button type="button" class="allocation-hand" data-allocation-remove-draft="'+esc(row.key)+'" '+(locked||state.running||state.current||api.savePending()?'disabled':'')+' aria-label="Remove unsaved supplier '+(index+1)+'" title="Remove unsaved supplier">×</button>':'';
      return '<tr data-allocation-row="'+esc(row.key)+'" class="'+(!row.supplierId?'allocation-waiting':'')+'" '+(row.hidden?'hidden':'')+'><td>'+person+'</td><td>'+supplier+'</td><td>'+method+'</td><td>'+quantity+'</td>'+prices+'<td class="allocation-transport">'+transport+purpose+'</td><td class="allocation-po-cell">'+savedPoLabel(saved)+save+remove+'</td></tr>'+detail;
    }
    function renderRows(){
      document.querySelector('#allocationRows').innerHTML=state.rows.map(rowMarkup).join('');
      const lockedRows=state.rows.filter(row=>workspace().tasks.find(item=>item.id===row.taskId)?.po&&sourceLocked(row));
      document.querySelector('#allocationConfirmations').innerHTML=(lockedRows.length?'<p class="allocation-lock-notice" role="note"><span aria-hidden="true">🔒</span> <strong>Purchase order locked</strong><br>Applies to locked rows only</p>':'')+'<p id="allocationStockNote" hidden></p>';update();renderHistory();
    }
    function renderHistory(){
      const target=document.querySelector('#allocationHistory');if(!target)return;
      const unique=new Map(),transports=new Map();
      for(const task of workspace().tasks.filter(task=>task.id===state.rootId||task.customerDemandTaskId===state.rootId))for(const event of task.history||[]){
        if(event.result!=='SAVED'||!['PURCHASE_PLAN_SAVED','PURCHASE_PRICE_SAVED','PURCHASE_PO_ASSIGNED'].includes(event.action))continue;
        const before=event.commercialBefore,after=event.commercialAfter,lines=[];
        if(before&&!before.poNumber&&event.amendment!==true){if(event.planTransportMode)transports.set(task.id,event.planTransportMode);continue;}
        if(event.planTransportMode){const previous=transports.get(task.id);if(previous&&previous!==event.planTransportMode)lines.push('Transport '+(previous==='SELF_COLLECT'?'Self Collect':'Supplier Deliver')+' → '+(event.planTransportMode==='SELF_COLLECT'?'Self Collect':'Supplier Deliver'));transports.set(task.id,event.planTransportMode);}
        if(before&&after&&event.commercialChanged){
          if(before.quantity!==after.quantity)lines.push('Qty '+before.quantity+' → '+after.quantity+' CTN');
          if(before.amountCents!==after.amountCents)lines.push('Amount MYR '+money(before.amountCents/100)+' → '+money(after.amountCents/100));
          const oldPrices=before.costing?.prices||before.prices,newPrices=after.costing?.prices||after.prices;
          for(const key of priceKeys)if(oldPrices?.[key]!==newPrices?.[key])lines.push(key+' '+displayPrice(oldPrices?.[key],key)+' → '+displayPrice(newPrices?.[key],key));
        }else if(event.action==='PURCHASE_PLAN_SAVED'&&Number.isSafeInteger(event.changes?.before)&&event.changes.before!==event.changes.after)lines.push('Qty '+event.changes.before+' → '+event.changes.after+' CTN');
        if(!lines.length)continue;
        const key=JSON.stringify([task.id,event.requestId||event.time,before,after]);if(!unique.has(key))unique.set(key,{task,event,lines});
      }
      const entries=[...unique.values()].sort((a,b)=>String(b.event.time).localeCompare(String(a.event.time)));
      target.innerHTML=entries.length?'<details><summary>PO Changes · '+entries.length+'</summary><ol>'+entries.map(({task,event,lines})=>{const supplier=workspace().suppliers.find(item=>item.id===task.supplierId);return '<li><span>'+esc(api.shortTime?.(event.time)||event.time||'—')+' · '+esc(event.actor||'—')+'</span><b>'+esc(supplier?.shortName||supplier?.name||task.supplierId)+' · '+esc(event.commercialAfter?.poNumber||task.po||'—')+'</b><span>'+esc(lines.join(' · '))+'</span></li>';}).join('')+'</ol></details>':'';
    }
    function update(){
      const root=rootTask();
      const planned=state.rows.reduce((sum,row)=>sum+(row.supplierId||row.taskId?Number(row.qty)||0:0),0);
      document.querySelectorAll('.allocation-purpose').forEach(select=>{
        select.hidden=!select.value&&!root.supplyAllocation?.gap&&(!state.batchId||planned<=root.ord);
      });
      if(!state||!document.querySelector('#allocationRows'))return;
      let assigned=0,amount=0,known=true;
      for(const row of state.rows){
        const element=document.querySelector('[data-allocation-row="'+row.key+'"]');if(!element)continue;
        const totalLabel=document.querySelector('[data-allocation-row="'+row.key+'"] [data-allocation-total]');if(totalLabel)totalLabel.textContent='= '+row.qty+' CTN';
        const quantity=Number(row.qty),calc=calculation(row),cost=calc.averageCostCtn;
        const netLabel=element.querySelector('[data-allocation-net]');if(netLabel)netLabel.textContent=money(cost);
        const amountLabel=element.querySelector('[data-allocation-amount]');if(amountLabel)amountLabel.textContent=money(Number.isFinite(cost)?calc.amountCents/100:null);
        const saveControl=element.querySelector('[data-allocation-save]');if(saveControl){const saved=workspace().tasks.find(item=>item.id===row.taskId),clean=saved&&!changed(row,saved),ready=['SUPPLIER_DELIVER','SELF_COLLECT'].includes(row.transportMode)&&Number.isFinite(cost)&&cost>0;saveControl.hidden=Boolean(clean||row.status==='saved');saveControl.disabled=state.running||!ready||rowLocked(row)||saveControl.hidden;saveControl.className='allocation-save'+(!clean&&ready?' needs-save':'');}
        if(row.supplierId){assigned+=Number.isSafeInteger(quantity)?quantity:0;if(Number.isFinite(cost))amount+=calc.amountCents/100;else known=false;}
        const qtyField=element.querySelector('[data-allocation-field="qty"]');if(row.auto&&qtyField&&document.activeElement!==qtyField)qtyField.value=row.qty;
        element.hidden=Boolean(row.hidden);
      }
      paintReferences();
      for(const row of state.rows){const extra=document.querySelector('[data-allocation-extra="'+row.key+'"]');if(extra)extra.hidden=assigned<=rootTask().ord;}
      const reasonRow=document.querySelector('.allocation-reason');if(reasonRow)reasonRow.hidden=!needsReason(state,workspace())&&!state.reason;
      const excess=ordinarySurplus(state,rootTask());
      const reasonLabel=document.querySelector('#allocationReasonLabel');if(reasonLabel)reasonLabel.textContent=excess?'Surplus reason *':needsReason(state,workspace())?'Reason *':'Reason (optional)';
      const reasonInput=document.querySelector('#allocationReason');if(reasonInput)reasonInput.className=needsReason(state,workspace())&&!state.reason.trim()?'allocation-required':'';
      const stockNote=document.querySelector('#allocationStockNote');if(stockNote){stockNote.hidden=assigned<=rootTask().ord;stockNote.textContent=excess?'Customer order '+rootTask().ord+' CTN · Surplus '+excess+' CTN · Available as stock after receipt':'Draft exceeds customer demand by '+Math.max(0,assigned-rootTask().ord)+' CTN · Check the supply purpose. Stock is available after receipt.';}
      const batch=batchTask(),batchAdded=state.batchId?state.rows.filter(row=>!row.taskId&&row.supplierId).reduce((sum,row)=>sum+(Number(row.qty)||0),0):0;
      const savedTotal=state.rows.reduce((sum,row)=>sum+(workspace().tasks.find(item=>item.id===row.taskId)?.procurement?.totalCtn||0),0);
      const customerAssigned=state.rows.filter(row=>row.supplierId&&row.supplyPurpose!=='STOCK').reduce((sum,row)=>sum+(Number(row.qty)||0),0);
      const confirmedOpening=openingClaim(root,workspace(),state.batchId);
      document.querySelector('#allocationSummary').innerHTML=(state.batchId?'<span>Batch draft · To purchase <b>'+pendingBatch()+' CTN</b> · New coverage <b>'+batchAdded+' CTN</b> · To arrange <b>'+Math.max(0,pendingBatch()-batchAdded)+' CTN</b></span>':'<span>Saved <b>'+savedTotal+' CTN</b>'+(assigned!==savedTotal?' · Planned <b>'+assigned+' CTN</b>':'')+(confirmedOpening?' · From stock <b>'+confirmedOpening+' CTN</b>':'')+' · To arrange <b>'+Math.max(0,root.ord-confirmedOpening-customerAssigned)+' CTN</b></span>')+'<span class="allocation-summary-amount">'+(state.batchId?'All sources total':'Plan total')+' MYR <strong>'+esc(known?money(amount):'—')+'</strong></span>';
    }
    function edit(event){
      if(!state||state.running&&!state.allowDraftInput||(state.current||api.savePending())&&!state.allowDraftInput||!api.modal().classList.contains('supplier-allocation-dialog'))return false;
      const field=event.target;
      if(field.id==='allocationReason'){state.reason=field.value;state.dirty=true;api.cache();return true;}
      const rowKey=field.closest?.('[data-allocation-row]')?.dataset.allocationRow;
      const key=rowKey||field.dataset.allocationConfirm||field.dataset.allocationExtraKind||field.dataset.allocationExtraConfirm;
      const row=state.rows.find(item=>item.key===key);if(!row)return false;
      if(state.running&&(row.status==='saved'||row.key===state.current))return true;
      if(rowLocked(row))return true;
      const name=field.dataset.allocationField;if(['qty','paid','free','mode'].includes(name)&&receiptQuantityLocked(workspace().tasks.find(item=>item.id===row.taskId)))return true;if(name)row.pendingReference=null;
      if(name==='supplierId'){const retainInitial=row.taskId===state.rootId&&!row.supplierId&&!workspace().tasks.find(task=>task.id===row.taskId)?.procurement?.revision;row.supplierId=field.value;if(!retainInitial){row.reference=null;row.manual=[];row.edited=[];for(const price of priceKeys){row.raw[price]=price.startsWith('disc')?'0.00':'';row.originalRaw[price]=row.raw[price];row.originalPrices[price]=price.startsWith('disc')?0:null;}}row.mode='NORMAL';row.moneySource='PRICES';row.free='0';row.amount='';}
      else if(name==='supplyPurpose')row.supplyPurpose=field.value;
      else if(name==='transportMode')row.transportMode=field.value;
      else if(name==='qty'){row.qty=field.value;row.auto=false;}
      else if(name==='mode'){if(field.value==='NORMAL'&&row.mode==='FOC'&&!api.confirm('Change all '+row.qty+' CTN to paid stock?')){field.value=row.mode;return true;}row.mode=field.value;row.paid=row.qty;row.free='0';row.auto=false;}
      else if(name==='moneySource'){row.moneySource=field.value;if(row.moneySource==='TOTAL'&&row.amount===''){const computed=calculation({...row,moneySource:'PRICES'});row.amount=Number.isFinite(computed.amountCents)?(computed.amountCents/100).toFixed(2):'';}}
      else if(name==='paid'||name==='free'){row[name]=field.value;row.qty=String(Number(row.paid)+Number(row.free));row.auto=false;}
      else if(name==='amount')row.amount=field.value;
      else if(priceKeys.includes(name)){row.raw[name]=field.value;row.edited=row.edited||[];if(!row.manual.includes(name))row.manual.push(name);if(!row.edited.includes(name))row.edited.push(name);if(['lpPc','lpCtn'].includes(name)){const ea=rootTask().ea,paired=name==='lpPc'?'lpCtn':'lpPc';if(ea>0){const precise=name==='lpPc'?Number(field.value)*ea:Number(field.value)/ea;row.raw[paired]=displayPrice(precise,paired);row.originalRaw[paired]=row.raw[paired];row.originalPrices[paired]=precise;row.manual.push(paired);row.edited.push(paired);const pairedField=document.querySelector('[data-allocation-row="'+row.key+'"] [data-allocation-field="'+paired+'"]');if(pairedField)pairedField.value=Number(row.raw[paired]).toFixed(2);}}}
      else if(field.dataset.allocationExtraKind)row.extraKind=field.value;
      row.status='draft';state.dirty=true;const count=state.rows.length;remainingRow();if(['supplierId','mode','moneySource','transportMode','supplyPurpose'].includes(name)){renderRows();api.cache();return true;}if(state.rows.length!==count){document.querySelector('#allocationRows').insertAdjacentHTML('beforeend',rowMarkup(state.rows.at(-1),state.rows.length-1));}const totalField=document.querySelector('[data-allocation-row="'+row.key+'"] [data-allocation-field="qty"]');if(row.mode==='FOC'&&totalField)totalField.value=row.qty;update();api.cache();return true;
    }
    function format(event){
      const field=event.target,name=field.dataset?.allocationField,key=field.closest?.('[data-allocation-row]')?.dataset.allocationRow,row=state?.rows.find(item=>item.key===key);
      if(!row||rowLocked(row)||state.running||state.current||api.savePending())return;
      if(name==='amount'){const raw=field.value.trim();if(!raw){row.amount='';field.value='0.00';}else if(/^\d{1,10}(\.\d{1,2})?$/.test(raw)){field.value=Number(raw).toFixed(2);if(row.amount!=='')row.amount=field.value;}api.cache();return;}
      if(!priceKeys.includes(name)||!field.value.trim())return;
      const value=values(row)[name];if(!Number.isFinite(value))return;
      const formatted=displayPrice(value,name);row.raw[name]=formatted;row.originalRaw[name]=formatted;row.originalPrices[name]=value;field.value=formatted;api.cache();
    }
    function keyDown(event){
      const field=event.target,name=field.dataset?.allocationField;
      if(!state||!name||field.tagName!=='INPUT'||event.isComposing||event.ctrlKey||event.metaKey||event.altKey||!['Enter','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;
      const fields=[...document.querySelectorAll('#allocationRows input[data-allocation-field]')].filter(input=>!input.disabled&&!input.readOnly&&input.getClientRects().length),index=fields.indexOf(field);if(index<0)return;
      const vertical=['ArrowUp','ArrowDown'].includes(event.key),direction=event.key==='ArrowUp'||event.key==='ArrowLeft'||event.key==='Enter'&&event.shiftKey?-1:1;
      const candidates=vertical?fields.filter(input=>input.dataset.allocationField===name):fields,target=candidates[candidates.indexOf(field)+direction];
      event.preventDefault();if(target){target.focus();target.select();}
    }
    function closeSavedSplit(taskId){
      const modal=api.modal();
      if(!modal.open||!modal.classList.contains('supplier-allocation-dialog'))return;
      if(taskId)api.returnToSource?.(taskId);
      modal.close();
    }
    function next(){
      if(!state?.running||state.current||api.savePending())return;
      if(state.rows.some(row=>(!state.saveKey||row.key===state.saveKey)&&row.supplierId&&row.status!=='saved'&&changed(row,workspace().tasks.find(task=>task.id===row.taskId))&&rowLocked(row))){pause('The P.O. is read-only. Use the pencil to amend it if Finance permits.');return;}
      const submitting=submissionState(state,workspace(),state.saveKey),problem=validate(submitting,workspace());if(problem){pause(problem);return;}
      if(submitting.rows.some(row=>row.status!=='saved'&&row.taskId&&changed(row,workspace().tasks.find(item=>item.id===row.taskId))&&api.financeLocked?.(row.taskId))){pause('This P.O. has been sent to Finance. Withdraw it or request a return.');return;}
      const candidates=state.rows.filter(row=>(!state.saveKey||row.key===state.saveKey)&&row.supplierId&&row.status!=='saved').filter(row=>!row.taskId||changed(row,workspace().tasks.find(item=>item.id===row.taskId)));
      // Decreases first make room for increases and new supplier sources without inventing extra stock.
      candidates.sort((a,b)=>{const rank=row=>!row.taskId?2:Number(row.qty)<(workspace().tasks.find(s=>s.id===row.taskId)?.procurement?.totalCtn||0)?0:1;return rank(a)-rank(b);});
      const row=candidates[0];if(!row){const closeAfterSave=!state.saveKey;state.running=false;state.dirty=state.rows.some(item=>item.supplierId&&(!item.taskId||changed(item,workspace().tasks.find(saved=>saved.id===item.taskId))));state.issue=state.dirty?'Source saved · other drafts retained':'Saved'+(rootTask().ord>state.rows.filter(row=>row.supplierId).reduce((sum,row)=>sum+Number(row.qty),0)?' · partial coverage':'');state.saveKey=null;state.issueTone='complete';state.reopen=false;api.cache();if(closeAfterSave)closeSavedSplit(confirmedSourceId);else if(api.modal().classList.contains('supplier-allocation-dialog'))render();api.status(state.issue);return;}
      const root=rootTask(),rootDraft=state.rows.find(item=>item.taskId===state.rootId),initializeRoot=!row.taskId&&!root.procurement?.revision&&!root.procurement?.totalCtn&&!root.po&&!root.archived&&!root.salesInvoiceLocked&&!root.salesInvoiceNumber&&!root.warehouse&&!(root.inc>0)&&!api.financeLocked?.(root.id)&&!workspace().tasks.some(item=>item.customerDemandTaskId===root.id)&&rootDraft?.version===root.editVersion;
      if(!row.taskId&&!root.procurement?.totalCtn&&!initializeRoot){pause('The first source changed or is locked. Your draft is retained. Review before saving.');return;}
      const saved=workspace().tasks.find(item=>item.id===row.taskId)||(initializeRoot?root:null),taskId=row.taskId||(initializeRoot?root.id:null),input=taskId?{taskId,version:initializeRoot?root.editVersion:row.version,planRevision:saved.procurement?.revision||'',totalCtn:Number(row.qty),reason:state.reason||(saved?.po&&row.amending?'PO amendment':''),extraKind:row.extraKind,supplierId:row.supplierId,prices:values(row),draftPlan:!saved.po}:{parentTaskId:state.rootId,version:workspace().sourcesVersion,supplierId:row.supplierId,poNumber:'',draftPlan:true,quantity:Number(row.qty),prices:values(row),reason:state.reason};
      input.costing=calculation(row);input.transportMode=row.transportMode;if(!taskId&&row.supplyPurpose)input.supplyPurpose=row.supplyPurpose;
      if(state.batchId){input.shipmentBatchId=state.batchId;input.shipmentBatchVersion=state.batchVersion;}
      state.allowDraftInput=Boolean(state.saveKey);state.current=row.key;state.issue='Saving '+(state.rows.indexOf(row)+1)+'…';api.cache();if(api.modal().open&&api.modal().classList.contains('supplier-allocation-dialog'))render();api.mutate('PURCHASE_SAVE_REQUEST',{operation:taskId?'PLAN':'ADD_SOURCE',input,allocationRowKey:row.key,allocationRootId:state.rootId,...(initializeRoot?{allocationInitializeRoot:true}:{})});
    }
    function pause(message){state.issueTone='problem';state.running=false;state.current=null;state.issue=message;state.reopen=true;api.cache();if(api.modal().classList.contains('supplier-allocation-dialog'))render();api.status(message,true);}
    function receipt(completed,result){
      if(!state||completed?.allocationRootId!==state.rootId||completed.allocationRowKey!==state.current)return false;
      const row=state.rows.find(item=>item.key===state.current);
      if(!row)return false;
      if(completed.allocationInitializeRoot){for(const other of state.rows.filter(item=>item!==row&&item.taskId===state.rootId)){other.taskId=null;other.version=null;}row.taskId=state.rootId;}
      if(!row.taskId){if(!result?.sourceTaskId){state.running=false;state.issue='The source was saved without a source number. Review the latest data before continuing.';api.cache();return true;}else row.taskId=result.sourceTaskId;}
      confirmedSourceId=row.taskId;
      row.status='saved';row.amending=false;row.auto=false;state.current=null;state.dirty=true;
      state.allowDraftInput=Boolean(state.saveKey);state.issueTone='complete';state.issue='Source saved · Checking the latest data. You can browse or edit other drafts.';
      if(!api.atOrigin()){state.running=false;state.reopen=false;state.issue='This source is confirmed. Other drafts are retained for review when you return.';}
      if(api.modal().open&&api.modal().classList.contains('supplier-allocation-dialog')){
        const issue=document.querySelector('#allocationIssue');if(issue){issue.textContent=state.issue;issue.className='allocation-issue complete';}
        const savedButton=document.querySelector('[data-allocation-row="'+row.key+'"] [data-allocation-save]');if(savedButton){savedButton.hidden=true;savedButton.disabled=true;}
      }
      api.status(state.issue);
      if(state.allowDraftInput&&api.modal().open&&api.modal().classList.contains('supplier-allocation-dialog'))renderRows();
      api.cache();return true;
    }
    function receivedWorkspace(){
      if(!state||state.company!==workspace()?.company)return;
      for(const row of state.rows.filter(row=>row.status==='saved')){const saved=workspace().tasks.find(task=>task.id===row.taskId);if(!saved){pause('The saved source could not be reloaded. Review before submitting anything else.');return;}if(changed(row,saved)){pause('The latest saved values differ from this submission. Your draft is retained for review.');return;}row.version=saved.editVersion;}
      if(state.batchId&&!state.current)state.batchVersion=rootTask().batchAllocationVersion;
      const savedSource=state.saveKey&&!state.current&&state.rows.find(row=>row.key===state.saveKey&&row.status==='saved');
      if(savedSource){
        const returnToRow=state.running&&state.reopen;
        state.running=false;state.saveKey=null;
        state.dirty=state.rows.some(row=>row.supplierId&&(!row.taskId||changed(row,workspace().tasks.find(saved=>saved.id===row.taskId))));
        state.issue=state.dirty?'Source saved · other drafts retained':'Source saved';
        state.issueTone='complete';remainingRow();api.cache();
        if(returnToRow&&!state.dirty){closeSavedSplit(savedSource.taskId);api.status(state.issue);}
        else if(state.reopen&&api.modal().open&&api.modal().classList.contains('supplier-allocation-dialog'))render();
        state.reopen=false;return;
      }
      if(state.running){next();return;}
      if(state.reopen&&!api.savePending()){state.reopen=false;if(api.modal().classList.contains('supplier-allocation-dialog'))render();}
    }
    function rejected(current,message,definite){if(state&&current?.allocationRootId===state.rootId){state.running=false;state.allowDraftInput=false;state.issueTone=definite?'problem':'pending';state.issue=message;state.reopen=true;if(definite)state.current=null;api.cache();if(definite&&api.modal().classList.contains('supplier-allocation-dialog'))render();}}
    const referenceContext=row=>JSON.stringify([row.supplierId,row.raw,row.version,row.mode,row.moneySource,row.qty,row.paid,row.free,row.amount]);
    function paintReferences(){
      if(!state||!api.modal().open||!api.modal().classList.contains('supplier-allocation-dialog'))return;
      for(const row of state.rows){if(workspace().tasks.find(item=>item.id===row.taskId)?.po)continue;const button=document.querySelector('[data-allocation-catch="'+row.key+'"]');if(!button)continue;const done=caughtRows.has(row.key),loading=referenceRequest?.session===referenceSession&&referenceRequest.key===row.key;
        button.disabled=state.running||Boolean(state.current)||api.savePending()||rowLocked(row)||!row.supplierId||Boolean(referenceRequest)||done;
        button.className='allocation-hand'+(loading?' loading':done?' complete':'');button.ariaDescription=loading?'Refreshing cost…':done?'Cost updated in the calculator':'Catch Cost';button.setAttribute?.('aria-busy',loading?'true':'false');
        button.innerHTML=loading?'<span class="allocation-cost-spinner" aria-hidden="true"></span>':done?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10v11H3V10zM7 10l5-7c1-1 3 0 3 2l-1 5h5a2 2 0 0 1 2 2l-2 7a3 3 0 0 1-3 2H7"/></svg>':api.handIcon();
      }
    }
    function reference(key){
      const row=state?.rows.find(item=>item.key===key);if(!row||state.running||state.current||api.savePending()||referenceRequest||caughtRows.has(key)||rowLocked(row)||workspace().tasks.find(item=>item.id===row.taskId)?.po||!row.supplierId||!api.modal().open)return;
      const context=state,session=referenceSession,manual=referenceContext(row),before=calculation(row).averageCostCtn,request={key,session};referenceRequest=request;state.issueTone='pending';state.issue='Refreshing cost. Please wait.…';
      const showIssue=()=>{const node=document.querySelector('#allocationIssue');if(node){node.className='allocation-issue '+state.issueTone;node.textContent=state.issue;}api.status(state.issue,state.issueTone==='problem');};
      showIssue();paintReferences();
      const active=()=>state===context&&referenceSession===session&&api.modal().open&&api.modal().classList.contains('supplier-allocation-dialog');
      Promise.resolve().then(()=>api.read('PURCHASE_REFERENCE_REQUEST',{taskId:context.rootId})).then(result=>{
        if(!active())return;
        const saved=workspace().tasks.find(item=>item.id===row.taskId);
        if(result.company!==context.company||result.taskId!==context.rootId||referenceContext(row)!==manual||state.running||state.current||api.savePending()||rowLocked(row)||saved&&saved.editVersion!==row.version){state.issueTone='pending';state.issue='The values or purchase status changed. Refresh the cost again.';showIssue();return;}
        if(!result.prices||priceKeys.some(name=>!Number.isFinite(result.prices[name])||result.prices[name]<0)||result.prices.disc1>1||result.prices.disc2>1||!(net(result.prices)>0))throw Error('The reference cost is incomplete or zero');
        row.pendingReference={prices:result.prices,at:result.capturedAt,source:'POINTBASE',context:manual};
        applyReference(row);caughtRows.add(key);state.issueTone='complete';state.issue='Cost updated in the calculator · Before Net Cost RM '+money(before)+' → After RM '+money(calculation(row).averageCostCtn);showIssue();paintReferences();api.cache();
      }).catch(error=>{if(active()){state.issueTone='problem';state.issue='Could not refresh cost: '+error.message+'. Your input is retained. Try again.';showIssue();}}).finally(()=>{if(referenceRequest===request){referenceRequest=null;paintReferences();}});
    }
    const historyDate = new Intl.DateTimeFormat('en-MY', {
      timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: 'short', year: '2-digit'
    });
    const dateOrDash = value => Number.isFinite(Date.parse(value)) ? historyDate.format(new Date(value)) : '—';
    const amountOrDash = value => Number.isFinite(value) ? money(value) : '—';
    const percentOrDash = value => Number.isFinite(value) ? money(value * 100) + '%' : '—';

    function historyRow(entry) {
      const customer = entry.customers?.map(row => '<div>'+esc(row.customerName)+'<small>'+[
        row.soldCtn > 0 ? 'Sold 已售' : '', row.allocatedCtn > 0 ? 'Allocated 已分配' : ''
      ].filter(Boolean).join(' · ')+'</small></div>').join('') || '<span class="history-muted">—</span>';
      const quantity = Number.isSafeInteger(entry.boughtCtn) ? esc(entry.boughtCtn) : '—';
      const foc = entry.freeCtn > 0 && Number.isSafeInteger(entry.paidCtn) && Number.isSafeInteger(entry.freeCtn)
        ? '<small>'+entry.paidCtn+' paid + '+entry.freeCtn+' FOC</small>' : '';
      const values = [esc(dateOrDash(entry.purchaseDate)), esc(entry.purchaseOrderNo), esc(entry.supplierName || entry.supplierId),
        customer, quantity+foc, esc(amountOrDash(entry.listPriceCtn)), esc(percentOrDash(entry.disc1)),
        esc(percentOrDash(entry.disc2)), esc(amountOrDash(entry.disc3)), esc(amountOrDash(entry.netCostCtn))];
      const labels = ['P.O. date','Our P.O.','Supplier','Customer','Qty CTN','List Price','Disc 1','Disc 2','Disc 3','Net'];
      return '<tr>'+values.map((value,index)=>'<td data-label="'+labels[index]+'"'+
        (index >= 4 ? ' class="history-number'+(index===4?' history-qty':index===9?' history-net':'')+'"' : '')+'>'+value+'</td>').join('')+'</tr>';
    }

    function drawHistoryTrend(svg, entries) {
      const width=svg.clientWidth;
      if(!width)return;
      const points=entries.map(entry=>({at:Date.parse(entry.purchaseDate),price:entry.netCostCtn}))
        .filter(row=>Number.isFinite(row.at)&&Number.isFinite(row.price)).reverse();
      svg.replaceChildren();
      if(!points.length)return;
      const prices=points.map(row=>row.price), top=9, bottom=100, right=width-20, left=64;
      const low=Math.max(0,Math.floor(Math.min(...prices)-.01)), high=Math.max(low+1,Math.ceil(Math.max(...prices)+.01));
      const start=points[0].at,end=points.at(-1).at;
      const x=at=>end===start?(left+right)/2:left+(right-left)*(at-start)/(end-start);
      const y=price=>bottom-(bottom-top)*(price-low)/(high-low);
      svg.setAttribute('viewBox','0 0 '+width+' 125');
      function mark(tag,attrs,text) {
        const element=document.createElementNS('http://www.w3.org/2000/svg',tag);
        Object.entries(attrs).forEach(([key,value])=>element.setAttribute(key,value));
        if(text)element.textContent=text;
        svg.append(element);
        return element;
      }
      for(const level of [low,(low+high)/2,high]){
        mark('line',{x1:left,x2:right,y1:y(level),y2:y(level),class:'history-guide'});
        mark('text',{x:left-6,y:y(level)+4,'text-anchor':'end'},money(level));
      }
      if(points.length>1)mark('polyline',{points:points.map(row=>x(row.at)+','+y(row.price)).join(' ')});
      points.forEach(row=>{
        const dot=mark('circle',{cx:x(row.at),cy:y(row.price),r:4});
        const label=document.createElementNS('http://www.w3.org/2000/svg','title');
        label.textContent=dateOrDash(new Date(row.at).toISOString())+' · MYR '+money(row.price)+'/CTN';
        dot.append(label);
      });
      mark('text',{x:x(start),y:121,'text-anchor':start===end?'middle':'start'},historyDate.format(start));
      if(end!==start)mark('text',{x:x(end),y:121,'text-anchor':'end'},historyDate.format(end));
    }

    async function showPaidHistory(trigger, root, context) {
      if (state !== context || closePaidHistory) return;
      const dialog=api.modal(), content=trigger.closest('#dialogContent'), scrollTop=dialog.scrollTop;
      const split=[...content.children].filter(element=>!element.hidden);
      const panel=document.createElement('section'), events=new AbortController();
      panel.className='paid-history-panel';
      panel.setAttribute('aria-labelledby','paidPurchaseHistoryTitle');
      panel.innerHTML='<div class="paid-history-heading"><div><h2 id="paidPurchaseHistoryTitle">Purchase Price History 采购价历史</h2><p><strong>'+esc(root.name)+
        '</strong> · '+esc(root.packing)+'</p></div><button type="button" class="btn" data-paid-history-back>Back to Split 返回分单</button></div>'+
        '<div class="paid-history-tools"><span>Last 10 · 12 months 近一年最近十笔</span><select aria-label="Supplier 供应商" hidden>'+
        '<option value="">All suppliers 全部供应商</option></select></div><p role="status" data-paid-history-result>Loading paid purchase history…</p>'+
        '<table class="paid-history-table" hidden><thead><tr>'+['P.O. Date','Our P.O.','Supplier','Customer','Qty CTN','List Price',
          'Disc 1','Disc 2','Disc 3','Net MYR/CTN'].map((label,index)=>'<th scope="col"'+(index>=4?' class="history-number"':'')+'>'+label+'</th>').join('')+
        '</tr></thead><tbody></tbody></table><section class="paid-history-trend" hidden><div><h3>Net Price Trend 净箱价走势 · MYR/CTN</h3>'+
        '<output></output></div><svg role="img" aria-label="Net purchase cost by P.O. date"></svg></section>';
      const back=panel.querySelector('[data-paid-history-back]'), result=panel.querySelector('[data-paid-history-result]');
      const select=panel.querySelector('select'),table=panel.querySelector('table'),trend=panel.querySelector('.paid-history-trend');
      const svg=trend.querySelector('svg');
      let visible=[];
      const resize=new ResizeObserver(()=>drawHistoryTrend(svg,visible));
      closePaidHistory=(restoreFocus=true)=>{
        events.abort();resize.disconnect();panel.remove();split.forEach(element=>{element.hidden=false;});
        content.classList.remove('paid-history-open');closePaidHistory=null;
        if(restoreFocus&&dialog.open&&trigger.isConnected){dialog.scrollTop=scrollTop;trigger.focus({preventScroll:true});}
      };
      split.forEach(element=>{element.hidden=true;});
      content.classList.add('paid-history-open');content.append(panel);dialog.scrollTop=0;back.focus();resize.observe(svg);
      back.onclick=()=>closePaidHistory();
      dialog.addEventListener('cancel',event=>{event.preventDefault();closePaidHistory();},{signal:events.signal});
      dialog.addEventListener('close',()=>{if(!dialog.open)closePaidHistory(false);},{signal:events.signal});
      try {
        const reply = await api.read('PURCHASE_PAID_HISTORY_REQUEST', { taskId: context.rootId });
        if (events.signal.aborted || state !== context || !panel.isConnected) return;
        if (reply.company !== context.company || reply.taskId !== context.rootId || !Array.isArray(reply.entries)) throw Error();
        const sortTime=entry=>Number.isFinite(Date.parse(entry.purchaseDate))?Date.parse(entry.purchaseDate):Date.parse(entry.lockedAt);
        const entries = reply.entries.slice().sort((a,b)=>sortTime(b)-sortTime(a));
        const bySupplier = new Map(entries.map(entry => [entry.supplierId, entry.supplierName || entry.supplierId]));
        const draftSuppliers=[...new Set(context.rows.filter(row=>!row.taskId&&row.supplierId).map(row=>row.supplierId))];
        const selected=draftSuppliers.length===1?draftSuppliers:[...new Set(context.rows.map(row=>row.supplierId).filter(Boolean))];
        if(entries.length&&selected.length===1&&!bySupplier.has(selected[0])){
          const supplier=workspace().suppliers.find(row=>row.id===selected[0]);
          if(supplier)bySupplier.set(supplier.id,supplier.name);
        }
        for (const [id, name] of bySupplier) {
          select.add(new Option(name,id));
        }
        if(selected.length===1&&bySupplier.has(selected[0]))select.value=selected[0];
        function renderEntries() {
          visible=entries.filter(entry=>!select.value||entry.supplierId===select.value).slice(0,10);
          table.hidden=!visible.length;result.hidden=Boolean(visible.length);
          result.textContent=select.value?'No paid history for this supplier.':'No paid purchase history in the last 12 months.';
          table.tBodies[0].innerHTML=visible.map(historyRow).join('');
          const dated=visible.filter(entry=>Number.isFinite(Date.parse(entry.purchaseDate)));
          trend.hidden=!dated.length;
          const change=dated.length>1?Math.round((dated[0].netCostCtn-dated[1].netCostCtn)*100)/100:null;
          trend.querySelector('output').textContent=change===null?'':(change>0?'↑ +':change<0?'↓ −':'')+money(Math.abs(change))+' vs previous 较上一笔';
          if(dated.length)drawHistoryTrend(svg,visible);
        }
        select.hidden=bySupplier.size===0;
        select.onchange = renderEntries;
        renderEntries();
      } catch {
        if (panel.isConnected) result.textContent = 'History unavailable. Return to Split and reopen to retry.';
      }
    }

    function applyReference(row){const ref=row.pendingReference;if(!ref||ref.context!==referenceContext(row)||rowLocked(row))return;for(const name of priceKeys){row.raw[name]=displayPrice(ref.prices[name],name);row.originalRaw[name]=row.raw[name];row.originalPrices[name]=ref.prices[name];}row.moneySource='PRICES';row.reference={at:ref.at,source:ref.source};row.pendingReference=null;row.manual=[];row.edited=[];row.status='draft';state.dirty=true;api.cache();if(api.modal().classList.contains('supplier-allocation-dialog'))renderRows();}
    function click(control){
      if(control.dataset.allocationRemoveDraft){
        if(!state||state.running||state.current||api.savePending())return true;
        const index=state.rows.findIndex(item=>item.key===control.dataset.allocationRemoveDraft),row=state.rows[index];
        if(!row)return true;
        const saved=workspace().tasks.find(item=>item.id===row.taskId);
        if(!removableDraft(row,saved))return true;
        if(referenceRequest?.key===row.key){referenceSession={};referenceRequest=null;}
        caughtRows.delete(row.key);
        if(row.taskId)state.rows[index]=rowDraft(saved,row.key);
        else state.rows.splice(index,1);
        state.dirty=Boolean(state.reason)||state.rows.some(item=>item.supplierId&&changed(item,workspace().tasks.find(saved=>saved.id===item.taskId)));
        state.issue='Unsaved supplier removed.';state.issueTone='complete';
        remainingRow();render();api.cache();return true;
      }
      if(control.dataset.allocationStop){
        if(state&&!state.dirty&&!state.running&&!api.savePending())api.openSourcing?.(control.dataset.allocationStop);
        return true;
      }
      if(control.dataset.allocationAmend){const row=state?.rows.find(item=>item.key===control.dataset.allocationAmend),saved=workspace().tasks.find(item=>item.id===row?.taskId);if(!row||!saved?.po||state.running||state.current||api.savePending()||sourceLocked(row)||row.amending)return true;if(saved.editVersion!==row.version){pause('The purchase source changed. Your draft is retained. Review the latest values.');return true;}row.amending=true;state.issue='Amending P.O.';state.issueTone='pending';renderRows();api.cache();return true;}

      if(control.dataset.allocationCatch){reference(control.dataset.allocationCatch);return true;}
      if(control.dataset.allocationSave){if(!state||state.running||state.current||api.savePending())return true;const row=state.rows.find(item=>item.key===control.dataset.allocationSave);if(!row?.supplierId)return true;const problem=validate(submissionState(state,workspace(),row.key),workspace());if(problem){state.issueTone='problem';state.issue=problem;document.querySelector('#allocationIssue').className='allocation-issue problem';document.querySelector('#allocationIssue').textContent=problem;return true;}state.saveKey=row.key;confirmedSourceId=null;state.running=true;state.reopen=true;next();return true;}
      if(control.id==='applySupplierAllocation'){if(!state||state.running||state.current||api.savePending())return true;state.saveKey=null;const problem=validate(state,workspace());if(problem){state.issueTone='problem';state.issue=problem;document.querySelector('#allocationIssue').className='allocation-issue problem';document.querySelector('#allocationIssue').textContent=problem;return true;}confirmedSourceId=null;state.running=true;state.reopen=true;next();return true;}
      if(control.id==='discardSupplierAllocation'){if(state&&!state.running&&!api.savePending()&&(!state.dirty||api.confirm('Cancel unsaved supplier allocation? Confirmed sources are retained.'))){state=null;api.cache();api.modal().close();}return true;}
      return false;
    }
    function refreshReceiptLocks(){
      if(!state||!api.modal().open||!api.modal().classList.contains('supplier-allocation-dialog'))return;
      let locked=false;
      for(const row of state.rows){const saved=workspace().tasks.find(item=>item.id===row.taskId);if(!receiptQuantityLocked(saved))continue;locked=true;for(const name of ['qty','paid','free','mode'])document.querySelectorAll('[data-allocation-row="'+row.key+'"] [data-allocation-field="'+name+'"]').forEach(field=>{field.disabled=true;field.title='Saved PO: '+saved.procurement.totalCtn+' CTN · Quantity locked after receipt';});}
      const holder=document.querySelector('#allocationConfirmations');if(locked&&holder&&!holder.querySelector('.receipt-quantity-lock')){const notice=document.createElement('p');notice.className='allocation-lock-notice receipt-quantity-lock';notice.textContent='🔒 Quantity is locked after receipt.';holder.append(notice);}
    }
    function serialize(){const parked=[...parkedDrafts.values()].filter(item=>item.dirty||item.running).map(item=>copy(item));if(state?.dirty||state?.running)return {...copy(state),parkedDrafts:parked};return parked.length?{company:api.company(),parkedDrafts:parked}:null;}
    function restore(saved){
      if(!saved||saved.company!==api.company())return;
      saved=copy(saved);for(const context of [saved,...(saved.parkedDrafts||[])])for(const row of context.rows||[])row.amending=false;
      for(const item of saved.parkedDrafts||[]){if(item.company!==api.company()||!Array.isArray(item.rows)||!item.rootId)continue;const draft=copy(item);draft.running=false;draft.current=null;draft.reopen=true;parkedDrafts.set(draftKey(draft),draft);}
      if(Array.isArray(saved.rows)){state=copy(saved);delete state.parkedDrafts;parkedDrafts.delete(draftKey(state));state.running=false;state.reopen=true;if(!api.savePending())state.current=null;state.issueTone='pending';state.issue='Draft restored. Review and apply it when ready.';}
    }
    return {open,click,edit,format,keyDown,receipt,rejected,receivedWorkspace,refreshReceiptLocks,serialize,restore,sourceDirty:id=>[state,...parkedDrafts.values()].some(context=>context?.dirty&&context.rows.some(row=>row.taskId===id&&changed(row,workspace().tasks.find(saved=>saved.id===id)))),dirty:()=>Boolean(state?.dirty||state?.running||[...parkedDrafts.values()].some(item=>item.dirty||item.running))};
  }
  window.purchaseSupplierAllocation={create,validate,values,net,rowDraft,changed,calculation};
})();
