(()=>{'use strict';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),$=id=>document.getElementById(id);
const paths={truck:'M2 6h12v10H2z M14 10h4l4 4v2h-8 M5 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4 M18 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4 M23 3v18',issue:'M12 3 2 21h20z M12 9v5 M12 17v1',thumb:'M7 10v11H3V10z M7 11l5-8h2v7h6l1 2-3 9H7',box:'M3 7l9-4 9 4v11l-9 4-9-4z M3 7l9 4 9-4 M12 11v11',review:'M4 3h11l5 5v13H4z M14 3v6h6 M8 13h8 M8 17h6',camera:'M3 7h4l2-3h6l2 3h4v14H3z M12 10a4 4 0 1 0 0 8 4 4 0 0 0 0-8'};
const icon=n=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[n]+'"/></svg>';
function stamp(v){const d=new Date(v);return v&&Number.isFinite(d.getTime())?new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(d).replaceAll('/','-').replace(',',''):'—';}
const validCbm=v=>typeof v==='number'&&Number.isFinite(v)&&v>0;
let cbmRequest=null,cbmTimer;
const companyName=()=>company==='GHR'?'Global HR Sdn. Bhd.':'North Cape Trading Sdn. Bhd.';
let company='NCT',data={orders:[],deliveryTasks:[]},callbacks={},filter='',currentView='receiving',pending=null,saving=false,photos=[],target=null,mode='',timer,customerFilter='';
const dialog=document.createElement('dialog');dialog.id='warehouseAction';dialog.className='wh-action';document.body.appendChild(dialog);
function modal(title,subtitle,body,saveLabel,save){dialog.classList.remove('wh-cbm');dialog.innerHTML='<div class="dialog-header"><div><strong>'+esc(title)+'</strong><h2>'+esc(subtitle)+'</h2></div><button data-wh-close aria-label="Close">×</button></div><div class="dialog-body">'+body+'<p id="whError" role="alert"></p><p id="whInfo" role="status"></p></div><footer><button data-wh-close>Cancel</button>'+(saveLabel?'<button id="whSave" class="primary">'+esc(saveLabel)+'</button>':'')+'</footer>';dialog.querySelectorAll('[data-wh-close]').forEach(b=>b.onclick=close);if(saveLabel)$('whSave').onclick=save;if(!dialog.open)dialog.showModal();}
function close(){if(saving||pending){error('Confirm the pending save first. 请先核对待确认的保存。');return;}dialog.close();photos=[];target=null;cbmRequest=null;clearTimeout(cbmTimer);}
dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
function error(v){if($('whError'))$('whError').textContent=v;}
function incomingDocumentStatus(state) {
 const status={AVAILABLE:['blue','DO Uploaded'],MISSING:['orange','DO Pending'],PROBLEM:['red','DO Needs Review']};
 return status[state]||['gray','DO Status Unavailable'];
}
function completionStatus(row) {
 const completedAt = row.workroomCompletedAt || row.completedAt;
 const date = stamp(completedAt).split(' ')[0];
 const time = date === '—' ? '' : '<time datetime="'+esc(completedAt)+'" aria-label="Completed '+esc(date)+'">'+esc(date)+'</time>';
 const verified=row.lines.length>0&&row.lines.every(line=>line.planned>0&&line.accepted===line.planned&&line.remaining===0&&!line.issue&&!(line.rejected>0));
 return '<span class="warehouse-completion"><span class="warehouse-completion-badge '+(verified?'warehouse-verified-qty':'warehouse-closed-balance')+'">'+(verified?'✓ Received in full':hasStoppedBalance(row)?'Closed balance':'Closed')+'</span>'+time+'</span>';
}
function hasStoppedBalance(row) {
 return row.lines.some(line=>line.receivingStoppedWaiting===true&&line.remaining>0);
}
function receivingClosure(row) {
 return hasStoppedBalance(row)?'<small class="wh-instruction">Purchase stopped waiting 采购已停止等货</small>':'';
}
function incomingMobile(rows) {
 if (!rows.length) return '<p class="incoming-mobile-empty">No tasks 暂无任务</p>';
 return '<ul class="incoming-mobile-list" aria-label="Incoming purchase orders">'+rows.map(row=>{
  const complete=row.status==='COMPLETE';
  const issue=row.status==='ISSUE';
  const partial=row.status==='PARTIAL'||row.lines.some(line=>line.accepted>0)&&row.lines.some(line=>line.remaining>0);
  const state=complete?'complete':issue?'issue':'receive';
  const action=complete?'View receipt':issue?'Review receiving issue':'Open receipt';
  const documentIssue=row.documentState==='PROBLEM'?' · DO needs review':'';
  const status=row.cbmHold?'Received · Waiting for CBM 已收货 · 等待 CBM':complete?completionStatus(row):issue?'Receiving issue'+documentIssue:partial?'Receiving in progress'+documentIssue:'Ready to receive'+documentIssue;
  const count=row.lines.length;
  const transport=(row.selfCollect?'Self collect':'Supplier delivery')+' · '+count+(count===1?' item':' items');
  return '<li><button type="button" class="incoming-card outdoor-incoming-card" data-outdoor-state="'+state+'" data-entry="'+esc(row.id)+'" aria-label="'+action+' '+esc(row.number)+' · '+esc(row.supplierName)+'">'
   +'<span class="incoming-card-content"><strong>'+esc(row.supplierName)+'</strong><span class="incoming-po"><b>'+esc(row.number)+'</b></span>'
   +'<span class="incoming-transport">'+transport+'</span><span class="incoming-outdoor-status">'+status+'</span>'+(!complete?receivingClosure(row):'')+'</span>'
   +'<span class="incoming-chevron" aria-hidden="true">'+(issue?icon('issue'):complete?'✓':'›')+'</span></button></li>';
 }).join('')+'</ul>';
}
function receivingHistoryMobile(rows) {
 if (!rows.length) return '<p class="incoming-mobile-empty">No receipts for this month 收货记录为空</p>';
 const completedAt = row => row.workroomCompletedAt || row.completedAt || row.history.at(-1)?.at || '';
 const sorted = [...rows].sort((left, right) => String(completedAt(right)).localeCompare(String(completedAt(left))));
 return '<ul class="incoming-mobile-list" aria-label="Receiving history">'+sorted.map(row=>{
  const [tone, documentStatus] = incomingDocumentStatus(row.documentState);
  const accepted = row.lines.reduce((total, line) => total + line.accepted, 0);
  const last = row.history.findLast(event => event.lines.some(line => line.kind !== 'CORRECTION' && (line.accepted > line.beforeAccepted || line.rejected > line.beforeRejected)));
  const timestamp = last?.at || completedAt(row);
  const detail = timestamp ? '<time datetime="'+esc(timestamp)+'">'+esc(stamp(timestamp))+'</time>' : '';
  const actor = last?.by ? ' · '+esc(last.by) : '';
  return '<li><button type="button" class="incoming-card receiving-history-card" data-entry="'+esc(row.id)+'" aria-label="View receipt '+esc(row.number)+' · '+esc(row.supplierName)+'">'
   +'<span class="incoming-card-content"><strong>'+esc(row.supplierName)+'</strong><span class="incoming-po"><b>'+esc(row.number)+'</b></span>'
   +'<span class="incoming-meta">'+detail+actor+'<span class="incoming-do '+tone+'">'+esc(documentStatus)+'</span></span>'+completionStatus(row)+'</span>'
   +'<span class="receiving-history-qty"><b>'+accepted+'</b><small>Rcv CTN</small></span><span class="incoming-chevron" aria-hidden="true">›</span></button></li>';
 }).join('')+'</ul>';
}
function incoming(rows,title){
 const visible=rows.map(r=>({...r,status:r.workroomStatus||r.status})).filter(r=>!filter||filter==='pending'&&r.status!=='COMPLETE'||filter==='issue'&&r.status==='ISSUE'||filter==='purchase'&&r.shortageIssues?.some(i=>!i.decision||i.decision.customerDecision==='PENDING'));
 const history=title.startsWith('Receiving History'), completed=title.startsWith('Completed Tasks');
 return '<section class="warehouse-section panel'+(history?' receiving-history-panel':' incoming-panel')+'">'+(history?'<h2>'+esc(title)+' · '+visible.length+'</h2>':'')+'<div class="table-scroll"><table class="wh-incoming"><colgroup><col style="width:10%"><col style="width:21%"><col style="width:13%"><col style="width:7%"><col style="width:10%"><col style="width:23%"><col style="width:11%"><col style="width:5%"></colgroup><thead><tr>'+['Since','Supplier Name','Our PO No.','Receiving','Task Qty','Message',completed?'Completion':'Received','D.O.'].map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+visible.map(r=>{
  const planned=r.lines.reduce((n,l)=>n+l.planned,0),accepted=r.lines.reduce((n,l)=>n+l.accepted,0),issue=r.status==='ISSUE',decision=r.shortageIssues?.find(i=>i.decision&&i.decision.customerDecision!=='PENDING'),last=r.history.findLast(event=>event.lines.some(line=>line.kind!=='CORRECTION'&&(line.accepted>line.beforeAccepted||line.rejected>line.beforeRejected)));
  const docTone={MISSING:'orange',AVAILABLE:'blue',PROBLEM:'red'}[r.documentState]||'gray';
  return '<tr><td data-label="Since">'+(r.status==='COMPLETE'?'<b>'+esc(stamp(r.createdAt))+'</b>':'<b>'+esc(relative(r.createdAt))+'</b><small>'+esc(stamp(r.createdAt))+'</small>')+'<small>'+(r.createdBy?'by '+esc(r.createdBy):'—')+'</small></td><td data-label="Supplier Name"><strong>'+esc(r.supplierName)+'</strong><small>'+(r.selfCollect?'Self Collect 自取':'Supplier Deliver 供应商送货')+'</small></td><td data-label="Our PO No."><b>'+esc(r.number)+'</b>'+(r.cbmHold?' <small>Received · Waiting for CBM 已收货 · 等待 CBM</small>':'')+' <button class="wh-review" data-wh-review="'+esc(r.id)+'" aria-label="Review '+esc(r.number)+'">'+icon('review')+'</button></td><td data-label="Receiving"><button class="wh-square '+(issue?'red':r.status==='COMPLETE'?'blue':'orange')+'" data-entry="'+esc(r.id)+'" aria-label="Receive '+esc(r.number)+'">'+icon(issue?'issue':r.status==='COMPLETE'?'thumb':'truck')+'</button></td><td data-label="Task Qty"><b class="quantity-aligned"><span>'+(r.approvedReceiptTarget??planned)+'</span><span class="quantity-divider" aria-hidden="true">|</span><span class="'+(r.receivingStoppedWaiting?'wh-badge stopped':issue?'wh-badge red':'')+'">'+accepted+'</span></b>'+(r.approvedReceiptTarget!==null&&r.approvedReceiptTarget!==undefined&&r.approvedReceiptTarget!==planned?'<small>Adjusted target 已确认数量 · P.O. '+planned+'</small>':'')+'</td><td data-label="Message">'+receivingClosure(r)+(decision?'<small class="wh-instruction">'+esc(({WAIT:'Awaiting balance 等待补货',STOP:'No further delivery 不再补货'})[decision.decision.customerDecision]||'')+' '+esc(decision.decision.customerMessage||'')+'</small>':'')+'</td><td data-label="'+(completed?'Completion':'Received')+'">'+(completed?completionStatus(r):last?'<b>'+(last.by?'By '+esc(last.by):'—')+'</b><small>'+esc(stamp(last.at))+'</small>':'—')+'</td><td data-label="D.O."><span class="wh-square wh-do-status '+docTone+'" role="img" aria-label="'+esc(({MISSING:'Supplier D.O. pending upload',AVAILABLE:'Supplier D.O. uploaded',PROBLEM:'Supplier D.O. needs review'})[r.documentState]||'Supplier D.O. status unavailable')+'">DO</span></td></tr>';
 }).join('')+(visible.length?'':'<tr><td colspan="8" class="empty-cell">No tasks 暂无任务</td></tr>')+'</tbody></table></div>'+'<div class="incoming-mobile">'+(history?receivingHistoryMobile(visible):incomingMobile(visible))+'</div>'+'</section>';
}
function relative(v){const d=new Date(v),days=Math.floor((Date.now()+28800000)/86400000)-Math.floor((d.getTime()+28800000)/86400000);return !Number.isFinite(days)?'—':days===0?'Today':days===1?'Yesterday':days+' Days ago';}
function cards(view){currentView=view;const delivery=view==='customers',items=delivery?data.deliveryTasks:data.orders;
 const definitions=delivery?[['pending','Pending Packing','待备货',items.filter(i=>!i.prepared&&!i.dispatched).length,'orange'],['issue','Loading Issues','装货异常',items.filter(i=>i.stale||i.status==='PARTIAL').length,'red'],['ready','Ready to Load','待装货',items.filter(i=>i.prepared&&i.loaded<i.quantity).length,''],['loaded','Loaded','已装货',items.filter(i=>i.status==='LOADED').length,'']]:[['pending','Pending Receiving','待处理的 PO',items.filter(i=>i.status!=='COMPLETE').length,'orange'],['issue','High Risk','高危入库',items.filter(i=>i.status==='ISSUE').length,'red'],['purchase','Awaiting Purchase','等待采购处理',items.filter(i=>i.shortageIssues?.some(s=>!s.decision||s.decision.customerDecision==='PENDING')).length,'']];
 return definitions.map(([key,en,zh,n,color])=>'<button class="wh-card '+(n?color:'')+(filter===key?' selected':'')+'" data-wh-filter="'+key+'" aria-pressed="'+(filter===key)+'"><span><b>'+en+'</b><small>'+zh+'</small></span><strong>'+n+'</strong></button>').join('');
}
function deliveryMessage(i){return window.departmentMessages?.cell?.(i,'','SUPPORT','DELIVERY')||'';}
const customerCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const compareCustomerText = (a, b) => customerCollator.compare(String(a ?? '').trim(), String(b ?? '').trim());
function delivery(){const q=$('search').value.trim().toLowerCase(),items=data.deliveryTasks.filter(i=>(!customerFilter||i.customerId===customerFilter)&&(!q||[i.customerName,i.barcode,i.name,i.batch].join(' ').toLowerCase().includes(q))&&(!filter||filter==='pending'&&!i.prepared&&!i.dispatched||filter==='issue'&&(i.stale||i.status==='PARTIAL')||filter==='ready'&&i.prepared&&i.loaded<i.quantity||filter==='loaded'&&i.status==='LOADED')).sort((a, b) => compareCustomerText(a.customerName, b.customerName) || compareCustomerText(a.customerId, b.customerId));
 return '<section class="warehouse-section panel"><h2>Delivery Tasks 发货任务 · '+items.length+'</h2><div class="table-scroll"><table class="wh-delivery"><colgroup><col style="width:19%"><col style="width:23%"><col style="width:8%"><col style="width:8%"><col style="width:9%"><col style="width:9%"><col style="width:9%"><col style="width:17%"><col style="width:7%"></colgroup><thead><tr>'+['Customer','Descriptions','Ready Stock','Task Qty','Packing','Loaded Qty','Expiry','Message','Status'].map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+items.map(i=>'<tr><td data-label="Customer"><strong>'+esc(i.customerName)+'</strong><small>ETA: '+esc(i.estimatedShipmentDate||'—')+(i.batch?' · '+esc(i.batch):'')+'</small></td><td data-label="Descriptions"><small>'+esc(i.barcode)+(!validCbm(i.cbmPerCtn)&&!i.orphaned&&!i.dispatched?' <button class="wh-cbm-pill" data-wh-cbm="'+esc(i.id)+'" aria-label="Fetch missing CBM 抓取缺失体积">CBM</button>':'')+'</small><strong>'+esc(i.name)+'</strong><small>'+esc(i.packing)+'</small></td><td data-label="Ready Stock"><b>'+esc(i.readyStock>0?i.readyStock:'')+'</b></td><td data-label="Task Qty"><b>'+i.quantity+'</b></td><td data-label="Packing"><button class="wh-square '+(i.prepared?'blue':'orange')+'" data-wh-pack="'+esc(i.id)+'" aria-label="'+(i.prepared?'View packing evidence':'Confirm prepared goods')+'">'+icon(i.prepared?'thumb':'camera')+'</button><small>'+esc(i.preparedAt?stamp(i.preparedAt):'')+'</small></td><td data-label="Loaded Qty"><button class="wh-loaded '+(i.stale||i.status==='PARTIAL'?'red-text':i.status==='LOADED'?'blue-text':'')+'" data-wh-load="'+esc(i.id)+'">'+i.loaded+'</button><small>'+esc(i.loadedAt?stamp(i.loadedAt):'')+'</small></td><td data-label="Expiry"><input class="wh-expiry" type="date" min="1900-01-01" max="9999-12-31" aria-label="Expiry date for '+esc(i.name)+'" data-wh-expiry="'+esc(i.id)+'" value="'+esc(i.expiryDate||'')+'" '+(i.dispatched||i.orphaned||i.stale||pending||saving?'disabled':'')+'></td><td data-label="Message">'+deliveryMessage(i)+(i.stale?'<small class="red-text">Task changed; review required 任务已变更，须核对</small>':'')+'</td><td data-label="Status"><span class="wh-state '+(i.stale||i.status==='PARTIAL'?'red-text':i.prepared?'blue-text':'orange-text')+'">'+icon(i.stale||i.status==='PARTIAL'?'issue':i.prepared?'thumb':'box')+'</span></td></tr>').join('')+(items.length?'':'<tr><td colspan="8" class="empty-cell">No tasks 暂无任务</td></tr>')+'</tbody></table></div></section><details class="wh-dispatch"><summary>Dispatch 发货确认</summary><p>Confirmed Loaded cartons leave stock once. Invoice and Dispatch record the same goods without another deduction.<br>Loaded 保存成功即扣一次库存；开票与 Dispatch 沿用同批货，不再扣量。</p><div id="whOriginalDispatch"></div></details>';
}
function hydrate(){
 document.querySelectorAll('[data-wh-expiry]').forEach(input=>{input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();input.blur();}};input.onblur=()=>{if(pending||saving||!input.value)return;if(!input.checkValidity()){input.reportValidity();return;}const item=data.deliveryTasks.find(row=>row.id===input.dataset.whExpiry);if(!item)return;pending={type:'WAREHOUSE_PREPARATION_REQUEST',company,requestId:crypto.randomUUID(),input:{action:'EXPIRY',id:item.id,version:item.version,expiryDate:input.value}};try{sessionStorage.setItem('warehousePending/'+company,JSON.stringify(pending));}catch(_){}modal(item.customerName,'Expiry Date 到期日期','<p>'+esc(item.name)+'</p><p>'+esc(input.value)+'</p>','Retry',send);send();};});
 document.querySelectorAll('[data-wh-cbm]').forEach(b=>b.onclick=()=>openCbm(b.dataset.whCbm));
 $('track').querySelectorAll('[data-wh-filter]').forEach(b=>b.onclick=()=>{filter=filter===b.dataset.whFilter?'':b.dataset.whFilter;callbacks.render();});
 document.querySelectorAll('[data-wh-review]').forEach(bindReview);
 document.querySelectorAll('[data-wh-pack]').forEach(b=>b.onclick=()=>prepare(b.dataset.whPack,'PACK'));document.querySelectorAll('[data-wh-load]').forEach(b=>b.onclick=()=>prepare(b.dataset.whLoad,'LOAD'));
 if($('whOriginalDispatch'))window.warehouseDispatch.render($('whOriginalDispatch'),company);
 picker();
}
function picker(){let picker=$('whCustomerPicker');if(!picker){picker=document.createElement('details');picker.id='whCustomerPicker';picker.className='wh-picker';document.querySelector('.filters').prepend(picker);}picker.hidden=currentView!=='customers';$('supplier').hidden=currentView==='customers';
 const customers=new Map(data.deliveryTasks.map(i=>[i.customerId,i.customerName]));if(!customers.has(customerFilter))customerFilter='';const count=id=>data.deliveryTasks.filter(i=>(!id||i.customerId===id)&&i.status!=='LOADED'&&!i.dispatched).length;
 picker.innerHTML='<summary><span>'+esc(customers.get(customerFilter)||'All Customers 全部客户')+'</span><b class="wh-bubble">'+count(customerFilter)+'</b>⌄</summary><div>'+[['','All Customers 全部客户'],...[...customers].sort(([aId, aName], [bId, bName]) => compareCustomerText(aName, bName) || compareCustomerText(aId, bId))].map(([id,name])=>'<button data-wh-customer="'+esc(id)+'"><span>'+esc(name)+'</span><b class="wh-bubble">'+count(id)+'</b></button>').join('')+'<small>Uncompleted task lines 未执行完的任务行数</small></div>';
 picker.querySelectorAll('[data-wh-customer]').forEach(b=>b.onclick=()=>{customerFilter=b.dataset.whCustomer;picker.open=false;callbacks.render();});
}
function openCbm(id){
 if(saving||pending)return;const item=data.deliveryTasks.find(i=>i.id===id);if(!item||validCbm(item.cbmPerCtn))return;
 cbmRequest={type:'WAREHOUSE_CBM_REQUEST',company,taskId:item.taskId,requestId:crypto.randomUUID()};
 modal(item.name,'Update CBM 更新体积','<p>'+esc(item.barcode)+'</p><p id="whCbmValue">CBM: —</p><p class="wh-help">Ask Super Admin to update POINTBASE, then fetch CBM.<br>请先通知管理员补齐 POINTBASE，再抓取 CBM。</p>','Fetch CBM 抓取体积',fetchCbm);dialog.classList.add('wh-cbm');
}
function fetchCbm(){
 if(saving||!cbmRequest)return;saving=true;setBusy();error('');$('whInfo').textContent='Fetching… 抓取中…';parent.postMessage(cbmRequest,'*');clearTimeout(cbmTimer);
 cbmTimer=setTimeout(()=>{saving=false;setBusy();error('Result unconfirmed. Retry. 结果尚未确认，请重试。');$('whInfo').textContent='';},30000);
}
window.addEventListener('message',e=>{
 const m=e.data||{};if(e.source!==parent||m.type!=='WAREHOUSE_CBM_RESULT'||m.company!==company||m.requestId!==cbmRequest?.requestId)return;
 clearTimeout(cbmTimer);saving=false;setBusy();
 if(m.ok&&m.result?.ok&&validCbm(m.result.cbmPerCtn)){
  data.deliveryTasks.filter(i=>i.taskId===cbmRequest.taskId).forEach(i=>{if(!validCbm(i.cbmPerCtn))i.cbmPerCtn=m.result.cbmPerCtn;});
  $('whCbmValue').textContent='CBM: '+m.result.cbmPerCtn;$('whInfo').textContent='Saved 已保存';dialog.querySelector('footer [data-wh-close]').textContent='Close 关闭';error('');$('whSave').hidden=true;cbmRequest=null;callbacks.render();
 }else{error(m.error||'CBM is still unavailable. CBM 仍然缺失。');$('whInfo').textContent='';}
});
function bindReview(button){button.onclick=()=>review(button.dataset.whReview);}
function purchaseOrderItems(order) {
 return '<p class="warehouse-po-item-count">'+order.lines.length+(order.lines.length===1?' item':' items')+'</p><ul class="warehouse-po-items">'+order.lines.map(line=>'<li><span><b>'+esc(line.name)+'</b><small>'+esc([line.packing,line.barcode].filter(Boolean).join(' · '))+'</small></span><strong>'+esc(line.planned)+' CTN</strong></li>').join('')+'</ul>';
}
function review(id){
 const order=data.orders.find(row=>row.id===id);
 if(!order)return;
 modal(order.supplierName,order.number,purchaseOrderItems(order));
 dialog.querySelector('footer [data-wh-close]').textContent='Close';
}

