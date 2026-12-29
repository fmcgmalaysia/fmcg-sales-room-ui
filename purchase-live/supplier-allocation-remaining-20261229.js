/* Supplier planning dialog. Saves use the existing serial PLAN / ADD_SOURCE journal. */
(() => {
  const priceKeys=['lpPc','lpCtn','disc1','disc2','disc3'];
  const displayPrice=(value,key)=>Number.isFinite(value)?(key==='disc1'||key==='disc2'?value*100:value).toFixed(2):'';
  const copy=value=>JSON.parse(JSON.stringify(value));
  const net=prices=>priceKeys.every(key=>Number.isFinite(prices[key]))?prices.lpCtn*(1-prices.disc1)*(1-prices.disc2)-prices.disc3:null;
  function values(row){return Object.fromEntries(priceKeys.map(key=>[key,row.originalRaw?.[key]===row.raw[key]&&Number.isFinite(row.originalPrices?.[key])?row.originalPrices[key]:row.originalRaw?.[key]===row.raw[key]&&!row.edited?.includes(key)?NaN:row.raw[key]===''?NaN:Number(row.raw[key])/(key==='disc1'||key==='disc2'?100:1)]));}
  const focOnly=row=>row.mode==='FOC'&&String(row.paid).trim()!==''&&Number(row.paid)===0&&Number(row.free)>0;
  function calculation(row){
    const paid=row.mode==='FOC'?Number(row.paid):Number(row.qty),free=row.mode==='FOC'?Number(row.free):0,total=paid+free;
    if(focOnly(row))return {schema:1,mode:'FOC',moneySource:'PRICES',paidCtn:0,freeCtn:free,totalCtn:total,prices:Object.fromEntries(priceKeys.map(key=>[key,0])),amountCents:0,averageCostCtn:0,manualFields:[],reference:null};
    const prices=values(row),cost=net(prices),amountCents=row.moneySource==='TOTAL'?Math.round(Number(row.amount)*100):Number.isFinite(cost)?Math.round(cost*paid*100):NaN;
    return {schema:1,mode:row.mode||'NORMAL',moneySource:row.moneySource||'PRICES',paidCtn:paid,freeCtn:free,totalCtn:total,prices,amountCents,averageCostCtn:total?amountCents/100/total:null,manualFields:row.manual,reference:row.reference||null};}
  const basis=value=>JSON.stringify([value.mode,value.moneySource,value.paidCtn,value.freeCtn,priceKeys.map(key=>value.prices?.[key]),value.moneySource==='TOTAL'?value.amountCents:null]);
  function changed(draft,saved){const prices=values(draft),costing=calculation(draft);return !saved?.procurement?.revision||draft.supplierId!==saved.supplierId||(draft.transportMode||'')!==(saved.procurement?.transportMode||'')||Number(draft.qty)!==saved.procurement.totalCtn||(saved.procurement.costing?basis(costing)!==basis(saved.procurement.costing):draft.mode==='FOC'||draft.moneySource==='TOTAL'||priceKeys.some(key=>prices[key]!==saved[key]));}
  function rowDraft(source,key){const costing=source?.procurement?.costing,original=costing?.prices||source||{},raw=Object.fromEntries(priceKeys.map(name=>[name,displayPrice(original[name],name)]));return {key,taskId:source?.id||null,version:source?.editVersion||null,supplierId:source?.supplierId||'',transportMode:source?.procurement?.transportMode||'',qty:String(source?.procurement?.totalCtn??source?.ord??''),mode:costing?.mode||'NORMAL',moneySource:costing?.moneySource||'PRICES',paid:String(costing?.paidCtn??source?.procurement?.totalCtn??source?.ord??''),free:String(costing?.freeCtn??0),amount:costing?.amountCents!==undefined?(costing.amountCents/100).toFixed(2):'',raw,originalRaw:{...raw},originalPrices:Object.fromEntries(priceKeys.map(name=>[name,Number.isFinite(original[name])?original[name]:null])),manual:costing?.manualFields?.slice()||source?.manualCostField?.slice()||[],reference:costing?.reference||null,extraKind:source?.procurement?.extraKind||'',supplyPurpose:source?.supplyPurpose||'',status:'draft'};}
  const receiptQuantityLocked=saved=>Boolean(saved?.warehouse?.hasPhysicalReceipt&&((saved.warehouse.accepted||0)>0||(saved.warehouse.rejected||0)>0||(saved.receiptHistory||[]).some(entry=>entry.received>0||entry.rejected>0)));
  function needsReason(state,workspace){const revisions=state.rows.filter(row=>row.supplierId&&row.status!=='saved'&&changed(row,workspace.tasks.find(item=>item.id===row.taskId)));if(revisions.length&&revisions.every(row=>row.amending&&workspace.tasks.find(item=>item.id===row.taskId)?.po))return false;const parent=workspace.tasks.find(row=>row.id===state.rootId);return state.rows.some(row=>{const saved=workspace.tasks.find(item=>item.id===row.taskId);return row.supplierId&&row.status!=='saved'&&saved&&(saved.procurement?.revision||saved.po)&&changed(row,saved);})||state.rows.filter(row=>row.supplierId).reduce((sum,row)=>sum+(Number(row.qty)||0),0)>(parent?.ord??0);}
  function ordinarySurplus(state,parent){
    if(state.batchId||parent?.supplyAllocation?.gap>0)return 0;
    const planned=state.rows.filter(row=>row.supplierId&&row.supplyPurpose!=='STOCK')
      .reduce((sum,row)=>sum+(Number(row.qty)||0),0);
    return Math.max(0,planned-(parent?.ord||0));
  }
  function openingClaim(parent,workspace,batchId=''){
    const coverage=window.purchaseTaskGrid.stockCoverage(parent,workspace.tasks,workspace.allocations||[],batchId);
    // S3 opening stock is a warehouse lot, not a synthetic task in the Purchase list.
    if(!batchId&&Number.isSafeInteger(parent.stockAllocated)&&parent.stockAllocated>0&&
       parent.stockAllocated===coverage.stock)return coverage.stock;
    return coverage.entries.reduce((sum,entry)=>sum+(workspace.tasks.some(row=>row.id===entry.sourceTaskId&&row.openingLot)?entry.quantity:0),0);
  }
  // Opening stock stays assigned. The daily planner splits a single draft into
  // uncovered customer cartons and expected surplus; receipt owns availability.
  function openingDraftSurplus(state,parent,opening){
    if(state.batchId||!Number.isSafeInteger(opening)||opening<=0||parent.stockAllocated!==opening||
       !Number.isSafeInteger(parent.ord)||opening>=parent.ord||parent.supplyAllocation?.gap>0||
       parent.po||parent.archived||parent.salesInvoiceLocked||parent.salesInvoiceNumber)return 0;
    const planned=state.rows.filter(row=>row.supplierId);
    if(planned.length!==1)return 0;
    const row=planned[0],qty=Number(row.qty);
    if((row.taskId&&row.taskId!==parent.id)||row.supplyPurpose||row.amending||
       !Number.isSafeInteger(qty)||qty<1||qty>9999)return 0;
    return Math.max(0,qty-(parent.ord-opening));
  }
  function supplierTableRows(state,workspace){
    const cancelled=new Set(workspace.tasks.filter(task=>task.procurement?.cancelledPoLine).map(task=>task.id));
    return state.rows.filter(row=>!cancelled.has(row.taskId));
  }
  function validate(state,workspace){
    const parent=workspace.tasks.find(row=>row.id===state.rootId);if(!parent)return 'This customer task is no longer available.';
    let total=0,chosen=0;
    for(const row of state.rows){
      if(workspace.tasks.find(item=>item.id===row.taskId)?.procurement?.cancelledPoLine)continue;
      if(row.status==='saved'){total+=Number(row.qty);continue;}
      if(!row.supplierId){if(row.taskId&&!workspace.tasks.find(item=>item.id===row.taskId)?.procurement?.withdrawn)return 'Select a supplier for each existing source.';continue;}
      chosen++;const qty=Number(row.qty),prices=values(row),calc=calculation(row),cost=calc.averageCostCtn;
      if(row.qty===''||!Number.isSafeInteger(qty)||qty<1||qty>9999)return 'Enter a whole number from 1 to 9,999 CTN.';
      if(!workspace.suppliers.some(s=>s.id===row.supplierId))return 'The selected supplier is unavailable. Check the supplier list.';
      const freeOnly=focOnly(row);
      if(!Number.isSafeInteger(calc.paidCtn)||(calc.paidCtn<1&&!freeOnly)||!Number.isSafeInteger(calc.freeCtn)||calc.freeCtn<0||calc.totalCtn!==qty)return 'Check the paid and FOC carton quantities.';
      if(freeOnly&&row.moneySource==='TOTAL'&&Number(row.amount)!==0)return 'The amount for FOC-only cartons must be MYR 0.00.';
      if(row.moneySource==='TOTAL'&&(row.amount===''||!Number.isFinite(Number(row.amount))||Math.abs(Number(row.amount)*100-Math.round(Number(row.amount)*100))>.00001))return 'Enter the actual total for this row to two decimal places.';
      if(!freeOnly&&row.moneySource==='PRICES'){const missing=['disc1','disc2','disc3'].filter(key=>!Number.isFinite(prices[key]));if(missing.length)return 'Supplier line '+(supplierTableRows(state,workspace).indexOf(row)+1)+': confirm '+missing.map(key=>'Disc. '+key.slice(-1)).join(', ')+' (enter 0 for no discount).';}
      if(!freeOnly&&(!Number.isFinite(cost)||cost<=0||priceKeys.some(key=>prices[key]<0)||prices.disc1>1||prices.disc2>1))return 'Enter a confirmed cost.';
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
    const forCustomer=state.rows.filter(row=>row.supplierId&&row.supplyPurpose!=='STOCK').reduce((sum,row)=>{
      const quantity=Number(row.qty)||0;
      const saved=workspace.tasks.find(item=>item.id===row.taskId);
      const stopped=saved?.quantityCases?.find(item=>item.kind==='RECEIPT'&&item.decision?.supplierDeliveryDecision==='STOP');
      return sum+(stopped&&Number.isSafeInteger(stopped.accepted)
        ?Math.min(quantity,stopped.accepted,saved.procurement?.customerCtn??quantity):quantity);
    },0);
    if(!state.batchId&&confirmedOpening&&forCustomer>parent.ord-confirmedOpening&&
       !openingDraftSurplus(state,parent,confirmedOpening))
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
    let state=null,referenceRequest=null,referenceSession={},paidHistoryView=null;
    const caughtRows=new Set();
    const confirmedSplits=new Map();
    const supplierNames=new Intl.Collator('en',{sensitivity:'base',numeric:true});
    function sourceLockStatus(row,filing=state){
      const saved=workspace().tasks.find(item=>item.id===row.taskId);
      if(filing?.batchId&&saved?.procurement?.totalCtn>0||saved?.archived||saved?.salesInvoiceLocked||saved?.salesInvoiceNumber||saved?.financeSubmitted)return 'locked';
      const lookup=api.purchaseOrderStatus?.(row.taskId);
      if(lookup==='checking'||lookup==='unavailable')return lookup;
      return api.financeLocked?.(row.taskId)?'locked':'';
    }
    const sourceLocked=(row,filing=state)=>Boolean(sourceLockStatus(row,filing));
    function cancellationBlocker(row,saved){
      if(!saved?.po||saved.procurement?.cancelledPoLine)return 'This P.O. line has changed. Refresh before cancelling.';
      if(state.batchId)return 'Open the original supplier line to cancel it.';
      if(saved.procurementSavePending||state.running||state.current||api.savePending())return 'Saving… Check the original result first.';
      if(state.requiresReview||saved.editVersion!==row.version)return 'The source changed. Review the latest values.';
      const lock=sourceLockStatus(row);
      if(lock==='checking')return 'Checking P.O.…';
      if(lock==='unavailable')return 'P.O. status unavailable. Refresh to check.';
      if(saved.salesInvoiceNumber||saved.salesInvoiceLocked||saved.archived)return 'This line has an invoice or is archived.';
      return api.poLineCancellationBlock?.(saved.id)||
        (receiptQuantityLocked(saved)?'Receiving recorded. Use Receiving Shortfall.':lock?'Finance has locked this P.O.':'');
    }
    function cancellationButton(row,saved){
      if(!saved?.po)return '';
      const issue=cancellationBlocker(row,saved),reasonId='supplier-cancel-reason-'+row.key;
      return '<button type="button" class="allocation-hand allocation-cancel-po" data-allocation-cancel-po="'+esc(row.key)+'" aria-label="Cancel P.O. Line" aria-describedby="'+esc(reasonId)+'" title="'+esc(issue||'Cancel P.O. Line')+'" '+(issue?'disabled':'')+'><span aria-hidden="true" class="allocation-minus-icon"></span></button>'+
        '<small id="'+esc(reasonId)+'" class="allocation-cancel-reason" data-cancel-reason '+(issue?'':'hidden')+'>'+esc(issue)+'</small>';
    }
    const rowLocked=(row,filing=state)=>{
      const saved=workspace().tasks.find(item=>item.id===row.taskId);
      return sourceLocked(row,filing)||Boolean(saved?.procurement?.cancelledPoLine||saved?.po&&!row.amending);
    };
    const removableDraft=(row,saved)=>Boolean(row.supplierId&&row.status!=='saved'&&(!row.taskId||
      row.taskId===state.rootId&&saved&&!saved.supplierId&&!saved.procurement?.revision&&!saved.procurement?.totalCtn&&!saved.po&&!sourceLocked(row)));
    const mayWithdraw=(row,saved)=>Boolean(saved?.procurement?.withdrawable&&!saved.po&&!state.batchId&&
      !sourceLocked(row)&&!state.dirty&&!state.running&&!state.current&&!api.savePending());
    const parkedDrafts=new Map(),feedback=new Map(),queued=[];
    let background=null;
    const esc=api.esc,money=api.num;
    const workspace=()=>api.workspace();
    const rootTask=(filing=state)=>workspace()?.tasks.find(row=>row.id===filing?.rootId);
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
          '<button type="button" class="btn review-stock-btn" data-customer-allocate="'+esc(root.id)+'" data-allocation-batch="'+esc(state.batchId||'WHOLE')+'"><span class="purchase-mobile-only mobile-stock-hand" aria-hidden="true"><svg viewBox="40 105 435 295" aria-hidden="true"><g fill="#F58A00"><path d="M109 169c-22 11-34 29-40 53l-13 58c-2 9 4 15 13 14l25-74 15-51Zm10 17 13-37c4-12 12-17 23-17h18l-54 54Zm-9 47-23 64c-4 13 1 23 12 25 8 2 14-3 20-12l11-19-20-58Z"/><path d="M132 192c-14 15-16 32-7 51l38 88c6 14 15 19 26 13 12-5 15-14 10-27l-20-60c-7-23 2-43 23-56 22-14 47-9 66 7 26 21 33 55 19 82-7 14-19 28-34 43-13 14-13 29-5 43 8 16 24 18 38 5l35-35c15-14 31-17 53-22 26-7 46-23 62-44 21-17 28-38 24-65-4-31-13-69-25-86-5-8-12-11-22-8l-85 20-104-20c-14-3-28 3-42 16l-50 55Z"/></g></svg></span><span class="purchase-wide-only">Review Stock</span><span class="purchase-mobile-only">Use Stock</span></button></div>':'';
      }catch{return '';}
    }
    function remainingRow(){
      const root=rootTask();if(!root||state.running)return;
      const confirmedOpening=openingClaim(root,workspace(),state.batchId);
      const untouched=state.rows.find(row=>row.taskId===root.id&&!row.supplierId&&!root.procurement?.revision);
      if(!state.batchId&&confirmedOpening&&untouched&&!state.dirty){untouched.qty=String(Math.max(0,root.ord-confirmedOpening));untouched.paid=untouched.qty;}
      const withdrawn=!state.batchId&&root.procurement?.withdrawn&&state.rows.find(row=>row.taskId===root.id&&!row.supplierId);
      const filled=state.rows.filter(row=>row!==withdrawn&&(row.supplierId||row.taskId)),sum=filled.filter(row=>row.supplyPurpose!=='STOCK').reduce((n,row)=>n+(Number(row.qty)||0),0),remaining=state.batchId?Math.max(0,pendingBatch()-filled.filter(row=>!row.taskId).reduce((n,row)=>n+(Number(row.qty)||0),0)-filled.filter(row=>row.taskId&&!workspace().tasks.find(task=>task.id===row.taskId)?.procurement?.totalCtn).reduce((n,row)=>n+(Number(row.qty)||0),0)):Math.max(0,root.ord-confirmedOpening-sum);
      const pendingReplacement=filled.reduce((n,row)=>{const saved=workspace().tasks.find(task=>task.id===row.taskId);return n+(saved?.supplyPurpose==='REPLACE_GAP'&&!saved.po?Math.min(saved.procurement.totalCtn,saved.replacementLimit):!saved&&row.supplyPurpose!=='STOCK'?Number(row.qty)||0:0);},0);
      const availableGap=Math.max(0,(root.supplyAllocation?.gap||0)-pendingReplacement),left=Math.max(remaining,availableGap);
      let empty=state.rows.find(row=>!row.taskId&&!row.supplierId&&row.auto);
      if(withdrawn){
        withdrawn.qty=withdrawn.paid=String(left);
        withdrawn.hidden=left===0;
        if(empty)empty.hidden=true;
        return;
      }
      if(left>0&&!empty){empty={...rowDraft(null,'draft-'+(++state.counter)),qty:String(left),auto:true};state.rows.push(empty);}
      if(empty){empty.qty=String(left);empty.hidden=left===0;}
    }
    function prefill(root) {
      if (!Object.hasOwn(root, 'splitPriceDefault') || state.rows.filter(row => row.taskId).length !== 1) return;
      const row = state.rows[0];
      if (root.procurement?.withdrawn || rowLocked(row) || Number(row.qty) <= 0) return;
      const suggested = root.splitPriceDefault;
      const usable = suggested && (suggested.source !== 'PAID_PURCHASE' ||
        workspace().suppliers.some(supplier => supplier.id === suggested.supplierId));
      row.priceOrigin = usable ? suggested.source : 'WAITING';
      for (const key of priceKeys) {
        const price = usable ? suggested.prices[key] : null;
        row.raw[key] = row.originalRaw[key] = displayPrice(price, key);
        row.originalPrices[key] = price;
      }
      if (!usable) return;
      row.reference = { source: suggested.source, at: suggested.at };
      if (suggested.source === 'PAID_PURCHASE') {
        row.supplierId = suggested.supplierId;
        row.transportMode = suggested.transportMode;
        row.priceOriginDetail = [suggested.supplierName || suggested.supplierId, dateOrDash(suggested.at)].join(' · ');
      }
    }
    function open(id,batchId=''){
      const data=workspace(),source=data.tasks.find(row=>row.id===id),root=source?.procurementSource?data.tasks.find(row=>row.id===source.customerDemandTaskId):source;
      if(!root)return;
      if(feedback.get(root.id)?.tone==='complete')feedback.delete(root.id);
      if(background?.rootId===root.id||queued.some(filing=>filing.rootId===root.id)){api.status('Saving…');return;}
      if(confirmedSplits.has(root.id)){api.status('Saved · Updating list…',false,true);return;}
      if(batchId&&!root.batchEntitlements?.some(row=>row.id===batchId)){api.status('The shipment batch changed. Refresh and review the batch.',true);return;}
      const key=draftKey({rootId:root.id,batchId});
      if(state&&draftKey(state)!==key){
        if(state.running||state.current||api.savePending()&&!background&&!api.stockWriting()){api.status('The save is pending. You can browse while it is confirmed.',true);return;}
        if(state.dirty){parkedDrafts.set(draftKey(state),state);const task=data.tasks.find(item=>item.id===state.rootId);api.status((api.rowLabel?.(state.rootId)||state.rowLabel||'Product')+' · '+(task?.barcode||state.rootId)+' has an unfinished draft. You can continue working on other tasks.');}
        state=parkedDrafts.get(key)||null;parkedDrafts.delete(key);
      }
      if(!state&&parkedDrafts.has(key)){state=parkedDrafts.get(key);parkedDrafts.delete(key);}
      const fresh = !state || draftKey(state) !== key || !state.dirty && !state.running;
      if(fresh){const sources=[root,...data.tasks.filter(row=>row.customerDemandTaskId===root.id)];state={company:data.company,rootId:root.id,batchId,batchVersion:root.batchAllocationVersion,counter:0,reason:'',rows:sources.map(row=>rowDraft(row,row.id)),dirty:false,running:false,current:null,issue:'',reopen:true};if(batchId){for(const row of state.rows){const saved=data.tasks.find(task=>task.id===row.taskId);if(saved?.procurement?.totalCtn>0)row.status='saved';else {row.qty=String(pendingBatch());row.paid=row.qty;}}}}
      referenceSession={};caughtRows.clear();if(state.issue==='Refreshing cost. Please wait.…'){state.issue='';state.issueTone='';}
      state.rowLabel=api.rowLabel?.(root.id)||state.rowLabel||'';state.reopen=true;remainingRow();if(fresh)prefill(root);
      if(state.rows.some(row=>sourceLockStatus(row)==='unavailable'))api.checkPurchaseOrders?.();
      render(true);api.cache();
    }
    function render(explicitOpen=false){
      if(!explicitOpen&&(!api.modal().open||!api.modal().classList.contains('supplier-allocation-dialog')))return;
      const root=rootTask();if(!root||!state)return;
      const history=!explicitOpen&&paidHistoryView?.context===state?paidHistoryView:null;
      paidHistoryView?.events.abort();
      const customer=workspace().customers.find(row=>row.id===root.customerId);
      const tableRows=supplierTableRows(state,workspace());
      const readOnly=tableRows.length>0&&tableRows.every(row=>workspace().tasks.find(item=>item.id===row.taskId)?.po&&sourceLockStatus(row)==='locked');
      const sourcing=root.quantityCases?.find(item=>item.kind==='UNPLACED'&&item.status==='OPEN');
      const cover=root.supplyAllocation;
      const canStop=sourcing&&cover?.gap===0&&cover.unplaced>0&&cover.received+cover.waiting>0&&!state.batchId&&!state.running&&!state.dirty;
      api.dialog('Supplier Split',(customer?.shortName||customer?.name||root.customerId)+(state.batchId?' · '+batchTask().label+' · Pending '+pendingBatch()+' CTN · Saved supplier totals are read-only':''),
        '<section class="supplier-allocation"><div class="allocation-product">'+(/^https:\/\/[^\s<>"']+$/i.test(root.productImageUrl||'')?'<img class="allocation-product-image" src="'+esc(root.productImageUrl)+'" alt="'+esc(root.name)+'" loading="lazy" referrerpolicy="no-referrer">':'')+'<div class="allocation-product-title"><span class="allocation-product-barcode">'+esc(root.barcode)+'</span><strong aria-description="'+esc(root.name)+'">'+esc(root.name)+'</strong><span class="allocation-product-packing">'+esc(root.packing)+'</span></div><div>Demand<strong>'+esc(root.ord)+' CTN</strong></div></div>'+stockNotice(root)+'<p class="allocation-scroll-hint">Swipe to see cost and P.O. details →</p><div class="allocation-scroll" tabindex="0" role="region" aria-label="Supplier costs and P.O. details"><table class="allocation-table"><colgroup><col style="width:3%"><col style="width:16%"><col style="width:6%"><col style="width:5%"><col style="width:5%"><col style="width:6%"><col style="width:5%"><col style="width:5%"><col style="width:5%"><col style="width:7%"><col style="width:8%"><col style="width:10%"><col style="width:10%"><col style="width:9%"></colgroup><thead><tr><th></th><th>Supplier</th><th>Method</th><th>CTN</th>'+[['LP/Pc','MYR'],['LP/Ctn','MYR'],['Disc.1','%'],['Disc.2','%'],['Disc.3','MYR'],['Net Cost','MYR/CTN'],['Amount','MYR']].map(([label,unit])=>'<th>'+label+'<small>'+unit+'</small></th>').join('')+'<th>Transport</th><th>P.O.</th><th class="allocation-actions-heading">Actions</th></tr></thead><tbody id="allocationRows"></tbody></table></div><div class="allocation-confirmations" id="allocationConfirmations"></div><div id="allocationSummary" class="allocation-summary" aria-live="polite"></div>'+(canStop?'<div class="allocation-confirmations"><button type="button" class="btn stop-sourcing-action" data-allocation-stop="'+esc(sourcing.id)+'">Stop Sourcing '+cover.unplaced+' CTN</button></div>':'')+'<div id="allocationHistory" class="allocation-history"></div>'+paidHistoryMarkup()+'</section>',
        '<div class="paid-history-toggle-wrap">Price History <span class="paid-history-translation">采购价历史</span><button class="paid-history-toggle" data-open-paid-history type="button" aria-controls="paidPurchaseHistory" aria-expanded="false" aria-label="Show purchase price history"><span class="paid-history-arrow" aria-hidden="true"></span></button></div><div class="allocation-save-actions"><div id="allocationIssue" class="allocation-issue '+(state.running||state.current?'pending':state.issueTone||'')+'" role="status">'+esc(state.issue)+'</div><div class="allocation-save-buttons"><button class="btn" id="discardSupplierAllocation" hidden>Discard Changes</button><button class="btn primary" id="applySupplierAllocation" '+(state.running?'disabled':'')+'>'+(state.rows.some(row=>row.amending)?'Save changes':'Save Draft')+'</button></div></div>','task');
      api.modal().classList.add('supplier-allocation-dialog');
      mountPaidHistory(history);
      renderRows();syncSaveButton();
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

      if(readOnly)document.querySelector('#applySupplierAllocation').hidden=true;
    }
    function savedPoLabel(saved){
      if(!saved?.po)return '';
      const time=(saved.history||[]).find(event=>event.action==='PURCHASE_PO_ASSIGNED'&&event.result==='SAVED')?.time;
      return '<span class="allocation-saved-po">'+esc(saved.po)+'</span>'+
        (time?'<small class="allocation-po-time">'+esc(api.shortTime?.(time)||time)+'</small>':'');
    }
    function mobileSupplierLabels(markup,row){
      const labels=['','Supplier','','Qty · CTN','LP / EA','MYR / CTN','Disc 1','Disc 2','Disc 3 · MYR','Net MYR / CTN','Line amount · MYR','Transport','P.O.',''];
      const keys=['person','supplier','method','quantity','each','carton','disc1','disc2','disc3','net','amount','transport','po','action'];
      const firstRow=markup.indexOf('</tr>');
      let column=0;
      const main=markup.slice(0,firstRow).replace(/<td(?:\s[^>]*)?>/g,cell=>{
        const index=column++;
        const label=labels[index];
        cell=cell.replace(/>$/, ' data-mobile-allocation-cell="'+keys[index]+'">');
        if(index===2&&markup.includes('data-allocation-field="mode"')&&!rowLocked(row)){
          return cell+'<button type="button" class="purchase-mobile-only mobile-foc-mode" data-mobile-foc aria-pressed="'+(row.mode==='FOC')+'"><i aria-hidden="true"></i>FOC</button>';
        }
        return cell+(label?'<small class="purchase-mobile-only mobile-field-label">'+label+'</small>':'');
      });
      return main+markup.slice(firstRow);
    }
    function hasUnsavedChanges(){return Boolean(state?.dirty&&(state.reason.trim()||unsavedSources().length));}
    function requestClose(){
      return (hasUnsavedChanges()||window.matchMedia('(max-width:640px)').matches)&&requestDiscard();
    }
    function requestDiscard(continuation=null){
      if(!state||!api.modal().classList.contains('supplier-allocation-dialog'))return false;
      if(state.running||state.current||api.savePending()&&!background&&!api.stockWriting()){
        const issue=api.modal().querySelector('#allocationIssue');
        if(issue)issue.textContent='A save is still being confirmed. Try again when it finishes.';
        return true;
      }
      const draft=state;
      const discard=()=>{
        if(state!==draft||state.running||state.current||api.savePending()&&!background&&!api.stockWriting())return;
        feedback.delete(state.rootId);state=null;api.cache();
        if(continuation){
          open(continuation);
          const row=state?.rows.find(item=>item.taskId===continuation);
          const saved=workspace().tasks.find(item=>item.id===continuation);
          const control=api.modal().querySelector('[data-allocation-cancel-po="'+CSS.escape(row?.key||'')+'"]');
          if(row&&control)startPoLineCancellation(row,saved,control);
        }else{api.modal().close();api.paintSave();}
      };
      if(!hasUnsavedChanges()){discard();return true;}
      if(document.querySelector('.mobile-supplier-discard[open]'))return true;
      const prompt=document.createElement('dialog');
      prompt.className='mobile-supplier-discard supplier-action-confirm';
      prompt.setAttribute('aria-labelledby','mobile-supplier-discard-title');
      prompt.innerHTML='<header><h2 id="mobile-supplier-discard-title">Discard changes?</h2></header><section><p>'+
        (continuation?'Save or discard your edits before cancelling the P.O. line.':'Discard the unsaved supplier changes?')+'</p></section><footer class="supplier-confirm-actions"><button type="button" class="btn" autofocus>Keep Editing</button><button type="button" class="btn primary">Discard Changes</button></footer>';
      const [keep,remove]=prompt.querySelectorAll('button');
      remove.addEventListener('click',()=>{prompt.close();discard();});
      keep.addEventListener('click',()=>prompt.close());
      prompt.addEventListener('close',()=>prompt.remove(),{once:true});
      document.body.append(prompt);
      prompt.showModal();
      return true;
    }
    function rowMarkup(row,index){
      const saved=workspace().tasks.find(item=>item.id===row.taskId),locked=state.running||rowLocked(row);
      const failure=state.failedRow===row.key?'<small class="allocation-row-failure">Review this source</small>':'';
      if(saved?.po&&(sourceLocked(row)||!row.amending)){
        const supplier=workspace().suppliers.find(item=>item.id===row.supplierId),calc=calculation(row);
        const lock=sourceLockStatus(row),revisionCount=saved.procurement?.amendmentCount;
        const action=lock==='checking'||lock==='unavailable'
          ?'<small data-po-read-status role="status">'+(lock==='checking'?'Checking P.O.<span class="purchase-wide-only"> 正在核对</span>':'P.O. status unavailable<span class="purchase-wide-only"> 采购单状态未确认</span>')+'</small>'
          :lock==='locked'?'<span aria-label="Purchase order locked">🔒</span>':'<button type="button" class="allocation-hand allocation-pencil" data-allocation-amend="'+esc(row.key)+'" '+(state.running||state.current||api.savePending()?'disabled':'')+' aria-label="Amend P.O."><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16-1 5 5-1L21 7l-4-4Z M14 6l4 4"/></svg>'+(revisionCount>0?'<b class="allocation-revision-count">'+revisionCount+'</b>':'')+'</button>';
        const values=[supplier?.shortName||supplier?.name||row.supplierId,row.mode==='FOC'?'FOC':'Standard',row.qty,...priceKeys.map(key=>row.raw[key]+(['disc1','disc2'].includes(key)?' %':'')),money(calc.averageCostCtn),money(calc.amountCents/100),row.transportMode==='SELF_COLLECT'?'Self Collect':row.transportMode==='SUPPLIER_DELIVER'?'Supplier Deliver':'—'];
        return '<tr data-allocation-row="'+esc(row.key)+'" class="allocation-locked"><td><span class="allocation-person complete" aria-hidden="true"><svg viewBox="0 0 20 20"><circle cx="10" cy="5" r="3"/><path d="M4 18v-3a6 6 0 0 1 12 0v3z"/></svg><b>'+(index+1)+'</b></span></td>'+values.map((value,position)=>'<td><span class="allocation-readonly">'+esc(value)+'</span>'+(position===2&&row.mode==='FOC'?'<small class="allocation-foc-caption">» '+esc(row.paid)+' FOC '+esc(row.free)+'</small>':'')+'</td>').join('')+'<td class="allocation-po-cell">'+savedPoLabel(saved)+failure+'</td><td class="allocation-actions-cell"><span class="allocation-row-actions">'+action+cancellationButton(row,saved)+'</span></td></tr>';
      }
      const supplierLocked=locked||saved?.po||saved?.procurement?.revision&&!saved.procurement.draftPlan;
      const person='<span class="allocation-person '+(saved?.procurement?.revision&&row.supplierId===saved.supplierId?'complete':'pending')+'" '+(row.transportMode==='SELF_COLLECT'?'data-self-collect="true"':'')+' aria-hidden="true"><svg viewBox="0 0 20 20"><circle cx="10" cy="5" r="3"/><path d="M4 18v-3a6 6 0 0 1 12 0v3z"/></svg><b>'+(index+1)+'</b></span>';
      const root=rootTask(),shortfall=root.customerShortfall;
      if(!state.batchId&&row.auto&&!row.taskId&&!row.supplierId&&shortfall?.stage==='SOURCING'&&shortfall.arranged===true&&!root.supplyAllocation?.gap){
        const quantity=shortfall.remainder?.quantity??row.qty;
        return '<tr data-allocation-row="'+esc(row.key)+'" class="allocation-waiting" '+(row.hidden?'hidden':'')+'><td></td><td><span class="allocation-readonly">Sourcing stopped</span></td><td><span class="allocation-readonly">Unassigned</span></td><td><span class="allocation-readonly">'+esc(quantity)+'</span></td><td colspan="10"></td></tr>';
      }
      const suppliers=workspace().suppliers.slice().sort((left,right)=>supplierNames.compare(left.shortName||left.name,right.shortName||right.name));
      const supplierPrompt=suppliers.some(s=>s.id===row.supplierId)?'':'<option value="" selected disabled hidden>WAITING</option>';
      const supplier='<select data-allocation-field="supplierId" aria-label="Supplier '+(index+1)+'" '+(supplierLocked?'disabled':'')+'>'+supplierPrompt+suppliers.map(s=>'<option value="'+esc(s.id)+'" '+(s.id===row.supplierId?'selected':'')+'>'+esc(s.shortName||s.name)+'</option>').join('')+'</select>';
      const quantityLocked=receiptQuantityLocked(saved);
      const method=row.supplierId?'<select data-allocation-field="mode" '+(locked||quantityLocked?'disabled':'')+' aria-label="Supplier '+(index+1)+' costing mode"><option value="NORMAL" '+(row.mode!=='FOC'?'selected':'')+'>Standard</option><option value="FOC" '+(row.mode==='FOC'?'selected':'')+'>FOC</option></select>':'<span class="allocation-waiting-label">WAITING</span>';
      const savedStatus=row.status==='saved'&&!saved?.po?'<span class="allocation-source-complete">Saved</span>':'';


      const transportPrompt=['SUPPLIER_DELIVER','SELF_COLLECT'].includes(row.transportMode)?'':'<option value="" selected disabled hidden>Select Transport</option>';
      const transport=row.supplierId?'<select class="'+(!row.transportMode||!saved?.procurement?.revision?'allocation-required':'')+'" data-allocation-field="transportMode" aria-label="Supplier '+(index+1)+' Transport" required '+(locked?'disabled':'')+'>'+transportPrompt+'<option value="SUPPLIER_DELIVER" '+(row.transportMode==='SUPPLIER_DELIVER'?'selected':'')+'>Supplier Deliver</option><option value="SELF_COLLECT" '+(row.transportMode==='SELF_COLLECT'?'selected':'')+'>Self Collect</option></select>':'';
      const purpose=!saved&&row.supplierId?'<select class="allocation-purpose '+(!row.supplyPurpose&&rootTask().supplyAllocation?.gap>0?'allocation-required':'')+'" data-allocation-field="supplyPurpose" aria-label="Supply purpose" '+(locked?'disabled':'')+'><option value="">'+(rootTask().supplyAllocation?.gap>0?'Supply purpose':'Customer order')+'</option><option value="REPLACE_GAP" '+(row.supplyPurpose==='REPLACE_GAP'?'selected':'')+'>Replace gap</option><option value="STOCK" '+(row.supplyPurpose==='STOCK'?'selected':'')+'>Additional stock</option></select>':'';
      const quantity='<div class="allocation-number"><input type="text" inputmode="numeric" data-allocation-field="qty" value="'+esc(row.qty)+'" '+(locked?'disabled':'')+' '+(!row.supplierId||row.mode==='FOC'&&!row.amending||receiptQuantityLocked(saved)?'readonly':'')+' aria-label="Supplier '+(index+1)+' quantity"></div>';
      const revisionCount=saved?.procurement?.amendmentCount;
      const referenceAction=saved?.po?'<button type="button" class="allocation-hand allocation-pencil" data-allocation-amend="'+esc(row.key)+'" '+(state.running||state.current||api.savePending()||sourceLocked(row)||row.amending?'disabled':'')+' aria-label="Amend P.O."><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16-1 5 5-1L21 7l-4-4Z M14 6l4 4"/></svg>'+(Number.isSafeInteger(revisionCount)&&revisionCount>0?'<b class="allocation-revision-count">'+revisionCount+'</b>':'')+'</button>':'<button type="button" class="allocation-hand" data-allocation-catch="'+esc(row.key)+'" '+(locked?'disabled':'')+' aria-label="Catch Cost reference '+(index+1)+'" aria-description="Refresh reference cost">'+api.handIcon()+'</button>';
      const prices=row.supplierId||row.taskId===state.rootId&&!saved?.procurement?.withdrawn?priceKeys.map(key=>'<td><div class="allocation-number"><input type="text" inputmode="decimal" placeholder="—" data-allocation-field="'+key+'" value="'+esc(row.raw[key])+'" '+(locked||!row.supplierId?'disabled':'')+' aria-label="Supplier '+(index+1)+' '+key+'">'+(['disc1','disc2'].includes(key)?'<span>%</span>':'')+'</div>'+(key==='lpCtn'?'<small data-allocation-price-origin hidden></small>':'')+'</td>').join('')+'<td class="amount"><b data-allocation-net>—</b></td><td class="amount"><b data-allocation-amount>—</b></td>':'<td colspan="7" class="allocation-waiting-space"></td>';
      const input=(field,value,label)=>'<label>'+label+'<input type="text" inputmode="'+(field==='amount'?'decimal':'numeric')+'" data-allocation-field="'+field+'" value="'+esc(field==='amount'?(value||'0.00'):value)+'" '+(locked||quantityLocked&&['paid','free'].includes(field)?'disabled':'')+'></label>';
      const detail=row.supplierId&&(row.mode==='FOC'||row.moneySource==='TOTAL')?'<tr data-allocation-row="'+esc(row.key)+'" class="allocation-detail"><td></td><td colspan="13"><div class="allocation-detail-fields">'+(row.mode==='FOC'?input('paid',row.paid,'Paid CTN')+'<span>＋</span>'+input('free',row.free,'FOC CTN')+'<span data-allocation-total>= '+esc(row.qty)+' CTN</span>':'')+(row.moneySource==='TOTAL'?input('amount',row.amount,'Actual total MYR'):'')+'</div></td></tr>':'';
      const withdraw=mayWithdraw(row,saved)
        ?'<button type="button" class="btn withdraw-plan" data-withdraw-plan="'+esc(row.key)+'">Withdraw Plan</button>':'';
      const remove=removableDraft(row,saved)?'<button type="button" class="allocation-hand" data-allocation-remove-draft="'+esc(row.key)+'" '+(locked||state.running||state.current||api.savePending()?'disabled':'')+' aria-label="Remove unsaved supplier '+(index+1)+'" title="Remove unsaved supplier">×</button>':'';
      return '<tr data-allocation-row="'+esc(row.key)+'" class="'+(!row.supplierId?'allocation-waiting':'')+'" '+(row.hidden?'hidden':'')+'><td>'+person+'</td><td>'+supplier+'</td><td>'+method+'</td><td>'+quantity+'</td>'+prices+'<td class="allocation-transport">'+transport+purpose+'</td><td class="allocation-po-cell">'+savedPoLabel(saved)+savedStatus+failure+'</td><td class="allocation-actions-cell">'+(row.supplierId?'<span class="allocation-row-actions">'+referenceAction+cancellationButton(row,saved)+remove+withdraw+'</span>':'')+'</td></tr>'+detail;
    }
    function paintPriceOrigin(row, element) {
      const label = element.querySelector('[data-allocation-price-origin]');
      if (!label) return;
      const captions = {
        PAID_PURCHASE: ['History', '已付款采购'],
        POINTBASE: ['Reference', '参考成本'],
        WAITING: ['Price needed', '待取价']
      };
      label.hidden = !captions[row.priceOrigin];
      if (label.hidden) return;
      label.dataset.origin = row.priceOrigin;
      const [english, chinese] = captions[row.priceOrigin];
      if (row.priceOrigin === 'PAID_PURCHASE' || row.priceOrigin === 'POINTBASE') {
        label.textContent = english;
        label.style.cssText = 'display:block;white-space:nowrap;font-size:10px;line-height:1.2;margin-top:2px;padding:0;background:none;color:#526b80;font-weight:400';
        label.title = row.priceOriginDetail || (row.priceOrigin === 'POINTBASE' ? 'Pointbase reference cost' : 'Last paid purchase');
        return;
      }
      label.removeAttribute('style');
      const translation = document.createElement('span');
      translation.className = 'purchase-wide-only';
      translation.textContent = ' ' + chinese;
      label.replaceChildren(english, translation);
      if (row.priceOrigin === 'PAID_PURCHASE' && row.priceOriginDetail) label.title = row.priceOriginDetail;
      else label.removeAttribute('title');
    }
    function renderRows(){
      const tableRows=supplierTableRows(state,workspace());
      document.querySelector('#allocationRows').innerHTML=tableRows.map((row,index)=>mobileSupplierLabels(rowMarkup(row,index),row)).join('');
      const lockedRows=tableRows.filter(row=>workspace().tasks.find(item=>item.id===row.taskId)?.po&&sourceLockStatus(row)==='locked');
      document.querySelector('#allocationConfirmations').innerHTML=(lockedRows.length?'<p class="allocation-lock-notice" role="note"><span aria-hidden="true">🔒</span> <strong>Purchase order locked</strong><br>Applies to locked rows only</p>':'')+'<p id="allocationStockNote" hidden></p>';update();renderHistory();
    }
    function renderHistory(){
      const target=document.querySelector('#allocationHistory');if(!target)return;
      const unique=new Map(),transports=new Map();
      const tasks=workspace().tasks.filter(task=>task.id===state.rootId||task.customerDemandTaskId===state.rootId);
      for(const task of tasks){
        const history=task.history||[],plan=task.procurement;
        const cancellation=plan?.cancelledPoLine&&history.find(event=>event.action==='PURCHASE_PLAN_SAVED'&&event.result==='SAVED'&&event.id===plan.revision);
        if(plan?.cancelledPoLine&&!cancellation){
          unique.set(task.id,{task,event:{time:plan.updatedAt,actor:plan.updatedBy},lines:['P.O. line cancelled']});
        }
        for(const event of history){
          if(event.result!=='SAVED'||!['PURCHASE_PLAN_SAVED','PURCHASE_PRICE_SAVED','PURCHASE_PO_ASSIGNED'].includes(event.action))continue;
          const before=event.commercialBefore,after=event.commercialAfter;
          const lines=event===cancellation?['P.O. line cancelled',event.changes?.reason].filter(Boolean):[];
          if(!lines.length&&before&&!before.poNumber&&event.amendment!==true){if(event.planTransportMode)transports.set(task.id,event.planTransportMode);continue;}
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
        const netLabel=element.querySelector('[data-allocation-net]');if(netLabel)netLabel.textContent=focOnly(row)?'FOC only':money(cost);
        for(const key of priceKeys){const field=element.querySelector('[data-allocation-field="'+key+'"]');if(field)field.readOnly=focOnly(row);}
        const amountLabel=element.querySelector('[data-allocation-amount]');if(amountLabel)amountLabel.textContent=money(Number.isFinite(cost)?calc.amountCents/100:null);
        if(row.supplierId){assigned+=Number.isSafeInteger(quantity)?quantity:0;if(Number.isFinite(cost))amount+=calc.amountCents/100;else known=false;}
        const qtyField=element.querySelector('[data-allocation-field="qty"]');if(row.auto&&qtyField&&document.activeElement!==qtyField)qtyField.value=row.qty;
        paintPriceOrigin(row, element);
        element.hidden=Boolean(row.hidden);
      }
      paintReferences();
      for(const row of state.rows){const extra=document.querySelector('[data-allocation-extra="'+row.key+'"]');if(extra)extra.hidden=assigned<=rootTask().ord;}
      const reasonRow=document.querySelector('.allocation-reason');if(reasonRow)reasonRow.hidden=!needsReason(state,workspace())&&!state.reason;
      const confirmedOpening=openingClaim(root,workspace(),state.batchId);
      const excess=openingDraftSurplus(state,root,confirmedOpening)||ordinarySurplus(state,root);
      const reasonLabel=document.querySelector('#allocationReasonLabel');if(reasonLabel)reasonLabel.textContent=excess?'Surplus reason *':needsReason(state,workspace())?'Reason *':'Reason (optional)';
      const reasonInput=document.querySelector('#allocationReason');if(reasonInput)reasonInput.className=needsReason(state,workspace())&&!state.reason.trim()?'allocation-required':'';
      const stockNote=document.querySelector('#allocationStockNote');if(stockNote){stockNote.hidden=!excess&&assigned<=rootTask().ord;stockNote.textContent=excess?'Customer order '+rootTask().ord+' CTN · Surplus '+excess+' CTN · Available as stock after receipt':'Draft exceeds customer demand by '+Math.max(0,assigned-rootTask().ord)+' CTN · Check the supply purpose. Stock is available after receipt.';}
      const batch=batchTask(),batchAdded=state.batchId?state.rows.filter(row=>!row.taskId&&row.supplierId).reduce((sum,row)=>sum+(Number(row.qty)||0),0):0;
      const savedTotal=state.rows.reduce((sum,row)=>sum+(workspace().tasks.find(item=>item.id===row.taskId)?.procurement?.totalCtn||0),0);
      const customerAssigned=state.rows.filter(row=>row.supplierId&&row.supplyPurpose!=='STOCK').reduce((sum,row)=>sum+(Number(row.qty)||0),0);
      const waitingRow=state.rows.find(row=>row.auto&&!row.hidden&&!row.taskId&&!row.supplierId);
      const outstanding=state.batchId?Math.max(0,pendingBatch()-batchAdded):
        root.customerShortfall?.route==='ALLOCATE'
          ?Number(waitingRow?.qty||0):Math.max(0,root.ord-confirmedOpening-customerAssigned);
      document.querySelector('#allocationSummary').innerHTML=(state.batchId?'<span>Batch draft · To purchase <b>'+pendingBatch()+' CTN</b> · New coverage <b>'+batchAdded+' CTN</b> · To arrange <b>'+Math.max(0,pendingBatch()-batchAdded)+' CTN</b></span>':'<span>Saved <b>'+savedTotal+' CTN</b>'+(assigned!==savedTotal?' · Planned <b>'+assigned+' CTN</b>':'')+(confirmedOpening?' · From stock <b>'+confirmedOpening+' CTN</b>':'')+' · To arrange <b>'+outstanding+' CTN</b></span>')+'<span class="allocation-summary-amount">'+(state.batchId?'All sources total':'Plan total')+' MYR <strong>'+esc(known?money(amount):'—')+'</strong></span>';
      const plannedNote=state.batchId?'Batch: '+batchAdded+' CTN planned':(assigned!==savedTotal?assigned+' CTN planned':savedTotal+' CTN saved')+(confirmedOpening?' · '+confirmedOpening+' CTN from stock':'');
      document.querySelector('#allocationSummary').insertAdjacentHTML('beforeend',
        '<div class="purchase-mobile-only mobile-split-totals"><span><small>To arrange</small><strong>'+outstanding+' CTN</strong></span>'+
        '<span><small>'+(state.batchId?'All sources total':'Plan total')+'</small><strong>MYR '+esc(known?money(amount):'—')+'</strong></span>'+
        '<small>'+esc(plannedNote)+'</small></div>');
      syncSupplierActions();
      paintPaidHistoryChart();
    }
    function edit(event){
      if(!state||state.running||state.current||api.savePending()&&!background&&!api.stockWriting()||!api.modal().classList.contains('supplier-allocation-dialog'))return false;
      const field=event.target;
      if(field.id==='allocationReason'){state.reason=field.value;state.dirty=true;syncSupplierActions();api.cache();return true;}
      const rowKey=field.closest?.('[data-allocation-row]')?.dataset.allocationRow;
      const key=rowKey||field.dataset.allocationConfirm||field.dataset.allocationExtraKind||field.dataset.allocationExtraConfirm;
      const row=state.rows.find(item=>item.key===key);if(!row)return false;
      if(rowLocked(row))return true;
      const name=field.dataset.allocationField;if(['qty','paid','free','mode'].includes(name)&&receiptQuantityLocked(workspace().tasks.find(item=>item.id===row.taskId)))return true;if(name)row.pendingReference=null;
      if(name==='supplierId'){const retainInitial=row.taskId===state.rootId&&!row.supplierId&&!workspace().tasks.find(task=>task.id===row.taskId)?.procurement?.revision;row.supplierId=field.value;if(!retainInitial){if(row.priceOrigin==='PAID_PURCHASE')row.transportMode='';row.priceOrigin=row.priceOrigin?'WAITING':undefined;row.reference=null;row.manual=[];row.edited=[];for(const price of priceKeys){row.raw[price]='';row.originalRaw[price]='';row.originalPrices[price]=null;}}row.mode='NORMAL';row.moneySource='PRICES';row.free='0';row.amount='';}
      else if(name==='supplyPurpose')row.supplyPurpose=field.value;
      else if(name==='transportMode')row.transportMode=field.value;
      else if(name==='qty'){
        if(row.mode==='FOC'&&row.amending&&field.value.trim()&&!/^0+$/.test(field.value.trim())){
          field.value=row.qty;return true;
        }
        row.qty=field.value;row.auto=false;
      }
      else if(name==='mode'){if(field.value==='NORMAL'&&row.mode==='FOC'&&!api.confirm('Change all '+row.qty+' CTN to paid stock?')){field.value=row.mode;return true;}row.mode=field.value;row.paid=row.qty;row.free='0';row.auto=false;}
      else if(name==='moneySource'){row.moneySource=field.value;if(row.moneySource==='TOTAL'&&row.amount===''){const computed=calculation({...row,moneySource:'PRICES'});row.amount=Number.isFinite(computed.amountCents)?(computed.amountCents/100).toFixed(2):'';}}
      else if(name==='paid'||name==='free'){row[name]=field.value;row.qty=String(Number(row.paid)+Number(row.free));row.auto=false;}
      else if(name==='amount')row.amount=field.value;
      else if(priceKeys.includes(name)){row.raw[name]=field.value;row.edited=row.edited||[];if(!row.manual.includes(name))row.manual.push(name);if(!row.edited.includes(name))row.edited.push(name);if(['lpPc','lpCtn'].includes(name)){const ea=rootTask().ea,paired=name==='lpPc'?'lpCtn':'lpPc';if(ea>0){const precise=name==='lpPc'?Number(field.value)*ea:Number(field.value)/ea;row.raw[paired]=displayPrice(precise,paired);row.originalRaw[paired]=row.raw[paired];row.originalPrices[paired]=precise;row.manual.push(paired);row.edited.push(paired);const pairedField=document.querySelector('[data-allocation-row="'+row.key+'"] [data-allocation-field="'+paired+'"]');if(pairedField)pairedField.value=Number(row.raw[paired]).toFixed(2);}}}
      else if(field.dataset.allocationExtraKind)row.extraKind=field.value;
      if (priceKeys.includes(name) || name === 'amount' || name === 'moneySource' && row.moneySource === 'TOTAL') {
        row.priceOrigin = 'MANUAL';
      }
      row.status='draft';state.dirty=true;const count=state.rows.length;remainingRow();if(['supplierId','mode','moneySource','transportMode','supplyPurpose'].includes(name)){renderRows();api.cache();return true;}if(state.rows.length!==count){const tableRows=supplierTableRows(state,workspace()),last=tableRows.at(-1);document.querySelector('#allocationRows').insertAdjacentHTML('beforeend',mobileSupplierLabels(rowMarkup(last,tableRows.length-1),last));}const totalField=document.querySelector('[data-allocation-row="'+row.key+'"] [data-allocation-field="qty"]');if(row.mode==='FOC'&&totalField)totalField.value=row.qty;update();api.cache();return true;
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
    function closeSavedSplit(){
      const modal=api.modal();
      if(!modal.open||!modal.classList.contains('supplier-allocation-dialog'))return;
      modal.close();
    }
    function unsavedSources(filing=state){
      return filing.rows.filter(row=>{
        const saved=workspace().tasks.find(item=>item.id===row.taskId);
        return row.supplierId&&row.status!=='saved'&&!saved?.procurement?.cancelledPoLine&&changed(row,saved);
      });
    }
    function next(filing=state){
      if(!filing?.running||filing.current||filing.needsReadback||api.savePending())return;
      const detached=filing===background;
      const candidates=unsavedSources(filing);
      const reject=(message,row=candidates[0])=>{if(detached)finishBackgroundFailure(message,row?.key);else pause(message);};
      const locked=candidates.find(row=>rowLocked(row,filing));
      if(locked){reject('The P.O. is read-only. Use the pencil to amend it if Finance permits.',locked);return;}
      const problem=validate(filing,workspace());if(problem){reject(problem);return;}
      // Decreases first make room for increases and new supplier sources without inventing extra stock.
      candidates.sort((a,b)=>{const rank=row=>!row.taskId?2:Number(row.qty)<(workspace().tasks.find(s=>s.id===row.taskId)?.procurement?.totalCtn||0)?0:1;return rank(a)-rank(b);});
      const row=candidates[0];
      if(!row){
        if(detached){feedback.set(filing.rootId,{label:'Saved',tone:'complete'});background=null;api.cache();return;}
        state.running=false;state.dirty=false;state.reopen=false;
        api.cache();closeSavedSplit();api.status('No changes to save');return;
      }
      const root=rootTask(filing),rootDraft=filing.rows.find(item=>item.taskId===filing.rootId),initializeRoot=!row.taskId&&!root.procurement?.revision&&!root.procurement?.totalCtn&&!root.po&&!root.archived&&!root.salesInvoiceLocked&&!root.salesInvoiceNumber&&!root.warehouse&&!(root.inc>0)&&!api.financeLocked?.(root.id)&&!workspace().tasks.some(item=>item.customerDemandTaskId===root.id)&&rootDraft?.version===root.editVersion;
      if(!row.taskId&&!root.procurement?.totalCtn&&!root.procurement?.cancelledPoLine&&!initializeRoot){reject('The first source changed or is locked. Your draft is retained. Review before saving.');return;}
      const saved=workspace().tasks.find(item=>item.id===row.taskId)||(initializeRoot?root:null),taskId=row.taskId||(initializeRoot?root.id:null),input=taskId?{taskId,version:initializeRoot?root.editVersion:row.version,planRevision:saved.procurement?.revision||'',totalCtn:Number(row.qty),reason:filing.reason||(saved?.po&&row.amending?'PO amendment':''),extraKind:row.extraKind,supplierId:row.supplierId,prices:values(row),draftPlan:!saved.po}:{parentTaskId:filing.rootId,version:workspace().sourcesVersion,supplierId:row.supplierId,poNumber:'',draftPlan:true,quantity:Number(row.qty),prices:values(row),reason:filing.reason};
      input.costing=calculation(row);input.prices=input.costing.prices;input.transportMode=row.transportMode;if(!taskId&&row.supplyPurpose)input.supplyPurpose=row.supplyPurpose;
      if(filing.batchId){input.shipmentBatchId=filing.batchId;input.shipmentBatchVersion=filing.batchVersion;}
      filing.current=row.key;
      if(!detached){filing.issue='Saving '+(filing.rows.indexOf(row)+1)+'…';api.cache();render();}
      const sent=api.mutate('PURCHASE_SAVE_REQUEST',{operation:taskId?'PLAN':'ADD_SOURCE',input,allocationRowKey:row.key,allocationRootId:filing.rootId,...(initializeRoot?{allocationInitializeRoot:true}:{})},detached);
      if(sent===false)reject('Could not retain the save. The supplier draft is available for review.');
    }
    function pause(message){state.issueTone='problem';state.running=false;state.current=null;state.issue=message;state.reopen=true;api.cache();if(api.modal().classList.contains('supplier-allocation-dialog'))render();api.status(message,true);}
    const backgroundMatches=current=>background&&current?.allocationRootId===background.rootId&&current.allocationRowKey===background.current;
    function syncSupplierActions(){
      const modal=api.modal();
      const discard=modal.querySelector('#discardSupplierAllocation');
      const save=modal.querySelector('#applySupplierAllocation');
      if(discard){discard.hidden=!hasUnsavedChanges();discard.disabled=Boolean(state.running||state.current||api.savePending());}
      if(save)save.textContent=state.rows.some(row=>row.amending)?'Save Changes':'Save Draft';
      for(const control of modal.querySelectorAll('[data-allocation-cancel-po]')){
        const row=state.rows.find(item=>item.key===control.dataset.allocationCancelPo);
        if(!row)continue;
        const saved=workspace().tasks.find(item=>item.id===row.taskId),issue=cancellationBlocker(row,saved);
        control.disabled=Boolean(issue);control.title=issue||'Cancel P.O. Line';
        const reason=control.nextElementSibling;
        if(reason){reason.hidden=!issue;reason.textContent=issue;}
      }
    }
    function syncSaveButton(){
      if(!state||!api.modal().open||!api.modal().classList.contains('supplier-allocation-dialog'))return;
      const button=api.modal().querySelector('#applySupplierAllocation');
      if(!button)return;
      button.disabled=api.allowWrite?.()===false||state.running||Boolean(state.requiresReview)||Boolean(api.savePending()&&!background&&!api.stockWriting());
      syncSupplierActions();
      paintReferences();
    }
    function pump(){
      while(!api.savePending()&&!api.stockReading()){
        if(!background)background=queued.shift()||null;
        if(!background||background.needsReadback||background.current)return;
        next(background);
        if(background)return;
      }
    }
    function startBackgroundSave(){
      const filing={...state,running:true,dirty:true,reopen:false,issue:'',issueTone:''};
      queued.push(filing);
      const draft=state;
      state=null;
      if(!api.cache()){state=draft;queued.pop();state.issue='Could not retain the supplier draft. Keep this window open and try again.';state.issueTone='problem';render();return;}
      feedback.delete(filing.rootId);
      closeSavedSplit();
      api.paintSave();
      pump();
      api.paintSave();
    }
    function confirmSource(filing,row,completed,result){
      if(completed.allocationInitializeRoot){
        for(const other of filing.rows.filter(item=>item!==row&&item.taskId===filing.rootId)){other.taskId=null;other.version=null;}
        row.taskId=filing.rootId;
      }
      row.taskId=row.taskId||result?.sourceTaskId;
      if(!row.taskId)return false;
      row.status='saved';row.amending=false;row.auto=false;filing.current=null;
      return true;
    }
    function receipt(completed,result){
      if(completed?.input?.cancelPoLine&&state&&completed.allocationRootId===state.rootId&&completed.allocationRowKey===state.current){
        state=null;
        if(api.atOrigin())closeSavedSplit();
        api.cache();
        return true;
      }
      if(backgroundMatches(completed)){
        const row=background.rows.find(item=>item.key===background.current);
        if(!row||!confirmSource(background,row,completed,result))return false;
        background.needsReadback=true;
        if(!unsavedSources(background).length)feedback.set(background.rootId,{label:'Saved',tone:'complete'});
        return true;
      }
      if(!state||completed?.allocationRootId!==state.rootId||completed.allocationRowKey!==state.current)return false;
      const row=state.rows.find(item=>item.key===state.current);
      if(!row)return false;
      if(!confirmSource(state,row,completed,result))return false;
      if(!unsavedSources().length){
        const confirmed=state.rows.filter(item=>item.status==='saved'&&item.taskId);
        confirmedSplits.set(state.rootId,{rows:confirmed,focusId:row.taskId});
        state.running=false;state.dirty=false;state.reopen=false;
        if(api.atOrigin())closeSavedSplit();
        api.status('Saved · Updating list…',false,true);
      }else{
        state.dirty=true;state.issueTone='complete';
        state.issue='Source saved · Checking the latest data…';
        if(!api.atOrigin()){state.running=false;state.reopen=false;state.issue='Source saved · Other drafts retained';}
        const issue=document.querySelector('#allocationIssue');
        if(issue){issue.textContent=state.issue;issue.className='allocation-issue complete';}
        api.status(state.issue,false,true);
      }
      api.cache();return true;
    }
    function receivedWorkspace(){
      let finished=null;
      for(const [rootId,split] of confirmedSplits){
        const savedRows=split.rows.map(row=>workspace().tasks.find(task=>task.id===row.taskId));
        if(savedRows.some(row=>!row))continue;
        const matches=split.rows.every((row,index)=>!changed(row,savedRows[index]));
        confirmedSplits.delete(rootId);
        if(finished?.matches!==false)finished={...split,matches};
      }
      if(confirmedSplits.size){
        api.status('Saved · Refresh to verify the latest sources.',true);
      }else if(finished){
        api.status(finished.matches?'Saved':'Saved · Review updated source',!finished.matches,finished.matches);
        if(finished.matches&&!api.modal().open)api.returnToSource?.(finished.focusId);
      }
      if(background&&!api.savePending()){
        const filing=background;
        if(filing.current){
          finishBackgroundFailure('The last save has no confirmed receipt. Review the source before retrying.',filing.current,true);
        }else{
          filing.needsReadback=false;
          for(const row of filing.rows.filter(row=>row.status==='saved')){
            const saved=workspace().tasks.find(task=>task.id===row.taskId);
            if(!saved||changed(row,saved)){
              finishBackgroundFailure('A confirmed source could not be verified. Review the saved quantities and retained draft.',row.key,true);
              break;
            }
            row.version=saved.editVersion;
          }
          if(background===filing&&filing.batchId){
            const root=rootTask(filing);
            if(!root?.batchEntitlements?.some(batch=>batch.id===filing.batchId))finishBackgroundFailure('The shipment batch changed. Review the retained draft.');
            else if(filing.rows.some(row=>row.status==='saved'))filing.batchVersion=root.batchAllocationVersion;
            else if(filing.batchVersion!==root.batchAllocationVersion)finishBackgroundFailure('The shipment batch changed. Review the retained draft.');
          }
        }
      }
      pump();
      api.paintSave();
      if(!state||!state.dirty||state.company!==workspace()?.company)return;
      for(const row of state.rows.filter(row=>row.status==='saved')){const saved=workspace().tasks.find(task=>task.id===row.taskId);if(!saved){pause('The saved source could not be reloaded. Review before submitting anything else.');return;}if(changed(row,saved)){pause('The latest saved values differ from this submission. Your draft is retained for review.');return;}row.version=saved.editVersion;}
      if(state.batchId&&!state.current)state.batchVersion=rootTask().batchAllocationVersion;
      if(state.running){next();return;}
      if(state.reopen&&!api.savePending()){state.reopen=false;render();}
    }
    function finishBackgroundFailure(message,key=background.current,requiresReview=false){
      const filing=background;
      background=null;
      const line=filing.rows.findIndex(row=>row.key===key)+1;
      filing.running=false;
      filing.current=null;
      filing.needsReadback=false;
      filing.issue=(line?'Supplier line '+line+' · ':'')+message;
      filing.issueTone='problem';
      filing.failedRow=key||null;
      filing.requiresReview=requiresReview;
      filing.reopen=true;
      parkedDrafts.set(draftKey(filing),filing);
      feedback.set(filing.rootId,{label:line?'Save failed · Supplier line '+line:'Save failed · Review draft',tone:'problem'});
      api.cache();
    }
    function rejected(current,message,definite){
      if(backgroundMatches(current)){
        if(definite){finishBackgroundFailure(message,current.allocationRowKey);if(queued.length)api.refresh();}
        return;
      }
      if(state&&current?.allocationRootId===state.rootId){state.running=false;state.issueTone=definite?'problem':'pending';const line=state.rows.findIndex(row=>row.key===current.allocationRowKey)+1;state.issue=(line>0?'Supplier line '+line+' · ':'')+message;state.reopen=true;if(definite)state.current=null;api.cache();if(definite&&api.modal().classList.contains('supplier-allocation-dialog'))render();}}
    const referenceContext=row=>JSON.stringify([row.supplierId,row.raw,row.version,row.mode,row.moneySource,row.qty,row.paid,row.free,row.amount]);
    function canCatchCost(row) {
      return row.supplierId || (row.taskId === state.rootId && row.priceOrigin === 'WAITING');
    }
    function paintReferences(){
      if(!state||!api.modal().open||!api.modal().classList.contains('supplier-allocation-dialog'))return;
      for(const row of state.rows){if(workspace().tasks.find(item=>item.id===row.taskId)?.po)continue;const button=document.querySelector('[data-allocation-catch="'+row.key+'"]');if(!button)continue;const done=caughtRows.has(row.key),loading=referenceRequest?.session===referenceSession&&referenceRequest.key===row.key;
        button.disabled=state.running||Boolean(state.current)||api.savePending()||rowLocked(row)||!canCatchCost(row)||Boolean(referenceRequest)||done;
        button.className='allocation-hand'+(loading?' loading':done?' complete':'');button.ariaDescription=loading?'Refreshing cost…':done?'Cost updated in the calculator':'Catch Cost';button.setAttribute?.('aria-busy',loading?'true':'false');
        button.innerHTML=loading?'<span class="allocation-cost-spinner" aria-hidden="true"></span>':done?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10v11H3V10zM7 10l5-7c1-1 3 0 3 2l-1 5h5a2 2 0 0 1 2 2l-2 7a3 3 0 0 1-3 2H7"/></svg>':api.handIcon();
      }
    }
    function reference(key){
      const row=state?.rows.find(item=>item.key===key);if(!row||state.running||state.current||api.savePending()||referenceRequest||caughtRows.has(key)||rowLocked(row)||workspace().tasks.find(item=>item.id===row.taskId)?.po||!canCatchCost(row)||!api.modal().open)return;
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

    const chartDate = new Intl.DateTimeFormat('en-GB', {
      timeZone:'Asia/Kuala_Lumpur', day:'2-digit', month:'short'
    });
    const hasNetPrice=price=>Number.isFinite(price)&&price>0;
    const paidHistoryMarkup=()=>`
      <section id="paidPurchaseHistory" class="paid-history-panel" aria-labelledby="paidPurchaseHistoryTitle" hidden>
        <div class="paid-history-chart">
          <div class="paid-history-heading">
            <div><h2 id="paidPurchaseHistoryTitle">Purchase Price History<span class="purchase-wide-only"> 采购价历史</span></h2><p>Net carton price · MYR/CTN</p></div>
            <div class="paid-history-legend" aria-label="Price movement">
              <span><i class="price-higher" aria-hidden="true"></i> Higher 上涨</span>
              <span><i class="price-equal" aria-hidden="true"></i> Same 持平</span>
              <span><i class="price-lower" aria-hidden="true"></i> Lower 下降</span>
            </div>
          </div>
          <p role="status" data-paid-history-result>Loading paid purchase history…</p>
          <div class="paid-history-groups" hidden>
            <section class="paid-chart-series">
              <h3>Paid history<span class="purchase-wide-only"> 已付款</span> <span data-history-count></span></h3><p>Compared with the previous purchase</p>
              <div class="paid-chart-scroll" role="region" tabindex="0" aria-label="Historical net carton prices">
                <ol class="paid-chart-bars" data-paid-chart></ol>
              </div>
            </section>
            <section class="draft-chart-series">
              <h3>Current draft<span class="purchase-wide-only"> 当前草稿</span></h3><p data-latest-paid></p>
              <div class="paid-chart-scroll" role="region" tabindex="0" aria-label="Current draft net carton prices">
                <ol class="paid-chart-bars" data-draft-chart></ol>
              </div>
              <p data-draft-empty>No draft price entered.</p>
            </section>
          </div>
        </div>
        <section class="paid-history-records" hidden>
          <h3 id="paidHistoryRecords">Purchase Records<span class="purchase-wide-only"> 采购明细</span></h3><p>Latest 10 in the past 12 months · Finance confirmed</p>
          <div class="paid-history-grid" role="region" tabindex="0" aria-labelledby="paidHistoryRecords">
            <table class="paid-history-table"><thead><tr>${['P.O. Date','Our P.O.','Supplier','Customer','Qty CTN','List Price','Disc.1','Disc.2','Disc.3','Net MYR/CTN'].map(label=>'<th scope="col">'+label+'</th>').join('')}</tr></thead><tbody></tbody></table>
          </div>
        </section>
      </section>`;

    function drawHistoryBars(element, rows, max, draft=false) {
      const labels={higher:'Higher',equal:'Same',lower:'Lower',initial:'No comparison price'};
      element.style.setProperty('--bar-count', rows.length || 1);
      element.innerHTML=rows.map(({price,label,title,baseline})=>{
        const amount=money(price);
        const tone=baseline===undefined?'initial':amount===money(baseline)?'equal':price>baseline?'higher':'lower';
        const height=100*price/max;
        const outside=height<20||amount.length>(draft?5:6);
        return `<li class="paid-chart-slot" title="${esc(title+' · MYR '+amount+'/CTN · '+labels[tone])}">
          <div class="paid-chart-track"><div class="paid-chart-bar price-${tone}${outside?' price-label-outside':''}" style="--bar-size:${height}%"><span>${esc(amount)}</span></div></div>
          <span class="paid-chart-label">${esc(label)}</span></li>`;
      }).join('');
    }

    function paintPaidHistoryChart(view=paidHistoryView) {
      if(!view?.open||!view.entries||!view.panel?.isConnected||view.context!==state)return;
      const latest=view.entries.find(row=>hasNetPrice(row.netCostCtn))?.netCostCtn;
      const dated=view.entries.filter(row=>hasNetPrice(row.netCostCtn)&&Number.isFinite(Date.parse(row.purchaseDate))).reverse();
      const historical=dated.map((row,index)=>({
        price:row.netCostCtn, baseline:dated[index-1]?.netCostCtn,
        label:chartDate.format(new Date(row.purchaseDate)), title:dateOrDash(row.purchaseDate)+' · '+row.purchaseOrderNo
      }));
      const drafts=[];
      const suppliers=workspace().suppliers;
      for(const row of state.rows){
        if(!row.supplierId||row.hidden||rowLocked(row))continue;
        const price=calculation(row).averageCostCtn;
        if(!hasNetPrice(price))continue;
        const supplier=suppliers.find(item=>item.id===row.supplierId);
        drafts.push({price,baseline:latest,label:supplier?.shortName||supplier?.name||row.supplierId,title:supplier?.name||row.supplierId});
      }
      const max=Math.max(1,...historical.map(row=>row.price),...drafts.map(row=>row.price))*1.03;
      const panel=view.panel;
      const paidList=panel.querySelector('[data-paid-chart]'), draftList=panel.querySelector('[data-draft-chart]');
      panel.querySelector('.paid-history-groups').hidden=!historical.length&&!drafts.length;
      panel.querySelector('.paid-chart-series').hidden=!historical.length;
      panel.querySelector('[data-history-count]').textContent=historical.length;
      panel.querySelector('[data-latest-paid]').textContent=latest===undefined?'No paid price to compare':'Compared with last paid · MYR '+money(latest);
      draftList.parentElement.hidden=!drafts.length;
      panel.querySelector('[data-draft-empty]').hidden=Boolean(drafts.length);
      drawHistoryBars(paidList,historical,max);
      drawHistoryBars(draftList,drafts,max,true);
    }

    function mountPaidHistory(previous) {
      const dialog=api.modal();
      const toggle=dialog.querySelector('[data-open-paid-history]');
      const panel=dialog.querySelector('#paidPurchaseHistory');
      const view=previous||{context:state,open:false,entries:null,loading:false,error:false};
      const events=new AbortController();
      Object.assign(view,{panel,events});
      paidHistoryView=view;

      function show() {
        const result=panel.querySelector('[data-paid-history-result]');
        const records=panel.querySelector('.paid-history-records');
        const entries=view.entries;
        toggle.setAttribute('aria-expanded',String(view.open));
        toggle.setAttribute('aria-label',view.open?'Hide purchase price history':'Show purchase price history');
        toggle.title=toggle.getAttribute('aria-label');
        panel.hidden=!view.open;
        if(!view.open)return;
        result.hidden=Boolean(entries?.length);
        result.textContent=view.error?'History unavailable. Close and reopen to retry.':
          entries?'No paid purchase history in the last 12 months.':'Loading paid purchase history…';
        records.hidden=!entries?.length;
        if(entries?.length) records.querySelector('tbody').innerHTML=entries.map(historyRow).join('');
        paintPaidHistoryChart(view);
      }

      toggle.onclick=async()=>{
        view.open=!view.open;
        show();
        if(!view.open)return;
        panel.scrollIntoView({block:'nearest'});
        if(view.entries||view.loading)return;
        view.loading=true;view.error=false;show();
        try{
          const {company,rootId}=view.context;
          const reply=await api.read('PURCHASE_PAID_HISTORY_REQUEST',{taskId:rootId});
          if(reply.company!==company||reply.taskId!==rootId||!Array.isArray(reply.entries))throw Error();
          const sortTime=entry=>Date.parse(entry.purchaseDate)||Date.parse(entry.lockedAt)||0;
          view.entries=reply.entries.slice().sort((a,b)=>sortTime(b)-sortTime(a)).slice(0,10);
        }catch{
          view.error=true;
        }finally{
          view.loading=false;
          if(paidHistoryView===view&&view.context===state&&dialog.open&&view.panel.isConnected){
            view.render();
            if(view.open&&document.activeElement===view.toggle)view.panel.scrollIntoView({block:'nearest'});
          }
        }
      };
      Object.assign(view,{toggle,render:show});
      dialog.addEventListener('cancel',event=>{
        if(!view.open)return;
        event.preventDefault();view.open=false;show();toggle.focus({preventScroll:true});
      },{signal:events.signal});
      dialog.addEventListener('close',()=>{
        if(dialog.open)return;
        events.abort();
        if(paidHistoryView===view)paidHistoryView=null;
      },{signal:events.signal});
      show();
    }

    function applyReference(row){const ref=row.pendingReference;if(!ref||ref.context!==referenceContext(row)||rowLocked(row))return;for(const name of priceKeys){row.raw[name]=displayPrice(ref.prices[name],name);row.originalRaw[name]=row.raw[name];row.originalPrices[name]=ref.prices[name];}row.moneySource='PRICES';row.reference={at:ref.at,source:ref.source};row.priceOrigin=ref.source;row.pendingReference=null;row.manual=[];row.edited=[];row.status='draft';state.dirty=true;api.cache();if(api.modal().classList.contains('supplier-allocation-dialog'))renderRows();}
    function confirmWithdrawal(control,row,saved){
      if(document.querySelector('.withdraw-plan-confirm[open]'))return;
      const selectedState=state;
      const supplier=workspace().suppliers.find(item=>item.id===saved.supplierId);
      const name=supplier?.shortName||supplier?.name||'this supplier';
      const prompt=document.createElement('dialog');
      prompt.className='withdraw-plan-confirm';
      prompt.setAttribute('aria-labelledby','withdraw-plan-confirm-title');
      prompt.innerHTML='<h2 id="withdraw-plan-confirm-title">Withdraw plan?</h2><p>Withdraw '+esc(saved.procurement.totalCtn)+' CTN from '+esc(name)+'. Customer demand stays the same.</p><div><button type="button" class="btn" autofocus>Cancel</button><button type="button" class="btn withdraw-confirm-action">Withdraw Plan</button></div>';
      const [cancel,confirm]=prompt.querySelectorAll('button');
      cancel.addEventListener('click',()=>prompt.close());
      confirm.addEventListener('click',()=>{
        const current=workspace().tasks.find(item=>item.id===saved.id);
        prompt.close();
        if(state!==selectedState||!current||!mayWithdraw(row,current)||current.editVersion!==saved.editVersion||current.procurement.revision!==saved.procurement.revision)return;
        api.mutate('PURCHASE_SAVE_REQUEST',{operation:'PLAN',input:{
          taskId:saved.id,version:saved.editVersion,planRevision:saved.procurement.revision,withdraw:true
        }});
      });
      prompt.addEventListener('close',()=>{prompt.remove();if(control.isConnected)control.focus({preventScroll:true});},{once:true});
      document.body.append(prompt);
      prompt.showModal();
    }
    function startPoLineCancellation(row,saved,control){
      const issue=cancellationBlocker(row,saved);
      if(issue){syncSupplierActions();api.status(issue,true);return;}
      if(hasUnsavedChanges())return requestDiscard(saved.id);
      confirmPoLineCancellation(row,saved,control);
    }
    function confirmPoLineCancellation(row,saved,control){
      if(document.querySelector('.withdraw-plan-confirm[open]'))return;
      const origin=state;
      const poRows=workspace().tasks.filter(item=>item.po===saved.po&&item.supplierId===saved.supplierId&&!item.procurement?.cancelledPoLine);
      const whole=poRows.length===1;
      const title=whole?'Cancel P.O.?':'Cancel P.O. Line?';
      const prompt=document.createElement('dialog');
      prompt.className='withdraw-plan-confirm supplier-action-confirm';
      prompt.setAttribute('aria-labelledby','po-line-cancel-title');
      const supplier=workspace().suppliers.find(item=>item.id===saved.supplierId);
      prompt.innerHTML='<header><h2 id="po-line-cancel-title">'+title+'</h2></header><section><div class="supplier-cancel-identity"><span><strong>'+esc(saved.name)+'</strong><small>'+esc(supplier?.shortName||supplier?.name||saved.supplierId)+' · '+esc(saved.po)+'</small></span><b>'+esc(saved.procurement.totalCtn)+' CTN</b></div><p>'+(whole?'This is the last line. ':'')+'Warehouse will stop waiting for these cartons.</p><label>Delivery status<select><option value="" disabled hidden selected>Select delivery status</option><option value="NOT_SENT">Order not sent to supplier</option><option value="SUPPLIER_CONFIRMED">Supplier confirmed no further delivery</option></select></label><p class="supplier-cancel-error" role="alert" hidden></p></section><footer class="supplier-confirm-actions"><button type="button" class="btn" autofocus>'+(control?'Keep P.O. Line':'Back to Edit')+'</button><button type="button" class="btn withdraw-confirm-action" disabled>'+(whole?'Cancel P.O.':'Cancel P.O. Line')+'</button></footer>';
      const [keep,confirm]=prompt.querySelectorAll('button');
      const delivery=prompt.querySelector('select');
      delivery.addEventListener('change',()=>{confirm.disabled=!delivery.value;});
      keep.addEventListener('click',()=>prompt.close());
      confirm.addEventListener('click',()=>{
        const current=workspace().tasks.find(item=>item.id===saved.id);
        if(!delivery.value||confirm.disabled)return;
        const issue=state!==origin?'The supplier draft changed. Reopen the P.O. line.':
          cancellationBlocker(row,current)||(current.po!==saved.po||current.procurement.revision!==saved.procurement.revision?'The P.O. line changed. Reopen the confirmation.':'');
        if(issue){const message=prompt.querySelector('.supplier-cancel-error');message.hidden=false;message.textContent=issue;confirm.disabled=true;return;}
        prompt.close();
        state.running=true;state.current=row.key;
        if(api.mutate('PURCHASE_SAVE_REQUEST',{operation:'PLAN',allocationRowKey:row.key,allocationRootId:state.rootId,input:{taskId:saved.id,cancelPoLine:true,cancelPoSelection:true,poNumber:saved.po,deliveryConfirmation:delivery.value,cancelWholePo:whole,lines:[{taskId:saved.id,version:row.version,planRevision:saved.procurement.revision}]}})===false)pause('The cancellation could not be sent. Your draft is retained.');
      });
      prompt.addEventListener('close',()=>{prompt.remove();if(control?.isConnected)control.focus({preventScroll:true});},{once:true});
      document.body.append(prompt);prompt.showModal();
    }
    function click(control){
      if(control.id==='discardSupplierAllocation')return requestDiscard();
      if(control.dataset.allocationCancelPo){
        const row=state?.rows.find(item=>item.key===control.dataset.allocationCancelPo);
        if(row)startPoLineCancellation(row,workspace().tasks.find(item=>item.id===row.taskId),control);
        return true;
      }
      if(control.hasAttribute('data-mobile-foc')){
        const mode=control.closest('[data-allocation-row]')?.querySelector('[data-allocation-field="mode"]');
        if(mode&&!mode.disabled){mode.value=mode.value==='FOC'?'NORMAL':'FOC';edit({target:mode});}
        return true;
      }
      if(control.dataset.withdrawPlan){
        const row=state?.rows.find(item=>item.key===control.dataset.withdrawPlan);
        const saved=row&&workspace().tasks.find(item=>item.id===row.taskId);
        if(!saved||!mayWithdraw(row,saved))return true;
        confirmWithdrawal(control,row,saved);
        return true;
      }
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
      if(control.id==='applySupplierAllocation'){if(api.allowWrite?.()===false)return true;if(!state||state.running||state.current||state.requiresReview||api.savePending()&&!background&&!api.stockWriting())return true;
        const candidates=unsavedSources();
        const zero=candidates.find(row=>row.amending&&/^0+$/.test(row.qty.trim()));
        if(zero){
          const saved=workspace().tasks.find(item=>item.id===zero.taskId);
          const issue=candidates.length!==1?'Save other edits before cancelling a P.O. line.':cancellationBlocker(zero,saved);
          if(issue){pause(issue);return true;}
          confirmPoLineCancellation(zero,saved);return true;
        }
        const problem=validate(state,workspace());if(problem){state.issueTone='problem';state.issue=problem;document.querySelector('#allocationIssue').className='allocation-issue problem';document.querySelector('#allocationIssue').textContent=problem;return true;}
        if(api.canQueueSave?.()&&unsavedSources().length){startBackgroundSave();return true;}
        state.running=true;state.reopen=true;next();
        return true;}
      return false;
    }
    function purchaseOrdersRead(){
      const modal=api.modal();
      if(state&&!state.running&&!state.current&&modal.open&&modal.classList.contains('supplier-allocation-dialog')&&modal.querySelector('[data-po-read-status]'))render();
    }
    function refreshReceiptLocks(){
      if(!state||!api.modal().open||!api.modal().classList.contains('supplier-allocation-dialog'))return;
      syncSupplierActions();
      let locked=false;
      for(const row of state.rows){const saved=workspace().tasks.find(item=>item.id===row.taskId);if(!receiptQuantityLocked(saved))continue;locked=true;for(const name of ['qty','paid','free','mode'])document.querySelectorAll('[data-allocation-row="'+row.key+'"] [data-allocation-field="'+name+'"]').forEach(field=>{field.disabled=true;field.title='Saved PO: '+saved.procurement.totalCtn+' CTN · Quantity locked after receipt';});}
      const holder=document.querySelector('#allocationConfirmations');if(locked&&holder&&!holder.querySelector('.receipt-quantity-lock')){const notice=document.createElement('p');notice.className='allocation-lock-notice receipt-quantity-lock';notice.textContent='🔒 Quantity is locked after receipt.';holder.append(notice);}
    }
    function serialize(){
      const parked=[...parkedDrafts.values()].filter(item=>item.dirty||item.running).map(item=>copy(item));
      const stored={company:api.company(),parkedDrafts:parked,background:background?copy(background):null,queued:copy(queued)};
      if(state?.dirty||state?.running)return {...copy(state),...stored};
      return parked.length||background||queued.length?stored:null;
    }
    function restore(saved){
      if(!saved||saved.company!==api.company())return;
      saved=copy(saved);
      if(saved.background?.company===api.company()&&Array.isArray(saved.background.rows))background=saved.background;
      for(const filing of saved.queued||[]){if(filing.company===api.company()&&filing.rootId&&Array.isArray(filing.rows)&&!filing.current)queued.push(filing);}
      delete saved.background;delete saved.queued;
      for(const context of [saved,...(saved.parkedDrafts||[])])for(const row of context.rows||[])row.amending=false;
      for(const item of saved.parkedDrafts||[]){if(item.company!==api.company()||!Array.isArray(item.rows)||!item.rootId)continue;const draft=copy(item);draft.running=false;draft.current=null;draft.reopen=true;parkedDrafts.set(draftKey(draft),draft);if(item.issueTone==='problem')feedback.set(item.rootId,{label:'Save failed · Review draft',tone:'problem'});}
      if(Array.isArray(saved.rows)){state=copy(saved);delete state.parkedDrafts;parkedDrafts.delete(draftKey(state));state.running=false;state.reopen=true;if(!api.savePending())state.current=null;state.issueTone='pending';state.issue='Draft restored. Review and apply it when ready.';}
    }
    const backgroundSaving=()=>Boolean(background||queued.length);
    const taskStatus=id=>feedback.get(id)||(background?.rootId===id||queued.some(filing=>filing.rootId===id)?{label:'Saving…',tone:'pending'}:undefined);
    function sourceHasDraft(context,id){
      return Boolean(context?.dirty&&context.rows.some(row=>row.taskId===id&&changed(row,workspace().tasks.find(saved=>saved.id===id))));
    }
    function editableSourceDraft(id){
      return [state,...parkedDrafts.values()].find(context=>!context?.running&&!context?.current&&sourceHasDraft(context,id));
    }
    function cancelSourceDraft(id){
      const draft=editableSourceDraft(id),saved=workspace().tasks.find(item=>item.id===id);
      if(!draft||!saved||api.savePending()||background||queued.length||saved.procurementSavePending)return false;
      const index=draft.rows.findIndex(row=>row.taskId===id);
      if(index<0||!api.confirm('Cancel draft for '+saved.name+'? Only unsaved changes to this supplier line will be discarded. The saved P.O. stays unchanged.'))return false;
      const previous=draft.rows[index],key=draftKey(draft),current=state===draft;
      draft.rows[index]=rowDraft(saved,previous.key);
      const keep=draft.rows.some(row=>row!==draft.rows[index]&&row.status!=='saved'&&(!row.taskId||changed(row,workspace().tasks.find(task=>task.id===row.taskId))));
      if(!keep){if(current)state=null;else parkedDrafts.delete(key);}
      if(!api.cache()){
        draft.rows[index]=previous;
        if(current)state=draft;else parkedDrafts.set(key,draft);
        return false;
      }
      if(!keep)feedback.delete(draft.rootId);
      api.paintSave();
      return true;
    }
    function pendingSource(id){
      const filing=background?.rootId===id?background:queued.find(item=>item.rootId===id);
      if(!filing)return null;
      const rows=filing.rows.filter(row=>row.supplierId&&Number(row.qty)>0);
      const label=row=>workspace().suppliers.find(s=>s.id===row.supplierId)?.shortName||row.supplierId;
      if(rows.length&&rows.every(row=>row.supplierId===rows[0].supplierId))return label(rows[0])+' '+rows.map(row=>Number(row.qty)).join(' + ');
      return rows.map(row=>label(row)+' '+Number(row.qty)).join(' + ');
    }
    return {open,click,edit,format,keyDown,requestClose,receipt,rejected,receivedWorkspace,purchaseOrdersRead,refreshReceiptLocks,serialize,restore,syncSaveButton,backgroundSaving,taskStatus,sourceDirty:id=>[state,background,...queued,...parkedDrafts.values()].some(context=>sourceHasDraft(context,id)),hasEditableSourceDraft:id=>Boolean(editableSourceDraft(id)),cancelSourceDraft,pendingSource,awaitingReadback:()=>confirmedSplits.size>0||Boolean(background?.needsReadback)||queued.length>0,dirty:()=>Boolean(backgroundSaving()||state?.dirty||state?.running||[...parkedDrafts.values()].some(item=>item.dirty||item.running))};
  }
  window.purchaseSupplierAllocation={create,validate,values,net,rowDraft,changed,calculation};
})();
