/* Live Account PO read and final-Invoice review. Payment recording is a separate stage. */
(()=>{
 const app=document.querySelector('#app'),dialog=document.querySelector('#documents');
 const locationStore=window.masterWorkroomLocation;
 const rememberedView=locationStore.read('finance');
 let restoreCreditor=rememberedView?.view==='creditor'?locationStore.read('finance-creditor'):null;
 let company='NCT',data=null,pending=null,save=null,view='creditor',search='',supplier='',filter='ACTIVE',historyMonth='',dateFrom='',dateTo='',error='',saving=false,cursors=[],searchTimer=null;
 const pageState=new Map(), snapshots=new Map(), requests=new Map();
 const refreshAfter=30000, paymentViews=new Set(['dashboard','payments','history','creditor','bank','activity']);
 let selectedCursor=null, dataKey='', restorePosition=null;
 const maintenanceSearch=typeof location==='object'&&typeof location.search==='string'?location.search:'',maintenanceParam=name=>{const match=maintenanceSearch.match(new RegExp('(?:^|[?&])'+name+'=([^&]*)'));try{return match?decodeURIComponent(match[1].replace(/\+/g,' ')):'';}catch(_){return '';}};
 const maintenanceAction=String(maintenanceParam('accountIndexAction')).toUpperCase(),maintenanceCompany=String(maintenanceParam('accountIndexCompany')).toUpperCase(),maintenanceGeneration=String(maintenanceParam('accountIndexGeneration')).toLowerCase();
 const indexMaintenance=['PLAN','STAGE','ACTIVATE'].includes(maintenanceAction)&&['NCT','GHR'].includes(maintenanceCompany)&&(maintenanceAction!=='ACTIVATE'||/^[a-f0-9]{32}$/.test(maintenanceGeneration));
 let indexRequest=null,indexResult=null;
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const money=x=>typeof x==='number'&&Number.isFinite(x)?x.toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
 const stamp=x=>{if(!x||!Number.isFinite(Date.parse(x)))return '—';const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(new Date(x)).map(p=>[p.type,p.value]));return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}`;};
 const icon=kind=>'<svg viewBox="0 0 24 24" aria-hidden="true">'+(kind==='folder'?'<path d="M2 5h7l3 3h10v12H2zM2 11h20"/>':kind==='history'?'<path d="M8 5h13M8 12h13M8 19h13"/><circle cx="3" cy="5" r="1.5"/><circle cx="3" cy="12" r="1.5"/><circle cx="3" cy="19" r="1.5"/>':'<path d="M3 5h18v14H3zM8 9h8M8 14h8"/>')+'</svg>';
 let workFilter='';
 function applyDeskFilter(){
  const tabs=app.querySelector('.acc-account-tabs');if(!tabs)return;
  const mode=filter==='HISTORY'?'':workFilter;
  app.querySelectorAll('[data-work-filter]').forEach(el=>el.setAttribute('aria-pressed',String(mode===el.dataset.workFilter)));
  tabs.querySelector('[data-account-state="ACTIVE"]').classList.toggle('primary',filter!=='HISTORY'&&!mode);
  const menu=app.querySelector('.finance-mobile-filters summary');
  if(menu&&mode)menu.textContent=mode==='mine'?'My actions':'Waiting';
 }
 const queryMode=()=>view==='creditor'?(filter==='HISTORY'?'SUPPLIER_COMPLETED':'SUPPLIER_ACTIVE'):view==='history'?'TRANSACTIONS':view==='activity'?'AUDIT_TRAIL':'';
 const rangeDate=(value,end=false)=>value?(value.length===10?value+(end?'T23:59:59.999+08:00':'T00:00:00.000+08:00'):value):'';
 function query(cursor){
  const mode=queryMode(),work=mode==='SUPPLIER_ACTIVE'?workFilter:'';
  const key=JSON.stringify(mode?[company,mode,work,search,supplier,dateFrom,dateTo,cursor]:[company,'summary']);
  return {key,company,mode,work,cursor,search,supplier,dateFrom,dateTo,cursors:[...cursors]};
 }
 function selectSnapshot(key){
  if(dataKey!==key){data=snapshots.get(key)?.data||null;dataKey=key;}
 }
 function storeSnapshot(key,data){
  snapshots.delete(key);
  snapshots.set(key,{data,at:Date.now()});
  if(snapshots.size>32)snapshots.delete(snapshots.keys().next().value);
 }
 function invalidateSnapshots(){
  for(const snapshot of snapshots.values())snapshot.at=0;
  requests.clear();pending=null;
 }
 function currentPosition(){
  const table=app.querySelector('.table-scroll');
  return {top:scrollY,left:table?.scrollLeft||0,tableTop:table?.scrollTop||0};
 }
 function restoreScroll(position){
  if(!position)return;
  const table=app.querySelector('.table-scroll');
  if(table){table.scrollLeft=position.left;table.scrollTop=position.tableTop;}
  if(scrollY!==position.top)window.scrollTo(0,position.top);
 }
 function retainView(){
  if(!paymentViews.has(view))return;
  pageState.set(view,{search,supplier,filter,historyMonth,dateFrom,dateTo,cursors,workFilter,selectedCursor,position:currentPosition()});
 }
 function request(quiet=false,cursor=null,background=false){
  if(save||window.accountSettlement.busy())return;
  if(!background&&!cursor)cursors=[];
  selectedCursor=cursor;
  const next=query(cursor);
  selectSnapshot(next.key);
  const inflight=requests.get(next.key);
  if(inflight){pending=inflight;return;}
  const current=pending={...next,requestId:crypto.randomUUID(),background};
  requests.set(current.key,current);
  if(!quiet)error='';
  window.parent.postMessage(current.mode?{type:'ACCOUNT_QUERY_REQUEST',company,requestId:current.requestId,input:{view:current.mode,...(current.work?{workFilter:current.work}:{}),search,supplierId:supplier,dateFrom:rangeDate(dateFrom),dateTo:rangeDate(dateTo,true),cursor,limit:50}}:{type:'ACCOUNT_ORDERS_REQUEST',company,requestId:current.requestId},'*');
  if(!quiet)render();
  setTimeout(()=>{
   if(requests.get(current.key)!==current)return;
   requests.delete(current.key);
   if(pending!==current)return;
   pending=null;
   if(!paymentViews.has(view)||query(selectedCursor).key!==current.key)return;
   showReadFailure('Read timed out. Click Refresh.');
  },30000);
 }
 function showReadFailure(message){
  error=message;
  if(document.querySelector('dialog[open]')||save||window.accountSettlement.busy())return;
  restorePosition??=currentPosition();
  render();
 }
 function canRefreshSupplierAccounts(){
  return !indexMaintenance&&!document.hidden&&navigator.onLine!==false&&!save&&!window.accountSettlement.busy()
   &&queryMode()==='SUPPLIER_ACTIVE'&&data?.queryView==='SUPPLIER_ACTIVE'
   &&document.querySelector('nav [data-view="creditor"][aria-current="page"]')
   &&!document.querySelector('dialog[open]')
   &&!document.activeElement?.closest('input,select,textarea,[contenteditable="true"],[contenteditable="plaintext-only"]');
 }
 function refreshSupplierAccounts(){
  if(canRefreshSupplierAccounts()&&Date.now()-(snapshots.get(dataKey)?.at||0)>=refreshAfter)request(true,selectedCursor,true);
 }
 const settlementReads=new Map();
 function financeSortDay(row){
  const closed=row.supplierAccount?row.supplierAccount.closed===true:row.state==='HISTORY';
  const stamp=closed?row.supplierAccount?.closure?.at||row.completedAt:row.updatedAt||row.createdAt;
  return /^\d{4}-\d{2}-\d{2}/.test(stamp??'')?stamp.slice(0,10):'';
 }
 function partialPaidAfterSettlement(row){
  const {paidCents,balanceCents}=row.finance??{};
  return Number.isSafeInteger(paidCents)&&paidCents>0&&Number.isSafeInteger(balanceCents)&&balanceCents>0?paidCents:0;
 }
 function mergeSettledFinanceRow(page,prior,result){
  const row=result.row,summary=page.summary;
  if(!result.belongsToView||financeSortDay(prior)!==financeSortDay(row)||!summary)return null;
  const before=prior.finance?.payableCents,after=row.finance?.payableCents;
  const known=Number.isSafeInteger(before),knownAfter=Number.isSafeInteger(after);
  if(known!==knownAfter||summary.totalAmountCents!==null&&(!Number.isSafeInteger(summary.totalAmountCents)||!known)||
     !Number.isSafeInteger(summary.partiallyPaidCents))return null;
  const totalAmountCents=summary.totalAmountCents===null?null:summary.totalAmountCents+after-before;
  const partiallyPaidCents=summary.partiallyPaidCents+partialPaidAfterSettlement(row)-partialPaidAfterSettlement(prior);
  if(totalAmountCents!==null&&!Number.isSafeInteger(totalAmountCents)||!Number.isSafeInteger(partiallyPaidCents))return null;
  const items=page.queryItems.map(item=>item.id===prior.id?row:item);
  return {...page,items,queryItems:items,orders:items,summary:{...summary,totalAmountCents,partiallyPaidCents}};
 }
 function holdSettlementPage(entry){
  if(company!==entry.company||dataKey!==entry.key||!data)return;
  const prior=data.orders?.find(row=>row.id===entry.poId);
  if(prior?.version!==entry.version)return;
  const rows=data.queryItems.map(row=>row.id===entry.poId?{...row,historicalReadOnly:true}:row);
  data={...data,items:rows,queryItems:rows,orders:rows};
  storeSnapshot(entry.key,data);
  showReadFailure('Finance save confirmed. Refresh this page to verify the current order.');
 }
 window.accountSettlementReadback=original=>{
  const poId=original?.input?.id,ref=original?.requestId,current=query(selectedCursor);
  if(original?.company!=='NCT'||!/^[a-f0-9]{32}$/i.test(poId??'')||!/^[a-f0-9-]{36}$/i.test(ref??''))return false;
  if(company!==original.company||dataKey!==current.key||
     !['SUPPLIER_ACTIVE','SUPPLIER_COMPLETED'].includes(current.mode)||!Array.isArray(data?.queryItems))return true;
  const prior=data.orders?.find(row=>row.id===poId);
  if(!prior?.version)return true;
  const entry={company,key:current.key,poId,ref,version:prior.version};
  const requestId=crypto.randomUUID();
  requests.delete(current.key);
  if(pending?.key===current.key)pending=null;
  for(const [key,snapshot] of snapshots)if(key!==current.key)snapshot.at=0;
  settlementReads.set(requestId,entry);
  setTimeout(()=>{if(settlementReads.delete(requestId))holdSettlementPage(entry);},20000);
  window.parent.postMessage({type:'ACCOUNT_SETTLEMENT_READBACK_REQUEST',company,requestId,saveRequestId:ref,poId,
   input:{view:current.mode,...(current.work?{workFilter:current.work}:{}),search:current.search,
    supplierId:current.supplier,dateFrom:rangeDate(current.dateFrom),dateTo:rangeDate(current.dateTo,true)}},'*');
  return true;
 };
 const supplierSnapshot=({readAt,...snapshot})=>JSON.stringify(snapshot);
 function month(value){if(!value||!Number.isFinite(Date.parse(value)))return '';const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit'}).formatToParts(new Date(value)).map(p=>[p.type,p.value]));return p.year+'-'+p.month;}
 function paymentHandoffLabel(row){const labels={RECEIVED:'Documents Received',REVIEWING:'Reviewing',PARTLY_PAID:'Partially Paid',PAID:'Fully Paid',INSTALLMENT_PAID:'Instalment Paid',PAYMENT_RECORDED:'Payment Recorded',AWAITING_REVIEW:'Awaiting Review'};return row.paymentHandoff?.reviewStale?'Files Changed; Review Required':labels[row.paymentHandoff?.status]||row.status;}
  function rows(){const currentMonth=month(new Date().toISOString());return (data?.orders||[]).filter(row=>(view==='payments'?window.accountPaymentLayout.inPaymentPlan(row):view==='creditor'?(filter==='HISTORY'?window.accountPaymentLayout.isClosed(row):!window.accountPaymentLayout.isClosed(row)):view==='history'?row.state==='HISTORY'&&(!historyMonth||month(row.completedAt)===historyMonth):filter==='ALL'||row.state===filter&&(filter!=='HISTORY'||month(row.completedAt)===currentMonth))&&(!supplier||row.supplierId===supplier)&&(!search||[row.number,row.supplierName,row.customerName,...(row.customers||[]).map(customer=>customer.name),...row.documents.map(doc=>doc.number),...(row.finance?.payments||[]).map(p=>p.reference)].join(' ').toLowerCase().includes(search.toLowerCase())));}
 function purchaseNote(row){const transport=row.selfCollect===true?'<span class="acc-self-collect"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 17h4V5H2v12h3M14 9h4l4 4v4h-3"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/></svg>Self Collect</span>':'';return transport+((row.documentIssues||[]).length?documentReplyNotes(row):'');}
 function documentReplyNotes(row){return (row.documentIssues||[]).filter(i=>i.status==='AWAITING_REVIEW'&&i.response).map(i=>'<button class="acc-link acc-chase-reason" data-account-document="'+esc(row.id)+'" data-document-type="'+esc(i.type==='SO'?'PI':i.type)+'">⚠ '+esc(i.type)+' · '+esc(i.response.reason)+'</button><small>'+esc(i.response.by)+' · '+esc(stamp(i.response.at))+'</small>').join('');}
 function render(){if(!paymentViews.has(view))return;
  const position=restorePosition;
  if(data)restorePosition=null;
  document.querySelector('.staff').textContent=data?data.staff.staffName:'Verifying staff…';
  document.querySelector('.preview').textContent=data?'Master CMS · '+stamp(data.readAt):'Master CMS';
  window.masterTaskSignals?.mount(document.querySelector('#taskSignals'),'ACCOUNT',{orders:data?.orders||[]},entry=>{if(save||window.accountSettlement.busy())return;const row=data?.orders.find(row=>row.id===entry.id);if(row)files(row);});
  if(view==='dashboard'&&window.accountFinanceOverview)window.accountFinanceOverview.render({root:app,company,data,error,stamp,payablesPending:requests.has(query(selectedCursor).key)});
  else{
   const focused=document.activeElement?.id==='accountSearch';
   const selection=focused?[document.activeElement.selectionStart,document.activeElement.selectionEnd]:null;
   app.innerHTML=window.accountPaymentLayout.render({view,company,data,rows:rows(),search,supplier,filter,historyMonth,dateFrom,dateTo,stamp,purchaseNote,error});
   applyDeskFilter();
   if(selection){const input=app.querySelector('#accountSearch');input?.focus({preventScroll:true});input?.setSelectionRange(...selection);}
  }
  restoreScroll(position);
 }
 matchMedia('(max-width:1023px)').addEventListener('change',()=>{if(view==='creditor')render();});
 function renderIndexMaintenance(){app.innerHTML='<section><h1>Account Read Index</h1><p>'+esc(maintenanceCompany+' · '+maintenanceAction)+'</p><pre id="accountIndexResult"></pre></section>';document.querySelector('#accountIndexResult').textContent=indexResult?JSON.stringify(indexResult,null,2):'Running verified server comparison…';}
 function runIndexMaintenance(){if(!indexMaintenance||indexRequest)return;indexRequest=crypto.randomUUID();renderIndexMaintenance();window.parent.postMessage(maintenanceAction==='PLAN'?{type:'ACCOUNT_INDEX_PLAN_REQUEST',company:maintenanceCompany,requestId:indexRequest}:{type:'ACCOUNT_INDEX_MAINTAIN_REQUEST',company:maintenanceCompany,requestId:indexRequest,action:maintenanceAction,generation:maintenanceGeneration},'*');}
 function modal(row,title,body,foot='<button id="accountDialogDone">Close</button>'){
  dialog.innerHTML='<div class="dialog-header"><div><strong>'+esc(row.supplierName)+'</strong><h2>'+title+'</h2><p>'+company+' · '+esc(row.number)+'</p><small>Customer Est. Shipment: '+esc([...new Set((row.shipmentDates||[]).map(entry=>entry.date))].map(date=>date?date.slice(8,10)+'-'+date.slice(5,7)+'-'+date.slice(2,4):'—').join(' / ')||'—')+'</small></div><button id="closeDocuments" aria-label="Close documents">×</button></div><div class="dialog-body">'+body+'</div><footer>'+foot+'</footer>';dialog.showModal();
 }
 function mobileShortageSummary(row){
  const cases=(row.quantityCases||[]).filter(item=>item.kind==='RECEIPT'&&item.status!=='RESOLVED'&&item.quantity>0);
  const state=window.poTaskLanes.shortReceiptStatus(row,true);
  if(!cases.length||!state)return '';
  const response={CN_PROMISED:'Supplier CN promised',FUTURE_DEDUCTION:'Deduction from next payment agreed',SUPPLIER_REFUSED:'Supplier declined compensation',CREDIT:'Supplier credit agreed',REFUND:'Supplier refund agreed'};
  return '<section class="acc-mobile-shortage"><strong>'+esc(state.label)+'</strong><p>'+esc([state.owner,state.detail].filter(Boolean).join(' · '))+'</p>'+
    cases.map(item=>{
      const feedback=item.warehouseFeedback;
      const received=['Ordered','Received','Short'].map((label,i)=>'<span>'+label+'<b>'+esc(Number.isSafeInteger([item.planned,item.accepted,item.quantity][i])?[item.planned,item.accepted,item.quantity][i]+' CTN':'—')+'</b></span>').join('');
      const decision=item.decision;
      const due=decision?.expectedDate&&window.poTaskLanes.dayLabel(decision.expectedDate);
      const status=decision?.supplierDeliveryDecision==='WAIT'||decision?.supplierDecision==='REPLENISH'
        ?'Waiting for delivery'+(due?' · '+due:'')
        :response[decision?.supplierDecision]||'Awaiting Purchase decision';
      return '<article><b>'+esc(item.name||item.barcode||'Receipt shortfall')+'</b><div>'+received+'</div>'+
        (feedback?.reason?'<p>'+esc(feedback.reason)+'</p>':'')+'<small>'+esc(status)+'</small></article>';
    }).join('')+'</section>';
 }
 function files(row,shortReceipt=false){
  const account=row.supplierAccount;
  const steps=account&&!account.closed&&!account.canClose
   ?'<details'+(shortReceipt?' open':'')+'><summary>Resolve pending checks</summary>'+window.accountPaymentLayout.docs(row)+window.accountSettlement.tools(row)+'</details>':'';
  const summary=shortReceipt&&matchMedia('(max-width:1023px)').matches?mobileShortageSummary(row):'';
  modal(row,'Audit',summary+window.accountSettlement.closure(row)+steps);
  dialog.classList.add('audit-dialog');
 }
 function history(row){modal(row,'P.O. History',row.history.filter(event=>!String(event.action).startsWith('DEPARTMENT_MESSAGE_')).reverse().map(event=>'<div class="account-history"><b>'+esc(event.action==='SUPPLIER_INVOICE_CHECK_CHANGED'?'Transaction Check':event.action==='SUPPLIER_DOCUMENT_UPLOADED'?'Supplier '+(event.changes?.type==='PI'||event.changes?.type==='SO'?'PI / SO':event.changes?.type||'File')+' Uploaded':event.action.replaceAll('_',' '))+'</b><small>'+esc(stamp(event.time))+' · by '+esc(event.actor)+'</small><p>'+esc(event.message)+'</p></div>').join('')||'<p>No records</p>');}
 function check(row){if(save||!row.canCheck)return;modal(row,'Invoice Checked','<p>'+ (row.invoiceChecked?'Cancel the financial check. Files will return to pending.':'Confirm the final invoice and applicable documents are correct. This does not record payment.')+'</p><label class="account-field"><span>Note</span><textarea id="accountCheckReason" rows="2" maxlength="2000" placeholder="'+(row.invoiceChecked?'Cancellation reason required':'Optional check note')+'"></textarea></label><p id="accountSaveError" role="alert"></p>','<button id="accountDialogDone">Cancel</button><button class="primary" data-account-confirm="'+esc(row.id)+'">Confirm</button>');}
 let approvalRecovery=null;
 const approvalDelays=[5000,15000,45000];
 function approvalMessage(text){document.querySelector('#accountSaveError').textContent=text;}
 function unlockApproval(retry){
  saving=false;dialog.querySelectorAll('button,textarea').forEach(el=>el.disabled=false);
  const button=dialog.querySelector('[data-account-confirm]');if(button)button.textContent=retry?'Retry':'Confirm';
 }
 function completeApproval(){clearTimeout(approvalRecovery?.timer);approvalRecovery=null;saving=false;save=null;document.querySelector('#company').disabled=false;dialog.close();invalidateSnapshots();request(false,selectedCursor);}
 function nextApprovalCheck(){
  const check=approvalRecovery;if(!check||check.save!==save)return;
  clearTimeout(check.timer);check.lookupId=null;
  if(check.count>approvalDelays.length){approvalRecovery=null;unlockApproval(true);approvalMessage('The approval is still unconfirmed. Your input is retained.');return;}
  if(!document.hidden&&navigator.onLine!==false)check.timer=setTimeout(checkApproval,approvalDelays[check.count-1]);
 }
 function checkApproval(){
  const check=approvalRecovery;if(!check||check.save!==save||check.lookupId||document.hidden||navigator.onLine===false)return;
  clearTimeout(check.timer);check.lookupId=crypto.randomUUID();check.count++;
  check.timer=setTimeout(nextApprovalCheck,20000);
  window.parent.postMessage({type:'ACCOUNT_SETTLEMENT_STATUS_REQUEST',company:save.company,requestId:check.lookupId,saveRequestId:save.requestId,poId:save.input.id},'*');
 }
 function recoverApproval(current){if(save!==current||approvalRecovery)return;approvalRecovery={save:current,lookupId:null,timer:null,count:0};approvalMessage('Confirming the original approval. Your input is retained.');checkApproval();}
 window.addEventListener('online',checkApproval);
 document.addEventListener('visibilitychange',checkApproval);
 function sendSave(){
  if(!save||saving)return;const current=save;
  saving=true;document.querySelector('#company').disabled=true;dialog.querySelectorAll('button,textarea').forEach(el=>el.disabled=true);
  approvalMessage('Saving…');setTimeout(()=>{if(save===current&&saving)recoverApproval(current);},30000);
  window.parent.postMessage(current,'*');
 }
 window.accountPayments={creditSources:row=>[...(data?.orders||[]),...(data?.creditSources||[])].filter((source,index,all)=>source.id!==row.id&&source.supplierId===row.supplierId&&source.invoiceChecked&&source.finance?.supplierCreditCents>0&&all.findIndex(item=>item.id===source.id)===index),
 retain(context){if(company===context.company&&view!==context.view)retainView();},
 render(context){
  if(indexMaintenance){runIndexMaintenance();return true;}
  const next=context.view==='payments'?'creditor':context.view, switched=company!==context.company;
  if(switched||view!==next){
   if(switched){pageState.clear();snapshots.clear();requests.clear();company=context.company;data=null;dataKey='';}
   clearTimeout(searchTimer);
   pending=null;error='';view=next;
   const saved=pageState.get(view);
   ({search='',supplier='',filter='ACTIVE',historyMonth='',dateFrom='',dateTo='',cursors=[],workFilter='',selectedCursor=null}=saved||{});
   restorePosition=saved?.position||{top:0,left:0,tableTop:0};
  }
  if(!paymentViews.has(view))return false;
  if(restoreCreditor){
   if(view==='creditor'&&restoreCreditor.company===company&&restoreCreditor.filter==='HISTORY')filter='HISTORY';
   restoreCreditor=null;
  }
  if(view==='creditor')locationStore.save('finance-creditor',{company,filter});
  const key=query(selectedCursor).key;
  selectSnapshot(key);
  const readNeeded=!data||Date.now()-(snapshots.get(key)?.at||0)>=refreshAfter&&!document.querySelector('dialog[open]');
  if(view==='dashboard'&&readNeeded)request(true,selectedCursor,!!data);
  render();
  if(view!=='dashboard'&&readNeeded)request(true,selectedCursor,!!data);
  return true;}};
 window.addEventListener('message',event=>{const message=event.data||{};if(event.source!==window.parent)return;
  if(indexMaintenance&&['ACCOUNT_INDEX_PLAN_RESULT','ACCOUNT_INDEX_MAINTAIN_RESULT'].includes(message.type)&&message.company===maintenanceCompany&&message.requestId===indexRequest){indexResult=message;renderIndexMaintenance();return;}
  if(message.type==='ACCOUNT_LOGIN_RESULT'){if(message.ok)request();else{error='Login incomplete';render();}return;}
  if(message.type==='ACCOUNT_SETTLEMENT_READBACK_RESULT'&&settlementReads.has(message.requestId)){
   const entry=settlementReads.get(message.requestId);settlementReads.delete(message.requestId);
   if(entry.company!==company||query(selectedCursor).key!==entry.key||dataKey!==entry.key)return;
   const result=message.result,row=result?.row,prior=data?.orders?.find(item=>item.id===entry.poId);
   if(prior?.version!==entry.version)return;
   const valid=message.ok&&message.company===company&&result?.company===company&&result.requestId===entry.ref&&
     result.poId===entry.poId&&row?.company===company&&row.id===entry.poId&&row.version&&
     result.supplierId===prior.supplierId&&row.supplierId===prior.supplierId;
   const updated=valid?mergeSettledFinanceRow(data,prior,result):null;
   if(!updated){holdSettlementPage(entry);return;}
   storeSnapshot(entry.key,updated);
   data=updated;error='';
   restorePosition??=currentPosition();
   render();
   return;
  }
  if(['ACCOUNT_QUERY_RESULT','ACCOUNT_ORDERS_RESULT'].includes(message.type)&&message.company===company){
   const current=[...requests.values()].find(read=>read.requestId===message.requestId);
   if(!current||Boolean(current.mode)!==(message.type==='ACCOUNT_QUERY_RESULT'))return;
   const result=message.result,visible=paymentViews.has(view)&&query(selectedCursor).key===current.key;
   requests.delete(current.key);
   if(pending===current)pending=null;
   const valid=message.ok&&result?.company===company&&(current.mode
    ?result.view===current.mode&&Array.isArray(result.items)&&(result.workFilter||'')===current.work
    :Array.isArray(result.orders));
   if(!valid){
    const failure=message.error||'Could not verify the requested records. Click Refresh.';
    if(/sign in|authorized|approved|access is not configured/i.test(failure)){
     snapshots.clear();requests.clear();pending=null;data=null;dataKey='';
    }
    if(visible)showReadFailure(failure);
    return;
   }
   let updated=result;
   if(current.mode){
    const orders=result.view==='TRANSACTIONS'?[...new Map(result.items.map(item=>[item.row.id,item.row])).values()]:result.view.startsWith('SUPPLIER_')?result.items:[];
    updated={...result,queryView:result.view,queryItems:result.items,orders,canPrevious:current.cursors.length>0,currentCursor:current.cursor};
    const selected=visible&&data?.suppliers?.find(item=>item.id===current.supplier);
    if(selected&&!updated.suppliers?.some(item=>item.id===current.supplier))updated.suppliers=[...(updated.suppliers||[]),selected];
   }
   if(visible&&(save||window.accountSettlement.busy()||document.querySelector('dialog[open]')))return;
   storeSnapshot(current.key,updated);
   if(!visible)return;
   const unchanged=view!=='dashboard'&&current.background&&data&&!error&&supplierSnapshot(data)===supplierSnapshot(updated);
   data=updated;dataKey=current.key;error='';
   if(unchanged)return;
   restorePosition??=currentPosition();
   render();
   return;
  }
  if(message.type==='ACCOUNT_SETTLEMENT_STATUS_RESULT'&&approvalRecovery?.lookupId===message.requestId&&save&&message.company===save.company){
   const result=message.result;
   if(message.ok&&result?.ok===true&&result.company===save.company&&result.requestId===save.requestId&&result.poId===save.input.id)completeApproval();
   else nextApprovalCheck();
   return;
  }
  if(message.type==='ACCOUNT_CHECK_RESULT'&&save&&message.company===save.company&&message.requestId===save.requestId){
   if(message.ok&&message.result?.ok&&message.result.requestId===save.requestId){completeApproval();return;}
   const messageError=message.error||message.result?.error||'Save not confirmed.';
   if(message.result?.retryable!==false&&/confirmed|processing|timeout|network|fetch|unable to handle/i.test(messageError)){recoverApproval(save);return;}
   clearTimeout(approvalRecovery?.timer);approvalRecovery=null;save=null;unlockApproval(false);
   document.querySelector('#company').disabled=false;approvalMessage(messageError);
  }
 });
 document.addEventListener('click',event=>{const button=event.target.closest('button');if(!button)return;
  if(button.id==='accountRefresh'){
   const cursor=/cursor is no longer available/i.test(error)?null:selectedCursor;
   invalidateSnapshots();request(false,cursor);
   if(view==='dashboard')window.accountFinanceOverview?.refresh();
   return;
  }if(button.id==='accountLogin'){window.parent.postMessage({type:'ACCOUNT_LOGIN_REQUEST'},'*');return;}if(button.id==='accountDialogDone'){if(!save)dialog.close();return;}
  if(button.dataset.workFilter){
   if(save||window.accountSettlement.busy())return;
   workFilter=workFilter===button.dataset.workFilter?'':button.dataset.workFilter;
   filter='ACTIVE';locationStore.save('finance-creditor',{company,filter});
   clearTimeout(searchTimer);request();
   return;
  }
  if(button.dataset.accountState){if(save||window.accountSettlement.busy())return;clearTimeout(searchTimer);workFilter='';filter=button.dataset.accountState;if(view==='creditor')locationStore.save('finance-creditor',{company,filter});request();return;}
  if(button.dataset.accountPage&&(save||window.accountSettlement.busy()||pending&&!pending.background))return;
  if(button.dataset.accountPage==='next'&&data?.pageInfo?.nextCursor){const next=data.pageInfo.nextCursor;cursors.push(data.currentCursor||null);request(false,next);return;}
  if(button.dataset.accountPage==='previous'&&cursors.length){const cursor=cursors.pop();request(false,cursor);return;}
  const row=data?.orders.find(row=>row.id===(button.dataset.po||button.dataset.accountFiles||button.dataset.accountPath||button.dataset.accountCheck||button.dataset.accountConfirm||button.dataset.accountReview||button.dataset.accountDocument||button.dataset.accountProofs||button.dataset.accountCreditReview));if(!row)return;if(button.hasAttribute('data-wb-lock')){if(!save)window.accountSettlement.confirmOrder(row,button.dataset.version);return;}if(button.dataset.settlement){window.accountSettlement.edit(row,button.dataset.settlement);return;}
  if(button.dataset.accountCreditReview){
   const amount=row.docsWorkflow?.overpaymentCents;
   if(!Number.isSafeInteger(amount)||amount<=0||row.supplierAccount?.closed)return;
   const id=esc(row.id);
   modal(row,'Review supplier credit','<h3>MYR '+window.accountSettlement.money(amount)+'</h3><p>Confirm how the supplier is settling the overpayment.</p><div class="settlement-tools"><button data-settlement="credit" data-po="'+id+'">Retain supplier credit</button><button data-settlement="refund" data-po="'+id+'">Record received refund</button><button data-account-document="'+id+'" data-document-type="CN">View CN</button></div>');
   return;
  }
  if(button.dataset.accountReview){if(window.accountPaymentLayout.isClosed(row)){files(row);return;}const a=window.accountPaymentLayout.amounts(row);modal(row,'Review Payment','<div class="acc-review-facts">'+[['Requested',a.requested],['Paid',a.paid],['Balance',a.balance]].map(([label,value])=>'<div><small>'+label+' MYR</small><b>'+window.accountSettlement.money(value)+'</b></div>').join('')+'</div>'+window.accountPaymentLayout.bank(row)+window.accountPaymentLayout.pill(row)+window.accountPaymentLayout.docs(row)+'<div class="settlement-tools">'+(window.accountSettlement.primaryReceiptAction(row)??((row.procurementHandoff?.stage==='SUBMITTED'?'<button data-settlement="handoff:TAKE_OWNERSHIP" data-po="'+esc(row.id)+'">Reviewing</button>':'')+'<button data-settlement="payment" data-po="'+esc(row.id)+'">Record Payment</button>'))+'<button data-settlement="handoff:RETURN_PROCUREMENT" data-po="'+esc(row.id)+'">Report Problem</button></div><details><summary>Reconciliation and history</summary>'+window.accountSettlement.tools(row)+'<button data-account-files="'+esc(row.id)+'">All files and checks</button><button data-account-path="'+esc(row.id)+'">History</button></details>');return;}
  if(button.dataset.accountDocument){
   const type=button.dataset.documentType, flow=row.docsWorkflow||{}, isClosed=window.accountPaymentLayout.isClosed(row);
   const groups={REQUEST:['PI','SO','INV','REBATE'],GRN:['GRN','DO'],INVOICE:['INV'],PI:['PI','SO']};
   const types=groups[type]||[type];
   const docs=row.documents.filter(doc=>doc.linked&&!doc.superseded&&types.includes(doc.type));
   const label={REQUEST:'Payment Request',GRN:'Goods Received Note',INVOICE:'Purchase Invoice',CN:'Credit Note'}[type]||type;
   const issues=types.filter(key=>key!=='SO'||!types.includes('PI')).map(key=>window.accountPaymentLayout.issueCards(row,key)).join('');
   const files=docs.map(doc=>'<div class="account-file"><span><b>'+esc(doc.name||doc.number)+'</b><small>'+esc(stamp(doc.uploadedAt))+' · by '+esc(doc.uploadedBy||'—')+'</small>'+(Number.isSafeInteger(doc.declaredCents)?'<small>MYR '+window.accountSettlement.money(doc.declaredCents)+'</small>':'')+'</span>'+window.privatePurchasePdf.control(row,doc,null)+
      (row.documentWorkflowV2&&doc.type==='CN'?'':window.accountPaymentLayout.reportTools(row,doc))+'</div>').join('');
   const summary=type==='GRN'&&flow.grn?'<p>'+flow.grn.quantity+' CTN · MYR '+window.accountSettlement.money(flow.grn.cents)+'</p>':type==='INVOICE'&&flow.pi?'<p>'+flow.pi.quantity+' CTN · MYR '+window.accountSettlement.money(flow.pi.cents)+'</p>':'';
   const warning=flow.discrepancy&&['GRN','INVOICE'].includes(type)?'<p class="account-notice error">GRN and Purchase Invoice differ.</p>':type==='CN'&&flow.overpaymentCents>0&&!flow.overpaymentResolved?'<p class="account-notice error">Overpaid MYR '+window.accountSettlement.money(flow.overpaymentCents)+' · Confirm supplier Credit Note</p>':'';
   const upload=type==='CN'&&row.documentWorkflowV2&&!isClosed?'<button type="button" data-settlement="upload-cn" data-po="'+esc(row.id)+'">Upload Credit Note</button>':'';
   const verify=!isClosed&&(type==='INVOICE'||type==='CN')?'<button type="button" data-settlement="amounts" data-po="'+esc(row.id)+'">Confirm amounts and invoice quantity</button>':'';
   const review=type==='REQUEST'&&!isClosed&&row.procurementHandoff?.submitted?window.accountSettlement.tools(row):'';
   modal(row,label,window.accountPaymentLayout.issueHelp()+warning+summary+issues+(files||'<p>No file recorded.</p>')+upload+verify+review+(type==='REQUEST'?window.accountSettlement.proofs(row):''));
   return;
  }
  if(button.dataset.accountRestore){modal(row,'Restore payment or refund proof',window.accountSettlement.restoreLinks(row));return;}
  if(button.dataset.accountProofs){modal(row,'Pay Slip',window.accountSettlement.proofs(row)+(window.accountPaymentLayout.isClosed(row)?'':'<button data-settlement="payment" data-po="'+esc(row.id)+'">Record another payment</button>'));return;}
  if(button.dataset.accountFiles)files(row,button.hasAttribute('data-account-short-receipt'));else if(button.dataset.accountPath)history(row);else if(button.dataset.accountCheck)window.accountSettlement.edit(row,'check');else if(button.dataset.accountConfirm){if(save){sendSave();return;}const reason=document.querySelector('#accountCheckReason').value.trim();if(row.invoiceChecked&&!reason){document.querySelector('#accountSaveError').textContent='Enter the cancellation reason.';return;}save={type:'ACCOUNT_CHECK_REQUEST',company,requestId:crypto.randomUUID(),input:{id:row.id,version:row.version,action:'INVOICE_CHECK',enabled:!row.invoiceChecked,reason}};sendSave();}
 });
 document.addEventListener('change',event=>{if(event.target.id==='accountHistoryMonth'){historyMonth=event.target.value;render();}if(event.target.id==='accountSupplier'){supplier=event.target.value;if(queryMode()){cursors=[];request();}else render();}if(event.target.id==='accountDateFrom'||event.target.id==='accountDateTo'){dateFrom=document.querySelector('#accountDateFrom')?.value||'';dateTo=document.querySelector('#accountDateTo')?.value||'';cursors=[];request();}if(event.target.id==='accountState'){filter=event.target.value;render();}});
 document.addEventListener('input',event=>{if(event.target.id==='accountSearch'){search=event.target.value;if(queryMode()){clearTimeout(searchTimer);searchTimer=setTimeout(()=>{cursors=[];request();},300);}else{const position=event.target.selectionStart;render();const input=document.querySelector('#accountSearch');input.focus();input.setSelectionRange(position,position);}}});
 dialog.addEventListener('close',()=>dialog.classList.remove('audit-dialog'));dialog.addEventListener('cancel',event=>{if(save)event.preventDefault();});
 setInterval(refreshSupplierAccounts,30000);
 document.addEventListener('visibilitychange',refreshSupplierAccounts);
 window.addEventListener('beforeunload',event=>{if(save){event.preventDefault();event.returnValue='';}});
 runIndexMaintenance();
})();
