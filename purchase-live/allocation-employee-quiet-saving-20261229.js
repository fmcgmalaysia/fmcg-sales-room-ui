/* Master CMS only. No fixture data and no browser business-record persistence. */
(() => {
  const app = document.querySelector('#app'), status = document.querySelector('#liveStatus'), modal = document.querySelector('#modal');
  const allocationLink=document.querySelector('nav [data-view="allocation-s3"]');
  function setAllocationMenu(authorized){
    if(!allocationLink)return;
    allocationLink.disabled=!authorized;
    allocationLink.title=authorized?'':'Checking Purchase access';
  }
  const workspaceViewKey = 'fmcg-purchase-workspace-view-v1';
  const workspaceViews = new Set(['dashboard','active','allocation-s3','po','payments','pohistory','history','suppliers','stock']);
  let startupView = restoreWorkspaceView(), returnSourceId = '';
  const locationStore = window.masterWorkroomLocation;
  const rememberedCompany = locationStore.read('purchase')?.company;
  let company = rememberedCompany || startupView?.company || 'NCT', view = 'dashboard', customerId = '', data = null, pending = null, query = '', costRetry = null;

  function restoreWorkspaceView(){
    try{
      const saved=JSON.parse(sessionStorage.getItem(workspaceViewKey)||'null');
      if(!['NCT','GHR'].includes(saved?.company)||typeof saved.memberId!=='string'||typeof saved.customerId!=='string')return null;
      const previousView=workspaceViews.has(saved.view)?saved.view:(saved.active===true?'active':'dashboard');
      return {...saved,view:previousView};
    }catch{return null;}
  }
  function rememberWorkspaceView(){
    if(data?.company!==company||typeof data.staff?.memberId!=='string'||!workspaceViews.has(view))return;
    try{
      sessionStorage.setItem(workspaceViewKey,JSON.stringify({company,memberId:data.staff.memberId,view,active:view==='active',customerId:view==='active'?activeCustomer:''}));
    }catch{}
  }

  const companyWorkspaces = new Map();
  let workspaceMemberId, cachedCompany = false;
  window.addEventListener('message', ({source, data: message}) => {
    if (source !== window.parent || message?.type !== 'HEADER_ACCOUNT_STATUS' || message.signedIn !== false) return;
    companyWorkspaces.clear();
    workspaceMemberId = undefined;
    setAllocationMenu(false);
    if (cachedCompany) {
      cachedCompany = false;
      pending = null;
      data = null;
      poData = null;
      app.textContent = 'Purchase access could not be confirmed.';
    }
  });
  // A cached company can be browsed immediately. Restore its pending save
  // state and current versions from the server before accepting commands.
  app.addEventListener('click', event => {
    if (!cachedCompany || event.target.closest('[data-dashboard-entry="true"],summary')) return;
    if (!event.target.closest('button,a,input,select,textarea,[role="button"]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  app.addEventListener('submit', event => {
    if (!cachedCompany) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  const workspaceScope = () => !desktopWorkspace.matches || purchaseHistoryView() ||
    ['po','payments','stock','suppliers'].includes(view) ? 'FULL' : 'CURRENT';

  const selectedDisplayRows=new Set();
  let inquiry=null;
  let displaySequenceDraft=null,displayOrderVersion=null;
  const displayRows=()=>window.purchaseDisplayRows;
  function discardRowOrderDraft(){
    if(savePending||!sequenceDraft)return;
    sequenceDraft=null;sequenceVersions=null;sequenceCustomerId='';displaySequenceDraft=null;displayOrderVersion=null;cacheDraft();
  }

  let savePending=null, supplierContext=null, dialogContext=null, sequenceDraft=null, sequenceVersions=null, dragId=null, highlightTimer=null, draftKey=null, restoredDraft=false;
  let saveInFlight=false, saveCheckPending=false,saveAttemptCount=null;
  let saveIssue='';
  let documentGuidePreparing=false;
  let stopWaitingReadback=null;
  const stopWaitingQueue=[];
  const stopWaitingProblems=new Map();
  function pendingStopWaiting(){
    const rows=new Map(stopWaitingQueue.map(job=>[job.rootId,{...job,label:'Queued…'}]));
    const updating=stopWaitingReadback;
    const saving=savePending?.stopWaitingPreview;
    if(updating?.company===company)rows.set(updating.rootId,{...updating,label:'Updating…'});
    if(saving)rows.set(saving.rootId,{...saving,label:saveInFlight?'Saving…':'Checking save…'});
    return rows;
  }
  function stopWaitingApproval(snapshot){
    const {row,item,demand,covered,toArrange}=snapshot;
    return JSON.stringify([row.id,row.po,row.supplierId,item.signature,item.revision,item.status,
      item.planned,item.accepted,item.quantity,item.receivingIssue,demand,covered,toArrange]);
  }
  function sendStopWaiting(job,snapshot){
    return mutate('PURCHASE_SAVE_REQUEST',{operation:'QUANTITY_CASE',stopWaitingPreview:{...job,version:snapshot.version},input:{
      action:'DECIDE',id:job.caseId,version:snapshot.version,supplierDeliveryDecision:'STOP',
      supplierDecision:'PENDING',customerShortfallRoute:'ALLOCATE',reason:'Stop waiting for the remaining delivery'
    }});
  }
  function queueStopWaiting(snapshot){
    const {row,item,toArrange}=snapshot;
    const job={caseId:item.id,sourceId:row.id,rootId:row.customerDemandTaskId||row.id,quantity:toArrange,
      caseRevision:item.revision,approval:stopWaitingApproval(snapshot)};
    if(pendingStopWaiting().has(job.rootId))return showStatus('Stop Waiting is already queued or saving for this product.');
    stopWaitingProblems.delete(job.rootId);
    if(!savePending&&!stopWaitingReadback&&!stopWaitingQueue.length)return sendStopWaiting(job,snapshot);
    stopWaitingQueue.push(job);
    if(!cacheDraft()){
      stopWaitingQueue.pop();
      document.getElementById('dialogError').textContent='This browser could not retain the queued confirmation.';
      return;
    }
    modal.close();
    render();
  }
  function pumpStopWaitingQueue(){
    if(savePending||stopWaitingReadback||busyStock()||allocationUi()?.backgroundSaving()||costRetry)return;
    let changed=false;
    while(stopWaitingQueue.length){
      const job=stopWaitingQueue.shift();
      const snapshot=receiptSnapshot(job.caseId);
      if(!canConfirmShortReceipt(snapshot)||snapshot.item.decision?.customerShortfallRoute==='SUPPORT_SPLIT'||
        stopWaitingApproval(snapshot)!==job.approval){
        stopWaitingProblems.set(job.rootId,'Receipt changed while queued. Review quantities.');
        changed=true;
        continue;
      }
      if(sendStopWaiting(job,snapshot))return;
      stopWaitingQueue.unshift(job);
      break;
    }
    if(changed){cacheDraft();if(view==='active')render();}
  }
  function paintStopWaitingRows(){
    const rows=pendingStopWaiting();
    for(const label of app.querySelectorAll('[data-stop-waiting-status]')){
      const job=rows.get(label.closest('tr').dataset.waitingFor);
      if(job&&label.textContent!==job.label)label.textContent=job.label;
    }
    for(const [rootId,problem] of stopWaitingProblems){
      const id=CSS.escape(rootId);
      for(const row of app.querySelectorAll('#taskRows tr:is([data-id="'+id+'"],[data-split-parent="'+id+'"])')){
        let label=row.querySelector('[data-stop-waiting-problem]');
        if(!label){
          const host=row.querySelector(window.matchMedia('(max-width:640px)').matches?'.mobile-card-description':'.product-stack')||row.querySelector('.product-stack');
          if(!host)continue;
          label=document.createElement('small');label.dataset.stopWaitingProblem='';label.className='allocation-task-status problem';
          label.setAttribute('role','status');host.append(label);
        }
        if(label.textContent!==problem)label.textContent=problem;
      }
    }
  }
  let saveOrigin=null,saveDialog=null,sequenceCustomerId='';
  let supplierAllocation=null;
  let dashboardCategory='all',dashboardQuery='',dashboardSelected='',dashboardEntryAction=null;
  const mobileDashboard = window.matchMedia('(max-width:640px)');
  let mobileCustomerQuery = '', supplierDirectoryQuery = '';
  const workspaceReadIntervalMs = 10000;
  let backgroundReadFailures = 0, nextBackgroundRead = 0, lastWorkspaceReadAt = 0;
  let issuedSplitSession=null;
  function allocationUi(previewOptions=null){if(!window.purchaseSupplierAllocation)return null;
    if(!previewOptions&&issuedSplitSession&&(modal.dataset.issuedSplit===issuedSplitSession.id||savePending?.operation==='AMEND_PO'))return issuedSplitSession.split;
    const options={workspace:()=>data,rowLabel:id=>{const index=roomRows().filter(row=>!row.procurementSource).findIndex(row=>row.id===id);return index<0?'':'ROW '+String(index+1).padStart(3,'0');},financeLocked:taskId=>{const task=data?.tasks.find(item=>item.id===taskId),order=poData?.orders.find(item=>item.taskIds.includes(taskId)),handoff=order?.procurementHandoff;return Boolean(task?.po&&!order||order?.procurementContentLocked||order?.invoiceChecked||order?.supplierAccount?.closed||handoff&&handoff.stage!=='LEGACY'&&!handoff.editable);},purchaseOrderStatus:taskId=>{
    const task=data?.tasks.find(item=>item.id===taskId);
    return !task?.po||poData?.orders.some(order=>order.taskIds.includes(taskId))?'known':poLoading?'checking':'unavailable';
  },poLineCancellationBlock:taskId=>{
    const row=data?.tasks.find(item=>item.id===taskId);
    const order=poData?.orders.find(item=>item.taskIds.includes(taskId));
    return row&&order?purchaseLineCancellationBlock(row,order)||
      (isPurchaseOrderLocked(order)?'Finance has locked this P.O.':''):'P.O. status unavailable. Refresh to check.';
  },checkPurchaseOrders:loadPurchaseOrders,openSourcing:id=>quantityCaseEditor(id,true),returnToSource:taskId=>{returnSourceId=taskId;},shortTime,company:()=>company,esc,num,status:showStatus,cache:cacheDraft,dialog:formDialog,modal:()=>modal,mutate,read:readOperation,savePending:()=>savePending,canQueueSave:()=>view==='active'&&(!savePending||detachedSplitSave()||stockWriting()),stockWriting,stockReading,refresh:()=>request(true,true,false),paintSave:paintSaveTracker,confirm:message=>window.confirm(message),atOrigin:()=>Boolean(saveOrigin&&view===saveOrigin.view&&customerId===saveOrigin.customerId&&activeCustomer===saveOrigin.activeCustomer&&modal.open&&saveDialog?.content===document.querySelector('#dialogContent')),handIcon:()=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 12V5a2 2 0 0 1 4 0v6-7a2 2 0 0 1 4 0v8-5a2 2 0 0 1 4 0v8c0 5-3 7-7 7h-1c-2 0-3-1-4-3l-4-6a2 2 0 0 1 3-2l3 3"/></svg>'};
    if(previewOptions)return window.purchaseSupplierAllocation.create({...options,...previewOptions});
    return supplierAllocation||(supplierAllocation=window.purchaseSupplierAllocation.create(options));
  }

  function saveTaskIds(current=savePending){const input=current?.input||{};return new Set([input.taskId,input.parentTaskId,input.sourceTaskId,...(input.taskIds||[]),...(input.edits||[]).map(item=>item.taskId)].filter(Boolean));}
  function taskSaveLocked(id){return Boolean(savePending&&saveTaskIds().has(id));}

  // Previews are never copied to the workspace. Only a confirmed read can replace its quantities.
  const stockJobs=new Map();
  const busyStock=()=>[...stockJobs.values()].some(job=>job.phase!=='problem');
  const stockWriting=()=>savePending?.operation==='ALLOCATE'&&stockJobs.get(savePending.input.taskId)?.phase==='sending';
  const stockReading=()=>[...stockJobs.values()].some(job=>job.phase==='checking');
  const stockProduct=task=>task&&JSON.stringify([task.barcode,task.packing,task.ea]);
  function productBusy(id){
    const task=data.tasks.find(t=>t.id===id),product=stockProduct(task);
    return [...stockJobs.values()].some(job=>job.phase!=='problem'&&job.product===product);
  }
  function stockPreview(context,input){
    if(context?.company!==company)throw Error('Check the current company before allocating.');
    const plan=window.customerAllocationPlan.planCustomerAllocation(context,input);
    const quote=window.customerAllocationPlan.quoteCustomerAllocation(context,input);
    if(!quote.useFree||!plan.changes.length)throw Error('Select available stock first.');
    return {qty:quote.useFree,expected:plan.changes.map(change=>({id:change.sourceTaskId,quantity:change.targets.find(target=>target.taskId===input.taskId)?.quantity})),signature:JSON.stringify([quote.demand,quote.physicalAssigned,quote.waiting,plan.changes])};
  }
  function queueStock(input,context){
    if (cachedCompany) return;
    const task=data.tasks.find(t=>t.id===input.taskId);
    if(context?.company!==company||!task||productBusy(task.id)||allocationUi()?.pendingSource(task.id))throw Error('Check the previous save for this product first.');
    const previous=stockJobs.get(task.id);
    const job={input,product:stockProduct(task),phase:'queued',...stockPreview(context,input)};
    stockJobs.set(task.id,job);
    if(!cacheDraft()){
      if(previous)stockJobs.set(task.id,previous);else stockJobs.delete(task.id);
      throw Error('Could not retain this draft. Keep the window open.');
    }
    modal.close();
    paintStockJobs();
    pumpStock();
  }
  function pumpStock(){
    if(savePending||stockReading()||allocationUi()?.backgroundSaving())return;
    for(const [id,job] of stockJobs){
      if(job.phase!=='queued')continue;
      try{
        const context=data.allocationContext;
        const input={...job.input,version:context.version};
        // A different product can change the shared version. Never silently change the selected lots.
        if(stockProduct(data.tasks.find(t=>t.id===id))!==job.product||
           input.useStockVersion!==context.useStockVersions?.[id]||
           stockPreview(context,input).signature!==job.signature)throw Error('Stock changed. Review your selection.');
        job.phase='sending';
        if(mutate('PURCHASE_SAVE_REQUEST',{operation:'ALLOCATE',input},true))return;
        throw Error('Keep this draft open and check storage.');
      }catch(error){
        job.phase='problem';job.error=error.message;cacheDraft();paintStockJobs();
      }
    }
  }
  function restoreStockJobs(jobs){
    for(const job of jobs||[]){
      if(!job?.input?.taskId||job.input.planMode!=='CUSTOMER'||job.input.borrow)continue;
      // A reload never submits a new write. Only the existing request may be checked.
      const id=job.input.taskId;
      if(job.phase==='queued'||job.phase==='sending'&&!(savePending?.operation==='ALLOCATE'&&savePending.input.taskId===id)){
        job.phase='problem';job.error='Review this draft before saving.';
      }
      stockJobs.set(id,job);
    }
  }
  function stockResult(current,error){
    if(current?.operation!=='ALLOCATE')return;
    const job=stockJobs.get(current.input.taskId);
    if(job?.phase!=='sending')return;
    job.phase=error?'problem':'checking';
    job.error=error||'';
  }
  function stockReadback(){
    if(!stockJobs.size)return;
    let changed=false;
    for(const [id,job] of stockJobs){
      if(job.phase!=='checking')continue;
      try{
        const context=data.allocationContext;
        if(context?.company!==company||!job.expected?.length||!job.expected.every(lot=>{
          const source=context.sources.find(s=>s.id===lot.id&&s.received===true);
          const target=source?.targets.find(t=>t.taskId===id);
          return target&&Number.isInteger(lot.quantity)&&target.quantity>=lot.quantity;
        }))continue;
        stockJobs.delete(id);changed=true;
      }catch{/* Missing or stale data cannot free a reservation. */}
    }
    if(changed)cacheDraft();
    if(stockReading()){
      document.getElementById('refresh').hidden=false;
      showStatus('Stock save received. Refresh to verify the allocation.',true);
    }
    paintStockJobs();
    pumpStock();
  }
  function paintStockJobs(){
    if(view!=='active')return;
    for(const row of app.querySelectorAll('#taskRows tr[data-id]')){
      const id=row.dataset.id,job=stockJobs.get(id);
      let label=row.querySelector('[data-stock-feedback]');
      row.toggleAttribute('data-stock-saving',Boolean(job&&job.phase!=='problem'));
      if(!job){label?.remove();continue;}
      const problem=job.phase==='problem';
      const cell=(!problem&&window.matchMedia('(max-width:640px)').matches&&row.querySelector('.mobile-card-description'))||row.querySelector(problem?'.product-stack':'.allocated-quantity')||row.querySelector('.supplier-cell');
      if(!cell)continue;
      if(label&&(label.parentElement!==cell||problem!==(label.tagName==='BUTTON'))){label.remove();label=null;}
      if(!label){
        label=document.createElement(problem?'button':'span');
        label.dataset.stockFeedback=id;
        if(problem)label.type='button';else label.setAttribute('role','status');
        cell.append(label);
      }
      label.className='stock-feedback '+(problem?'problem':'pending');
      label.textContent=(problem?'Review draft · ':job.phase==='checking'?'Checking · ':'Saving · ')+job.qty+' CTN';
      label.title=job.error||'Pending stock allocation';
    }
  }
  function reopenStock(id){
    const job=stockJobs.get(id);
    if(job?.phase!=='problem'||productBusy(id))return;
    const input=job.input;
    window.purchaseCustomerAllocation.instance.open(id,input.batchId,false,input.fulfilNow,input.shortfallRemainderRevision);
    if(!modal.open)return;
    const table=modal.querySelector('.stock-use-table');
    if(table){
      if(input.stockLots){
        for(const field of table.querySelectorAll('[data-stock-lot]')){
          const lot=input.stockLots.find(l=>l.sourceId===field.dataset.stockLot);
          if(lot){
            field.value=String(lot.quantity);
            const mobile=field.closest('td')?.querySelector('.mobile-stock-batch-actions');
            if(mobile){
              const input=mobile.querySelector('input');
              input.value=field.value;input.dispatchEvent(new Event('input'));
              mobile.querySelector('.mobile-stock-suggestion').textContent=field.value;
            }
          }
        }
      }else{
        const choice=table.querySelector('#selectLegacyStock');
        if(choice)choice.checked=true;
      }
      table.dispatchEvent(new Event('input',{bubbles:true}));
    }
    const error=modal.querySelector('#dialogError');
    if(error)error.textContent='Draft · '+job.qty+' CTN. '+job.error;
    const actions=modal.querySelector('.dialogfoot .actions');
    if(actions){
      const discard=document.createElement('button');
      discard.type='button';discard.className='btn';discard.textContent='Cancel Draft';
      discard.onclick=()=>{
        if(stockJobs.get(id)!==job||job.phase!=='problem'||!window.confirm('Discard this unsaved stock selection?'))return;
        stockJobs.delete(id);cacheDraft();paintStockJobs();modal.close();
      };
      actions.prepend(discard);
    }
  }


  function paintAllocationTaskStatus(){
    const editor=allocationUi();
    if(!editor||view!=='active')return;
    for(const row of app.querySelectorAll('#taskRows tr[data-id],#taskRows tr[data-split-parent]')){
      const taskId=row.dataset.id||row.dataset.splitParent;
      const supplier=editor.pendingSource(taskId);
      const entry=supplier?{tone:'pending',label:supplier+' CTN'}:editor.taskStatus(taskId);
      row.toggleAttribute('data-split-saving',Boolean(supplier));
      let label=row.querySelector('[data-allocation-task-status]');
      if(!entry||entry.tone==='complete'){label?.remove();continue;}
      const cell=(supplier&&window.matchMedia('(max-width:640px)').matches&&row.querySelector('.mobile-card-description'))||row.querySelector(entry.tone==='pending'?'.supplier-cell':'.product-stack');
      if(!cell){label?.remove();continue;}
      const tag=entry.tone==='problem'?'BUTTON':'SPAN';
      if(label&&label.tagName!==tag){label.remove();label=null;}
      if(!label){label=document.createElement(tag);label.dataset.allocationTaskStatus='';}
      if(label.parentElement!==cell)cell.append(label);
      if(tag==='BUTTON'){label.type='button';label.dataset.planTask=taskId;}
      else label.setAttribute('role','status');
      label.className='allocation-task-status '+entry.tone;
      if(supplier)label.setAttribute('aria-label','Saving...');else label.removeAttribute('aria-label');
      if(supplier){
        const head=row.querySelector('.supplier-plan-link .supplier-head,.mobile-card-action .supplier-head')?.cloneNode(true);
        const name=document.createElement('span');
        name.textContent='Saving...';
        label.replaceChildren(name);
        if(head){head.className='supplier-head pending';head.removeAttribute('data-self-collect');label.prepend(head);}
      }else label.textContent=entry.label;
    }
  }
  function showOnlySplitRowStatus(){
    return view==='active'&&(detachedSplitSave()||stockWriting()||savePending?.stopWaitingPreview&&[...app.querySelectorAll('[data-stop-waiting-preview]')].some(row=>row.dataset.waitingFor===savePending.stopWaitingPreview.rootId))&&saveInFlight&&saveAttemptCount===1&&!saveCheckPending&&!saveIssue;
  }
  function paintSaveTracker(){
    paintStopWaitingRows();
    allocationUi()?.syncSaveButton();paintAllocationTaskStatus();paintStockJobs();paintPaymentSubmitStatus();paintOperationStatus();const host=document.querySelector('#saveTracker');if(!host)return;const showTracker=Boolean(savePending)&&!showOnlySplitRowStatus();status.classList.toggle('save-pending',showTracker);host.hidden=!showTracker;if(!showTracker){host.innerHTML='';return;}if(isSupplierSave(savePending)){host.innerHTML='<span role="status">'+esc(supplierSavingText)+'</span>';return;}host.innerHTML='<span role="status">'+esc(saveDiagnostic(savePending,saveCheckPending||!saveInFlight?purchaseConfirmingText:operationFeedback(savePending)[0]))+'</span><div class="actions"><button class="btn" id="viewPendingSave">View save 查看保存</button>'+(!saveInFlight&&purchaseSaveCheck?.request===savePending&&purchaseSaveCheck.exhausted?'<button class="btn" id="retryPendingSave">Retry same save 重试原保存</button>':'')+'</div>';}
  // Keep the actual form nodes, including unsaved values, while read-only panels use the dialog.
  function parkSaveDialog(){const content=document.querySelector('#dialogContent');if(saveDialog?.content!==content||typeof document.createElement!=='function')return;const replacement=document.createElement('div');replacement.id='dialogContent';content.replaceWith(replacement);}
  function viewPendingSave(){if(!savePending)return;if(saveOrigin){view=saveOrigin.view;customerId=saveOrigin.customerId;activeCustomer=saveOrigin.activeCustomer;render();cacheDraft();}if(saveDialog?.content){modal.close();document.querySelector('#dialogContent').replaceWith(saveDialog.content);modal.className=saveDialog.className;dialogContext=saveDialog.dialogContext;supplierContext=saveDialog.supplierContext;modal.showModal();freezeDialog(true);saveButtonState(saveInFlight);paintPaymentSubmitStatus();return;}formDialog('Save Result',savePending.requestId,'<p>'+esc(saveDiagnostic(savePending,'Original submission retained'))+'</p><details><summary>Submitted values</summary><pre>'+esc(JSON.stringify(savePending.input||savePending.values||{},null,2))+'</pre></details>');}
  function saveDiagnostic(current,message){
    if(!current)return message;
    const input=current.input||{},ids=[...new Set([input.taskId,input.parentTaskId,...(Array.isArray(input.taskIds)?input.taskIds:[]),...(Array.isArray(input.edits)?input.edits.map(item=>item.taskId):[])].filter(Boolean))];
    const roots=roomRows().filter(row=>!row.procurementSource&&[row.barcode,row.name,row.orderId,row.po].join(' ').toLowerCase().includes(query.toLowerCase())&&(!supplierFilter||row.supplierId===supplierFilter||data.tasks.some(source=>source.customerDemandTaskId===row.id&&source.supplierId===supplierFilter))&&(view==='active'||stageFilter===''||String(stageIndex(row))===stageFilter)&&(!riskFilter||row.risk));
    const labels=ids.slice(0,3).map(id=>{const row=data?.tasks?.find(row=>row.id===id),rootId=row?.customerDemandTaskId||id,index=roots.findIndex(root=>root.id===rootId),child=row?.procurementSource||current.operation==='ADD_SOURCE'||(['PLAN','PO','AVERAGE_COST'].includes(current.operation)||current.operation==='EDIT'&&input.edits?.some(edit=>edit.taskId===id&&Object.keys(edit.changes||{}).some(key=>['supplierId','lpPc','lpCtn','disc1','disc2','disc3'].includes(key))))&&data?.tasks?.some(source=>source.customerDemandTaskId===id);return [index<0?'':'ROW '+String(index+1).padStart(3,'0')+(child?'  source':''),row?.barcode?'Barcode '+row.barcode:'Task '+id].filter(Boolean).join(' · ');});
    const action={EDIT:'Cost',REORDER:'Row order',PLAN:'Purchase plan',PO:'P.O.',AVERAGE_COST:'Cost calculation',ADD_SOURCE:'Supplier source'}[current.operation]||input.action||'Save';
    return [...labels,ids.length>3?'+'+(ids.length-3)+' tasks':'',action,message,saveIssue&&saveIssue!==message?saveIssue:'','Ref: '+current.requestId].filter(Boolean).join(' · ');
  }
  const drafts=new Map(), reads=new Map();
  let latestReceiptWorkspace=null;
  let draftConflict=false,reviewAfterRefresh=false,supplierReview=null,allocationFilter=false;
  let poData=null,poLoading=null,poLoadError='',poTab='ACTIVE',poSearch='',poSupplier='';
  const pendingPoPreviews=new Map();
  let poHistoryYear='',activityStaff='',activityType='',activityFrom='',activityTo='',activitySearch='';
  let poHistoryMonth='',poHistoryCategory='ALL',reopenSourcesTaskId=null,reopenShortfallAllocation=null;
  // Only NCT current signed-ledger P.O.s have an independently verified scoped read route.
  function canTargetPurchasePoCheck(expectedCompany,poId,...candidates){
    return expectedCompany==='NCT'&&typeof poId==='string'&&poId.length>0&&candidates.some(row=>
      row?.company===expectedCompany&&row.id===poId&&Boolean(row.poRevision&&row.financeRevision));
  }
  async function readPurchasePoCheck(expectedCompany,poId,targeted){
    if(company!==expectedCompany)throw Error('Company changed. Reopen the P.O.');
    if(!targeted)throw Error('Targeted P.O. identity is not verified.');
    const receipt=await readOperation('PURCHASE_ORDERS_REQUEST',{refreshPoId:poId});
    if(company!==expectedCompany||receipt?.company!==expectedCompany||!Array.isArray(receipt.orders)||
       receipt.orders.length!==1||receipt.orders[0]?.id!==poId||receipt.orders[0]?.company!==expectedCompany)
      throw Error('P.O. readback did not match. Reopen the P.O.');
    return receipt;
  }
  function replaceCachedPurchasePo(cache,latest,priorVersion){
    if(!cache||cache.company!==latest.company||!Array.isArray(cache.orders))return null;
    const rows=cache.orders.filter(item=>item.id===latest.id);
    if(rows.length!==1||rows[0].company!==latest.company||
       (rows[0].version!==priorVersion&&rows[0].version!==latest.version))return null;
    return {...cache,orders:cache.orders.map(item=>item.id===latest.id?latest:item)};
  }
  function loadPurchaseOrders(){
    if(poLoading)return;
    const loading={company,bundle:data?.purchaseOrders};
    poLoading=loading;poLoadError='';
    const listVisible=()=>['dashboard','po','pohistory','payments','history'].includes(view);
    const ownsRead=()=>poLoading===loading&&company===loading.company&&data?.purchaseOrders===loading.bundle;
    if(poData&&data&&listVisible())render();
    readOperation('PURCHASE_ORDERS_REQUEST').then(result=>{
      if(!ownsRead())return;
      if(result.company!==loading.company||!Array.isArray(result.orders))throw Error('The P.O. receipt is incomplete.');
      poData=result;renderTaskSignals();paintVerifiedPurchaseOrders();
    }).catch(error=>{
      if(ownsRead())poLoadError=error.message;
    }).finally(()=>{
      if(poLoading!==loading)return;
      poLoading=null;
      if(company!==loading.company)return;
      allocationUi()?.purchaseOrdersRead();
      if(listVisible())render();
      else if(view==='active'&&desktopWorkspace.matches&&!editingTask())render({refreshActive:true});
    });
  }
  function riskDeal(row){return !drafts.has(row.id)&&typeof row.gp==='number'&&Number.isFinite(row.gp)&&row.gp<0.06;}
  function reviewDraft(){const labels={supplierId:'Supplier',lpPc:'LP/Pc',lpCtn:'LP/Ctn',disc1:'Disc.1',disc2:'Disc.2',disc3:'Disc.3'},rows=[...drafts].flatMap(([id,item])=>{const current=data.tasks.find(row=>row.id===id);return Object.entries(item.changes).map(([key,value])=>`<tr><td>${esc(current?.name||id)}</td><td>${esc(labels[key]||key)}</td><td>${esc(current?.[key]??'—')}</td><td>${esc(value)}</td></tr>`);});formDialog('Review Saved Data','Review before saving',`<div class="notice">Compare the saved values with your draft. After reapplying the draft, select Save.</div><table class="rowlist"><thead><tr><th>Product</th><th>Field</th><th>Saved</th><th>Your draft</th></tr></thead><tbody>${rows.join('')}</tbody></table>${sequenceDraft?'<p>Current order: '+data.tasks.filter(row=>row.customerId===sequenceCustomerId&&!row.archived).map(row=>esc(row.id)).join(' → ')+'<br>Your order: '+sequenceDraft.map(esc).join(' → ')+'</p>':''}`,'<button class="btn primary" id="reapplyDraft">Reapply my changes</button>');}
  function reviewPriceDraft(){const keys=['lpPc','lpCtn','disc1','disc2','disc3'];formDialog('Unsaved Cost Edits','Input and save version retained', [...drafts].map(([id,item])=>{const row=data.tasks.find(row=>row.id===id);return '<section class="draft-price-row"><b>'+esc(row.name)+'</b><small>'+esc(row.barcode)+'</small>'+keys.map(key=>'<label>'+esc(key)+'<input data-money-task="'+esc(id)+'" data-money-field="'+key+'" value="'+esc(item.raw?.[key]??(key==='disc1'||key==='disc2'?num((item.changes[key]??row[key])*100)+'%':num(item.changes[key]??row[key])))+'"></label>').join('')+'</section>';}).join(''),'<button class="btn primary" id="legacyDraftSave">Save</button>','po');}
  function cacheDraft(){if(!draftKey||typeof sessionStorage==='undefined')return false;try{if(!stockJobs.size&&!drafts.size&&!sequenceDraft&&!savePending&&!stopWaitingQueue.length&&!stopWaitingReadback&&!stopWaitingProblems.size&&!allocationUi()?.dirty()){sessionStorage.removeItem(draftKey);return true;}sessionStorage.setItem(draftKey,JSON.stringify({stockJobs:[...stockJobs.values()],stopWaitingQueue,stopWaitingReadback,stopWaitingProblems:[...stopWaitingProblems],customerId,drafts:[...drafts],sequenceDraft,sequenceVersions,sequenceCustomerId,displaySequenceDraft,displayOrderVersion,savePending,saveAttemptCount,saveOrigin,saveIssue,supplierAllocation:supplierAllocation?.serialize()}));return true;}catch{showStatus('此浏览器无法暂存草稿，请完成保存后再关闭网页。',true);return false;}}
  const saveTimings=new Map();
  function recordSaveTiming(current,phase){const id=current?.requestId,entry=saveTimings.get(id);if(!entry)return;if(phase==='RECEIPT')entry.receiptMs=performance.now()-entry.started;console.info('PURCHASE_SAVE_TIMING',{requestId:id,operation:current.operation||current.type,phase,elapsedMs:Math.round(performance.now()-entry.started),receiptMs:entry.receiptMs==null?null:Math.round(entry.receiptMs),readbackMs:entry.receiptMs==null?null:Math.round(performance.now()-entry.started-entry.receiptMs)});}
  function retainConfirmedSupplierForm(completed,result,ownsDialog,stillAtOrigin){
    if(!isSupplierSave(completed)||!ownsDialog||!stillAtOrigin||!modal.open||dialogContext?.kind!=='supplier'
      ||!completed.supplierId||supplierContext?.id!==completed.supplierId||result.supplierId!==completed.supplierId
      ||typeof result.version!=='string'||!result.version)return false;
    freezeDialog(false);
    supplierContext.version=result.version;
    supplierContext.baseline=supplierFormFingerprint(supplierFormValues());
    supplierContext.saved=result.unchanged!==true;
    return true;
  }
  function finishSave(result){if(savePending?.operation==='AMEND_PO')return finishIssuedAmendment(result);if(afterPdf.has(savePending))return continuePayment(savePending,result);stockResult(savePending);recordSaveTiming(savePending,'RECEIPT');const completed=savePending,unchanged=isSupplierSave(completed)&&result.unchanged===true,allocationHandled=allocationUi()?.receipt(savePending,result),ownsDialog=saveDialog?.content===document.querySelector('#dialogContent'),stillAtOrigin=saveOrigin&&view===saveOrigin.view&&customerId===saveOrigin.customerId&&activeCustomer===saveOrigin.activeCustomer;
    if(!allocationHandled&&stillAtOrigin&&modal.open&&ownsDialog){if(completed?.operation==='ADD_SOURCE'&&completed.input?.draftPlan===true)reopenSourcesTaskId=completed.input.parentTaskId;else if(completed?.operation==='QUANTITY_CASE'&&completed.input.customerShortfallRoute==='ALLOCATE'){const source=data.tasks.find(row=>row.quantityCases?.some(item=>item.id===completed.input.id));reopenShortfallAllocation=source?.customerDemandTaskId||source?.id||null;}else if(completed?.operation==='PLAN'&&(completed.input?.prices||completed.input?.withdraw===true)){const source=data.tasks.find(row=>row.id===completed.input.taskId);reopenSourcesTaskId=source?.customerDemandTaskId||source?.id||null;}}
    for(const edit of completed?.input?.edits||[]){const draft=drafts.get(edit.taskId);if(draft&&draft.version===edit.version&&JSON.stringify(draft.changes)===JSON.stringify(edit.changes))drafts.delete(edit.taskId);}
    if(completed?.input?.customerId===sequenceCustomerId&&JSON.stringify(completed.input.taskIds)===JSON.stringify(sequenceDraft)){sequenceDraft=null;sequenceVersions=null;sequenceCustomerId='';displaySequenceDraft=null;displayOrderVersion=null;selectedDisplayRows.clear();}
    if(completed?.operation==='PO'&&completed.input?.taskIds?.length){selected.clear();selectedSources.clear();selectedDisplayRows.clear();if(view==='active')render();}
    const keepSupplier=!allocationHandled&&retainConfirmedSupplierForm(completed,result,ownsDialog,stillAtOrigin);
    const sourcingSaved=isSourcingHandoff(completed);
    const confirm=ownsDialog&&modal.open&&sourcingSaved?document.querySelector('#saveSourcingHandoff'):null;
    if(confirm){
      const feedback=document.querySelector('#sourcingFeedback');
      feedback.hidden=false;
      feedback.textContent='Support Department has been notified.';
      confirm.id='closeModal';
      confirm.textContent='Done';
      confirm.disabled=false;
      document.querySelector('.dialogfoot .actions > #closeModal:first-child')?.remove();
      confirm.focus();
    }
    if(completed?.stopWaitingPreview)stopWaitingReadback={...completed.stopWaitingPreview,company:completed.company};
    savePending=null;saveAttemptCount=null;saveOrigin=null;saveDialog=null;saveInFlight=false;saveCheckPending=false;saveIssue='';if(!unchanged)poData=null;cacheDraft();paintSaveTracker();document.querySelector('#companySelect').disabled=false;if(keepSupplier){saveButtonState(false);updateSupplierSaveButton();}else if(ownsDialog&&!allocationHandled&&!confirm)modal.close();if(unchanged){showStatus('No changes to save 没有变更');return;}request(true,true,false,completed);if(sourcingSaved){showStatus('Support Department has been notified.');status.classList.add('complete');}else if(completed?.type==='PURCHASE_ORDER_SAVE_REQUEST'&&completed.input?.action==='REQUEST_PAYMENT')showStatus('Submitted to Account 已提交财务。正在更新申请状态…');else if(!allocationHandled){const detail=completed?.operation==='PO'?(result.poNumber||completed.input?.poNumber):completed?.input?.action==='DOCUMENT'?completed.input?.number:'';showStatus(operationFeedback(completed)[1]+(detail?' · '+detail:'')+' · Updating records 正在更新资料…');status.classList.add('complete');}}
  function restoreDraft(){if(restoredDraft||typeof sessionStorage==='undefined')return;restoredDraft=true;try{const cached=JSON.parse(sessionStorage.getItem(draftKey)||'null');if(!cached)return;
    if(Array.isArray(cached.stopWaitingQueue))stopWaitingQueue.push(...cached.stopWaitingQueue);
    if(cached.stopWaitingReadback?.company===company)stopWaitingReadback=cached.stopWaitingReadback;
    if(Array.isArray(cached.stopWaitingProblems))for(const [id,message] of cached.stopWaitingProblems)stopWaitingProblems.set(id,message);
    if(typeof cached.customerId==='string')customerId=cached.customerId;if(Array.isArray(cached.drafts))for(const [id,item]of cached.drafts)if(item?.version&&item.changes)drafts.set(id,item);if(cached.savePending?.company===company&&cached.savePending.requestId&&Array.isArray(cached.sequenceDraft)){sequenceDraft=cached.sequenceDraft;sequenceVersions=cached.sequenceVersions;sequenceCustomerId=cached.sequenceCustomerId||cached.customerId||'';displaySequenceDraft=Array.isArray(cached.displaySequenceDraft)?cached.displaySequenceDraft:null;displayOrderVersion=cached.displayOrderVersion||null;}if(cached.savePending?.company===company&&cached.savePending.requestId){savePending=cached.savePending;saveAttemptCount=Number.isSafeInteger(cached.saveAttemptCount)&&cached.saveAttemptCount>0?cached.saveAttemptCount:2;saveIssue=typeof cached.saveIssue==='string'?cached.saveIssue:'';saveOrigin=cached.saveOrigin||{view:customerId?'room':'dashboard',customerId,activeCustomer:''};}if(customerId)view='room';if(displaySequenceDraft){view='active';activeCustomer=sequenceCustomerId;customerId=sequenceCustomerId;}restoreStockJobs(cached.stockJobs);allocationUi()?.restore(cached.supplierAllocation);if(savePending){document.querySelector('#companySelect').disabled=true;const current=savePending;if(isSupplierSave(current)){current.saveMemberId??=data.staff.memberId;supplierEditor(current.supplierId,current);saveDialog={content:document.querySelector('#dialogContent'),className:modal.className,dialogContext,supplierContext};freezeDialog(true);checkSupplierSave(current);return;}saveIssue='';checkSaveReceipt(current);}}catch{showStatus('草稿无法恢复，请核对 Master 的实际记录后再编辑。',true);}}
  function readOperation(type,args={}){const requestId=crypto.randomUUID();return new Promise((resolve,reject)=>{reads.set(requestId,{resolve,reject});window.parent.postMessage({type,requestId,company,...args},'*');setTimeout(()=>{if(reads.has(requestId)){reads.delete(requestId);reject(Error('读取超时，请重试。'));}},30000);});}
  const previousPurchaseSave=document.querySelector('#previousPurchaseSave');
  const originalPurchaseRefPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  function originalPurchaseSaveState(result,ref,requestedCompany){
    if(result?.requestId!==ref||result.company!==requestedCompany)return 'Unconfirmed 未确认';
    if(result.ok===true)return 'Saved 已保存';
    if(result.ok===false&&result.retryable===false&&!result.pending){
      if(result.error?.startsWith('Purchase source save ended before writing.'))return 'Ended before writing 写入前已终止';
      return 'Not saved 未保存';
    }
    return 'Unconfirmed 未确认';
  }
  function canCheckPreviousPurchaseSave(){
    return company==='NCT'&&data?.company===company&&Boolean(data.staff?.memberId&&data.staff.canEditCustomerDemand);
  }
  previousPurchaseSave?.querySelector('form').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!canCheckPreviousPurchaseSave()||savePending)return;
    const form=event.currentTarget,button=form.querySelector('button');
    if(button.disabled)return;
    const ref=form.querySelector('input').value.trim().toLowerCase();
    const output=form.querySelector('output');
    if(!originalPurchaseRefPattern.test(ref)){output.textContent='Enter a valid original Ref 请输入有效的原 Ref';return;}
    const requestedCompany=company,memberId=data.staff.memberId;
    button.disabled=true;
    output.textContent='Checking original Ref 正在查回原 Ref';
    try{
      const result=await readOperation('PURCHASE_SAVE_CHECK_REQUEST',{saveRequestId:ref,supplierId:null});
      if(company===requestedCompany&&data?.staff?.memberId===memberId)output.textContent=originalPurchaseSaveState(result,ref,requestedCompany);
    }catch(_){output.textContent='Unconfirmed 未确认';}
    finally{button.disabled=false;}
  });
  window.addEventListener('message',event=>{if(event.source!==window.parent)return;const message=event.data||{},waiting=reads.get(message.requestId);if(!waiting||!['PURCHASE_PROFILE_RESULT','PURCHASE_BRANDS_RESULT','PURCHASE_SAVE_CHECK_RESULT','PURCHASE_ORDERS_RESULT','PURCHASE_REFERENCE_RESULT','PURCHASE_PAID_HISTORY_RESULT','ARCHIVED_PO_RESULT','COVO_ALLOCATION_WRITE_RESULT','COVO_ALLOCATION_STATUS_RESULT','COVO_ALLOCATION_READBACK_RESULT'].includes(message.type))return;reads.delete(message.requestId);message.ok?waiting.resolve(message.result):waiting.reject(Error(message.error||'读取失败。'));});
  const detachedSplitSave=()=>Boolean(savePending?.allocationRootId&&!saveDialog);
  function freezeDialog(frozen){if(savePending?.stopWaitingPreview||detachedSplitSave()||stockWriting()||saveDialog&&saveDialog.content!==document.querySelector('#dialogContent'))return;for(const field of document.querySelectorAll('#dialogContent input,#dialogContent select,#dialogContent textarea')){if(frozen){const allocationRow=field.closest?.('[data-allocation-row]');if(savePending?.allocationRowKey&&allocationRow&&allocationRow.dataset.allocationRow!==savePending.allocationRowKey)continue;if(field.dataset.saveDisabled==null)field.dataset.saveDisabled=String(field.disabled);field.disabled=true;}else if(field.dataset.saveDisabled!=null){field.disabled=field.dataset.saveDisabled==='true';delete field.dataset.saveDisabled;}}}
  function saveButtonState(busy){if(savePending?.stopWaitingPreview||detachedSplitSave()||stockWriting())return;for(const id of ['saveEdits','legacyDraftSave','savePrices','saveOrder','saveSupplier','savePo','saveTaskQty','applyAverageCost','saveSupplierPlan','saveAdditionalSource','saveQuantityCase','saveSourcingHandoff','saveReceiptDecision','savePurchaseOrderMeta','submitPaymentRequest','uploadPurchaseDocument','issuePurchaseOrder','deletePurchaseDocument','sendPaymentChase','sendDocumentIssueReply']){const control=document.querySelector('#'+id);if(!control)continue;if(busy){control.dataset.saveLabel=control.dataset.saveLabel||control.textContent;control.textContent=id==='saveSourcingHandoff'?'Confirming…':'Saving 保存中…';control.disabled=true;}else{control.textContent=control.dataset.saveLabel||'Save';control.disabled=false;delete control.dataset.saveLabel;}}}
  const isSourcingHandoff=current=>current?.operation==='QUANTITY_CASE'&&!!current.input?.sourcingReason;
  function operationFeedback(current){
    if(isSourcingHandoff(current))return ['Notifying Support…','Support Department has been notified.'];
    const action=current?.input?.action||current?.operation||current?.type;
    return ({ISSUE_PO:['Issuing P.O. 正在开立采购单','P.O. issued 采购单已归档'],DOCUMENT:['Uploading document 正在上传文件','Document uploaded 文件已上传'],DELETE_DOCUMENT:['Deleting document 正在删除文件','Document deleted 文件已删除'],CHASE:['Sending reminder 正在提交催款','Reminder sent 催款已提交'],TERM:['Saving payment term 正在保存账期','Payment term saved 账期已保存'],PO:['Creating P.O. 正在建立采购单','P.O. created 采购单已建立'],PURCHASE_SUPPLIER_SAVE_REQUEST:['Saving supplier 正在保存供应商资料','Supplier saved 供应商资料已保存']})[action]||['Saving changes 正在保存修改','Changes saved 修改已保存'];
  }
  function paintOperationStatus(){
    const host=document.querySelector('#operationStatus');
    if(!host||savePending?.stopWaitingPreview||detachedSplitSave()||saveDialog&&saveDialog.content!==document.querySelector('#dialogContent'))return;
    const active=savePending&&!(savePending.type==='PURCHASE_ORDER_SAVE_REQUEST'&&savePending.input?.action==='REQUEST_PAYMENT');
    host.hidden=!active;if(!active){host.innerHTML='';return;}
    if(isSupplierSave(savePending)){host.textContent=supplierSavingText;return;}
    const waiting=!saveInFlight;
    host.innerHTML=(waiting?'':'<span class="payment-submit-spinner" aria-hidden="true"></span>')+'<div><strong>'+esc(waiting?'Result pending 结果待确认':saveCheckPending?purchaseConfirmingText:operationFeedback(savePending)[0])+'</strong><small>原提交内容已保留。系统会自动核对保存结果。</small></div>';
    for(const id of ['deletePurchaseDocument','sendPaymentChase','uploadPurchaseDocument','sendDocumentIssueReply']){const control=document.querySelector('#'+id);if(control){control.dataset.saveLabel=control.dataset.saveLabel||control.textContent;control.disabled=true;control.textContent=waiting?'Awaiting confirmation 待确认':saveCheckPending?'Checking 核对中…':({deletePurchaseDocument:'Deleting 删除中…',sendPaymentChase:'Sending 发送中…',uploadPurchaseDocument:'Uploading 上传中…'})[id];}}
  }
  function paintPaymentSubmitStatus(){
    const host=document.querySelector('#paymentSubmitStatus'),control=document.querySelector('#submitPaymentRequest');
    if(!host||!control||saveDialog&&saveDialog.content!==document.querySelector('#dialogContent'))return;
    const active=savePending?.type==='PURCHASE_ORDER_SAVE_REQUEST'&&savePending.input?.action==='REQUEST_PAYMENT';
    host.hidden=!active;if(!active){host.innerHTML='';return;}
    const checking=saveCheckPending,pending=!saveInFlight;
    const title=pending?'Submission result pending 提交结果待确认':checking?'Checking submission result… 正在核对提交结果…':'Submitting to Account… 正在提交财务…';
    const detail=pending||checking?'Your input is retained. The system checks the original request automatically. 输入已保留，系统会自动核对原申请。':'Waiting for server confirmation. 正在等待服务器回执。';
    host.innerHTML=(pending?'':'<span class="payment-submit-spinner" aria-hidden="true"></span>')+'<div><strong>'+title+'</strong><small>'+detail+'</small></div>';
    control.dataset.saveLabel=control.dataset.saveLabel||control.textContent;control.disabled=true;control.textContent=pending?'Awaiting confirmation 待确认':checking?'Checking result… 正在核对…':'Submitting… 正在提交…';
  }
  const purchaseConfirmingText='Confirming save. Your changes are retained. 正在确认保存，已保留输入。';
  const supplierSaveCheckDelays=[5000,15000,45000,120000];
  const supplierSavingText='Confirming supplier save. Your changes are retained. 正在确认供应商保存，已保留输入。';
  const isSupplierSave=current=>current?.type==='PURCHASE_SUPPLIER_SAVE_REQUEST';
  let supplierSaveRecovery=null;
  function checkSupplierSave(current,confirmedReady=false){
    if(savePending!==current||saveCheckPending)return;
    if(supplierSaveRecovery?.request!==current)supplierSaveRecovery={request:current,timer:null,passes:0};
    const recovery=supplierSaveRecovery;
    clearTimeout(recovery.timer);recovery.timer=null;
    if(document.hidden||navigator.onLine===false){
      saveInFlight=false;saveButtonState(false);paintSaveTracker();return;
    }
    if(!confirmedReady&&saveInFlight)return;
    saveCheckPending=true;saveInFlight=true;saveButtonState(true);paintSaveTracker();
    showStatus(supplierSavingText);
    readOperation('PURCHASE_SAVE_CHECK_REQUEST',{saveRequestId:current.requestId,supplierId:current.supplierId??'',saveMemberId:current.saveMemberId})
      .catch(()=>null).then(result=>{
        if(savePending!==current)return;
        saveCheckPending=false;saveInFlight=false;
        if(result?.requestId===current.requestId&&result.ok===true){finishSave(result);return;}
        if(result?.requestId===current.requestId&&result.company===current.company&&
            result.pending===true&&result.sameEmployee===true&&current.saveMemberId&&saveAttemptCount===1){
          saveMessage();return;
        }
        saveButtonState(false);paintSaveTracker();
        recovery.timer=setTimeout(()=>checkSupplierSave(current),supplierSaveCheckDelays[Math.min(recovery.passes++,supplierSaveCheckDelays.length-1)]);
      });
  }
  function resumeSupplierSaveCheck(){
    if(!savePending||saveInFlight)return;
    if(isSupplierSave(savePending))checkSupplierSave(savePending);
    else checkSaveReceipt(savePending);
  }
  window.addEventListener('online',resumeSupplierSaveCheck);
  document.addEventListener('visibilitychange',resumeSupplierSaveCheck);
  const canConfirmSplitSource=(current,result)=>!current?.allocationRootId||current.operation!=='ADD_SOURCE'||typeof result.sourceTaskId==='string'&&Boolean(result.sourceTaskId.trim());
  let purchaseSaveCheck=null;
  function checkSaveReceipt(current){
    if(isSupplierSave(current))return checkSupplierSave(current,true);
    if(savePending!==current||saveCheckPending)return;
    if(purchaseSaveCheck?.request!==current){
      clearTimeout(purchaseSaveCheck?.timer);
      purchaseSaveCheck={request:current,timer:null,checks:0,exhausted:false};
    }
    const check=purchaseSaveCheck;
    clearTimeout(check.timer);
    check.timer=null;
    saveIssue='';
    if(document.hidden||navigator.onLine===false){
      saveInFlight=false;saveButtonState(false);paintSaveTracker();
      return;
    }
    saveCheckPending=true;saveInFlight=true;saveButtonState(true);paintSaveTracker();
    showStatus(saveDiagnostic(current,purchaseConfirmingText));
    readOperation('PURCHASE_SAVE_CHECK_REQUEST',{saveRequestId:current.requestId,supplierId:null})
      .catch(()=>null).then(result=>{
        if(savePending!==current)return;
        saveCheckPending=false;saveInFlight=false;
        if(result?.ok===true&&result.requestId===current.requestId&&result.company===current.company&&canConfirmSplitSource(current,result)){
          finishSave(result);return;
        }
        check.exhausted=check.checks>=supplierSaveCheckDelays.length;
        saveButtonState(false);paintSaveTracker();
        if(check.exhausted)showStatus(saveDiagnostic(current,'尚未取得保存完成回执，输入已保留。'));
        else check.timer=setTimeout(()=>checkSaveReceipt(current),supplierSaveCheckDelays[check.checks++]);
      });
  }
  function saveMessage(){if(saveInFlight||!savePending)return;const current=savePending;if(purchaseSaveCheck?.request===current){clearTimeout(purchaseSaveCheck.timer);purchaseSaveCheck=null;}saveInFlight=true;saveAttemptCount=Math.min(2,(saveAttemptCount??1)+1);cacheDraft();freezeDialog(true);saveButtonState(true);window.parent.postMessage(current,'*');showStatus(showOnlySplitRowStatus()?'':isSupplierSave(current)?supplierSavingText:saveDiagnostic(current,'正在保存到 Master CMS，可继续浏览…'));document.querySelector('#companySelect').disabled=true;paintSaveTracker();setTimeout(()=>{if(savePending===current)checkSaveReceipt(current);},30000);}
  function mutate(kind,args,detached=false,retainedDialog=null){if(documentGuidePreparing&&!retainedDialog){showStatus('Preparing a document upload…');return false;}if(!detached&&busyStock()){showStatus('Checking stock allocations…');return false;}if(!detached&&allocationUi()?.backgroundSaving()&&!savePending){showStatus('Saving supplier splits…');return false;}if(savePending){showStatus(isSupplierSave(savePending)?supplierSavingText:purchaseConfirmingText,true);return;}saveIssue='';saveOrigin={view,customerId,activeCustomer};saveDialog=retainedDialog||(!detached&&!args.stopWaitingPreview&&modal.open?{content:document.querySelector('#dialogContent'),className:modal.className,dialogContext,supplierContext}:null);savePending={type:kind,company,requestId:crypto.randomUUID(),...args};saveAttemptCount=0;if((detached||savePending.stopWaitingPreview)&&!cacheDraft()){savePending=null;saveAttemptCount=null;saveOrigin=null;return false;}saveTimings.set(savePending.requestId,{started:performance.now()});if(saveTimings.size>20)saveTimings.delete(saveTimings.keys().next().value);
    if(savePending.stopWaitingPreview){
      if(dialogContext?.shortReceiptConfirmation&&dialogContext.caseId===savePending.input.id)modal.close();
      if(view==='active')render();
    }
    saveMessage();return true;
  }
  window.addEventListener('message',event=>{const message=event.data||{};if(event.source!==window.parent||message.type!=='PURCHASE_SAVE_RESULT'||!savePending||message.requestId!==savePending.requestId||message.company!==savePending.company)return;
    if(message.ok&&message.result?.ok===true&&message.result.requestId===savePending.requestId){
      if(canConfirmSplitSource(savePending,message.result))finishSave(message.result);
      else{saveInFlight=false;checkSaveReceipt(savePending);}
      return;
    }
    const attemptNotStarted=message.result?.attemptNotStarted===true&&saveAttemptCount===1;const failedAllocation=savePending,error=message.error||message.result?.error||'保存未确认。';
    const pending=!attemptNotStarted&&message.result?.retryable!==false&&(message.result?.pending===true||/504|timeout|超时|network|fetch|Unable to handle|processing|pending|not.*confirmed|response lost|time limit|Retry the same upload/i.test(error));
    const detachedAllocation=Boolean((failedAllocation.stopWaitingPreview||failedAllocation.allocationRootId||stockWriting())&&!saveDialog);
    const field=!detachedAllocation&&(!saveDialog||saveDialog.content===document.querySelector('#dialogContent'))?document.querySelector('#dialogError'):null;
    if(pending){
      allocationUi()?.rejected(failedAllocation,purchaseConfirmingText,false);
      saveIssue='';saveInFlight=false;if(field)field.textContent='';
      showStatus(isSupplierSave(savePending)?supplierSavingText:purchaseConfirmingText);cacheDraft();checkSaveReceipt(savePending);return;
    }
    const receiptConflict=failedAllocation.operation==='QUANTITY_CASE'&&modal.open&&dialogContext?.receipt&&field&&
      /Quantity case changed|shortage was already sent to Support/i.test(error);
    stockResult(failedAllocation,error);
    saveIssue=error;const feedback=saveDiagnostic(savePending,error);
    if(receiptConflict)showStatus('');
    else{showStatus(feedback,true);if(field)field.textContent=feedback+' 当前输入仍保留。';}
    saveInFlight=false;saveButtonState(false);
    if(!failedAllocation.stopWaitingPreview&&!receiptConflict&&/changed|revision/i.test(error)){if(savePending.type==='PURCHASE_SUPPLIER_SAVE_REQUEST'&&field)field.innerHTML=esc(feedback)+' 当前输入仍保留。 <button class="btn" id="reviewSupplier">Review current data</button>';else draftConflict=true;}
    if(saveDialog?.content&&saveDialog.content!==document.querySelector('#dialogContent')){viewPendingSave();const originalError=document.querySelector('#dialogError');if(originalError)originalError.textContent=feedback+' 当前输入仍保留。';}freezeDialog(false);savePending=null;saveOrigin=null;saveDialog=null;const hadRowOrder=!!sequenceDraft;discardRowOrderDraft();document.querySelector('#companySelect').disabled=false;if(hadRowOrder||draftConflict&&view==='room')render();allocationUi()?.rejected(failedAllocation,error,true);updateSupplierSaveButton();cacheDraft();paintSaveTracker();if(failedAllocation.operation==='ALLOCATE'||failedAllocation.allocationRootId){if(busyStock()||allocationUi()?.backgroundSaving())request(true,true,false);}
    if(failedAllocation.stopWaitingPreview){
      const job=failedAllocation.stopWaitingPreview;
      stopWaitingProblems.set(job.rootId,'Stop Waiting failed. '+error);
      cacheDraft();
      if(view==='active')render();
      showStatus('Stop Waiting could not be saved. '+error,true);
      if(stopWaitingQueue.length)request(true,true);
      else if(/changed|revision/i.test(error))document.getElementById('refresh').hidden=false;
    }
    if(receiptConflict)requireReceiptReview('This case changed while saving. Your choices are still here. 保存时收货差额已变更，选择已保留。');
  });
  function saveEdits(){if(savePending){showStatus(saveDiagnostic(savePending,'新的修改尚未提交；先核对原保存，草稿仍保留。'),true);return;}for(const [id,item] of drafts){const row={...data.tasks.find(row=>row.id===id),...item.changes};if(['lpPc','lpCtn','disc1','disc2','disc3'].every(key=>typeof row[key]==='number'&&Number.isFinite(row[key]))){const beforeDiscount3=row.lpCtn*(1-row.disc1)*(1-row.disc2);if(beforeDiscount3-row.disc3<0){showStatus('未保存：Barcode '+row.barcode+' 的 Disc.3（MYR/CTN）超过了折后成本（约 '+num(beforeDiscount3)+'）。当前 Net Cost '+num(beforeDiscount3-row.disc3)+'，不能为负数；请修正后再 Save。',true);return;}}}if([...drafts.values()].some(item=>Object.values(item.invalid||{}).some(Boolean))){showStatus('请先修正标红的成本或折扣，输入已保留。',true);return;}if(!drafts.size)return;const edits=[...drafts].map(([taskId,item])=>({taskId,version:item.version,changes:item.changes}));const input={edits};mutate('PURCHASE_SAVE_REQUEST',{operation:'EDIT',input});}
  const customerCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const compareCustomerText = (a, b) => customerCollator.compare(String(a ?? '').trim(), String(b ?? '').trim());
  function orderedCustomerIds(rows) {
    const names = new Map((data?.customers || []).map(customer => [customer.id, customer.shortName || customer.name]));
    return [...new Set(rows.map(row => row.customerId))].sort((a, b) =>
      compareCustomerText(names.get(a) || a, names.get(b) || b) || compareCustomerText(a, b));
  }
  function roomRows(){const rows=(data?.tasks||[]).filter(row=>(view==='active'?(!activeCustomer||row.customerId===activeCustomer):row.customerId===customerId)&&!row.archived);return orderedCustomerIds(rows).flatMap(id=>{const ordered=displayRows().taskSequence(data,id,displayRows().current(data,id)),ranks=new Map(ordered.map((key,index)=>[key,index]));return rows.filter(row=>row.customerId===id).sort((a,b)=>(ranks.get(a.id)??Infinity)-(ranks.get(b.id)??Infinity));});}
  function drawBrands(){if(!supplierContext)return;const context=supplierContext,query=document.querySelector('#brandSearch').value.trim().toUpperCase(),only=document.querySelector('#selectedBrandsOnly').checked,names=[...new Set([...context.options,...context.selected])].sort();document.querySelector('#brandOptions').innerHTML=names.filter(name=>name.includes(query)&&(!only||context.selected.has(name))).map(name=>`<label class="brand-choice"><input type="checkbox" data-brand="${esc(name)}" ${context.selected.has(name)?'checked':''}><span>${esc(name)}</span></label>`).join('');document.querySelector('#selectedBrandCount').textContent=context.selected.size+' selected';document.querySelector('#brandTabCount').textContent=context.selected.size;updateSupplierSaveButton();}
  const supplierFields={companyName:'supplierName',shortName:'supplierShortName',registrationNo:'supplierRegistration',registrationNoNew:'supplierRegistrationNew',tinNo:'supplierTin',officeTel:'supplierPhone',email:'supplierEmail',companyWebsite:'supplierWebsite',address:'supplierAddress',warehouseAddress:'supplierWarehouseAddress',bankName:'supplierBankName',bankAccountNo:'supplierBankAccountNo'};
  function supplierFormValues(){
    const values=Object.fromEntries(Object.entries(supplierFields).map(([key,id])=>[key,document.querySelector('#'+id).value]));
    values.warehouseSameAsOffice=document.querySelector('#supplierSameAsOffice').checked;
    values.salesContacts=[...document.querySelectorAll('#supplierContacts .contact-row')].map(row=>Object.fromEntries([...row.querySelectorAll('[data-contact-field]')].map(field=>[field.dataset.contactField,field.value]))).filter(row=>Object.values(row).some(Boolean));
    values.brands=[...supplierContext.selected];
    return values;
  }
  function supplierFormFingerprint(values){
    const normalized=(key,value)=>['email','companyWebsite','bankAccountNo'].includes(key)?String(value??'').trim():String(value??'').trim().toUpperCase();
    const same=values.warehouseSameAsOffice===true;
    const profile=Object.keys(supplierFields).map(key=>normalized(key,key==='warehouseAddress'&&same?values.address:values[key]));
    const contacts=(values.salesContacts||[]).map(contact=>['name','role','phone','email'].map(key=>normalized(key,contact[key]))).filter(contact=>contact.some(Boolean));
    const brands=[...new Set((values.brands||[]).map(brand=>normalized('name',brand)).filter(Boolean))].sort();
    return JSON.stringify([profile,same,contacts,brands]);
  }
  function updateSupplierSaveButton(){
    const button=document.querySelector('#saveSupplier'),note=document.querySelector('#supplierChangeStatus');
    if(!button||!supplierContext||dialogContext?.kind!=='supplier')return;
    const unchanged=Boolean(supplierContext.id&&supplierContext.baseline!==undefined&&!supplierContext.loading&&supplierFormFingerprint(supplierFormValues())===supplierContext.baseline);
    button.disabled=Boolean(supplierContext.loading||savePending||unchanged);
    button.dataset.noChanges=String(unchanged&&!savePending);
    if(note)note.textContent=unchanged&&!savePending?(supplierContext.saved?'Saved 已保存':'No changes to save 没有变更'):'';
    if(!unchanged&&!savePending)supplierContext.saved=false;
  }
  function saveSupplier(){
    if(!supplierContext||supplierContext.loading||savePending)return;
    updateSupplierSaveButton();
    if(document.querySelector('#saveSupplier')?.disabled)return;
    mutate('PURCHASE_SUPPLIER_SAVE_REQUEST',{supplierId:supplierContext.id||'',expectedVersion:supplierContext.version,values:supplierFormValues(),saveMemberId:data.staff.memberId});
  }
  window.addEventListener('beforeunload',event=>{cacheDraft();if(drafts.size||sequenceDraft||savePending||documentGuidePreparing||allocationUi()?.dirty()){event.preventDefault();event.returnValue='';}});
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  const num = (value, places = 2) => typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-MY', { minimumFractionDigits: places, maximumFractionDigits: places }) : '—';
  const time = value => value ? new Date(value).toLocaleString('en-MY', { timeZone:'Asia/Kuala_Lumpur', hour12:false }) : '—';
  const shortTime = value => { if(!value)return '—';const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(new Date(value)).map(part=>[part.type,part.value]));return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}`; };
  const receivedAge = value => {
    if(!value||!Number.isFinite(new Date(value).getTime()))return '—';
    const day=date=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(date));
    const days=Math.round((Date.parse(day(Date.now()))-Date.parse(day(value)))/86400000);
    if(!Number.isFinite(days))return '—';
    if(days<0)return days===-1?'In 1 Day':'In '+(-days)+' Days';
    return days===0?'Today':days===1?'Yesterday':days+' Days ago';
  };
  const qtyDigits = value => typeof value==='number'&&Number.isFinite(value)?String(value):'—';
  const bubble = (value, risk = false) => value ? `<b class="${risk ? 'task-total pd-danger-count' : 'task-total'}">${value}</b>` : '<span class="zero-risk">—</span>';
  const button = (label, attrs = '') => `<button class="btn" ${attrs}>${label}</button>`;
  const supplierName = id => data.suppliers.find(row => row.id === id)?.shortName || data.suppliers.find(row => row.id === id)?.name || id || '—';
  function showStatus(message, error = false, complete = false) { status.classList.toggle('complete', complete);status.classList.toggle('error', error); status.textContent = message; }
  function editingTask(){return savePending||costRetry||drafts.size||sequenceDraft||allocationUi()?.dirty()||modal.open||document.activeElement?.matches?.('input,select,textarea');}
  function deferBackgroundRead() {
    backgroundReadFailures++;
    nextBackgroundRead = Date.now() + Math.min(120000, 30000 * 2 ** Math.min(2, backgroundReadFailures - 1));
    if (backgroundReadFailures < 2) return;
    const retry = document.getElementById('refresh');
    retry.textContent = 'Refresh tasks';
    retry.hidden = false;
  }
  function request(quiet=false,confirmedSave=false,receiptsOnly=false,completedSave=null,receiptReview=null,keepTasks=false) {
    const scope = workspaceScope();
    if (!quiet) cachedCompany = false;
    if(quiet&&!confirmedSave&&!receiptReview&&pending?.company===company&&pending.scope===scope&&!pending.timedOut&&!keepTasks)return;
    const backgroundRead = quiet&&!confirmedSave&&!receiptReview&&!completedSave;
    if (!quiet) { backgroundReadFailures = 0; nextBackgroundRead = 0; }
    const preload = window.purchaseWorkspacePreload;
    delete window.purchaseWorkspacePreload;
    const usePreload = !quiet && scope === 'CURRENT' && preload?.company === company;
    const bufferedResponse = preload?.take();
    const requestId = usePreload ? preload.requestId : crypto.randomUUID();
    pending = { requestId, company, quiet, confirmedSave,receiptsOnly,completedSave,receiptReview,backgroundRead,scope };
    const retry = document.getElementById('refresh');
    if (!backgroundRead || keepTasks) retry.hidden = true;
    retry.textContent = data && quiet ? 'Refresh tasks' : 'Retry loading';
    if(!quiet){setAllocationMenu(false);activeOrdersView=null;pendingPoPreviews.clear();data=null;query='';showStatus('');app.innerHTML='<div class="live-empty purchase-startup"><h1>Purchase</h1><p role="status">Loading Purchase…</p></div>';}
    lastWorkspaceReadAt = usePreload ? preload.startedAt : Date.now();
    if (!usePreload) window.parent.postMessage({ type:'PURCHASE_WORKSPACE_REQUEST', company, requestId, scope }, '*');
    else if (bufferedResponse) queueMicrotask(() => receivePurchaseWorkspace(bufferedResponse));
    setTimeout(() => { if (pending?.requestId !== requestId) return;
      const checkingSavedSources = stockReading()||allocationUi()?.awaitingReadback();
      if (backgroundRead && !checkingSavedSources && !cachedCompany && !purchaseHistoryView()) {
        pending.timedOut = true;
        deferBackgroundRead();
        return;
      }
      if (!quiet) pending.timedOut = true;
      else pending = null;
      if(receiptReview){if(modal.open&&dialogContext===receiptReview)requireReceiptReview('Could not refresh. Please try again. 读取失败，请重试。');return;}
      document.getElementById('refresh').hidden = false;
      if(checkingSavedSources){showStatus('Could not refresh supplier sources. Refresh to continue. Saved sources and drafts are retained.',true);return;}
      showStatus('Could not load Purchase. 采购资料读取超时。', true); }, 30000);
  }
  function receivePurchaseWorkspace(event) {
    const message = event.data || {};
    if (event.source !== window.parent || message.type !== 'PURCHASE_WORKSPACE_RESULT' || !pending ||
      message.requestId !== pending.requestId || message.company !== pending.company) return;
    const {quiet,confirmedSave,receiptsOnly,completedSave,receiptReview,backgroundRead,timedOut,scope}=pending;pending = null;
    if (cachedCompany && !message.ok && (message.canLogin || /access|permission|sign in|authoriz/i.test(message.error || ''))) {
      companyWorkspaces.clear();
      cachedCompany = false;
      data = null;
      poData = null;
      setAllocationMenu(false);
      document.querySelector('#session').textContent = '';
      app.textContent = 'Purchase access could not be confirmed.';
      showStatus(message.error || 'Please sign in to Master.', true);
      return;
    }
    const ordinaryRefresh = backgroundRead && !purchaseHistoryView() && !cachedCompany && !stockReading() && !allocationUi()?.awaitingReadback();
    if(ordinaryRefresh&&!message.ok){
      if(!timedOut)deferBackgroundRead();
      return;
    }
    const reviewingReceipt=receiptReview&&modal.open&&dialogContext===receiptReview;
    if(quiet&&!cachedCompany&&editingTask()&&!receiptsOnly&&(!confirmedSave||savePending||costRetry))return;
    const preserveEditing=quiet&&!cachedCompany&&Boolean(drafts.size||sequenceDraft||modal.open||document.activeElement?.matches?.('input,select,textarea'));
    if(quiet&&!message.ok){
      if(stockReading())document.getElementById('refresh').hidden=false;
      if(reviewingReceipt)requireReceiptReview('Could not refresh. Please try again. 读取失败，请重试。');
      else if(!receiptReview&&allocationUi()?.awaitingReadback()){
        document.getElementById('refresh').hidden=false;
        showStatus('Could not refresh supplier sources. Refresh to continue. Saved sources and drafts are retained.',true);
      }else if(!receiptReview)showStatus(message.error||'后台更新失败，当前资料已保留。',true);
      return;
    }
    if (!message.ok && (message.canLogin || /access|permission|sign in|authoriz/i.test(message.error || ''))) {
      companyWorkspaces.clear();
      workspaceMemberId = undefined;
    }
    if (!message.ok) { document.getElementById('refresh').hidden = Boolean(message.canLogin || /access denied|not authorized|no access/i.test(message.error||'')); showStatus(message.error || 'Master data could not be loaded.', true); app.innerHTML = '<div class="live-empty">资料未载入。请核对员工登录及 Purchase Access。'+
      (message.canLogin?'<p><button class="btn primary" id="masterLogin">Sign in to Master</button></p>':'')+
      (message.identity?'<p>Master Member ID: <b>'+esc(message.identity.memberId)+'</b></p><p>'+esc(message.identity.email)+'</p>':'')+'</div>'; return; }
    const result = message.workspace;
    if (result?.company !== company || !Array.isArray(result.tasks) || !Array.isArray(result.customers) || !Array.isArray(result.suppliers)) {
      if(reviewingReceipt){requireReceiptReview('The current quantities could not be confirmed. 无法核对最新数量。');return;}
      document.getElementById('refresh').hidden = false;
      showStatus('Master 回执格式不完整，未显示任何资料。', true); return;
    }
    backgroundReadFailures = 0;
    nextBackgroundRead = 0;
    document.getElementById('refresh').hidden = true;
    latestReceiptWorkspace=result;
    if(receiptsOnly&&editingTask()){
      if(savePending||costRetry)return;
      const current=new Map(result.tasks.map(task=>[task.id,task]));
      for(const task of data.tasks){const fresh=current.get(task.id);if(!fresh)continue;task.warehouse=fresh.warehouse;task.receiptHistory=fresh.receiptHistory;task.quantityCases=fresh.quantityCases;}
      window.purchaseTaskInfo?.refreshReceipts(data,sourceQuantityCells,result);allocationUi()?.refreshReceiptLocks();
      if(reviewingReceipt)refreshReceiptDecision(receiptReview);
      else if(modal.open&&dialogContext?.receipt&&receiptSnapshot(dialogContext.caseId)?.key!==dialogContext.receipt.key)
        requireReceiptReview('Quantities or status have changed.');
      return;
    }
    if (scope !== workspaceScope() && !confirmedSave && !receiptReview && !completedSave) {
      request(true);
      return;
    }
    if (workspaceMemberId && workspaceMemberId !== result.staff?.memberId) companyWorkspaces.clear();
    workspaceMemberId = result.staff?.memberId;
    cachedCompany = false;
    if (scope === 'CURRENT' && result.scope === 'CURRENT' && workspaceMemberId) {
      companyWorkspaces.set(company, structuredClone(result));
    }
    const bundledOrders=result.purchaseOrders;
    if(bundledOrders&&(bundledOrders.company!==company||!Array.isArray(bundledOrders.orders))){showStatus('采购单回执不完整，当前资料已保留。',true);return;}
    const stopReadback=stopWaitingReadback?.company===company?stopWaitingReadback:null;
    const returnedCase=stopReadback&&result.tasks.find(row=>row.id===stopReadback.sourceId)?.quantityCases?.find(item=>item.id===stopReadback.caseId);
    const stopReconciled=stopReadback&&(returnedCase?.decision?.supplierDeliveryDecision==='STOP'||
      result.quantityCasesVersion!==stopReadback.version&&(!returnedCase||returnedCase.status!=='OPEN'||
        stopReadback.caseRevision!==undefined&&returnedCase.revision!==stopReadback.caseRevision));
    if(stopReconciled){stopWaitingReadback=null;cacheDraft();}
    if(stopReadback&&!stopReconciled)document.getElementById('refresh').hidden=false;
    data = result;if(bundledOrders){poData=bundledOrders;poLoadError='';}else if(!quiet)poData=null;draftKey='fmcg-purchase-draft-v1/'+company+'/'+result.staff.staffId+'/'+result.staff.memberId;displayRows().configure(result,company,{sortIdOnly:true});
    if(startupView){
      if(startupView.company===company&&startupView.memberId===result.staff.memberId){
        view=startupView.view;
        if(view==='active')activeCustomer=result.customers.some(customer=>customer.id===startupView.customerId)?startupView.customerId:'';
      }
      startupView=null;
      if (scope !== workspaceScope()) request(true);
    }
    restoreDraft();discardRowOrderDraft(); document.querySelector('#session').textContent = result.staff.staffName;
    if(costRetry){const outcome=data.tasks.find(row=>row.id===costRetry.taskId)?.history.find(event=>event.action==='COST_RETRY_RESULT'&&event.requestId===costRetry.requestId)?.retryOutcome;
      if(outcome){costRetry=null;document.querySelector('#companySelect').disabled=false;modal.close();}
    }
    showStatus(result.customerNamesError||(isSourcingHandoff(completedSave)?'Support Department has been notified.':'')); document.querySelector('nav .demo').textContent='Master CMS · '+time(result.fetchedAt); if(!preserveEditing||(stopReconciled&&view==='active')||(view==='active'&&stockReading()&&!drafts.size&&!sequenceDraft)||(isSourcingHandoff(completedSave)&&document.querySelector('#sourcingFeedback:not([hidden])')))render({refreshActive:ordinaryRefresh&&!stopReconciled});window.DeskDelivery?.setPurchase(data);stockReadback();allocationUi()?.receivedWorkspace();if(!savePending)pumpStock();if(bundledOrders)allocationUi()?.purchaseOrdersRead();if(allocationUi()?.awaitingReadback())document.getElementById('refresh').hidden=false;if(!preserveEditing)focusSavedSource();if(completedSave)recordSaveTiming(completedSave,'READBACK');if(reopenSourcesTaskId){const id=reopenSourcesTaskId;reopenSourcesTaskId=null;if(data.tasks.some(row=>row.id===id)){if(completedSave?.input?.withdraw===true){allocationUi()?.open(id);showStatus('Supplier plan withdrawn.');}else sourceEditor(id);}}if(reopenShortfallAllocation){const id=reopenShortfallAllocation;reopenShortfallAllocation=null;const task=data.tasks.find(row=>row.id===id);if(!modal.open&&task?.customerShortfall?.toArrange>0)allocationUi()?.open(id,'WHOLE',false,true);}if(quiet&&!bundledOrders&&(window.masterTaskSignals||['po','pohistory','payments'].includes(view)))loadPurchaseOrders();if(reviewAfterRefresh){reviewAfterRefresh=false;reviewDraft();}
    pumpStopWaitingQueue();
  }
  window.addEventListener('message', receivePurchaseWorkspace);
  window.addEventListener('message', event => { if(event.source !== window.parent || event.data?.type !== 'PURCHASE_LOGIN_RESULT') return;
    if(event.data.ok) request(); else showStatus(event.data.error || 'Login was not completed.', true); });
  window.addEventListener('message', event=>{
    const message=event.data||{};if(event.source!==window.parent||message.type!=='PURCHASE_COST_RETRY_RESULT'||!costRetry||message.requestId!==costRetry.requestId||message.taskId!==costRetry.taskId||message.company!==costRetry.company)return;
    if(message.ok){costRetry=null;document.querySelector('#companySelect').disabled=false;modal.close();request();return;}
    showStatus(message.error||'Cost retry could not be confirmed. Refresh this task to check the history.',true);
    if(!/504|timeout|processing|not.*confirmed/i.test(message.error||'')){costRetry=null;document.querySelector('#companySelect').disabled=false;}
    request();
  });
function entryIcon(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 4h7v16h-7M3 12h13m-4-4 4 4-4 4"/></svg>';}
function taskEditIcon(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6M14 5l5 5M10 16l-1 4 4-1L22 10a2 2 0 0 0 0-3l-2-2a2 2 0 0 0-3 0z"/></svg>';}
function supplierEditIcon(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6" r="4"/><path d="M12 13a8 8 0 0 0-11 7v2h10m4-6 5-5 3 3-5 5-4 1zM19 12l3 3"/></svg>';}
function dashboardIcon(kind){const shapes={orders:'<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6"/>',tasks:'<path d="m3 6 2 2 3-4M11 6h10m-18 8 2 2 3-4M11 14h10M11 21h10"/>',payments:'<text x="12" y="20" text-anchor="middle" fill="currentColor" stroke="none" font-family="Arial,sans-serif" font-size="23" font-weight="600">$</text>',risk:'<path d="m12 3 10 18H2zM12 9v5m0 3v1"/>',customers:'<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3m2-16a3 3 0 0 1 0 6m1 3a5 5 0 0 1 3 5v2"/>',suppliers:'<path d="M3 21h18M5 21V6l7-3v18m0-12h7v12M8 8v2m0 3v2m8-2v2m0 3v1"/>'};return `<svg viewBox="0 0 24 24" aria-hidden="true">${shapes[kind]||''}</svg>`;}
function taskHistoryIcon(){return '<img src="assets/path-history.png" width="22" height="22" alt="">';}
function stageIcon(i){const icons={"0":"<path d=\"M7 3h12l6 6v22H7zM19 3v7h6\"/><text x=\"16\" y=\"22\" text-anchor=\"middle\">P.O.</text>","1":"<path d=\"M7 3h12l6 6v22H7zM19 3v7h6M11 23h10M11 27h7\"/><text x=\"16\" y=\"18\" text-anchor=\"middle\">INV</text>","2":"<rect x=\"6\" y=\"7\" width=\"21\" height=\"24\" rx=\"2\"/><rect x=\"12\" y=\"3\" width=\"9\" height=\"7\" rx=\"2\" fill=\"white\"/><path d=\"m11 20 4 4 8-9\"/>","3":"<rect x=\"3\" y=\"8\" width=\"30\" height=\"20\" rx=\"1\"/><circle cx=\"18\" cy=\"18\" r=\"7\"/><text x=\"18\" y=\"23\" text-anchor=\"middle\" style=\"font-size:15px\">$</text>","5":"<path d=\"m13 11 10-6 10 6zM14 29h19M16 14v10M23 14v10M30 14v10M2 21h17m-5-5 5 5-5 5\"/>","6":"<path d=\"m8 7 10-4 10 4-10 4zM8 7v9l10 4 10-4V7M18 11v9M8 17v9l10 4 10-4v-9M18 21v9M5 30h26v3H5zM8 33v2M28 33v2\"/>","8":"<path d=\"M3 8h18v17H3zM21 14h6l5 6v5H21M27 14v7h5\"/><circle cx=\"9\" cy=\"27\" r=\"3\" fill=\"white\"/><circle cx=\"26\" cy=\"27\" r=\"3\" fill=\"white\"/><path d=\"M6 15h11m-3-3 3 3-3 3\"/>"};icons[0]='<rect x="2" y="9" width="32" height="18" rx="1"/><text x="18" y="22" text-anchor="middle" style="font-size:10px">P.O.</text>';icons[1]='<rect x="2" y="9" width="32" height="18" rx="1"/><text x="18" y="22" text-anchor="middle" style="font-size:10px">INV.</text>';icons[3]='<rect x="2" y="9" width="32" height="18" rx="1"/><text x="18" y="23" text-anchor="middle" style="font-size:15px">$</text>';return `<svg class="stage-icon" viewBox="0 0 36 36" aria-hidden="true">${icons[i]||''}</svg>`;}
const stages=[
 ['Waiting for P.O.','待采购单','Enter Supplier P.O.','输入供应商采购单','Purchase'],
 ['Waiting For Supplier Inv','待供应商发票','Submit Payment Documents','提交付款文件','Admin'],
 ['Waiting for Acc Review','待财务审核','Acknowledge Documents','确认收到文件','Account'],
 ['Waiting for Payment','待付款','Record Payment','记录付款结果','Account'],
 ['Waiting for Purchase Noted','待采购确认','Acknowledge Payment','确认付款通知','Purchase'],
 ['Waiting for Goods','待来货','Confirm Incoming Qty','确认实收数量','Warehouse'],
 ['Waiting for Repacking','待包装','Confirm Repacking','确认包装完成','Warehouse'],
 ['Waiting for Sales Invoice','待销售发票','Enter Sales Invoice','登记销售发票','Admin'],
 ['Waiting for Shipment','待发货','Confirm Shipment','确认发货','Coordinator']
];


  const dialogMoneyIds=['poDocumentAmount','poRequestAmount','averageLineCost'];
  const dialogMoneyValue=field=>field.dataset.moneyUnset==='1'&&Number(field.value)===0?'':field.value.trim();
  function formatDialogMoney(field){if(!field||field.type==='hidden'||field.disabled||field.readOnly)return;const raw=field.value.trim();if(!raw){field.dataset.moneyUnset='1';field.value='0.00';}else if(/^\d{1,10}(\.\d{1,2})?$/.test(raw))field.value=Number(raw).toFixed(2);}
  // A two-decimal price display must not round the original calculated unit cost.
  const dialogPriceIds=['sourcePrice','planPrice'].flatMap(prefix=>['lpPc','lpCtn','disc3'].map(key=>prefix+'-'+key));
  const dialogPriceValue=field=>field.dataset.priceDisplay===field.value?field.dataset.priceOriginal:field.value.trim();
  function formatDialogPrice(field){if(!field||field.disabled||field.readOnly||field.dataset.priceDisplay===field.value)return;const raw=field.value.trim();if(raw&&!/^\d+(\.\d+)?$/.test(raw))return;field.dataset.priceOriginal=raw;field.value=raw?Number(raw).toFixed(2):'0.00';field.dataset.priceDisplay=field.value;}
  let poPreviewUrl='',closeMobilePoPreview;
  function clearPoPreview(){
    closeMobilePoPreview?.();
    closeMobilePoPreview=null;
    if(poPreviewUrl)URL.revokeObjectURL(poPreviewUrl);
    poPreviewUrl='';
  }
  function formDialog(title,sub,body,buttons='',kind='',supplier=''){
    clearPoPreview();
    delete modal.dataset.issuedSplit;
    modal.classList.remove('split-origin-dialog','receipt-feedback-dialog');
    modal.classList.toggle('po-payment-readonly',kind==='po-payment-readonly');
    parkSaveDialog();
    modal.classList.remove('purchase-plan-dialog','supplier-allocation-dialog');modal.classList.toggle('sources-plan-dialog',false);modal.classList.toggle('task-dialog',kind==='task');modal.classList.toggle('supplier-dialog',kind==='supplier');modal.classList.toggle('special-dialog',kind==='special');
    modal.classList.toggle('po-dialog',kind==='po'||kind==='po-upload'||kind==='po-term'||kind==='po-history'||kind==='po-payment'||kind==='po-payment-readonly');modal.classList.toggle('po-payment-dialog',kind==='po-payment'||kind==='po-payment-readonly');modal.classList.toggle('po-history-dialog',kind==='po-history');modal.classList.toggle('po-upload-dialog',kind==='po-upload');modal.classList.toggle('po-term-dialog',kind==='po-term');
    document.querySelector('#dialogContent').innerHTML=`<div class="dialoghead"><div><h2>${esc(title)}</h2>${supplier?`<strong class="po-dialog-supplier">${esc(supplier)}</strong>`:''}<span class="muted">${company} · ${esc(sub)}</span></div><button class="close" id="closeModal" aria-label="Close">×</button></div><div class="dialogbody">${body}<div id="operationStatus" class="operation-status" role="status" aria-live="polite" hidden></div><div class="error" id="dialogError" role="alert"></div></div><div class="dialogfoot"><div class="actions">${button('Close','id="closeModal"')}${buttons}</div></div>`;
    dialogMoneyIds.forEach(id=>formatDialogMoney(document.getElementById(id)));
    dialogPriceIds.forEach(id=>formatDialogPrice(document.getElementById(id)));
    modal.showModal();
  }
  const contactRoles=['Sales Representative','Sales Manager','Director','Account Dept.','Warehouse','Others'];
  function contactRow(c={}){return `<div class="contact-row">${[['name','Name *'],['role','Role'],['phone','Phone'],['email','Email']].map(([key,label])=>`<label>${label}${key==='role'?`<select data-contact-field="role" aria-label="Contact Role"><option value="">Select Role</option>${contactRoles.map(role=>`<option value="${role.toUpperCase()}" ${String(c.role||'').toUpperCase()===role.toUpperCase()?'selected':''}>${role}</option>`).join('')}</select>`:`<input data-contact-field="${key}" value="${esc(c[key])}" maxlength="160">`}</label>`).join('')}</div>`;}
  function supplierEditor(id,retainedSave){const existing=data.suppliers.find(row=>row.id===id),s=existing||{},brands=Array.isArray(s.brands)?s.brands:[];supplierContext={id:id||'',version:null,loading:Boolean(id),selected:new Set(brands),options:[]};dialogContext={kind:'supplier'};
    const mobileProfile=matchMedia('(max-width:640px)').matches;
    const keyboard={supplierPhone:'tel',supplierEmail:'email',supplierWebsite:'url'};
    const supplierInput=(label,key,value)=>'<div class="field"><label for="'+key+'">'+label+'</label><input id="'+key+'"'+(mobileProfile&&keyboard[key]?' inputmode="'+keyboard[key]+'"':'')+' value="'+esc(value)+'" maxlength="200"></div>';
    const registration=[['Registration','supplierRegistration',s.registration],['Company Registration (New)','supplierRegistrationNew',''],['TIN No.','supplierTin','']].map(args=>supplierInput(...args)).join('');
    const contactInfo=[['Phone','supplierPhone',s.phone],['Email','supplierEmail',s.email],['Website','supplierWebsite',s.website]].map(args=>supplierInput(...args)).join('');
    const extraGroup=(label,fields)=>mobileProfile?'<details class="supplier-profile-extra full"><summary>'+label+'</summary><div>'+fields+'</div></details>':fields;
    formDialog(mobileProfile&&existing?s.name:existing?'Edit Supplier':'Add Supplier','Shared by NCT and GHR',`
 <div class="supplier-tabs" role="tablist" aria-label="Supplier information"><button role="tab" id="supplier-tab-company" aria-controls="supplier-company-panel" aria-selected="true" data-supplier-tab="company">${mobileProfile?'Details':'Company Info'}</button><button role="tab" id="supplier-tab-contacts" aria-controls="supplier-contacts-panel" aria-selected="false" data-supplier-tab="contacts">${mobileProfile?'Contacts':'Phone Book'}</button><button role="tab" id="supplier-tab-brands" aria-controls="supplier-brands-panel" aria-selected="false" data-supplier-tab="brands">Brands <b id="brandTabCount">${brands.length}</b></button></div>
 <section id="supplier-company-panel" role="tabpanel" aria-labelledby="supplier-tab-company" data-supplier-panel="company"><div class="supplier-form"><div class="supplier-name-pair full"><div class="field"><label for="supplierName">Company Name *</label><input id="supplierName" maxlength="160" value="${esc(s.name)}"></div><div class="field"><label for="supplierShortName">Short Name</label><input id="supplierShortName" maxlength="40" value="${esc(s.shortName||'')}" placeholder="ABC TRADING"></div></div>${mobileProfile?contactInfo+extraGroup('Registration &amp; tax',registration):registration+contactInfo}<div class="field full"><label for="supplierAddress">Office Address</label><textarea id="supplierAddress" maxlength="500">${esc(s.address)}</textarea></div><div class="field full"><label for="supplierWarehouseAddress">Warehouse Address</label><label class="supplier-same-address"><input type="checkbox" id="supplierSameAsOffice"> Same as Office Address</label><textarea id="supplierWarehouseAddress" maxlength="500"></textarea></div>${mobileProfile?extraGroup('Bank account',`<div class="supplier-bank-pair"><div class="field"><label for="supplierBankName">Bank Name</label><input id="supplierBankName" type="text" maxlength="160" value="${esc(s.bankName||'')}"></div><div class="field"><label for="supplierBankAccountNo">Account No.</label><input id="supplierBankAccountNo" type="text" maxlength="64" value="${esc(s.bankAccountNo||'')}" autocomplete="off"></div></div>`):`<div class="supplier-bank-fields full"><h3>Bank Account Details</h3><div class="supplier-bank-pair"><div class="field"><label for="supplierBankName">Bank Name</label><input id="supplierBankName" type="text" maxlength="160" value="${esc(s.bankName||'')}"></div><div class="field"><label for="supplierBankAccountNo">Account No.</label><input id="supplierBankAccountNo" type="text" maxlength="64" value="${esc(s.bankAccountNo||'')}" autocomplete="off"></div></div></div>`}</div></section>
 <section id="supplier-contacts-panel" role="tabpanel" aria-labelledby="supplier-tab-contacts" data-supplier-panel="contacts" hidden><div id="supplierContacts"></div><button class="btn" id="addSupplierContact">＋ Add Contact</button></section>
 <section id="supplier-brands-panel" role="tabpanel" aria-labelledby="supplier-tab-brands" data-supplier-panel="brands" hidden><div class="brand-picker-tools"><input id="brandSearch" placeholder="Search brand" aria-label="Search brand"><label class="brand-selected-only"><input type="checkbox" id="selectedBrandsOnly"> Selected only</label></div><div class="brand-picker-summary"><b id="selectedBrandCount">${brands.length} selected</b><div><button class="btn" id="selectShownBrands">Select results</button><button class="btn" id="clearShownBrands">Clear results</button></div></div><div id="brandOptions" class="brand-options" aria-label="Brand choices"></div><p class="brand-source-note">The brand list is loading. Add new brands in POINTBASE.</p></section>
 `, '<span id="supplierChangeStatus" role="status"></span><button class="btn primary" id="saveSupplier"'+(id?' disabled':'')+'>Save</button>','supplier');
    document.querySelector('#supplierContacts').innerHTML=(Array.isArray(s.contacts)&&s.contacts.length?s.contacts:[{}]).map(contactRow).join('');
    const context=supplierContext;
    const office=document.querySelector('#supplierAddress'),warehouse=document.querySelector('#supplierWarehouseAddress'),same=document.querySelector('#supplierSameAsOffice');
    let otherAddress='';
    const syncWarehouse=()=>{
      warehouse.readOnly=same.checked;
      warehouse.value=same.checked?office.value:otherAddress;
    };
    office.addEventListener('input',()=>{if(same.checked)syncWarehouse();});
    warehouse.addEventListener('input',()=>{otherAddress=warehouse.value;});
    same.addEventListener('change',syncWarehouse);
    document.querySelector('#dialogContent').addEventListener('input',updateSupplierSaveButton);
    document.querySelector('#dialogContent').addEventListener('change',updateSupplierSaveButton);
    const fillSupplierForm=(profile,committed)=>{
      context.version=profile.version;context.loading=false;context.selected=new Set(profile.brands||[]);
      for(const [key,field]of Object.entries(supplierFields))document.querySelector('#'+field).value=profile[key]||'';
      same.checked=profile.warehouseSameAsOffice===true;otherAddress=warehouse.value;syncWarehouse();
      document.querySelector('#supplierContacts').innerHTML=(profile.salesContacts?.length?profile.salesContacts:[{}]).map(contactRow).join('');
      if(committed)context.baseline=supplierFormFingerprint(supplierFormValues());
      drawBrands();
    };
    if(retainedSave)fillSupplierForm({...retainedSave.values,version:retainedSave.expectedVersion});
    else if(id){freezeDialog(true);readOperation('PURCHASE_PROFILE_REQUEST',{supplierId:id}).then(profile=>{if(supplierContext!==context||!modal.open)return;freezeDialog(false);fillSupplierForm(profile,true);}).catch(error=>{if(supplierContext===context)document.querySelector('#dialogError').textContent=error.message;});}
    readOperation('PURCHASE_BRANDS_REQUEST').then(options=>{if(supplierContext!==context||!modal.open)return;context.options=options;document.querySelector('.brand-source-note').textContent='Add new brands in POINTBASE.';drawBrands();}).catch(error=>{if(supplierContext===context&&modal.open)document.querySelector('.brand-source-note').textContent=error.message+' Existing brands are retained.';});
    document.querySelector('#brandOptions').innerHTML=brands.length?brands.map(brand=>`<label class="brand-choice"><input type="checkbox" data-brand="${esc(brand)}" checked><span>${esc(brand)}</span></label>`).join(''):'<div class="note">Loading POINTBASE brands…</div>';
  }
  function specialDialog(){dialogContext={kind:'special'};const rows=data.tasks.filter(row=>row.customerId===customerId&&!row.archived&&!row.specialPurchase),chosen=rows.find(row=>selected.has(row.id))||rows[0];if(!chosen)return;
    const customer=data.customers.find(row=>row.id===customerId);
    formDialog('Special Purchase','Add a special purchase line',`<div class="special-context"><div><span>Customer</span><b>${esc(customer?.name)}</b></div><div><span>Supplier</span><b id="specialSupplier">${esc(supplierName(chosen.supplierId))}</b></div></div><div class="field source-field"><label for="specialSource">Add Item From *</label><select id="specialSource">${rows.map(row=>`<option value="${esc(row.id)}" ${row.id===chosen.id?'selected':''}>Row ${String(rows.indexOf(row)+1).padStart(3,'0')} · ${esc(row.name)} · ${esc(row.barcode)}</option>`).join('')}</select></div><div class="source-product" id="specialProduct"><b>${esc(chosen.name)}</b><span>${esc(chosen.barcode)} · ${esc(chosen.packing)}</span></div><div class="special-qty"><div><span>Original Qty</span><b id="specialOriginal">${chosen.ord} CTN</b></div><span class="qty-symbol">＋</span><div><label for="specialQty">Extra Qty *</label><div class="extra-input"><input id="specialQty" type="number" min="1" step="1" placeholder="20"><span>CTN</span></div></div><span class="qty-symbol">＝</span><div class="total"><span>Total Purchase</span><b id="specialTotal">—</b></div></div><div class="field reason-field"><label for="specialReason">Reason *</label><textarea id="specialReason" placeholder="Example: Add 20 cartons to qualify for the supplier volume price."></textarea></div><div class="special-explain">The new line appears below its source. The source quantity stays the same.</div>`,'<button class="btn special-button" id="saveSpecial">＋ Add</button>','special');
  }
  function taskEditor(id,tab='qty'){
    if(drafts.size||sequenceDraft){showStatus('请先保存或取消当前修改，再编辑任务。',true);return;}
    const row=data.tasks.find(item=>item.id===id);if(!row)return;
    const previous=dialogContext?.kind==='task'&&dialogContext.taskId===id?dialogContext:null;
    if(previous&&document.querySelector('#taskNewQty')){previous.qty=document.querySelector('#taskNewQty').value;previous.reason=document.querySelector('#taskQtyReason').value;}
    if(previous&&document.querySelector('#averageLineCost')){previous.lineCost=dialogMoneyValue(document.querySelector('#averageLineCost'));previous.cartons=document.querySelector('#averageCartons').value;previous.note=document.querySelector('#averageNote').value;}
    dialogContext={kind:'task',taskId:id,qty:previous?.qty??'',reason:previous?.reason??'',lineCost:previous?.lineCost??'',cartons:previous?.cartons??'',note:previous?.note??'',tab};
    const hasSupplier=Boolean(row.supplierId&&data.suppliers.some(item=>item.id===row.supplierId));
    let content=tab==='cost'?`<p>Last capture: <b>${esc(time(row.costCapturedAt))}</b></p>${row.costErrorReason?'<p class="task-cost-error">'+esc(row.costErrorReason)+'</p>':''}<p>Catch cost for this row only. Manually edited prices are preserved.</p>`:tab==='average'?`<div class="task-qty-fields"><label>Line Cost · MYR<input class="money" style="max-width:none;height:30px;margin-top:5px" aria-label="Line Cost MYR" id="averageLineCost" type="number" min="0" step="0.01" value="${esc(dialogContext.lineCost)}"></label><label>Total CTN · including free<input class="money" style="max-width:none;height:30px;margin-top:5px" aria-label="Total CTN including free cartons" id="averageCartons" type="number" min="1" max="9999" step="1" value="${esc(dialogContext.cartons)}"></label></div><p>Average Cost / CTN: <b id="averageResult">—</b></p><label class="task-reason">Internal Note<textarea id="averageNote" maxlength="2000" rows="2">${esc(dialogContext.note)}</textarea></label><p>Apply to LP/CTN · Disc.1 / 2 / 3 = 0<br>Quantities and stock remain unchanged.</p>`:`<div class="task-qty-fields"><div><label>Customer Qty</label><b>${qtyDigits(row.ord)} CTN</b></div><label for="taskNewQty">New Qty<div class="task-qty-input"><input id="taskNewQty" type="number" min="1" max="${Math.min(9999,row.ord-1)}" step="1" value="${esc(dialogContext.qty)}" ${hasSupplier?'':'disabled'}><span>CTN</span></div></label></div><label class="task-reason" for="taskQtyReason">Customer-visible Reason *<textarea id="taskQtyReason" maxlength="2000" rows="2" ${hasSupplier?'':'disabled'}>${esc(dialogContext.reason)}</textarea></label><p>Reduction only · Current limit ${qtyDigits(row.ord)} CTN</p><button class="btn" id="editSupplierPlan" ${hasSupplier?'':'disabled'}>Supplier Total Qty</button>`;
    let actions=tab==='cost'?button('Catch Cost',`id="retryTaskCost" data-task-id="${esc(id)}"`):tab==='qty'?`<button class="btn primary" id="saveTaskQty" ${hasSupplier?'':'disabled'}>Save Change</button>`:tab==='average'?`<button class="btn primary" id="applyAverageCost" ${hasSupplier?'':'disabled'}>Apply Cost</button>`:'';
    if(tab==='qty'&&(row.procurementSource||data.staff?.canEditCustomerDemand!==true)){
      content=`<div class="task-qty-fields"><div><label>Customer Demand</label><b>${qtyDigits(row.ord)} CTN</b></div></div><p>Admin manages customer demand. Purchase manages supplier quantities and stock allocation.</p><button class="btn primary" id="editSupplierPlan" ${hasSupplier?'':'disabled'}>Supplier P.O. Qty</button>`;
      actions='';
    }
    formDialog('Edit Purchase Task','',`<div class="task-identity"><b class="task-barcode">${esc(row.barcode)}</b><b>${esc(row.name)}</b><span>${esc(row.packing)} · ${esc(supplierName(row.supplierId))}</span><details class="task-received"><summary aria-label="Order received information">ⓘ</summary><span>Order received: ${esc(time(row.masterReceivedAt))} · ${esc(row.submittedByName)}</span></details></div><div class="task-tabs">${[['cost','Catch Cost'],['qty',data.staff?.canEditCustomerDemand?'Customer Demand / Admin':'Purchase Qty'],['average','Cost Calculator']].map(([key,label])=>`<button data-task-tab="${key}" class="${tab===key?'active':''}" ${key!=='cost'&&!hasSupplier?'disabled':''}>${label}</button>`).join('')}</div>${!hasSupplier?'<p class="task-supplier-required">Select and save a supplier in this row before quantity or cost adjustments.</p>':''}<div class="task-action-body">${content}</div>`,actions,'task');
    modal.classList.add?.('task-dialog');if(tab==='average')previewAverageCost();
  }
  function sourceEditor(id){
    const candidate=data.tasks.find(row=>row.id===id),row=candidate?.procurementSource?data.tasks.find(row=>row.id===candidate.customerDemandTaskId):candidate;if(!row)return;
    dialogContext={kind:'additional-source',taskId:row.id};const sources=window.purchaseTaskGrid.sources(row,data.tasks),remaining=window.purchaseTaskGrid.stockCoverage(row,data.tasks,data.allocations||[]).remaining;
    const canAdd=remaining>0&&row.procurement?.totalCtn>0;
    const fields=[['lpPc','LP/Pc'],['lpCtn','LP/Ctn'],['disc1','Disc.1 %'],['disc2','Disc.2 %'],['disc3','Disc.3 MYR']];
    formDialog('Supplier Plan',data.customers.find(c=>c.id===row.customerId)?.shortName||row.name,
      '<div class="task-identity"><b>'+esc(row.barcode)+'</b><b>'+esc(row.name)+'</b><span>'+esc(row.packing)+'</span></div><p>Demand '+qtyDigits(row.ord)+' · Planned '+qtyDigits(row.sourcing?.orderedCtn??row.procurement?.totalCtn)+' · Remaining '+remaining+'</p><table class="rowlist source-table"><thead><tr><th>Supplier</th><th>Qty</th><th>Net Cost</th><th>Line Cost</th><th>P.O.</th><th>Saved / Confirmed</th><th></th></tr></thead><tbody>'+sources.map(source=>'<tr><td>'+esc(supplierName(source.supplierId))+'</td><td>'+qtyDigits(source.procurement?.totalCtn)+'</td><td>'+num(source.netCostCtn)+'</td><td>'+num(window.purchaseTaskGrid.totals([source]).amount)+'</td><td>'+esc(source.po||'Pending')+'</td><td>'+esc(shortTime(source.procurement?.updatedAt))+'<small>by '+esc(source.procurement?.updatedBy||'—')+'</small>'+ (source.procurement?.confirmedAt?'<small>Confirmed '+esc(shortTime(source.procurement.confirmedAt))+' · by '+esc(source.procurement.confirmedBy)+'</small>':source.po?'<small>P.O. '+esc(shortTime(source.history.filter(event=>event.action==='PURCHASE_PO_ASSIGNED').at(-1)?.time))+'</small>':'<small>Not confirmed</small>')+'</td><td><button class="btn" data-plan-source="'+esc(source.id)+'">Edit</button> <button class="btn" '+(source.po?'data-po-view':'data-source-po-task')+'="'+esc(source.id)+'">P.O.</button></td></tr>').join('')+'</tbody></table>'+
      (canAdd?'<section class="additional-plan"><h3>Add Supplier</h3><div class="source-purchase-form"><label for="sourceSupplier">Supplier</label><select id="sourceSupplier"><option value="">Select</option>'+data.suppliers.map(supplier=>'<option value="'+esc(supplier.id)+'">'+esc(supplier.shortName||supplier.name)+'</option>').join('')+'</select><label for="sourceTransport">Transport *</label><select id="sourceTransport" required><option value="">Select Transport</option><option value="SUPPLIER_DELIVER" >Supplier Deliver</option><option value="SELF_COLLECT" >Self Collect</option></select><label for="sourceQty">Order Qty</label><input id="sourceQty" type="number" min="1" max="'+remaining+'" value="'+remaining+'">'+fields.map(([key,label])=>'<label for="sourcePrice-'+key+'">'+label+'</label><input id="sourcePrice-'+key+'" type="number" min="0" step="0.01" value="'+(Number.isFinite(row[key])?(key==='disc1'||key==='disc2'?row[key]*100:row[key]):'')+'">').join('')+'<label>Net Cost</label><b id="sourceNetCost">—</b><label>Line Cost</label><b id="sourceLineCost">—</b><label for="sourceReason">Internal note</label><textarea id="sourceReason" rows="2" maxlength="2000"></textarea></div></section>':'<p>'+(remaining>0?'Save the first supplier quantity before adding another.':sources.some(source=>(source.quantityCases||[]).some(item=>item.kind==='RECEIPT'&&item.quantity>0&&['CREDIT','REFUND'].includes(item.decision?.supplierDecision)))?'Update the original suppliers confirmed total before replacing the remainder. Existing shortages and claims are retained.':'No outstanding quantity to purchase.')+'</p>'),canAdd?'<button class="btn primary" id="saveAdditionalSource">Save Supplier Plan</button>':'','po');
    if(data.staff.canEditCustomerDemand)document.querySelector('.dialogbody').insertAdjacentHTML('beforeend','<button class="btn" data-task-edit="'+esc(row.id)+'">Admin: Edit Customer Demand</button>');
    modal.classList.toggle('sources-plan-dialog',canAdd);if(canAdd)previewSourceCost();
  }
  function sourcePlanPrices(){const values={};for(const key of ['lpPc','lpCtn','disc1','disc2','disc3']){const field=document.querySelector('#sourcePrice-'+key);if(!field)return null;const raw=dialogPriceIds.includes(field.id)?dialogPriceValue(field):field.value.trim();values[key]=raw===''?NaN:Number(raw)/(key==='disc1'||key==='disc2'?100:1);}return values;}
  function previewSourceCost(){const values=sourcePlanPrices();if(!values)return;const net=values.lpCtn*(1-values.disc1)*(1-values.disc2)-values.disc3;document.querySelector('#sourceNetCost').textContent=num(net);document.querySelector('#sourceLineCost').textContent=num(net*Number(document.querySelector('#sourceQty').value));}
  function supportQtyMarker(row){
    const history=row.supportQtyHistory||[];
    if(!history.length||row.procurementSource)return '';
    const stamp=new Intl.DateTimeFormat('en-MY',{timeZone:'Asia/Kuala_Lumpur',dateStyle:'short',timeStyle:'short'});
    const id='purchase-qty-history-'+row.id;
    return '<span class="purchase-qty-history"><button type="button" aria-label="Support quantity change history" aria-describedby="'+esc(id)+'">◆</button><span role="tooltip" id="'+esc(id)+'">'+history.slice(0,6).map(item=>
      '<span>'+esc(stamp.format(new Date(item.at)))+' · '+esc(item.by)+' · Desk '+esc(item.desk)+'<b>'+qtyDigits(item.beforeRequested)+' → '+qtyDigits(item.requested)+' CTN</b></span>').join('')+'</span></span>';
  }

  function fullReceiptReview(item,row){
    if(item?.kind!=='RECEIPT'||item.quantity!==0)return false;
    if(item.receivingIssue===false)return true;
    const w=row?.warehouse,feedback=item.warehouseFeedback;
    if(item.receivingIssue!==true||item.taskId!==row?.id||feedback?.kind!=='CORRECTION'||
      w?.hasPhysicalReceipt!==true||w.rejected!==0||w.accepted!==item.accepted||
      !Number.isSafeInteger(item.planned)||item.planned<=0||item.accepted!==item.planned||
      (w.stock?.cases||[]).some(stockCase=>stockCase.status!=='RESOLVED'))return false;
    const genericCorrection=/^Correction 修改(?: · \d+ → \d+ CTN)?$/;
    const poHistory=(row.receiptHistory||[]).filter(entry=>entry.po===row.po);
    const final=poHistory.at(-1);
    // Purchase's receipt projection already follows the authoritative chain.
    // The correction's exact delta and final quantity are separate from its reason.
    return Boolean(row.po&&genericCorrection.test(feedback.reason||'')&&final?.kind==='CORRECTION'&&
      genericCorrection.test(final.reason||'')&&Number.isSafeInteger(final.received)&&final.received>0&&
      final.totalReceived===item.accepted&&final.shortfall===0&&
      poHistory.every(entry=>Number.isSafeInteger(entry.rejected)&&entry.rejected===0));
  }
  function activeReceiptAlert(source){
    const receipts=(source.quantityCases||[]).filter(item=>item.kind==='RECEIPT'&&item.status!=='RESOLVED');
    return receipts.some(item=>item.quantity>0)||source.warehouse?.issue===true&&
      (!receipts.length||receipts.some(item=>!fullReceiptReview(item,source)));
  }
  function sourceQuantityCells(row){
    const ordered=row.procurementSource?row.procurement?.totalCtn:row.sourcing?.orderedCtn??row.procurement?.totalCtn;
    const received=row.procurementSource?row.warehouse?.accepted:row.sourcing?row.sourcing.hasReceipt?row.sourcing.receivedCtn:null:row.warehouse?.accepted??row.inc;
    const orderText=row.procurementSource?qtyDigits(ordered):'<span class="quantity-aligned"><span>'+qtyDigits(row.ord)+'</span><span class="quantity-divider" aria-hidden="true">|</span><span class="'+(Number.isSafeInteger(ordered)&&ordered!==row.ord?'qty-mismatch':'')+'">'+qtyDigits(ordered)+'</span></span>';
    const shortage=!Array.isArray(row.quantityCases)&&row.po&&(row.shortage||row.warehouse?.issue||(!row.procurementSource&&(row.inc!=null||row.procurement?.totalCtn<row.ord)&&row.ord>(row.inc||0)));
    const receiptStopped=(row.quantityCases||[]).some(item=>item.kind==='RECEIPT'&&item.decision?.supplierDeliveryDecision==='STOP');
    const cases=kind=>(row.quantityCases||[]).filter(item=>item.kind===kind).map(item=>'<button class="quantity-case '+(item.status==='RESOLVED'?'resolved':item.financeRequired?'financial':'pending')+'" data-quantity-case="'+esc(item.id)+'" aria-label="'+(kind==='RECEIPT'&&fullReceiptReview(item,item.taskId===row.id?row:data.tasks.find(source=>source.id===item.taskId))?'Receipt review':(kind==='UNPLACED'?'Unplaced / 未采购':'Receiving issue / 收货异常')+' '+qtyDigits(item.quantity))+'" aria-description="'+esc(item.owner||'Resolved / 已解决')+'">'+(item.quantity?'−'+qtyDigits(item.quantity):'!')+'</button>').join('');
    const orderControl='<button class="quantity-reference '+(row.qtyEdited?'demand-edited':'')+'" data-sources="'+esc(row.id)+'" aria-label="Supplier sources / 采购来源">'+orderText+'</button>';
    const history=supportQtyMarker(row);
    return '<td class="order-quantity">'+(history?'<span class="purchase-qty-with-history">'+history+orderControl+'</span>':orderControl)+cases('UNPLACED')+'<small>'+ (row.procurementSource?'Extra P.O. 补采购':'This P.O. 本单 '+qtyDigits(row.procurement?.totalCtn))+'</small>'+(row.demandReviewRequired?'<small class="muted">'+(view==='active'?'Admin review':'Admin review 旧减量待核对')+'</small>':'')+'</td><td class="received-quantity">'+(receiptStopped?'<span class="quantity-reference receipt-stopped">'+qtyDigits(received)+'</span>':Number.isSafeInteger(received)&&Number.isSafeInteger(ordered)&&received===ordered?'<span class="quantity-reference receipt-complete">'+qtyDigits(received)+'</span>':'<button class="quantity-reference '+(row.warehouse?.issue?'receipt-problem':'')+'" data-sources="'+esc(row.id)+'">'+qtyDigits(received)+'</button>')+''+cases('RECEIPT')+(!row.procurementSource&&row.sourcing?.sourceIds?.length>1?'<small>本单 '+qtyDigits(row.warehouse?.accepted)+'</small>':'')+(shortage?'<button class="cost-error" data-shortage="'+esc(row.id)+'" aria-label="Resolve shortage / 处理差额">'+(view==='active'?'Resolve shortage':'处理差额')+'</button>':'')+'</td>';
  }
  function sourceDemandCapacity(row){
    const parent=row.procurementSource?data.tasks.find(task=>task.id===row.customerDemandTaskId):row;
    if(!parent)return 0;
    const elsewhere=data.tasks.filter(task=>task.id!==row.id&&(task.id===parent.id||task.customerDemandTaskId===parent.id)).reduce((sum,task)=>sum+(task.procurement?.totalCtn||0),0);
    return Math.max(0,parent.ord-elsewhere);
  }
  function receiptSnapshot(caseId){
    const workspace=latestReceiptWorkspace?.company===company?latestReceiptWorkspace:data;
    const row=workspace?.tasks.find(task=>task.quantityCases?.some(item=>item.id===caseId));
    const item=row?.quantityCases.find(item=>item.id===caseId);
    if(item?.kind!=='RECEIPT')return null;
    const root=row.procurementSource?workspace.tasks.find(task=>task.id===row.customerDemandTaskId):row;
    const demand=root?.requested??root?.ord,covered=root?.supplyAllocation?.received;
    const known=Number.isSafeInteger(demand)&&Number.isSafeInteger(covered)&&covered>=0&&covered<=demand;
    const version=workspace.quantityCasesVersion;
    const supply=root?.supplyAllocation;
    // An unresolved short delivery is already excluded from waiting. If Purchase explicitly chose WAIT,
    // use the allocation projection without this supplier and keep the other incoming P.O.s.
    const otherWaiting=item.receivingIssue===true&&item.decision?.supplierDeliveryDecision==='WAIT'
      ?supply?.supplierWaitingAfterStop?.[row.id]??(supply?.waiting===0?0:null)
      :supply?.waiting;
    const unplaced=supply?.unplaced;
    const savedReplacement=workspace.tasks.filter(source=>source.customerDemandTaskId===root?.id&&
      source.procurementSource&&source.supplyPurpose==='REPLACE_GAP'&&!source.po&&!source.archived&&
      !source.procurement?.cancelledPoLine&&Number.isSafeInteger(source.procurement?.totalCtn)&&Number.isSafeInteger(source.replacementLimit))
      .reduce((total,source)=>total+Math.min(source.procurement.totalCtn,source.replacementLimit),0);
    const toArrange=known&&Number.isSafeInteger(otherWaiting)&&otherWaiting>=0&&
      Number.isSafeInteger(unplaced)&&unplaced>=0&&covered+otherWaiting+unplaced<=demand
      ?unplaced+Math.max(0,demand-covered-otherWaiting-unplaced-savedReplacement):null;
    return {row,item,demand,covered,toArrange,shortage:known?demand-covered:null,version,
      key:JSON.stringify([version,demand,covered,toArrange])};
  }
  function requireReceiptReview(message,reading=false){
    const confirm=document.getElementById('saveReceiptDecision'),refresh=document.getElementById('refreshReceiptDecision');
    if(!confirm||!refresh)return;
    confirm.disabled=true;
    refresh.hidden=false;
    refresh.disabled=reading;
    document.getElementById('dialogError').textContent=message;
  }
  function refreshReceiptDecision(previous){
    const next=receiptSnapshot(previous.caseId);
    if(!next){requireReceiptReview('This case is no longer open. Close this window to check the task.');return;}
    if(previous.shortReceiptConfirmation){
      if(canConfirmShortReceipt(next))shortReceiptConfirmation(next,'Review the current quantities and confirm again.');
      else receiptDecisionEditor(next);
      return;
    }
    const draft={
      delivery:document.getElementById('receiptSolution').value,
      supplier:document.querySelector('input[name="receiptSupplierDecision"]:checked')?.value,
      route:document.getElementById('shortfallRoute')?.value,
    };
    const old=previous.receipt;
    receiptDecisionEditor(next,draft);
    const quantityChanged=old.item.accepted!==next.item.accepted||old.item.quantity!==next.item.quantity||
      old.covered!==next.covered||old.shortage!==next.shortage;
    if(document.getElementById('saveReceiptDecision')&&next.shortage!==null&&next.version){
      const before=quantityChanged?'Previously: P.O. received '+qtyDigits(old.item.accepted)+', customer covered '+qtyDigits(old.covered)+'. ':'';
      document.getElementById('dialogError').textContent=before+'Review the current quantities and confirm again.';
    }
  }
  const warehouseFeedbackLabels=new Map([
    ['Supplier short-shipped','Short delivery'],
    ['Supplier short-shipped 供应商少发货','Short delivery'],
    ['Short delivery 供应商少发货','Short delivery'],
    ['Damaged goods rejected 货物损坏，拒收','Damaged goods rejected'],
    ['Wrong goods supplied 供应商发错货','Wrong goods supplied'],
  ]);
  const warehouseFeedbackLabel=reason=>warehouseFeedbackLabels.get(reason)??reason;

  const purchaseComplete=label=>'<span class="purchase-complete"><span aria-hidden="true">✓</span> '+esc(label)+'</span>';
  const currentPoStatus=doc=>purchaseComplete(doc.systemIssued===true?'Issued':'P.O. on file');
  function receiptStatement({row,item,demand,covered,shortage}){
    const decision=item.decision||{};
    const audit=(date,actor)=>[Number.isFinite(Date.parse(date))?shortTime(date):'',actor].filter(Boolean).join(' · ');
    const entries=(row.receiptHistory||[]).filter(entry=>entry.po===row.po&&Number.isSafeInteger(entry.received));
    const complete=fullReceiptReview(item,row);
    const status=item.status==='RESOLVED'?'Closed':complete?'Received in full':
      decision.supplierDeliveryDecision==='STOP'?'Waiting stopped':decision.supplierDeliveryDecision==='WAIT'?'Awaiting delivery':'Open';
    const qty=value=>Number.isSafeInteger(value)?qtyDigits(value)+' CTN':'—';
    const metric=(label,value,short=false)=>'<div><dt>'+label+'</dt><dd'+
      (short&&value>0?' class="receipt-statement-short"':'')+'>'+qty(value)+'</dd></div>';
    const receiptLines=entries.map(entry=>{
      const label=entry.kind==='CORRECTION'?'Receipt correction':entry.followUp?'Follow-up received':'Received';
      const stamp=audit(entry.at,entry.by);
      return '<li><div><span>'+label+'</span><strong>'+qty(entry.received)+'</strong></div>'+
        (stamp?'<small>'+esc(stamp)+'</small>':'')+'</li>';
    }).join('');
    const stoppedHistory=decision.supplierDeliveryDecision==='STOP'
      ?window.purchaseTaskInfo?.model(row.customerDemandTaskId||row.id,'',row.id)?.receipts||entries:[];
    const history=stoppedHistory.length&&window.purchaseTaskInfo?.receiptHistoryTable
      ?'<div class="stopped-receipt-history">'+window.purchaseTaskInfo.receiptHistoryTable(stoppedHistory)+'</div>'
      :receiptLines?'<ol>'+receiptLines+'</ol>':'';
    const reason=item.warehouseFeedback?.reason||entries.findLast(entry=>entry.reason)?.reason;
    const feedback=warehouseFeedbackLabel(reason);
    const decisionStamp=audit(decision.at,decision.by);
    return '<section class="receipt-statement"><div class="receipt-statement-heading"><h3>Supplier delivery</h3>'+(item.status==='RESOLVED'||complete?purchaseComplete(status):'<span class="receipt-statement-status">'+status+'</span>')+'</div>'+
      '<dl class="receipt-statement-metrics">'+metric('Ordered',item.planned)+metric('Received total',item.accepted)+
      metric('Outstanding',item.quantity,true)+'</dl>'+(decisionStamp?'<p class="receipt-statement-audit">Decision record · '+esc(decisionStamp)+'</p>':'')+'</section>'+
      (history?'<section class="receipt-statement-history"><h3>Receipt history</h3>'+history+'</section>':'')+
      (feedback?'<p class="receipt-feedback-note receipt-statement-note"><strong>'+ (complete?'Original warehouse feedback':'Warehouse feedback')+'</strong><span>'+esc(feedback)+'</span></p>':'')+
      '<section class="receipt-statement-customer"><h3>Customer order</h3><dl class="receipt-statement-metrics">'+metric('Ordered',demand)+
      metric('Covered',covered)+metric('Short',shortage,true)+'</dl></section>';
  }
  function canConfirmShortReceipt(snapshot){
    const item=snapshot?.item;
    return snapshot?.toArrange!=null&&snapshot.version&&item?.status==='OPEN'&&item.receivingIssue===true&&
      Number.isSafeInteger(item.accepted)&&item.accepted>0&&Number.isSafeInteger(item.quantity)&&item.quantity>0&&
      item.decision?.supplierDeliveryDecision!=='STOP';
  }
  function shortReceiptConfirmation(snapshot,notice=''){
    const {row,item,toArrange}=snapshot;
    const supplier=data.suppliers.find(entry=>entry.id===row.supplierId);
    dialogContext={kind:'quantity-case',taskId:row.id,caseId:item.id,receipt:snapshot,shortReceiptConfirmation:true};
    formDialog('Stop waiting for '+qtyDigits(item.quantity)+' CTN?',row.po,
      '<p><strong>'+esc(supplier?.shortName||supplier?.name||row.supplierId)+'</strong> · '+esc(row.name)+'</p>'+
      '<dl class="receipt-statement-metrics"><div><dt>Received</dt><dd>'+qtyDigits(item.accepted)+' CTN</dd></div>'+
      '<div><dt>To arrange</dt><dd>'+qtyDigits(toArrange)+' CTN</dd></div></dl>'+
      '<button type="button" class="purchase-info-link" id="viewFullReceiptDecision">Receipt details</button>',
      '<button class="btn" id="refreshReceiptDecision" hidden>Refresh quantities</button><button type="button" class="btn primary" id="saveReceiptDecision">Confirm</button>','task');
    modal.classList.add('receipt-feedback-dialog');
    modal.querySelector('.dialogfoot #closeModal').textContent='Cancel';
    if(notice)document.getElementById('dialogError').textContent=notice;
  }
  function receiptDecisionEditor(snapshot,draft){
    const {row,item,demand,covered,shortage}=snapshot;
    if(fullReceiptReview(item,row)){
      dialogContext={kind:'receipt-review',taskId:row.id,caseId:item.id};
      formDialog('Receipt Review',row.po,
        receiptStatement(snapshot)+'<p>Goods received in full. The original receiving issue is retained for Finance reconciliation.</p>','','task');
      modal.classList.add('receipt-feedback-dialog');
      return;
    }
    const decision=item.decision||{},current=decision.supplierDeliveryDecision||'WAIT';
    const readOnly=decision.customerShortfallRoute==='SUPPORT_SPLIT';
    dialogContext={kind:'quantity-case',taskId:row.id,caseId:item.id,receipt:snapshot};
    const waitText=Number.isSafeInteger(item.quantity)&&item.quantity>0
      ? 'Wait for '+item.quantity+' CTN' : 'Wait for replenishment';
    formDialog('Receiving Shortfall',row.po,
      receiptStatement(snapshot)+
      (covered===0&&item.accepted>0?'<p class="muted">No received stock is currently allocated for this customer.</p>':'') +
      '<div class="receipt-feedback-field"><label for="receiptSolution">Next step</label><select id="receiptSolution"><option value="WAIT">'+waitText+'</option><option value="STOP">Stop waiting</option></select></div><div class="receipt-feedback-options" id="receiptStopOptions" hidden>'+[['CN_PROMISED','Supplier will issue a CN'],['FUTURE_DEDUCTION','Deduct the amount from the next payment'],['SUPPLIER_REFUSED','Supplier declined responsibility']].map(([value,label])=>'<label><input type="radio" name="receiptSupplierDecision" value="'+value+'"'+(decision.supplierDecision===value?' checked':'')+'><span>'+label+'</span></label>').join('')+(shortage>0?'<label for="shortfallRoute">Customer shortage</label><select id="shortfallRoute"><option value="">Choose the next step</option><option value="ALLOCATE">Use Stock or Borrow</option>'+(covered>0?'<option value="SUPPORT_SPLIT">Notify Support to split</option>':'')+'</select>':'')+'</div>',
      readOnly?'':'<button class="btn" id="refreshReceiptDecision" hidden>Refresh quantities</button><button class="btn primary" id="saveReceiptDecision">Confirm</button>','task');
    modal.classList.add('receipt-feedback-dialog');
    const solution=document.querySelector('#receiptSolution'),options=document.querySelector('#receiptStopOptions');solution.value=readOnly?current:draft?.delivery||current;
    const route=document.querySelector('#shortfallRoute');
    if(route){
      const choice=readOnly?decision.customerShortfallRoute:draft?.route??decision.customerShortfallRoute;
      if([...route.options].some(option=>option.value===choice))route.value=choice;
    }
    if(draft&&!readOnly)for(const input of options.querySelectorAll('input'))input.checked=input.value===draft.supplier;
    const primary=document.getElementById('saveReceiptDecision');
    const show=()=>{
      const stopped=solution.value==='STOP';
      options.hidden=!stopped;
      if(!primary)return;
      const labels={ALLOCATE:'Continue to Stock Options',SUPPORT_SPLIT:'Hand off to Support'};
      primary.textContent=stopped?(labels[route?.value]||'Record outcome'):'Record waiting';
    };
    solution.onchange=show;
    if(route)route.onchange=show;
    show();
    if(readOnly){
      solution.disabled=true;
      if(route)route.disabled=true;
      options.querySelectorAll('input').forEach(input=>input.disabled=true);
      document.querySelector('#dialogError').insertAdjacentHTML('beforebegin','<p role="status">Sent to Support for splitting · Read only</p>');
    }
    if(!readOnly&&(shortage===null||!snapshot.version))requireReceiptReview('Customer quantities are not available.');
  }
  function canHandOffSourcing(row,item){
    const source=row?.supplyAllocation;
    return item?.kind==='UNPLACED'&&item.status==='OPEN'&&source?.gap===0&&source.unplaced>0&&source.received+source.waiting>0;
  }
  function quantityCaseEditor(id,preferStop=false){
    const row=data.tasks.find(row=>row.quantityCases?.some(item=>item.id===id)),item=row?.quantityCases.find(item=>item.id===id);if(!item)return;
    if(item.kind==='RECEIPT'){
      const snapshot=receiptSnapshot(id);
      if(snapshot)return receiptDecisionEditor(snapshot);
      showStatus('This receiving case has changed.',true);
      return;
    }
    const handoff=canHandOffSourcing(row,item);
    dialogContext={kind:'quantity-case',taskId:row.id,caseId:id,caseVersion:data.quantityCasesVersion};const decision=item.decision||{},financial=item.kind==='RECEIPT';
    if(preferStop&&handoff){
      const source=row.supplyAllocation;
      const covered=qtyDigits(source.received+source.waiting);
      const remaining=qtyDigits(source.unplaced);
      const image=/^https:\/\/[^\s<>"']+$/i.test(row.productImageUrl||'')
        ? `<img src="${esc(row.productImageUrl)}" alt="" referrerpolicy="no-referrer">`
        : '';
      formDialog('Stop Sourcing',row.po,`
        <div class="stop-sourcing-confirmation">
          <div class="stop-sourcing-product">
            ${image}<div><span>${esc(row.barcode)}</span><strong>${esc(row.name)}</strong></div>
          </div>
          <dl class="stop-sourcing-quantities">
            <div><dt>Already covered</dt><dd>${covered} CTN</dd></div>
            <div><dt>Stop sourcing</dt><dd>${remaining} CTN</dd></div>
          </dl>
          <strong id="sourcingReasonLabel">Reason for Support</strong>
          <input type="hidden" id="caseSourcingReason">
          <details id="sourcingReasonPicker">
            <summary id="sourcingReasonChoice" aria-labelledby="sourcingReasonLabel sourcingReasonChoice">Select a reason</summary>
            <div role="group" aria-labelledby="sourcingReasonLabel">
              <button type="button" data-sourcing-reason="SUPPLIER_UNABLE">Supplier unable to fulfill</button>
              <button type="button" data-sourcing-reason="COST_LOSS">Purchase cost would result in a loss</button>
              <button type="button" data-sourcing-reason="SHORT_SHELF_LIFE">Shelf life too short</button>
              <button type="button" data-sourcing-reason="OTHER">Other</button>
            </div>
          </details>
          <div id="caseSourcingOther" hidden>
            <label for="caseSourcingDetails">Describe the reason</label>
            <textarea id="caseSourcingDetails" rows="2" maxlength="1993"></textarea>
          </div>
          <p id="sourcingFeedback" role="status" hidden></p>
        </div>`,
        '<button class="btn primary" id="saveSourcingHandoff" disabled>Confirm</button>','task');
      const choice=document.querySelector('#caseSourcingReason'),other=document.querySelector('#caseSourcingOther');
      const picker=document.querySelector('#sourcingReasonPicker'),summary=picker.querySelector('summary');
      const details=other.querySelector('textarea'),confirm=document.querySelector('#saveSourcingHandoff');
      const updateConfirm=()=>{confirm.disabled=!!savePending||!choice.value||(choice.value==='OTHER'&&!details.value.trim());};
      picker.addEventListener('click',event=>{
        if(savePending||confirm.id==='closeModal'){event.preventDefault();return;}
        const option=event.target.closest('[data-sourcing-reason]');
        if(!option)return;
        choice.value=option.dataset.sourcingReason;
        summary.textContent=option.textContent;
        picker.open=false;
        summary.focus();
        const explain=choice.value==='OTHER';
        other.hidden=!explain;
        details.required=explain;
        document.querySelector('#dialogError').textContent='';
        updateConfirm();
      });
      picker.addEventListener('keydown',event=>{
        if(event.key!=='Escape'||!picker.open)return;
        event.preventDefault();
        picker.open=false;
        summary.focus();
      });
      details.addEventListener('input',updateConfirm);
      return;
    }
    formDialog(financial?'Receiving Issue':'Unplaced Qty',row.po,
      '<div class="task-identity"><b>'+esc(row.barcode)+'</b><b>'+esc(row.name)+'</b><span>'+esc(row.packing)+'</span></div><p><b>'+qtyDigits(item.quantity)+' CTN</b> · '+(financial?'Finance review required':'Purchase decision')+'</p><div class="source-purchase-form"><label for="caseCustomer">Customer</label><select id="caseCustomer"><option value="PENDING">Pending</option><option value="WAIT">Wait</option><option value="STOP">'+(handoff?'Stop sourcing · Send to Support':'Stop waiting')+'</option></select>'+(handoff?'<p id="sourceHandoffNote" class="muted" hidden>Support will split the '+qtyDigits(row.supplyAllocation.received+row.supplyAllocation.waiting)+' CTN covered by issued orders or stock from the remaining '+qtyDigits(row.supplyAllocation.unplaced)+' CTN. Pending receipts are still required before shipment.</p>':'')+(financial?'<label for="caseSupplier">Resolution</label><select id="caseSupplier"><option value="PENDING">Awaiting supplier response</option><option value="REPLENISH">Replenishment or replacement</option><option value="REFUND">CN + refund</option><option value="CREDIT">CN + future deduction</option><option value="INTERNAL">Internal loss for Admin review</option></select>':'')+'<label for="caseDate">Expected date</label><input id="caseDate" type="date" value="'+esc(decision.expectedDate||'')+'"><label for="caseMessage">Customer update</label><textarea id="caseMessage" rows="2" maxlength="1000">'+esc(decision.customerMessage||'')+'</textarea><label for="caseReason">Internal note</label><textarea id="caseReason" rows="2" maxlength="2000"></textarea></div><p class="muted">'+(financial?'Finance clears the risk after review. Internal notes are private.':'Customer demand is unchanged. Any other receiving issue stays open.')+'</p>'+(decision.at?'<p class="muted">'+esc(time(decision.at))+' · by '+esc(decision.by)+'</p>':''),'<button class="btn primary" id="saveQuantityCase">Save & Notify</button>','task');
    const customerChoice=document.querySelector('#caseCustomer');
    customerChoice.value=decision.customerDecision||'PENDING';
    if(financial)document.querySelector('#caseSupplier').value=decision.supplierDecision||'PENDING';
    const note=document.querySelector('#sourceHandoffNote');
    if(note){
      customerChoice.addEventListener('change',()=>{if(customerChoice.value==='STOP')quantityCaseEditor(id,true);});
    }
  }
  function purchasePlanEditor(id){
    if(drafts.size||sequenceDraft||savePending){showStatus('请先保存当前修改。',true);return;}
    const row=data.tasks.find(item=>item.id===id);if(!row)return;
    supplierPlanEditor(id);
    modal.classList.add('purchase-plan-dialog');
    const fields=[['lpPc','LP/Pc'],['lpCtn','LP/Ctn'],['disc1','Disc.1 %'],['disc2','Disc.2 %'],['disc3','Disc.3 MYR']];
    const cost='<section class="plan-calculator"><h3>Cost Calculator</h3>'+fields.map(([key,label])=>'<label>'+label+'<input id="planPrice-'+key+'" type="number" min="0" step="0.01" value="'+(Number.isFinite(row[key])?(key==='disc1'||key==='disc2'?row[key]*100:row[key]):'')+'"></label>').join('')+'<div>Net Cost <b id="planNetCost">—</b></div><div>Line Cost <b id="planLineCost">—</b></div></section>';
    document.querySelector('.supplier-plan').insertAdjacentHTML('afterbegin','<label class="plan-supplier">Supplier<select id="planSupplier" '+(row.po||row.procurement?.revision&&!row.procurement.draftPlan?'disabled':'')+'><option value="">Select Supplier</option>'+data.suppliers.map(item=>'<option value="'+esc(item.id)+'" '+(item.id===row.supplierId?'selected':'')+'>'+esc(item.shortName||item.name)+'</option>').join('')+'</select></label>'+cost);
    document.querySelector('.supplier-plan').insertAdjacentHTML('beforeend','<div class="plan-audit">'+(row.history||[]).filter(event=>['PURCHASE_PLAN_SAVED','PURCHASE_PO_ASSIGNED','PURCHASE_PRICE_SAVED'].includes(event.action)).map(event=>'<div>'+esc(event.action==='PURCHASE_PO_ASSIGNED'?'P.O. confirmed':'Plan saved')+' · '+esc(shortTime(event.time))+'<small>by '+esc(event.actor)+'</small></div>').join('')+'</div><button class="btn" data-sources="'+esc(row.id)+'">Supplier Sources</button>');
    document.querySelector('#saveSupplierPlan').textContent='Save Plan';document.querySelector('#planTotalHint').textContent='Quantity and cost are saved together. Customer demand stays the same.';
    if(row.supplierId)document.querySelector('.supplier-plan').insertAdjacentHTML('beforeend','<button class="btn" data-average-task="'+esc(row.id)+'">Average cost with FOC</button>');
    if(data.staff.canEditCustomerDemand&&!row.procurementSource)document.querySelector('.supplier-plan').insertAdjacentHTML('beforeend','<button class="btn" data-task-edit="'+esc(row.id)+'">Admin: Edit Customer Demand</button>');
    previewPurchaseCost();
  }
  function purchasePlanPrices(){const values={};for(const key of ['lpPc','lpCtn','disc1','disc2','disc3']){const field=document.querySelector('#planPrice-'+key);if(!field)return undefined;const raw=dialogPriceIds.includes(field.id)?dialogPriceValue(field):field.value.trim();values[key]=raw===''?NaN:Number(raw)/(key==='disc1'||key==='disc2'?100:1);}return values;}
  function previewPurchaseCost(){const values=purchasePlanPrices();if(!values)return;const net=values.lpCtn*(1-values.disc1)*(1-values.disc2)-values.disc3;document.querySelector('#planNetCost').textContent=num(net);document.querySelector('#planLineCost').textContent=num(net*Number(document.querySelector('#planTotal').value));const row=data.tasks.find(item=>item.id===dialogContext.taskId),changed=Object.keys(values).some(key=>values[key]!==row[key])||document.querySelector('#planSupplier').value!==row.supplierId||document.querySelector('#planTransport').value!==(row.procurement?.transportMode||'');if(Number(document.querySelector('#planTotal').value)===row.procurement?.totalCtn)document.querySelector('#planExcess').textContent=changed?'Only cost has changed.':'Plan saved. You can still edit quantity or cost.';if(changed){const valid=Object.values(values).every(value=>Number.isFinite(value)&&value>=0)&&values.disc1<=1&&values.disc2<=1&&net>=0&&document.querySelector('#planSupplier').value&&document.querySelector('#planReason').value.trim()&&(!row.po||document.querySelector('#planSupplierConfirmed').checked);document.querySelector('#saveSupplierPlan').disabled=!valid||!['SUPPLIER_DELIVER','SELF_COLLECT'].includes(document.querySelector('#planTransport').value);}}
  function supplierPlanEditor(id){
    const row=data.tasks.find(row=>row.id===id);if(!row)return;
    dialogContext={kind:'plan',taskId:id};
    formDialog('Supplier Total Qty','',`<div class="supplier-plan"><div class="task-identity"><b class="task-barcode">${esc(row.barcode)}</b><b>${esc(row.name)}</b><span>${esc(row.packing)} · ${esc(supplierName(row.supplierId))}</span></div><div class="supplier-plan-quantities"><div><span>Remaining Demand</span><b>${qtyDigits(sourceDemandCapacity(row))} CTN</b></div><label for="planTotal">Supplier Total<div class="supplier-plan-input"><input id="planTotal" type="number" min="1" max="9999" step="1" value="${row.procurement?.totalCtn??row.ord}" aria-describedby="planTotalHint"><span>CTN</span></div></label></div><label for="planTransport">Transport *</label><select id="planTransport" required><option value="">Select Transport</option><option value="SUPPLIER_DELIVER" ${row.procurement?.transportMode==='SUPPLIER_DELIVER'?'selected':''}>Supplier Deliver</option><option value="SELF_COLLECT" ${row.procurement?.transportMode==='SELF_COLLECT'?'selected':''}>Self Collect</option></select><div id="planTotalHint" class="supplier-plan-hint">Supplier total includes FOC cartons. Customer demand stays the same.</div><div class="supplier-plan-result" aria-live="polite"><span>For the customer <b id="planCustomerResult">${qtyDigits(row.ord)} CTN</b></span><span>For stock <b id="planStockResult">—</b></span></div><div id="planExcess" class="supplier-plan-hint" role="status"></div><div id="planExtraOptions"><label class="task-reason" for="planExtraKind"><span id="planExtraLabel">Source of the surplus cartons *</span><select id="planExtraKind"><option value="">Select</option><option value="FREE_GOODS">Supplier free goods</option><option value="PAID_EXTRA">Paid extra purchase</option></select></label><label class="supplier-plan-check"><input type="checkbox" id="planConfirmExtra">I confirm surplus cartons will go to stock and can be assigned from a customer task.</label></div><label class="task-reason" for="planReason">Internal reason *<textarea id="planReason" maxlength="2000" rows="2" placeholder="Example: 100 paid cartons plus 10 FOC."></textarea></label>${row.po?'<label class="supplier-plan-check"><input type="checkbox" id="planSupplierConfirmed">I confirmed the P.O. quantity with the supplier.</label>':''}</div>`, '<button class="btn primary supplier-plan-save" id="saveSupplierPlan">Save Supplier Qty</button>','task');
    document.querySelector('#planExtraKind').value=row.procurement?.extraKind||'';
    previewPlan();
  }
  function previewPlan(){
    const row=data.tasks.find(row=>row.id===dialogContext?.taskId);if(!row)return;
    const capacity=sourceDemandCapacity(row),value=Number(document.querySelector('#planTotal').value),valid=Number.isSafeInteger(value)&&value>=1&&value<=9999,extra=valid?Math.max(0,value-capacity):0;
    document.querySelector('#planCustomerResult').textContent=valid?qtyDigits(Math.min(value,capacity))+' CTN':'—';
    document.querySelector('#planStockResult').textContent=valid?qtyDigits(extra)+' CTN':'—';
    document.querySelector('#planExtraOptions').hidden=!valid||extra===0;
    document.querySelector('#planExtraLabel').textContent='Source of the extra '+qtyDigits(extra)+' CTN *';
    const unchanged=Boolean(row.procurement?.revision)&&value===row.procurement.totalCtn&&document.querySelector('#planTransport').value===(row.procurement.transportMode||'');
    document.querySelector('#planExcess').textContent=!valid?'Enter 1 to 9,999 CTN. Customer demand stays the same.':unchanged?'This is the saved supplier quantity.':extra>0?'The extra '+qtyDigits(extra)+' CTN can be allocated after receipt.':value<capacity?'Still to purchase: '+qtyDigits(capacity-value)+' CTN. Customer demand stays the same.':'Purchase can allocate the cartons after receipt.';
    document.querySelector('#saveSupplierPlan').disabled=!valid||unchanged||!['SUPPLIER_DELIVER','SELF_COLLECT'].includes(document.querySelector('#planTransport').value)||!document.querySelector('#planReason').value.trim()||(extra>0&&(!['FREE_GOODS','PAID_EXTRA'].includes(document.querySelector('#planExtraKind').value)||!document.querySelector('#planConfirmExtra').checked))||(row.po&&!document.querySelector('#planSupplierConfirmed').checked);
  }
  function shortageEditor(id){
    const row=data.tasks.find(row=>row.id===id);if(!row)return;dialogContext={kind:'shortage',taskId:id};const decision=row.shortage||{};
    formDialog('Shortage',row.po,
      '<div class="task-identity"><b>'+esc(row.barcode)+'</b><b>'+esc(row.name)+'</b><span>'+esc(row.packing)+'</span></div><p >Customer demand '+qtyDigits(row.ord)+' | Allocated '+qtyDigits(row.inc||0)+' · Short '+qtyDigits(Math.max(0,row.ord-(row.inc||0)))+' CTN</p><label>Customer decision for Sales and Buyer<select id="shortCustomer"><option value="PENDING">Pending Purchase decision</option><option value="WAIT">Wait for replenishment</option><option value="STOP">Stop waiting for the remainder</option></select></label><label>Supplier outcome<select id="shortSupplier"><option value="PENDING">Pending supplier contact</option><option value="REPLENISH">Supplier replenishment</option><option value="REFUND">CN + refund</option><option value="CREDIT">CN + future deduction</option></select></label><label>Expected replenishment date<input type="date" id="shortDate" value="'+esc(decision.expectedDate||'')+'"></label><label>Customer update<textarea id="shortMessage" rows="2" maxlength="1000">'+esc(decision.customerMessage||'')+'</textarea></label><label>Internal reason<textarea id="shortReason" rows="2" maxlength="2000"></textarea></label><label><input type="checkbox" id="shortFinance" '+(decision.financeRequired?'checked disabled':'')+'> Finance follow-up</label><p class="muted">Outstanding supplier quantities and amounts remain open for Finance review.</p>',
      '<button class="btn primary" id="saveShortage">Save & Notify</button>','task');
    document.querySelector('#shortCustomer').value=decision.customerDecision||'PENDING';document.querySelector('#shortSupplier').value=decision.supplierDecision||'PENDING';
  }
  function expectedStock(inline=false){return '<div class="heading reallocation-heading"><div><'+(inline?'h2':'h1')+'>Stock Actions</'+(inline?'h2':'h1')+'><span class="purchase-company-caption">'+esc(company==='NCT'?'North Cape Trading Sdn. Bhd.':companyName())+'</span></div>'+(inline?'':'<button class="btn" data-view="dashboard">Back</button>')+'</div>'+window.purchaseCustomerAllocation.actions(data,esc,qtyDigits);}
  function reviewPoHistory(rows){
    const groups=new Map();
    for(const row of rows)for(const event of row.history||[]){
      if(event.result!=='SAVED'||!event.commercialChanged||!event.commercialBefore||!event.commercialAfter)continue;
      const key=event.requestId||event.id;if(!groups.has(key))groups.set(key,{time:event.time,amendment:event.amendment,lines:new Map()});
      groups.get(key).lines.set(row.id,{row,event});
    }
    const money=s=>Number.isSafeInteger(s?.amountCents)?'MYR '+num(s.amountCents/100):'Not recorded';
    const cbm=s=>Number.isFinite(s?.quantity)&&Number.isFinite(s?.cbmPerCtn)?(s.quantity*s.cbmPerCtn).toFixed(3):'Not recorded';
    const basis=s=>{const c=s?.costing;if(!c)return 'Unit price';return c.mode+(c.mode==='FOC'?' · Paid '+c.paidCtn+' + FOC '+c.freeCtn:'')+(c.moneySource==='TOTAL'?' · Total amount':'');};
    return '<details class="po-review-changes"><summary>Revision history · '+[...groups.values()].filter(g=>g.amendment).length+'</summary>'+([...groups.values()].sort((a,b)=>String(b.time).localeCompare(String(a.time))).map(g=>'<section><b>'+esc(shortTime(g.time))+' · '+(g.amendment?'Amended':'Original P.O.')+'</b><table><thead><tr><th>Item</th><th>Qty CTN</th><th>Line Amount</th><th>Line CBM</th><th>Cost basis</th></tr></thead><tbody>'+[...g.lines.values()].map(({row,event:e})=>'<tr><td>'+esc(row.barcode)+'<small>'+esc(row.name)+'</small></td><td>'+esc(e.commercialBefore.quantity??'—')+' → '+esc(e.commercialAfter.quantity??'—')+'</td><td>'+esc(money(e.commercialBefore))+' → '+esc(money(e.commercialAfter))+'</td><td>'+esc(cbm(e.commercialBefore))+' → '+esc(cbm(e.commercialAfter))+'</td><td>'+esc(basis(e.commercialBefore))+' → '+esc(basis(e.commercialAfter))+'</td></tr>').join('')+'</tbody></table></section>').join('')||'<p>No recorded revisions.Older changes without snapshots are not reconstructed.</p>')+'</details>';
  }
  function purchaseIssueSheet(model){
    const description=entry=>(entry.free?'<strong class="issue-po-foc">FOC </strong>':'')+esc(entry.title)+(entry.packing?'<small>'+esc(entry.packing)+'</small>':'');
    const amount=cents=>num(cents/100);
    let index=0;
    const hasDiscounts=model.groups.some(group=>group.some(entry=>entry.listUnitPrice!==undefined));
    const rows=model.groups.map(group=>'<tbody>'+group.map(entry=>
      '<tr'+(entry.free?' class="free"':'')+'><td>'+ ++index+'</td><td>'+description(entry)+'</td><td>'+esc(entry.barcode)+'</td><td>'+esc(entry.quantity)+'</td><td>'+esc(entry.listUnitPrice??entry.unitPrice)+'</td>'+(hasDiscounts?'<td>'+esc(entry.discount||'')+'</td>':'')+'<td>'+esc(amount(entry.amount))+'</td></tr>').join('')+'</tbody>').join('');
    const ghr=model.company==='GHR';
    const brand='<div class="issue-po-brand"><img alt="" src="data:image/png;base64,'+esc(model.logo)+'"><b>'+esc(model.issuer)+'</b></div>';
    const title='<strong class="issue-po-title">'+(ghr?'Purchase Order':'PURCHASE ORDER')+'</strong>';
    const number='<b>PO No.: '+esc(model.number)+'</b><span>'+esc(model.date)+'</span>';
    const letterAddress=address=>ghr?address.replace(/,?\s*\n\s*/g,', '):address;
    const supplier='<strong>'+esc(model.supplier)+'</strong><span>'+esc(letterAddress(model.supplierAddress))+'</span>';
    const selfCollect=model.transport==='Self Collection';
    const collection=model.companyAddress&&selfCollect?'<span class="issue-po-collection">Self Collect</span>':'';
    const shipping='<span>'+esc(letterAddress(model.companyAddress??model.shippingAddress))+'</span>';
    const shippingLabel=collection+'<b>'+esc(model.companyAddress?(selfCollect?'Purchaser Address':'Shipping Address'):model.transport)+'</b>';
    const heading=ghr?
      '<div class="issue-po-issuer">'+brand+'</div>'+
      '<div class="issue-po-order-line">'+title+'<div class="issue-po-metadata">'+number+'</div></div>'+
      '<div class="issue-po-addresses"><div><b>Supplier</b><div>'+supplier+'</div></div><div>'+shippingLabel+'<div>'+shipping+'</div></div></div>':
      '<div class="issue-po-letterhead">'+brand+'<div class="issue-po-metadata">'+title+number+'</div></div>'+
      '<div class="issue-po-addresses"><div><b>Supplier</b>'+supplier+'</div><div>'+shippingLabel+shipping+'</div></div>';
    return '<article class="issue-po-sheet '+(ghr?'ghr':'nct')+'">'+heading+
      '<div class="issue-po-scroll"><table '+(hasDiscounts?'class="issue-po-with-discount" ':'')+'aria-label="Purchase order items"><colgroup><col><col><col><col><col><col>'+(hasDiscounts?'<col>':'')+'</colgroup>'+
      '<thead><tr><th scope="col">No.</th><th scope="col">Descriptions</th><th scope="col">Barcode</th><th scope="col">Qty<small>Ctn</small></th><th scope="col">Price<small>MYR/CTN</small></th>'+(hasDiscounts?'<th scope="col">Discount</th>':'')+'<th scope="col">Total<small>MYR</small></th></tr></thead>'+rows+'</table></div>'+
      '<div class="issue-po-totals"><div><b>Prepared by: '+esc(model.preparedBy)+'</b><span>Purchasing contact: '+esc(model.email)+'</span><span>Quote this P.O. number on the delivery order and invoice.</span></div><div><span>Order total</span><strong>MYR '+esc(amount(model.total))+'</strong></div></div></article>';
  }
  const mobilePurchasePdf=()=>matchMedia('(max-width: 700px), (max-width: 960px) and (pointer: coarse)').matches;
  const purchasePdfSheet=()=>'<div class="issue-po-mobile"><div class="issue-po-mobile-toolbar">'+
    '<button class="btn" type="button" aria-label="Previous PDF page" disabled>‹</button>'+
    '<span role="status">Loading A4 preview…</span>'+
    '<button class="btn" type="button" aria-label="Next PDF page" disabled>›</button>'+
    '<button class="btn" type="button" aria-pressed="false" disabled>Zoom in</button></div>'+
    '<div class="issue-po-mobile-viewport"><canvas role="img" hidden></canvas></div></div>';

  async function mobilePurchaseIssuePreview(host,bytes,model,onReady){
    const status=host.querySelector('[role="status"]');
    const canvas=host.querySelector('canvas');
    const viewport=host.querySelector('.issue-po-mobile-viewport');
    const [previous,next,zoom]=host.querySelectorAll('button');
    let active=true,loadingTask,renderTask,pdf,pageNumber=1;
    closeMobilePoPreview=()=>{
      active=false;
      renderTask?.cancel();
      if(loadingTask)void loadingTask.destroy().catch(()=>{});
    };
    const isOpen=()=>active&&host.isConnected&&modal.open;
    const updateControls=busy=>{
      previous.disabled=busy||pageNumber===1;
      next.disabled=busy||pageNumber===pdf.numPages;
      zoom.disabled=busy;
    };
    function useTablePreview(){
      if(!isOpen())return;
      const fallback=document.createElement('div');
      if(model)fallback.innerHTML='<p>A4 preview is unavailable here. Use Open paginated PDF preview to see the whole document.</p>'+purchaseIssueSheet(model);
      else fallback.textContent='Could not display this PDF. Use Download PDF to open the file.';
      host.replaceWith(fallback);
      closeMobilePoPreview?.();
      closeMobilePoPreview=null;
    }
    async function renderPage(){
      updateControls(true);
      const page=await pdf.getPage(pageNumber);
      if(!isOpen())return;
      const fullPage=page.getViewport({scale:1});
      const pixelWidth=Math.min(1600,Math.max(900,viewport.clientWidth*3));
      const view=page.getViewport({scale:pixelWidth/fullPage.width});
      canvas.width=Math.ceil(view.width);
      canvas.height=Math.ceil(view.height);
      renderTask=page.render({canvas,viewport:view});
      await renderTask.promise;
      if(!isOpen())return;
      const label='Page '+pageNumber+' of '+pdf.numPages;
      canvas.hidden=false;
      canvas.setAttribute('aria-label','A4 purchase order, '+label);
      status.textContent=label;
      viewport.scrollLeft=0;
      updateControls(false);
      if(onReady){
        onReady();
        onReady=null;
      }
    }
    try{
      const {getDocument,GlobalWorkerOptions}=await import('./pdfjs-5.6.205/pdf.min.mjs');
      if(!isOpen())return;
      GlobalWorkerOptions.workerSrc=new URL('./pdfjs-5.6.205/pdf.worker.min.mjs',document.baseURI).href;
      loadingTask=getDocument({data:bytes,isEvalSupported:false,useSystemFonts:true});
      pdf=await loadingTask.promise;
      if(!isOpen())return;
      if(pdf.numPages===1){
        previous.hidden=next.hidden=true;
        host.classList.add('single-page');
      }
      previous.addEventListener('click',()=>{pageNumber--;void renderPage().catch(useTablePreview);});
      next.addEventListener('click',()=>{pageNumber++;void renderPage().catch(useTablePreview);});
      zoom.addEventListener('click',()=>{
        const expanded=viewport.classList.toggle('zoomed');
        zoom.textContent=expanded?'Fit page':'Zoom in';
        zoom.setAttribute('aria-pressed',String(expanded));
        if(!expanded)viewport.scrollLeft=0;
      });
      await renderPage();
    }catch(_){useTablePreview();}
  }
  async function showStoredPurchasePdf(preview,taskId,summary){
    const previewCompany=company;
    const isOpen=()=>modal.open&&preview.isConnected&&company===previewCompany;
    const matchesOrder=order=>order.company===previewCompany&&order.number===summary.number&&
      (!summary.id||order.id===summary.id)&&(order.taskIds?.includes(taskId)||order.cancelledTaskIds?.includes(taskId));
    const findOrder=orders=>{
      const matched=orders?.filter(matchesOrder);
      return matched?.length===1?matched[0]:null;
    };
    let order=findOrder(poData?.orders);
    const poId=summary.id||order?.id;
    const targeted=canTargetPurchasePoCheck(previewCompany,poId,order,summary);
    if(targeted||shareablePurchasePdf(order)?.fileId!==summary.fileId){
      const result=targeted?await readPurchasePoCheck(previewCompany,poId,true):
        await readOperation('PURCHASE_ORDERS_REQUEST');
      if(!isOpen())return;
      order=result.company===previewCompany?findOrder(result.orders):null;
    }
    const currentFile=shareablePurchasePdf(order);
    if(currentFile?.fileId!==summary.fileId||(summary.version&&order?.version!==summary.version)||
       (targeted&&(order?.id!==poId||currentFile?.systemIssued!==true||!order?.contentVersion||
        currentFile.contentVersion!==order.contentVersion))){
      preview.textContent='P.O. changed or no current PDF is available. Reopen the P.O. to check.';
      return;
    }
    const file=await window.privatePurchasePdf.readFile(order,currentFile);
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(!isOpen())return;
    poPreviewUrl=URL.createObjectURL(file);
    preview.innerHTML=purchasePdfSheet();
    const footer=modal.querySelector('.dialogfoot');
    footer.classList.add('stored-po-actions');
    footer.insertAdjacentHTML('afterbegin','<div class="stored-po-share-status" role="status"></div>');
    const status=footer.querySelector('[role="status"]');
    const actions=footer.querySelector('.actions');
    actions.insertAdjacentHTML('beforeend','<a class="btn" href="'+esc(poPreviewUrl)+'" download="'+esc(file.name)+'">Download PDF</a>');
    await mobilePurchaseIssuePreview(preview.querySelector('.issue-po-mobile'),bytes,null,()=>{
      const share=document.createElement('button');
      share.type='button';
      share.className='btn primary';
      share.textContent='Share PDF';
      share.addEventListener('click',()=>{
        void shareLatestPurchaseOrder(share,{row:order,file,fileId:currentFile.fileId,status});
      });
      actions.append(share);
      if(order.mayPreviewEdit===true&&order.poRevision&&order.financeRevision&&!isPurchaseOrderLocked(order)){
        const edit=document.createElement('button');
        edit.type='button';
        edit.className='btn';
        edit.textContent='Edit PO';
        edit.addEventListener('click',()=>{if(isOpen())showIssuedEditPreview(order);});
        actions.append(edit);
      }
    });
  }
  function showIssuedEditPreview(order){
    const lines=order.reviewLines?.length?order.reviewLines:order.receiptLines||[];
    if(!lines.length)return;
    formDialog('Edit P.O.',order.number,lines.map(line=>
      '<p><button type="button" class="btn" data-issued-split-preview="'+esc(line.taskId)+'">'+
      esc(line.name||line.barcode||line.taskId)+'</button></p>').join('')+
      '<p class="note" role="status">Review the saved supplier split. Saving changes is unavailable during verification.</p>',
      '','po-payment-readonly',order.supplierName);
    const content=document.querySelector('#dialogContent');
    for(const button of content.querySelectorAll('[data-issued-split-preview]')){
      button.addEventListener('click',async()=>{
        if(button.disabled)return;
        button.disabled=true;
        const status=content.querySelector('[role="status"]');
        status.textContent='Loading the original supplier split…';
        try{
          const result=await readOperation('PURCHASE_ORDERS_REQUEST',{splitPreview:{poId:order.id,
            poRevision:order.poRevision,financeRevision:order.financeRevision,taskId:button.dataset.issuedSplitPreview}});
          if(!modal.open||!button.isConnected||company!==order.company)return;
          if(result?.readOnly!==true||result.company!==company||result.poId!==order.id||
            result.poRevision!==order.poRevision||result.financeRevision!==order.financeRevision||
            result.tasks?.length!==1||result.tasks[0].id!==button.dataset.issuedSplitPreview)
            throw Error('P.O. changed. Reopen it before reviewing the split.');
          const line=result.tasks[0],canEdit=result.allowEdit===true,canSave=result.allowSave===true;
          const split=allocationUi({
            workspace:()=>result,financeLocked:()=>!canEdit,purchaseOrderStatus:()=> 'known',
            poLineCancellationBlock:()=> 'Cancellation is unavailable in this editor.',
            rowLabel:()=>'',cache:()=>true,canQueueSave:()=>false,allowWrite:()=>canSave,
            mutate:(kind,args)=>sendIssuedAmendment(result,line,kind,args),
            read:async()=>{throw Error('Additional files are unavailable in this editor.');}
          });
          if(!split)throw Error('The original supplier split is unavailable.');
          split.open(line.id);
          const id=result.poId+'/'+line.id;
          issuedSplitSession={id,split};
          modal.dataset.issuedSplit=id;
          const dialogContent=document.querySelector('#dialogContent');
          if(!canEdit)for(const item of dialogContent.querySelectorAll('input,select,textarea,button')){
            if(item.id!=='closeModal')item.disabled=true;
          }
          const issue=dialogContent.querySelector('#allocationIssue');
          if(issue&& !canSave)issue.textContent=canEdit?'Review the editing controls. Save is not enabled in this release.':'Read-only review of the current signed P.O.';
        }catch(error){
          if(button.isConnected){status.textContent=String(error?.message||'Unable to open the original split.');button.disabled=false;}
        }
      });
    }
  }
  function sendIssuedAmendment(result,line,kind,args){
    const input=args?.input;
    if(result.allowSave!==true||kind!=='PURCHASE_SAVE_REQUEST'||args.operation!=='PLAN'||input?.taskId!==line.id||
      input.cancelPoLine||input.withdraw||input.draftPlan||input.supplierId!==line.supplierId||
      input.transportMode!==line.procurement.transportMode||input.planRevision!==line.procurement.revision||
      input.version!==line.editVersion||!Number.isSafeInteger(input.totalCtn)||input.totalCtn<1)return false;
    return mutate('PURCHASE_ORDER_SAVE_REQUEST',{operation:'AMEND_PO',input:{
      action:'AMEND_PO',id:result.poId,poRevision:result.poRevision,financeRevision:result.financeRevision,
      edits:[{taskId:line.id,positionVersion:Number(line.editVersion),planRevision:line.procurement.revision,
        qty:input.totalCtn,costing:input.costing,reason:input.reason}]
    }});
  }
  function finishIssuedAmendment(result){
    const pending=savePending;
    if(!pending||result.requestId!==pending.requestId||result.poId!==pending.input.id)return;
    recordSaveTiming(pending,'RECEIPT');
    savePending=null;saveAttemptCount=null;saveOrigin=null;saveDialog=null;saveInFlight=false;saveCheckPending=false;saveIssue='';
    if(modal.open&&modal.dataset.issuedSplit===issuedSplitSession?.id)modal.close();
    issuedSplitSession=null;cacheDraft();paintSaveTracker();document.querySelector('#companySelect').disabled=false;
    showStatus('P.O. saved. Checking the revised document…');
    readOperation('PURCHASE_ORDERS_REQUEST',{refreshPoId:result.poId}).then(value=>{
      if(company!==pending.company)return;
      const row=value.orders?.find(item=>item.id===result.poId);
      if(!row||row.poRevision!==result.requestId)throw Error('The revised P.O. has not been read back.');
      if(value.company===pending.company&&row.company===pending.company&&value.orders.length===1){
        recordSaveTiming(pending,'READBACK');
        console.info('PURCHASE_SAVE_READBACK_COUNTS',{requestId:pending.requestId,operation:'AMEND_PO',poRows:1});
      }
      if(poData?.company===pending.company)poData={...poData,orders:poData.orders.map(item=>item.id===row.id?row:item)};
      render();showStatus('P.O. saved · '+row.number);
    }).catch(()=>showStatus('P.O. saved. Reopen the original number to check the revised document.',true));
  }
  function legacyPurchaseOrderDetails(first){
    const rows=data.tasks.filter(row=>row.po===first.po&&row.supplierId===first.supplierId),totals=window.purchaseTaskGrid.totals(rows),products=new Set(rows.map(row=>JSON.stringify([row.barcode,row.packing]))).size,customers=new Set(rows.map(row=>row.customerId)).size;
    const metrics=[['Products',products],['Customers',customers],['Total cartons',qtyDigits(totals.ordered)+' CTN'],['Total amount','MYR '+num(totals.amount)]];
    return `<section class="po-review" aria-label="Review purchase order"><div class="po-review-summary">${metrics.map(([label,value])=>`<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('')}</div><div class="po-review-table"><table><colgroup><col style="width:32px"><col style="width:116px"><col><col style="width:120px"><col style="width:120px"><col style="width:85px"><col style="width:75px"><col style="width:115px"><col style="width:85px"></colgroup><thead><tr><th>#</th><th>Barcode</th><th>Descriptions</th><th>Packing Size</th><th>Customer</th><th>MYR / CTN</th><th>Qty CTN</th><th>Line Amount MYR</th><th>Line CBM</th></tr></thead><tbody>${rows.map((row,index)=>`<tr><td>${index+1}</td><td>${esc(row.barcode)}</td><td aria-description="${esc(row.name)}">${esc(row.name)}</td><td aria-description="${esc(row.packing)}">${esc(row.packing)}</td><td>${esc(data.customers.find(c=>c.id===row.customerId)?.shortName||data.customers.find(c=>c.id===row.customerId)?.name||row.customerId)}</td><td>${num(row.procurement?.costing?.averageCostCtn??row.netCostCtn)}</td><td aria-description="${row.procurement?.costing?.mode==='FOC'?esc('Paid '+row.procurement.costing.paidCtn+' + FOC '+row.procurement.costing.freeCtn):''}">${qtyDigits(row.procurement?.totalCtn)}</td><td>${num(window.purchaseTaskGrid.totals([row]).amount)}</td><td>${Number.isFinite(row.cbmPerCtn)&&Number.isFinite(row.procurement?.totalCtn)?(row.cbmPerCtn*row.procurement.totalCtn).toFixed(3):'—'}</td></tr>`).join('')}</tbody></table></div>${reviewPoHistory(rows)}</section>`;
  }
  function poHasLocalEdit(first){
    return data.tasks.some(t=>t.po===first.po&&t.supplierId===first.supplierId&&allocationUi()?.sourceDirty(t.id));
  }
  async function reviewPo(id){
    const first=data.tasks.find(row=>row.id===id);
    if(!first?.po){
      // An issued S3 line may no longer be listed under the active Purchase Tasks.
      const matches=poData?.orders?.filter(row=>row.company==='NCT'&&row.company===company&&
        !row.cancelled&&row.taskIds?.includes(id))||[];
      const order=matches.length===1?matches[0]:null;
      const file=shareablePurchasePdf(order);
      if(!order||file?.systemIssued!==true)return;
      formDialog('Review P.O.',order.number,'<section id="issuePoPreview" aria-label="Purchase order preview" aria-live="polite"><p>Loading P.O. preview…</p></section>','','po');
      const preview=document.querySelector('#issuePoPreview');
      try{
        await showStoredPurchasePdf(preview,id,{id:order.id,number:order.number,version:order.version,fileId:file.fileId});
      }catch(_){
        if(modal.open&&preview.isConnected)preview.textContent='Unable to open this private P.O. PDF.';
      }
      return;
    }
    formDialog('Review P.O.',first.po,'<section id="issuePoPreview" aria-label="Purchase order preview" aria-live="polite"><p>Loading P.O. preview…</p></section>','','po');
    const preview=document.querySelector('#issuePoPreview');
    let knownOrder=poData?.orders.find(row=>row.number===first.po&&
      (row.taskIds?.includes(id)||row.cancelledTaskIds?.includes(id)));
    preview.insertAdjacentHTML('beforebegin','<p data-review-manage-task="'+esc(id)+'" hidden><button type="button" class="btn" id="managePurchaseOrder">Manage P.O.</button></p>');
    document.querySelector('#managePurchaseOrder').onclick=()=>managePurchaseOrder(id);
    paintReviewPurchaseManagement();
    const needsReissue=Boolean(knownOrder&&purchasePoNeedsReissue(knownOrder));
    if(needsReissue)showPoReissueFooter();
    const previewCompany=company;
    function currentPreview(){return modal.open&&preview.isConnected&&company===previewCompany;}
    try{
      const result=await readOperation('PURCHASE_ORDERS_REQUEST',{previewTaskId:id});
      if(!currentPreview())return;
      if(Array.isArray(result?.orders)){
        if(!knownOrder)paintReviewPurchaseManagement(result.orders);
        preview.outerHTML=legacyPurchaseOrderDetails(first);
        const header=modal.querySelector('.dialoghead>div');
        const supplier=supplierName(first.supplierId);
        if(header&&supplier){
          const caption=document.createElement('strong');
          caption.className='po-dialog-supplier';
          caption.textContent=supplier;
          header.querySelector('.muted')?.before(caption);
        }
        return;
      }
      if(result.fileId){
        modal.querySelector('.po-preview-reissue')?.remove();
        await showStoredPurchasePdf(preview,id,result);
        return;
      }
      if(result.blocker){preview.textContent=result.blocker;return;}
      if(result.id&&(!knownOrder||knownOrder.version!==result.version)){
        const priorVersion=knownOrder?.version;
        const targeted=canTargetPurchasePoCheck(previewCompany,result.id,knownOrder,result);
        const receipt=targeted?await readPurchasePoCheck(previewCompany,result.id,targeted):await readOperation('PURCHASE_ORDERS_REQUEST');
        if(!currentPreview())return;
        knownOrder=receipt.company===previewCompany&&receipt.orders?.find(o=>(!targeted||o.company===previewCompany)&&o.id===result.id&&o.number===first.po&&o.taskIds?.includes(id));
        if(!knownOrder||knownOrder.version!==result.version){
          preview.textContent='P.O. changed. Refresh and open it again.';return;
        }
        if(targeted){
          const merged=replaceCachedPurchasePo(poData,knownOrder,priorVersion);
          if(merged){poLoading=null;poData=merged;}
          paintReviewPurchaseManagement(merged?receipt.orders:[]);
        }else paintReviewPurchaseManagement(receipt.orders);
      }
      const bytes=Uint8Array.from(atob(result.base64),char=>char.charCodeAt(0));
      poPreviewUrl=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
      const mobile=mobilePurchasePdf();
      const addressNotice=result.model.collectionAddressPending?'<div class="issue-po-requirement" role="status"><strong>Collection address to confirm 自取地址待补</strong><span>You can issue this P.O. now. Before pickup, fill in Warehouse Address in the supplier profile or select Same as Office Address if the locations are the same.</span></div>':'';
      if(revisedPdf(knownOrder)){
        modal.querySelector('.po-preview-reissue')?.remove();
        if(knownOrder.id!==result.id||knownOrder.version!==result.version||poHasLocalEdit(first)){
          preview.textContent='P.O. changed. Save any drafts and refresh before opening the PDF.';return;
        }
        const file=new File([bytes],knownOrder.number+'-revised.pdf',{type:'application/pdf'});
        preview.innerHTML=addressNotice+'<p class="po-revised-copy">Revised P.O. · Share the latest copy with your supplier.</p>'+purchasePdfSheet();
        const footer=modal.querySelector('.dialogfoot');
        footer.classList.add('stored-po-actions');
        footer.insertAdjacentHTML('afterbegin','<div class="stored-po-share-status" role="status"></div>');
        const status=footer.querySelector('[role="status"]'),actions=footer.querySelector('.actions');
        actions.insertAdjacentHTML('beforeend','<a class="btn" href="'+esc(poPreviewUrl)+'" download="'+esc(file.name)+'">Download PDF</a>');
        const download=actions.querySelector('a[download]');
        const check=async()=>{
          if(!currentPreview()||company!==knownOrder.company||poHasLocalEdit(first))throw Error('P.O. changed. Reopen the latest PDF.');
          const targetId=knownOrder.id;
          const targeted=canTargetPurchasePoCheck(previewCompany,targetId,knownOrder);
          const latest=targeted?await readPurchasePoCheck(previewCompany,targetId,targeted):await readOperation('PURCHASE_ORDERS_REQUEST');
          if(!currentPreview()||company!==knownOrder.company||latest.company!==company||poHasLocalEdit(first)||
             !latest.orders?.some(o=>(!targeted||o.company===previewCompany)&&o.id===targetId&&o.version===result.version&&revisedPdf(o)))
            throw Error('P.O. changed. Reopen the latest PDF.');
        };
        download.onclick=async event=>{
          event.preventDefault();
          try{
            await check();
            const link=document.createElement('a');link.download=file.name;link.href=poPreviewUrl;link.click();
          }catch(error){status.textContent=error.message;}
        };
        await mobilePurchaseIssuePreview(preview.querySelector('.issue-po-mobile'),bytes,null,()=>{
          const share=document.createElement('button');
          share.type='button';share.className='btn primary';share.textContent='Share PDF';
          share.onclick=async()=>{
            share.disabled=true;
            try{await check();status.textContent=await openPurchasePdfShare(file)==='READY'?'':'Download the PDF to share it.';}
            catch(error){status.textContent=error.message;}
            finally{share.disabled=false;}
          };
          actions.append(share);
        });
        return;
      }
      preview.innerHTML=addressNotice+(mobile?purchasePdfSheet():purchaseIssueSheet(result.model))+
        '<p class="issue-po-open"><a target="_blank" rel="noopener" href="'+esc(poPreviewUrl)+'">Open paginated PDF preview</a></p>';
      if(mobile)void mobilePurchaseIssuePreview(preview.querySelector('.issue-po-mobile'),bytes,result.model);
      if(result.canIssue&&!poHasLocalEdit(first)){
        if(needsReissue)showPoReissueFooter(true);
        dialogContext={kind:'issue-po',poId:result.id,version:result.version,previewKey:result.previewKey};
        document.querySelector('.dialogfoot .actions').insertAdjacentHTML('beforeend','<button class="btn primary" id="issuePurchaseOrder">Issue P.O.</button>');
      }
    }catch(error){
      if(currentPreview())preview.textContent=error.message||'Could not load the P.O. preview.';
    }
  }
  function purchaseLineCancellationBlock(row,order,supplierDraftBlock=()=>''){
    const handoff=order?.procurementHandoff;
    const orderLock=order?.procurementLockReason||((order?.invoiceChecked||order?.supplierAccount?.closed||order?.state==='HISTORY')?'Finance has locked this P.O.':handoff&&!['LEGACY','WITHDRAWN','RETURNED'].includes(handoff.stage)?'Withdraw the Finance submission or ask Finance to return it.':'');
    if(orderLock)return orderLock;
    if(row.warehouse?.hasPhysicalReceipt||order?.receiptLines?.some(line=>line.taskId===row.id&&line.hasReceipt))
      return 'Receiving recorded. Use the receiving issue to stop the remaining quantity.';
    if(row.salesInvoiceLocked||row.salesFulfilment?.sourceInvoicedQty||row.archived)return 'This line has an invoice or is archived.';
    if(row.procurementSavePending)return 'A save is pending. Check the original result first.';
    return supplierDraftBlock()||(data.allocations?.some(source=>source.sourceTaskId===row.id&&source.targets?.some(target=>target.quantity>0))
      ?'Resolve this source’s stock allocations first.':'');
  }
  function managePurchaseOrder(id){
    if(savePending||drafts.size||sequenceDraft){showStatus('Finish the current save or close your edits first.',true);return;}
    const first=data.tasks.find(row=>row.id===id);
    if(!first?.po)return;
    const order=poData?.orders.find(row=>row.number===first.po&&row.supplierId===first.supplierId);
    if(isPurchaseOrderLocked(order))return;
    const rows=data.tasks.filter(row=>row.po===first.po&&row.supplierId===first.supplierId&&!row.procurement?.cancelledPoLine);
    const handoff=order?.procurementHandoff;
    const supplierDraftNotice='Unsaved supplier draft. Save or discard it before cancelling.';
    const blocker=row=>purchaseLineCancellationBlock(row,order,()=>allocationUi()?.hasEditableSourceDraft(row.id)
      ?supplierDraftNotice:allocationUi()?.sourceDirty(row.id)?'Supplier save is awaiting confirmation.':'');
    const canWithdraw=Boolean(order&&rows.length&&rows.every(row=>!blocker(row))&&!order.documents?.length&&(!handoff||handoff.stage==='LEGACY'));
    const removeIcon='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M8.5 12h7" stroke-linecap="round"/></svg>';
    const rowList=rows.map((row,index)=>'<div class="po-manage-line"><label><input type="checkbox" value="'+index+'" '+(blocker(row)?'disabled':'')+'><span><strong>'+esc(row.name)+'</strong> · '+esc(row.procurement?.totalCtn||0)+' CTN'+(blocker(row)?'<small>'+esc(blocker(row))+'</small>':'')+'</span></label>'+
      (canWithdraw&&rows.length>1?'<button type="button" class="po-draft-remove" data-remove-draft-line="'+index+'" aria-label="Remove '+esc(row.name)+' from draft P.O." title="Remove from draft P.O.">'+removeIcon+'</button>':'')+
      (blocker(row)===supplierDraftNotice?'<button type="button" class="btn" data-po-review-source-draft="'+esc(row.id)+'">Cancel Draft</button>':'')+'</div>').join('');
    formDialog('Manage P.O.',first.po,
      '<div class="po-management"><fieldset><legend>'+(canWithdraw?'Draft purchase lines':'Purchase lines')+'</legend><div id="poManageLines">'+rowList+'</div></fieldset><fieldset><legend>Delivery status</legend><select id="poDeliveryConfirmation" aria-label="Delivery status"><option value="">Select delivery status</option><option value="NOT_SENT">Order not sent to supplier</option><option value="SUPPLIER_CONFIRMED">Supplier confirmed no further delivery</option></select></fieldset><p id="poManageImpact" aria-live="polite"></p></div>',
      (canWithdraw?'<button type="button" class="btn" id="withdrawPurchaseOrder" disabled>Withdraw P.O.</button>':'')+'<button type="button" class="btn" id="cancelSelectedPurchaseLines" disabled>Cancel selected lines</button>','po');
    const delivery=document.querySelector('#poDeliveryConfirmation'),list=document.querySelector('#poManageLines');
    const cancel=document.querySelector('#cancelSelectedPurchaseLines'),withdraw=document.querySelector('#withdrawPurchaseOrder'),impact=document.querySelector('#poManageImpact');
    list.querySelectorAll('[data-po-review-source-draft]').forEach(button=>{
      button.onclick=()=>{
        if(!allocationUi()?.cancelSourceDraft(button.dataset.poReviewSourceDraft))return;
        paintVerifiedPurchaseOrders();
        managePurchaseOrder(id);
        const restored=document.querySelectorAll('#poManageLines input[type=checkbox]')[rows.findIndex(r=>r.id===button.dataset.poReviewSourceDraft)];
        restored?.scrollIntoView({block:'nearest'});
      };
    });
    list.querySelectorAll('[data-remove-draft-line]').forEach(button=>{
      button.onclick=()=>{
        const row=rows[Number(button.dataset.removeDraftLine)],remaining=rows.filter(item=>item.id!==row.id);
        const body='<div class="po-draft-confirm"><p><strong>'+esc(row.name)+'</strong> · '+esc(row.procurement.totalCtn)+' CTN</p><ul><li>This line returns to Awaiting P.O. with its supplier, quantity and price.</li><li>'+remaining.length+' remaining '+(remaining.length===1?'line keeps':'lines keep')+' '+esc(first.po)+'.</li></ul><label><input type="checkbox" id="draftPoNotSent">This P.O. has not been sent to the supplier.</label></div>';
        formDialog('Remove from draft P.O.?',first.po,body,'<button type="button" class="btn" id="backToManagePo">Back</button><button type="button" class="btn primary" id="confirmDraftPoRemoval" disabled>Remove line</button>','po');
        modal.querySelector('.dialogfoot #closeModal').remove();
        const notSent=document.querySelector('#draftPoNotSent'),confirm=document.querySelector('#confirmDraftPoRemoval');
        notSent.onchange=()=>{confirm.disabled=!notSent.checked;};
        document.querySelector('#backToManagePo').onclick=()=>managePurchaseOrder(id);
        confirm.onclick=()=>{
          if(!notSent.checked)return;
          mutate('PURCHASE_SAVE_REQUEST',{operation:'PO',input:{removeDraftPoLine:true,deliveryConfirmation:'NOT_SENT',poNumber:first.po,taskIds:[row.id],versions:{[row.id]:row.editVersion},remainingVersions:Object.fromEntries(remaining.map(item=>[item.id,item.editVersion]))}});
        };
      };
    });
    const selectedRows=()=>[...list.querySelectorAll('input:checked:not(:disabled)')].map(input=>rows[Number(input.value)]);
    function refreshActions(){
      const chosen=selectedRows(),whole=chosen.length===rows.length;
      const cartons=chosen.reduce((sum,row)=>sum+(row.procurement?.totalCtn||0),0);
      cancel.disabled=!delivery.value||!chosen.length;
      cancel.textContent=whole&&chosen.length?'Cancel entire P.O.':'Cancel selected lines';
      if(withdraw)withdraw.disabled=delivery.value!=='NOT_SENT';
      impact.textContent=chosen.length?`${chosen.length} selected · ${cartons} CTN. Warehouse stops waiting for these cartons. Purchase reviews any remaining customer demand.`:'';
    }
    delivery.onchange=list.onchange=refreshActions;
    cancel.onclick=()=>{
      const chosen=selectedRows();
      if(cancel.disabled||!chosen.length)return;
      mutate('PURCHASE_SAVE_REQUEST',{operation:'PLAN',input:{cancelPoSelection:true,poNumber:first.po,deliveryConfirmation:delivery.value,cancelWholePo:chosen.length===rows.length,lines:chosen.map(row=>({taskId:row.id,version:row.editVersion,planRevision:row.procurement?.revision||''}))}});
    };
    if(withdraw)withdraw.onclick=()=>{
      if(withdraw.disabled)return;
      const body='<p>Withdraw this number from all '+rows.length+' purchase line(s). Warehouse stops waiting for this P.O. Supplier plans, quantities and prices stay available to regroup.</p>';
      formDialog('Withdraw P.O.?',first.po,body,'<button type="button" class="btn" id="confirmPurchaseOrderWithdrawal">Confirm withdrawal</button>','po');
      document.querySelector('#confirmPurchaseOrderWithdrawal').onclick=()=>mutate('PURCHASE_SAVE_REQUEST',{operation:'PO',input:{withdrawPo:true,poNumber:first.po,deliveryConfirmation:'NOT_SENT',taskIds:rows.map(row=>row.id),versions:Object.fromEntries(rows.map(row=>[row.id,row.editVersion]))}});
    };
  }
  function hasSavedPoSource(row){
    return Boolean(row?.supplierId&&data.suppliers.some(supplier=>supplier.id===row.supplierId)&&Number.isSafeInteger(row.procurement?.totalCtn)&&row.procurement.totalCtn>0&&Number.isFinite(row.netCostCtn)&&row.netCostCtn>=0);
  }
  function poSelectionIssue(row){
    if(view!=='active'||!selected.size||selected.has(row?.id))return '';
    const chosen=data.tasks.filter(item=>selected.has(item.id));
    if(!row||!chosen.length)return 'Clear the selection and check the purchase sources.';
    return poMergeIssue([...chosen,row]);
  }
  function poMergeIssue(rows){
    if(savePending||drafts.size||sequenceDraft)return 'Save or cancel current edits before selecting sources to merge.';
    const first=rows[0];
    for(const item of rows){
      const handoff=poData?.orders.find(order=>order.taskIds.includes(item.id))?.procurementHandoff;
      if(item.archived||item.salesInvoiceLocked||item.salesInvoiceNumber||handoff&&handoff.stage!=='LEGACY'&&!handoff.editable)return 'Invoiced, archived or Finance-locked sources cannot be merged.';
      if(allocationUi()?.sourceDirty(item.id))return 'Save source edits before merging purchase orders.';
      if(!hasSavedPoSource(item))return 'Save the supplier, purchase quantity and cost before merging purchase orders.';
    }
    if(rows.some(row=>row.supplierId!==first.supplierId))return 'Select purchase sources from the same supplier.';
    if(rows.some(row=>(row.po||'')!==(first.po||'')))return 'Select sources from the same purchase order.';
    return '';
  }
  function selectPurchaseSource(input){
    const id=input.dataset.select,source=input.dataset.selectKind==='source';
    if(!input.checked){selected.delete(id);selectedSources.delete(id);return;}
    const first=data.tasks.find(item=>item.id===id);
    const issue=poSelectionIssue(first);
    if(issue){input.checked=false;showStatus(issue,true);return;}
    const firstSelection=selected.size===0;
    selected.add(id);
    if(source)selectedSources.add(id);
    if(view!=='active'||!firstSelection||!first?.customerId||first.po||first.procurementSavePending||poMergeIssue([first]))return;
    const rows=new Map(data.tasks.map(row=>[row.id,row]));
    const transport=first.procurement?.transportMode||first.transportMode||'';
    for(const option of app.querySelectorAll('#taskRows input[data-select]:enabled')){
      const row=rows.get(option.dataset.select);
      if(!row||selected.has(row.id)||row.customerId!==first.customerId||row.po||row.procurementSavePending||row.supplierId!==first.supplierId)continue;
      if((row.procurement?.transportMode||row.transportMode||'')!==transport||poMergeIssue([row]))continue;
      if(selected.size===100){showStatus('100 eligible lines selected. Open a second P.O. for the remaining lines.');break;}
      selected.add(row.id);
      if(option.dataset.selectKind==='source')selectedSources.add(row.id);
    }
  }
  function showMergeOrder(){
    if(selectedDisplayRows.size)return false;
    if(view!=='active')return selected.size>0;
    if(selected.size<2||selected.size>100)return false;
    const rows=data.tasks.filter(row=>selected.has(row.id));
    const hasUnselectedSource=rows.some(row=>!selectedSources.has(row.id)&&data.tasks.some(source=>source.customerDemandTaskId===row.id));
    return rows.length===selected.size&&!hasUnselectedSource&&!poMergeIssue(rows);
  }
  function poDialog(id,editNumber=false){if(savePending){showStatus(saveDiagnostic(savePending,'请先核对原保存，新的 P.O. 操作尚未开始。'),true);return;}if(drafts.size||sequenceDraft){showStatus('请先保存或取消当前价格和排列修改。',true);return;}const chosen=data.tasks.find(row=>row.id===id);if(!chosen)return;if(chosen.po&&!editNumber)return reviewPo(id);if(selected.size&&!selected.has(id)){showStatus('请点击已勾选行的 P.O. 输入框，或先清除选择。',true);return;}const rows=selected.size?data.tasks.filter(row=>selected.has(row.id)):[chosen];if(editNumber&&selected.size===1&&!chosen.supplierId&&!chosen.po){const editor=allocationUi();return editor?editor.open(chosen.id):purchasePlanEditor(chosen.id);}if(rows.some(row=>allocationUi()?.sourceDirty(row.id))){showStatus('此采购来源有未保存修改，请先保存该来源；其他草稿保留。',true);return;}if(new Set(rows.map(row=>row.supplierId)).size!==1||rows.some(row=>!row.supplierId)){showStatus('一张 P.O. 可包含不同客户，但必须属于同一供应商。',true);return;}if(rows.some(row=>!Number.isSafeInteger(row.procurement?.totalCtn)||row.procurement.totalCtn<1||!Number.isFinite(row.netCostCtn)||row.netCostCtn<0)){showStatus('请先在 Supplier 弹窗保存采购数量及成本，再开 P.O.。',true);return;}const existingPo=[...new Set(rows.map(row=>row.po))],prefill=existingPo.length===1&&existingPo[0]?existingPo[0]:company+'-PO-';
    const count=new Set(rows.map(row=>JSON.stringify([row.barcode,row.packing]))).size,total=window.purchaseTaskGrid.totals(rows).amount;
    const automaticNumber=rows.every(row=>!row.po);
    if(automaticNumber&&rows.every(row=>row.procurement?.costing?.mode==='FOC'&&row.procurement.costing.paidCtn===0)){
      showStatus('Select a paid product from the same supplier with the FOC-only line.',true);return;
    }
    let poNumberField='<label for="poNumber">Our P.O. *</label><input id="poNumber" maxlength="80" value="'+esc(prefill)+'" placeholder="'+company+'-PO-000000" autocomplete="off">';
    if(automaticNumber){
      const transport=chosen.procurement?.transportMode;
      const available=(poData?.company===company?poData.appendTargets||[]:[]).filter(target=>
        target.eligible===true&&target.company===company&&target.supplierId===chosen.supplierId&&
        target.transportMode===transport&&target.number&&target.revision&&
        rows.every(row=>row.procurement?.transportMode===transport))
        .sort((a,b)=>b.number.localeCompare(a.number));
      poNumberField=available.length?
        '<label for="poNumber">Our P.O.</label><select id="poNumber"><option value="">New P.O. · Assign number automatically</option>'+available.map(target=>'<option value="'+esc(target.number)+'" data-po-revision="'+esc(target.revision)+'">Add to '+esc(target.number)+'</option>').join('')+'</select>':
        '<span class="po-auto-label">Our P.O.</span><strong>Assigned automatically on confirmation</strong>';
    }
    dialogContext={kind:'po',taskIds:rows.map(row=>row.id),automaticNumber};formDialog(editNumber&&chosen.po?'Edit P.O. No.':'Create Purchase Order',supplierName(chosen.supplierId),`<div class="po-purpose">Check the supplier, customer, quantities and amounts before combining these lines into one P.O.</div><div class="po-confirm-overview"><div class="po-number-entry">${poNumberField}</div><div class="po-confirm-totals"><div><span>QTY</span><strong>${qtyDigits(rows.reduce((n,row)=>n+(row.procurement?.totalCtn??row.ord),0))} CTN</strong></div><div><span>Amount</span><strong>MYR ${num(total)}</strong></div></div></div><div class="po-items-summary">${count} Items · ${new Set(rows.map(row=>row.customerId)).size} Customers</div><table class="rowlist po-items"><thead><tr><th>Customer</th><th>Description</th><th>Qty</th><th>Net Cost</th><th>Line Cost</th></tr></thead><tbody>${rows.map(row=>`<tr><td>${esc(data.customers.find(c=>c.id===row.customerId)?.shortName||data.customers.find(c=>c.id===row.customerId)?.name||row.customerId)}</td><td class="po-barcode"><small>${esc(row.barcode)}</small><b>${esc(row.name)}</b><small>${esc(row.packing)}</small></td><td class="po-quantity">${qtyDigits(row.procurement?.totalCtn??row.ord)}</td><td class="amount">${num(row.netCostCtn)}</td><td class="amount">${num(window.purchaseTaskGrid.totals([row]).amount)}</td></tr>`).join('')}</tbody></table>${mobilePoPreview(rows)}`,'<button class="btn primary" id="savePo">Confirm P.O.</button>','po',company+' · '+supplierName(chosen.supplierId));

  }

  function companyName(){return company==='NCT'?'North Cape Trading':'Global HR';}
  const selected = new Set();
  let supplierFilter='', stageFilter='', riskFilter=false, activeCustomer='';
  const expandedTasks=new Set(),selectedSources=new Set();
  const stageKeys=['WAITING_FOR_PO','WAITING_FOR_SUPPLIER_INV','WAITING_FOR_ACC_REVIEW','WAITING_FOR_PAYMENT','WAITING_FOR_PURCHASE_NOTED','WAITING_FOR_GOODS','WAITING_FOR_REPACKING','WAITING_FOR_SALES_INVOICE','WAITING_FOR_SHIPMENT'];
  function stageIndex(row){return row.stage==='NEW_INCOMING'?0:stageKeys.indexOf(row.stage);}
  function shipmentSummary(rows){const dates=[...new Set(rows.map(row=>row.estimatedShipmentDate).filter(Boolean))];return `<span class="shipment-summary"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="13" rx="2"/><path d="M3 8h14M6 2v4M14 2v4"/></svg><span>Est. Shipment Date</span><b>${dates.length?dates.map(esc).join(' / '):'—'}</b>${dates.length?'':'<small>Unavailable</small>'}</span>`;}
  function unavailable(label){document.querySelector('#dialogContent').innerHTML=`<h2>${esc(label)}</h2><p>This action is unavailable. No changes were saved.</p><footer>${button('Close','id="closeModal"')}</footer>`;modal.showModal();}
  function summary() {
    const rows=data.tasks.filter(row=>!row.archived), values=[['orders','Active Orders',new Set(rows.map(row=>row.orderId)).size],['tasks','Purchase Tasks',rows.length],['payments','Payment Requests',null],['risk','At Risk',rows.filter(riskDeal).length]];
    return `<section class="dashboard-summary" aria-label="Company workload">${values.map(([key,label,n])=>`<div class="summary-item ${key==='risk'?'summary-risk':''}"><span class="summary-icon">${dashboardIcon(key)}</span><div><span class="summary-label">${label}</span>${n===null||n===0&&(key==='tasks'||key==='risk')?'<span class="summary-zero">—</span>':`<b>${n}</b>`}</div></div>`).join('')}</section>`;
  }
  function supplierDirectoryRows(suppliers,tasks){
    const bySupplier=new Map(suppliers.map(supplier=>[supplier.id,{supplier,tasks:[],earliestEtd:Number.MAX_SAFE_INTEGER}]));
    for(const task of tasks){
      const row=bySupplier.get(task.supplierId);
      if(!row)continue;
      row.tasks.push(task);
      for(const {date} of task.purchaseDeskDates||[]){
        const etd=utcDay(date);
        if(etd!==null)row.earliestEtd=Math.min(row.earliestEtd,etd);
      }
    }
    return [...bySupplier.values()].sort((a,b)=>
      Number(b.tasks.length>0)-Number(a.tasks.length>0)||
      a.earliestEtd-b.earliestEtd||
      compareCustomerText(a.supplier.name,b.supplier.name)||
      compareCustomerText(a.supplier.id,b.supplier.id)
    );
  }
  function mobileDue(rows,compact=false){
    const dates=rows.flatMap(row=>[row.estimatedShipmentDate,...(row.purchaseDeskDates||[]).map(entry=>entry.date)]).filter(value=>utcDay(value)!==null).sort();
    if(!dates.length)return '<span class="mobile-purchase-etd">ETD pending</span>';
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const days=Math.round((utcDay(dates[0])-utcDay(today))/86400000);
    const label=days<0?Math.abs(days)+' days overdue':days===0?'Today':days===1?'1 day left':days+' days left';
    if(compact){
      const shortDate=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',timeZone:'Asia/Kuala_Lumpur'}).format(new Date(dates[0]+'T00:00:00Z'));
      return '<span class="mobile-purchase-etd"><small>ETD</small>'+label.replace(/day/gi,'Day')+'<time datetime="'+esc(dates[0])+'">'+esc(shortDate)+'</time></span>';
    }
    return '<span class="mobile-purchase-etd">ETD '+label+' · '+esc(window.purchaseDashboard.formatShipmentDate(dates[0]))+'</span>';
  }
  function mobileCustomerCards(tasks){
    const roots=tasks.filter(row=>!row.procurementSource);
    const groups=new Map();
    for(const row of roots){
      if(!groups.has(row.customerId))groups.set(row.customerId,[]);
      groups.get(row.customerId).push(row);
    }
    const entries=data.customers.filter(customer=>groups.has(customer.id)).sort((a,b)=>compareCustomerText(a.name,b.name));
    return '<section class="purchase-mobile-only mobile-customer-cards" aria-label="Customer purchase tasks"><h1>Purchase Tasks</h1>'+
      (entries.length?'<input id="mobileCustomerSearch" type="search" value="'+esc(mobileCustomerQuery)+'" placeholder="Search customer" aria-label="Search customer"><p id="mobileCustomerNoMatches" hidden>No matching customers.</p>':'')+
      entries.map(customer=>{
        const lines=groups.get(customer.id);
        const pending=lines.filter(row=>(row.supplyAllocation?.unplaced??(row.po?0:row.ord))>0).length;
        return '<button type="button" class="mobile-customer-card" data-dashboard-entry="true" data-mobile-dashboard-entry data-mobile-customer-name="'+esc(customer.name.toLowerCase())+'" data-customer="'+esc(customer.id)+'"><strong>'+esc(customer.name)+'</strong>'+
          mobileDue(lines)+'<span class="mobile-customer-metrics"><span><b>'+lines.length+'</b>Product lines</span><span><b>'+pending+'</b>To purchase</span></span></button>';
      }).join('')+(entries.length?'':'<p>No active purchase tasks.</p>')+'</section>';
  }
  function mobileActiveHeading(){
    const customer=data.customers.find(row=>row.id===activeCustomer);
    return '<div class="purchase-mobile-only"><h1>Purchase Tasks</h1></div><header class="purchase-mobile-only mobile-active-title"'+(customer?' data-mobile-customer':'')+'><button type="button" class="btn" data-mobile-purchase-back aria-label="Back to customer tasks">←</button>'+
      '<span><strong>'+esc(customer?.name||'Purchase Tasks')+'</strong>'+mobileDue(roomRows().filter(row=>!row.procurementSource),true)+'</span></header><p class="purchase-mobile-only mobile-card-unit">CTN&nbsp; Ordered above · To purchase below</p>';
  }
  function mobileBatchActions(){
    if(inquiry||!selected.size||selectedDisplayRows.size)return '';
    const rows=data.tasks.filter(row=>selected.has(row.id));
    if(rows.length!==selected.size||poMergeIssue(rows))return '';
    const first=rows[0];
    if(first.po||!first.supplierId)return '';
    if(rows.length>1&&!showMergeOrder())return '';
    const qty=rows.reduce((sum,row)=>sum+(row.procurement?.totalCtn||0),0);
    return '<div class="purchase-mobile-only mobile-po-batch"><div><strong>'+rows.length+' selected · '+qty+' CTN</strong><small>'+esc(supplierName(first.supplierId))+'</small></div>'+
      '<button type="button" class="btn" data-mobile-purchase-clear>Clear</button>'+
      (rows.length>1?'<button type="button" class="btn primary" data-mobile-merge>Merge P.O.</button>':'<button type="button" class="btn primary" data-po-task="'+esc(first.id)+'">Review P.O.</button>')+'</div>';
  }
  function mobilePoPreview(rows){
    const rate=new Intl.NumberFormat('en-MY',{minimumFractionDigits:2,maximumFractionDigits:4});
    const poNumbers=(qty,price,amount)=>'<div class="mobile-po-numbers"><span>Qty CTN<b>'+qty+'</b></span><span>Net / CTN<b>'+price+'</b></span><span>Amount MYR<b>'+amount+'</b></span></div>';
    const items=rows.map(row=>{
      const {ordered,amount}=window.purchaseTaskGrid.totals([row]);
      const costing=row.procurement?.costing;
      const paid=costing?.paidCtn??row.procurement?.totalCtn??ordered;
      const foc=costing?.freeCtn??0;
      const customer=data.customers.find(item=>item.id===row.customerId);
      const prices=costing?.prices;
      const rawNet=costing?.moneySource==='PRICES'&&[prices?.lpCtn,prices?.disc1,prices?.disc2,prices?.disc3].every(Number.isFinite)?
        prices.lpCtn*(1-prices.disc1)*(1-prices.disc2)-prices.disc3:paid>0&&Number.isFinite(amount)?amount/paid:null;
      const net=Number.isFinite(rawNet)?rate.format(rawNet):'—';
      return '<li><strong>'+esc(row.name)+'</strong><small>'+esc([row.packing,row.barcode,customer?.shortName||customer?.name||row.customerId].filter(Boolean).join(' · '))+'</small>'+
        poNumbers(paid,net,num(amount))+(foc?'<div class="mobile-po-foc"><strong>FOC '+esc(row.name)+'</strong>'+poNumbers(foc,'0.00','0.00')+'</div>':'')+'</li>';
    });
    return '<ul class="purchase-mobile-only mobile-po-lines">'+items.join('')+'</ul>';
  }
  const desktopWorkspace = matchMedia('(min-width:1024px)');
  desktopWorkspace.addEventListener('change', () => { if(data) render(); });
  let desktopStockTab = 'actions';

  function desktopTabs(label, choices, current, attribute) {
    return '<div class="purchase-desktop-tabs" role="group" aria-label="'+label+'">'+choices.map(([id,text])=>
      '<button type="button" class="btn" '+attribute+'="'+id+'" aria-pressed="'+(id===current)+'">'+text+'</button>').join('')+'</div>';
  }
  function historyHeading(label) {
    if(!desktopWorkspace.matches)return '<div class="heading archive-heading"><div><h1>'+label+'</h1><span class="muted">'+esc(company==='NCT'?'North Cape Trading Sdn. Bhd.':companyName())+'</span></div></div>';
    return '<div class="heading archive-heading"><h1>History</h1></div>'+
      desktopTabs('History view',[['pohistory','Purchase History'],['history','Activity History']],view,'data-view');
  }
  function desktopStock() {
    const tabs=desktopTabs('Stock view',[['actions','Stock Actions'],['issues','Stock Issues']],desktopStockTab,'data-desktop-stock');
    return '<div class="heading"><h1>Stock</h1></div>'+tabs+
      (desktopStockTab==='issues'?'<section class="panel" id="purchaseStockIssuesPanel" aria-label="Stock Issues"></section>':expectedStock(true));
  }
  function dashboard(){
    const rows=data.tasks.filter(row=>!row.archived);
    if(mobileDashboard.matches)return mobileCustomerCards(rows);
    const customers=`<table class="directory customer-directory"><colgroup>${[34,30,12,12,12].map(w=>`<col style="width:${w}%">`).join('')}</colgroup><thead><tr>${['Customer','Est. Shipment Date','Tasks','Risk','Entry'].map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${[...data.customers].sort((a, b) => compareCustomerText(a.name, b.name) || compareCustomerText(a.id, b.id)).map(c=>{const tasks=rows.filter(row=>row.customerId===c.id);return `<tr data-customer-name="${esc(c.name.toLowerCase())}"><td><button class="customerlink" data-dashboard-entry="true" data-customer="${esc(c.id)}">${esc(c.name)}</button></td><td>${tasks.length?shipmentSummary(tasks):'—'}</td><td class="numeric">${bubble(tasks.length)}</td><td class="numeric">${bubble(tasks.filter(riskDeal).length,true)}</td><td><button class="room-entry" data-dashboard-entry="true" data-customer="${esc(c.id)}" aria-label="Open ${esc(c.name)} Active Orders">${entryIcon()}</button></td></tr>`;}).join('')}</tbody></table>`;
    const dashboard=window.purchaseDashboard.render({data,orders:poData?.orders||[],category:dashboardCategory,query:dashboardQuery,selectedId:dashboardSelected,companyName:companyName(),customers,lowGp:rows.filter(riskDeal).length,poLoading,poError:poLoadError,isReceiptReview:fullReceiptReview});
    if(!desktopWorkspace.matches)return dashboard;
    const template=document.createElement('template');
    template.innerHTML=dashboard;
    const section=template.content.querySelector('.purchase-dashboard');
    section.querySelector('.purchase-company-caption')?.remove();
    const directories=section.querySelector('.pd-directories');
    const customerPanel=directories.querySelector('.pd-panel');
    customerPanel.insertAdjacentHTML('afterbegin','<h2>Customers</h2>');
    const suppliers=document.createElement('template');
    suppliers.innerHTML=supplierDirectory();
    const supplierPanel=suppliers.content.querySelector('.pd-panel');
    supplierPanel.insertAdjacentHTML('afterbegin','<h2>Suppliers</h2>');
    directories.classList.add('desktop-dashboard-directories');
    directories.append(supplierPanel);
    return template.innerHTML;
  }

  function mobileSupplierDirectory(entries){
    const cards=entries.map(({supplier,tasks})=>{
      const brands=Array.isArray(supplier.brands)?supplier.brands.filter(Boolean):[];
      const search=[supplier.name,supplier.shortName,...brands].join(' ').toLowerCase();
      const alias=supplier.shortName&&compareCustomerText(supplier.shortName,supplier.name)!==0?supplier.shortName:'';
      const alerts=window.purchaseDashboard.supplierAlertSources(tasks).length;
      return `<li class="mobile-supplier-card" data-supplier-name="${esc(search)}">
        <button type="button" class="mobile-supplier-open" data-edit-supplier="${esc(supplier.id)}" aria-label="Edit ${esc(supplier.name)}">
          <span><strong>${esc(supplier.name)}</strong>${alias?'<small>'+esc(alias)+'</small>':''}</span>
          <span class="mobile-supplier-pencil" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="7" r="4.5"/><path d="M10.5 14H8a5.4 5.4 0 0 0-5.4 5.4v.5a1.6 1.6 0 0 0 1.6 1.6h4M12 18.1l5.6-5.6a1.3 1.3 0 0 1 1.8 0l1.7 1.7a1.3 1.3 0 0 1 0 1.8l-5.6 5.6H12v-3.5Zm4.5-4.5 3.5 3.5"/></svg><b>Edit</b></span>
        </button>
        ${tasks.length||brands.length||alerts?`<div class="mobile-supplier-meta">
          ${brands.length?`<span class="mobile-supplier-brands">${brands.slice(0,2).map(esc).join(' · ')}${brands.length>2?' +'+(brands.length-2):''}</span>`:''}
          ${tasks.length?`<span class="mobile-supplier-tasks">${tasks.length} ${tasks.length===1?'task':'tasks'}</span>`:''}
          ${alerts?window.purchaseDashboard.supplierAlertBadge(tasks,supplier.id):''}
        </div>`:''}
      </li>`;
    }).join('');
    return `<section class="purchase-dashboard purchase-suppliers mobile-supplier-directory" aria-label="Supplier Profiles">
      <div class="pd-heading"><h1>Supplier Profiles</h1></div>
      <div class="mobile-supplier-controls">
        <input type="search" id="supplierSearch" value="${esc(supplierDirectoryQuery)}" placeholder="Search supplier or brand" aria-label="Search supplier or brand">
        <button type="button" id="addSupplier">+ Add Supplier</button>
      </div>
      <p class="mobile-supplier-count" id="supplierResultCount"></p>
      <ul class="mobile-supplier-list">${cards}</ul>
      <p id="mobileSupplierNoMatches" class="mobile-supplier-empty" hidden>No matching suppliers.</p>
    </section>`;
  }
  function supplierDirectory(){
    const rows=data.tasks.filter(row=>!row.archived);
    const entries=supplierDirectoryRows(data.suppliers,rows);
    if(mobileDashboard.matches)return mobileSupplierDirectory(entries);
    const suppliers=`<table class="directory supplier-directory"><colgroup>${[56,14,14,16].map(w=>`<col style="width:${w}%">`).join('')}</colgroup><thead><tr>${['Supplier','Tasks','Alert','Edit'].map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${entries.map(({supplier:s,tasks})=>{return `<tr data-supplier-name="${esc([s.name,s.shortName,...(s.brands||[])].join(' ').toLowerCase())}"><td><button class="supplier-name" data-edit-supplier="${esc(s.id)}">${esc(s.name)}</button></td><td class="numeric">${bubble(tasks.length)}</td><td class="numeric">${window.purchaseDashboard.supplierAlertBadge(tasks,s.id)}</td><td class="action-cell"><button class="supplier-edit" data-edit-supplier="${esc(s.id)}" aria-label="Edit ${esc(s.name)}">${supplierEditIcon()}</button></td></tr>`;}).join('')}</tbody></table>`;
    return '<section class="purchase-dashboard purchase-suppliers" aria-label="Supplier Profiles"><div class="pd-heading"><h1>Supplier Profiles</h1></div>'+
      '<section class="pd-panel"><div class="pd-tools"><input type="search" id="supplierSearch" value="'+esc(supplierDirectoryQuery)+'" placeholder="Search supplier or brand" aria-label="Search supplier or brand">'+
      '<button type="button" class="pd-add" id="addSupplier">+ Add supplier</button></div>'+
      '<div class="pd-directories"><div class="pd-directory-scroll">'+suppliers+'</div></div>'+
      '<div class="pd-footer"><span id="supplierResultCount">'+data.suppliers.length+' suppliers</span></div></section></section>';
  }
  function filterDirectory(field, selector, attribute, resultId, unit){
    const needle=field.value.trim().toLowerCase();
    let count=0;
    for(const row of app.querySelectorAll(selector)){
      row.hidden=!row.getAttribute(attribute).includes(needle);
      if(!row.hidden)count++;
    }

    if(resultId){
      app.querySelector('#'+resultId).textContent=count+' '+(unit==='suppliers'&&count===1?'supplier':unit);
      if(resultId==='supplierResultCount'){
        const empty=app.querySelector('#mobileSupplierNoMatches');
        if(empty)empty.hidden=count>0;
      }
    }else app.querySelector('#mobileCustomerNoMatches').hidden=count>0;
  }
  mobileDashboard.addEventListener('change',()=>{if(data&&['dashboard','po','payments','pohistory','history','suppliers'].includes(view))render();});
  function activeOrderNotices(rows){
    const incoming=window.purchaseDashboard.supplierAlertSources(rows).filter(item=>item.receipt).map(item=>item.task);
    const pending=rows.filter(row=>!row.archived&&!row.po&&row.procurement?.totalCtn>0).map(row=>({...row,noticeUnassigned:!row.supplierId||!row.procurement.revision}));
    for(const root of rows.filter(row=>!row.archived&&!row.procurementSource)){
      const remaining=window.purchaseTaskGrid.stockCoverage(root,data.tasks,data.allocations||[]).remaining;
      if(remaining>0)pending.push({...root,noticeUnassigned:true,noticeRemaining:true,procurement:{...root.procurement,totalCtn:remaining}});
    }
    return {pending,incoming};
  }
  function activeProgressKey(){return '<section class="ao-progress-overview" aria-label="Progress stages 进度阶段"><div class="ao-progress-caption"><b>Progress stages 进度阶段</b><span>Green: completed · Orange: pending · Red: issue</span></div><div class="ao-progress-stages">'+window.purchaseTaskGrid.labels.map((label,i)=>{const [en,zh]=label.split(' / ');return '<button data-active-progress="'+i+'" aria-description="View sources 查看来源"><b>'+(i+1)+'</b><span>'+esc(en)+'<small>'+esc(zh)+'</small></span></button>';}).join('')+'</div></section>';}
  function visibleRoomRows(rows){return rows.filter(row=>[row.barcode,row.name,row.orderId,row.po].join(' ').toLowerCase().includes(query.toLowerCase())&&(!supplierFilter||row.supplierId===supplierFilter||!row.procurementSource&&data.tasks.some(source=>source.customerDemandTaskId===row.id&&source.supplierId===supplierFilter))&&(view==='active'||stageFilter===''||String(stageIndex(row))===stageFilter)&&(!riskFilter||row.risk));}
  function activeNoticeRowButton(row,key){
    const rootId=row.customerDemandTaskId||row.id,roots=roomRows().filter(item=>!item.procurementSource),shown=visibleRoomRows(roomRows()).filter(item=>!item.procurementSource);
    const index=(shown.some(item=>item.id===rootId)?shown:roots).findIndex(item=>item.id===rootId);
    return '<button class="pd-alert-open ao-notice-row '+key+'" data-active-notice-row="'+esc(row.id)+'"'+(row.noticeRemaining?' data-active-notice-remaining="true"':'')+'>Row '+(index<0?'—':String(index+1).padStart(3,'0'))+' →</button>';
  }

  // Display counts reuse the Dashboard classification, with each customer root counted once.
  function customerTaskCounts() {
    const counts=new Map([['',{pending:0,issues:0}]]);
    for(const task of data.tasks.filter(row=>!row.procurementSource&&!row.archived)){
      const group=window.purchaseTaskGrid.sources(task,data.tasks),coverage=window.purchaseTaskGrid.stockCoverage(task,data.tasks,data.allocations||[]);
      const pending=coverage.remaining>0||group.some(source=>source.procurement?.totalCtn>0&&!source.po);
      const issues=group.some(activeReceiptAlert);
      if(!counts.has(task.customerId))counts.set(task.customerId,{pending:0,issues:0});
      for(const id of ['',task.customerId]){counts.get(id).pending+=Number(pending);counts.get(id).issues+=Number(issues);}
    }
    return counts;
  }
  function inquiryActions() {
    if(inquiry)return button('Copy · '+inquiry.selected.size,`id="copySupplierInquiry" type="button" ${inquiry.selected.size?'':'disabled'}`)+
      button('Done','id="closeSupplierInquiry" type="button"');
    const icon='<svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" style="vertical-align:-2px"><rect x="6" y="6" width="11" height="11" rx="2"/><path d="M13 3H5a2 2 0 0 0-2 2v8"/></svg>';
    return button(icon+' PO Clipboard','id="openSupplierInquiry" type="button" title="Copy purchase lines"');
  }
  async function copySupplierInquiry() {
    if(!inquiry||view!=='active')return;
    const rows=[...inquiry.rows].filter(([id])=>inquiry.selected.has(id)).map(([,row])=>row);
    if(!rows.length)return;
    const text=window.purchaseTaskGrid.inquiryText(rows);
    try {
      await navigator.clipboard.writeText(text);
      showStatus('Copied · '+rows.length+(rows.length===1?' item.':' items.'));
    } catch {
      formDialog('PO Clipboard',rows.length+(rows.length===1?' item':' items'),
        '<label>Press Ctrl+C or long-press and copy <textarea id="supplierInquiryText" rows="8" readonly>'+esc(text)+'</textarea></label>');
      const field=document.getElementById('supplierInquiryText');field.focus();field.select();
    }
  }
  function compactTaskHeading() {
    const counts=customerTaskCounts(),ready=Boolean(poData),customers=[{id:'',name:'All Customers'},...[...data.customers].sort((a,b)=>
      compareCustomerText(a.shortName || a.name, b.shortName || b.name) || compareCustomerText(a.id,b.id))];
    const badges=id=>{if(!id)return '';const count=counts.get(id)||{pending:0,issues:0};return [['pending','No P.O.'],['issues','Receiving issues']].map(([key,label])=>'<span class="task-count-pill '+(!ready||count[key]===0?'neutral':key)+'" title="'+(ready?label:'Status not yet confirmed')+'" aria-label="'+(ready?label+' '+count[key]:'Status not yet confirmed')+'">'+(ready?count[key]:'—')+'</span>').join('');};
    const current=customers.find(customer=>customer.id===activeCustomer)||customers[0];
    return '<section class="roomhead active-order-heading compact-task-heading"><h1>Purchase Tasks</h1><div class="compact-task-controls"><details class="task-customer-picker"><summary aria-label="Choose customer"><span class="task-customer-name">'+esc(current.shortName||current.name)+'</span>'+badges(current.id)+'<span class="task-picker-chevron" aria-hidden="true">⌄</span></summary><div class="task-customer-options" role="group" aria-label="Customers">'+customers.map(customer=>'<button type="button" data-dashboard-entry="true" data-customer="'+esc(customer.id)+'" aria-pressed="'+String(customer.id===activeCustomer)+'"><span class="task-customer-name">'+esc(customer.shortName||customer.name)+'</span>'+badges(customer.id)+'</button>').join('')+'</div></details></div></section>';
  }

  document.addEventListener('keydown',event=>{if(event.key!=='Escape')return;const picker=document.querySelector('.task-customer-picker[open]');if(picker){picker.open=false;picker.querySelector('summary').focus();}});
  function room(){

    const customer=data.customers.find(row=>row.id===customerId),rows=roomRows(),suppliers=[...new Set(rows.map(row=>row.supplierId).filter(Boolean))];
    const shown=visibleRoomRows(rows);
    const track=`<section class="track" aria-label="Pending workload">${[0,1,2,3,5,6,8].map(i=>{const n=rows.filter(row=>stageIndex(row)>=0&&stageIndex(row)<=i).length;return `<div class="trackitem"><button class="circle stage-capsule ${n===0?'zero':''}" data-stage="${i}" aria-label="${stages[i][0]} ${n}">${stageIcon(i)}<span class="stage-count">${n}</span></button><span class="tracklabel"><span>${stages[i][0]}<small>${stages[i][1]}</small></span></span></div>`;}).join('')}</section>`;
    for(const root of rows.filter(row=>!row.procurementSource&&data.tasks.some(source=>source.customerDemandTaskId===row.id))){if(!selectedSources.has(root.id))selected.delete(root.id);}
    if(inquiry)inquiry.rows.clear();
    const rowMarkup=window.purchaseTaskGrid.render({rows:shown,tasks:data.tasks,stopWaitingPreviews:pendingStopWaiting(),deskDeliveries:data.deskDeliveries||[],allocations:data.allocations||[],allocationContext:{...data.allocationContext,
      verifiedStockCosts:data.allocationRead?.company===company?data.allocationRead.verifiedStockCosts:undefined},allocationOrigins:data.allocationOrigins,shipmentPlans:data.shipmentPlans||[],purchaseDisplayOrder:data.purchaseDisplayOrder||{},displayDraft:displaySequenceDraft?{customerId:sequenceCustomerId,rows:displaySequenceDraft}:null,selectedDisplayRows,customers:data.customers,suppliers:data.suppliers,selected,selectedSources,selectionIssue:poSelectionIssue,canOpenPo:row=>hasSavedPoSource(row)&&!allocationUi()?.sourceDirty(row.id),expanded:expandedTasks,active:view==='active',collapseUnissuedSources:true,newPoLabel:'Add P.O.',canMove:false,inquiry,orders:poData?.orders||[],age:receivedAge,shipmentDate:window.purchaseDashboard.formatShipmentDate,quantityCells:sourceQuantityCells,drafts,riskDeal,supplierIcon:dashboardIcon('customers')});
    if(inquiry)for(const id of inquiry.selected)if(!inquiry.rows.has(id))inquiry.selected.delete(id);

    return `${view==='active'?mobileActiveHeading()+compactTaskHeading():`<section class="${view==='active'?'roomhead active-order-heading':'roomhead'}"><div class="heading"><div><h1>${view==='active'?'<span>Active Orders</span> <small class="ao-title-zh">所有客户采购任务</small>':esc(customer?.shortName||customer?.name||'')}</h1>${view==='active'?'<p class="purchase-company-caption">'+esc(company==='NCT'?'North Cape Trading Sdn. Bhd.':companyName())+'</p>':''}<span class="muted"><span class="room-company">${company} · Purchase Room</span><span class="room-counts">Tasks <b>${rows.filter(row=>!row.procurementSource).length}</b>　Suppliers <b>${suppliers.length}</b></span>${shipmentSummary(rows)}</span></div></div>${view==='active'?`<div class="ao-priorities">${[['pending','Pending P.O.','待开采购单'],['incoming','Incoming Alert','收货异常']].map(([key,en,zh])=>`<button class="ao-priority ${key} ${notices[key].length?'has-work':''}" data-active-notice="${key}"><span>${en}<small>${zh}</small></span><b>${notices[key].length}</b></button>`).join('')}</div>`:track}</section>`}<div class="tools${view==='active'&&allocationFilter?' ao-allocation-tools':''}">${view==='active'?'':`<select id="allocationFilter" aria-label="Work source" ${view==='active'?'hidden':''}><option value="orders" ${allocationFilter?'':'selected'}>Customer Orders</option><option value="allocation" ${allocationFilter?'selected':''}>Stock Actions</option></select><select id="supplierFilter" aria-label="Supplier"><option value="">${view==='active'?'All Suppliers 全部供应商':'All Supplier'}</option>${suppliers.map(id=>`<option value="${esc(id)}" ${supplierFilter===id?'selected':''}>${esc(supplierName(id))}</option>`).join('')}</select><select id="stageFilter" ${view==='active'?'hidden':''}><option value="">${view==='active'?'All stages':'Waiting List'}</option>${stages.map((s,i)=>i===4?'':`<option value="${i}" ${stageFilter===String(i)?'selected':''}>${s[0]}</option>`).join('')}</select>`}${view==='active'&&sequenceDraft?'<button class="btn" data-active-cancel="true">Cancel move</button>':''}<div class="save-group" ${drafts.size||sequenceDraft||savePending?'':'hidden'}><div id="saveNotice" class="save-notice" role="status" ${drafts.size||sequenceDraft?'':'hidden'}><span class="warning-icon" aria-hidden="true">▲<b>!</b></span><span>${view==='active'?'Unsaved changes':'有未保存修改 Unsaved changes'}</span></div>${drafts.size?'<button class="btn" id="reviewPriceDraft">'+(view==='active'?'Review edits':'Review edits 核对修改')+'</button>':''}${draftConflict?'<button class="btn" id="reviewDraft">Review changes</button>':''}<button class="btn primary unified-save" id="saveEdits" ${drafts.size||sequenceDraft||savePending?'':'hidden'} ${drafts.size||sequenceDraft||savePending?'':'disabled'}>Save</button></div><span class="count" id="visibleCount">${shown.length} / ${rows.length} rows${view==='active'?' · Select a quantity badge to highlight its rows':' · 点击胶囊高亮3秒'}</span></div>${allocationFilter?expectedStock(true):`<section class="panel"><div class="panelhead"><h2>Purchase Tasks · ${rows.length}</h2><span class="muted">MYR</span></div><div class="selection${view==='active'?' purchase-po-actions':''}"><span>${inquiry?'Select tasks to copy.':selected.size+(view==='active'?' selected':' selected 已选')+(view==='active'&&selected.size?' · '+esc(supplierName(data.tasks.find(row=>selected.has(row.id))?.supplierId)):'')}</span>${view==='active'?taskFindBar():''}<div class="actions">${view==='active'?inquiryActions():''}${!inquiry&&showMergeOrder()?button('Merge Order ('+selected.size+')','id="createSelectedPo" type="button"'):''}${[['savePrices','Save price edits'],['cancelPrices','Cancel edits']].map(([id,label])=>button(label,`id="${id}"`)).join('')}</div></div><div class="tablewrap"><table class="purchase-tasks ${view==='active'?'active-order-table':''}"><colgroup>${(view==='active'?[56,40,90,128,null,96,128,92,104,96,132]:[3.5,2.5,5,29,8,6,12,6,7,8,4,9]).map(w=>w===null?'<col>':`<col style="width:${w}${view==='active'?'px':'%'}">`).join('')}</colgroup><thead><tr>${['<button class="btn" id="clearSelection">Clear</button>','Row','Since',...(view==='active'?['Customer']:[]),'Description',...(view==='active'?['Order Qty','Supplier','Net Cost','Rcv Qty','Line Cost','Our P.O.']:['Order Qty','Rcv Qty','Supplier','Net Cost','Line Cost','Our P.O.','GP','Progress'])].map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody id="taskRows">${rowMarkup||'<tr><td colspan="'+(view==='active'?11:18)+'" class="empty">'+(view==='active'?'No matching tasks':'No matching tasks 没有匹配的任务')+'</td></tr>'}</tbody></table></div>${view==='active'?mobileBatchActions():''}<div class="foot"><span>${view==='active'?'Task IDs are fixed':'任务ID固定'}</span><span>Master CMS · ${company}</span></div></section>`}`;
  }
  function activityRecords(){
    const events=new Map();
    function add(event,task,po){const key=event.id||JSON.stringify([task?.id||po?.id,event.action,event.time,event.actor,event.changes,event.message]);let item=events.get(key);if(!item){item={...event,tasks:[],orders:[]};events.set(key,item);}if(task&&!item.tasks.some(t=>t.id===task.id))item.tasks.push(task);if(po&&!item.orders.some(p=>p.id===po.id))item.orders.push(po);}
    for(const task of data.tasks||[])for(const event of task.history||[])add(event,task,null);
    for(const po of poData?.orders||[])for(const event of po.history||[])add(event,null,po);
    return [...events.values()].filter(event=>event.action!=='PURCHASE_ROW_MOVED'||typeof event.changes?.before!=='number'||typeof event.changes?.after!=='number').sort((a,b)=>String(b.time||'').localeCompare(String(a.time||'')));
  }
  function activityTitle(event){const labels={PURCHASE_PO_ASSIGNED:'P.O. assigned 创建采购单',PURCHASE_SOURCE_ADDED:'Supplier assigned 分配供应商',PURCHASE_PLAN_SAVED:'Purchase quantity updated 更新采购数量',PURCHASE_QTY_REDUCED:'Quantity reduced 减少采购数量',PURCHASE_PRICE_SAVED:'Cost updated 更新成本',PURCHASE_AVERAGE_COST_APPLIED:'Average cost calculated 计算平均成本',PURCHASE_ROW_MOVED:'Row moved 调整任务行',PAYMENT_REQUEST_SUBMITTED:'Payment requested 申请付款',PAYMENT_CHASE_CHANGED:'Payment reminder 催款',PAYMENT_TERM_CHANGED:'Payment term updated 更新账期',SUPPLIER_DOCUMENT_UPLOADED:'Document uploaded 上传文件',SUPPLIER_DOCUMENT_DELETED:'Document deleted 删除文件',ACCOUNT_TAKE_OWNERSHIP:'Reviewing started 开始审核',ACCOUNT_CHECK:'Final check updated 更新最终核对',ACCOUNT_PAYMENT_PROCESSING:'Payment processing 处理付款',ACCOUNT_AMOUNTS:'INV and CN checked 核对发票与贷项',ACCOUNT_DOCUMENT_UPLOAD:'Account file uploaded 财务上传文件',ACCOUNT_RETURN_PROCUREMENT:'Returned to Purchase 退回采购'};return labels[event.action]||String(event.action||'Recorded action').replaceAll('_',' ');}
  function activityDetail(event){
    const c=event.changes||{},labels={lpPc:'LP/Pc 单件标价',lpCtn:'LP/CTN 每箱标价',disc1:'Disc.1 折扣一',disc2:'Disc.2 折扣二',disc3:'Disc.3 折扣三',termDays:'Term days 账期天数',chasePayment:'Chase Payment',purchaseQtyInCtn:'Qty CTN 箱数',ourPoNumber:'P.O. No. 采购单号',supplierId:'Supplier'},value=v=>v===true?'On 开启':v===false?'Off 关闭':v==null?'—':typeof v==='object'?'Recorded 已记录':String(v);let detail=[];
    if(c.after!==undefined&&typeof c.after!=='object')detail.push(esc(value(c.before))+' → '+esc(value(c.after)));
    else if(c.after)for(const [key,label]of Object.entries(labels))if(Object.prototype.hasOwnProperty.call(c.after,key))detail.push(esc(label)+': '+esc(value(c.before?.[key]))+' → '+esc(value(c.after[key])));
    const doc=event.orders.flatMap(po=>po.documents||[]).find(d=>d.fileId===c.fileId);
    if(c.name||doc?.name||c.number)detail.push(esc(c.name||doc?.name||[c.type,c.number].filter(Boolean).join(' · ')));
    if(Number.isSafeInteger(c.requestedCents))detail.push('MYR '+paymentMoney(c.requestedCents));
    const reason=c.reason||event.message;if(reason){
      const translations={'POINTBASE cost captured':'已获取 POINTBASE 成本','All order lines, tasks and initial cost history persisted':'已保存订单明细、任务与初始成本记录','Purchaser requested supplier payment.':'采购员已申请供应商付款','PURCHASE PO ASSIGNED':'已分配采购单号','Purchaser updated supplier payment request.':'采购员已更新付款申请','Uploader deleted the document.':'上传者已删除文件','Purchaser acknowledged the payment notification.':'采购员已确认付款通知'};
      const uploaded=String(reason).match(/^Uploaded (PO|PI|INV|CN|DO|SO) document (.+)$/);
      const zh=translations[reason]||(uploaded?'已上传 '+uploaded[1]+' 文件 '+uploaded[2]:'');
      detail.push(esc(reason)+(zh?' <span class="activity-detail-zh">'+esc(zh)+'</span>':''));
    }
    return detail.join('<br>')||'<span class="muted">Details not recorded 详情未记录</span>';
  }
  function activityDay(value){if(!value||!Number.isFinite(Date.parse(value)))return '';const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(value)).map(p=>[p.type,p.value]));return parts.year+'-'+parts.month+'-'+parts.day;}
  function history() {
    const all=activityRecords(),rows=all.filter(e=>(!activitySearch||[activityTitle(e),e.actor,e.message,...e.orders.map(p=>p.number+' '+p.supplierName+' '+p.customerName),...e.tasks.map(t=>t.barcode+' '+t.name),JSON.stringify(e.changes||{})].join(' ').toLowerCase().includes(activitySearch.toLowerCase()))&&(!activityStaff||e.actor===activityStaff)&&(!activityType||purchaseHistoryCategory(e)===activityType)&&(!activityFrom||purchaseMonth(e.time)&&activityDay(e.time)>=activityFrom)&&(!activityTo||purchaseMonth(e.time)&&activityDay(e.time)<=activityTo));
    const mobile=mobileDashboard.matches;
    const search='<input id="activitySearch" value="'+esc(activitySearch)+'" placeholder="'+(mobile?'Search P.O., product, staff or action':'P.O. / Product / Staff / Action')+'" aria-label="Search activity history">';
    const staff='<select id="activityStaff" aria-label="Filter activity staff"><option value="">'+(mobile?'All Staff':'All Staff 全部员工')+'</option>'+[...new Set(all.map(e=>e.actor).filter(Boolean))].sort().map(name=>'<option '+(activityStaff===name?'selected':'')+' value="'+esc(name)+'">'+esc(name)+'</option>').join('')+'</select>';
    const actions=[['SUPPLIER','Supplier'],['QTY','Quantity 数量'],['COST','Cost 成本'],['PO','Purchase Order 采购单'],['CHASE','Payment Reminder 催款'],['TERM','Payment Term 账期'],['DOCS','Documents 文件'],['OTHER','Other']];
    const type='<select id="activityType" aria-label="Filter activity type"><option value="">'+(mobile?'All Actions':'All Actions 全部操作')+'</option>'+actions.map(([key,label])=>'<option value="'+key+'" '+(activityType===key?'selected':'')+'>'+(mobile?historyEnglish(label):label)+'</option>').join('')+'</select>';
    const from='<input type="date" id="activityFrom" value="'+activityFrom+'">';
    const to='<input type="date" id="activityTo" value="'+activityTo+'">';
    if(mobile)return mobileHistoryPage('activity',rows,search,historyFields([['Staff',staff],['Action',type],['From',from],['To',to]]));
    const tools='<div class="po-tools">'+search+staff+type+'<label class="history-date">From 自'+from+'</label><label class="history-date">To 至'+to+'</label><span class="muted">'+rows.length+' records</span></div>';
    return historyHeading('Activity History 活动历史')+'<section class="panel po-workspace activity-workspace">'+tools+''+(poLoadError?'<p class="error">'+esc(poLoadError)+'</p>':'')+'<div class="tablewrap"><table class="po-ledger"><colgroup>'+[12,10,19,24,35].map(w=>'<col style="width:'+w+'%">').join('')+'</colgroup><thead><tr><th>Date &amp; Time</th><th>Staff</th><th>Action</th><th>Reference</th><th>Details 详情</th></tr></thead><tbody>'+rows.map(e=>{
      const refs=activityReferences(e);
      return '<tr data-ledger-search="'+esc([e.action,e.actor,e.message,...e.orders.map(p=>p.number+' '+p.supplierName+' '+p.customerName),...e.tasks.map(t=>t.barcode+' '+t.name),JSON.stringify(e.changes||{})].join(' ').toLowerCase())+'"><td>'+esc(e.time?shortTime(e.time):'Time not recorded')+'</td><td>'+esc(e.actor||'Not recorded')+'</td><td><b>'+esc(activityTitle(e))+'</b>'+(e.result!=='SAVED'?'<small class="history-result">'+esc(e.result||'Result not recorded 结果未记录')+'</small>':purchaseComplete('Saved'))+'</td><td>'+refs.join('')+'</td><td>'+activityDetail(e)+'</td></tr>';
    }).join('')+(rows.length?'':'<tr><td colspan="5" class="empty">No matching activity 没有匹配记录</td></tr>')+'</tbody></table></div><div class="directory-footer"><span>Recorded business actions 已记录业务操作</span><span>Newest first 最新在前</span></div></section>';
  }

  const mobileHistoryBatch=30;
  let mobileHistoryKey='',mobileHistoryLimit=mobileHistoryBatch;
  function historyEnglish(label){return label.replace(/\s+\p{Script=Han}.*$/u,'');}
  function activityReferences(e){return [...e.orders.map(po=>'<button class="po-number-link" data-po-history="'+esc(po.id)+'">'+esc(po.number)+'</button><small>'+esc(po.supplierName||'—')+' · '+esc(po.customerName||'—')+'</small>'),...e.tasks.filter(t=>!e.orders.some(po=>po.taskIds?.includes(t.id))).map(t=>'<button class="po-number-link" data-path="'+esc(t.id)+'">'+esc(t.barcode||t.id)+'</button><small>'+esc(t.name||'')+'</small><small>'+esc(data.customers.find(c=>c.id===t.customerId)?.shortName||t.customerId||'—')+'</small>')];}
  function archiveDocuments(row,availableOnly=false){
    const proofs=(row.finance?.payments||[]).filter(p=>p.confirmed&&p.proof?.linked&&p.proof.fileId);
    const docs=(row.documents||[]).filter(d=>d.linked&&!d.superseded&&d.fileId);
    const buttons=['PO','PI','DO','INV','CN'].map(type=>{
      const available=docs.some(d=>(type==='PI'?['PI','SO']:[type]).includes(d.type));
      if(availableOnly&&!available)return '';
      return '<button class="po-doc-badge '+(available?'available':'missing')+'" data-po-docs="'+esc(row.id)+'" data-po-doc-type="'+type+'" '+(available?'':'disabled')+'>'+type+'</button>';
    }).join('');
    const paySlip=proofs.length?'<button class="archive-pay-slip" data-payment-proof="'+esc(row.id)+'">'+(availableOnly?'Payment proof':'Pay Slip')+'</button>':'';
    if(availableOnly&&!buttons&&!paySlip)return '';
    return '<div class="archive-docs"><div class="po-doc-badges">'+buttons+'</div>'+paySlip+'</div>';
  }
  function historyFields(fields){return fields.map(([label,field])=>'<label><span>'+label+'</span>'+field+'</label>').join('');}
  function mobileHistoryPage(kind,rows,search,fields){
    const isActivity=kind==='activity';
    const title=isActivity?'Activity History':'Purchase History';
    const cards=isActivity?mobileActivityCards:mobilePurchaseHistoryCard;
    const searchId=isActivity?'activitySearch':'poSearch';
    const filters=isActivity?[activitySearch,activityStaff,activityType,activityFrom,activityTo]:[poSearch,poHistoryYear,poHistoryMonth,poSupplier];
    const key=JSON.stringify([company,kind,...filters]);
    if(mobileHistoryKey!==key){mobileHistoryKey=key;mobileHistoryLimit=mobileHistoryBatch;}
    const filterOpen=app.querySelector('.mobile-history-page[data-history-page="'+kind+'"] .mobile-history-filters[open]');
    const filtered=filters.slice(1).filter(Boolean).length;
    const count=rows.length+' '+(isActivity?(rows.length===1?'activity':'activities'):(rows.length===1?'purchase order':'purchase orders'));
    const visible=rows.slice(0,mobileHistoryLimit);
    const empty=poLoading&&!poData?'Loading records…':poLoadError?'':!isActivity&&!poData?'Loading records…':(filters.some(Boolean)?'No matching records.':isActivity?'No recorded activity.':'No completed purchase orders.');
    return '<div class="heading archive-heading"><div><h1>'+title+'</h1></div></div>'+
      '<section class="mobile-history-page" data-history-page="'+kind+'">'+
      '<div class="mobile-history-controls"><label class="mobile-history-sr" for="'+searchId+'">Search '+title+'</label>'+search+
      '<div class="mobile-history-toolbar"><details class="mobile-history-filters"'+(filterOpen?' open':'')+'><summary>Filters'+(filtered?' ('+filtered+')':'')+'</summary><div>'+fields+'</div></details><span>'+count+'</span></div></div>'+
      (!isActivity&&poData?.customerNamesError?'<p class="note">'+esc(poData.customerNamesError)+'</p>':'')+
      (poLoadError?'<p class="error" role="alert">'+esc(poLoadError)+'</p><button class="btn" id="retryPurchaseOrders">Retry</button>':'')+
      (visible.length?'<ol class="mobile-history-list">'+visible.map(cards).join('')+'</ol>':empty?'<p class="mobile-history-empty">'+empty+'</p>':'')+
      (rows.length>visible.length?'<button type="button" class="mobile-history-more" data-mobile-history-more>Show more<span>'+visible.length+' of '+rows.length+'</span></button>':'')+'</section>';
  }
  function mobilePurchaseHistoryCard(row){
    const closed=row.completedAt||row.archivedAt;
    const closedBy=row.invoiceCheck?.by||row.finance?.check?.by;
    const f=row.finance||{};
    const files=archiveDocuments(row,true);
    return '<li class="mobile-history-card"><div class="mobile-history-card-top">'+
      '<h2>'+esc(row.supplierName||'Supplier not recorded')+'</h2><span class="mobile-history-done">Completed</span></div>'+
      '<button type="button" class="mobile-history-link" data-archive-view="'+esc(row.id)+'">'+esc(row.number)+'</button>'+
      '<div class="mobile-history-meta"><span>'+esc(closed?shortTime(closed):'Time not recorded')+'</span>'+(closedBy?'<span>by '+esc(closedBy)+'</span>':'')+'</div>'+
      '<div class="mobile-history-purchase-main"><div><span>Purchase for</span>'+purchaseFor(row)+'</div>'+
      '<div><span>Net amount</span><strong>'+(Number.isSafeInteger(f.payableCents)?'MYR '+paymentMoney(f.payableCents):'—')+'</strong>'+
      '<small>Paid '+paymentMoney(f.paidCents)+'</small>'+(f.supplierCreditCents>0?'<small>Credit '+paymentMoney(f.supplierCreditCents)+'</small>':'')+'</div></div>'+
      '<div class="mobile-history-actions">'+(files?'<details><summary>Documents</summary>'+files+'</details>':'')+
      '<button type="button" class="mobile-history-link" data-po-history="'+esc(row.id)+'">P.O. History</button></div></li>';
  }
  function mobileActivityCards(event,index,events){
    const day=activityDay(event.time);
    const showDay=!index||activityDay(events[index-1].time)!==day;
    const displayDay=day?new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(day+'T00:00:00Z')):'Date not recorded';
    const timeLabel=day?new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Kuala_Lumpur'}).format(new Date(event.time)):'';
    const refs=activityReferences(event);
    return '<li>'+
      (showDay?'<h2 class="mobile-history-date">'+esc(displayDay)+'</h2>':'')+
      '<details class="mobile-history-card mobile-activity-detail"><summary><span class="mobile-activity-summary">'+
      '<strong>'+esc(historyEnglish(activityTitle(event)))+'</strong><span class="mobile-history-meta"><span>'+esc(event.actor||'Staff not recorded')+'</span>'+
      (event.result&&event.result!=='SAVED'?'<span>'+esc(event.result)+'</span>':'')+'</span></span>'+
      (timeLabel?'<time datetime="'+esc(event.time)+'">'+esc(timeLabel)+'</time>':'')+'</summary>'+
      '<div>'+activityDetail(event)+(refs.length?'<div class="mobile-history-references">'+refs.join('')+'</div>':'')+'</div></details></li>';
  }

  function nativePaymentEnabled(row){return row?.nativeSupplierPayment===true||poData?.paymentRequestsConnected===true;}
  function nativeDocumentEnabled(row,type){return (row?.nativeSupplierPayment===true&&['PI','INV'].includes(type))||
    Boolean(poData?.documentsConnected&&(type!=='PO'||poData.documentTypes?.includes('PO')));}
  function paymentMoney(cents){return Number.isSafeInteger(cents)?num(cents/100):'—';}
  function paymentHandoffLabel(row){const labels={RECEIVED:'Documents received / 已收文件',REVIEWING:'Reviewing / 正在过目',PARTLY_PAID:'Partly paid / 部分付款',PAID:'Paid / 已付款',INSTALLMENT_PAID:'Instalment paid / 本期已付，整单待结算',PAYMENT_RECORDED:'Payment recorded / 已登记付款',AWAITING_REVIEW:'Awaiting review / 待财务过目'};return row.paymentHandoff?.reviewStale?'Files changed / 文件已变更，待重新过目':labels[row.paymentHandoff?.status]||row.status;}
  let mobilePoSearch='';
  let mobilePoFilter='ALL';
  const onMobilePo=()=>['po','payments'].includes(view);
  const purchaseHistoryView=()=>view==='history'||view==='pohistory'?view:
    onMobilePo()&&mobilePoFilter==='ARCHIVED'?'archived':null;
  function refreshOnHistoryTransition(previousHistory){
    if (previousHistory === purchaseHistoryView()) return;
    if (purchaseHistoryView() && data?.scope === 'CURRENT') {
      request(true);
      return;
    }
    if (Date.now()-lastWorkspaceReadAt >= workspaceReadIntervalMs || data?.scope !== workspaceScope()) {
      pollPurchaseWorkspace(true);
    }
  }

  document.addEventListener('input',event=>{
    if(event.target.id==='mobilePoSearch')mobilePoSearch=event.target.value;
  });

  function purchaseProofFiles(row){
    return (row.finance?.payments||[])
      .filter(payment=>payment.confirmed===true&&payment.direction!=='REFUND')
      .flatMap(payment=>(payment.proofs||[payment.proof])
        .filter(file=>file?.linked&&file.fileId&&!payment.deletedProofs?.some(removed=>removed.fileId===file.fileId))
        .map(file=>({payment,file})));
  }

  function mobileReceiptCases(row){
    return (row.quantityCases||[]).filter(item=>item.kind==='RECEIPT'&&item.status!=='RESOLVED'&&item.quantity>0);
  }

  function mobilePurchaseStatus(row){
    const docs=row.docsWorkflow||{},handoff=row.procurementHandoff||{},payment=row.paymentHandoff||{};
    const issues=(row.documentIssues||[]).filter(issue=>issue.status!=='RESOLVED');
    const receiptCases=mobileReceiptCases(row);
    const supplierStopped=receiptCases.filter(item=>item.decision?.supplierDeliveryDecision==='STOP');
    const currentCn=purchaseCurrentDocuments(row).filter(file=>file.type==='CN');
    const cnOwed=Number.isSafeInteger(docs.overpaymentCents)?docs.overpaymentCents:null;
    const cnCovered=Number.isSafeInteger(docs.creditCoverage)?docs.creditCoverage:null;
    const shortfall=cnOwed!==null&&cnCovered!==null?Math.max(0,cnOwed-cnCovered):null;
    const state=(tone,label,open)=>({tone,label,open});
    if(handoff.stage==='RETURNED'||issues.length||handoff.stale||payment.reviewStale||handoff.stage==='UNKNOWN'||handoff.stage==='RETURN_REQUESTED'){
      return state('red',handoff.stage==='RETURNED'?'Finance returned · Check supplier documents':'Action required · Check documents','docs');
    }
    if(docs.discrepancy)return state('red','GRN and Invoice differ','receipt');
    if(row.supplierAccount?.reviewRequired)return state('red','Audit review required','po');
    if(row.state==='HISTORY')return state('green','Archived','po');
    if(row.supplierAccount?.closed)return state('blue','Audit complete · Awaiting sales invoice','po');
    if(receiptCases.some(item=>item.decision?.supplierDeliveryDecision==='WAIT'))return state('blue','Awaiting remaining delivery','receipt');
    if(receiptCases.some(item=>!item.decision?.supplierDeliveryDecision)&&cnOwed>0)return state('orange','Short receipt · Check Purchase Task','receipt');
    if(cnOwed>0){
      if(shortfall===null)return state('red','Overpayment · Finance review required','credit');
      if(shortfall>0)return state('red','CN · MYR '+paymentMoney(shortfall)+' outstanding','credit');
      if(!docs.overpaymentResolved||!docs.reconciled)return state('blue','Awaiting Finance confirmation','credit');
      return state('green','Reconciled','credit');
    }
    if(row.cnRequirements?.some(item=>item.pending)||supplierStopped.some(item=>!currentCn.some(file=>file.receiptCaseId===item.id&&file.receiptCaseSignature===item.signature&&file.receiptDecisionRevision===item.decision?.revision))){
      return state('red','Supplier CN required','credit');
    }
    if(supplierStopped.length&&!docs.reconciled&&row.state!=='HISTORY')return state('red','Short receipt · CN review pending','credit');
    const receiptStatus=window.poTaskLanes.shortReceiptStatus(row,false);
    if(receiptStatus)return state(receiptStatus.tone,receiptStatus.label,receiptStatus.action);
    if(row.dueDate&&payment.dueDays<0&&Number.isSafeInteger(payment.balanceCents)&&payment.balanceCents>0)return state('red','Payment overdue','payment');
    if(docs.reconciled)return state('green','Reconciled','');
    if(row.cancelled)return state('blue','Cancelled','');
    if(row.state==='HISTORY')return state('blue','Archived','');
    const supplierDocs=purchaseCurrentDocuments(row).some(file=>['PI','SO','INV'].includes(file.type));
    if(handoff.stage==='RETURNED')return state('red','Payment request returned','docs');
    if(!supplierDocs)return state('orange','Add supplier document','docs');
    const pendingDecision=receiptCases.some(item=>!item.decision?.supplierDeliveryDecision);
    if(pendingDecision)return state('orange','Short receipt · Check Purchase Task','receipt');
    const waiting=receiptCases.filter(item=>item.decision?.supplierDeliveryDecision==='WAIT').reduce((sum,item)=>sum+item.quantity,0);
    if(waiting)return state('blue',qtyDigits(waiting)+' CTN still expected','receipt');
    if(payment.status==='PARTLY_PAID')return state('blue','Partially paid','payment');
    if(handoff.submitted&&requestSettlement(row).balance!==0){
      const label=handoff.stage==='PROCESSING'?'Payment processing':handoff.stage==='SUBMITTED'?'Awaiting Finance':'Finance reviewing';
      return state('blue',label,'payment');
    }
    if(row.finance?.paidCents>0){
      if(!docs.current)return state('blue','Paid · Awaiting GRN','receipt');
      if(!docs.pi)return state('blue','Paid · Awaiting Invoice review','docs');
      return state('blue','Paid · Awaiting reconciliation','payment');
    }
    if(requestQuote(row).availableCents>0&&nativePaymentEnabled(row))return state('orange','Ready to request payment','payment');
    return state('blue','Awaiting payment review','payment');
  }

  function mobilePoDate(value){
    return value&&Number.isFinite(Date.parse(value))
      ?new Intl.DateTimeFormat('en-MY',{day:'numeric',month:'short',year:'2-digit',timeZone:'Asia/Kuala_Lumpur'}).format(new Date(value))
      :'—';
  }

  function mobilePoCustomers(row){
    const ids=[...new Set((row.customerIds||row.customers?.map(item=>item.id)||[row.customerId]).filter(Boolean))];
    return ids.map(id=>{
      const customer=data.customers.find(item=>item.id===id);
      const name=customer?.shortName||customer?.name||row.customers?.find(item=>item.id===id)?.name||id;
      const dates=[...new Set((row.shipmentDates||[]).filter(item=>item.customerId===id&&item.date&&Number.isFinite(Date.parse(item.date))).map(item=>item.date))].sort();
      return {name,dates};
    });
  }

  function mobilePoProofRow(row,proofs,desktop=false){
    const unread=(row.paymentHandoff?.unreadCount||0)>0;
    if(!proofs.length&&!unread)return '';
    const id=esc(row.id);
    const payments=new Map();
    for(const {payment,file} of proofs){
      if(!payments.has(payment.id))payments.set(payment.id,{payment,files:[]});
      payments.get(payment.id).files.push(file);
    }
    const lines=Array.from(payments.values(),({payment,files})=>{
      const controls=files.map((file,i)=>window.privatePurchasePdf.control(row,file,payment.id,files.length===1?'↓ Download':'↓ Download '+(i+1))).join('');
      return '<div class="mobile-po-proof transfer-proof"><time>'+esc(mobilePoDate(payment.at))+'</time><strong>MYR '+esc(paymentMoney(payment.cents))+'</strong><div>'+controls+'</div></div>';
    });
    if(unread)lines.push('<div class="mobile-po-proof"><button class="btn" data-mobile-po-open="'+id+'" data-mobile-po-section="payment">View update</button></div>');
    return desktop?lines.map(content=>'<tr class="desktop-po-proof"><td colspan="7">'+content+'</td></tr>').join(''):lines.join('');
  }

  function renderPoLedger(records,search,filters,mobile=false) {
    const needle=mobilePoSearch.trim().toLowerCase();
    const today=new Intl.DateTimeFormat("en-CA",{dateStyle:"short",timeZone:"Asia/Kuala_Lumpur"}).format(new Date());
    const actionNames={request:"Request payment",docs:"Supplier documents",receipt:"Review receipt",credit:"View CN",po:"Review P.O."};
    const groups=records.map(({row,state})=>{
      const id=esc(row.id),searchKey=desktopPoSearchKey(row);
      const status=state;
      const section={review:"payment",invoice:"receipt",audit:"po"}[status.action]||status.action;
      const shortage=mobile&&status.action==='receipt'&&window.poTaskLanes.shortReceiptStatus(row,false);
      const shortButton=(content,css)=>'<button type="button" class="'+css+'" data-mobile-po-shortage="'+id+'">'+content+'</button>';
      const detail=(key,content,css)=>'<button type="button" class="'+css+'" data-mobile-po-open="'+id+'" data-mobile-po-section="'+esc(key)+'">'+content+'</button>';
      const control=(entry,label)=>{
        const css="po-lane-link";
        if(entry.type==="PO"&&restoredPurchasePdf(row)&&entry.file?.fileId===restoredPurchasePdf(row).fileId){
          return '<button type="button" class="'+css+'" data-lane-pdf="'+esc(entry.file.fileId)+'" data-lane-order="'+id+'">'+label+'</button><small role="status"></small>';
        }
        if(entry.type==="PO")return (entry.file||revisedPdf(row))&&row.taskIds?.[0]?'<button type="button" class="'+css+'" data-po-view="'+esc(row.taskIds[0])+'">'+label+'</button>':detail("po",label,css);
        if(entry.type==="AUDIT")return '<button type="button" class="'+css+'" data-po-history="'+id+'">'+label+'</button>';
        if(entry.file){
          const editable=['INV','GRN'].includes(entry.type)&&!entry.file.paymentBasisLocked&&(entry.type!=='INV'||!row.supplierPacketEditBlocker)&&!row.supplierAccount?.closed&&!row.invoiceChecked&&!['PROCESSING','UNKNOWN'].includes(row.procurementHandoff?.stage)&&!row.documentIssues?.some(issue=>issue.fileId===entry.file.fileId&&issue.status!=='RESOLVED');
          const edit=editable?'<button type="button" class="po-lane-link" aria-label="Edit '+esc(entry.type==='INV'?'Final Invoice':'GRN')+'" data-po-edit-document="'+esc(entry.file.fileId)+'" data-po-edit-order="'+id+'">✎</button>':'';
          return edit+'<button type="button" class="'+css+'" data-lane-pdf="'+esc(entry.file.fileId)+'" data-lane-order="'+id+ '">'+label+'</button><small role="status"></small>'; }
        const key={DO:"receipt",GRN:"receipt",CN:"credit",PAYMENT:"payment",REQUEST:"payment"}[entry.type]||"docs";
        return detail(key,label,css);
      };
      const customerList=mobilePoCustomers(row).map(({name,dates})=>'<div><strong>'+esc(name)+'</strong>'+
        (dates.length?'<small>ETD '+esc(dates.map(window.poTaskLanes.dayLabel).join(" · "))+'</small>':"")+'</div>').join("");
      const request=!row.procurementHandoff?.submitted&&requestQuote(row).availableCents>0&&nativePaymentEnabled(row)&&
        status.label==="Ready to request payment";
      const facts=window.poTaskLanes.deskFacts(row);
      const update=purchaseRequestEditable(row)&&nativePaymentEnabled(row)?'<button type="button" data-po-request-edit="'+id+'">Update request</button>':'';
      const adjust=!facts.locked&&row.taskIds?.length?'<button type="button" data-wb-adjust="'+id+'">Edit P.O.</button>':'';
      const action=row.procurementHandoff?.stage==='RETURNED'?'<button class="po-lane-action" data-supplier-packet="'+id+'">Correct &amp; Resubmit</button>':status.action==='update'?update:mobile&&facts.mismatch?adjust:shortage?shortButton("Review receipt","po-lane-action"):
        mobile&&status.label==="Awaiting Finance"&&row.procurementHandoff?.submitted?'<button type="button" class="po-lane-action" data-po-request="'+id+'">View request</button>':request?'<button class="po-lane-action" type="button" data-po-request="'+id+'">Request payment</button>':
        actionNames[section]&&status.tone!=="green"&&status.action!=="audit"?detail(section,actionNames[section],"po-lane-action"):"";
      const render=mobile?window.poTaskLanes.renderMobile:window.poTaskLanes.render;
      const customerText=mobilePoCustomers(row).map(({name,dates})=>[name,dates.length?'ETD '+dates.map(mobilePoDate).join(' · '):''].filter(Boolean).join(' · ')).join(' · ');
      const orderNumber=esc(row.number)+(poFileProblem(row)?purchasePoReissueMark():"");
      return render(row,{role:"PURCHASE",status,adjust,update,editable:!row.invoiceChecked&&!row.supplierAccount?.closed,searchKey,hidden:!searchKey.includes(needle),control,action,
        customers:mobile?esc(customerText||row.customerName||''):customerList||'<strong>'+esc(row.customerName||"—")+'</strong>',
        orderLink:revisedPdf(row)?'<button type="button" class="po-lane-order" data-po-view="'+esc(row.taskIds[0])+'">'+orderNumber+'</button>':shortage?shortButton(orderNumber,"po-lane-order"):detail("docs",orderNumber,"po-lane-order"),
        extraRecords:mobile?mobilePoProofRow(row,[]):''});
    }).join("");
    const tools=mobile?'<div class="po-mobile-filters-bar">'+search+'<details><summary>Filter</summary><div class="mobile-po-filters">'+filters+'</div></details></div>':
      '<div class="wb-toolbar">'+search+'<div class="mobile-po-filters">'+filters+'</div></div>';
    return '<div class="heading"><h1>Purchase Orders</h1></div><section class="mobile-po-ledger '+(mobile?'po-mobile-list':'desktop-po-ledger po-lane-list')+'">'+tools+(mobile?'':window.poTaskLanes.deskHead(false))+
      (poLoadError?'<p class="error" role="alert">'+esc(poLoadError)+'</p><button class="btn" id="retryPurchaseOrders">Retry</button>':"") + groups+
      '<p class="mobile-po-empty"'+(!poData||records.some(({row})=>desktopPoSearchKey(row).includes(needle))?' hidden':'')+'>No matching purchase orders</p></section>';
  }

  function desktopPoSearchKey(row) {
    return [row.number,row.supplierName,row.supplierShortName,row.customerName,
      ...mobilePoCustomers(row).map(item=>item.name),...(row.documents||[]).map(file=>file.number)].join(' ').toLowerCase();
  }

  function isArchivedPurchase(row){return row.state==='HISTORY'&&row.cancelled!==true;}
  function mobilePoLedger(){
    const records=(poData?.orders||[]).filter(row=>mobilePoFilter==='ARCHIVED'?isArchivedPurchase(row):row.state!=='HISTORY'||mobilePoFilter==='UPDATES'&&row.paymentHandoff?.unreadCount>0);
    const ranked=records.map(row=>({row,state:window.poTaskLanes.taskStatus(row,'PURCHASE',mobilePurchaseStatus(row),new Date().toISOString().slice(0,10))}))
      .sort((a,b)=>['red','orange','blue','green'].indexOf(a.state.tone)-['red','orange','blue','green'].indexOf(b.state.tone));
    const groups=[['ALL','Active'],['ACTION','My actions'],['WAIT','Waiting'],['FOLLOWUP','Payment follow-up'],['UPDATES','Payment updates'],['ARCHIVED','Archived']];
    const filters=groups.map(([value,label])=>'<button type="button" data-mobile-po-filter="'+value+'" aria-pressed="'+(mobilePoFilter===value)+'">'+label+'</button>').join('');
    const search='<input type="search" id="mobilePoSearch" value="'+esc(mobilePoSearch)+'" placeholder="P.O., supplier or customer" aria-label="Find purchase orders">';
    const rows=ranked.filter(({row,state})=>['ALL','ARCHIVED'].includes(mobilePoFilter)||(mobilePoFilter==='ACTION'?state.owner==='Purchase'&&state.tone!=='green':mobilePoFilter==='WAIT'?state.owner!=='Purchase'&&state.tone!=='green':mobilePoFilter==='FOLLOWUP'?row.procurementHandoff?.submission?.at&&!row.procurementHandoff.legacyReviewed&&row.procurementHandoff.stage!=='WITHDRAWN':row.paymentHandoff?.unreadCount>0));
    return renderPoLedger(rows,search,filters,!desktopWorkspace.matches);
  }


    function openArchivedPoA4(id,preferCurrent=false){
      const row=poData?.orders.find(item=>item.id===id&&item.company==='NCT'&&item.archivedOriginalAvailable===true);
      if(company!=='NCT'||!row)return;
      const details='<button type="button" class="btn" data-archive-current-po="'+esc(id)+'">P.O. details</button>';
      const file=shareablePurchasePdf(row),taskId=row.taskIds?.[0]||row.cancelledTaskIds?.[0];
      if(preferCurrent&&file&&taskId){
        formDialog('Review P.O.',row.number,'<section id="archivedOriginalPreview" aria-live="polite">Opening current P.O.</section>',
          details+'<button type="button" class="btn" data-archived-original="'+esc(id)+'">Historical originals</button>','po');
        const preview=modal.querySelector('#archivedOriginalPreview');
        return showStoredPurchasePdf(preview,taskId,{id,number:row.number,version:row.version,fileId:file.fileId})
          .catch(()=>{if(preview?.isConnected&&modal.open&&company==='NCT')preview.textContent='Current P.O. PDF unavailable.';});
      }
      if(preferCurrent&&(file||revisedPdf(row)))return mobilePoDetail(id,'po');
      formDialog('Original archived P.O.',row.number,'<section id="archivedOriginalPreview" aria-live="polite">Loading original versions.</section>',details,'po');
      const host=modal.querySelector('#archivedOriginalPreview'),current=()=>host?.isConnected&&modal.open&&company==='NCT';
      void (async()=>{
        try{
          const list=await readOperation('ARCHIVED_PO_REQUEST',{poId:id});
          if(!current())return;
          if(list.mode!=='ARCHIVED_LIST'||list.company!=='NCT'||list.id!==id||list.number!==row.number||
             !Array.isArray(list.versions)||!list.versions.length)throw Error('Unavailable');
          const options=document.createElement('select'),button=document.createElement('button'),preview=document.createElement('div');
          options.setAttribute('aria-label','Historical version');
          for(const v of list.versions){
            if(!Number.isSafeInteger(v.version)||!Number.isSafeInteger(v.amountCents)||!Number.isSafeInteger(v.quantity)||typeof v.date!=='string')throw Error('Unavailable');
            const option=document.createElement('option');option.value=String(v.version);
            option.textContent=v.date+' · '+v.quantity+' CTN · MYR '+(v.amountCents/100).toFixed(2)+' · Historical version '+(v.version+1);options.append(option);
          }
          button.type='button';button.className='btn';button.textContent='View original PDF';host.replaceChildren(options,button,preview);
          const view=async()=>{
            if(!current()||button.disabled)return;
            button.disabled=true;options.disabled=true;preview.textContent='Opening original PDF.';
            try{
              const version=Number(options.value),copy=await readOperation('ARCHIVED_PO_REQUEST',{poId:id,version}),pdf=copy?.pdf;
              if(!current())return;
              if(copy?.mode!=='ARCHIVED_ORIGINAL'||copy.company!=='NCT'||copy.id!==id||copy.number!==row.number||
                 copy.version!==version||pdf?.contentType!=='application/pdf'||typeof pdf.base64!=='string'||pdf.base64.length>4194304)throw Error('Unavailable');
              const bytes=Uint8Array.from(atob(pdf.base64),char=>char.charCodeAt(0));
              clearPoPreview();poPreviewUrl=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
              const link=document.createElement('a');link.href=poPreviewUrl;link.target='_blank';link.rel='noopener';link.textContent='Open historical original PDF';
              const sheet=document.createElement('div');sheet.innerHTML=purchasePdfSheet();preview.replaceChildren(link,sheet);
              await mobilePurchaseIssuePreview(sheet.querySelector('.issue-po-mobile'),bytes,null);
            }catch{if(current())preview.textContent='Original archived P.O. unavailable.';}
            finally{options.disabled=false;button.disabled=false;}
          };
          options.hidden=list.versions.length===1;
          options.onchange=view;
          button.onclick=view;
          await view();
        }catch{if(current())host.textContent='Original archived P.O. unavailable.';}
      })();
      return;
    }

  function mobilePoDetail(id,selected){
    if(['docs','credit','invoice'].includes(selected))return purchaseOrderDialog(id,'docs');
    const row=poData?.orders.find(item=>item.id===id);
    if(!row||!onMobilePo())return;
    const state=mobilePurchaseStatus(row),handoff=row.procurementHandoff||{},workflow=row.docsWorkflow||{};
    const quote=requestQuote(row),finance=row.finance||{};
    const open=row.state!=='HISTORY'&&!row.supplierAccount?.closed;
    const action=(attr,label,type='')=>'<button type="button" class="btn" '+attr+'="'+esc(row.id)+'"'+(type?' data-po-doc-type="'+esc(type)+'"':'')+'>'+esc(label)+'</button>';
    const amount=cents=>Number.isSafeInteger(cents)?'MYR '+paymentMoney(cents):'—';
    const summary=pairs=>'<dl>'+pairs.map(([label,value])=>'<dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd>').join('')+'</dl>';
    const files=(types,onlyCurrent=false)=>(onlyCurrent?purchaseCurrentDocuments(row):row.documents||[])
      .filter(file=>types.includes(file.type)&&file.linked&&!file.superseded&&file.fileId)
      .map(file=>purchaseFileRecord(row,file)+(Number.isSafeInteger(file.declaredCents)?'<small>Declared '+esc(amount(file.declaredCents))+'</small>':'')).join('');
    const receipt=(row.receiptLines||[]).filter(line=>line.hasReceipt&&Number.isSafeInteger(line.accepted)&&Number.isSafeInteger(line.planned));
    const exceptions=mobileReceiptCases(row);
    const receiptInfo=receipt.map(line=>{
      const task=data.tasks.find(item=>item.id===line.taskId),item=exceptions.find(issue=>issue.taskId===line.taskId);
      const status={STOP:'No further delivery',WAIT:'Waiting for remaining delivery'}[item?.decision?.supplierDeliveryDecision];
      return '<div class="mobile-po-receipt"><strong>'+esc(task?.name||'Warehouse receipt')+'</strong><p>'+qtyDigits(line.accepted)+' of '+qtyDigits(line.planned)+' CTN received</p>'
        +(status?'<small>Purchase Task · '+esc(status)+'</small>':'')+
        (open&&item?'<button type="button" class="btn" data-quantity-case="'+esc(item.id)+'">Review short receipt</button>':'')+'</div>';
    }).join('');
    const caseOnly=exceptions.filter(item=>!receipt.some(line=>line.taskId===item.taskId));
    const caseDetails=receiptInfo+caseOnly.map(item=>'<div class="mobile-po-receipt"><strong>'+esc(item.name||item.barcode||'Receiving shortfall')+'</strong>'+
      '<p>'+qtyDigits(item.quantity)+' CTN short</p>'+(open&&data.tasks.some(task=>task.quantityCases?.some(entry=>entry.id===item.id))?
        '<button type="button" class="btn" data-quantity-case="'+esc(item.id)+'">Review short receipt</button>':'')+'</div>').join('');
    const proofFiles=purchaseProofFiles(row);
    const paymentRows=[['Paid',amount(finance.paidCents)]];
    if(handoff.submission?.paymentRequest)paymentRows.unshift(['Requested',amount(handoff.submission.paymentRequest.requestedCents)]);
    if(row.dueDate)paymentRows.push(['Payment due',mobilePoDate(row.dueDate)]);
    const request=handoff.submitted?action('data-po-request','View request')+(purchaseRequestEditable(row)&&nativePaymentEnabled(row)?action('data-po-request-edit','Editable'):'')
      :open&&quote.availableCents>0&&nativePaymentEnabled(row)?action('data-po-request','Request Payment'):'';
    const proofs=proofFiles.map(({payment,file})=>'<div class="mobile-po-transfer"><div><strong>'+esc(amount(payment.cents))+'</strong><small>'+esc(mobilePoDate(payment.at))+'</small></div>'
      +'<div>'+window.privatePurchasePdf.control(row,file,payment.id,'↓ Download')+'</div></div>').join('');
    const notices=(row.paymentHandoff?.notices||[]).map(notice=>finance.payments?.find(payment=>payment.id===notice.paymentId))
      .filter(Boolean).map(payment=>paymentNotice(row,payment)).join('');
    const currentDocs=purchaseCurrentDocuments(row);
    const invoiceDocs=currentDocs.filter(file=>file.type==='INV');
    const discountDocs=currentDocs.filter(file=>file.type==='REBATE');
    const docTotal=docs=>docs.every(file=>Number.isSafeInteger(file.declaredCents)&&file.declaredCents>=0)
      ?docs.reduce((total,file)=>total+file.declaredCents,0):null;
    const invoiceTotal=invoiceDocs.length?docTotal(invoiceDocs):null,discountTotal=docTotal(discountDocs);
    const netDue=Number.isSafeInteger(invoiceTotal)&&Number.isSafeInteger(discountTotal)&&discountTotal<=invoiceTotal
      ?amount(invoiceTotal-discountTotal):'—';
    const uploadRow=(type,label,types,total='')=>'<div class="po-supplier-doc-row"><div><strong>'+label+'</strong>'+
      (total?'<b>'+esc(total)+'</b>':'')+'</div><div class="po-supplier-doc-actions">'+files(types,true)+
      (open?action('data-po-upload','Upload PDF',type):'')+'</div></div>';
    const taskId=row.taskIds?.[0];
    const reissue=purchasePoNeedsReissue(row);
    const orderHeader='<div class="po-overview-order"><div><strong>P.O. '+esc(row.number)+'</strong>'+
      (Number.isFinite(row.amount)?'<small>MYR '+num(row.amount)+'</small>':'')+'</div>'+
      (taskId?'<div><button type="button" class="btn" data-po-view="'+esc(taskId)+'">'+(reissue?'Review for reissue':'View P.O.')+'</button>'+
        (isPurchaseOrderLocked(row)?'':' <button type="button" class="btn" data-manage-po="'+esc(taskId)+'">Manage P.O.</button>')+'</div>':'')+'</div>';
    const sections=[
      ['docs','Supplier documents',purchaseDocumentIssues(row,'PI')+purchaseDocumentIssues(row,'INV')
        +(handoff.stage==='RETURNED'?'<p class="mobile-po-warning">'+esc(handoff.bankClear?.reason||'Review the Finance return reason before submitting again.')+'</p>':'')
        +'<div class="po-doc-group">'+uploadRow('PI','Proforma Invoice / Sales Order',['PI','SO'])+'</div>'
        +'<div class="po-doc-group po-final-docs">'+uploadRow('INV','Final Invoice',['INV'],invoiceDocs.length?amount(invoiceTotal):'')
        +uploadRow('REBATE','Sales Disc.',['REBATE'],discountDocs.length?'− '+amount(discountTotal):'')
        +'<div class="po-doc-net"><strong>Amount due before payments</strong><b>'+esc(netDue)+'</b></div></div>'],
      ['receipt','Warehouse receipt &amp; GRN',(workflow.discrepancy?'<p class="mobile-po-warning">GRN and Purchase Invoice differ</p>':'')+(caseDetails||'<p>Awaiting warehouse receipt</p>')
        +files(['GRN'])+(open&&workflow.receipt?action('data-po-upload','Upload GRN', 'GRN'):'')+action('data-po-docs','Purchase Invoice','INVOICE')],
      ['payment','Payment',summary(paymentRows)+request+proofs+notices],
      ['customers','Customers &amp; ETD',summary(mobilePoCustomers(row).map(item=>[item.name,item.dates.map(mobilePoDate).join(' · ')||'—']))],
      ['po','P.O. file and history',purchasePoFileSections(row)+(company==='NCT'&&row.archivedOriginalAvailable===true?action('data-archived-original','Historical originals'):'')+(open?action('data-po-term','Payment terms'):'')+action('data-po-history','History')]
    ];
    if(workflow.overpaymentCents>0||row.cnRequirements?.length||exceptions.some(item=>item.decision?.supplierDeliveryDecision==='STOP')||files(['CN'],true)){
      sections.push(['credit','Supplier CN',(state.open==='credit'?'<p class="mobile-po-warning">'+esc(state.label)+'</p>':'')+receiptInfo
        +summary([['Overpaid',amount(workflow.overpaymentCents)],['CN verified',amount(workflow.creditCoverage)]])+files(['CN'],true)
        +(workflow.overpaymentCents>0&&workflow.creditCoverage>=workflow.overpaymentCents?'':'<small>Purchase obtains the supplier CN. Finance uploads and verifies it.</small>')]);
    }
    const key=selected||state.open||'docs';
    const content=sections.map(([section,label,body])=>'<details name="purchase-mobile-po-details"'+(section===key?' open':'')+'><summary>'+label+'</summary><div>'+body+'</div></details>').join('');
    dialogContext={kind:'purchaseOrder',poId:row.id,version:row.version,action:'MOBILE_OVERVIEW'};
    return formDialog(row.supplierName||row.supplierShortName||'Purchase Order',row.number,'<div class="mobile-po-details">'+orderHeader+content+'</div>','','po');
  }

  let paymentFilter='ALL';
  function requestSettlement(row){
    const request=row.procurementHandoff?.submission?.paymentRequest;
    if(!request||!Number.isSafeInteger(row.finance?.paidCents))return {request,paid:null,credit:null,balance:null};
    const paid=Math.max(0,row.finance.paidCents-request.paidCents),credit=Math.max(0,(row.finance.creditAppliedCents||0)-(request.creditAppliedCents||0));
    return {request,paid,credit,balance:Math.max(0,request.requestedCents-paid-credit)};
  }
  function followupState(row){
    const h=row.procurementHandoff,p=row.paymentHandoff||{},settled=requestSettlement(row);
    if((row.documentIssues||[]).some(i=>i.status==='OPEN')||h.stale||p.reviewStale||['RETURNED','RETURN_REQUESTED','UNKNOWN'].includes(h.stage))return {key:'ACTION',label:'Problem',tone:'problem'};
    if(h.stage==='PROCESSING')return {key:'PROGRESS',label:'Payment Processing',tone:'pending'};
    if(settled.balance===0&&settled.paid+settled.credit>0)return {key:'DONE',label:settled.credit>0?'Request Settled':'Request Paid',tone:'complete'};
    if(settled.balance>0&&settled.paid+settled.credit>0)return {key:'PROGRESS',label:'Partially Paid',tone:'pending'};
    if(h.stage==='SUBMITTED')return {key:'REVIEW',label:'Waiting for Acc. response',tone:'waiting'};
    return {key:'PROGRESS',label:'Reviewing Docs',tone:'waiting'};
  }
  function requestAge(value){
    const stamp=Date.parse(value),now=Date.now();if(!Number.isFinite(stamp))return 'Time unavailable';
    const day=n=>Math.floor((n+8*3600000)/86400000),days=day(now)-day(stamp);
    return days===0?'Today':days===1?'Yesterday':days>1?days+' Days ago':'Scheduled time';
  }
  function accountEvents(row){const audit=(row.history||[]).filter(event=>event.result==='SAVED'&&String(event.action).startsWith('ACCOUNT_')),credits=(row.creditTransfers||[]).map(entry=>({id:entry.id,action:'SUPPLIER_CREDIT_APPLIED',result:'SAVED',time:entry.at,actor:entry.by,message:entry.reason,changes:{before:0,after:entry.cents/100}}));return [...audit,...credits].sort((a,b)=>String(b.time).localeCompare(String(a.time)));}
  function accountHistory(id){const row=poData?.orders.find(row=>row.id===id);if(!row)return;formDialog('Finance History',row.number,'<div id="poHistoryEntries"></div>','','po-history',row.supplierName);drawPurchaseHistory({...row,history:[...accountEvents(row),...(row.history||[]).filter(event=>event.result==='SAVED'&&event.action==='PAYMENT_CHASE_CHANGED')]});}
  const chaseReasons=['Urgent shipment','Payment due','Supplier reminder','Other'];
  function followupChase(id){
    const row=poData?.orders.find(row=>row.id===id);if(!row||followupState(row).tone!=='waiting')return;
    dialogContext={kind:'purchaseOrder',poId:id,version:row.version,action:'CHASE'};
    const last=(row.history||[]).filter(e=>e.action==='PAYMENT_CHASE_CHANGED'&&e.result==='SAVED'&&e.changes?.after?.chasePayment===true).sort((a,b)=>String(b.time).localeCompare(String(a.time)))[0];
    return formDialog('Chase Payment',row.number,row.chasePayment?'<p>Reminder sent</p><p>'+esc(last?.message||'Reason not recorded')+'</p><small>'+esc(last?last.actor+' · '+shortTime(last.time):'')+'</small>':'<p>Ask Account to expedite payment.<br>Ask Finance to prioritize payment.</p><label class="field">Reason<select id="pfChaseReason">'+chaseReasons.map(reason=>'<option value="'+esc(reason)+'">'+esc(reason)+'</option>').join('')+'</select></label>',row.chasePayment?'':'<button class="btn primary" id="sendPaymentChase">Chase Payment</button>','po-term',row.supplierName);
  }
  function followupStatusCell(row,state){
    const passive=state.tone==='waiting',tag=passive?'span':'button';
    const label=state.key==='DONE'?purchaseComplete(state.label)+' <span class="pf-completion-arrow" aria-hidden="true">›</span>':esc(state.label);
    const status='<'+tag+' class="pf-status '+state.tone+'" data-status="'+esc(state.label)+'"'+(passive?'':' data-po-request="'+esc(row.id)+'"')+'>'+(state.tone==='problem'?'<span aria-hidden="true">⚠</span> ':'')+label+'</'+tag+'>';
    return status+(purchaseRequestEditable(row)&&nativePaymentEnabled(row)?'<button class="pf-editable" data-po-request-edit="'+esc(row.id)+'">Editable</button>':'');
  }
  function payments(){
    const submitted=(poData?.orders||[]).filter(row=>row.procurementHandoff?.submission?.at&&!row.procurementHandoff.legacyReviewed&&row.procurementHandoff.stage!=='WITHDRAWN');
    const matches=(row,key)=>key==='UPDATES'?row.paymentHandoff?.unreadCount>0:followupState(row).key===key,rows=submitted.filter(row=>paymentFilter==='ALL'||matches(row,paymentFilter));
    const cards=[['REVIEW','Awaiting Review','待财务接手','pending'],['ACTION','Action Required','需采购处理','problem'],['PROGRESS','In Progress','财务处理中','pending'],['UPDATES','Payment Updates','待确认付款通知','complete']];
    const download='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6v8h5L12 20 4 11h5Z"/></svg>';
    return '<div class="heading payment-heading"><div><h1>Payment Follow-up 付款跟进</h1><span class="muted">'+(company==='NCT'?'North Cape Trading Sdn. Bhd.':'Global HR')+'</span></div></div><div class="pf-priorities">'+cards.map(([key,en,zh,tone])=>{const count=submitted.filter(row=>matches(row,key)).length;return '<button class="pf-priority '+(count?tone:'zero')+'" data-payment-filter="'+key+'" aria-pressed="'+(paymentFilter===key)+'"><span>'+en+'</span><b>'+(poData?count:'—')+'</b></button>';}).join('')+'</div><section class="panel po-workspace payment-workspace"><div class="ledger-toolbar"><button class="btn" data-payment-filter="ALL">All Requests</button><input id="ledgerSearch" placeholder="P.O. / Supplier / Customer" aria-label="Search payment requests"><span class="ledger-count">'+(poData?rows.length:'—')+' request'+(rows.length===1?'':'s')+'</span></div>'+(poLoadError?'<p class="error">'+esc(poLoadError)+'</p>':'')+'<div class="tablewrap"><table class="po-ledger"><colgroup>'+[11,24,19,17,20,9].map(w=>'<col style="width:'+w+'%">').join('')+'</colgroup><thead><tr>'+['Requested','P.O. &amp; Supplier','Purchase For','Amount MYR','Status','Pay Slip'].map(label=>'<th>'+(label==='Pay Slip'?'<span class="pf-slip-heading">'+label+'</span>':label)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>{
      const {request,paid,credit,balance}=requestSettlement(row),state=followupState(row),proofs=(row.finance?.payments||[]).filter(payment=>payment.confirmed===true&&payment.direction!=='REFUND').flatMap(payment=>(payment.proofs||[payment.proof]).filter(proof=>proof?.linked&&proof.fileId&&!payment.deletedProofs?.some(d=>d.fileId===proof.fileId)).map(proof=>({...payment,proof}))),at=row.procurementHandoff.submission.at;
      return '<tr data-ledger-search="'+esc([row.number,row.customerName,row.supplierName].join(' ').toLowerCase())+'"><td class="po-created">'+(row.state==='HISTORY'||row.supplierAccount?.closed?'':'<b>'+esc(requestAge(at))+'</b>')+'<small>'+esc(shortTime(at))+'</small><small>by '+esc(row.procurementHandoff.submission.by||'—')+'</small></td><td><button class="po-number-link" data-po-request="'+esc(row.id)+'">'+esc(row.number)+'</button><small>'+esc(row.supplierName)+'</small></td><td>'+purchaseFor(row)+'</td><td class="pf-amount"><b>'+paymentMoney(request?.requestedCents)+'</b>'+(request?.cnCents?'<small>CN − '+paymentMoney(request.cnCents)+'</small>':'')+(paid>0?'<small>Paid '+paymentMoney(paid)+'</small>':'')+(credit>0?'<small>Credit '+paymentMoney(credit)+'</small>':'')+'<small>Balance '+(state.key==='ACTION'?'Needs review':paymentMoney(balance))+'</small></td><td>'+followupStatusCell(row,state)+documentIssueNote(row)+'</td><td><span class="pf-slip-wrap">'+(proofs.length===1?'<button type="button" class="po-icon-button pf-slip available" data-payment-proof="'+esc(row.id)+'" aria-label="View payment slip '+esc(row.number)+'">'+download+'</button>':'<button class="po-icon-button pf-slip '+(proofs.length?'available':'missing')+'" data-payment-proof="'+esc(row.id)+'" aria-label="'+(proofs.length?'View payment slips ':'Payment slip not uploaded ')+esc(row.number)+'" '+(proofs.length?'':'disabled')+'>'+download+'</button>')+(row.paymentHandoff?.unreadCount?'<button class="pf-slip-notice" data-payment-proof="'+esc(row.id)+'" aria-label="Unread payment notification 未读付款通知"></button>':'')+'</span>'+(proofs.length>1?'<small>'+proofs.length+' files</small>':'')+'</td></tr>';
    }).join('')+(rows.length?'<tr id="paymentSearchEmpty" hidden><td colspan="6" class="empty" role="status">No matching requests 没有匹配的付款申请</td></tr>':'<tr><td colspan="6" class="empty">'+(!poData?'Loading requests…':'No submitted requests in this view.')+'</td></tr>')+'</tbody></table></div><div class="directory-footer"><span>Amounts and payment status refer to this request · 本次申请金额与付款状态</span><span>MYR</span></div></section>';
  }
  function paymentNotice(row,payment){const notice=row.paymentHandoff?.notices?.find(notice=>notice.paymentId===payment.id);return !notice?'':notice.acknowledgement?'<small>Received · '+esc(notice.acknowledgement.by)+' · '+esc(shortTime(notice.acknowledgement.at))+'</small>':'<button class="btn" data-payment-ack="'+esc(payment.id)+'" data-payment-po="'+esc(row.id)+'">Payment notice received</button>';}
  function paymentProofs(id){const row=poData?.orders.find(row=>row.id===id);if(!row)return;formDialog('Payment Proof',row.number,(row.finance?.payments||[]).filter(payment=>payment.confirmed===true).map(payment=>'<section class="po-doc-section"><h3>'+esc(payment.reference)+' · MYR '+paymentMoney(payment.cents)+'</h3><small>'+esc(shortTime(payment.at))+' · by '+esc(payment.by)+'</small>'+((payment.proofs||[payment.proof]).filter(proof=>proof?.fileId&&!payment.deletedProofs?.some(d=>d.fileId===proof.fileId)).map(proof=>'<div class="po-file-row">'+window.privatePurchasePdf.control(row,proof,payment.id)+'</div>').join('')||'<small>Awaiting replacement file</small>')+paymentNotice(row,payment)+'</section>').join('')||'<p class="muted">No payment proof uploaded</p>','','po',row.supplierName);}

  function fitItemNames(rows=document.querySelectorAll('#taskRows tr')){
    const names=[...rows].flatMap(row=>[...row.querySelectorAll('.itemname')]);
    const measures=names.map(el=>{
      const style=getComputedStyle(el);
      return {el,width:el.clientWidth,regular:'400 '+style.fontSize+' '+style.fontFamily,bold:'700 '+style.fontSize+' '+style.fontFamily};
    });
    const ctx=document.createElement('canvas').getContext('2d');
    if(!ctx)return;
    for(const {el,width,regular,bold} of measures){
      const {name,packing}=el.dataset;
      if(!name||!packing||!width)continue;
      const full=name+' · '+packing,widths=[];
      let font='';
      for(let i=0;i<full.length;i++){
        const next=i<name.length?bold:regular;
        if(next!==font){ctx.font=next;font=next;}
        widths.push(ctx.measureText(full[i]).width);
      }
      let firstEnd=full.length,sum=0;
      for(let i=0;i<widths.length;i++)if((sum+=widths[i])>width){
        const space=full.lastIndexOf(' ',i);
        firstEnd=space>0?space:i;
        break;
      }
      let lastEnd=full.length;
      if(firstEnd<full.length){
        ctx.font=regular;
        const dots=ctx.measureText('…').width;
        sum=0;
        for(let i=firstEnd;i<widths.length;i++)if((sum+=widths[i])+dots>width/2){lastEnd=i;break;}
      }
      const part=(a,b)=>{
        const split=Math.max(a,Math.min(b,name.length));
        return esc(full.slice(a,split))+'<span class="packing">'+esc(full.slice(split,b))+'</span>';
      };
      el.innerHTML=part(0,firstEnd)+(firstEnd<full.length?'<br>'+part(firstEnd,lastEnd)+(lastEnd<full.length?'…':''):'');
    }
  }
  function renderTaskSignals(){if(!data)return;
    window.masterTaskSignals?.mount(document.querySelector('#taskSignals'),'PURCHASE',{tasks:data.tasks,orders:poData?.orders||[]},dashboardEntryAction=entry=>{if(savePending){showStatus(saveDiagnostic(savePending,'The current save is being confirmed. 正在核对当前保存结果。'),true);return;}
      if(costRetry||modal.open){showStatus('Finish the open task first. 请先处理当前打开的任务。',true);return;}
      if(drafts.size||sequenceDraft){showStatus(drafts.size?'Your cost edits are still unsaved. 成本修改尚未保存。':'Your row order is still unsaved. 行顺序尚未保存。',true);return;}
      if(entry.action==='payment-proof'){paymentProofs(entry.id);return;}const task=data.tasks.find(row=>row.id===entry.id);if(!task)return;if(entry.action==='allocate'){activeCustomer=task.customerId;customerId='';view='active';query='';supplierFilter='';stageFilter='';allocationFilter=false;render();showStatus('请从对应客户任务的 ALLOC 继续分配。');return;}customerId=task.customerId;view='room';render();if(entry.action.startsWith('quantity-case:'))quantityCaseEditor(entry.action.slice(14));else if(entry.action==='shortage'){const item=task.quantityCases?.find(item=>item.status!=='RESOLVED');if(item)quantityCaseEditor(item.id);else shortageEditor(task.id);}else taskEditor(task.id);});
  }
  const findState = { scope: '', text: '', rowKey: '', status: '' };
  let stopTaskTools = null;
  let activeOrdersView = null;
  const activeRowDates = new WeakMap();
  const klCalendar = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  function utcDay(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const stamp = Date.parse(value+'T00:00:00Z');
    return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,10)===value ? stamp : null;
  }
  function taskFindBar() {
    return '<div class="purchase-find"><input type="search" aria-label="Find product by name or barcode" placeholder="Product name or barcode" autocomplete="off"><select class="mobile-task-status-filter" aria-label="Filter task status"><option value="">All statuses</option><option value="pending">To purchase</option><option value="ordered">Ordered</option><option value="complete">Completed</option><option value="problem">Receipt issue</option><option value="stock">Stock reserved</option></select><output aria-live="polite"></output>'+
      '<button type="button" data-step="-1" aria-label="Previous match" title="Previous match (Shift+Enter)">↑</button>'+
      '<button type="button" data-step="1" aria-label="Next match" title="Next match (Enter)">↓</button></div>';
  }
  function bindTaskTools(scope, restoreFocus) {
    const bar = app.querySelector('.purchase-po-actions');
    const table = app.querySelector('.active-order-table');
    const finder = app.querySelector('.purchase-find');
    if (!bar || !finder || !table) return;
    const wrapper=table.parentElement;
    const panel=wrapper.parentElement;
    const heading=app.querySelector('.compact-task-heading');
    const input = finder.querySelector('input');
    const output = finder.querySelector('output');
    const steps = finder.querySelectorAll('button');
    const status = finder.querySelector('select');
    const masthead = document.querySelector('body > .purchase-header');
    const title = document.querySelector('.master-mobile-page-heading');
    const mobileMode = 'purchase-task-tools-mobile';
    const compactMode = 'purchase-task-tools-compact';
    const byId = new Map(data.tasks.map(task=>[task.id,task]));
    const rows = [...table.tBodies[0].querySelectorAll('tr[data-id],tr[data-split-parent]')].map(row=>{
      const id = row.dataset.id || row.dataset.splitParent;
      const task = byId.get(id);
      return {row, key: JSON.stringify([id,row.dataset.splitBatch||'']), task,
        search: [task?.name,task?.barcode].join(' ').toLowerCase()};
    });
    for (const entry of rows) {
      entry.group = [entry.row];
      for (let next = entry.row.nextElementSibling; next && !next.matches('[data-id],[data-split-parent]'); next = next.nextElementSibling) {
        entry.group.push(next);
      }
      entry.status = entry.row.dataset.mobileTask || entry.group.find(row => row.dataset.mobileTask)?.dataset.mobileTask ||
        (entry.row.querySelector('.po-reference.complete') ? 'ordered' : 'pending');
    }
    function updateDates() {
      const today = utcDay(klCalendar.format(new Date()));
      for (const {row,task} of rows) {
        const cell = row.querySelector('.customer-shipment');
        if (!cell) continue;
        const schedule = task?.purchaseDeskDates;
        const dateKey = JSON.stringify([today,Array.isArray(schedule),schedule]);
        if(activeRowDates.get(cell)===dateKey)continue;
        activeRowDates.set(cell,dateKey);
        const desks = schedule?.filter(({desk,date}) => desk>0 && utcDay(date)!==null);
        cell.replaceChildren();
        cell.setAttribute('aria-label','ETD');
        if (!desks?.length) {
          cell.textContent = 'ETD: —';
          cell.title = Array.isArray(schedule) ? 'No scheduled ETD' : 'ETD unavailable';
          continue;
        }
        const labels = [];
        for (const {desk,date} of desks) {
          const line = document.createElement('span');
          line.className = 'purchase-etd-line';
          const label = 'Desk '+desk;
          line.append(desks.length>1 ? label+' · ETD: ' : 'ETD: ');
          const stamp = utcDay(date);
          if (stamp===null || today===null) line.append('—');
          else {
            const days = (stamp-today)/86400000;
            const count = document.createElement('strong');
            count.className = days<=10 ? 'etd-soon' : 'etd-later';
            count.textContent = String(Math.abs(days));
            line.append(count,(Math.abs(days)===1?' Day':' Days')+(days<0?' overdue':' left'));
          }
          labels.push(label+' · '+date);
          cell.append(line);
        }
        cell.title = labels.join(' | ');
      }
    }
    updateDates();
    // Recompute at the next Malaysian midnight if the workstation stays open.
    const msDay = 86400000;
    let dateTimer;
    function scheduleMidnight() {
      dateTimer = setTimeout(()=>{updateDates();scheduleMidnight();}, msDay-(Date.now()+8*3600000)%msDay+100);
    }
    scheduleMidnight();
    if (findState.scope!==scope) Object.assign(findState,{scope,text:'',rowKey:'',status:''});
    input.value = findState.text;
    status.value = findState.status;
    const noResults = table.parentElement.querySelector('.mobile-task-no-results')||document.createElement('p');
    noResults.className = 'mobile-task-no-results';
    noResults.setAttribute('role', 'status');
    if(!noResults.isConnected){
      noResults.textContent = 'No matching tasks.';
      noResults.hidden = true;
      table.after(noResults);
    }
    function filterMobileTasks() {
      const mobile = mobileDashboard.matches;
      const term = input.value.trim().toLowerCase();
      let visible = 0;
      for (const entry of rows) {
        const show = !mobile || (entry.search.includes(term) && (!status.value || status.value === entry.status));
        for (const row of entry.group) row.classList.toggle('purchase-task-filtered', !show);
        if (show) visible++;
      }
      noResults.hidden = !mobile || !rows.length || visible > 0;
    }
    let highlighted;
    function find(step, jump) {
      const query = input.value.trim().toLowerCase();
      const matches = query ? rows.filter(entry=>entry.search.includes(query)) : [];
      let index = matches.findIndex(entry=>entry.key===findState.rowKey);
      if (index<0) index = step<0 ? matches.length-1 : 0;
      else index = (index+step+matches.length)%matches.length;
      const match = matches[index];
      highlighted?.classList.remove('purchase-find-hit');
      highlighted = match?.row;
      highlighted?.classList.add('purchase-find-hit');
      findState.rowKey = match?.key || '';
      output.textContent = !query ? '' : match ? (index+1)+' / '+matches.length : 'No match';
      for (const button of steps) button.disabled = matches.length<2;
      if (jump && highlighted) highlighted.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    }
    input.oninput = ()=>{
      findState.text=input.value;
      findState.rowKey='';
      if(mobileDashboard.matches) filterMobileTasks();
      else find(0,true);
    };
    status.onchange = ()=>{findState.status=status.value;filterMobileTasks();};
    input.onkeydown = event=>{
      if (event.isComposing || !['Enter','ArrowUp','ArrowDown','Escape'].includes(event.key)) return;
      event.preventDefault();
      if (event.key==='Escape') {input.value='';input.oninput();return;}
      if(mobileDashboard.matches) return;
      find(event.key==='ArrowUp'||(event.key==='Enter'&&event.shiftKey)?-1:1,true);
    };
    for (const button of steps) button.onclick = ()=>find(Number(button.dataset.step),true);
    let lastScroll = Math.max(0, window.scrollY);
    function syncMobileToolbar() {
      const mobile = mobileDashboard.matches;
      document.body.classList.toggle(mobileMode, mobile);
      input.placeholder = mobile ? 'Name or barcode' : 'Product name or barcode';
      if (mobile) {
        if(bar.parentElement!==panel)wrapper.before(bar);
        bar.before(finder);
        if(window.scrollY<20) document.body.classList.remove(compactMode);
      }
      else {
        if(heading&&bar.parentElement!==heading)heading.append(bar);
        bar.querySelector('.actions').before(finder);
        document.body.classList.remove(compactMode);
        find(0,false);
      }
      filterMobileTasks();
    }
    function compactOnScroll() {
      if (!mobileDashboard.matches) return;
      const top = Math.max(0, window.scrollY);
      if (top < 20 || top < lastScroll - 8) {
        document.body.classList.remove(compactMode);
      } else if (top > lastScroll + 8 && top > 100 &&
        !document.body.classList.contains('master-mobile-menu-open') &&
        !masthead?.querySelector(':focus-visible') && !title?.querySelector(':focus-visible')) {
        document.body.classList.add(compactMode);
      } else if (Math.abs(top-lastScroll) <= 8) return;
      lastScroll = top;
    }
    syncMobileToolbar();
    mobileDashboard.addEventListener('change', syncMobileToolbar);
    window.addEventListener('scroll', compactOnScroll, {passive:true});
    if (restoreFocus) input.focus({preventScroll:true});
    function sizes() {
      panel.style.setProperty('--purchase-bar-height',bar.offsetHeight+'px');
      panel.style.setProperty('--purchase-context-height',(heading?.offsetHeight||46)+'px');
      syncHeader();
    }
    function syncHeader() {
      // Narrow screens retain the original horizontal scroll container. Its
      // header travels with horizontal scroll but stays below the action bar.
      if (window.innerWidth>=1400) return;
      const toolbar=mobileDashboard.matches?bar:heading||bar;
      const top=toolbar.getBoundingClientRect().bottom-table.getBoundingClientRect().top;
      const limit = table.offsetHeight-table.tHead.offsetHeight;
      const shift = Math.max(0,Math.min(limit,top));
      table.style.setProperty('--purchase-head-shift',shift+'px');
    }
    sizes();
    const observer = new ResizeObserver(sizes);
    observer.observe(bar);
    observer.observe(wrapper);
    if(heading)observer.observe(heading);
    window.addEventListener('scroll',syncHeader,{passive:true});
    stopTaskTools = ()=>{
      observer.disconnect();
      window.removeEventListener('scroll',syncHeader);
      window.removeEventListener('scroll',compactOnScroll);
      mobileDashboard.removeEventListener('change',syncMobileToolbar);
      document.body.classList.remove(mobileMode);
      if (view !== 'active') document.body.classList.remove(compactMode);
      clearTimeout(dateTimer);
    };
  }
  const activeControls = ['.compact-task-heading > .compact-task-controls','.tools','.panelhead',
    '.purchase-po-actions > span','.purchase-po-actions > .actions'];

  function captureActiveScroll(wrapper){
    return {top:wrapper.scrollTop,left:wrapper.scrollLeft,y:window.scrollY,x:window.scrollX};
  }
  function restoreActiveScroll(wrapper,position){
    wrapper.scrollTop=position.top;
    wrapper.scrollLeft=position.left;
    if(position.y!==undefined&&(window.scrollY!==position.y||window.scrollX!==position.x))window.scrollTo(position.x,position.y);
  }
  function activeRowMarkup(body){
    const result=new Map(),counts=new Map();
    const info=window.purchaseTaskInfo;
    const context={tasks:data.tasks,allocations:data.allocations,allocationContext:data.allocationContext,
      allocationOrigins:data.allocationOrigins,deskDeliveries:data.deskDeliveries,orders:poData?.orders||[]};
    const tasks=new Map(data.tasks.map(task=>[task.id,task]));
    let group='',hasSources=false;
    for(const row of body.rows){
      const {id,splitParent,splitBatch,sourceId,receiptSourceId,stockFor,stockSource,waitingFor}=row.dataset;
      const root=id||splitParent;
      if(root){
        group=JSON.stringify([root,splitBatch||'']);
        hasSources=false;
        for(let next=row.nextElementSibling;next&&!next.matches('[data-id],[data-split-parent]');next=next.nextElementSibling){
          if(next.hasAttribute('data-source-id')){hasSources=true;break;}
        }
      }
      const identity=JSON.stringify([group,root,sourceId,receiptSourceId,stockFor,stockSource,waitingFor]);
      const index=counts.get(identity)||0;
      counts.set(identity,index+1);
      const source=sourceId||receiptSourceId;
      const owner=root||tasks.get(source)?.customerDemandTaskId||source;
      const model=owner&&info?.model(owner,splitBatch||'',source||'',context);
      const supplierTask=row.hasAttribute('data-purchase-supplier-qty')&&tasks.get(source||root);
      const details=model&&JSON.stringify([
        info.receiptView(model,Boolean(root&&hasSources)),
        root&&info.allocationView(model,context,row.hasAttribute('data-source-summary')),
        supplierTask&&window.purchaseTaskGrid.supplierDelivery(supplierTask,context.orders)
      ]);
      result.set(identity+'|'+index,{row,markup:row.outerHTML,details});
    }
    return result;
  }
  function updateActiveRows(previous,body,rows){
    for(const [key,entry] of previous)if(!rows.has(key))entry.row.remove();
    const changed=[];
    let position=body.firstElementChild;
    for(const [key,entry] of rows){
      const old=previous.get(key);
      if(old&&old.markup===entry.markup&&old.details===entry.details){
        entry.row=old.row;
      }else{
        if(old&&old.row===position)position=position.nextElementSibling;
        old?.row.remove();
        changed.push(entry.row);
      }
      if(entry.row!==position)body.insertBefore(entry.row,position);
      position=entry.row.nextElementSibling;
    }
    return changed;
  }
  function renderActiveOrders(scope,incremental){
    const template=document.createElement('template');
    template.innerHTML=room();
    const next=template.content;
    const table=next.querySelector('.active-order-table');
    const rows=activeRowMarkup(table.tBodies[0]);
    const controls=activeControls.map(selector=>next.querySelector(selector)?.outerHTML);
    const current=activeOrdersView,existing=app.querySelector('.active-order-table');
    let changed;
    if(incremental&&current?.scope===scope&&existing){
      for(const [index,selector] of activeControls.entries()){
        if(current.controls[index]===controls[index])continue;
        const before=app.querySelector(selector),after=next.querySelector(selector);
        if(before&&after)before.replaceWith(after);
      }
      changed=updateActiveRows(current.rows,existing.tBodies[0],rows);
    }else{
      app.replaceChildren(next);
      changed=[...table.tBodies[0].rows];
    }
    activeOrdersView={scope,rows,controls,workspace:data,orders:poData,copying:Boolean(inquiry)};
    if(changed.length)fitItemNames(changed);
    for(const row of changed){
      const stock=row.querySelector('[data-mobile-card-stock]');
      if(stock&&row.hasAttribute('data-free-stock'))stock.textContent=row.dataset.freeStock+' in stock';
    }
  }
  function render({refreshActive=false,returnToActive=false}={}) {
    if(inquiry&&(view!=='active'||inquiry.company!==company||inquiry.customer!==activeCustomer))inquiry=null;
    const oldViewport=app.querySelector('.active-order-table')?.parentElement;
    const taskPicker=document.querySelector('.task-customer-picker[open]'),pickerFocus=taskPicker?.contains(document.activeElement)?{customer:document.activeElement.dataset?.customer}:null;
    if (!data) return;
    if(previousPurchaseSave)previousPurchaseSave.hidden=!canCheckPreviousPurchaseSave()||view!=='active'||Boolean(savePending);
    const allocationAuthorized=data.company===company&&Boolean(data.staff?.memberId&&data.staff?.staffId);
    setAllocationMenu(allocationAuthorized);
    if(view==='allocation-s3'&&!allocationAuthorized)view='active';
    if (stopTaskTools) {stopTaskTools();stopTaskTools=null;}
    // Old task links and saved drafts use the current Active Orders layout too.
    if(view==='room'){activeCustomer=customerId;view='active';}
    if(view==='payments'){view='po';mobilePoFilter='FOLLOWUP';}
    if(view==='suppliers'&&desktopWorkspace.matches)view='dashboard';
    if(view==='active'){allocationFilter=false;supplierFilter='';}
    const viewportKey=company+'|'+activeCustomer;
    const restoreFindFocus = document.activeElement?.matches?.('.purchase-find input') && findState.scope===viewportKey;
    const desktopActive=desktopWorkspace.matches&&view==='active';
    let viewport=view==='active'&&oldViewport?.dataset.taskViewport===viewportKey
      ?desktopActive?captureActiveScroll(oldViewport):{top:oldViewport.scrollTop,left:oldViewport.scrollLeft}
      :null;
    if(desktopWorkspace.matches&&view!=='active'&&oldViewport&&activeOrdersView?.scope===oldViewport.dataset.taskViewport){
      activeOrdersView.scroll=captureActiveScroll(oldViewport);
      activeOrdersView.nodes=[...app.childNodes];
    }
    const saved=activeOrdersView;
    const reuse=desktopActive&&returnToActive&&saved?.scope===viewportKey&&saved.nodes&&!saved.copying&&
      !drafts.size&&!sequenceDraft&&!savePending&&!inquiry;
    const reusableData=reuse&&saved.workspace===data&&saved.orders===poData;
    if(!desktopWorkspace.matches)activeOrdersView=null;
    rememberWorkspaceView();
    if(saveOrigin?.view==='room')saveOrigin={...saveOrigin,view:'active',activeCustomer:saveOrigin.customerId};
    if(!reusableData)renderTaskSignals();
    if(view!=='allocation-s3'&&window.masterTaskSignals&&!poData&&!poLoading&&!poLoadError)loadPurchaseOrders();
    document.querySelector('#taskSignals').hidden=view==='allocation-s3'||view==='suppliers'||view==='stock'||view==='dashboard'||view==='active'||view==='po'||view==='payments'||view==='pohistory'||view==='history';
    document.querySelectorAll('nav [data-view]').forEach(button=>{
      const selected=button.dataset.view===view||view==='room'&&button.dataset.view==='dashboard'||
        desktopWorkspace.matches&&button.dataset.view==='pohistory'&&view==='history';
      button.classList.toggle('active',selected);
    });
    if(view==='allocation-s3'&&typeof window.mountAllocationWorkspace==='function'){
      const key='allocation-opening-ref/'+company+'/'+(data?.staff?.memberId||'');
      if(window.allocationViewState?.key!==key){
        let saved=null;
        try{saved=JSON.parse(sessionStorage.getItem(key)||'null');}catch(_){}
        window.allocationViewState={company,key,job:saved?.ref?{ref:saved.ref,checking:false}:null};
      }
      window.allocationViewState.service={
        canWrite:source=>company==='NCT'&&['OPENING_STOCK','RECEIVED_STOCK','INCOMING_PO'].includes(source.kind),
        openPo:number=>{
          if(!/^(NCT|GHR)-PO-[0-9]+$/.test(number)||!number.startsWith(company+'-'))return;
          poSearch=number;poSupplier='';poTab='ACTIVE';view='po';
          render();loadPurchaseOrders();
        },
        save:(saveRef,input)=>{
          sessionStorage.setItem(key,JSON.stringify({ref:saveRef}));
          return readOperation('COVO_ALLOCATION_WRITE_REQUEST',{saveRef,input});
        },
        check:saveRef=>readOperation('COVO_ALLOCATION_STATUS_REQUEST',{saveRef}),
        clear:()=>sessionStorage.removeItem(key),

        refresh:async(ref,version)=>{
          const expectedCompany=company;
          const result=await readOperation('COVO_ALLOCATION_READBACK_REQUEST',{saveRef:ref});
          if(company!==expectedCompany||window.allocationViewState?.company!==company)return null;
          const merge=function mergeAllocationReadback(model, result, ref, receiptVersion) {
  if (!model || result?.company !== model.company || result.requestId !== ref ||
      !Number.isSafeInteger(receiptVersion) || !Number.isSafeInteger(result.version) || result.version < receiptVersion ||
      !result.position || !Array.isArray(result.lines) || !result.lines.length ||
      !Array.isArray(result.verifiedStockCosts)) return null;
  const previousVersion = model.positionVersions?.[result.position];
  if (Number.isSafeInteger(previousVersion) && result.version < previousVersion) return model;
  const replacements = new Map(result.lines.map(line => [line.taskId, line]));
  if (replacements.size !== result.lines.length ||
      result.lines.some(line => !line.taskId || line.verified !== true) ||
      result.verifiedStockCosts.some(row => !replacements.has(row.taskId)) ||
      [...replacements.keys()].some(id => !model.lines.some(line => line.taskId === id))) return null;
  return {...model, positionVersions:{...model.positionVersions,[result.position]:result.version},
    lines:model.lines.map(line => replacements.get(line.taskId)??line),
    verifiedStockCosts:[...(model.verifiedStockCosts??[]).filter(row=>!replacements.has(row.taskId)),...result.verifiedStockCosts]};
};
          const next=merge(data?.allocationRead,result,ref,version);
          if(next)data={...data,allocationRead:next};
          return next;
        }
      };
      window.mountAllocationWorkspace(app,data?.allocationRead?.company===company?data.allocationRead:null,window.allocationViewState);
      return;
    }
      if(view==='allocation-s3'&&data?.company===company&&data.allocationRead?.company===company&&Array.isArray(data.allocationRead.lines)){
        const lines=data.allocationRead.lines;
        const work=lines.filter(r=>r.loaded<r.requested),done=lines.filter(r=>r.loaded===r.requested);
        const table=items=>'<div class="table-scroll"><table><thead><tr><th>Customer</th><th>Desk</th><th>Product</th><th>Source</th><th>Qty</th><th>Packed</th><th>Loaded</th></tr></thead><tbody>'+items.map(r=>'<tr>'+[r.customer,r.desk,r.name,r.po||'—',r.requested,r.packed,r.loaded].map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
        app.innerHTML='<section class="purchase-allocation-launch"><div class="heading"><h1>Allocation</h1></div><section class="panel"><h2>Customer orders</h2>'+(work.length?table(work):'<p role="status">No open allocation tasks for the loaded records.</p>')+'</section><details class="panel"><summary>Loaded history · '+done.length+' products · '+done.reduce((n,r)=>n+r.loaded,0)+' CTN</summary>'+table(done)+'</details></section>';
        return;
      }
      if(view==='allocation-s3'){
        app.innerHTML='<section class="purchase-allocation-launch" aria-labelledby="purchase-allocation-title">'+
          '<div class="heading"><h1 id="purchase-allocation-title">Allocation</h1></div>'+
          '<div class="purchase-allocation-workspace"><section class="panel purchase-allocation-setup">'+
          '<h2>Customer orders</h2><p role="status">Allocation data is not connected for this company yet.</p>'+
          '<button type="button" class="btn" data-view="active">Open Active Orders</button></section>'+
          '<aside class="panel purchase-allocation-setup"><h2>Current task</h2>'+
          '<p>Tasks will appear when an approved stock source is connected.</p></aside></div></section>';
        return;
      }
    if(reuse){
      app.replaceChildren(...saved.nodes);
      viewport=saved.scroll;
      delete saved.nodes;
      delete saved.scroll;
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if(activeOrdersView!==saved||view!=='active'||!desktopWorkspace.matches||stopTaskTools)return;
        if((saved.workspace!==data||saved.orders!==poData)&&!editingTask())render({refreshActive:true});
        else bindTaskTools(viewportKey,false);
      }));
    }else if(purchaseHistoryView() && data.scope === 'CURRENT'){
      app.innerHTML='<div class="live-empty" role="status">Loading history…</div>';
    }else if(desktopActive){
      renderActiveOrders(viewportKey,refreshActive);
    }else if(view==='dashboard') app.innerHTML=dashboard(); else if(view==='suppliers') app.innerHTML=supplierDirectory(); else if(view==='room'||view==='active'){app.innerHTML=room();
      if(!window.matchMedia('(max-width:640px)').matches)fitItemNames();
      for(const row of app.querySelectorAll('#taskRows tr[data-free-stock]')){
        const stock=row.querySelector('[data-mobile-card-stock]');
        if(stock)stock.textContent=row.dataset.freeStock+' in stock';
      }} else if(view==='history'){app.innerHTML=history();if(!poData&&!poLoading&&!poLoadError)loadPurchaseOrders();}
    else if(onMobilePo()){app.innerHTML=mobilePoLedger();if(!poData&&!poLoading&&!poLoadError)loadPurchaseOrders();}
    else if(view==='payments'){app.innerHTML=payments();if(!poData&&!poLoading&&!poLoadError)loadPurchaseOrders();}
    else if(view==='stock') app.innerHTML=desktopWorkspace.matches?desktopStock():expectedStock();
    else {app.innerHTML=purchaseOrders();if(!poData&&!poLoading&&!poLoadError)loadPurchaseOrders();}
    if(purchaseHistoryView()){
      const historyRefresh='<button type="button" class="btn" id="refreshPurchaseHistory">Refresh history</button>';
      const heading=desktopWorkspace.matches?app.querySelector('.heading'):null;
      if(heading)heading.insertAdjacentHTML('beforeend',historyRefresh);
      else app.insertAdjacentHTML('afterbegin','<div class="history-read-actions">'+historyRefresh+'</div>');
    }
    window.masterStockExceptions?.mountPanel?.(app.querySelector('#purchaseStockIssuesPanel'));
    if(poLoading&&!poData&&['po','pohistory','payments','history'].includes(view)&&!(mobileDashboard.matches&&['pohistory','history'].includes(view)))app.innerHTML='<div class="po-read-status" role="status" aria-live="polite">Loading records 正在读取资料…</div>'+app.innerHTML;
    for(const [key,preview] of pendingPoPreviews){
      if(preview.company===company&&preview.view===view)paintPendingPoPreview(preview,'Opening…');
      else pendingPoPreviews.delete(key);
    }
    if(view==='active'&&taskPicker){const next=app.querySelector('.task-customer-picker');if(next){next.open=true;if(pickerFocus)(pickerFocus.customer===undefined?next.querySelector('summary'):[...next.querySelectorAll('[data-customer]')].find(button=>button.dataset.customer===pickerFocus.customer))?.focus();}}
    const nextViewport=app.querySelector('.active-order-table')?.closest('.tablewrap');
    if(view==='active'&&nextViewport){nextViewport.dataset.taskViewport=viewportKey;if(viewport)queueMicrotask(()=>{if(nextViewport.isConnected&&nextViewport.dataset.taskViewport===viewportKey)restoreActiveScroll(nextViewport,viewport);});}
    paintSaveTracker();
    if(!reusableData)paintVerifiedPurchaseOrders();
    if(view==='dashboard'&&!mobileDashboard.matches)window.purchaseDashboard.bilingualDirectories(app);
    const customerSearch=app.querySelector('#mobileCustomerSearch'), supplierSearch=app.querySelector('#supplierSearch');
    if(customerSearch)filterDirectory(customerSearch,'[data-mobile-customer-name]','data-mobile-customer-name');
    if(supplierSearch)filterDirectory(supplierSearch,'[data-supplier-name]','data-supplier-name','supplierResultCount','suppliers');
    if (view==='active'&&!reuse) bindTaskTools(viewportKey,restoreFindFocus);
  }
  function purchaseDueLabel(date){
    if(!date)return '到期日待确认';
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const days=Math.round((Date.parse(date)-Date.parse(today))/86400000);
    return days<0?`逾期 ${-days} 天`:days===0?'今天到期':`剩余 ${days} 天`;
  }
  function purchaseHistoryEntry(event,documents=[]){
    const names={SUPPLIER_CREDIT_APPLIED:'Supplier credit applied',ACCOUNT_TAKE_OWNERSHIP:'Reviewing started',ACCOUNT_RETURN_PROCUREMENT:'Returned to Purchase',ACCOUNT_PAYMENT_REVIEW:'Payment review updated',ACCOUNT_PAYMENT_PROCESSING:'Payment processing',ACCOUNT_PAYMENT_UNKNOWN:'Payment result unresolved',ACCOUNT_PAYMENT_RESOLVED:'Payment result reconciled',ACCOUNT_DOCUMENT_UPLOAD:'Document uploaded',ACCOUNT_AMOUNTS:'INV and CN reconciled',ACCOUNT_CHECK:'Final check updated',ACCOUNT_CN_NOT_APPLICABLE:'CN applicability confirmed',ACCOUNT_RECOGNIZE_CREDIT:'Credit balance recognized',ACCOUNT_SHORTAGE_CLAIM:'Shortage claim updated',PURCHASE_SOURCE_ADDED:'Supplier source added',PURCHASE_PO_ASSIGNED:'P.O. number changed',PURCHASE_QTY_REDUCED:'Committed Qty Reduced',PURCHASE_PLAN_SAVED:'PO Qty Updated',PURCHASE_PRICE_SAVED:'Cost updated',PURCHASE_AVERAGE_COST_APPLIED:'Average cost applied',PAYMENT_CHASE_CHANGED:'Payment chase changed',PAYMENT_TERM_CHANGED:'Payment term changed',SUPPLIER_DOCUMENT_UPLOADED:'Supplier document uploaded',SUPPLIER_DOCUMENT_DELETED:'Document deleted',SUPPLIER_INVOICE_CHECK_CHANGED:'Invoice Checked',PURCHASE_ROW_MOVED:'Task moved'};
    const changes=event.changes,labels={chasePayment:'Chase Payment',termDays:'Term (days)',lpPc:'LP/Pc',lpCtn:'LP/Ctn',disc1:'Disc.1',disc2:'Disc.2',disc3:'Disc.3',ourPoNumber:'P.O. No.',purchaseQtyInCtn:'Qty'};
    const value=item=>item===true?'On':item===false?'Off':item==null?'—':String(item);
    let detail='';
    if(changes&&(changes.before==null||typeof changes.before!=='object')&&typeof changes.after!=='object'&&'after'in changes)detail=esc(value(changes.before))+' → '+esc(value(changes.after));
    else if(changes?.after&&typeof changes.after==='object')detail=Object.entries(changes.after).filter(([key])=>labels[key]).map(([key,after])=>esc(labels[key])+': '+esc(value(changes.before?.[key]))+' → '+esc(value(after))).join('<br>');
    if(changes?.after&&Object.prototype.hasOwnProperty.call(changes.after,'supplierId'))detail+=(detail?'<br>':'')+'Supplier: '+esc(data.suppliers.find(row=>row.id===changes.before?.supplierId)?.shortName||data.suppliers.find(row=>row.id===changes.before?.supplierId)?.name||(changes.before?.supplierId?'Supplier unavailable':'—'))+' → '+esc(data.suppliers.find(row=>row.id===changes.after.supplierId)?.shortName||data.suppliers.find(row=>row.id===changes.after.supplierId)?.name||(changes.after.supplierId?'Supplier unavailable':'—'));
    if(changes?.calculation)detail+='<br>Line Cost '+num(changes.calculation.lineCost)+' ÷ '+qtyDigits(changes.calculation.totalCtn)+' CTN = '+num(changes.calculation.averageCostCtn)+' / CTN';
    if(['SUPPLIER_DOCUMENT_UPLOADED','SUPPLIER_DOCUMENT_DELETED'].includes(event.action)){const document=documents.find(item=>item.fileId&&item.fileId===changes?.fileId);detail=esc(changes?.name||document?.name||[changes?.type,changes?.number,changes?.date].filter(Boolean).join(' · '));}
    const title=event.action==='SUPPLIER_DOCUMENT_UPLOADED'?(['PI','SO'].includes(changes?.type)?'Supplier PI or SO uploaded':changes?.type==='INV'?'Final supplier invoice uploaded':changes?.type==='CN'?'Supplier credit note uploaded':names[event.action]):event.action==='PURCHASE_PLAN_SAVED'&&typeof changes?.before==='number'&&typeof changes?.after==='number'&&changes.after>changes.before?'P.O. quantity increased':purchaseHistoryCategory(event)==='SUPPLIER'?'Supplier changed':names[event.action]||'Purchase task updated';
    return `<tr><td class="po-history-time">${esc(time(event.time))}</td><td>${esc(event.actor||'—')}</td><td><b>${esc(title.replace(/ \/ (?=[\u3400-\u9fff])/g,' '))}</b></td><td>${detail?'<p>'+detail+'</p>':''}<small>${esc(changes?.reason||changes?.calculation?.note||(event.message===String(event.action||'').replaceAll('_',' ')?'':event.message))}</small></td></tr>`;
  }
  function purchaseMonth(value){if(value==null||value===''||!Number.isFinite(new Date(value).getTime()))return '';const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit'}).formatToParts(new Date(value)).map(part=>[part.type,part.value]));return parts.year+'-'+parts.month;}
  function purchaseHistoryCategory(event){const action=event.action||'';if(event.changes?.after&&Object.prototype.hasOwnProperty.call(event.changes.after,'supplierId')&&!['lpPc','lpCtn','disc1','disc2','disc3'].some(key=>Object.prototype.hasOwnProperty.call(event.changes.after,key)))return 'SUPPLIER';return /QTY|PLAN|SPECIAL/.test(action)?'QTY':/PRICE|COST/.test(action)?'COST':/PO_ASSIGNED/.test(action)?'PO':/CHASE/.test(action)?'CHASE':/TERM/.test(action)?'TERM':/DOCUMENT|INVOICE_CHECK/.test(action)?'DOCS':'OTHER';}
  function drawPurchaseHistory(row){const events=(row.history||[]).filter(event=>!String(event.action).startsWith('DEPARTMENT_MESSAGE_')).sort((a,b)=>String(b.time).localeCompare(String(a.time)));document.querySelector('#poHistoryEntries').innerHTML=events.length?'<div class="po-history-scroll"><table class="po-history-table"><colgroup><col style="width:150px"><col style="width:100px"><col style="width:210px"><col></colgroup><thead><tr><th>Date &amp; Time</th><th>Staff</th><th>Action</th><th>Details</th></tr></thead><tbody>'+events.map(event=>purchaseHistoryEntry(event,row.documents||[])).join('')+'</tbody></table></div>':'<p class="muted">No recorded history</p>';}
  function purchaseFileIcon(kind){return '<svg viewBox="0 0 24 24" aria-hidden="true">'+(kind==='upload'?'<path d="M12 16V3m-4 4 4-4 4 4M4 15v5h16v-5"/>':'<path d="M3 9V5h6l3 3h8v3H9l-4 9H3zM5 20l4-9h13l-4 9z"/>')+'</svg>';}
  function purchaseChaseCell(row,english=false){
    const handoff=row.procurementHandoff;
    if(handoff&&row.state!=='HISTORY'){
      const stage=handoff.stage,canSubmit=['LEGACY','WITHDRAWN','RETURNED'].includes(stage),action=canSubmit?'SUBMIT_FINANCE':stage==='SUBMITTED'?'WITHDRAW_FINANCE':['OWNED','PROCESSING','UNKNOWN'].includes(stage)&&!handoff.returnRequested?'REQUEST_RETURN':null;
      const label=canSubmit?(english?'Submit to Finance':'提交财务'):stage==='SUBMITTED'?(english?'Withdraw Submission':'撤回修改'):(english?'Request Return':'申请退回');
      return '<td class="center">'+((row.finance?.payments||[]).some(payment=>payment.confirmed&&payment.direction!=='REFUND'&&payment.proof?.linked)?'<button class="po-payment-proof" data-payment-proof="'+esc(row.id)+'" aria-description="付款证明">$</button>':'')+(action?'<button class="po-term" data-po-handoff="'+esc(row.id)+'" data-handoff-action="'+action+'">'+label+'</button>':'')+'<small>'+esc((english?{LEGACY:'Awaiting submission',WITHDRAWN:'Withdrawn',RETURNED:'Returned',SUBMITTED:'Submitted',OWNED:'Finance reviewing',RETURN_REQUESTED:'Return requested',PROCESSING:'Processing payment',UNKNOWN:'Verify payment result'}:{LEGACY:'待提交／核对',WITHDRAWN:'已撤回',RETURNED:'已退回',SUBMITTED:'已提交',OWNED:'财务接手',RETURN_REQUESTED:'等待财务退回',PROCESSING:'付款处理中',UNKNOWN:'付款结果待核对'})[stage]||(english?'Awaiting review':'待核对'))+'</small>'+(handoff.submitted?'<button class="po-term" data-po-chase="'+esc(row.id)+'">'+(row.chasePayment?(english?'Reminder sent':'催款中'):(english?'Chase Payment':'催款'))+'</button>':'')+'</td>';
    }
    const hasProof=(row.finance?.payments||[]).some(payment=>payment.confirmed&&payment.direction!=='REFUND'&&payment.proof?.linked);
    if(hasProof)return '<td class="center"><button class="po-payment-proof" data-payment-proof="'+esc(row.id)+'" aria-description="Payment proof 付款证明">$</button><small>'+(row.paymentHandoff?.status==='PARTLY_PAID'?(english?'Partly paid':'部分付款'):row.paymentHandoff?.status==='PAID'?(english?'Paid':'已付款'):(english?'Payment recorded':'已登记付款'))+'</small>'+(row.paymentHandoff?.balanceCents>0?'<button class="po-term" data-po-chase="'+esc(row.id)+'">'+(row.chasePayment?(english?'Reminder sent':'催款中'):(english?'Chase Balance':'催余款'))+'</button>':'')+'</td>';
    return '<td class="center"><button class="po-chase '+(row.chasePayment?'on':'')+'" role="switch" aria-checked="'+row.chasePayment+'" aria-label="Chase payment '+esc(row.number)+'" data-po-chase="'+esc(row.id)+'"><span></span></button><small>'+(row.chasePayment?(english?'Reminder sent':'催款中'):(english?'No reminder':'未催款'))+'</small></td>';
  }
  function purchaseStatus(row){if(row.state!=='HISTORY'&&row.paymentHandoff)return paymentHandoffLabel(row).split(' / ');return row.state==='HISTORY'?['Completed','已完成']:row.paymentCompleted===true?row.documentStatus==='COMPLETE'?['Paid · Pending Review','已付款·待结案']:['Paid W/T Inv','已付款·待最终发票']:['Pending Payment','待付款'];}
  function purchaseFor(row){
    const ids=row.customerIds?.length?row.customerIds:row.customers?.map(item=>item.id)||[row.customerId];
    return [...new Set(ids.filter(Boolean))].map(id=>{const customer=data.customers.find(item=>item.id===id),name=customer?.shortName||customer?.name||row.customers?.find(item=>item.id===id)?.name||row.customerName||id,dates=[...new Set((row.shipmentDates||[]).filter(item=>item.customerId===id).map(item=>item.date).filter(Boolean))];return '<div class="po-purchase-for"><b>'+esc(name)+'</b><small aria-description="Customer shipment ETD">ETD: '+(dates.length?dates.map(date=>esc(window.purchaseDashboard.formatShipmentDate(date))).join(' · '):'—')+'</small></div>';}).join('')||esc(row.customerName||'—');
  }
  function purchaseDocumentIssues(row,type=''){
    return (row.documentIssues||[]).filter(i=>i.status!=='RESOLVED'&&(!type||(type==='PI'?['PI','SO']:[type]).includes(i.type))).map(i=>{
      const locked=row.documents.some(doc=>doc.fileId===i.fileId&&doc.paymentBasisLocked);
      const correction=locked?'<small>Locked payment document</small>':'<button class="btn primary" data-po-issue-correct="'+esc(i.id)+'" data-po="'+esc(row.id)+'">Upload correction</button><small>Finance must verify before the red warning clears.</small>';
      return '<section class="po-document-issue"><strong>⚠ '+esc(i.type)+' · '+(i.status==='AWAITING_REVIEW'?'Awaiting Finance review':'Correction required')+'</strong><p>'+esc(i.reason)+'</p><small>'+esc(i.reported?.by||'')+' · '+esc(shortTime(i.reported?.at))+'</small>'+(i.review?.outcome==='REJECT'?'<p>'+esc(i.review.reason)+'</p>':'')+(i.response?'<p>Purchase: '+esc(i.response.reason)+'</p>':'')+(i.status==='OPEN'?'<div class="po-issue-actions"><button class="btn" data-po-issue-reply="'+esc(i.id)+'" data-po="'+esc(row.id)+'">Reply</button>'+correction+'</div>':'')+'</section>';
    }).join('');
  }
  function documentIssueNote(row){return (row.documentIssues||[]).filter(i=>i.status!=='RESOLVED').map(i=>'<div class="po-document-issue-note"><button data-po-docs="'+esc(row.id)+'" data-po-doc-type="'+esc(i.type==='SO'?'PI':i.type)+'">⚠ '+esc(i.type)+' · '+esc(i.reason)+'</button><small>'+esc(i.reported?.by||'')+' · '+esc(shortTime(i.reported?.at))+'</small></div>').join('');}
  function purchasePoFiles(row){
    return (row.documents||[]).filter(doc=>doc.type==='PO'&&doc.linked===true&&doc.fileId);
  }
  const revisedPdf=row=>Boolean(row&&window.poTaskLanes?.revisedPdf(row));
  function purchasePoNeedsReissue(row){
    if(revisedPdf(row))return false;
    if(row.cancelled)return false;
    return !purchaseCurrentDocuments(row).some(doc=>doc.type==='PO')&&purchasePoFiles(row).some(doc=>
      (doc.invalidated===true&&doc.invalidatedReason==='PO content changed. Upload the current PO.')||
      (!doc.superseded&&!doc.deletion&&doc.contentVersion&&row.contentVersion&&doc.contentVersion!==row.contentVersion));
  }
  function poFileProblem(row){
    return !row.cancelled&&(row.documentIssues?.some(issue=>issue.type==='PO'&&issue.status!=='RESOLVED')||
      row.documents?.some(doc=>doc.invalidatedReason==='Multiple PO files require one current replacement.'));
  }
  function purchasePoReissueMark(){
    const icon='<svg class="po-reissue-icon" aria-hidden="true" focusable="false" viewBox="0 0 20 20"><path fill="currentColor" d="M9.13 2a1 1 0 0 1 1.74 0l8.2 14.3a1 1 0 0 1-.87 1.5H1.8a1 1 0 0 1-.87-1.5z"/><path fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" d="M10 7v4m0 3v.2"/></svg>';
    return '<span class="po-number-warning" role="img" aria-label="Review P.O. file" title="Review P.O. file">'+icon+'</span>';
  }
  function purchasePoReissueNotice(tag){
    return '<'+tag+' class="po-reissue-notice po-reissue-warning">'+purchasePoReissueMark()+'Reissue required</'+tag+'>';
  }
  function showPoReissueFooter(canIssue=false){
    const footer=modal.querySelector('.dialogfoot');
    let warning=footer.querySelector('.po-preview-reissue');
    if(!warning){
      warning=document.createElement('p');
      warning.className='po-preview-reissue';
      warning.setAttribute('role','status');
      footer.prepend(warning);
    }
    warning.textContent=canIssue
      ?'This P.O. may have been changed. Please click Issue P.O. again.'
      :'This P.O. may have been changed. A new PDF is required.';
  }
  function purchaseDocs(row){
    const hasPoFiles=purchasePoFiles(row).length>0,reissue=purchasePoNeedsReissue(row);
    const state=row.documentStates||{}, workflow=row.docsWorkflow||{};
    const issue=(...types)=>types.some(type=>state[type]?.state==='PROBLEM');
    const verifiedCredit=workflow.overpaymentResolved===true;
    const items=[
      ['PO','P.O.',issue('PO')?'problem':state.PO?.count?'available':'pending'],
      ['REQUEST','Payment Request',issue('PI','INV')?'problem':row.procurementHandoff?.submitted||state.PI?.count||state.INV?.count?'available':'pending'],
      ['GRN','GRN',workflow.discrepancy||workflow.grn&&!workflow.current||workflow.ambiguous?'problem':workflow.current?'available':'pending'],
      ['INVOICE','PI',workflow.discrepancy||issue('INV')?'problem':workflow.pi?'available':'missing'],
      ['CN','CN',issue('CN')||workflow.overpaymentCents>0&&!verifiedCredit?'problem':state.CN?.count?'available':'missing']
    ];
    const badges=items.map(([type,label,tone])=>'<button class="po-doc-badge '+tone+'" data-po-docs="'+esc(row.id)+'" data-po-doc-type="'+type+'">'+label+'</button>').join('');
    const current=row.documentStates?.PO?.state==='AVAILABLE'&&purchaseCurrentDocuments(row).find(doc=>doc.type==='PO');
    return '<div class="po-doc-badges">'+badges+'</div><div class="po-doc-meta"><div class="po-doc-actions"><button data-po-history="'+esc(row.id)+'">History</button></div>'+(current?currentPoStatus(current):'')+(reissue?purchasePoReissueNotice('small'):'')+'</div>'+documentIssueNote(row);
  }
  function purchaseCurrentDocuments(row){return (row.documents||[]).filter(doc=>doc.linked===true&&!doc.superseded&&doc.fileId&&(!doc.contentVersion||doc.contentVersion===row.contentVersion));}
  function setPoPreviewStatus(button,message){
    button.disabled=message==='Opening…';
    const status=button.querySelector('[role="status"]')||button.nextElementSibling;
    if(!status)return;
    status.textContent=message;
    if(button.contains(status))status.hidden=!message;
  }
  function paintPendingPoPreview(preview,message){
    const {orderId,fileId,fromStep,fromHistory}=preview;
    const selector='button[data-lane-order="'+CSS.escape(orderId)+'"][data-lane-pdf="'+CSS.escape(fileId)+'"]';
    for(const button of app.querySelectorAll(selector)){
      const history=button.closest('details');
      const ownEntry=button.matches('.wb-step,.po-mobile-step')===fromStep&&Boolean(history)===fromHistory;
      if(ownEntry)setPoPreviewStatus(button,message);
      else button.disabled=message==='Opening…';
      if(!ownEntry||!message)continue;
      if(history)history.open=true;
      const extra=button.closest('.po-mobile-extra-steps');
      if(extra?.hidden){
        extra.hidden=false;
        extra.parentElement.querySelector('[data-po-mobile-more]')?.setAttribute('aria-expanded','true');
      }
    }
  }
  async function openPoDocumentPreview(control,row,file){
    if(restoredPurchasePdf(row)?.fileId===file.fileId){
      // Use the native Purchase A4 viewer with the existing private Share and Download controls.
      const taskId=row.taskIds?.[0];
      if(!taskId)return;
      formDialog('Review P.O.',row.number,
        '<section id="issuePoPreview" aria-label="Purchase order preview" aria-live="polite"><p>Loading P.O. preview…</p></section>',
        '','po',row.supplierName);
      const restoredPreview=document.querySelector('#issuePoPreview');
      try{
        await showStoredPurchasePdf(restoredPreview,taskId,{id:row.id,number:row.number,version:row.version,fileId:file.fileId});
      }catch(_){
        if(modal.open&&restoredPreview.isConnected)restoredPreview.textContent='Unable to open this private P.O. PDF.';
      }
      return;
    }
    const key=JSON.stringify([company,row.id,file.fileId]);
    if(pendingPoPreviews.has(key))return;
    const preview=app.contains(control)?{company,view,orderId:row.id,fileId:file.fileId,
      fromStep:control.matches('.wb-step,.po-mobile-step'),fromHistory:Boolean(control.closest('details'))}:null;
    if(preview)pendingPoPreviews.set(key,preview);
    const stillHere=()=>preview?pendingPoPreviews.get(key)===preview&&company===preview.company&&view===preview.view:control.isConnected;
    const paint=message=>preview?paintPendingPoPreview(preview,message):setPoPreviewStatus(control,message);
    paint('Opening…');
    try{
      const pdf=await window.privatePurchasePdf.readFile(row,file);
      if(!stillHere())return;
      // The current row can get a new link while the original read is in flight.
      const current=poData?.orders.find(order=>order.id===row.id);
      if(!preview||current&&purchaseCurrentDocuments(current).some(doc=>doc.fileId===file.fileId)){
        window.poTaskLanes.previewFile(pdf);
      }
      paint('');
    }catch{
      if(stillHere())paint('Unable to open this PDF.');
    }finally{
      if(preview&&pendingPoPreviews.get(key)===preview)pendingPoPreviews.delete(key);
    }
  }
  function isPurchaseOrderLocked(order){
    return Boolean(order&&(order.procurementContentLocked===true||order.invoiceChecked||order.supplierAccount?.closed||
      order.finance?.paidCents>0||['OWNED','RETURN_REQUESTED','PROCESSING','UNKNOWN'].includes(order.procurementHandoff?.stage)));
  }
  function paintReviewPurchaseManagement(orders=poData?.orders||[]){
    const entry=modal.querySelector('[data-review-manage-task]');
    if(!entry||!modal.open)return;
    const task=data?.tasks.find(row=>row.id===entry.dataset.reviewManageTask);
    const order=task?.po&&orders.find(row=>row.number===task.po&&(row.taskIds?.includes(task.id)||row.cancelledTaskIds?.includes(task.id)));
    entry.hidden=!order||isPurchaseOrderLocked(order);
  }
  const purchaseOrderLockMark='<svg class="po-number-lock" viewBox="0 0 24 24" aria-hidden="true"><title>P.O. Locked</title><path d="M7.5 10V6.5a4.5 4.5 0 0 1 9 0V10" fill="none" stroke="currentColor" stroke-width="2.5"/><path fill="currentColor" fill-rule="evenodd" d="M6.75 10h10.5A2.75 2.75 0 0 1 20 12.75v6.5A2.75 2.75 0 0 1 17.25 22H6.75A2.75 2.75 0 0 1 4 19.25v-6.5A2.75 2.75 0 0 1 6.75 10ZM12 13a1.8 1.8 0 0 1 .85 3.39V18a.85 .85 0 0 1-1.7 0v-1.61A1.8 1.8 0 0 1 12 13Z"/></svg>';
  function paintVerifiedPurchaseOrders(){
    paintReviewPurchaseManagement();
    if(view!=='active')return;
    const byTask=new Map();
    for(const order of poData?.orders||[]){
      if(order.cancelled)continue;
      const localEdit=order.taskIds?.some(id=>allocationUi()?.sourceDirty(id));
      for(const id of order.taskIds||[])byTask.set(id,{order,localEdit});
    }
    const issued=new Set((poData?.orders||[]).filter(row=>row.documentStates?.PO?.state==='AVAILABLE'&&
      purchaseCurrentDocuments(row).some(doc=>doc.type==='PO'&&doc.systemIssued===true)).flatMap(row=>row.taskIds||[]));
    const outdated=new Set((poData?.orders||[]).filter(poFileProblem).flatMap(row=>[...(row.taskIds||[]),...(row.cancelledTaskIds||[])]));
    const locked=new Set((poData?.orders||[]).filter(isPurchaseOrderLocked).flatMap(row=>row.taskIds||[]));
    for(const control of app.querySelectorAll('[data-po-supplier-task]')){
      const readOnly=locked.has(control.dataset.poSupplierTask);
      control.disabled=readOnly||control.hasAttribute('data-po-supplier-archived');
      control.closest('tr')?.toggleAttribute('data-locked-supplier',readOnly);
      if(readOnly)control.setAttribute('aria-description','P.O. Locked');
      else if(control.getAttribute('aria-description')==='P.O. Locked')control.removeAttribute('aria-description');
    }
    for(const control of app.querySelectorAll('.active-order-table .po-reference.complete')){
      const taskId=control.dataset.sourcePoTask||control.dataset.poTask;
      const info=byTask.get(taskId),order=info?.order;
      const editing=Boolean(info?.localEdit&&!locked.has(taskId));
      const draft=Boolean(order&&!locked.has(taskId)&&!purchasePoFiles(order).length&&!editing&&!outdated.has(taskId));
      const needsReissue=outdated.has(taskId),mark=control.querySelector('.po-number-warning');
      control.toggleAttribute('data-draft-po',draft);
      const card=control.closest('tr')?.querySelector('.mobile-confirmed-card');
      if(card){
        for(const note of card.querySelectorAll('.mobile-card-quantity-label,.mobile-card-receipt')){
          if(draft&&['Ordered','Awaiting delivery'].includes(note.textContent)){
            note.dataset.preDraftLabel=note.textContent;
            note.textContent=note.textContent==='Ordered'?'Draft':'Issue P.O.';
          }else if(!draft&&note.dataset.preDraftLabel){note.textContent=note.dataset.preDraftLabel;delete note.dataset.preDraftLabel;}
        }
      }
      control.toggleAttribute('data-editing-po',editing&&!needsReissue);
      if(needsReissue&&!mark)control.insertAdjacentHTML('beforeend',purchasePoReissueMark());
      if(!needsReissue&&mark)mark.remove();
      const lock=locked.has(taskId),lockMark=control.querySelector('.po-number-lock');
      if(lock&&!lockMark)control.insertAdjacentHTML('beforeend',purchaseOrderLockMark);
      if(!lock&&lockMark)lockMark.remove();
      const stopped=control.closest('tr')?.hasAttribute('data-stopped-receipt');
      const amended=control.parentElement.querySelector('[data-stopped-po-label]');
      if(stopped&&!amended)control.insertAdjacentHTML('afterend','<small data-stopped-po-label>PO Amended</small>');
      if(!stopped)amended?.remove();
      const verified=issued.has(taskId)&&!editing&&!needsReissue&&!lock&&order&&purchaseCurrentDocuments(order).some(doc=>doc.type==='PO'&&doc.systemIssued===true&&!doc.invalidated&&!doc.deletion);
      control.toggleAttribute('data-verified-po',verified);
      if(lock)control.setAttribute('aria-description',needsReissue?'P.O. Locked. Review P.O. file.':'P.O. Locked');
      else if(needsReissue||editing||draft||verified)control.setAttribute('aria-description',needsReissue?'Review P.O. file':editing?'Unsaved supplier draft':draft?'Draft · Issue P.O.':'Current purchase order issued');
      else if(/^(Draft · Issue|Unsaved supplier|Review P\.O\. file|Current purchase order issued|P\.O\. Locked)/.test(control.getAttribute('aria-description')||''))control.removeAttribute('aria-description');
    }
  }
  function purchaseCreatedAge(value,now=Date.now()){
    if(!value||!Number.isFinite(new Date(value).getTime()))return '';
    const day=stamp=>{const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(stamp)).map(part=>[part.type,part.value]));return Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day));};
    const days=Math.round((day(now)-day(value))/86400000);
    return days===0?'Today':days===1?'Yesterday':days>1?days+' Days Ago':'';
  }
  function purchaseDueDate(row){
    const due=row.paymentHandoff?.dueDays;
    if(!row.dueDate||!Number.isSafeInteger(due)||row.paymentHandoff?.balanceCents<=0)return '';
    return '<small'+(due<=3?' class="po-reissue-notice"':'')+'>'+esc(due<0?Math.abs(due)+' days overdue':due===0?'Due today':due+' days left')+'</small>';
  }
  function purchasePaymentCell(row){
    if(row.procurementHandoff?.submitted){const at=row.procurementHandoff.submission?.at;return '<button class="po-request-payment submitted po-requested-capsule" data-po-request="'+esc(row.id)+'" aria-label="Payment Request '+esc(row.number)+'">Requested</button>'+(at&&Number.isFinite(new Date(at).getTime())?'<small class="po-requested-time">'+esc(shortTime(at))+'</small>':'');}
    const docs=purchaseCurrentDocuments(row),eligible=(revisedPdf(row)||docs.some(doc=>doc.type==='PO'))&&docs.some(doc=>['PI','SO','INV'].includes(doc.type));
    if(!eligible)return '<span class="po-payment-ineligible">Not eligible</span>';
    return '<button class="po-request-payment" data-po-request="'+esc(row.id)+'" aria-label="Request Payment '+esc(row.number)+'"><span aria-hidden="true">$</span></button>';
  }
  function requestQuote(row,choices=[]){
    const docs=purchaseCurrentDocuments(row),invoices=docs.filter(d=>d.type==='INV'),bases=invoices.length?invoices:docs.filter(d=>['PI','SO'].includes(d.type));
    const amount=d=>(row.finance?.amounts||[]).find(a=>a.fileId===d.fileId&&a.sha256===d.sha256)?.cents??d.declaredCents;
    const credits=docs.filter(d=>d.type==='CN'||d.type==='REBATE'&&d.supplierPacket).map(d=>{const saved=choices.find(c=>c.fileId===d.fileId),confirmed=(row.finance?.amounts||[]).find(a=>a.fileId===d.fileId&&a.sha256===d.sha256);return {...d,cents:amount(d),basisFileId:saved?.basisFileId||(bases.length===1||d.supplierPacket?bases[0]?.fileId||'':''),treatment:confirmed?.treatment||saved?.treatment||d.treatment||'DEDUCT',confirmed:Boolean(confirmed?.byStaffId&&confirmed?.at)};});
    const known=bases.length>0&&(invoices.length>0||bases.length===1)&&bases.every(d=>Number.isSafeInteger(amount(d))&&amount(d)>0)&&credits.every(d=>Number.isSafeInteger(d.cents)&&d.cents>=0)&&Number.isSafeInteger(row.finance?.paidCents);
    const documentCents=known?bases.reduce((n,d)=>n+amount(d),0):null,cnCents=known?credits.reduce((n,d)=>n+(d.treatment==='DEDUCT'?d.cents:0),0):null,paidCents=row.finance?.paidCents,availableCents=known?Math.max(0,documentCents-cnCents-paidCents-(row.finance?.creditAppliedCents||0)):null;
    return {bases,credits,documentCents,cnCents,paidCents,availableCents};
  }
  function refreshRequestQuote(){
    if(dialogContext?.action!=='PAYMENT_REQUEST'&&dialogContext?.action!=='PAYMENT_REQUEST_EDIT')return;
    const row=poData?.orders.find(r=>r.id===dialogContext.poId);if(!row)return;
    const choices=[...document.querySelectorAll('[data-request-cn]')].map(el=>({fileId:el.dataset.requestCn,basisFileId:document.querySelector('[data-cn-basis="'+el.dataset.requestCn+'"]').value,treatment:el.value})),quote=requestQuote(row,choices);
    document.querySelector('#requestCnTotal').textContent='− MYR '+paymentMoney(quote.cnCents);document.querySelector('#requestAvailable').textContent='MYR '+paymentMoney(quote.availableCents);
    const compare=document.querySelector('#wbCompare');
    if(compare&&Number.isFinite(row.amount)&&Number.isSafeInteger(quote.availableCents)){
      const diff=Math.abs(Math.round(row.amount*100)-quote.availableCents);
      compare.textContent='P.O. MYR '+paymentMoney(Math.round(row.amount*100))+' · Difference MYR '+paymentMoney(diff);
      compare.className=diff>100?'wb-issue':'note';
    }
    if(['FULL','BALANCE'].includes(document.querySelector('#poRequestPurpose').value))document.querySelector('#poRequestAmount').value=Number.isSafeInteger(quote.availableCents)?(quote.availableCents/100).toFixed(2):'';
  }
  function purchaseRequestEditable(row){return row.procurementContentLocked===false&&!row.invoiceChecked&&!row.supplierAccount?.closed&&row.state!=='HISTORY'&&row.procurementHandoff?.stage==='SUBMITTED'&&!row.procurementHandoff.ownership&&!row.paymentHandoff?.review&&Boolean(row.procurementHandoff.submission?.paymentRequest);}
  function purchaseFileRecord(row,doc){
    if(doc.paymentBasisLocked)return '<div class="po-file-row">'+window.purchaseDocumentGuides.fileLink(row,doc,'View '+doc.number)+' '+window.privatePurchasePdf.control(row,doc,null,'Download')+'<small>Locked payment document</small></div>';
    const owner=Boolean(row.state!=='HISTORY'&&doc.uploadedByStaffId&&doc.uploadedByStaffId===data.staff.staffId),canDelete=owner&&doc.deleteAllowed===true&&poData.documentDeletionConnected===true;
    return `<div class="po-file-row"><div class="po-file-detail">${window.privatePurchasePdf.control(row,doc,null,doc.type+' · '+doc.number)}<small>Uploaded: ${doc.uploadedAt?esc(shortTime(doc.uploadedAt)):'Time unavailable'} · ${esc(doc.uploadedBy||'Uploader unavailable')}</small><small>Document date: ${esc(doc.date||'—')}</small></div>${owner?`<div class="po-file-delete"><button class="btn danger" data-po-delete="${esc(row.id)}" data-po-file="${esc(doc.fileId)}" ${canDelete?'':'disabled'}>Delete</button>${canDelete?'':'<small>'+esc(doc.deleteBlocker||'Delete connection pending')+'</small>'}</div>`:''}</div>`;
  }
  const shareablePurchasePdf = row => {
    if (!row || row.procurementSavePending) return null;
    const files = purchaseCurrentDocuments(row).filter(doc => doc.type === 'PO' && !doc.deletion && !doc.invalidated);
    return files.length === 1 ? files[0] : null;
  };

  function restoredPurchasePdf(row) {
    const file=shareablePurchasePdf(row);
    return file?.systemIssued===true&&file.authority==='VERIFIED_HISTORICAL_PO_RESTORE_V1'?file:null;
  }

  function openPurchasePdfShare(file) {
    const parentOrigin = new URL(document.referrer).origin;
    if (window.parent === window || parentOrigin === 'null') throw Error('Open this P.O. from MASTER to share its PDF.');
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        window.removeEventListener('message', receive);
        reject(Error('Sharing is unavailable here. Download the PDF to share it as a document.'));
      }, 5000);
      function receive(event) {
        const reply = event.data;
        if (event.source !== window.parent || event.origin !== parentOrigin ||
            reply?.type !== 'PURCHASE_SHARE_ATTACHMENT_RESULT' || reply.requestId !== requestId) return;
        window.removeEventListener('message', receive);
        clearTimeout(timeout);
        resolve(reply.status);
      }
      window.addEventListener('message', receive);
      window.parent.postMessage({ type: 'PURCHASE_SHARE_ATTACHMENT', requestId, file }, parentOrigin);
    });
  }

  async function shareLatestPurchaseOrder(button, prepared) {
    const status = prepared?.status ?? button.nextElementSibling;
    const sharingCompany = company;
    const poId = prepared?.row.id ?? button.dataset.poShare;
    const fileId = prepared?.fileId ?? button.dataset.poShareFile;
    const row = prepared?.row ?? poData?.orders.find(item => item.id === poId);
    const currentFile = shareablePurchasePdf(row);
    if (!currentFile || currentFile.fileId !== fileId || (sharingCompany==='NCT'&&row?.company!==sharingCompany)) return;
    button.disabled = true;
    status.textContent = 'Preparing latest PDF…';
    const stillOpen = () => company === sharingCompany && button.isConnected && modal.open;
    try {
      const file = prepared?.file ?? await window.privatePurchasePdf.readFile(row, currentFile);
      if (!stillOpen()) return;
      const targeted=canTargetPurchasePoCheck(sharingCompany,poId,row);
      const result=targeted?await readPurchasePoCheck(sharingCompany,poId,targeted):await readOperation('PURCHASE_ORDERS_REQUEST');
      if (!stillOpen()) return;
      const latest=result.company===sharingCompany&&result.orders.find(item=>(!targeted||item.company===sharingCompany)&&item.id===poId);
      if (shareablePurchasePdf(latest)?.fileId !== fileId || latest.contentVersion !== row.contentVersion) {
        status.textContent = 'P.O. changed. Reopen it to share the latest PDF.';
        return;
      }
      const state = await openPurchasePdfShare(file);
      status.textContent = state === 'READY' ? '' : 'Attachment sharing is unavailable here. Download the PDF, then attach it in WhatsApp.';
    } catch (error) {
      if (stillOpen()) status.textContent = 'Could not prepare attachment sharing. Try again or download the PDF.';
    } finally {
      button.disabled = false;
    }
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('button[data-po-share]');
    if (button && !button.disabled) shareLatestPurchaseOrder(button);
    const manage = event.target.closest('button[data-manage-po]');
    if(manage)managePurchaseOrder(manage.dataset.managePo);
  });

  function purchasePoFileSections(row){
    const currentFiles=purchaseCurrentDocuments(row).filter(doc=>doc.type==='PO');
    const current=currentFiles.length===1?currentFiles[0]:null;
    const previous=purchasePoFiles(row).filter(doc=>doc.superseded||doc.invalidated||
      (doc.contentVersion&&doc.contentVersion!==row.contentVersion))
      .sort((a,b)=>(Date.parse(b.uploadedAt)||0)-(Date.parse(a.uploadedAt)||0));
    const status=revisedPdf(row)?'<button type="button" class="btn" data-po-view="'+esc(row.taskIds[0])+'">View latest P.O.</button>':purchasePoNeedsReissue(row)
      ?purchasePoReissueNotice('p')
      :'<p class="muted">No current P.O.</p>';
    return '<section class="po-doc-section po-current-file"><h3>Current P.O.</h3>'+
      (current?(row.documentStates?.PO?.state==='AVAILABLE'?currentPoStatus(current):'')+purchaseFileRecord(row,current)
        +(shareablePurchasePdf(row)?'<button type="button" class="btn" data-po-share="'+esc(row.id)+'" data-po-share-file="'+esc(current.fileId)+'">Share PDF</button><small role="status"></small>':''):status)+
      (!isPurchaseOrderLocked(row)&&row.state!=='HISTORY'&&!row.supplierAccount?.closed&&poData?.documentsConnected&&poData.documentTypes?.includes('PO')?
        '<button type="button" class="btn" data-po-upload="'+esc(row.id)+'" data-po-doc-type="PO">'+(current?'Replace P.O. PDF':'Upload P.O. PDF')+'</button>':'')+'</section>'+
      (previous.length?'<details class="po-doc-section po-review-changes po-previous-files"><summary>Previous versions · '+previous.length+
        '</summary>'+previous.map(doc=>purchaseFileRecord(row,doc)).join('')+'</details>':'');
  }
  function purchaseDocHelp(){return '<div id="poDocsInfo" class="po-doc-popover" popover="auto" role="note" aria-label="Document abbreviations"><dl class="po-doc-definitions"><dt>PO</dt><dd>Our Purchase Order</dd><dt>PI</dt><dd>Proforma Invoice / Sales Order from Supplier</dd><dt>DO</dt><dd>Delivery Order from Supplier</dd><dt>INV</dt><dd>Final Invoice from Supplier</dd><dt>CN</dt><dd>Credit Note from Supplier</dd></dl></div>';}
  function purchaseOrders(){
    const archive=view==='pohistory',all=poData?.orders||[],currentMonth=purchaseMonth(Date.now()),completedMonth=row=>purchaseMonth(row.completedAt||row.archivedAt),inScope=row=>archive?isArchivedPurchase(row)&&(!poHistoryMonth||completedMonth(row)===poHistoryMonth)&&(!poHistoryYear||completedMonth(row).startsWith(poHistoryYear+'-')):poTab==='HISTORY'?isArchivedPurchase(row)&&completedMonth(row)===currentMonth:row.state===poTab;
    const rows=all.filter(row=>inScope(row)&&(!poSupplier||row.supplierId===poSupplier)&&[row.number,row.customerName,row.supplierName,...row.documents.map(doc=>doc.number)].join(' ').toLowerCase().includes(poSearch.toLowerCase()));
    if(archive)rows.sort((a,b)=>String(b.completedAt||b.archivedAt||'').localeCompare(String(a.completedAt||a.archivedAt||'')));
    const months=[...new Set(all.filter(isArchivedPurchase).map(completedMonth).filter(Boolean))].sort().reverse();
    const titles=archive?['Closed On','P.O. No.','Supplier','Purchase For','Amount MYR','Result','Docs','History']:['Created On','P.O. &amp; Supplier','Purchase For','P.O. Amount MYR','Docs','Terms'];
    const mobile=archive&&mobileDashboard.matches;
    const search='<input id="poSearch" value="'+esc(poSearch)+'" placeholder="'+(mobile?'Search P.O., supplier or document':'Search P.O. / supplier / document no.')+'" aria-label="Search purchase orders">';
    const year=archive?'<select id="poHistoryYear" aria-label="Filter purchase history year"><option value="">'+(mobile?'All years':'All Years 全部年份')+'</option>'+[...new Set(months.map(m=>m.slice(0,4)))].map(value=>'<option value="'+value+'" '+(value===poHistoryYear?'selected':'')+'>'+value+'</option>').join('')+'</select>':'';
    const month=archive?'<select id="poHistoryMonth" aria-label="Filter purchase history month"><option value="">'+(mobile?'All months':'All months 全部月份')+'</option>'+months.filter(value=>!poHistoryYear||value.startsWith(poHistoryYear+'-')).map(value=>'<option value="'+esc(value)+'" '+(value===poHistoryMonth?'selected':'')+'>'+esc(value)+'</option>').join('')+'</select>':'';
    const supplier='<select id="poSupplier" aria-label="Filter purchase order supplier"><option value="">'+(mobile?'All suppliers':'All Suppliers 全部供应商')+'</option>'+data.suppliers.map(row=>'<option value="'+esc(row.id)+'" '+(row.id===poSupplier?'selected':'')+'>'+esc(row.shortName||row.name)+'</option>').join('')+'</select>';
    if(mobile)return mobileHistoryPage('purchase',rows,search,historyFields([['Year',year],['Month',month],['Supplier',supplier]]));
    const tools='<div class="po-tools">'+search+year+month+supplier+'<span class="muted">'+rows.length+' purchase orders</span></div>';
    return (archive?historyHeading('Purchase History 采购历史'):'<div class="heading"><h1>Purchase Order 采购单</h1></div>')+'<section class="panel po-workspace'+(archive?' archive-workspace':' po-submission-workspace')+'">'+(archive?'':('<div class="po-tabs">'+['ACTIVE','HISTORY'].map(tab=>'<button data-po-tab="'+tab+'" class="'+(poTab===tab?'active':'')+'">'+(tab==='ACTIVE'?'Active 处理中':'History 本月完成')+' <span>'+all.filter(row=>tab==='HISTORY'?isArchivedPurchase(row)&&completedMonth(row)===currentMonth:row.state===tab).length+'</span></button>').join('')+'</div>'))+
      tools+(poData?.customerNamesError?'<p class="note">'+esc(poData.customerNamesError)+'</p>':'')+(poLoadError?'<p class="error" role="alert">'+esc(poLoadError)+'</p>':'')+
      '<div class="tablewrap"><table class="po-ledger"><colgroup>'+(archive?[11,12,18,12,11,9,21,6]:[11,21,16,10,30,12]).map(w=>w===null?'<col>':'<col style="width:'+w+'%">').join('')+'</colgroup><thead><tr>'+titles.map(label=>'<th>'+label+(!archive&&label==='Docs'?' <button class="po-doc-help" id="poDocsHelp" popovertarget="poDocsInfo" aria-label="Document abbreviations">?</button>':'')+'</th>').join('')+'</tr></thead><tbody>'+ (rows.map(row=>{
        const state=purchaseStatus(row),docState=row.documentStatus.toLowerCase();
        if(!archive)return '<tr><td class="po-created">'+(row.createdAt?'<span class="po-created-age">'+esc(purchaseCreatedAge(row.createdAt))+'</span>'+esc(shortTime(row.createdAt)):'—')+'<small>'+(row.createdBy?'by '+esc(row.createdBy):'—')+'</small></td><td><button class="po-number-link" data-po-view="'+esc(row.taskIds[0])+'">'+esc(row.number)+'</button><small class="po-supplier">'+esc(row.supplierName||'—')+'</small>'+(row.procurementSavePending?'<small class="procurement-save-pending" role="status">Save pending 保存待恢复</small>':'')+'</td><td>'+purchaseFor(row)+'</td><td class="amount">'+num(row.amount)+'</td><td>'+purchaseDocs(row)+'</td><td><button type="button" class="po-term" data-po-term="'+esc(row.id)+'">'+esc(row.termDays==null?'Set terms':row.termDays===0?'Prepaid':row.termDays+' days')+'</button>'+purchaseDueDate(row)+'</td></tr>';
        const closed=row.completedAt||row.archivedAt,closedBy=row.invoiceCheck?.by||row.finance?.check?.by,finance=row.finance||{};
        return '<tr><td class="po-created">'+esc(closed?shortTime(closed):'Time not recorded')+'<small>'+esc(closedBy?'by '+closedBy:'Staff not recorded')+'</small></td><td><button class="po-number-link" data-archive-view="'+esc(row.id)+'">'+esc(row.number)+'</button></td><td>'+esc(row.supplierName||'—')+'</td><td>'+purchaseFor(row)+'</td><td><b>'+paymentMoney(finance.payableCents)+'</b><small>Net Amount</small><small>Paid '+paymentMoney(finance.paidCents)+'</small>'+(finance.supplierCreditCents>0?'<small>Supplier Credit '+paymentMoney(finance.supplierCreditCents)+'</small>':'')+'</td><td><span class="history-complete purchase-complete"><span aria-hidden="true">✓</span> Completed</span></td><td>'+archiveDocuments(row)+'</td><td><button class="po-number-link" data-po-history="'+esc(row.id)+'">History</button></td></tr>';

      }).join('')||'<tr><td colspan="'+titles.length+'" class="empty">'+(!poData?'正在读取采购单…':archive||poTab==='HISTORY'?'No completed purchases 尚无已完成收货、付款及财务最终确认的采购单。':'No purchase orders 尚无采购单')+'</td></tr>')+'</tbody></table></div>'+(!archive?purchaseDocHelp():'')+(poLoadError?'<button class="btn" id="retryPurchaseOrders">Retry 重新读取</button>':'')+'<div class="directory-footer"><span>'+(archive?'Completed purchase orders':'Purchase documents 采购文件')+(!archive&&poTab==='HISTORY'?' · '+currentMonth:'')+'</span><span>MYR</span></div></section>';
  }
  // Only an explicit payment submission stores a replacement. Viewing a revised PDF is read-only.
  let revisionBusy=false;
  const afterPdf=new WeakMap();
  function paymentContext(row){
    return JSON.stringify([row.id,row.number,row.company,row.supplierId,row.amount,row.taskIds,row.contentVersion,
      row.procurementRevision,row.paymentRequestRevision,row.termDays,row.procurementHandoff?.stage,
      row.finance?.paidCents,row.documents.filter(d=>d.type!=='PO').map(d=>[d.fileId,d.sha256,d.declaredCents,d.superseded,d.deletion])]);
  }
  async function savePurchasePayment(row,args,retainedDialog=null){
    const kind='PURCHASE_ORDER_SAVE_REQUEST',input=args.input;
    if(revisionBusy||savePending)return;
    if(!revisedPdf(row)||input.action==='SUPPLIER_PACKET'&&!input.submit)return mutate(kind,args,false,retainedDialog);
    const context=retainedDialog?.dialogContext||dialogContext,content=retainedDialog?.content||document.querySelector('#dialogContent');
    const valid=()=>Boolean(retainedDialog||modal.open&&content.isConnected&&context===dialogContext)&&company===row.company&&
      !row.taskIds.some(id=>allocationUi()?.sourceDirty(id));
    revisionBusy=true;
    const hint=content.querySelector('#dialogError');
    try{
      if(input.version!==row.version||!valid())throw Error('Save edits and refresh the order first.');
      if(!retainedDialog)freezeDialog(true);
      hint.textContent='Preparing the current P.O. PDF…';
      const pdf=await readOperation('PURCHASE_ORDERS_REQUEST',{previewTaskId:row.taskIds[0]});
      if(!valid()||savePending||pdf.id!==row.id||pdf.version!==input.version||!pdf.canIssue||!pdf.previewKey)
        throw Error(pdf.blocker||'P.O. changed. Refresh before submitting.');
      if(!mutate(kind,{input:{id:row.id,version:row.version,action:'ISSUE_PO',previewKey:pdf.previewKey}},false,retainedDialog))
        throw Error('Finish the current save first.');
      afterPdf.set(savePending,{row,args,valid,retainedDialog});
      return true;
    }catch(error){
      if(retainedDialog)throw error;
      if(content.isConnected&&context===dialogContext){hint.textContent=error.message;if(!savePending)freezeDialog(false);}
    }finally{revisionBusy=false;}
  }
  async function continuePayment(current,result){
    const {row,args,valid,retainedDialog}=afterPdf.get(current);
    if(revisionBusy)return;
    const targeted=canTargetPurchasePoCheck(row.company,row.id,row);
    revisionBusy=true;
    try{
      if(result.poId&&result.poId!==row.id)throw Error('Different P.O. returned.');
      const receipt=targeted?await readPurchasePoCheck(row.company,row.id,targeted):await readOperation('PURCHASE_ORDERS_REQUEST');
      const latest=receipt.orders?.find(item=>(!targeted||item.company===row.company)&&item.id===row.id);
      const doc=shareablePurchasePdf(latest);
      if(savePending!==current||!valid()||receipt.company!==row.company||!doc?.systemIssued||
         doc.contentVersion!==row.contentVersion||!latest.version||latest.procurementSavePending||
         isPurchaseOrderLocked(latest)||latest.cancelled||latest.state==='HISTORY'||
         latest.documentIssues?.some(i=>i.type==='PO'&&i.status!=='RESOLVED')||
         paymentContext(latest)!==paymentContext(row))throw Error('Check the current P.O. before submitting again.');
      const nextCache=targeted?replaceCachedPurchasePo(poData,latest,row.version):receipt;
      if(!nextCache)throw Error('Current P.O. cache changed. Reopen it before submitting.');
      afterPdf.delete(current);
      recordSaveTiming(current,'RECEIPT');
      poLoading=null;poData=nextCache;
      (retainedDialog?.dialogContext||dialogContext).version=latest.version;
      savePending=null;saveInFlight=false;saveCheckPending=false;saveAttemptCount=null;
      if(!mutate('PURCHASE_ORDER_SAVE_REQUEST',{input:{...args.input,version:latest.version}},false,retainedDialog))
        throw Error('Finish the current save first.');
    }catch(error){
      afterPdf.delete(current);
      if(savePending===current||!savePending){
        savePending=null;saveInFlight=false;saveCheckPending=false;saveOrigin=null;saveDialog=null;saveAttemptCount=null;
        const message='Payment request not submitted. '+error.message;
        document.querySelector('#companySelect').disabled=false;
        if(valid()){freezeDialog(false);saveButtonState(false);}
        cacheDraft();paintSaveTracker();showStatus(message,true);
        if(retainedDialog)restoreDocumentGuide(retainedDialog,message);
        else if(valid())document.querySelector('#dialogError').textContent=message;
        // A scoped read failure is not authorization to fetch the full P.O. list.
        if(!targeted)loadPurchaseOrders();
      }
    }finally{revisionBusy=false;}
  }
  function restoreDocumentGuide(snapshot,message){
    const reopen=()=>{
      modal.close();
      document.querySelector('#dialogContent').replaceWith(snapshot.content);
      modal.className=snapshot.className;
      dialogContext=snapshot.dialogContext;
      supplierContext=snapshot.supplierContext;
      snapshot.error.textContent=message;
      modal.showModal();
    };
    if(!modal.open)return reopen();
    showStatus(message,true);
    const button=document.createElement('button');
    button.type='button';button.className='btn';button.textContent='Review upload';
    button.onclick=reopen;status.append(button);
  }
  function documentGuideSave(row){
    return {note:showStatus,background:async(root,prepare,error,onQueued)=>{
      if(documentGuidePreparing||revisionBusy||savePending)return;
      if(busyStock()||allocationUi()?.backgroundSaving()){error.textContent='Finish the existing purchase save first.';return;}
      const content=root.closest('#dialogContent');
      if(!content||!modal.open)return;
      const snapshot={content,className:modal.className,dialogContext,supplierContext,error};
      const placeholder=document.createElement('div');placeholder.id=content.id;
      error.textContent='';
      documentGuidePreparing=true;
      document.querySelector('#companySelect').disabled=true;
      modal.close();
      content.replaceWith(placeholder);
      showStatus('Preparing documents for '+row.number+'…');
      try{
        const input={id:row.id,version:snapshot.dialogContext.version,...await prepare()};
        if(company!==row.company)throw Error('The active company changed.');
        const args={input};
        const payment=input.action==='REQUEST_PAYMENT'||input.action==='SUPPLIER_PACKET'&&input.submit;
        const queued=payment?await savePurchasePayment(row,args,snapshot):mutate('PURCHASE_ORDER_SAVE_REQUEST',args,false,snapshot);
        if(!queued)throw Error('The save did not start. Please try again.');
        onQueued?.();
      }catch(problem){restoreDocumentGuide(snapshot,problem.message);}
      finally{documentGuidePreparing=false;if(!savePending)document.querySelector('#companySelect').disabled=false;}
    }};
  }
  function purchaseOrderDialog(id,kind,docType='',options={}){
    const row=poData?.orders.find(row=>row.id===id);if(!row)return;dialogContext={kind:'purchaseOrder',poId:id,version:row.version,action:kind};
    const guided=window.purchaseDocumentGuides;
    if(['files','docs','upload','edit'].includes(kind)&&['PO','GRN'].includes(docType)){
      const save=documentGuideSave(row),busy=()=>documentGuidePreparing||!!savePending;
      const connected=Boolean(poData.documentsConnected&&poData.documentTypes?.includes(docType)||row.nativeSupplierPayment&&['PI','INV'].includes(docType));
      if(docType==='PO')return guided.openPo({row,formDialog,save,busy,connected,issueId:options.issueId,blocked:isPurchaseOrderLocked(row)||row.state==='HISTORY'||row.supplierAccount?.closed});
      const replace=options.replace||(!options.issueId&&purchaseCurrentDocuments(row).find(doc=>doc.type==='GRN'))||null;
      return guided.openGrn({row,formDialog,save,busy,connected,replace,issueId:options.issueId});
    }
    if(kind==='packet'||(['docs','upload'].includes(kind)&&['','PI','INV','INVOICE','REBATE','CN','OTHER'].includes(docType))){
      dialogContext.action='SUPPLIER_PACKET';
      const save=documentGuideSave(row);
      return window.supplierPacket.open({row,formDialog,section:docType,busy:()=>documentGuidePreparing||revisionBusy||!!savePending,
        requestCurrent:(root,error)=>{
          const quote=requestQuote(row,row.procurementHandoff?.submission?.paymentRequest?.creditNotes||[]);
          return save.background(root,()=>({action:'REQUEST_PAYMENT',requestedCents:quote.availableCents,purpose:'FULL',
            basisFileId:quote.bases[0]?.fileId,termDays:row.termDays??0,
            creditNotes:quote.credits.map(({fileId,basisFileId,treatment})=>({fileId,basisFileId,treatment})),
            reason:'Purchaser requested supplier payment.'}),error);
        },
        save:(root,prepare,error)=>save.background(root,async()=>({action:'SUPPLIER_PACKET',
          ...await prepare(),reason:'Purchaser saved supplier documents.'}),error)});
    }
    if(kind==='PAYMENT_REQUEST'||kind==='PAYMENT_REQUEST_EDIT'){
      const docs=purchaseCurrentDocuments(row),basis=docs.filter(doc=>['PI','SO','INV'].includes(doc.type)),handoff=row.procurementHandoff;
      const saved=handoff?.submission?.paymentRequest;
      if(handoff?.submitted&&kind==='PAYMENT_REQUEST'){
        const submission=handoff.submission,canEdit=purchaseRequestEditable(row),support=docs.find(doc=>doc.fileId===saved?.basisFileId);
        return formDialog('Payment Request',row.number,'<dl class="po-request-details"><dt>Status</dt><dd>'+esc(({SUBMITTED:'Submitted to Account',OWNED:'Reviewing',RETURN_REQUESTED:'Return requested',PROCESSING:'Payment processing',UNKNOWN:'Payment result requires reconciliation'})[handoff.stage]||handoff.stage)+'</dd><dt>Purpose</dt><dd>'+esc(({FULL:'Full Payment',DEPOSIT:'Deposit',PART:'Part Payment',BALANCE:'Balance'})[saved?.purpose]||'Not recorded')+'</dd><dt>Request Amount</dt><dd>MYR '+paymentMoney(saved?.requestedCents)+'</dd><dt>CN Applied</dt><dd>MYR '+paymentMoney(saved?.cnCents)+'</dd><dt>Supporting Document</dt><dd>'+esc(support? support.type+' · '+support.number:saved?.basisNumber||'Not recorded')+'</dd><dt>Payment Term</dt><dd>'+esc(saved? saved.termDays===0?'Cash':saved.termDays+' Days':'Not recorded')+'</dd><dt>Last Submitted</dt><dd>'+(submission?.at?esc(time(submission.at)):'Not recorded')+'</dd><dt>Submitted By</dt><dd>'+esc(submission?.by||'Not recorded')+'</dd></dl><p class="note">'+(canEdit?'Finance has not locked this P.O. yet.':'View only. Account has locked this request; a return is required before editing.')+'</p>','','po-payment-readonly',row.supplierName);
      }
      if(kind==='PAYMENT_REQUEST_EDIT'&&(!purchaseRequestEditable(row)||view!=='payments'&&!onMobilePo()&&!revisedPdf(row)))return;
      if(!basis.length)return;
      const quote=requestQuote(row,saved?.creditNotes||[]),paid=quote.paidCents,available=quote.availableCents,term=row.termDays??0;
      const request=kind==='PAYMENT_REQUEST_EDIT'?saved:null,selectedTerm=request?.termDays??term;
      const compare=Number.isFinite(row.amount)&&Number.isSafeInteger(available)?Math.abs(Math.round(row.amount*100)-available):null;
      const summary='<div id="wbCompare" class="'+(compare===null||compare>100?'wb-issue':'note')+'">P.O. MYR '+paymentMoney(Number.isFinite(row.amount)?Math.round(row.amount*100):null)+' · Difference '+(compare===null?'unavailable':'MYR '+paymentMoney(compare))+'</div>';
      return formDialog(handoff?.stage==='RETURNED'?'Resubmit payment request':request?'Update request':'Request payment',row.number,summary+'<div class="po-payment-summary"><div>Document Total<b>MYR '+paymentMoney(quote.documentCents)+'</b></div><div>CN and Rebate<b id="requestCnTotal">− MYR '+paymentMoney(quote.cnCents)+'</b></div><div>Paid<b>MYR '+paymentMoney(paid)+'</b></div><div>Requestable<b id="requestAvailable">MYR '+paymentMoney(available)+'</b></div></div><div class="po-payment-form"><label class="field">Payment Purpose<select id="poRequestPurpose">'+[['FULL','Full Payment']].map(([value,label])=>'<option value="'+value+'" '+(value===(request?.purpose||'FULL')?'selected':'')+'>'+label+'</option>').join('')+'</select></label><label class="field">Supporting Document<select id="poRequestBasis">'+quote.bases.map(doc=>'<option value="'+esc(doc.fileId)+'" '+(doc.fileId===request?.basisFileId?'selected':'')+'>'+esc(doc.type+' · '+doc.number)+'</option>').join('')+'</select></label><label class="field">Request Amount MYR<input id="poRequestAmount" readonly inputmode="decimal" placeholder="0.00" value="'+(Number.isSafeInteger(available)?((available)/100).toFixed(2):'')+'"></label><label class="field">Payment Term<select id="poRequestTerm">'+[...new Set([0,7,14,30,45,60,90,selectedTerm])].map(days=>'<option value="'+days+'" '+(days===selectedTerm?'selected':'')+'>'+(days===0?'Cash':days+' Days')+'</option>').join('')+'</select></label></div>'+quote.credits.map(cn=>'<div class="po-request-cn"><strong>'+esc(cn.type==='REBATE'?'Rebate':'CN')+' '+esc(cn.number)+' · MYR '+paymentMoney(cn.cents)+'</strong><small>'+(cn.confirmed?'Account verified':'Pending Account verification')+'</small><label>Against<select data-cn-basis="'+esc(cn.fileId)+'" aria-label="CN invoice '+esc(cn.number)+'"><option value="">Select document</option>'+quote.bases.map(doc=>'<option value="'+esc(doc.fileId)+'" '+(doc.fileId===cn.basisFileId?'selected':'')+'>'+esc(doc.type+' · '+doc.number)+'</option>').join('')+'</select></label><label>Treatment<select data-request-cn="'+esc(cn.fileId)+'" aria-label="CN treatment '+esc(cn.number)+'" '+(cn.confirmed?'disabled':'')+'><option value="DEDUCT" '+(cn.treatment==='DEDUCT'?'selected':'')+'>Deduct</option><option value="ALREADY_INCLUDED" '+(cn.treatment==='ALREADY_INCLUDED'?'selected':'')+'>Already included in Invoice</option></select></label></div>').join('')+(available===null?'<p class="error">Supporting document amounts require verification.</p>':'')+'<div id="paymentSubmitStatus" class="payment-submit-status" role="status" aria-live="polite" hidden></div><p class="note">All current invoices are included; PI is used only before a final invoice. Submission time is recorded automatically. Purchase can edit until Finance confirms and locks the P.O.</p>',nativePaymentEnabled(row)?'<button class="btn primary" id="submitPaymentRequest">'+(handoff?.stage==='RETURNED'?'Resubmit':request?'Update request':'Request payment')+'</button>':'<button class="btn" disabled>Connection pending</button>','po-payment',row.supplierName);
    }
    if(kind==='overview')return formDialog('P.O. Details',row.number,'<p>'+esc(purchaseStatus(row)[0])+'</p><table class="po-detail-actions"><tbody><tr>'+purchaseChaseCell(row,true)+'</tr></tbody></table>','<button class="btn" data-po-history="'+esc(row.id)+'">History</button>','po',row.supplierName);
    if(kind==='history'){poHistoryCategory='ALL';formDialog('P.O. History',row.number,'<div id="poHistoryEntries"></div>','','po-history',row.supplierName||row.supplierShortName);return drawPurchaseHistory(row);}
    if(kind==='files'){
      if(docType==='REQUEST'||docType==='GRN'||docType==='INVOICE'){
        const types=docType==='REQUEST'?['PI','SO','INV','REBATE']:docType==='GRN'?['GRN','DO']:['INV'];
        const current=row.docsWorkflow||{},open=row.state!=='HISTORY'&&!row.supplierAccount?.closed;
        const warnings=current.discrepancy&&docType!=='REQUEST'?'<p class="po-reissue-notice">GRN and Purchase Invoice differ</p>':'';
        const sections=types.map(type=>{
          if(type==='SO')return '';
          const group=type==='PI'?['PI','SO']:[type];
          const docs=row.documents.filter(doc=>group.includes(doc.type)&&doc.linked&&!doc.superseded);
          if(type==='DO'&&!docs.length)return '';
          const title={PI:'Proforma Invoice or Sales Order',INV:'Supplier Final Invoice',REBATE:'Sales Discount or Rebate',GRN:'Goods Received Note',DO:'Previous Delivery Order'}[type];
          const upload=!open||!['PI','INV','REBATE','GRN'].includes(type)||docType==='INVOICE'||type==='GRN'&&!current.receipt?'':'<button class="btn" data-po-upload="'+esc(row.id)+'" data-po-doc-type="'+type+'">'+(type==='GRN'?'Upload GRN':'Upload PDF')+'</button>';
          const quantity=type==='GRN'?'<small>Warehouse received · '+esc(current.receipt?.quantity??'—')+' CTN</small>':'';
          return '<section class="po-doc-section"><h3>'+title+'</h3>'+quantity+docs.map(doc=>purchaseFileRecord(row,doc)+(Number.isSafeInteger(doc.declaredCents)?'<small>MYR '+paymentMoney(doc.declaredCents)+'</small>':'')).join('')+upload+'</section>';
        }).join('');
        const proofs=(row.finance?.payments||[]).some(payment=>payment.confirmed&&(payment.proofs||[payment.proof]).some(file=>file?.linked&&!payment.deletedProofs?.some(removed=>removed.fileId===file.fileId)));
        const request=docType==='REQUEST'?(row.procurementHandoff?.submitted||open&&requestQuote(row).availableCents>0?'<button class="btn primary" data-po-request="'+esc(row.id)+'">'+(row.procurementHandoff?.submitted?'View request':'Request Payment')+'</button>':'')+(proofs?'<button class="btn primary" data-payment-proof="'+esc(row.id)+'">Payment Proof</button>':''):'';
        const footer=docType==='GRN'&&!current.receipt&&open?'<small>Awaiting Warehouse receipt</small>':'';
        const pi=docType==='INVOICE'&&current.pi?'<p>'+current.pi.quantity+' CTN · MYR '+paymentMoney(current.pi.cents)+'</p>':'';
        const issues=types.map(type=>purchaseDocumentIssues(row,type==='SO'?'':type)).filter((html,index)=>types[index]!=='SO').join('');
        return formDialog({REQUEST:'Payment Request',GRN:'Goods Received Note',INVOICE:'Purchase Invoice'}[docType],row.number,warnings+pi+issues+sections,request+footer,'po',row.supplierName);
      }
      const sections=[['PO'],['PI','SO'],['DO'],['INV'],['CN']].filter(types=>!docType||types.includes(docType))
        .map(types=>types[0]==='PO'?purchasePoFileSections(row):`<section class="po-doc-section"><h3>${({PO:'Our Purchase Order',PI:'Supplier PI',DO:'Supplier DO',INV:'Supplier Invoice',CN:'Supplier Credit Note'})[types[0]]}</h3>${row.documents.filter(doc=>types.includes(doc.type)).map(doc=>purchaseFileRecord(row,doc)).join('')||'<p class="muted">No files</p>'}</section>`).join('');
      const add=docType&&row.state!=='HISTORY'&&(!row.documentWorkflowV2||docType!=='CN')?'<button class="btn" data-po-upload="'+esc(row.id)+'" data-po-doc-type="'+esc(docType)+'">Add File</button>':'';
      const taskId=row.taskIds?.find(id=>data.tasks.some(task=>task.id===id));
      const review=docType==='PO'&&taskId&&row.state!=='HISTORY'&&!row.procurementLockReason&&purchasePoNeedsReissue(row)
        ?'<button class="btn primary" data-po-reissue-review="'+esc(taskId)+'">Review P.O.</button>':'';
      return formDialog('Supplier Files',row.number,purchaseDocumentIssues(row,docType)+sections,add+review,'po',row.supplierName||row.supplierShortName);
    }
    if(kind==='docs'){
      if(!docType)return formDialog('Upload Document',row.number,'<div class="po-document-choice">'+[['PO','PO'],['PI','PI'],['DO','DO'],['INV','INV'],['CN','CN']].map(([type,label])=>'<button class="btn" data-po-upload="'+esc(row.id)+'" data-po-doc-type="'+type+'">'+label+'</button>').join('')+'</div>','','po-upload',row.supplierName);
      const type=docType;if(!['PO','PI','SO','DO','INV','CN','GRN','REBATE'].includes(type))return;
      dialogContext.documentType=type;const label=({PI:'Payment Document',SO:'Sales Order',INV:'Final Invoice',CN:'Credit Note',REBATE:'Sales Discount'})[type]||type,amountRequired=['PI','SO','INV','CN','GRN','REBATE'].includes(type);
      return formDialog('Upload '+label,row.number,'<div class="form-grid po-upload-fields">'+(type==='PI'?'<label class="field">Document type<select id="poPaymentDocKind"><option value="PI">Proforma Invoice</option><option value="SO">Sales Order</option></select></label>':'')+(amountRequired?'<label class="field">Document date<input id="poSupplierDocDate" type="date"></label>':'')+(type==='GRN'?'<p>Warehouse received · '+esc(row.docsWorkflow?.receipt?.quantity??'—')+' CTN</p><p>Attach the Goods Received Note from AutoCount.</p>':'')+'<label class="field"><span class="field-title">Document No.</span><input id="poDocumentNumber" maxlength="120"></label>'+(amountRequired?'<label class="field"><span class="field-title">'+(type==='GRN'?'GRN Amount MYR':'Amount MYR')+'</span><input id="poDocumentAmount" inputmode="decimal" placeholder="0.00"></label>':'<input type="hidden" id="poDocumentAmount" value="">')+(type==='CN'?'<label class="field">Reason<select id="poCnReason"><option value="">Select reason</option><option value="DISCOUNT_REBATE">Discount or rebate</option><option value="SHORT_DELIVERY">Short delivery</option><option value="GOODS_DAMAGED">Damaged goods</option><option value="GOODS_EXPIRED">Expired goods</option></select></label>'+((row.cnRequirements||[]).length>1?'<label class="field">Related shortfall<select id="poCnCase"><option value="">Not related to a shortfall</option>'+row.cnRequirements.map(item=>'<option value="'+esc(item.caseId)+'">'+esc(warehouseFeedbackLabel((row.quantityCases||[]).find(c=>c.id===item.caseId)?.warehouseFeedback?.reason)||'Receiving shortfall')+' · '+esc(item.quantity)+' CTN</option>').join('')+'</select></label>':''):'')+'<label class="field"><span class="field-title">PDF, JPG, PNG or WebP</span><input type="file" id="poDocumentFile" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"></label></div>',nativeDocumentEnabled(row,type)?'<button class="btn primary" id="uploadPurchaseDocument">Upload</button>':'<p>Upload connection pending</p>','po-upload',row.supplierName||row.supplierShortName);
    }
    if(['SUBMIT_FINANCE','WITHDRAW_FINANCE','REQUEST_RETURN'].includes(kind))return formDialog(({SUBMIT_FINANCE:'Submit to Finance',WITHDRAW_FINANCE:'Withdraw Submission',REQUEST_RETURN:'Request Return'})[kind],row.number,`<p>${esc(row.supplierName)} · MYR ${num(row.amount)} · ${row.taskIds.length} lines</p><p>${kind==='SUBMIT_FINANCE'?'Confirm the saved P.O. details. Submitting locks Purchase edits.':kind==='WITHDRAW_FINANCE'?'You can edit and resubmit after withdrawing this request.':'The request stays locked until Finance reviews and returns it.'}</p>${kind==='SUBMIT_FINANCE'?'<label><input id="poUrgent" type="checkbox"> Urgent</label>':''}<label class="field">Reason<textarea id="poChangeReason" maxlength="2000" rows="2"></textarea></label>`,'<button class="btn primary" id="savePurchaseOrderMeta">Confirm</button>','po');
    if(kind==='TERM'){
      const options=[0,7,14,30,45,60,90],current=row.termDays,locked=row.procurementHandoff?.editable===false;
      if(Number.isSafeInteger(current)&&!options.includes(current))options.push(current);
      const placeholder=current==null?'<option value="" selected>Select Payment Term</option>':'';
      formDialog('Payment Term',row.number,'<label class="field">Select Payment Term<select id="poTermDays" '+(locked?'disabled':'')+'>'+placeholder+options.map(days=>'<option value="'+days+'" '+(days===current?'selected':'')+'>'+(days===0?'Cash':days+' Days')+'</option>').join('')+'</select></label>'+(locked?'<p class="note">Finance has locked these terms.</p>':''),'<button class="btn primary" id="savePurchaseOrderMeta" disabled>Save</button>','po-term',row.supplierName);
      const select=document.querySelector('#poTermDays'),save=document.querySelector('#savePurchaseOrderMeta');
      select.addEventListener('change',()=>{save.disabled=locked||select.value===''||Number(select.value)===current;});
      return;
    }
    const chase=kind==='CHASE';formDialog(chase?'Chase Payment':'Supplier Payment Term',row.number,`<p>${chase?(row.chasePayment?'Turn off payment reminders for this P.O.':'Ask Finance to prioritize payment for this P.O.'):'Payment terms start on the invoice date. Zero days means advance payment.'}</p>${chase?'':`<label class="field">Term in days<input id="poTermDays" type="number" min="0" max="3650" value="${row.termDays??''}"></label>`}<label class="field">Reason<textarea id="poChangeReason" maxlength="2000" rows="2"></textarea></label>`,'<button class="btn primary" id="savePurchaseOrderMeta">Save</button>','po');
  }
  async function uploadPurchaseDocument(){
    if(savePending){saveMessage();return;}
    const context=dialogContext,row=poData?.orders.find(row=>row.id===context?.poId),file=document.querySelector('#poDocumentFile')?.files?.[0],error=document.querySelector('#dialogError');
    const type=document.querySelector('#poPaymentDocKind')?.value||context.documentType,date=document.querySelector('#poSupplierDocDate')?.value||'',number=document.querySelector('#poDocumentNumber').value.trim(),reason=(context.replaceFileId?'Updated ':'Uploaded ')+type+' document '+number;
    const rawAmount=dialogMoneyValue(document.querySelector('#poDocumentAmount')),declaredCents=/^\d{1,10}(\.\d{1,2})?$/.test(rawAmount)?Math.round(Number(rawAmount)*100):null;
    if(['INV','PI','SO','CN','GRN','REBATE'].includes(type)&&!(declaredCents>0)){error.textContent=type==='GRN'?'Enter the AutoCount GRN amount in MYR.':'Enter the supplier invoice or credit note amount in MYR.';return;}
    if(!row||(!file&&!context.replaceFileId)||!number){error.textContent='Enter the required document details and select a PDF or JPG.';return;}
    const cnReason=document.querySelector('#poCnReason')?.value,cnCaseId=cnReason==='DISCOUNT_REBATE'?'':document.querySelector('#poCnCase')?.value||((row.cnRequirements||[]).length===1?row.cnRequirements[0].caseId:''),cnCase=(row.cnRequirements||[]).find(item=>item.caseId===cnCaseId);
    if(type==='CN'&&(!cnReason||cnReason==='DISCOUNT_REBATE'&&cnCaseId||cnReason!=='DISCOUNT_REBATE'&&(row.cnRequirements||[]).some(item=>item.pending)&&!cnCase)){error.textContent='Select a CN reason and its related shortfall. Discount CNs cannot clear a receiving shortfall.';return;}
    const button=document.querySelector('#uploadPurchaseDocument'),originalLabel=button.textContent,feedback=document.querySelector('#operationStatus');button.disabled=true;button.textContent='Reading PDF…';if(feedback){feedback.hidden=false;feedback.innerHTML='<span class="payment-submit-spinner" aria-hidden="true"></span><div><strong>Reading PDF…</strong><small>Preparing the selected file for upload.</small></div>'; }
    try{
      const bytes=file?new Uint8Array(await (await window.localDocuments.selected(file)).arrayBuffer()):new Uint8Array();
      let binary='';for(let offset=0;offset<bytes.length;offset+=16384)binary+=String.fromCharCode(...bytes.subarray(offset,offset+16384));
      if(dialogContext!==context||!modal.open)return;
      button.textContent=originalLabel;mutate('PURCHASE_ORDER_SAVE_REQUEST',{input:{id:row.id,version:context.version,action:'DOCUMENT',type,date,number,reason,declaredCents,...(type==='GRN'?{receiptQuantity:row.docsWorkflow?.receipt?.quantity,receiptVersion:row.docsWorkflow?.receipt?.version}:{}),...(type==='CN'?{cnReason,...(cnCase?{receiptCaseId:cnCase.caseId,receiptCaseSignature:cnCase.signature,receiptDecisionRevision:cnCase.decisionRevision}:{})}:{}),...(file?{base64:btoa(binary)}:{}),...(context.replaceFileId?{replaceFileId:context.replaceFileId}:{}),...(context.issueId?{issueId:context.issueId}:{})}});
    }catch(problem){error.textContent=problem.message;}finally{if(!savePending){button.disabled=false;button.textContent=originalLabel;if(feedback)feedback.hidden=true;}}
  }
  document.addEventListener('purchase-open-document-step',event=>{
    const {id,type}=event.detail||{};
    const row=poData?.orders.find(item=>item.id===id);
    if(savePending||!row||row.supplierAccount?.closed||!['INV','GRN'].includes(type))return;
    if(type==='GRN'&&!row.docsWorkflow?.receipt)return mobilePoDetail(id,'receipt');
    return purchaseOrderDialog(id,'docs',type);
  });
  document.addEventListener('click',event=>{
    const picker=document.querySelector('.task-customer-picker[open]');if(picker&&!picker.contains(event.target))picker.open=false;
    const proofLink=event.target.closest('a[data-payment-read]');
    if(proofLink){const row=poData?.orders.find(row=>row.id===proofLink.dataset.paymentPo),notice=row?.paymentHandoff?.notices?.find(n=>n.paymentId===proofLink.dataset.paymentRead);if(row&&notice&&!notice.acknowledgement&&!savePending)mutate('PURCHASE_ORDER_SAVE_REQUEST',{input:{id:row.id,version:row.version,action:'ACK_PAYMENT',paymentId:notice.paymentId,reason:'Purchaser acknowledged the payment notification.'}});return;}
    const control=event.target.closest('button');
    if(!control){
      if(window.matchMedia('(max-width:640px)').matches&&!event.target.closest('input,select,a,label'))event.target.closest('.active-order-table tr[data-mobile-task]:not(.source-row)')?.querySelector('[data-plan-task]')?.click();
      return;
    }
    if(control.dataset.splitOrigin){const plan=data?.shipmentPlans?.find(plan=>plan.id===control.dataset.splitOrigin),task=data?.tasks.find(task=>task.id===control.dataset.splitTask);if(!plan||!task||editingTask())return;const quantities=plan.batches.flatMap(batch=>batch.lines.filter(line=>line.taskId===task.id).map(line=>line.quantity));formDialog('Order Split',task.barcode,'<p><b>'+esc(task.name)+'</b></p><p>'+esc(task.ord)+' → '+esc(quantities.join(' + '))+' CTN</p><p>By '+esc(plan.by)+'<br>'+esc(time(plan.at))+'</p><p>Original order: '+esc(task.orderId)+'</p>','','task');modal.classList.add('split-origin-dialog');return;}
    if(control.id==='openSupplierInquiry'&&view==='active'){
      inquiry={company,customer:activeCustomer,selected:new Set(),rows:new Map()};return render();
    }
    if(control.id==='closeSupplierInquiry'){inquiry=null;return render();}
    if(control.id==='copySupplierInquiry')return copySupplierInquiry();
    if(control.id==='viewPendingSave')return viewPendingSave();
    if(control.id==='retryPendingSave'&&purchaseSaveCheck?.request===savePending&&purchaseSaveCheck.exhausted)return saveMessage();
    if(control.closest('.mobile-stock-batch-actions')||(!modal.open&&['confirmOpeningLots','confirmCustomerAllocation'].includes(control.id)))return;
    if(control.id==='discardSupplierAllocation'&&allocationUi()?.click(control))return;
    const stockId=control.dataset.customerAllocate||control.dataset.stockFeedback;
    const splitId=control.dataset.planTask||control.dataset.planSource;
    if((stockId||splitId)&&productBusy(stockId||splitId))return;
    if(stockId&&allocationUi()?.pendingSource(stockId))return showStatus('Saving this product’s supplier plan…');
    const editingDuringSplitSave=(allocationUi()?.backgroundSaving()||stockWriting())&&(splitId||stockId||
      ['confirmOpeningLots','confirmCustomerAllocation','chooseEarlyAllocation'].includes(control.id)||
      modal.classList.contains('supplier-allocation-dialog')&&['discardSupplierAllocation','applySupplierAllocation'].includes(control.id));
    const anotherShortReceipt=savePending?.stopWaitingPreview&&(control.hasAttribute('data-short-receipt-confirm')||
      control.id==='saveReceiptDecision'&&dialogContext?.shortReceiptConfirmation);
    if(savePending&&!anotherShortReceipt&&!editingDuringSplitSave&&!['closeModal','refresh','saveEdits','savePrices','saveOrder'].includes(control.id)&&!['activeWork','dashboardCategory','dashboardSelect','dashboardClose','supplierShipmentAlert','view','customer','expandTask','poTab','poHistory','poDocs','paymentProof','progressTask','poView','archiveView','path','cost','stage','unavailable'].some(key=>control.dataset[key]!=null)&&!['retryPurchaseOrders','clearSelection','riskFilter','poDocsHelp'].includes(control.id)){showStatus(saveDiagnostic(savePending,'You can browse while the existing save is confirmed.'),true);return;}


    if(control.dataset.dashboardCategory!==undefined){dashboardCategory=control.dataset.dashboardCategory;dashboardSelected='';return render();}
    if(control.dataset.activeProgress!==undefined){
      const index=Number(control.dataset.activeProgress);if(!Number.isInteger(index)||index<0||index>6)return;
      const rows=roomRows().filter(row=>row.supplierId&&row.procurement?.revision&&row.procurement.totalCtn>0),stateLabels={complete:'Completed',pending:'Pending',problem:'Issue'};
      const body=rows.map(row=>{const state=window.purchaseTaskGrid.progressStates([row],poData?.orders||[])[index];return '<section class="pd-supplier-alert-item"><div><small>'+esc(row.barcode)+'</small><strong>'+esc(row.name)+'</strong><small>'+esc(supplierName(row.supplierId))+' · '+esc(data.customers.find(c=>c.id===row.customerId)?.shortName||data.customers.find(c=>c.id===row.customerId)?.name||row.customerId)+'</small><p class="ao-stage-state '+state+'">'+esc(stateLabels[state])+'</p></div><button class="btn progress-source-button '+state+'" data-progress-task="'+esc(row.id)+'" data-progress-index="'+index+'" data-progress-is-source="true">View →</button></section>';}).join('');
      return formDialog((index+1)+' · '+window.purchaseTaskGrid.labels[index].split(' / ')[0],company,'<div class="pd-supplier-alerts">'+(body||'<p>No saved supplier sources</p>')+'</div>','','task');
    }
    if(control.dataset.activeNotice){
      const key=control.dataset.activeNotice,rows=activeOrderNotices(roomRows())[key];if(!rows)return;
      const body=key==='incoming'?window.purchaseDashboard.supplierAlertDetails(rows,row=>activeNoticeRowButton(row,key)):'<div class="pd-supplier-alerts">'+rows.map(row=>'<section class="pd-supplier-alert-item"><div><small>'+esc(row.barcode)+'</small><strong>'+esc(row.name)+'</strong><small>'+esc(row.noticeUnassigned?'Unassigned':supplierName(row.supplierId))+' · '+esc(data.customers.find(c=>c.id===row.customerId)?.shortName||data.customers.find(c=>c.id===row.customerId)?.name||row.customerId)+'</small><p>'+qtyDigits(row.procurement.totalCtn)+' CTN</p></div>'+activeNoticeRowButton(row,key)+'</section>').join('')+'</div>';
      return formDialog(key==='incoming'?'Incoming Alert':'Pending P.O.',company,rows.length?body:'<p>No pending work</p>','','task');
    }
    if(control.dataset.activeNoticeRow&&view==='active'){
      const row=roomRows().find(item=>item.id===control.dataset.activeNoticeRow);if(!row)return;
      const rootId=row.customerDemandTaskId||row.id;
      if(!visibleRoomRows(roomRows()).some(item=>!item.procurementSource&&item.id===rootId)){query='';supplierFilter='';riskFilter=false;}
      allocationFilter=false;modal.close();render();
      const rows=[...document.querySelectorAll('#taskRows tr[data-id],#taskRows tr[data-source-id]')];
      const target=(control.dataset.activeNoticeRemaining?[...document.querySelectorAll('#taskRows tr[data-waiting-for]')].find(el=>el.dataset.waitingFor===rootId):null)||rows.find(el=>el.dataset.sourceId===row.id)||rows.find(el=>el.dataset.id===rootId);
      if(target){rows.forEach(el=>el.classList.remove('highlight'));target.classList.add('highlight');target.scrollIntoView({block:'center',behavior:'instant'});setTimeout(()=>target.classList.remove('highlight'),3000);}
      return;
    }
    if(control.dataset.supplierShipmentAlert){const id=control.dataset.supplierShipmentAlert,tasks=data.tasks.filter(task=>task.supplierId===id),alerts=window.purchaseDashboard.supplierAlertSources(tasks),title=alerts.length&&alerts.every(item=>item.receipt)?'Warning! Receiving exception':'Shipment alerts';return formDialog(title,supplierName(id),window.purchaseDashboard.supplierAlertDetails(tasks),'','task');}
    if(control.dataset.dashboardClose){dashboardSelected='';return render();}
    if(control.dataset.dashboardSelect){dashboardSelected=control.dataset.dashboardSelect;return render();}
    if(control.dataset.dashboardAction!==undefined){const entry=window.purchaseDashboard.model(data,poData?.orders||[]).entries[Number(control.dataset.dashboardAction)];if(entry){if(entry.action==='stock')window.masterStockExceptions?.open();else dashboardEntryAction?.(entry);}return;}
    if(control.dataset.poTab){poTab=control.dataset.poTab;return render();}
    if(control.id==='retryPurchaseOrders'){poLoadError='';loadPurchaseOrders();return render();}
    if(control.hasAttribute('data-mobile-history-more')&&mobileDashboard.matches&&['pohistory','history'].includes(view)){
      mobileHistoryLimit+=mobileHistoryBatch;
      return render();
    }
    if(control.dataset.mobilePoFilter&&onMobilePo()){
      const previousHistory=purchaseHistoryView();
      mobilePoFilter=control.dataset.mobilePoFilter;
      render();refreshOnHistoryTransition(previousHistory);return;
    }
    if(control.dataset.lanePdf){
      const row=poData?.orders.find(item=>item.id===control.dataset.laneOrder);
      const file=row&&purchaseCurrentDocuments(row).find(item=>item.fileId===control.dataset.lanePdf);
      if(file)return openPoDocumentPreview(control,row,file);
      return;
    }
    if(control.dataset.mobilePoShortage){
      const row=poData?.orders.find(item=>item.id===control.dataset.mobilePoShortage);
      if(!row)return;
      const cases=mobileReceiptCases(row).filter(item=>item.quantity>0&&item.status!=='RESOLVED');
      if(cases.length===1&&data.tasks.some(task=>task.quantityCases?.some(item=>item.id===cases[0].id)))return quantityCaseEditor(cases[0].id);
      return mobilePoDetail(row.id,'receipt');
    }
    if(control.dataset.archiveCurrentPo){
      return mobilePoDetail(control.dataset.archiveCurrentPo,'po');
    }
    if(control.dataset.archivedOriginal)
      return openArchivedPoA4(control.dataset.archivedOriginal);
    if(control.dataset.mobilePoOpen){
      const id=control.dataset.mobilePoOpen, section=control.dataset.mobilePoSection;
      const row=poData?.orders.find(item=>item.id===id);
      const label=control.getAttribute('aria-label')||control.textContent.trim();
      const restored=section==='po'&&restoredPurchasePdf(row);
      if(restored){
        control.dataset.laneOrder=row.id;
        control.dataset.lanePdf=restored.fileId;
        return openPoDocumentPreview(control,row,restored);
      }
      if(row&&section==='po'&&row.archivedOriginalAvailable===true&&company==='NCT'){
        return openArchivedPoA4(id,true);
      }
      if(row&&section==='po'&&!shareablePurchasePdf(row)&&!revisedPdf(row)&&!isPurchaseOrderLocked(row))
        return purchaseOrderDialog(id,'docs','PO');
      if(row&&section==='receipt'&&row.docsWorkflow?.receipt&&['GRN','Upload GRN'].includes(label))
        return purchaseOrderDialog(id,'docs','GRN');
      if(row&&section==='docs'&&['Supplier doc','Supplier documents','Proforma','Final Inv.'].includes(label))
        return purchaseOrderDialog(id,'packet',label==='Proforma'?'PI':label==='Final Inv.'?'INV':'');
      return mobilePoDetail(id,section);
    }
    if(control.dataset.desktopStock){
      const next=control.dataset.desktopStock;
      if(desktopStockTab===next)return;
      if(window.masterStockExceptions?.isPanelEditing?.())return showStatus('Finish or go back from the current stock issue before switching views.',true);
      desktopStockTab=next;return render();
    }
    if(control.dataset.paymentFilter){paymentFilter=control.dataset.paymentFilter;return render();}
    if(control.dataset.archiveView){const row=poData?.orders.find(r=>r.id===control.dataset.archiveView&&r.state==='HISTORY');if(!row)return;const f=row.finance||{};return formDialog('Completed Purchase',row.number,'<dl class="po-request-details"><dt>Net Amount</dt><dd>MYR '+paymentMoney(f.payableCents)+'</dd><dt>Cash Paid</dt><dd>MYR '+paymentMoney(f.cashPaidCents)+'</dd><dt>Refund</dt><dd>MYR '+paymentMoney(f.refundCents)+'</dd><dt>Credit Applied</dt><dd>MYR '+paymentMoney(f.creditAppliedCents)+'</dd><dt>Supplier Credit</dt><dd>MYR '+paymentMoney(f.supplierCreditCents)+'</dd><dt>Closed On</dt><dd>'+esc(row.completedAt?time(row.completedAt):'Not recorded')+'</dd></dl>','<button class="btn" data-po-history="'+esc(row.id)+'">History</button>','po-payment',row.supplierName);}
    if(control.dataset.followupChase)return followupChase(control.dataset.followupChase);
    if(control.id==='sendPaymentChase'){const row=poData?.orders.find(row=>row.id===dialogContext?.poId),reason=document.querySelector('#pfChaseReason')?.value;if(!row||row.chasePayment||followupState(row).tone!=='waiting'||!chaseReasons.includes(reason))return;return mutate('PURCHASE_ORDER_SAVE_REQUEST',{input:{id:row.id,version:dialogContext.version,action:'CHASE',enabled:true,reason}});}
    if(control.dataset.accountHistory)return accountHistory(control.dataset.accountHistory);
    if(control.dataset.paymentProof){paymentProofs(control.dataset.paymentProof);const row=poData?.orders.find(row=>row.id===control.dataset.paymentProof),notices=row?.paymentHandoff?.notices||[];if(notices.length===1&&!notices[0].acknowledgement&&!savePending)mutate('PURCHASE_ORDER_SAVE_REQUEST',{input:{id:row.id,version:row.version,action:'ACK_PAYMENT',paymentId:notices[0].paymentId,reason:'Purchaser acknowledged the payment notification.'}});return;}
    if(control.dataset.paymentAck){const row=poData?.orders.find(row=>row.id===control.dataset.paymentPo);if(!row)return;return mutate('PURCHASE_ORDER_SAVE_REQUEST',{input:{id:row.id,version:row.version,action:'ACK_PAYMENT',paymentId:control.dataset.paymentAck,reason:'Purchaser acknowledged the payment notification.'}});}
    if(control.id==='poDocsHelp')return;
    if(control.dataset.wbAdjust){
      const row=poData.orders.find(item=>item.id===control.dataset.wbAdjust);
      if(!row)return;
      const restored=control.matches('.wb-step,.po-mobile-step')&&restoredPurchasePdf(row);
      if(restored){
        control.dataset.laneOrder=row.id;
        control.dataset.lanePdf=restored.fileId;
        return openPoDocumentPreview(control,row,restored);
      }
      if(row.company==='NCT'&&row.poRevision&&row.financeRevision&&row.taskIds?.length&&shareablePurchasePdf(row)?.systemIssued===true)
        return reviewPo(row.taskIds[0]);
      if(window.poTaskLanes.deskFacts(row).locked)return;
      const lines=row.reviewLines||row.receiptLines||[];
      if(!lines.length)return mobilePoDetail(row.id,'po');
      const html=lines.map(line=>'<p><button class="btn" data-plan-source="'+esc(line.taskId)+'">'+esc(line.name||line.barcode||line.taskId)+' · '+esc(line.qty??line.planned)+' CTN · Edit plan</button></p>').join('');
      return formDialog('Edit P.O.',row.number,html+'<p class="note">Match this P.O. to the supplier document. Keep remaining cartons on a separate P.O. The PDF updates when you next open it or request payment.</p>','','po-payment-readonly',row.supplierName);
    }
    if(control.dataset.supplierPacket)return purchaseOrderDialog(control.dataset.supplierPacket,'packet');
    if(control.dataset.poRequest){
      const row=poData?.orders.find(item=>item.id===control.dataset.poRequest);
      const files=row?window.poTaskLanes.currentFiles(row):[];
      if(!row||!files.some(file=>file.type==='PO')||!files.some(file=>file.type==='PI'||file.type==='INV'))return;
      return purchaseOrderDialog(control.dataset.poRequest,row.procurementHandoff?.submitted?'PAYMENT_REQUEST':'packet');
    }
    if(control.dataset.poRequestEdit)return purchaseOrderDialog(control.dataset.poRequestEdit,'PAYMENT_REQUEST_EDIT');
    if(control.dataset.poHistory)return purchaseOrderDialog(control.dataset.poHistory,'history');
    if(control.dataset.poOverview)return purchaseOrderDialog(control.dataset.poOverview,'overview');
    if(control.dataset.poDelete){
      const row=poData?.orders.find(row=>row.id===control.dataset.poDelete),doc=row?.documents.find(doc=>doc.fileId===control.dataset.poFile);
      if(!doc||doc.uploadedByStaffId!==data.staff.staffId||!doc.deleteAllowed||!poData.documentDeletionConnected)return;
      dialogContext={kind:'purchaseOrder',poId:row.id,version:row.version,action:'DELETE_DOCUMENT',fileId:doc.fileId};
      return formDialog('Delete Document',row.number,'<p>'+esc(doc.name||doc.number)+'</p><p>Uploaded: '+(doc.uploadedAt?esc(shortTime(doc.uploadedAt)):'Time unavailable')+' · '+esc(doc.uploadedBy)+'</p><p>This removes the file from this PO and moves it to Google Drive Trash. The upload and deletion history remain.</p>','<button class="btn danger" id="deletePurchaseDocument">Delete</button>','po',row.supplierName);
    }
    if(control.id==='issuePurchaseOrder'){
      if(!savePending&&dialogContext?.kind==='issue-po')return mutate('PURCHASE_ORDER_SAVE_REQUEST',{input:{action:'ISSUE_PO',id:dialogContext.poId,version:dialogContext.version,previewKey:dialogContext.previewKey}});
      return;
    }
    if(control.id==='deletePurchaseDocument')return mutate('PURCHASE_ORDER_SAVE_REQUEST',{input:{id:dialogContext.poId,version:dialogContext.version,action:'DELETE_DOCUMENT',fileId:dialogContext.fileId,reason:'Uploader deleted the document.'}});
    if(control.dataset.poIssueReply||control.dataset.poIssueCorrect){
      const row=poData?.orders.find(r=>r.id===control.dataset.po),issue=(row?.documentIssues||[]).find(i=>i.id===(control.dataset.poIssueReply||control.dataset.poIssueCorrect)&&i.status==='OPEN');if(!issue)return;
      if(control.dataset.poIssueCorrect){if(row.documents.some(doc=>doc.fileId===issue.fileId&&doc.paymentBasisLocked))return;purchaseOrderDialog(row.id,'docs',issue.type==='SO'?'PI':issue.type,{issueId:issue.id});dialogContext.issueId=issue.id;dialogContext.documentType=issue.type;return;}
      dialogContext={kind:'purchaseOrder',poId:row.id,version:row.version,action:'DOCUMENT_ISSUE_RESPONSE',issueId:issue.id};
      return formDialog('Reply to Finance',row.number,'<p class="po-document-issue">'+esc(issue.type+' · '+issue.reason)+'</p><label class="field">Reply<textarea id="documentIssueReply" maxlength="2000" rows="3"></textarea></label><p class="note">Finance will review your reply before clearing the red warning.</p>','<button class="btn primary" id="sendDocumentIssueReply">Send Reply</button>','po',row.supplierName);
    }
    if(control.id==='sendDocumentIssueReply'){
      const reason=document.querySelector('#documentIssueReply')?.value.trim();if(!reason){document.querySelector('#dialogError').textContent='Please enter a reply.';return;}
      return mutate('PURCHASE_ORDER_SAVE_REQUEST',{input:{id:dialogContext.poId,version:dialogContext.version,action:'DOCUMENT_ISSUE_RESPONSE',issueId:dialogContext.issueId,reason}});
    }
    if(control.dataset.poDocs)return purchaseOrderDialog(control.dataset.poDocs,'files',control.dataset.poDocType||'');
    if(control.dataset.poEditDocument){
      const row=poData?.orders.find(item=>item.id===control.dataset.poEditOrder);
      const file=row&&purchaseCurrentDocuments(row).find(doc=>doc.fileId===control.dataset.poEditDocument);
      if(file?.paymentBasisLocked)return;
      if(file?.type==='INV')return purchaseOrderDialog(row.id,'packet','INV');
      if(!file||file.type!=='GRN')return;
      return purchaseOrderDialog(row.id,'edit','GRN',{replace:file});
    }
    if(control.dataset.poUpload)return purchaseOrderDialog(control.dataset.poUpload,'docs',control.dataset.poDocType||'');
    if(control.id==='uploadPurchaseDocument')return uploadPurchaseDocument();
    if(control.id==='submitPaymentRequest'){
      if(!nativePaymentEnabled(poData?.orders.find(item=>item.id===dialogContext?.poId))){document.querySelector('#dialogError').textContent='Payment request connection is pending.';return;}
      const row=poData.orders.find(row=>row.id===dialogContext.poId);
      if(!row||row.procurementHandoff?.submitted&&!purchaseRequestEditable(row)){document.querySelector('#dialogError').textContent='Account has locked this request. Refresh to view the latest status.';return;}
      const raw=dialogMoneyValue(document.querySelector('#poRequestAmount')),requestedCents=/^\d{1,10}(\.\d{1,2})?$/.test(raw)?Math.round(Number(raw)*100):null;
      if((!shareablePurchasePdf(row)&&!revisedPdf(row))||!Number.isFinite(row.amount)||Math.abs(requestedCents-Math.round(row.amount*100))>100){
        document.querySelector('#dialogError').textContent='Issue a current P.O. PDF and match the document amount within MYR 1.00 before requesting payment.';return;
      }
      if(!(requestedCents>0)){document.querySelector('#dialogError').textContent='Enter the request amount.';return;}
      return savePurchasePayment(row,{input:{id:dialogContext.poId,version:dialogContext.version,action:'REQUEST_PAYMENT',requestedCents,purpose:document.querySelector('#poRequestPurpose').value,basisFileId:document.querySelector('#poRequestBasis').value,creditNotes:[...document.querySelectorAll('[data-request-cn]')].map(el=>({fileId:el.dataset.requestCn,basisFileId:document.querySelector('[data-cn-basis="'+el.dataset.requestCn+'"]').value,treatment:el.value})),termDays:Number(document.querySelector('#poRequestTerm').value),reason:row.procurementHandoff?.submitted?'Purchaser updated supplier payment request.':'Purchaser requested supplier payment.'}});
    }
    if(control.dataset.poChase)return purchaseOrderDialog(control.dataset.poChase,'CHASE');
    if(control.dataset.poHandoff)return purchaseOrderDialog(control.dataset.poHandoff,control.dataset.handoffAction);
    if(control.dataset.poTerm)return purchaseOrderDialog(control.dataset.poTerm,'TERM');
    if(control.id==='savePurchaseOrderMeta'){if(dialogContext.action==='TERM'&&control.disabled)return;if(dialogContext.action==='TERM'&&!document.querySelector('#poTermDays').value.trim()){document.querySelector('#dialogError').textContent='Enter payment terms in days.';return;}const row=poData.orders.find(row=>row.id===dialogContext.poId),reason=dialogContext.action==='TERM'?'Payment term confirmed: '+(Number(document.querySelector('#poTermDays').value)===0?'Cash':document.querySelector('#poTermDays').value+' Days'):document.querySelector('#poChangeReason').value.trim();if(!reason){document.querySelector('#dialogError').textContent='Enter a reason.';return;}return mutate('PURCHASE_ORDER_SAVE_REQUEST',{input:{id:row.id,version:dialogContext.version,action:dialogContext.action,reason,...(dialogContext.action==='CHASE'?{enabled:!row.chasePayment}:dialogContext.action==='TERM'?{termDays:Number(document.querySelector('#poTermDays').value)}:dialogContext.action==='SUBMIT_FINANCE'?{urgent:document.querySelector('#poUrgent').checked}:{})}});}
    if(control.id==='refreshPurchaseHistory'&&pending&&!pending.timedOut&&!savePending)return;
    if(control.id==='refresh'||control.id==='refreshPurchaseHistory'){if(stockReading())return request(true,true,false);if(savePending){checkSaveReceipt(savePending);return;}if(allocationUi()?.awaitingReadback())return request(true,true,false);if(drafts.size||sequenceDraft){showStatus('请先保存或取消修改，再刷新。',true);return;}return data?request(true,false,Boolean(editingTask()),null,null,true):request();}
    if(control.id==='reviewDraft'){reviewAfterRefresh=true;return request();}
    if(control.id==='reapplyDraft'){if(displaySequenceDraft&&displayOrderVersion!==data.purchaseDisplayOrder?.[sequenceCustomerId]?.version){document.querySelector('#dialogError').textContent='Shipment lines changed. Cancel the move and try again. Price drafts are retained.';return;}for(const [id,item]of drafts){const current=data.tasks.find(row=>row.id===id);if(!current){document.querySelector('#dialogError').textContent='The original task is no longer available. Cancel this draft.';return;}item.version=current.editVersion;}if(sequenceDraft){const current=data.tasks.filter(row=>row.customerId===sequenceCustomerId&&!row.archived);if(current.length!==sequenceDraft.length||current.some(row=>!sequenceDraft.includes(row.id))){document.querySelector('#dialogError').textContent='The task list changed. Cancel the move and try again.';return;}sequenceVersions=Object.fromEntries(current.map(row=>[row.id,row.editVersion]));}draftConflict=false;cacheDraft();modal.close();return render();}
    if(control.id==='reviewSupplier'){return readOperation('PURCHASE_PROFILE_REQUEST',{supplierId:supplierContext.id}).then(current=>{supplierReview=current;const labels={companyName:'Company Name',shortName:'Short Name',registrationNo:'Registration',registrationNoNew:'Company Registration (New)',tinNo:'TIN No.',officeTel:'Phone',email:'Email',companyWebsite:'Website',address:'Office Address',warehouseAddress:'Warehouse Address',bankName:'Bank Name',bankAccountNo:'Account No.'};document.querySelector('#dialogError').innerHTML='<p>These are the saved values. Your draft is retained above. Check it before saving.</p><table class="rowlist">'+Object.entries(labels).map(([key,label])=>'<tr><th>'+label+'</th><td>'+esc(current[key])+'</td></tr>').join('')+'</table><p><b>Current Contacts</b><br>'+current.salesContacts.map(contact=>esc([contact.name,contact.role,contact.phone,contact.email].join(' · '))).join('<br>')+'</p><p><b>Current Brands</b><br>'+current.brands.map(esc).join(', ')+'</p><button class="btn" id="reapplySupplier">Keep my input and use this revision</button>';}).catch(error=>document.querySelector('#dialogError').textContent=error.message);}
    if(control.id==='reapplySupplier'){supplierContext.version=supplierReview.version;supplierContext.baseline=supplierFormFingerprint(supplierReview);updateSupplierSaveButton();document.querySelector('#dialogError').textContent=document.querySelector('#saveSupplier').disabled?'':'Draft reapplied. Select Save to confirm.';return;}

    if(control.id==='reviewPriceDraft')return reviewPriceDraft();
    if(['saveEdits','legacyDraftSave','savePrices','saveOrder'].includes(control.id))return saveEdits();
        if(control.dataset.expandTask){const id=control.dataset.expandTask;expandedTasks.has(id)?expandedTasks.delete(id):expandedTasks.add(id);return render();}
    if(control.dataset.sourcePoTask)return poDialog(control.dataset.sourcePoTask);
    if(control.dataset.poTask)return poDialog(control.dataset.poTask);
    if(control.hasAttribute('data-mobile-purchase-back')){document.querySelector('nav [data-view="dashboard"]')?.click();return;}
    if(control.hasAttribute('data-mobile-purchase-clear')){document.querySelector('#clearSelection')?.click();return;}
    if(control.hasAttribute('data-mobile-merge')){document.querySelector('#createSelectedPo')?.click();return;}
    if(control.id==='createSelectedPo'){if(inquiry)return;if(selectedDisplayRows.size){showStatus('母行勾选用于移动。开 PO 请展开并勾选真实供应商来源。',true);return;}if([...selected].some(key=>data.tasks.some(row=>row.customerDemandTaskId===key)&&!selectedSources.has(key))){showStatus('请展开供应商子行，勾选要合并的具体采购来源。',true);return;}const id=[...selected][0];if(!id){showStatus('请先勾选采购明细。',true);return;}return poDialog(id,true);}
    if(allocationUi()?.click(control))return;
    if(control.dataset.planSource){if(drafts.size||sequenceDraft||savePending&&!editingDuringSplitSave){showStatus('请先保存当前修改。',true);return;}return allocationUi()?allocationUi().open(control.dataset.planSource):purchasePlanEditor(control.dataset.planSource);}
    if(control.dataset.averageTask)return taskEditor(control.dataset.averageTask,'average');
    if(control.dataset.planTask){if(drafts.size||sequenceDraft){showStatus('请先保存当前成本或排列修改。',true);return;}if(allocationUi())return allocationUi().open(control.dataset.planTask,control.dataset.planBatch||'');const row=data.tasks.find(r=>r.id===control.dataset.planTask);return !row.procurementSource&&data.tasks.some(r=>r.customerDemandTaskId===row.id)?sourceEditor(row.id):purchasePlanEditor(row.id);}
    if(control.dataset.stockTask){if(!window.masterStockExceptions){showStatus('库存异常工作台尚未载入，请稍后重试。',true);return;}modal.close();return window.masterStockExceptions.open();}
    if(control.dataset.progressTask){
      const row=data.tasks.find(r=>r.id===control.dataset.progressTask),isSource=control.dataset.progressIsSource==='true',group=isSource?[row]:window.purchaseTaskGrid.sources(row,data.tasks),orders=poData?.orders||[],owners=['Purchase','Purchase + Finance','Finance','Warehouse','Purchase','Sales + Support','Warehouse'],states=isSource?window.purchaseTaskGrid.progressStates(group,orders):window.purchaseTaskGrid.summaryProgressStates(row,group,orders),cases=group.flatMap(item=>item.quantityCases||[]).filter(item=>item.status!=='RESOLVED'),stage=Number(control.dataset.progressIndex),index=Number.isInteger(stage)&&stage>=0&&stage<7?stage:0,remaining=isSource?0:window.purchaseTaskGrid.stockCoverage(row,data.tasks,data.allocations||[]).remaining,stateLabel=state=>state==='problem'?'Problem':state==='complete'?'Completed':'Pending';
      const sourceDetail=!isSource?'<h3 class="progress-source-heading">'+esc(window.purchaseTaskGrid.labels[index].split(' / ')[0])+' · Sources</h3><table class="rowlist progress-sources"><thead><tr><th>Supplier</th><th>Qty / CTN</th><th>Status</th><th></th></tr></thead><tbody>'+group.map(source=>{const state=window.purchaseTaskGrid.progressStates([source],orders)[index];return '<tr><td>'+esc(supplierName(source.supplierId))+'</td><td>'+qtyDigits(source.procurement?.totalCtn)+'</td><td class="progress-state '+state+'">'+stateLabel(state)+'</td><td><button class="btn progress-source-button '+state+'" data-progress-task="'+esc(source.id)+'" data-progress-index="'+index+'" data-progress-is-source="true">View source</button></td></tr>';}).join('')+(remaining?'<tr><td>To arrange</td><td>'+qtyDigits(remaining)+'</td><td class="progress-state pending">Pending</td><td><button class="btn progress-source-button pending" data-plan-task="'+esc(row.id)+'">Arrange</button></td></tr>':'')+'</tbody></table>':'<p class="progress-source-context">'+esc(supplierName(row.supplierId))+' · '+esc(window.purchaseTaskGrid.labels[index].split(' / ')[0])+'</p>'+(index===0?'<button class="btn progress-source-button '+states[0]+'" '+(row.po?'data-po-view':'data-source-po-task')+'="'+esc(row.id)+'">'+esc(row.po||'Enter P.O.')+'</button>':'');
      return formDialog('Progress',row.barcode,'<div class="progress-product"><span>'+esc(row.barcode)+'</span><strong>'+esc(row.name)+'</strong><span>'+esc(row.packing)+'</span></div>'+sourceDetail+'<table class="rowlist"><thead><tr><th>Stage</th><th>Status</th><th>Owner</th></tr></thead><tbody>'+window.purchaseTaskGrid.labels.map((label,i)=>'<tr class="'+(i===index?'current-progress ':'')+states[i]+'"><th>'+esc(label.split(' / ')[0])+'</th><td>'+stateLabel(states[i])+'</td><td>'+esc(owners[i])+'</td></tr>').join('')+'</tbody></table>'+cases.map(item=>'<p class="progress-blocker"><button class="btn" data-quantity-case="'+esc(item.id)+'">● '+qtyDigits(item.quantity)+' CTN</button> '+esc(item.owner||'PURCHASE')+' → '+esc((item.blocks||[]).join(' / '))+' · Pending or blocked departments</p>').join('')+'<button class="btn" data-path="'+esc(row.id)+'">History</button>');
    }

    if(control.id==='saveSupplier')return saveSupplier();
    if(control.id==='saveSpecial'){const parent=data.tasks.find(row=>row.id===document.querySelector('#specialSource').value);return mutate('PURCHASE_SAVE_REQUEST',{operation:'SPECIAL',input:{parentTaskId:parent.id,version:parent.editVersion,extraQty:Number(document.querySelector('#specialQty').value),reason:document.querySelector('#specialReason').value}});}
    if(control.dataset.sources){if(drafts.size||sequenceDraft){showStatus('请先保存当前成本或排列修改。',true);return;}return allocationUi()?allocationUi().open(control.dataset.sources):sourceEditor(control.dataset.sources);}
    if(control.id==='saveAdditionalSource'){
      const row=data.tasks.find(row=>row.id===dialogContext.taskId),supplierId=document.querySelector('#sourceSupplier').value,transportMode=document.querySelector('#sourceTransport').value,quantity=Number(document.querySelector('#sourceQty').value),prices=sourcePlanPrices(),reason=document.querySelector('#sourceReason').value.trim();
      if(!['SUPPLIER_DELIVER','SELF_COLLECT'].includes(transportMode)){document.querySelector('#dialogError').textContent='Choose Supplier Deliver or Self Collect.';return;}
      if(!supplierId||!Number.isSafeInteger(quantity)||quantity<1||!prices||Object.values(prices).some(value=>!Number.isFinite(value)||value<0)||!reason){document.querySelector('#dialogError').textContent='Enter supplier, quantity, cost, discount and reason.';return;}
      return mutate('PURCHASE_SAVE_REQUEST',{operation:'ADD_SOURCE',input:{parentTaskId:row.id,version:data.sourcesVersion,supplierId,transportMode,poNumber:'',draftPlan:true,quantity,prices,reason}});
    }
    if(control.dataset.qty||control.dataset.taskEdit)return taskEditor(control.dataset.qty||control.dataset.taskEdit);
    if(control.dataset.taskTab)return taskEditor(dialogContext.taskId,control.dataset.taskTab);
    if(control.dataset.quantityCase){
      if(drafts.size||sequenceDraft){showStatus('请先保存或取消当前编辑。',true);return;}
      const snapshot=receiptSnapshot(control.dataset.quantityCase);
      const rootId=snapshot&&(snapshot.row.customerDemandTaskId||snapshot.row.id);
      if(rootId&&pendingStopWaiting().has(rootId))return showStatus('Stop Waiting is already queued or saving for this product.');
      if(savePending&&!canConfirmShortReceipt(snapshot))return showStatus('The receipt has changed. Check the latest quantities after saving.');
      if(control.hasAttribute('data-short-receipt-confirm')&&canConfirmShortReceipt(snapshot))return shortReceiptConfirmation(snapshot);
      return quantityCaseEditor(control.dataset.quantityCase);
    }
    if(control.id==='viewFullReceiptDecision')return quantityCaseEditor(dialogContext.caseId);
    if(control.id==='refreshReceiptDecision'){
      if(control.disabled||!dialogContext?.receipt||savePending)return;
      requireReceiptReview('Reading current quantities…',true);
      return request(true,false,true,null,dialogContext);
    }
    if(control.id==='saveReceiptDecision'){
      const snapshot=dialogContext.receipt;
      if(control.disabled||snapshot?.shortage==null||!snapshot.version)return;
      const current=receiptSnapshot(dialogContext.caseId);
      if(dialogContext.shortReceiptConfirmation){
        if(!canConfirmShortReceipt(current)||stopWaitingApproval(current)!==stopWaitingApproval(snapshot))
          return requireReceiptReview('Quantities or status have changed.');
        return queueStopWaiting(current);
      }
      if(current?.key!==snapshot.key)return requireReceiptReview('Quantities or status have changed.');
      const {item}=snapshot,delivery=document.querySelector('#receiptSolution').value;
      if(item?.decision?.customerShortfallRoute==='SUPPORT_SPLIT')return;
      const chosen=[...document.querySelectorAll('input[name="receiptSupplierDecision"]:checked')];
      if(!item||delivery==='STOP'&&chosen.length!==1){document.querySelector('#dialogError').textContent='Please select one supplier response.';return;}
      const routeControl=document.querySelector('#shortfallRoute'),route=delivery==='STOP'?routeControl?.value:'';
      if(delivery==='STOP'&&routeControl&&!route){document.querySelector('#dialogError').textContent='Choose how to handle the customer shortage.';return;}
      const supplierDecision=delivery==='WAIT'?'PENDING':chosen[0].value;
      return mutate('PURCHASE_SAVE_REQUEST',{operation:'QUANTITY_CASE',input:{action:'DECIDE',id:item.id,version:snapshot.version,supplierDeliveryDecision:delivery,supplierDecision,...(route?{customerShortfallRoute:route}:{}),reason:delivery==='WAIT'?'Waiting for supplier to complete delivery':chosen[0].parentElement.textContent.trim()}});
    }
    if(control.id==='saveSourcingHandoff'){
      const row=data.tasks.find(row=>row.id===dialogContext.taskId),item=row?.quantityCases.find(item=>item.id===dialogContext.caseId);
      const choice=document.querySelector('#caseSourcingReason'),details=document.querySelector('#caseSourcingDetails'),error=document.querySelector('#dialogError');
      const sourcingReason=choice.value,reason=sourcingReason==='OTHER'?details.value.trim():'';
      if(!sourcingReason){error.textContent='Select a reason for Support.';document.querySelector('#sourcingReasonChoice').focus();return;}
      if(sourcingReason==='OTHER'&&!reason){error.textContent='Describe the reason for Support.';details.focus();return;}
      if(!canHandOffSourcing(row,item)){error.textContent='Coverage changed. Close and reopen this case.';return;}
      return mutate('PURCHASE_SAVE_REQUEST',{operation:'QUANTITY_CASE',input:{
        action:'DECIDE',id:item.id,version:dialogContext.caseVersion,customerDecision:'STOP',
        customerShortfallRoute:'SUPPORT_SPLIT',sourcingReason,...(reason?{reason}:{})
      }});
    }
    if(control.id==='saveQuantityCase'){

      const row=data.tasks.find(row=>row.id===dialogContext.taskId),item=row.quantityCases.find(item=>item.id===dialogContext.caseId),reason=document.querySelector('#caseReason').value.trim(),customerMessage=document.querySelector('#caseMessage').value.trim();
      if(!reason||!customerMessage){document.querySelector('#dialogError').textContent='Enter an internal reason and a customer update.';return;}
      const customerDecision=document.querySelector('#caseCustomer').value;
      const route=customerDecision==='STOP'&&document.querySelector('#sourceHandoffNote')?'SUPPORT_SPLIT':'';
      if(route&&!canHandOffSourcing(row,item)){document.querySelector('#dialogError').textContent='Coverage changed. Close and reopen this case.';return;}
      return mutate('PURCHASE_SAVE_REQUEST',{operation:'QUANTITY_CASE',input:{action:'DECIDE',id:item.id,version:route?dialogContext.caseVersion:data.quantityCasesVersion,customerDecision,...(route?{customerShortfallRoute:route}:{}),supplierDecision:item.kind==='RECEIPT'?document.querySelector('#caseSupplier').value:'NOT_APPLICABLE',expectedDate:document.querySelector('#caseDate').value,reason,customerMessage}});
    }
    if(control.dataset.shortage)return shortageEditor(control.dataset.shortage);
    if(control.id==='saveShortage'){const row=data.tasks.find(row=>row.id===dialogContext.taskId),reason=document.querySelector('#shortReason').value.trim(),customerMessage=document.querySelector('#shortMessage').value.trim();if(!reason||!customerMessage){document.querySelector('#dialogError').textContent='Enter an internal reason and a customer update.';return;}return mutate('PURCHASE_SAVE_REQUEST',{operation:'SHORTAGE',input:{action:'SHORTAGE',taskId:row.id,version:row.shortageVersion,customerDecision:document.querySelector('#shortCustomer').value,supplierDecision:document.querySelector('#shortSupplier').value,expectedDate:document.querySelector('#shortDate').value,financeRequired:document.querySelector('#shortFinance').checked,reason,customerMessage}});}
    if(window.purchaseCustomerAllocation){if(!window.purchaseCustomerAllocation.instance)window.purchaseCustomerAllocation.instance=window.purchaseCustomerAllocation.create({workspace:()=>data,dialog:formDialog,esc,quantity:qtyDigits,mutate,status:showStatus,queueStock,blocked:()=>Boolean(savePending&&!stockWriting()&&!detachedSplitSave()||drafts.size||sequenceDraft)});if(stockId&&stockJobs.get(stockId)?.phase==='problem')return reopenStock(stockId);if(window.purchaseCustomerAllocation.instance.handle(control))return;}
    if(control.dataset.allocate){showStatus('请刷新后使用客户库存分配入口。',true);return;}
    if(control.id==='editSupplierPlan')return supplierPlanEditor(dialogContext.taskId);
    if(control.id==='saveSupplierPlan'){const transportMode=document.querySelector('#planTransport').value;if(!['SUPPLIER_DELIVER','SELF_COLLECT'].includes(transportMode)){document.querySelector('#dialogError').textContent='Choose Supplier Deliver or Self Collect.';return;}const row=data.tasks.find(row=>row.id===dialogContext.taskId),totalCtn=Number(document.querySelector('#planTotal').value),reason=document.querySelector('#planReason').value.trim(),extraKind=document.querySelector('#planExtraKind').value,confirmExtra=document.querySelector('#planConfirmExtra').checked,supplierConfirmed=row.po?document.querySelector('#planSupplierConfirmed').checked:false;const planPrices=purchasePlanPrices(),planSupplier=document.querySelector('#planSupplier')?.value??row.supplierId;if(planPrices&&Object.values(planPrices).some(value=>!Number.isFinite(value)||value<0)){document.querySelector('#dialogError').textContent='Enter a valid cost and discount.';return;}if(!planPrices&&row.procurement?.revision&&totalCtn===row.procurement.totalCtn&&transportMode===row.procurement.transportMode){document.querySelector('#dialogError').textContent='The supplier quantity stayed the same.';return;}if(!Number.isSafeInteger(totalCtn)||totalCtn<1||totalCtn>9999||!reason){document.querySelector('#dialogError').textContent='Enter 1 to 9,999 CTN and a reason. Customer demand stays the same.';return;}if(totalCtn>sourceDemandCapacity(row)&&(!confirmExtra||!['FREE_GOODS','PAID_EXTRA'].includes(extraKind))){document.querySelector('#dialogError').textContent='Confirm the surplus and select FOC or additional purchase.';return;}if(row.po&&!supplierConfirmed){document.querySelector('#dialogError').textContent='Confirm the P.O. quantity with the supplier before selecting this checkbox.';return;}return mutate('PURCHASE_SAVE_REQUEST',{operation:'PLAN',input:{taskId:row.id,version:row.editVersion,planRevision:row.procurement?.revision||'',totalCtn,transportMode,reason,extraKind,confirmExtra,supplierConfirmed,...(planPrices?{supplierId:planSupplier,prices:planPrices,draftPlan:!row.po}:{})}});}
    if(control.id==='applyAverageCost'){const row=data.tasks.find(row=>row.id===dialogContext.taskId),cost=dialogMoneyValue(document.querySelector('#averageLineCost')),ctn=document.querySelector('#averageCartons').value.trim(),lineCost=Number(cost),cartons=Number(ctn),note=document.querySelector('#averageNote').value.trim();if(!cost||!ctn||!Number.isFinite(lineCost)||lineCost<0||!Number.isSafeInteger(cartons)||cartons<1||cartons>9999){document.querySelector('#dialogError').textContent='Enter a valid line cost and total cartons.';return;}return mutate('PURCHASE_SAVE_REQUEST',{operation:'AVERAGE_COST',input:{taskId:row.id,version:row.editVersion,lineCost,cartons,note}});}
    if(control.id==='saveTaskQty'){const row=data.tasks.find(row=>row.id===dialogContext.taskId),quantity=Number(document.querySelector('#taskNewQty').value),reason=document.querySelector('#taskQtyReason').value.trim();if(!document.querySelector('#taskNewQty').value.trim()||!Number.isSafeInteger(quantity)||quantity<1||quantity>=row.ord||quantity>9999||!reason){document.querySelector('#dialogError').textContent='Enter a lower quantity and a reason.';return;}return mutate('PURCHASE_SAVE_REQUEST',{operation:'QTY',input:{taskId:row.id,version:row.editVersion,quantity,reason}});}
    if(control.id==='savePo'){
      const poNumber=document.querySelector('#poNumber')?.value.trim()||'';
      const autoPoNumber=dialogContext.automaticNumber&&!poNumber;
      if(!savePending&&!autoPoNumber&&(!poNumber||/^(NCT|GHR)-PO-?$/i.test(poNumber))){document.querySelector('#dialogError').textContent='Enter the purchase order number after the company prefix.';return;}
      return mutate('PURCHASE_SAVE_REQUEST',{operation:'PO',input:{taskIds:dialogContext.taskIds,versions:Object.fromEntries(dialogContext.taskIds.map(id=>[id,data.tasks.find(row=>row.id===id).editVersion])),poNumber,...(autoPoNumber?{autoPoNumber:true}:document.querySelector('#poNumber')?.selectedOptions?.[0]?.dataset.poRevision?{poRevision:document.querySelector('#poNumber').selectedOptions[0].dataset.poRevision}:{})}});
    }
    if(control.id==='cancelOrder'||control.dataset.activeCancel){if(savePending)return;displaySequenceDraft=null;displayOrderVersion=null;selectedDisplayRows.clear();sequenceDraft=null;sequenceVersions=null;sequenceCustomerId='';cacheDraft();return render();}
    if(control.id==='cancelPrices'){if(savePending)return;drafts.clear();cacheDraft();return render();}
    if(control.id==='selectShownBrands'||control.id==='clearShownBrands'){for(const el of document.querySelectorAll('[data-brand]'))control.id==='selectShownBrands'?supplierContext.selected.add(el.dataset.brand):supplierContext.selected.delete(el.dataset.brand);return drawBrands();}
    if(control.id==='addSupplier'||control.dataset.editSupplier)return supplierEditor(control.dataset.editSupplier);
    if(control.id==='specialPurchase'){if(drafts.size||sequenceDraft){showStatus('请先保存或取消当前价格和排列修改。',true);return;}return specialDialog();}
    if(control.dataset.unavailable)return unavailable(control.dataset.unavailable);
    if(control.dataset.stage!==undefined){const stage=Number(control.dataset.stage);if(highlightTimer)clearTimeout(highlightTimer);for(const el of document.querySelectorAll('tr[data-id]')){const row=data.tasks.find(row=>row.id===el.dataset.id);el.classList.toggle('highlight',row&&stageIndex(row)>=0&&stageIndex(row)<=stage);}highlightTimer=setTimeout(()=>{for(const el of document.querySelectorAll('tr[data-id]'))el.classList.remove('highlight');highlightTimer=null;},3000);return;}
    if(control.id==='riskFilter'){const rows=roomRows().filter(row=>row.risk);return formDialog('Risk Review',rows.length+' rows',rows.length?'<table class="rowlist"><thead><tr><th>Row</th><th>DESCRIPTION</th><th>GP</th><th>RISK</th></tr></thead><tbody>'+rows.map(row=>'<tr><td>'+String(roomRows().indexOf(row)+1).padStart(3,'0')+'</td><td><b>'+esc(row.name)+'</b><small>'+esc(row.barcode)+'</small></td><td>—</td><td>'+esc(row.riskReason||'Receipt Risk')+'</td></tr>').join('')+'</tbody></table>':'<div class="note">No known high-risk transactions.<br>No known high-risk rows.</div>');}
    if(control.id==='clearSelection'){if(inquiry){inquiry.selected.clear();return render();}selectedDisplayRows.clear();selected.clear();selectedSources.clear();return render();}
    const reviewTask=control.dataset.poView||control.dataset.poReissueReview;
    if(reviewTask)return reviewPo(reviewTask);
    if(control.dataset.editPo){const first=data.tasks.find(row=>row.id===control.dataset.editPo);if(!first?.po)return;selected.clear();selectedSources.clear();data.tasks.filter(row=>row.po===first.po&&row.supplierId===first.supplierId).forEach(row=>selected.add(row.id));return poDialog(first.id,true);}

    if(control.id==='masterLogin'){window.parent.postMessage({type:'PURCHASE_LOGIN_REQUEST'},'*');return;}
    if(control.id==='retryTaskCost'){
      if(costRetry||savePending||drafts.size||sequenceDraft){showStatus('请先保存或取消当前修改。',true);return;}costRetry={company,taskId:control.dataset.taskId,requestId:crypto.randomUUID()};
      control.disabled=true;control.textContent='Refreshing cost…';document.querySelector('#companySelect').disabled=true;
      showStatus('Refreshing the reference cost. Saved prices are retained.');
      window.parent.postMessage({type:'PURCHASE_COST_RETRY_REQUEST',...costRetry},'*');
      const retry=costRetry;setTimeout(()=>{if(costRetry===retry){showStatus('Confirmation is pending. Refresh and check task history before continuing.',true);request();}},30000);return;
    }
    if(Object.prototype.hasOwnProperty.call(control.dataset,'customer')){const picker=document.querySelector('.task-customer-picker');if(picker)picker.open=false;selectedDisplayRows.clear();if(control.dataset.dashboardEntry==='true'){activeCustomer=control.dataset.customer;customerId='';view='active';}else{customerId=control.dataset.customer;view='room';}query='';supplierFilter='';stageFilter='';riskFilter=false;allocationFilter=false;selected.clear();selectedSources.clear();cacheDraft();return render();}
    if(control.dataset.view){
      if(view==='stock'&&control.dataset.view!=='stock'&&window.masterStockExceptions?.isPanelEditing?.())return showStatus('Finish or go back from the current stock issue before switching views.',true);
      const returnToActive=view!=='active'&&control.dataset.view==='active';
      const previousHistory=purchaseHistoryView();
      const previousScope=workspaceScope();
       view=control.dataset.view;cacheDraft();render({returnToActive});refreshOnHistoryTransition(previousHistory);
       if (!purchaseHistoryView() && !previousHistory && workspaceScope() !== previousScope) request(true);
       return;
    }
    const id=control.dataset.path;if(!id||!data)return;
    const row=data.tasks.find(task=>task.id===id);if(!row)return;
    const detail=`<p>Order：${esc(row.orderId)}</p><p>Sales submitted：${esc(time(row.submittedAt))} · ${esc(row.submittedByName)}</p><p>Master received：${esc(shortTime(row.masterReceivedAt))}</p>${row.history.map(item=>`<p class="live-path"><b>${esc(item.action)}</b><br>${esc(time(item.time))} · ${esc(item.actor)} · ${esc(item.result)}<br>${esc(item.message)}${item.changes?'<br>'+esc(JSON.stringify(item.changes)):''}</p>`).join('')}`;
    formDialog('Task Path',row.id,detail,'');
  });
  app.addEventListener('click',event=>{
    const row=event.target.closest('tr[data-desktop-po-row]');
    if(row&&!event.target.closest('button,a,input,select,label'))mobilePoDetail(row.dataset.desktopPoRow);
  });
  // A separate close listener avoids treating a modal close as a task operation.
  function focusSavedSource(){
    const taskId=returnSourceId;returnSourceId='';
    if(!taskId||view!=='active')return;
    const link=[...app.querySelectorAll('[data-source-po-task],[data-po-task]')].find(button=>
      (button.dataset.sourcePoTask||button.dataset.poTask)===taskId);
    const row=link?.closest('tr')||[...app.querySelectorAll('tr[data-source-id],tr[data-id]')].find(item=>
      (item.dataset.sourceId||item.dataset.id)===taskId);
    (link||row)?.scrollIntoView({block:'center',inline:link?'nearest':'start'});
    link?.focus({preventScroll:true});
  }
  modal.addEventListener('close',()=>{
    clearPoPreview();
    if(modal.open)return;
    modal.classList.remove('po-dialog');
    if(!data||savePending||!modal.classList.contains('supplier-allocation-dialog'))return;
    render();focusSavedSource();
  });
  document.addEventListener('click',event=>{if(event.target.closest('#closeModal')){if(allocationUi()?.requestClose?.())return;modal.close();modal.classList.toggle('supplier-dialog',false);modal.classList.toggle('special-dialog',false);}});
  modal.addEventListener('cancel',event=>{if(!event.defaultPrevented&&allocationUi()?.requestClose?.())event.preventDefault();});
  function previewAverageCost(){const cost=document.querySelector('#averageLineCost'),ctn=document.querySelector('#averageCartons'),result=document.querySelector('#averageResult');if(result)result.textContent=dialogMoneyValue(cost)&&ctn.value.trim()&&Number.isFinite(Number(cost.value))&&Number(cost.value)>=0&&Number.isSafeInteger(Number(ctn.value))&&Number(ctn.value)>0?'MYR '+num(Number(cost.value)/Number(ctn.value)):'—';}
  document.addEventListener('input',event=>{if(event.target.id.startsWith('sourcePrice-')||event.target.id==='sourceQty'){if(event.target.id==='sourcePrice-lpPc'){const row=data.tasks.find(row=>row.id===dialogContext.taskId);if(row.ea>0)document.querySelector('#sourcePrice-lpCtn').value=Number((Number(event.target.value)*row.ea).toFixed(2));}previewSourceCost();}});
  document.addEventListener('input',event=>{if(event.target.id.startsWith('planPrice-')||event.target.id==='planTotal'){if(event.target.id==='planPrice-lpPc'&&dialogContext?.taskId){const row=data.tasks.find(row=>row.id===dialogContext.taskId);if(row.ea>0)document.querySelector('#planPrice-lpCtn').value=Number((Number(event.target.value)*row.ea).toFixed(2));}previewPurchaseCost();}});
  document.addEventListener('input',event=>allocationUi()?.edit(event));
  document.addEventListener('change',event=>{if(event.target.id==='poRequestPurpose'||event.target.dataset?.requestCn||event.target.dataset?.cnBasis)refreshRequestQuote();});

  document.addEventListener('input',event=>{const el=event.target;if(dialogMoneyIds.includes(el.id))el.dataset.moneyUnset=el.value.trim()?'0':'1';if(dialogPriceIds.includes(el.id)){delete el.dataset.priceDisplay;delete el.dataset.priceOriginal;}},true);
  document.addEventListener('focusin',event=>{const el=event.target;if(dialogMoneyIds.includes(el.id)&&!el.readOnly&&!el.disabled)el.select();});
  document.addEventListener('focusout',event=>{if(dialogMoneyIds.includes(event.target.id))formatDialogMoney(event.target);if(dialogPriceIds.includes(event.target.id))formatDialogPrice(event.target);});
  document.addEventListener('focusout',event=>allocationUi()?.format(event));
  document.addEventListener('keydown',event=>allocationUi()?.keyDown(event));
  document.addEventListener('change',event=>allocationUi()?.edit(event));
  document.addEventListener('focusin',event=>{if(event.target.matches?.('.supplier-allocation [data-allocation-field]:not(select)'))event.target.select();});
  document.addEventListener('pointerdown',event=>{if(event.target.matches?.('.supplier-allocation [data-allocation-field]:not(select)')&&document.activeElement!==event.target){event.preventDefault();event.target.focus();event.target.select();}});
  document.addEventListener('input',event=>{if(['averageLineCost','averageCartons'].includes(event.target.id))previewAverageCost();if(['planTotal','planTransport','planReason','planExtraKind','planConfirmExtra','planSupplierConfirmed'].includes(event.target.id))previewPlan();});
  document.addEventListener('input',event=>{if(event.target.id.startsWith('planPrice-')||['planTotal','planTransport','planReason','planSupplierConfirmed'].includes(event.target.id))previewPurchaseCost();});
  document.addEventListener('change',event=>{if(['planSupplier','planSupplierConfirmed'].includes(event.target.id))previewPurchaseCost();});
  document.addEventListener('input',event=>{const prefix=event.target.id==='planPrice-lpCtn'?'planPrice':event.target.id==='sourcePrice-lpCtn'?'sourcePrice':null;if(!prefix)return;const row=data.tasks.find(row=>row.id===dialogContext.taskId);if(row.ea>0)document.querySelector('#'+prefix+'-lpPc').value=Number((Number(event.target.value)/row.ea).toFixed(4));prefix==='planPrice'?previewPurchaseCost():previewSourceCost();});
  document.addEventListener('input',event=>{const id=event.target.id;if(!dialogPriceIds.includes(id)||!/-lp(Pc|Ctn)$/.test(id))return;const paired=id.endsWith('-lpPc')?id.replace(/-lpPc$/,'-lpCtn'):id.replace(/-lpCtn$/,'-lpPc');formatDialogPrice(document.getElementById(paired));});
  document.addEventListener('input',event=>{if(event.target.id==='activitySearch'){activitySearch=event.target.value;const caret=event.target.selectionStart;render();const input=document.querySelector('#activitySearch');input.focus();input.setSelectionRange(caret,caret);return;}if(event.target.id==='dashboardQueueSearch'){dashboardQuery=event.target.value;const caret=event.target.selectionStart;render();const input=document.querySelector('#dashboardQueueSearch');input.focus();input.setSelectionRange(caret,caret);return;}if(event.target.id==='poSearch'){poSearch=event.target.value;const caret=event.target.selectionStart;render();const input=document.querySelector('#poSearch');input.focus();input.setSelectionRange(caret,caret);return;}if(event.target.id!=='taskSearch')return;const caret=event.target.selectionStart;query=event.target.value;render();const input=document.querySelector('#taskSearch');input.focus();input.setSelectionRange(caret,caret);});
  document.addEventListener('input',event=>{if(event.target.id==='mobileCustomerSearch'){
    mobileCustomerQuery=event.target.value;
    return filterDirectory(event.target,'[data-mobile-customer-name]','data-mobile-customer-name');
  }
  if(event.target.id==='supplierSearch'){
    supplierDirectoryQuery=event.target.value;
    return filterDirectory(event.target,'[data-supplier-name]','data-supplier-name','supplierResultCount','suppliers');
  }
  const fields={dashboardCustomerSearch:['data-customer-name','customerResultCount','customers'],ledgerSearch:['data-ledger-search',null,null]};const rule=fields[event.target.id];if(!rule)return;let count=0;for(const row of document.querySelectorAll('tr['+rule[0]+']')){row.hidden=!row.getAttribute(rule[0]).includes(event.target.value.trim().toLowerCase());if(!row.hidden)count++;}if(rule[1])document.querySelector('#'+rule[1]).textContent=count+' '+rule[2];if(event.target.id==='ledgerSearch'&&view==='payments'&&poData){document.querySelector('.payment-workspace .ledger-count').textContent=count+' request'+(count===1?'':'s');const empty=document.querySelector('#paymentSearchEmpty');if(empty)empty.hidden=count>0;}});
  document.querySelector('#companySelect').addEventListener('change',event=>{if(window.masterStockExceptions?.isPanelEditing?.()){event.target.value=company;return showStatus('Finish or go back from the current stock issue before switching companies.',true);}if(costRetry||savePending||busyStock()||allocationUi()?.backgroundSaving()){event.target.value=company;showStatus('正在确认已提交的操作，请稍后切换公司。',true);return;}if((drafts.size||sequenceDraft||stopWaitingQueue.length||stopWaitingReadback||stopWaitingProblems.size||allocationUi()?.dirty())&&!cacheDraft()){event.target.value=company;showStatus('此浏览器无法暂存当前草稿。',true);return;}drafts.clear();sequenceDraft=null;sequenceVersions=null;sequenceCustomerId='';displaySequenceDraft=null;displayOrderVersion=null;draftConflict=false;reviewAfterRefresh=false;supplierAllocation=null;stockJobs.clear();stopWaitingQueue.length=0;stopWaitingReadback=null;stopWaitingProblems.clear();restoredDraft=false;draftKey=null;poData=null;poLoading=null;poLoadError='';poSupplier='';poHistoryMonth='';poHistoryYear='';activityStaff='';activityType='';activityFrom='';activityTo='';activitySearch='';startupView=null;returnSourceId='';company=event.target.value;locationStore.save('purchase',{company});view='dashboard';customerId='';activeCustomer='';expandedTasks.clear();selectedDisplayRows.clear();selected.clear();selectedSources.clear();document.querySelector('#workspaceCompany').textContent=company;reopenSourcesTaskId=null;reopenShortfallAllocation=null;modal.close();modal.classList.remove('supplier-allocation-dialog');
    pending=null;
    const snapshot=companyWorkspaces.get(company);
    if(!desktopWorkspace.matches || !snapshot || snapshot.staff?.memberId!==workspaceMemberId){request();return;}
    cachedCompany=true;
    data=structuredClone(snapshot);
    poData=data.purchaseOrders||null;
    activeOrdersView=null;
    pendingPoPreviews.clear();
    latestReceiptWorkspace=null;
    query='';
    backgroundReadFailures=0;
    nextBackgroundRead=0;
    displayRows().configure(data,company,{sortIdOnly:true});
    document.querySelector('nav .demo').textContent='Updating · '+time(data.fetchedAt);
    showStatus('Updating the current company…');
    render();
    request(true);
  });
  document.addEventListener('change',event=>{const el=event.target;if(el.id==='poHistoryYear'){poHistoryYear=el.value;poHistoryMonth='';return render();}if(el.id==='activityStaff'){activityStaff=el.value;return render();}if(el.id==='activityType'){activityType=el.value;return render();}if(el.id==='activityFrom'){activityFrom=el.value;return render();}if(el.id==='activityTo'){activityTo=el.value;return render();}if(el.id==='poHistoryMonth'){poHistoryMonth=el.value;return render();}if(el.id==='poHistoryCategory'){poHistoryCategory=el.value;const row=poData?.orders.find(row=>row.id===dialogContext?.poId);if(row)return drawPurchaseHistory(row);return;}if(el.dataset?.inquirySelect){
    const id=el.dataset.inquirySelect;
    if(view==='active'&&inquiry?.rows.has(id)){
      if(el.checked)inquiry.selected.add(id);else inquiry.selected.delete(id);
      render();
    }
    return;
  }
  if(el.dataset?.select){selectedDisplayRows.clear();if(el.disabled||el.dataset.selectKind!=='source'&&data.tasks.some(row=>row.customerDemandTaskId===el.dataset.select))return;selectPurchaseSource(el);return render();}if(el.id==='poSupplier'){poSupplier=el.value;return render();}if(el.id==='activeCustomer'){selectedDisplayRows.clear();activeCustomer=el.value;customerId=el.value;selected.clear();selectedSources.clear();cacheDraft();return render();}if(el.id==='supplierFilter'){supplierFilter=el.value;return render();}if(el.id==='stageFilter'){stageFilter=el.value;return render();}});

  document.addEventListener('click',event=>{const field=event.target.closest('input[data-po-reference]');if(field)return poDialog(field.dataset.poReference);const tab=event.target.closest('[data-supplier-tab]');if(tab){for(const panel of document.querySelectorAll('[data-supplier-panel]'))panel.hidden=panel.dataset.supplierPanel!==tab.dataset.supplierTab;for(const button of document.querySelectorAll('[data-supplier-tab]'))button.setAttribute('aria-selected',String(button===tab));}if(event.target.closest('#addSupplierContact'))document.querySelector('#supplierContacts').insertAdjacentHTML('beforeend',contactRow());});
  document.addEventListener('input',event=>{const el=event.target;if(el.id==='specialQty'){const row=data.tasks.find(row=>row.id===document.querySelector('#specialSource').value),n=Number(el.value);document.querySelector('#specialTotal').textContent=row&&Number.isInteger(n)&&n>0?(row.ord+n)+' CTN':'—';}if((el.id.startsWith('supplier')&&!['supplierEmail','supplierWebsite'].includes(el.id)||el.dataset?.contactField&&el.dataset.contactField!=='email')&&typeof el.value==='string'&&el.type!=='checkbox'&&!event.isComposing){const start=el.selectionStart,end=el.selectionEnd;el.value=el.value.toUpperCase();if(typeof start==='number')el.setSelectionRange(start,end);}});
  document.addEventListener('change',event=>{if(event.target.id!=='specialSource')return;const row=data.tasks.find(row=>row.id===event.target.value);if(!row)return;document.querySelector('#specialSupplier').textContent=supplierName(row.supplierId);document.querySelector('#specialProduct').innerHTML='<b>'+esc(row.name)+'</b><span>'+esc(row.barcode)+' · '+esc(row.packing)+'</span>';document.querySelector('#specialOriginal').textContent=row.ord+' CTN';document.querySelector('#specialQty').value='';document.querySelector('#specialTotal').textContent='—';});
  document.addEventListener('change',event=>{const el=event.target;if(el.dataset?.brand){if(savePending)return;el.checked?supplierContext.selected.add(el.dataset.brand):supplierContext.selected.delete(el.dataset.brand);return drawBrands();}if(el.id==='selectedBrandsOnly')return drawBrands();if(el.id==='allocationFilter'){allocationFilter=el.value==='allocation';return render();}if(el.dataset?.moneyTask)return capturePrice(el);const taskId=el.dataset?.editSupplierValue;if(!taskId)return;if(savePending){showStatus('保存结果待确认，请先核对同一次保存。',true);return render();}const original=data.tasks.find(row=>row.id===taskId),item=drafts.get(taskId)||{version:original.editVersion,changes:{}};item.changes.supplierId=el.value;drafts.set(taskId,item);cacheDraft();render();});
  function capturePrice(el){
    const id=el.dataset?.moneyTask,field=el.dataset?.moneyField;if(!id||taskSaveLocked(id)||el.dataset.focusEdited==='0')return;
    const original=data.tasks.find(row=>row.id===id),item=drafts.get(id)||{version:original.editVersion,changes:{}},raw=el.value,value=Number(raw.replace(/[,％%]/g,'').trim()),percent=['disc1','disc2'].includes(field);
    item.raw={...item.raw,[field]:raw};item.invalid={...item.invalid,[field]:!raw.trim()||!Number.isFinite(value)||value<0||(percent&&value>100)};
    el.classList?.toggle('invalid',item.invalid[field]);
    if(!item.invalid[field]){item.changes[field]=percent?value/100:value;if(field==='lpPc'&&original.ea){item.changes.lpCtn=Number((value*original.ea).toFixed(2));item.raw.lpCtn=num(item.changes.lpCtn);item.invalid.lpCtn=false;}}
    drafts.set(id,item);cacheDraft();const tr=el.closest?.('tr');
    if(tr){if(field==='lpPc'&&!item.invalid[field]){const carton=tr.querySelector('[data-money-field="lpCtn"]');if(carton)carton.value=item.raw.lpCtn;}const combined={...original,...item.changes},net=tr.querySelector('.net');if(net){net.textContent=Object.values(item.invalid).some(Boolean)||!['lpCtn','disc1','disc2','disc3'].every(key=>typeof combined[key]==='number')?'—':num(combined.lpCtn*(1-combined.disc1)*(1-combined.disc2)-combined.disc3);}}
    const save=document.querySelector('#saveEdits'),notice=document.querySelector('#saveNotice');if(save){save.disabled=false;save.hidden=false;const group=save.closest?.('.save-group');if(group)group.hidden=false;}if(notice)notice.hidden=false;if(tr){const gp=tr.querySelector('.gp');if(gp)gp.textContent='—';tr.querySelector('.risk-deal')?.remove();}
  }
  document.addEventListener('focusin',event=>{const el=event.target;if(el.dataset?.moneyTask&&!el.readOnly&&!taskSaveLocked(el.dataset.moneyTask)){el.dataset.focusValue=el.value;el.dataset.focusEdited='0';el.value='';}});
  document.addEventListener('input',event=>{const el=event.target;if(el.dataset?.moneyTask){el.dataset.focusEdited='1';capturePrice(el);}});
  document.addEventListener('focusout',event=>{const el=event.target;if(!el.dataset?.moneyTask)return;if(el.dataset.focusEdited==='0')el.value=el.dataset.focusValue;else {const item=drafts.get(el.dataset.moneyTask),field=el.dataset.moneyField;if(item&&!item.invalid?.[field]){el.value=num(item.changes[field]*(['disc1','disc2'].includes(field)?100:1))+(['disc1','disc2'].includes(field)?'%':'');item.raw[field]=el.value;cacheDraft();}}delete el.dataset.focusEdited;delete el.dataset.focusValue;});
  document.addEventListener('keydown',event=>{const el=event.target;if(!el.dataset?.moneyTask||event.isComposing||!['Enter','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;const fields=[...document.querySelectorAll('#taskRows [data-money-task]')],index=fields.indexOf(el),offset=event.key==='Enter'?(event.shiftKey?-1:1):event.key==='ArrowLeft'?-1:event.key==='ArrowRight'?1:event.key==='ArrowUp'?-5:5;event.preventDefault();fields[index+offset]?.focus();});
  document.addEventListener('input',event=>{if(event.target.id==='brandSearch')drawBrands();});
  function pollPurchaseWorkspace(navigated=false){
    if(document.hidden||!data||pending&&!pending.timedOut||savePending||costRetry||Date.now()<nextBackgroundRead)return;
    const checkingStop=Boolean(stopWaitingQueue.length||stopWaitingReadback);
    const checkingSavedSources=stockReading()||allocationUi()?.awaitingReadback();
    // History only needs a read on navigation, on demand, or to confirm an existing write.
    if(purchaseHistoryView()&&!navigated&&!checkingStop&&!checkingSavedSources)return;
    request(true,checkingStop,!checkingStop&&Boolean(editingTask()));
  }
  setInterval(pollPurchaseWorkspace,workspaceReadIntervalMs);
  window.addEventListener('customer-shipment-plan-changed',event=>{if(event.detail.company===company&&data&&!pending&&!editingTask()&&!document.querySelector('dialog[open]'))request(true);});
  if(window.departmentMessages)window.departmentMessages.onIssue=issue=>{if(savePending||editingTask())return false;if(issue.kind==='STOCK'){window.masterStockExceptions?.open();return !!window.masterStockExceptions;}if(issue.kind==='DOCUMENT'){purchaseOrderDialog(issue.poId,'files');return true;}const task=data?.tasks.find(t=>t.id===issue.id);if(!task)return false;const quantityCase=task.quantityCases?.find(c=>c.kind==='RECEIPT'&&c.status!=='RESOLVED');if(quantityCase)quantityCaseEditor(quantityCase.id);else shortageEditor(task.id);return true;};
  document.querySelector('#companySelect').value=company;
  document.querySelector('#workspaceCompany').textContent=company;
  request();
})();

document.addEventListener('input',event=>{
  if(event.target.id!=='mobilePoSearch')return;
  const ledger=event.target.closest('.mobile-po-ledger');
  const query=event.target.value.toLowerCase().trim();
  let matched=false;
  for(const card of ledger.querySelectorAll('[data-mobile-po-search]')){
    card.hidden=!card.dataset.mobilePoSearch.includes(query);
    matched ||= !card.hidden;
  }
  ledger.querySelector('.mobile-po-empty').hidden=matched;
});

document.addEventListener('change',event=>{if(event.target.id==='poDocumentFile')window.localDocuments.bind(event.target);});

// Approved Active Orders presentation. Original data, buttons and write handlers are retained.
(() => {
 const root=document.getElementById('app');if(!root)return;
 const choices=new Map();
 function shortfallDialog(row,ordered,received){
  let dialog=document.getElementById('draftReceiptShortfall');
  if(!dialog){
   dialog=document.createElement('dialog');dialog.id='draftReceiptShortfall';dialog.className='draft-receipt-dialog';
   dialog.setAttribute('aria-labelledby','draftReceiptTitle');
   dialog.innerHTML='<div class="draft-receipt-head"><h2 id="draftReceiptTitle">收货差额</h2><button type="button" aria-label="关闭" data-draft-receipt-close>×</button></div><div class="draft-receipt-body"><p id="draftReceiptNumbers"></p><label for="draftReceiptDecision">处理方式</label><select id="draftReceiptDecision"><option value="WAIT">等待供应商中...</option><option value="STOP">放弃等待，通知 FINANCE + WAREHOUSE</option></select></div><div class="draft-receipt-foot"><button type="button" data-draft-receipt-close>取消</button><button type="button" class="draft-receipt-confirm">确定</button></div>';
   document.body.append(dialog);
   dialog.querySelectorAll('[data-draft-receipt-close]').forEach(button=>button.onclick=()=>dialog.close());
  }
  const id=row.getAttribute('data-source-id');
  dialog.querySelector('#draftReceiptNumbers').textContent='采购 '+ordered+' 箱 · 实收 '+received+' 箱 · 差额 '+(ordered-received)+' 箱';
  const select=dialog.querySelector('#draftReceiptDecision');select.value=choices.get(id)||'WAIT';
  dialog.querySelector('.draft-receipt-confirm').onclick=()=>{choices.set(id,select.value);dialog.close();};
  dialog.showModal();
 }
 const count=cell=>{if(cell?.getAttribute('data-purchase-quantity-empty')==='true')return null;const total=cell?.getAttribute('data-purchase-receipt-total');if(total!==null&&total!==undefined&&/^\d+$/.test(total))return Number(total);const match=cell?.textContent.trim().match(/^(\d[\d,]*)/);return match?Number(match[1].replaceAll(',','')):null;};
 function apply(){
  const table=root.querySelector('table.active-order-table');if(!table)return;
  const header=table.tHead?.rows[0];

  if(header?.cells.length===11&&header.cells[7].textContent.trim()==='Net Cost'&&
     header.cells[8].textContent.trim()==='Rcv Qty'&&header.cells[9].textContent.trim()==='Line Cost'){
   header.cells[7].textContent='Cost';
   header.cells[8].classList.add('purchase-receipt-column');
   header.cells[9].remove();
   const title=document.createElement('th');title.scope='col';title.textContent='Notice';
   header.append(title);
   const cols=table.querySelector('colgroup');
   if(cols){
    const widths=[48,40,76,128,null,96,180,118,0,120,115];
    cols.replaceChildren(...widths.map((width,index)=>{
     const col=document.createElement('col');
     if(width!==null)col.style.width=width+'px';
     if(index===8)col.className='purchase-receipt-column';
     return col;
    }));
   }
  }
  for(const row of table.tBodies[0]?.rows||[]){
   if(row.cells.length!==11||row.querySelector('.draft-cost-stack'))continue;
   const [net,receipt,line,po]=[...row.cells].slice(7);
   const notice=row.insertCell();notice.className='active-notice-cell';
   const netValue=document.createElement('span'),lineValue=document.createElement('span');
   netValue.className='draft-cost-net';netValue.setAttribute('aria-label','Net Cost');
   lineValue.className='draft-cost-line';lineValue.setAttribute('aria-label','Line Cost');
   netValue.append(...net.childNodes);lineValue.append(...line.childNodes);
   net.replaceChildren(netValue,lineValue);net.classList.add('draft-cost-stack');line.remove();
   receipt.classList.add('purchase-receipt-column');po.classList.add('active-po-cell');
  }
  for(const row of table.tBodies[0]?.rows||[]){
   const receipt=row.querySelector('.received-quantity');if(!receipt)continue;
   if(row.matches('[data-id],[data-split-parent]')){
    let next=row.nextElementSibling,hasSources=false;
    while(next&&!next.matches('[data-id],[data-split-parent]')){if(next.hasAttribute('data-source-id'))hasSources=true;next=next.nextElementSibling;}
    row.toggleAttribute('data-draft-parent-sources',hasSources);
    if(hasSources){row.dataset.draftHasSources='true';receipt.querySelectorAll('button:not([data-purchase-info])').forEach(button=>button.remove());}
   }
   if(!(row.hasAttribute('data-source-id')||row.hasAttribute('data-receipt-source-id'))||receipt.querySelector('.draft-receipt-shortfall'))continue;
   if(receipt.querySelector('.receipt-stopped'))continue;
   const ordered=count(row.cells[5]),value=receipt.querySelector('.quantity-reference'),received=count(value||receipt);
   if(!Number.isSafeInteger(ordered)||!Number.isSafeInteger(received)||received<0||ordered<=received)continue;
   const button=document.createElement('button');button.type='button';button.className='draft-receipt-shortfall';button.textContent=String(received);
   button.setAttribute('aria-label','收货差额：采购 '+ordered+' 箱，实收 '+received+' 箱');
   button.onclick=event=>{event.preventDefault();event.stopPropagation();const issue=receipt.querySelector("[data-quantity-case]");if(issue)issue.click();};
   if(value)value.replaceWith(button);else receipt.prepend(button);
  }
  for(const row of table.tBodies[0]?.rows||[]){
   const notice=row.querySelector('.active-notice-cell');
   if(!notice)continue;
   const receipt=row.querySelector('.received-quantity');
   const actions=[...(receipt?.querySelectorAll('button[data-quantity-case][aria-label]:not(.resolved)')??[])]
    .filter(button=>/^(Receiving issue|Receipt review)\b/.test(button.getAttribute('aria-label')));
   const keys=JSON.stringify(actions.map(button=>[button.dataset.quantityCase,button.getAttribute('aria-label')]));
   if(notice.dataset.receiptNotices===keys)continue;
   notice.dataset.receiptNotices=keys;
   notice.replaceChildren(...actions.map(original=>{
    const action=document.createElement('button');action.type='button';action.className='btn';
    action.textContent=original.getAttribute('aria-label');
    action.addEventListener('click',()=>original.click());
    return action;
   }));
  }
  window.purchaseTaskInfo?.decorate(table);
  // Fixed three-part slots keep each parent and its source quantities on the same divider.
  for(const row of table.tBodies[0]?.rows||[]){const cell=row.querySelector('.order-quantity');if(!cell||cell.dataset.quantityAligned)continue;
    const parent=row.matches('[data-id],[data-split-parent]'),source=row.matches('[data-source-id],[data-receipt-source-id],.ready-stock-row,.waiting-row');
    if(parent){let next=row.nextElementSibling,children=false;while(next&&!next.matches('[data-id],[data-split-parent]')){if(next.matches('[data-source-id],.ready-stock-row'))children=true;next=next.nextElementSibling;}
      const pair=cell.querySelector('.quantity-aligned,.qty-pair');if(pair&&pair.children.length===3){pair.className='order-quantity-slots';const planned=count(pair.lastElementChild),requested=count(pair.firstElementChild);pair.lastElementChild.className=planned===null?'':'quantity-reference purchase-info-total'+(requested!==null&&planned<requested?' purchase-info-pending':' receipt-complete');}
    }else if(source){const marker=row.querySelector(':is(.customer-short,.customer-child) .ao-child-marker');if(marker){const nodes=[...cell.childNodes],slots=document.createElement('span'),right=document.createElement('span');slots.className='order-quantity-source';right.append(...nodes);if(row.matches('.waiting-row'))right.className='quantity-reference purchase-info-total purchase-info-pending';slots.append(marker,right);cell.replaceChildren(slots);}}
    cell.dataset.quantityAligned='true';
  }
  const scroll=table.parentElement;scroll.classList.add('active-task-scroll');scroll.tabIndex=0;scroll.setAttribute('aria-label','Active customer tasks');
  table.classList.add('draft-column-layout');
 }
 const observer=new MutationObserver(()=>{observer.disconnect();apply();observer.observe(root,{childList:true,subtree:true});});
 apply();observer.observe(root,{childList:true,subtree:true});
 window.addEventListener('resize',apply);
})();