function reviewReceiptHistory(numbers) {
 if(pending||saving||document.querySelector('dialog[open]'))return;
 const orders=[...new Set(numbers)].map(number=>'<li><b>'+esc(number)+'</b></li>').join('');
 modal(companyName(),'Receipt history review','<p>Receiving is locked for the listed P.O.s.</p><ul>'+orders+
  '</ul><p>Ask Purchase to reconcile the receipt history. In Purchase, select '+esc(company)+' and search for the P.O. number.</p>'+
  '<a href="https://www.ltpos.ai/purchase" target="_blank" rel="noopener">Open Purchase</a>');
 dialog.querySelector('footer [data-wh-close]').textContent='Close';
}

function evidence(){return '<section class="wh-photos"><b>Photos 照片</b><small>Optional · up to 3 per save. 选填，每次最多三张。</small><div><label class="wh-photo-pick">'+icon('camera')+' Camera<input id="whCamera" type="file" accept="image/*" capture="environment" hidden></label><label class="wh-photo-pick">Gallery<input id="whGallery" type="file" accept="image/jpeg,image/png,image/webp" multiple hidden></label></div><div id="whPhotoDraft"></div></section>';}
function prepare(id,action){if(pending||saving){resume();return;}target=data.deliveryTasks.find(i=>i.id===id);mode=action;photos=[];const ready=target.prepared;
 modal(target.customerName,(action==='PACK'?(ready?'Packing Evidence 备货凭证':'Confirm Packing 确认备好货'):'Confirm Loading 确认上好货'),'<p><b>'+esc(target.name)+'</b><small>'+esc(target.barcode)+' · '+esc(target.packing)+(target.batch?' · '+esc(target.batch):'')+'</small></p>'+(action==='PACK'?'<p>Confirm all <b>'+target.quantity+' CTN</b> are prepared and packed.<br>确认本批 <b>'+target.quantity+' 箱</b>已备齐并包装完成。</p><p class="wh-help">'+(ready?'Confirmed 确认：'+esc(stamp(target.preparedAt)):'Updates Sales and Buyer progress after saving.<br>保存后更新销售及客户进度。')+'</p>':'<label>Loaded Qty 已装箱数<input id="whLoaded" type="number" min="0" max="'+target.quantity+'" step="1" inputmode="numeric" value="'+target.loaded+'"></label><p class="wh-help">Task Qty 任务量：'+target.quantity+' CTN<br>Enter cumulative actual loaded cartons. A successful save removes them from stock once. A decrease requires supervised correction.<br>填写累计实装箱数，保存成功即扣一次库存；减少已出库数量须经主管更正。</p>')+evidence()+'<label>Note 说明<textarea id="whNote" maxlength="1000" rows="2" placeholder="Required for partial loading or corrections 少装或更正须说明"></textarea></label>'+(target.photos.length?'<details><summary>Saved Photos 已保存照片 · '+target.photos.length+'</summary>'+target.photos.map(p=>'<p><a target="_blank" rel="noopener" href="https://drive.google.com/file/d/'+encodeURIComponent(p.fileId)+'/view">'+esc(p.stage==='PACKING'?'Packing 备货':'Loading 装货')+' · '+esc(stamp(p.at))+'</a></p>').join('')+'</details>':'')+(ready&&action==='PACK'&&!target.loaded?'<details><summary>Correction 更正</summary><p>To reverse preparation, enter a reason above. 已备货撤回须在上方说明原因。</p><button id="whUnpack">Reverse Packing</button></details>':''),ready&&action==='PACK'?'Save Photos':'Confirm',()=>save(ready&&action==='PACK'?'PHOTOS':action));
 if($('whUnpack'))$('whUnpack').onclick=()=>save('UNPACK');[$('whCamera'),$('whGallery')].forEach(input=>input.onchange=async()=>{try{if(photos.length+input.files.length>3)throw Error('Maximum three photos. 最多三张照片。');saving=true;setBusy();$('whInfo').textContent='Preparing photos… 正在处理照片…';for(const file of input.files)photos.push(await compress(file));paintPhotos();}catch(e){error(e.message);}finally{saving=false;setBusy();$('whInfo').textContent='';input.value='';}});
}
async function compress(file,receivingOptions){
 const unreadable='This format cannot be read. Choose JPEG, PNG or WebP. 请改选 JPEG、PNG 或 WebP 照片。';
 if(!file.type.startsWith('image/')||file.size>25*1024*1024)throw Error('Select a photo under 25 MB. 请选择25MB以内照片。');
 let image,objectUrl;
 const canvas=document.createElement('canvas');
 let blob,preview,legacyHash;
 const container=receivingOptions?.container===true,limit=(container?210:650)*1024;
 try{
  try{image=await createImageBitmap(file);}catch{
   if(!receivingOptions)throw Error(unreadable);
   objectUrl=URL.createObjectURL(file);
   image=new Image();image.src=objectUrl;
   try{await image.decode();}catch{throw Error(unreadable);}
  }
  const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height;
  const context=canvas.getContext('2d');
  const profiles=receivingOptions?[[1600,.78],[1600,.65],[1280,.68],[1024,.62],[768,.56],[512,.5]]:[[1600,.78]];
  for(const [maximum,quality] of profiles){
   const scale=Math.min(1,maximum/Math.max(width,height));
   const w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
   if(!blob||canvas.width!==w||canvas.height!==h){
    canvas.width=w;canvas.height=h;
    context.drawImage(image,0,0,w,h);
   }
   blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
   if(blob&&blob.size<=limit)break;
   if(container&&!legacyHash&&blob&&blob.size<=650*1024){
    legacyHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),n=>n.toString(16).padStart(2,'0')).join('');
   }
  }
  if(container&&(!blob||blob.size>limit))throw Error('Photo is too large. Choose another photo. 照片过大，请更换。');
  if(receivingOptions?.preview&&blob&&blob.size<=650*1024){
   const scale=Math.min(1,220/Math.max(width,height));
   canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
   context.drawImage(image,0,0,canvas.width,canvas.height);
   preview=canvas.toDataURL('image/jpeg',.72);
  }
 }finally{
  image?.close?.();
  if(objectUrl)URL.revokeObjectURL(objectUrl);
  canvas.width=0;canvas.height=0;
 }
 if(!blob||blob.size>650*1024)throw Error(receivingOptions?'Could not process this photo. Retake the photo or choose another image. 无法处理此照片，请重拍或选择其他图片。':'Photo is too large after compression. 请选较小照片。');
 const bytes=new Uint8Array(await blob.arrayBuffer());
 const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
 let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
 return {mimeType:'image/jpeg',base64:btoa(binary),sha256,...(preview?{preview}:{}),...(legacyHash?{legacyHash}:{})};
}
function paintPhotos(){const host=$('whPhotoDraft');host.innerHTML=photos.map((p,i)=>'<span><img alt="Selected photo 待上传照片" src="data:'+p.mimeType+';base64,'+p.base64+'"><button data-remove-photo="'+i+'" aria-label="Remove photo">×</button></span>').join('');host.querySelectorAll('[data-remove-photo]').forEach(b=>b.onclick=()=>{photos.splice(Number(b.dataset.removePhoto),1);paintPhotos();});}
function setBusy(){dialog.querySelectorAll('input,textarea,button').forEach(e=>e.disabled=saving);}
function save(action){if(saving)return;if(pending){send();return;}const loaded=Number($('whLoaded')?.value||0),note=$('whNote').value.trim();if(action==='LOAD'&&(!/^\d+$/.test($('whLoaded').value)||loaded>target.quantity)){error('Enter whole cartons within Task Qty. 请输入不超过任务量的整数箱数。');return;}if((action==='UNPACK'||action==='LOAD'&&(loaded<target.quantity||loaded<target.loaded))&&!note){error('Enter a reason. 请填写原因。');return;}pending={type:'WAREHOUSE_PREPARATION_REQUEST',company,requestId:crypto.randomUUID(),input:{action,id:target.id,version:target.version,note,loaded,photos,photoStage:mode==='LOAD'?'LOADING':'PACKING'}};try{sessionStorage.setItem('warehousePending/'+company,JSON.stringify(pending));}catch{error('Keep this window open until confirmed. 请保留窗口直到保存确认。');}send();}
function send(){error('');saving=true;setBusy();$('whInfo').textContent='Saving… 保存中…';parent.postMessage(pending,'*');clearTimeout(timer);timer=setTimeout(()=>{if(pending){saving=false;setBusy();$('whSave').textContent='Retry';error('Save unconfirmed. Retry the same save. 保存尚未确认，请重试同一次保存。');}},30000);}
function resume(){modal('Pending Save 待确认保存','Resume Save 继续核对','<p>Retry the original save. Do not enter the same work again.<br>请重试原保存，不要重复登记。</p>','Retry',send);}
window.addEventListener('message',e=>{const m=e.data||{};if(e.source!==parent||m.company!==company||m.type!=='WAREHOUSE_PREPARATION_RESULT'||m.requestId!==pending?.requestId)return;clearTimeout(timer);saving=false;setBusy();if(m.ok&&m.result?.ok){try{sessionStorage.removeItem('warehousePending/'+company);}catch{}pending=null;dialog.close();photos=[];callbacks.refresh();}else{error(m.result?.error||m.error||'Save unconfirmed 保存尚未确认');$('whInfo').textContent='';if(m.result?.retryable===false){pending=null;try{sessionStorage.removeItem('warehousePending/'+company);}catch{}}else $('whSave').textContent='Retry';}});
window.addEventListener('beforeunload',e=>{if(pending||saving){e.preventDefault();e.returnValue='';}});
window.warehouseWorkroom={incoming,incomingDocumentStatus,purchaseOrderItems,bindReview,reviewReceiptHistory,cards,delivery,hydrate,preparePhoto:compress,isBusy:()=>Boolean(pending||saving||dialog.open),setData(result,value,handlers){data={...result,orders:(result.orders||[]).map(r=>({...r,status:r.workroomStatus||r.status})),deliveryTasks:result.deliveryTasks||[]};company=value;callbacks=handlers;if(!pending){try{pending=JSON.parse(sessionStorage.getItem('warehousePending/'+company)||'null');}catch{}if(pending)resume();}let caption=$('whCompanyCaption');if(!caption){caption=document.createElement('p');caption.id='whCompanyCaption';document.querySelector('.title-row').after(caption);}caption.textContent=companyName();},resetFilter(){filter='';}};
})();
