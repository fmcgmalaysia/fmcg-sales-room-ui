(()=>{'use strict';
const $=id=>document.getElementById(id),esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const paths={box:'M3 7l9-4 9 4v11l-9 4-9-4z M3 7l9 4 9-4 M12 11v11',clock:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M12 7v6l4 2',issue:'M12 3L2 21h20z M12 9v5 M12 17v1',good:'M7 10v11H3V10z M7 11l5-8h2v7h6l1 2-3 9H7',bad:'M7 14V3H3v11z M7 13l5 8h2v-7h6l1-2-3-9H7',entry:'M14 4l6 6 M4 20l4-1L21 6l-5-5L3 14z'};
const icon=name=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"></path></svg>`;
const labels={WAITING:['Awaiting Delivery','等待到货'],PARTIAL:['Partially Received','分批到货'],ISSUE:['Receiving Issue','收货异常'],COMPLETE:['Received','收货完成']};
const locationStore=window.masterWorkroomLocation;
const warehouseLocation=locationStore.read('warehouse');
const deliveryView=value=>value==='customers'||value==='loading';
let restorePackingLocation=deliveryView(warehouseLocation?.view);
let company=warehouseLocation?.company||'NCT',view='receiving',receivingFilter='progress',rows=[],customerLines=[],deliveryTasks=[],selected=null,pending=null,saving=false,correcting=false,readRequest='',readTimer;
$('company').value=company;
const month=value=>{if(!value)return '';const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit'}).formatToParts(new Date(value));return parts.find(p=>p.type==='year').value+'-'+parts.find(p=>p.type==='month').value;};
function timestamp(value,relative=false){if(!value)return '—';const date=new Date(value);if(!Number.isFinite(date.getTime()))return '—';const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).map(part=>[part.type,part.value]));const days=Math.floor((Date.now()+28800000)/86400000)-Math.floor((date.getTime()+28800000)/86400000);return relative&&days>=0&&days<2?(days?'Yesterday':'Today'):relative&&days>=2?`${days} Days ago`:`${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}`;}
function notice(message,error=false,receivingOnly=false){$('notice').hidden=!message||receivingOnly&&!['receiving','history'].includes(view);$('notice').dataset.scope=receivingOnly?'receiving':'all';$('notice').textContent=message;$('notice').classList.toggle('error',error);}
let staffConfirmed=false;
let automaticReceivingRead=false, lastReceivingRead=0, receivingSnapshot='';
const receivingReadMessages = {
 SIGN_IN_REQUIRED: ['Sign in required 请登录', 'Sign in with your LTPOS work account to read incoming orders. 请使用 LTPOS 工作账号登入后读取收货订单。'],
 STAFF_UNVERIFIED: ['Staff identity not verified 员工身份未确认', 'Use your verified work email or ask your administrator to confirm your staff record. 请使用已验证的工作邮箱，或联系管理员核对员工资料。'],
 ACCESS_DENIED: ['Warehouse access unavailable 无收货查看权限', 'This account cannot read incoming orders for the selected company. Check your Warehouse permission for this company. 此账号无法读取所选公司的收货订单，请核对该公司的仓库查看权限。'],
 READ_UNAVAILABLE: ['Receiving data unavailable 收货资料待连接', 'Incoming orders could not be read. Retry to reconnect. 收货订单暂时无法读取，请重试。']
};
function showReceivingReadError(message){
 const error = String(message.error || '');
 // During the rollout, an older Wix page may still send the legacy reply.
 const legacyStates = {
  'Please sign in with your approved Master staff account.':'SIGN_IN_REQUIRED',
  'Sign in with your approved staff account.':'SIGN_IN_REQUIRED',
  'Sign in with your verified Google work email.':'STAFF_UNVERIFIED',
  'Staff identity changed. Sign in again.':'STAFF_UNVERIFIED',
  'Staff access is not authorized.':'STAFF_UNVERIFIED',
  'Staff permission does not allow this operation.':'ACCESS_DENIED'
 };
 const status = Object.hasOwn(receivingReadMessages, message.readStatus)
  ? message.readStatus : (Object.hasOwn(legacyStates, error) ? legacyStates[error] : 'READ_UNAVAILABLE');
 const [staffLabel, explanation] = receivingReadMessages[status];
 $('login').hidden = status !== 'SIGN_IN_REQUIRED';
 $('refresh').hidden = status !== 'READ_UNAVAILABLE'||!['receiving','history'].includes(view);
 if (status !== 'READ_UNAVAILABLE') staffConfirmed = false;
 if (!staffConfirmed) $('staff').textContent = staffLabel;
 notice(explanation, true, true);
}
function mergeWarehouseReceipt(rows, company, scope, result) {
  const order = result.orders?.[0];
  if (company !== 'NCT' || !scope?.receiptId || !Array.isArray(result.receiptHistoryReview)) return null;
  if (!scope?.poId || result.company !== company || result.scopePoId !== scope.poId ||
      result.orders?.length !== 1 || order.id !== scope.poId || order.company !== company ||
      order.version === scope.priorVersion ||
      scope.receiptId && !order.history?.some(event => event.id === scope.receiptId)) return null;
  const currentRows = rows.filter(current => current.id === scope.poId && current.company === company);
  const current = currentRows[0];
  if (currentRows.length !== 1 || !order.version || order.number !== current.number ||
      (current.version !== scope.priorVersion && current.version !== order.version) ||
      !['PENDING','COMPLETED'].includes(order.workroomStatus) || !Array.isArray(order.lines) ||
      !order.history?.some(event => event.id === scope.receiptId && event.receiptId === scope.receiptId) ||
      result.receiptHistoryReview.some(value => value !== order.number)) return null;
  return rows.map(current => current.id === scope.poId && current.company === company ? order : current);
}
let scopedReceiptRead=null;
function request(quiet=false,automaticIncoming=false,refreshEntry=false,scope=null){
 if(view==='issues'){window.masterStockExceptions?.open();return;}
 if(deliveryView(view)&&window.warehousePackingTab){window.warehousePackingTab.refresh();return;}
 if(view==='stock'){window.warehouseStockTab?.refresh();return;}if(view==='dispatch'){window.warehouseDispatch.refresh();return;}if(saving||$('entry').open&&!refreshEntry)return;
 automaticReceivingRead=automaticIncoming;
 if(view==='receiving')lastReceivingRead=Date.now();
 readRequest=crypto.randomUUID();scopedReceiptRead=scope;
 const packet={type:'WAREHOUSE_ORDERS_REQUEST',company,requestId:readRequest,...(scope?{poId:scope.poId}:{})};let attempts=0;
 if(quiet!==true)notice('Loading receiving orders 正在读取收货订单…',false,true);
 function send(){
  attempts++;$('refresh').disabled=true;$('refresh').hidden=true;parent.postMessage(packet,'*');clearTimeout(readTimer);
  readTimer=setTimeout(()=>{
   if(readRequest!==packet.requestId||company!==packet.company||!$('refresh').disabled)return;
   const safe=!automaticIncoming&&canRefreshIncoming();
   if(attempts<3&&safe){notice('Reconnecting… 正在恢复连接…',false,true);send();return;}
   $('refresh').disabled=false;if(!staffConfirmed)$('staff').textContent='Data unavailable 资料待连接';
   $('refresh').hidden=!['receiving','history'].includes(view);notice('Read timed out. Existing records are retained. 读取超时，现有记录保留。',true,true);
   if(refreshEntry)showFieldReceiptRefreshError();
  },30000);
 }
 send();
}
const supplierKey=value=>String(value??'').trim();
const mobileIncoming=window.matchMedia?.('(max-width:700px)');
function filtered(){const query=$('search').hidden?'':$('search').value.trim().toLowerCase(),supplier=$('supplier').value;return rows.filter(row=>(!supplier||supplierKey(row.supplierId)===supplier)&&(!query||[row.number,row.supplierName,row.supplierShortName,row.customerName].join(' ').toLowerCase().includes(query)));}
function table(data,title){if(window.warehouseWorkroom)return window.warehouseWorkroom.incoming(data,title);return `<section class="warehouse-section panel"><h2>${title} · ${data.length}</h2><div class="table-scroll"><table class="warehouse-table"><colgroup>${'<col>'.repeat(7)}</colgroup><thead><tr><th>Since</th><th>Supplier / P.O.</th><th>For Customer</th><th>Items</th><th>Entry</th><th>Status</th><th>Message</th></tr></thead><tbody>${data.length?data.map(row=>`<tr><td>${esc(timestamp(row.createdAt,(row.workroomStatus||row.status)!=='COMPLETE'))}<small>by ${esc(row.createdBy||'—')}</small></td><td><strong>${esc(row.supplierShortName||row.supplierName)}</strong><small>${esc(row.number)}</small></td><td>${esc(row.customerName)}${row.lines.some(line=>line.expectedExtra>0)?'<small>+ Re-Allocation 多采购库存</small>':''}</td><td><span class="item-count ${row.status==='COMPLETE'?'done':''}">${row.status==='COMPLETE'?row.itemCount:row.pendingItems}</span></td><td><button class="account-icon" data-entry="${esc(row.id)}" aria-label="Open ${esc(row.number)}">${icon('entry')}</button></td><td><span class="status ${row.status}" aria-description="${labels[row.status].join(' / ')}">${icon(row.status==='COMPLETE'?'good':row.status==='ISSUE'?'bad':'clock')}</span><small>${labels[row.status][1]}</small></td><td>${window.departmentMessages?.cell(row)||''}</td></tr>`).join(''):'<tr><td colspan="7" class="empty-cell">No orders 暂无订单</td></tr>'}</tbody></table></div></section>`;}
function syncReceiptMonths(){
 const picker=$('month'),current=month(new Date());
 const periods=new Set([current]);
 for(const row of rows){
  if((row.workroomStatus||row.status)!=='COMPLETE')continue;
  const date=row.workroomCompletedAt||row.completedAt||row.history.at(-1)?.at;
  if(Number.isFinite(Date.parse(date)))periods.add(month(date));
 }
 const options=[...periods].sort().reverse();
 if(options.join(',')!==[...picker.options].map(option=>option.value).join(',')){
  const selectedMonth=periods.has(picker.value)?picker.value:current;
  const format=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',month:'short',year:'numeric'});
  picker.replaceChildren(...options.map(value=>new Option(format.format(new Date(value+'-15T12:00:00Z')),value)));
  picker.value=selectedMonth;
 }
}
const customerCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const compareCustomerText = (a, b) => customerCollator.compare(String(a ?? '').trim(), String(b ?? '').trim());
function customerTable(){const query=$('search').value.trim().toLowerCase(),supplier=$('supplier').value,customer=$('customer').value,lines=customerLines.filter(row=>(!supplier||row.supplierId===supplier)&&(!customer||row.customerId===customer)&&(!query||[row.barcode,row.name,row.customerName,row.supplierName,row.po].join(' ').toLowerCase().includes(query))).sort((a, b) => compareCustomerText(a.customerName, b.customerName) || compareCustomerText(a.customerId, b.customerId)),required=lines.reduce((sum,row)=>sum+(row.requiredQty||0),0),allocated=lines.reduce((sum,row)=>sum+(row.allocatedQty||0),0);$('customerQty').innerHTML='<span class="item-count '+(required===allocated?'done':'')+'">'+required+' | '+allocated+'</span>';return '<section class="warehouse-section panel"><h2>Customer Readiness 客户备货 · '+lines.length+'</h2><div class="table-scroll"><table class="customer-readiness"><thead><tr><th>Customer 客户</th><th>Supplier 供应商</th><th>Barcode · Item 产品</th><th>P.O. No.</th><th>Required | Allocated 待交 | 已分配</th><th>Feedback 反馈</th></tr></thead><tbody>'+lines.map(row=>'<tr><td>'+esc(row.customerName)+'<small>Est. Shipment 预计发货: '+esc(row.estimatedShipmentDate?row.estimatedShipmentDate.slice(8,10)+'-'+row.estimatedShipmentDate.slice(5,7)+'-'+row.estimatedShipmentDate.slice(2,4):'—')+'</small></td><td>'+esc(row.supplierName||'—')+'</td><td>'+esc(row.barcode)+'<br><b>'+esc(row.name)+'</b><small>'+esc(row.packing)+'</small></td><td>'+esc(row.po||'—')+'</td><td class="center"><span class="item-count '+(row.requiredQty===row.allocatedQty?'done':'')+'">'+esc(row.requiredQty)+' | '+esc(row.allocatedQty??'—')+'</span></td><td>'+esc(row.fulfilment?({WAIT:'Awaiting balance 等待补货',STOP:'No further delivery 不再补货',PENDING:'Pending decision 待采购决定'}[row.fulfilment.decision]||''):'')+'<small>'+esc(row.fulfilment?.message||'')+'</small></td></tr>').join('')+(lines.length?'':'<tr><td colspan="6" class="empty-cell">No customer tasks 暂无客户任务</td></tr>')+'</tbody></table></div></section>';}
const compactWarehouseTitle=window.matchMedia?.('(max-width:1023px)');
function placeIncomingCompanyCaption(){
 const titleRow=document.querySelector('.title-row');
 const caption=$('whCompanyCaption');
 if(!caption)return;
 const incoming=view==='receiving';
 const compact=compactWarehouseTitle?.matches;
 if(incoming){
  const title='Incoming Tasks 入库任务';
  if($('title').textContent!==title)$('title').textContent=title;
 }
 if(compact){
  const name=company==='GHR'?'Global HR Sdn. Bhd.':'North Cape Trading Sdn. Bhd.';
  if(caption.textContent!==name)caption.textContent=name;
  if(caption.parentElement!==titleRow)titleRow.insertBefore(caption,$('login').parentElement);
 }else if(caption.parentElement===titleRow){
  titleRow.after(caption);
 }
}
compactWarehouseTitle?.addEventListener('change',placeIncomingCompanyCaption);
function render(){
 document.body.classList.toggle('receiving-history-view',view==='history');
 if(view==='history')syncReceiptMonths();
 document.body.classList.toggle('outdoor-incoming-view',view==='receiving');
 document.body.classList.toggle('warehouse-mobile-task-title',
  ['receiving','customers','loading','history','stock','issues'].includes(view));
 placeIncomingCompanyCaption();const narrowIncoming=view==='receiving'&&Boolean(mobileIncoming?.matches);$('search').hidden=narrowIncoming;
 const title=$('title');
 title.dataset.taskIcon=({receiving:'incoming',history:'incoming',customers:'outgoing',loading:'outgoing',stock:'stock',issues:'issues'})[view]||'';
 if(view==='stock')title.textContent='Stock List 库存清单';
 if(view==='issues')title.textContent='Stock Issues 库存异常';
 if(view==='history')title.textContent=mobileIncoming?.matches?'Incoming History 收货历史':'Receiving History 收货历史';
 if(deliveryView(view))title.textContent=window.warehousePackingTab?.state?.history?'Delivery History 发货历史':view==='loading'?'Loading List 装柜清单':'Packing List 备货单';
 const issues=view==='issues';$('warehouseStockIssues').hidden=!issues;$('tables').hidden=issues;if(issues){document.querySelector('.title-row').hidden=true;document.querySelector('.filters').hidden=true;$('track').hidden=true;$('notice').hidden=true;$('taskSignals').hidden=true;return;}const packing=Boolean(deliveryView(view)&&window.warehousePackingTab),legacyTasks=packing?deliveryTasks.filter(row=>row.prepared||row.loaded>0||row.photos?.length):deliveryTasks;window.warehouseWorkroom?.setData({orders:rows,deliveryTasks:legacyTasks},company,{render,refresh:request});document.querySelector('.title-row').hidden=view==='stock'||packing;$('taskSignals').hidden=view==='stock'||packing;if(view==='stock'||packing)$('notice').hidden=true;$('track').hidden=view==='dispatch'||view==='stock'||packing;document.querySelector('.filters').hidden=view==='dispatch'||view==='stock'||packing;if(packing){window.warehousePackingTab.render($('tables'),company,legacyTasks.length?window.warehouseWorkroom?.delivery()||'':'',restorePackingLocation);restorePackingLocation=false;window.warehouseWorkroom?.hydrate();return;}if(view==='stock'){window.warehouseStockTab.render($('tables'),company);return;}if(view==='dispatch'){window.warehouseDispatch.render($('tables'),company);return;}window.masterTaskSignals?.mount($('taskSignals'),'WAREHOUSE',{orders:rows},entry=>{if(!saving)openEntry(entry.id);});const current=month(new Date());
 const receivingOnly=view==='receiving',statusFilter=document.querySelector('.receiving-status-filter');statusFilter.hidden=!receivingOnly;
 $('receivingProgress').setAttribute('aria-pressed',String(receivingFilter==='progress'));$('receivingComplete').setAttribute('aria-pressed',String(receivingFilter==='complete'));
 $('track').innerHTML=['WAITING','PARTIAL','ISSUE','COMPLETE'].map((status,index)=>`<div class="track-item ${status}" data-count="${rows.filter(row=>row.status===status&&(status!=='COMPLETE'||month(row.completedAt)===current)).length}"><span class="track-capsule">${icon(['box','clock','issue','good'][index])}<b>${rows.filter(row=>row.status===status&&(status!=='COMPLETE'||month(row.completedAt)===current)).length}</b></span><p>${status==='COMPLETE'?'Received This Month':labels[status][0]}<small>${status==='COMPLETE'?'本月完成收货':labels[status][1]}</small></p></div>`).join('');
 if(window.warehouseWorkroom)$('track').innerHTML=window.warehouseWorkroom.cards(view);const data=filtered();$('tables').innerHTML=deliveryView(view)?(window.warehouseWorkroom?window.warehouseWorkroom.delivery():customerTable()):view==='history'?table(data.filter(row=>(row.workroomStatus||row.status)==='COMPLETE'&&month(row.workroomCompletedAt||row.completedAt||row.history.at(-1)?.at)===$('month').value),'Receiving History 收货历史'):table(data.filter(row=>receivingFilter==='progress'?(row.workroomStatus||row.status)!=='COMPLETE':(row.workroomStatus||row.status)==='COMPLETE'&&month(row.workroomCompletedAt||row.completedAt||row.history.at(-1)?.at)===current),receivingFilter==='progress'?'In Progress 进行中':'Completed Tasks 本月完成');
 $('receivingProgressCount').textContent=data.filter(row=>(row.workroomStatus||row.status)!=='COMPLETE').length;
 $('receivingCompleteCount').textContent=data.filter(row=>(row.workroomStatus||row.status)==='COMPLETE'&&month(row.workroomCompletedAt||row.completedAt||row.history.at(-1)?.at)===current).length;
 $('tables').querySelectorAll('[data-entry]').forEach(button=>button.onclick=()=>openEntry(button.dataset.entry));window.warehouseWorkroom?.hydrate();}
const receiptPhotos=new Map();
let receiptPhotoReading=null;
function receiptThumbnail(line){
 const url=/^https:\/\/[^\s<>"']+$/i.test(line.productImageUrl||'')?line.productImageUrl:'';
 return url?'<img class="receipt-thumb" src="'+esc(url)+'" alt="" width="54" height="54">':'<span class="receipt-thumb" aria-hidden="true">'+icon('box')+'</span>';
}
function receiptPhotoField(line,saved){return '<div class="receipt-evidence"'+(saved?' data-saved-receipt-photo':'')+'><div class="receipt-photo-actions"'+(saved&&(saved.photo||fieldReceiptUploads.has(fieldReceiptPhotoKey(saved.id,line.taskId)))?' hidden':'')+'><label class="receipt-camera receipt-camera-icon" title="Camera 拍照"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h4l2-3h4l2 3h4a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.5"/></svg><input type="file" data-receipt-photo capture="environment" accept="image/*" aria-label="Photo '+esc(line.barcode)+'"></label><label class="receipt-camera" title="Gallery 手机相册"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m3 17 5-5 4 4 3-3 6 6"/></svg><span class="incoming-photo-label">Gallery</span><input type="file" data-receipt-photo accept="image/jpeg,image/png,image/webp" aria-label="Choose photo from gallery '+esc(line.barcode)+'"></label></div><div data-receipt-preview>'+(saved?savedPhotoMarkup(line,saved):'')+'</div></div>';}
const receiptPhotoId=photo=>/^[A-Za-z0-9_-]{10,200}$/.test(photo?.fileId||'')?encodeURIComponent(photo.fileId):'';
const originalReceiptPhoto=id=>'https://drive.google.com/file/d/'+id+'/view';
function receiptPhotoLink(photo){const id=receiptPhotoId(photo);return id?' · <a href="'+originalReceiptPhoto(id)+'" target="_blank" rel="noopener">View photo 查看照片</a>':'';}
function isPreparingNextReceipt(section){
 const taskId=selected?.lines[Number(section?.dataset.line)]?.taskId;
 const active=fieldReceiptRefresh?.taskId||(fieldReceiptSubmitting&&pending?.input.action==='RECEIVE'?pending.input.lines[0].taskId:null);
 return Boolean(taskId&&active&&taskId!==active&&section.querySelector('[data-field="accepted"]')&&!correcting);
}
function receiptPhotoLocks(section){
 const sections=section?[section]:$('entryLines').querySelectorAll('[data-line]');
 for(const item of sections){
  const fields=item.querySelectorAll('[data-receipt-photo]');
  if(!fields.length)continue;
  const evidence=item.querySelector('.receipt-evidence');
  const hidden=!evidence.hasAttribute('data-saved-receipt-photo')&&(correcting||selected.status==='COMPLETE'||selected.lines[Number(item.dataset.line)].receivingStoppedWaiting);
  evidence.hidden=hidden;
  for(const field of fields)field.disabled=Boolean(hidden||receiptPhotoReading||!isPreparingNextReceipt(item)&&(saving||pending||fieldReceiptRefresh));
 }
}
const fieldReceiptUploads=new Map();
const fieldReceiptPreviewLimit=12;
function savedFieldReceipt(line){
 for(const event of [...selected.history].reverse()){
  const saved=event.lines.find(row=>row.taskId===line.taskId&&row.kind!=='CORRECTION');
  if(saved&&event.id){
   const local=fieldReceiptUploads.get(fieldReceiptPhotoKey(event.id,line.taskId));
   return {id:event.id,...saved,photo:saved.photo||local?.metadata};
  }
 }
 return null;
}
function fieldReceiptPhotoKey(receiptId,taskId){return JSON.stringify([company,receiptId,taskId]);}
function savedPhotoMarkup(line,saved){
 const upload=fieldReceiptUploads.get(fieldReceiptPhotoKey(saved.id,line.taskId));
 const metadata=saved.photo;
 const id=receiptPhotoId(metadata);
 const thumb=upload?.preview?'<button type="button" class="receipt-preview-button" data-receipt-zoom aria-label="Enlarge receipt photo"><img src="'+esc(upload.preview)+'" alt=""></button>':id?'<button type="button" class="receipt-preview-button" data-receipt-zoom data-large-photo="https://drive.google.com/thumbnail?id='+id+'&amp;sz=w1600" aria-label="Enlarge receipt photo"><img src="https://drive.google.com/thumbnail?id='+id+'&amp;sz=w220" alt="Receipt photo"></button>':'';
 const status=upload?.state==='sending'?'<small role="status">Uploading photo…</small>':upload?.state==='retry'?'<button type="button" data-receipt-photo-retry>Retry photo</button>':metadata?'<small role="status">Photo saved</small>':'';
 return (thumb||status)?'<div class="field-saved-photo">'+thumb+status+'</div>':'';
}
function renderSavedFieldPhoto(section,line,saved){
 const evidence=section.querySelector('[data-saved-receipt-photo]');
 if(!evidence)return;
 evidence.querySelector('[data-receipt-preview]').innerHTML=savedPhotoMarkup(line,saved);
 evidence.querySelector('.receipt-photo-actions').hidden=Boolean(saved.photo||fieldReceiptUploads.has(fieldReceiptPhotoKey(saved.id,line.taskId)));
}
function updateSavedFieldPhoto(packet){
 if(selected?.id!==packet.input.id||company!==packet.company)return;
 const index=selected.lines.findIndex(line=>line.taskId===packet.input.taskId);
 const current=selected.lines[index],saved=current&&savedFieldReceipt(current);
 const section=$('entryLines').querySelector('[data-line="'+index+'"]');
 if(section&&saved?.id===packet.input.receiptId)renderSavedFieldPhoto(section,current,saved);
}
function postSavedFieldPhoto(upload){
 const {packet}=upload;
 upload.state='sending';
 clearTimeout(upload.timer);
 upload.timer=setTimeout(()=>{
  upload.state='retry';
  updateSavedFieldPhoto(packet);
 },25000);
 updateSavedFieldPhoto(packet);
 parent.postMessage(packet,'*');
}
function submitSavedFieldPhoto(line,saved,photo){
 const key=fieldReceiptPhotoKey(saved.id,line.taskId);
 if(fieldReceiptUploads.has(key))return;
 const {preview,...payload}=photo;
 const packet={type:'WAREHOUSE_RECEIPT_PHOTO_REQUEST',company,requestId:crypto.randomUUID(),input:{id:selected.id,receiptId:saved.id,taskId:line.taskId,photo:payload}};
 const upload={packet,preview,large:'data:'+payload.mimeType+';base64,'+payload.base64,state:'sending'};
 fieldReceiptUploads.set(key,upload);
 postSavedFieldPhoto(upload);
}
function acceptSavedFieldPhoto(message){
 const upload=[...fieldReceiptUploads.values()].find(item=>item.packet?.requestId===message.requestId);
 if(!upload)return;
 const {packet}=upload,{result}=message;
 clearTimeout(upload.timer);
 if(!message.ok||result?.ok!==true||result.company!==packet.company||result.requestId!==packet.requestId||
    result.poId!==packet.input.id||result.receiptId!==packet.input.receiptId||result.taskId!==packet.input.taskId||
    !/^[A-Za-z0-9_-]{10,200}$/.test(result.photo?.fileId||'')){
  upload.state='retry';updateSavedFieldPhoto(packet);return;
 }
 upload.state='saved';upload.packet=null;
 if(result.alreadyAttached){upload.preview=null;upload.large=null;}
 const order=rows.find(row=>row.id===packet.input.id);
 const line=order?.history.find(event=>event.id===result.receiptId)?.lines.find(item=>item.taskId===result.taskId);
 if(line)line.photo=result.photo;
 upload.metadata=result.photo;
 updateSavedFieldPhoto(packet);
 const previews=[...fieldReceiptUploads].filter(([,item])=>item.state==='saved');
 if(previews.length>fieldReceiptPreviewLimit)fieldReceiptUploads.delete(previews[0][0]);
}
function renderReceiptPhoto(section,line){
 const photo=receiptPhotos.get(line.taskId),preview=section.querySelector('[data-receipt-preview]');
 section.querySelector('.receipt-photo-actions').hidden=false;
 preview.innerHTML=photo?'<button type="button" class="receipt-preview-button" data-receipt-zoom aria-label="Enlarge receipt photo 放大收货照片"><img src="'+esc(photo.preview)+'" alt=""></button><button type="button" class="receipt-remove" data-receipt-remove aria-label="Remove receipt photo 移除收货照片">×</button>':'';
}
function zoomReceiptPhoto(event){
 const trigger=event.target.closest('[data-receipt-zoom]');
 if(!trigger||trigger.disabled)return;
 const index=trigger.dataset.historyPhotoLine ?? trigger.closest('[data-line]')?.dataset.line;
 const line=selected?.lines[Number(index)];
 if(!line)return;
 const image=$('receiptPhotoImage');
 $('receiptPhotoTitle').textContent=line.name;
 const local=receiptPhotos.get(line.taskId);
 const saved=savedFieldReceipt(line);
 const upload=saved&&fieldReceiptUploads.get(fieldReceiptPhotoKey(saved.id,line.taskId));
 const url=trigger.dataset.largePhoto||(local?'data:'+local.mimeType+';base64,'+local.base64:upload?.large||trigger.querySelector('img').src);
 image.src=url;
 $('receiptPhotoViewer').showModal();
}
async function selectReceiptPhoto(event){
 const input=event.target;if(!input.matches('[data-receipt-photo]')||!input.files?.length||receiptPhotoReading)return;
 const section=input.closest('[data-line]');
 if((pending||saving||fieldReceiptRefresh)&&!isPreparingNextReceipt(section))return;
 const line=selected.lines[Number(section.dataset.line)],file=input.files[0];
 const saved=input.closest('[data-saved-receipt-photo]')?savedFieldReceipt(line):null;
 input.value='';
 if(!receiptPhotos.has(line.taskId)&&receiptPhotos.size>=3){$('entryError').textContent='Up to three product photos per receipt. 每次收货最多三张商品照片。';return;}
 const reading={draft:!saved};receiptPhotoReading=reading;setSaving(saving);$('entryError').textContent='';
 const timeout=new Promise((_,reject)=>{
  reading.timer=setTimeout(()=>reject(Error('Photo processing timed out. Choose the photo again. 照片处理超时，请重新选取。')),20000);
 });
 try{
  const photo=await Promise.race([window.warehouseWorkroom.preparePhoto(file,{preview:true}),timeout]);
  if(receiptPhotoReading!==reading)return;
  const restoreFocus=document.activeElement===input;
  if(saved)submitSavedFieldPhoto(line,saved,photo);
  else{receiptPhotos.set(line.taskId,photo);renderReceiptPhoto(section,line);}
  if(restoreFocus)section.querySelector('[data-receipt-zoom]')?.focus();
 }
 catch(error){if(receiptPhotoReading===reading)$('entryError').textContent=error.message;}
 finally{
  clearTimeout(reading.timer);
  if(receiptPhotoReading===reading){receiptPhotoReading=null;setSaving(saving);}
 }
}
function removeReceiptPhoto(event){
 const button=event.target.closest('[data-receipt-remove]');if(!button||receiptPhotoReading)return;
 const section=button.closest('[data-line]');
 if((pending||saving||fieldReceiptRefresh)&&!isPreparingNextReceipt(section))return;
 const line=selected.lines[Number(section.dataset.line)];receiptPhotos.delete(line.taskId);renderReceiptPhoto(section,line);section.querySelector('[data-receipt-photo]').focus();
}
let entryReadOnly=false,correctionLine=-1,savedReceiptTasks=new Set();
const receiptRows=new Set();
const hasSavedReceipt=line=>Boolean(line.updatedAt||line.accepted>0||line.rejected>0||savedReceiptTasks.has(line.taskId));
const receiptEditable=index=>!entryReadOnly&&!selected.lines[index].receivingStoppedWaiting&&(correcting?index===correctionLine:receiptRows.has(index));
const canCorrectReceipt=line=>!entryReadOnly&&!line.receivingStoppedWaiting&&selected.correctionAllowed!==false&&hasSavedReceipt(line);
function receiptPencil(line){
 return canCorrectReceipt(line)?'<button type="button" class="receipt-pencil" data-receipt-action="correct" aria-label="Correct saved quantity 更正已收数量" title="Correct saved quantity 更正已收数量">'+icon('entry')+'</button>':'';
}
function receiptRowActions(line,index){
 if(entryReadOnly||correcting||line.receivingStoppedWaiting||receiptEditable(index))return '';
 const pencil=fieldReceiptEnabled()?'':receiptPencil(line);
 const balance=line.remaining>0?'<button type="button" data-receipt-action="receive">Receive Balance 继续收货</button>':'';
 return pencil||balance?'<div class="receipt-row-actions">'+pencil+balance+'</div>':'';
}
function chooseReceiptAction(event){
 const button=event.target.closest('[data-receipt-action]');
 if(!button||entryReadOnly||correcting||saving||pending||receiptPhotoReading)return;
 const section=button.closest('[data-line]'),index=Number(section.dataset.line),line=selected.lines[index];
 if(!line||line.receivingStoppedWaiting||receiptEditable(index))return;
 if(button.dataset.receiptAction==='receive'&&line.remaining>0){
  receiptRows.add(index);
  section.outerHTML=receiptRowMarkup(line,index);
  if(fieldReceiptEnabled())markFieldReceiptItem();
  setSaving(false);receiptHints();return;
 }
 if(button.dataset.receiptAction!=='correct'||!canCorrectReceipt(line))return;
 const hasDraft=receiptPhotos.size||[...$('entryLines').querySelectorAll('[data-receipt-expiry]')].some(input=>input.value.trim())||[...$('entryLines').querySelectorAll('[data-field="accepted"],[data-field="rejected"],[data-field="kind"]')].some(input=>input.dataset.field==='kind'?input.value!=='DELIVERY':input.validity.badInput||(input.dataset.field==='accepted'?input.value.trim()!=='':Number(input.value)!==0));
 if(hasDraft){$('entryError').textContent='Save or cancel this receipt before correcting a saved quantity. 请先保存或取消本次收货，再更正已收数量。';return;}
 correcting=true;correctionLine=index;
 $('entryError').textContent='';$('entryWarning').textContent='Correct total 更正累计数量';
 renderReceiptRows();
}
let expandedReceiptLine=-1;
let receiptReviewScroll=0;
let fieldReceiptItem=0;
let fieldReceiptListScroll=0;
let fieldReceiptSubmitting=false;
let fieldReceiptRefresh=null;
const fieldReceiptPreviousButton=$('fieldReceiptPrevious'),fieldReceiptNextButton=$('fieldReceiptNext');
const fieldReceiptEnabled=()=>mobileIncoming?.matches&&$('entry').classList.contains('outdoor-receipt');
function markFieldReceiptItem(){
 $('entryLines').querySelectorAll('[data-line]').forEach(section=>{
  const active=Number(section.dataset.line)===fieldReceiptItem;
  section.classList.toggle('field-receipt-current',active);
  if(fieldReceiptEnabled())section.querySelector('[data-warehouse-receipt-toggle]')?.setAttribute('aria-expanded',String(active));
 });
}
function setFieldReceiptScreen(screen){
 $('entry').dataset.fieldReceiptScreen=screen;
 $('entryBody').scrollTop=0;
}
function beginFieldReceipt(){
 if(entryReadOnly){setFieldReceiptScreen('history');$('receiptDetails').open=true;return;}
 showFieldReceiptItems();
}
function fieldReceiptItemSection(){
 return $('entryLines').querySelector('.field-receipt-current');
}
function hasFieldReceiptDraft(section){
 if(!section)return false;
 const index=Number(section.dataset.line);
 if(!receiptEditable(index))return false;
 const line=selected.lines[index];
 const qty=section.querySelector('[data-field="accepted"]'),rejected=section.querySelector('[data-field="rejected"]');
 if(qty.validity.badInput||rejected.validity.badInput)return true;
 if(correcting)return qty.value!==String(line.accepted)||rejected.value!==String(line.rejected);
 return qty.value!==''||Number(rejected.value)>0||receiptPhotos.has(line.taskId)||[...section.querySelectorAll('[data-receipt-expiry]')].some(input=>input.value.trim());
}
function leaveFieldReceiptItem(){
 if(receiptPhotoReading||fieldReceiptRefresh)return false;
 const submitting=fieldReceiptSubmitting&&pending?.input.action==='RECEIVE';
 if((saving||pending)&&!submitting)return false;
 const section=fieldReceiptItemSection();
 const savingThisItem=submitting&&selected.lines[fieldReceiptItem]?.taskId===pending.input.lines[0].taskId;
 if(!savingThisItem&&hasFieldReceiptDraft(section)){
  $('entryError').textContent='Save this item before moving on. 请先保存当前商品。';
  return false;
 }
 $('entryError').textContent='';
 return true;
}
function fieldReceiptFeedback(message,retry=false){
 $('fieldReceiptStatus').textContent=message;
 $('fieldReceiptFeedback').hidden=!message;
 $('fieldReceiptReload').hidden=!retry;
}
function refreshFieldReceipt(){
 fieldReceiptFeedback('Receipt saved · Refreshing items…');
 request(true,false,true,company==='NCT'?fieldReceiptRefresh:null);
}
function showFieldReceiptRefreshError(){
 if(fieldReceiptRefresh)fieldReceiptFeedback('Receipt saved · Items could not refresh.',true);
}
function updateFieldReceiptActions(){
 if(!fieldReceiptEnabled()||!selected)return;
 const stage=$('entry').dataset.fieldReceiptScreen;
 if(stage!=='item'&&stage!=='items')return;
 const busy=saving||Boolean(pending)||Boolean(receiptPhotoReading)||Boolean(fieldReceiptRefresh);
 const canMoveWhileSaving=fieldReceiptSubmitting&&pending?.input.action==='RECEIVE'&&!receiptPhotoReading;
 const previous=fieldReceiptPreviousButton,next=fieldReceiptNextButton;
 previous.disabled=busy&&!canMoveWhileSaving||correcting||fieldReceiptItem===0;
 next.disabled=busy&&!canMoveWhileSaving||correcting||fieldReceiptItem>=selected.lines.length-1;
 const section=fieldReceiptItemSection();
 const saveItem=section?.querySelector('[data-field-receipt-save]');
 if(!saveItem)return;
 const preparingNext=isPreparingNextReceipt(section);
 const retry=fieldReceiptSubmitting&&Boolean(pending)&&!preparingNext;
 saveItem.textContent=saving&&!preparingNext?'Saving…':retry?'Retry':'Save';
 saveItem.disabled=saving||Boolean(receiptPhotoReading)||Boolean(fieldReceiptRefresh)||(!retry&&(Boolean(pending)||!hasFieldReceiptDraft(section)));
}
const receivedInFull=line=>Number.isSafeInteger(line.planned)&&line.planned>0&&line.accepted===line.planned&&line.remaining===0&&!line.issue&&!(line.rejected>0);
const receiptCompleteBadge='<span class="warehouse-complete-badge">✓ Full 收齐</span>';
function showFieldReceiptItems(){
 const guide=$('fieldReceiptQuantityGuide');
 const showQuantities=Boolean(guide)&&view==='receiving'&&receivingFilter==='progress';
 if(guide)guide.hidden=!showQuantities;
 $('fieldReceiptItems').innerHTML=selected.lines.map((line,index)=>{
  const state=line.issue?'issue':line.receivingStoppedWaiting&&line.remaining>0?'stopped':line.remaining===0?'complete':'receive';
  const status=state==='issue'?'! Issue':state==='stopped'?'Closed balance':state==='complete'?'✓ Received':line.remaining+' CTN due';
  const packingSize=esc(line.packing||'');
  const packing=[showQuantities&&packingSize?'<b class="field-item-packing">'+packingSize+'</b>':packingSize,esc(line.barcode||'')].filter(Boolean).join(' · ');
  const exception=showQuantities&&(state==='issue'||state==='stopped')?'<small class="field-item-exception">'+esc(status)+'</small>':'';
  const fullyReceived=receivedInFull(line);
  const received=Number.isFinite(line.accepted)&&line.accepted>0?line.accepted.toLocaleString('en-GB'):'';
  const expected=Number.isFinite(line.planned)?line.planned.toLocaleString('en-GB'):'—';
  const quantity=showQuantities
   ?'<span class="warehouse-task-quantity"><span class="warehouse-quantity-sr">Received '+(Number.isFinite(line.accepted)?(received||'0')+' CTN':'unknown')+'. Expected '+(expected==='—'?'unknown':expected+' CTN')+'.'+(fullyReceived?' Received in full 收齐.':'')+'</span><span class="field-item-received-count" aria-hidden="true">'+received+(fullyReceived?receiptCompleteBadge:'')+'</span><b aria-hidden="true">'+expected+'</b></span>'
   :'<span class="field-item-status">'+esc(status)+'</span>';
  return '<li><button type="button" data-field-item="'+index+'" data-state="'+state+'"'+(correcting&&index!==correctionLine?' disabled':'')+'><span><strong>'+esc(line.name)+'</strong><small>'+packing+'</small>'+incomingCbmBadge(line)+exception+'</span>'+quantity+'</button></li>';
 }).join('');
 setFieldReceiptScreen('items');
 $('entryBody').scrollTop=fieldReceiptListScroll;
 updateFieldReceiptActions();
}
function selectFieldReceiptItem(index,openBalance=true){
 if(!selected.lines[index])return;
 fieldReceiptFeedback('');
 fieldReceiptItem=index;
 expandedReceiptLine=index;
 setFieldReceiptScreen('item');
 markFieldReceiptItem();
 $('fieldReceiptPosition').textContent='Item '+(index+1)+' of '+selected.lines.length;
 if(openBalance&&!canCorrectReceipt(selected.lines[index]))fieldReceiptItemSection()?.querySelector('[data-receipt-action="receive"]')?.click();
 updateFieldReceiptActions();
}
function prepareFieldReceipt(){
 const lines=selected.lines;
 const completed=lines.filter(line=>line.remaining===0).length;
 const issue=(selected.workroomStatus||selected.status)==='ISSUE';
 const button=$('fieldReceiptStart');
 button.disabled=!lines.length;
 button.dataset.state=entryReadOnly?'complete':issue?'issue':'receive';
 button.textContent=entryReadOnly?'View receipt':issue?'Review receiving issue':lines.some(hasSavedReceipt)?'Continue receiving':'Start receiving';
 $('fieldReceiptAttach').hidden=!entryReadOnly||!lines.some(savedFieldReceipt);
 const progress=completed+' of '+lines.length+' lines received';
 $('fieldReceiptProgress').textContent=progress;
 $('fieldReceiptListProgress').textContent=progress;
 $('fieldReceiptMeter').max=Math.max(1,lines.length);
 $('fieldReceiptMeter').value=completed;
 fieldReceiptListScroll=0;
 setFieldReceiptScreen('overview');
}
function receiptInputError(section,message){
 if(fieldReceiptEnabled())selectFieldReceiptItem(Number(section.dataset.line),false);
 $('entryError').textContent=message;
}
function incomingCbmBadge(line){
 return line.cbmPending ? '<span class="incoming-cbm-warning" title="Carton CBM pending verification. If missing in Pointbase, measure the carton and notify Purchase. 每箱体积待核对；Pointbase 缺值时请量箱并通知采购。">CBM</span>' : '';
}
function receiptSummary(line,index) {
 if(!entryReadOnly&&selected.lines.length===1)return '';
 const name='<span class="warehouse-item-name"><strong>'+esc(line.name)+'</strong>'+incomingCbmBadge(line)+'<small>'+esc([line.packing,line.barcode].filter(Boolean).join(' · '))+'</small></span>';
 const values='<span class="warehouse-item-qty"><span><small>Expected</small><b>'+esc(line.planned)+'</b></span><span><small>Received</small><b>'+esc(line.accepted)+'</b></span><span><small>Pending</small><b>'+esc(line.remaining)+'</b></span></span>';
 if(entryReadOnly)return '<div class="warehouse-item-summary">'+name+values+'</div>';
 return '<button class="warehouse-item-summary" type="button" data-warehouse-receipt-toggle="'+index+'" aria-expanded="'+String(index===expandedReceiptLine)+'">'+name+values+'<span class="warehouse-item-draft" hidden></span><span class="warehouse-item-chevron" aria-hidden="true">›</span></button>';
}
const correctionReasonEdited='Correction 修改';
const confirmZeroMessage='Confirm the received quantity is zero. 请勾选确定改成零。';
function receiptExpiryFields(index) {
  const inputs=[1,2,3].map(n=>'<input type="text" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="'+(document.body.classList.contains('wh-mobile')?'DD/MM/YY':'DD-MM-YY')+'" aria-label="Expiry '+n+' 有效日期" data-receipt-expiry="'+index+'">');
  return '<fieldset class="receipt-expiry"><legend>Expiry 有效日期</legend><div>'+inputs.join('')+'</div><small class="receipt-date-error" role="status" hidden>Check date ('+(document.body.classList.contains('wh-mobile')?'DD/MM/YY':'DD-MM-YY')+') 请核对日期</small></fieldset>';
}
function receiptRowMarkup(line,index){const editable=receiptEditable(index);const saved=!editable&&!correcting&&fieldReceiptEnabled()?savedFieldReceipt(line):null;return `<section class="receive-line" data-line="${index}">${receiptSummary(line,index)}<span class="receipt-line-number">${String(index+1).padStart(2,'0')}</span><div class="receipt-product">${receiptThumbnail(line)}<div><span class="product-code">${esc(line.barcode)} ${incomingCbmBadge(line)}</span><strong class="product-name">${esc(line.name)}${line.packing?` <span class="field-receipt-inline-packing">${esc(line.packing)}</span>`:''}</strong><span class="product-packing">${esc(line.packing)}</span>${editable&&!correcting&&line.accepted?'<small class="receipt-prior">Previously received 已收：'+line.accepted+'</small>':''}${receiptRowActions(line,index)}</div></div><div class="receipt-quantities"><div class="readonly"><span class="receipt-qty-label">Expected 应收</span><b>${line.planned}</b></div>${editable?`<div class="field-receipt-editor"><label class="incoming-receipt-input"><span class="receipt-qty-label">${correcting?'Correct Total 更正累计':'This Receipt 本次收货'}</span><input data-field="accepted" aria-label="Accepted ${esc(line.barcode)}" type="number" inputmode="numeric" min="0" max="${correcting?line.planned:line.remaining}" step="1" value="${correcting?line.accepted:''}"><span class="incoming-input-unit" aria-hidden="true">CTN</span></label><button type="button" data-field-receipt-save disabled>Save</button></div><p data-field-receipt-preview hidden></p>`:`<div class="readonly incoming-received"><span class="receipt-qty-label receipt-qty-saved">Received 已收</span><b>${line.accepted}</b>${view==='receiving'&&receivingFilter==='progress'&&!fieldReceiptEnabled()&&receivedInFull(line)?receiptCompleteBadge:''}</div>`}<div class="readonly incoming-pending"><span class="receipt-qty-label">Pending 待收</span><b data-waiting>${line.remaining}</b></div>${editable?`<div class="readonly incoming-received incoming-received-mobile"><span class="receipt-qty-label">Received 已收</span><b>${line.accepted}</b></div>`:''}${editable&&correcting?`<details class="receipt-correct-rejected"><summary>Correct rejected quantity 更正拒收</summary><label>Rejected cartons 拒收箱数<input data-field="rejected" aria-label="Rejected ${esc(line.barcode)}" type="number" inputmode="numeric" min="0" max="9999" step="1" value="${line.rejected}"></label></details>`:''}${saved?`<div class="field-receipt-editor field-saved-quantity"><div class="incoming-receipt-input"><span class="receipt-qty-label">Last Receipt 上次收货</span><span class="field-saved-count">${saved.accepted-saved.beforeAccepted} CTN ${receiptPencil(line)}</span></div><button type="button" class="field-receipt-saved" disabled>Saved</button></div>`:''}</div>${editable&&!correcting?receiptExpiryFields(index):''}${(editable&&!correcting)||saved?receiptPhotoField(line,saved):''}${editable?`<div class="receipt-reason"><label data-reason-label for="receipt-kind-${index}" ${correcting?'hidden':''}>Pending reason 待收原因</label><select id="receipt-kind-${index}" data-field="kind" aria-label="Pending reason ${esc(line.barcode)}" ${correcting?'disabled':''}><option value="DELIVERY">Select reason 选择原因</option>${fieldReceiptEnabled()?'<option value="PARTIAL">Partial delivery 分批到货</option>':''}<option value="SHORT">Short delivery 供应商少发货</option><option value="DAMAGED">Damaged goods rejected 货物损坏，拒收</option><option value="WRONG">Wrong goods supplied 供应商发错货</option></select>${!correcting?`<div class="receipt-rejected-summary" hidden><span data-rejected-summary></span><button type="button" data-edit-rejected>Partial rejection 部分拒收</button></div><label class="receipt-reject-entry" data-rejected-label hidden><span>Rejected quantity 拒收数量</span><input data-field="rejected" aria-label="Rejected ${esc(line.barcode)}" type="number" inputmode="numeric" min="1" max="${line.remaining}" step="1"><small>CTN</small></label>`:''}${correcting?`<input type="hidden" data-field="reason"><label class="receipt-zero-confirmation" data-confirm-zero-label hidden><input type="checkbox" data-field="confirmZero"><span>Confirm change to zero 确定改成零</span></label>`:`<input id="receipt-reason-${index}" data-field="reason" maxlength="1000" aria-label="Reason ${esc(line.barcode)}" hidden>`}<span data-receipt-normal hidden></span></div>${line.issue?'<label class="resolve" hidden><input type="checkbox" data-field="resolveIssue">Resolve Issue 解决原收货异常</label>':''}`:''}${line.receivingStoppedWaiting&&!entryReadOnly?'<p class="receipt-stopped-note">Purchase has confirmed: do not wait for the remaining goods.<br>采购员已明确指示：无需等待剩余未到的货。</p>':''}${receiptLineHistory(line,index)}</section>`;}
function receiptLineHistory(line,index){
 const events=[...selected.history].reverse().flatMap(event=>event.lines.filter(row=>row.taskId===line.taskId).map(row=>({line:row,at:event.at,by:event.by})));
 return '<details class="warehouse-edit-history"><summary>Edit history 编辑历史 ('+events.length+')</summary>'+
   (events.length?'<ul>'+events.map(event=>historyReceiptEvent(event,index)).join('')+'</ul>':'<p>No receipt events recorded 暂无收货记录</p>')+'</details>';
}
function historyReceiptPhoto(photo,large=false){
 const id=receiptPhotoId(photo);
 const alt=id?'Receipt photo 收货照片':'No receipt photo 无收货照片';
 const iconMarkup='<span class="history-receipt-photo-fallback" role="img" aria-label="'+alt+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h4l2-3h6l2 3h4v14H3z"/><circle cx="12" cy="13" r="3"/></svg></span>';
 const image=id?'<img alt="' + alt + '" decoding="async" referrerpolicy="no-referrer" ' +(large?'data-history-photo=':'loading="lazy" src=') +'"https://drive.google.com/thumbnail?id='+id+'&amp;sz='+(large?'w220':'w300')+'">':'';
 return '<span class="history-receipt-photo'+(large?' history-receipt-photo-large':'')+'">'+iconMarkup+image+'</span>';
}
function receiptEventsByTask(){
 const grouped=new Map();
 const events=[...selected.history].reverse().sort((left,right)=>(Date.parse(right.at)||0)-(Date.parse(left.at)||0));
 for(const event of events)for(const line of event.lines){
  if(!grouped.has(line.taskId))grouped.set(line.taskId,[]);
  grouped.get(line.taskId).push({line,at:event.at,by:event.by});
 }
 return grouped;
}
function historyReceiptEvent({line,at,by},index){
 const called=timestamp(at),date=called==='—'?'<span>Receipt time unavailable 收货时间未记录</span>':'<time datetime="'+esc(at)+'">'+esc(called)+' MYT</time>';
 const delta=Number.isSafeInteger(line.accepted)&&Number.isSafeInteger(line.beforeAccepted)?line.accepted-line.beforeAccepted:null;
 const corrected=line.kind==='CORRECTION';
 const quantity=delta===null?'':'<span class="history-receipt-change">'+(corrected&&delta>0?'+':'')+delta+' CTN</span>';
 const photoId=receiptPhotoId(line.photo);
 return '<li><div class="history-receipt-event-head"><div><strong>'+(corrected?'Correction 更正':'Receipt 收货')+'</strong> '+date+(by?'<small>by '+esc(by)+'</small>':'')+'</div>'+quantity+'</div>'+
   (line.expiryDates?.length?'<p>Expiry 有效日期 · '+line.expiryDates.map(esc).join(' · ')+'</p>':'')+(line.reason?'<p>'+esc(line.reason)+'</p>':'')+(photoId?'<div class="history-receipt-evidence">'+
    '<button type="button" class="history-receipt-zoom" data-receipt-zoom data-history-photo-line="'+index+'" data-large-photo="https://drive.google.com/thumbnail?id='+photoId+'&amp;sz=w1600" disabled aria-label="Enlarge receipt photo 放大收货照片">'+historyReceiptPhoto(line.photo,true)+'</button>'+
    '<a class="history-receipt-original" href="'+originalReceiptPhoto(photoId)+'" target="_blank" rel="noopener" hidden>Open original in Drive 在 Drive 打开原图</a></div>':'')+'</li>';
}
function historyReceiptItem(line,index,events){
 const photo=events.find(event=>receiptPhotoId(event.line.photo))?.line.photo;
 const planned=Number.isSafeInteger(line.planned)?line.planned:null,received=Number.isSafeInteger(line.accepted)?line.accepted:null;
 const remaining=Number.isSafeInteger(line.remaining)&&line.remaining>=0?line.remaining:null;
 const complete=receivedInFull(line);
 const exception=line.issue||line.rejected>0?'Receiving issue 收货异常':remaining>0?(line.receivingStoppedWaiting?'Closed balance 不再补货 · ':'Short 少收 · ')+remaining+' CTN':'';
 const packing=line.packing?'<b>'+esc(line.packing)+'</b>':'';
 const barcode=line.barcode?'<span>'+esc(line.barcode)+'</span>':'';
 const got=received===null?'—':received.toLocaleString('en-GB'),expected=planned===null?'—':planned.toLocaleString('en-GB');
 return '<article class="warehouse-history-item"><button type="button" class="history-receipt-item-button" data-history-receipt-item="'+index+'" aria-expanded="false" aria-controls="history-receipt-item-'+index+'">'+
   historyReceiptPhoto(photo)+'<span class="history-receipt-product"><strong>'+esc(line.name)+'</strong><span class="history-receipt-spec">'+packing+barcode+'</span>'+
   (exception?'<span class="history-receipt-exception'+(line.issue||line.rejected>0?' issue':'')+'">'+esc(exception)+'</span>':'')+'</span>'+
   '<span class="warehouse-task-quantity history-receipt-qty"><span class="warehouse-quantity-sr">Received '+got+' CTN. Ordered '+expected+' CTN.</span><span aria-hidden="true" class="'+(complete?'warehouse-verified-qty':'')+'">'+(complete?'✓ ':'')+got+'</span><b aria-hidden="true">'+expected+'</b></span><span class="history-receipt-chevron" aria-hidden="true"></span></button>'+
   '<div class="history-receipt-events" id="history-receipt-item-'+index+'" hidden>'+(events.length?'<ul>'+events.map(event=>historyReceiptEvent(event,index)).join('')+'</ul>':'<p>No receipt events recorded 暂无收货记录</p>')+'</div></article>';
}
function renderReceiptRows(){
 if($('entry').classList.contains('warehouse-completed-receipt')){
  const complete=selected.lines.filter(receivedInFull).length;
  $('entryLines').innerHTML='<div class="completed-receipt-heading"><h3>Received items 已收商品</h3>'
   +'<span>'+complete+' of '+selected.lines.length+' fully received</span></div>'
   +selected.lines.map((line,index)=>'<section class="completed-receipt-item">'+receiptSummary(line,index)+'</section>').join('');
  setSaving(false);return;
 }
 if(view==='history'&&entryReadOnly){
  const events=receiptEventsByTask();
  $('entryLines').innerHTML=selected.lines.map((line,index)=>historyReceiptItem(line,index,events.get(line.taskId)||[])).join('');
  setSaving(false);return;
 }
 $('entryLines').innerHTML=selected.lines.map(receiptRowMarkup).join('');
 if(fieldReceiptEnabled())markFieldReceiptItem();
 setSaving(false);receiptHints();
}
function openEntry(id,resumeTaskId=''){
 if(backgroundReceipt){if(id===selected.id||!pending)reopenReceipt();return;}
 const order=rows.find(row=>row.id===id);if(!order||pending||saving||receiptPhotoReading||$('entry').open&&!resumeTaskId)return;
 receiptFeedback('');fieldReceiptFeedback('');selected=order;correcting=false;correctionLine=-1;expandedReceiptLine=-1;$('receiptDetails').open=false;
 entryReadOnly=selected.cbmHold===true||view==='history'||view==='receiving'&&receivingFilter==='complete'||selected.status==='COMPLETE'||selected.workroomStatus==='COMPLETE';
 savedReceiptTasks=new Set(selected.history.flatMap(event=>event.lines.map(line=>line.taskId)));receiptRows.clear();
 if(!entryReadOnly)selected.lines.forEach((line,index)=>{if(!hasSavedReceipt(line)&&line.remaining>0&&!line.receivingStoppedWaiting)receiptRows.add(index);});$('entryError').textContent='';$('entrySupplier').textContent=selected.supplierName;$('entryPo').textContent=selected.number;
 $('entry').classList.toggle('incoming-receipt',view==='receiving'||view==='history');
 const historyOnly=view==='history'&&entryReadOnly;
 const completedReceipt=view==='receiving'&&entryReadOnly&&selected.cbmHold!==true;
 $('entry').classList.toggle('warehouse-completed-receipt',completedReceipt);
 $('entry').classList.toggle('warehouse-history-receipt',historyOnly);
 $('receiptDetails').hidden=historyOnly;
 $('entry').classList.toggle('outdoor-receipt',view==='receiving');
 $('entry').classList.toggle('warehouse-receipt-readonly',entryReadOnly);
 $('entry').classList.toggle('warehouse-receipt-multiple',selected.lines.length>1);
 $('receiptItemCount').textContent=selected.lines.length+(selected.lines.length===1?' item':' items');
 const [documentTone,documentLabel]=window.warehouseWorkroom?.incomingDocumentStatus(selected.documentState)||['gray','DO Status Unavailable'];
 $('entryDo').className='incoming-do '+documentTone;
 $('entryDo').textContent=documentLabel;
 setReceiptReview(false);
 receiptPhotos.clear();
 renderReceiptRows();
 if(completedReceipt){
  setFieldReceiptScreen('history');$('receiptDetails').open=true;
 }else if(view==='receiving'){
  prepareFieldReceipt();
  if(fieldReceiptEnabled()&&(!entryReadOnly||selected.cbmHold)&&!resumeTaskId)showFieldReceiptItems();
 }
 $('entryWarning').textContent='';$('entryHistory').innerHTML=historyOnly?'':selected.history.length?selected.history.slice().reverse().map(event=>`<div class="account-history"><b>${timestamp(event.at)}</b><small>by ${esc(event.by)}</small>${event.lines.map(line=>`<p>${esc(selected.lines.find(item=>item.taskId===line.taskId)?.barcode)} · ${line.accepted-line.beforeAccepted>=0?'+':''}${line.accepted-line.beforeAccepted} CTN${line.reason?' · '+esc(line.reason):''}${receiptPhotoLink(line.photo)}</p>`).join('')}</div>`).join(''):'No receipts 暂无收货记录';$('cancelEntry').textContent=entryReadOnly?'Close':'Cancel';
 if(!$('entry').open)$('entry').showModal();
 if(resumeTaskId){
  const index=selected.lines.findIndex(line=>line.taskId===resumeTaskId);
  if(index>=0)selectFieldReceiptItem(index,false);
  else beginFieldReceipt();
  fieldReceiptFeedback('Receipt saved');
 }
 if(mobileIncoming?.matches&&$('entry').classList.contains('incoming-receipt'))$('entrySupplier').focus({preventScroll:true});
}
let backgroundReceipt=false,receiptNeedsRefresh=false;
function receiptFeedback(text,action=false,error=false){
 const feedback=$('receiptSaveFeedback');
 feedback.hidden=!text;
 feedback.classList.toggle('error',error);
 $('receiptSaveStatus').textContent=text||'';
 $('reviewReceiptSave').hidden=!action;
}
function reopenReceipt(){
 if(!backgroundReceipt||$('entry').open)return;
 $('entry').showModal();
 $('entrySupplier').focus({preventScroll:true});
}
function setSaving(value){
 saving=value;
 const busy=value||receiptPhotoReading;
 const button=$('saveReceipt');
 button.hidden=entryReadOnly||(!pending&&!$('entryLines').querySelector('[data-field="accepted"]'));
 button.disabled=busy||button.hidden;
 button.textContent=value?'Saving…':pending?'Retry':view==='receiving'&&mobileIncoming?.matches?'Confirm Receipt':'Confirm';
 $('entryLines').querySelectorAll('input,select,[data-receipt-remove],[data-receipt-action]').forEach(element=>{
  const nextDraft=!element.matches('[data-receipt-action]')&&isPreparingNextReceipt(element.closest('[data-line]'));
  element.disabled=Boolean((value||pending||fieldReceiptRefresh)&&!nextDraft||
    receiptPhotoReading&&element.matches('[data-receipt-remove],[data-receipt-action]')||(correcting&&element.dataset.field==='kind'));
 });
 $('receiptPhotoStatus').hidden=!receiptPhotoReading;
 const canMinimize=backgroundReceipt&&Boolean(pending);
 receiptPhotoLocks();$('cancelEntry').disabled=value&&!canMinimize;$('closeEntry').disabled=value&&!canMinimize;
 $('cancelEntry').textContent=canMinimize?'Back to list':entryReadOnly?'Close':'Cancel';
 $('entryReview').disabled=Boolean(fieldReceiptEnabled()&&(busy||pending||fieldReceiptRefresh));
 updateFieldReceiptActions();
}
let receiptRecovery=null;
const receiptRecoveryDelays=[5000,15000,45000];
const receiptConfirming='Confirming receiving record. Your input is retained. 正在确认收货记录，已保留输入。';
function finishReceipt(result){
 clearTimeout(receiptRecovery?.timer);
 const savedItem=fieldReceiptSubmitting?pending.input.lines[0]:null;
 fieldReceiptSubmitting=false;
 receiptRecovery=null;pending=null;
 if(savedItem&&fieldReceiptEnabled()&&$('entry').open){
  backgroundReceipt=false;
  receiptFeedback('');
  fieldReceiptRefresh={poId:selected.id,taskId:savedItem.taskId,priorVersion:selected.version,receiptId:result.receiptId};
  setSaving(false);
  refreshFieldReceipt();
  return;
 }
 setSaving(false);$('entry').close();
 if(backgroundReceipt){backgroundReceipt=false;receiptFeedback('Receipt saved · '+selected.number);}
 if(view==='receiving'||view==='history'){
   const scope=company==='NCT'&&selected?{poId:selected.id,priorVersion:selected.version,receiptId:result.receiptId}:null;
   request(false,false,false,scope);
 }else receiptNeedsRefresh=true;
}
function scheduleReceiptCheck(){
 const state=receiptRecovery;
 if(!state||pending!==state.original)return;
 clearTimeout(state.timer);
 state.lookupId=null;
 if(state.checks>receiptRecoveryDelays.length){
  receiptRecovery=null;setSaving(false);
  $('entryError').textContent='Receiving is still unconfirmed. Your input is retained. 收货仍未确认，已保留输入。';
  if(fieldReceiptSubmitting)fieldReceiptFeedback('');
  if(backgroundReceipt)receiptFeedback('Receipt unconfirmed · '+selected.number,true,true);
  return;
 }
 if(document.hidden||navigator.onLine===false)return;
 state.timer=setTimeout(checkReceipt,receiptRecoveryDelays[state.checks-1]);
}
function checkReceipt(){
 const state=receiptRecovery;
 if(!state||pending!==state.original||document.hidden||navigator.onLine===false||state.lookupId)return;
 clearTimeout(state.timer);
 state.lookupId=crypto.randomUUID();
 state.checks++;
 const {requestId,company,input}=state.original;
 state.timer=setTimeout(scheduleReceiptCheck,20000);
 parent.postMessage({type:'WAREHOUSE_RECEIPT_STATUS_REQUEST',company,requestId:state.lookupId,saveRequestId:requestId,poId:input.id},'*');
}
function recoverReceipt(original){
 if(pending!==original||receiptRecovery)return;
 receiptRecovery={original,lookupId:null,timer:null,checks:0};
 setSaving(true);$('entryError').textContent=receiptConfirming;
 if(fieldReceiptSubmitting)fieldReceiptFeedback('Confirming receipt…');
 if(backgroundReceipt)receiptFeedback('Confirming receipt… · '+selected.number,true);
 checkReceipt();
}
window.addEventListener('online',checkReceipt);
document.addEventListener('visibilitychange',checkReceipt);
const rejectionReason=kind=>kind==='DAMAGED'||kind==='WRONG';
const missingRejectionQty='Enter the actual rejected quantity. 请输入实际拒收箱数。';
const invalidRejectionQty='Rejected quantity must be a whole number within the pending quantity. 拒收箱数必须是整数，且不能超过待收箱数。';
function rejectionQtyError(input){
 if(input.validity.badInput)return invalidRejectionQty;
 if(input.value.trim()==='')return missingRejectionQty;
 const count=Number(input.value);
 return Number.isSafeInteger(count)&&count>=1&&count<=Number(input.max)?'':invalidRejectionQty;
}
function save(itemSection){if(entryReadOnly||saving||receiptPhotoReading||fieldReceiptRefresh||selected.lines.every(line=>line.receivingStoppedWaiting))return;if(!pending){const changes=[];const sections=itemSection?[itemSection]:$('entryLines').querySelectorAll('[data-line]');for(const section of sections){const index=Number(section.dataset.line);if(!receiptEditable(index))continue;const line=selected.lines[index],value=field=>section.querySelector(`[data-field="${field}"]`),accepted=Number(value('accepted').value),rejected=Number(value('rejected').value),kind=value('kind').value;let reason=value('reason').value.trim();if(line.receivingStoppedWaiting)continue;if(value('accepted').validity.badInput){receiptInputError(section,'Enter whole cartons. 请输入整数箱数。');return;}if(value('accepted').value.trim()===''){if(correcting||receiptPhotos.has(line.taskId)||[...section.querySelectorAll("[data-receipt-expiry]")].some(el=>el.value.trim())){receiptInputError(section,'Enter the receipt quantity. 请输入本次收货数量。');return;}continue;}if(!correcting&&rejectionReason(kind)){
 const error=rejectionQtyError(value('rejected'));
 if(error){receiptInputError(section,error);return;}
 }if(correcting&&accepted===line.accepted&&rejected===line.rejected)continue;const photo=correcting?undefined:receiptPhotos.get(line.taskId);if(!Number.isSafeInteger(accepted)||!Number.isSafeInteger(rejected)||accepted<0||rejected<0||accepted>(correcting?line.planned:line.remaining)){receiptInputError(section,'Enter whole cartons within the task quantity. If more cartons arrived, contact Purchase immediately and enter no more than the task allows. 请输入任务范围内的整数箱数。若实际到货超量，请立即联系采购员，最多输入本任务允许的数量。');return;}if(correcting){
 const zeroCorrection=accepted===0&&line.accepted>0;
 if(zeroCorrection&&!value('confirmZero').checked){receiptInputError(section,confirmZeroMessage);return;}
 reason=correctionReasonEdited;
 if(accepted!==line.accepted&&!zeroCorrection)reason+=' · '+line.accepted+' → '+accepted+' CTN';
 if(rejected!==line.rejected)reason+=' · Rejected 拒收 '+line.rejected+' → '+rejected+' CTN';
}if((accepted<line.remaining||rejected>0||kind!=='DELIVERY'||line.issue)&&!reason){receiptInputError(section,'请填写分批到货、少货、拒收或解决异常的原因。');return;}if(!correcting&&accepted<line.remaining&&kind==='DELIVERY'){receiptInputError(section,'尚未收齐，请选择分批送货或少货原因。');return;}const expiryDates=[...new Set([...section.querySelectorAll('[data-receipt-expiry]')].map(input=>document.body.classList.contains('wh-mobile')?input.value.trim().replaceAll('/','-'):input.value.trim()).filter(Boolean))];
if(expiryDates.some(value=>!validReceiptDate(value))){receiptInputError(section,'Enter a valid expiry date 请按 '+(document.body.classList.contains('wh-mobile')?'DD/MM/YY':'DD-MM-YY')+' 填写有效日期');return;}
if(!correcting&&itemSection&&(accepted>0||rejected>0)&&!photo){receiptInputError(section,'Take a receipt photo first 请先拍收货照');return;}
if(expiryDates.length&&!accepted){receiptInputError(section,'Expiry requires received cartons 只为实收货物填写有效日期');return;}
changes.push({taskId:line.taskId,accepted,rejected,kind,reason,...(expiryDates.length?{expiryDates}:{}),resolveIssue:value('resolveIssue')?.checked===true,...(photo?{photo:{mimeType:photo.mimeType,sha256:photo.sha256,base64:photo.base64}}:{})});}if(!changes.length){$('entryError').textContent='请先填写本次收货数量或异常。';return;}pending={type:'WAREHOUSE_RECEIPT_REQUEST',company,requestId:crypto.randomUUID(),input:{action:correcting?'CORRECT':'RECEIVE',id:selected.id,version:selected.version,lines:changes}};fieldReceiptSubmitting=Boolean(itemSection);}
 if(view==='receiving'&&mobileIncoming?.matches)backgroundReceipt=true;
 setSaving(true);$('entryError').textContent='';
 if(backgroundReceipt){
  if(fieldReceiptSubmitting&&!document.body.classList.contains('wh-mobile'))fieldReceiptFeedback('Saving receipt…');
  else $('entry').close();
  receiptFeedback('Saving receipt… · '+selected.number,true);
 }
 const original=pending;
 setTimeout(()=>{if(saving&&pending===original)recoverReceipt(original);},30000);
 parent.postMessage(original,'*');}
const cbmChecks = new Map();
function requestPendingCbm(orders){
 if(!canRefreshIncoming()||!orders.some(order=>order.lines.some(line=>line.cbmPending)))return;
 const last=cbmChecks.get(company);
 if(last&&Date.now()-last.at<65000)return;
 const requestId=crypto.randomUUID();
 cbmChecks.set(company,{at:Date.now(),requestId});
 parent.postMessage({type:'WAREHOUSE_INCOMING_CBM_CHECK',company,requestId},'*');
}
window.addEventListener('message',event=>{if(event.source!==parent)return;const message=event.data||{};
 if(message.type==='WAREHOUSE_INCOMING_CBM_CHECKED'){
  if(message.company===company&&message.requestId===cbmChecks.get(company)?.requestId&&message.captured>0&&canRefreshIncoming()&&!$('refresh').disabled)request(true,true);
  return;
 }
 if(message.type==='WAREHOUSE_LOGIN_RESULT'){if(message.ok)request();return;}if(message.company!==company)return;
 if(message.type==='WAREHOUSE_ORDERS_RESULT'&&message.requestId===readRequest){clearTimeout(readTimer);$('refresh').disabled=false;
 if(automaticReceivingRead&&!canRefreshIncoming())return;
 if(!message.ok){showReceivingReadError(message);showFieldReceiptRefreshError();return;}
 let result=message.result;
 if(result?.company!==company||!Array.isArray(result.orders)){$('refresh').hidden=false;notice('收货数据不完整，请重试。',true);showFieldReceiptRefreshError();return;}
 if(scopedReceiptRead){
   const merged=mergeWarehouseReceipt(rows,company,scopedReceiptRead,result);
   if(!merged){notice('Receipt saved. Selected purchase order could not refresh.',true,true);showFieldReceiptRefreshError();return;}
   const priorReview=JSON.parse(receivingSnapshot||'[]')[3]??[];
   const targetNumber=result.orders[0].number;
   const receiptHistoryReview=[...new Set([...priorReview.filter(number=>number!==targetNumber),...result.receiptHistoryReview])];
   result={...result,orders:merged,customerLines,deliveryTasks,receiptHistoryReview};
 }else requestPendingCbm(result.orders);
 const snapshot=JSON.stringify([company,result.staff?.staffName,result.orders,result.receiptHistoryReview||[]]);
 $('readAt').textContent='Master CMS · '+timestamp(result.readAt);
 if(automaticReceivingRead&&snapshot===receivingSnapshot&&!$('notice').classList.contains('error'))return;
 receivingSnapshot=snapshot;
 rows=result.orders;deliveryTasks=Array.isArray(result.deliveryTasks)?result.deliveryTasks:[];customerLines=Array.isArray(result.customerLines)?result.customerLines:[];const selectedCustomer=$('customer').value,customers=new Map(customerLines.map(row=>[row.customerId,row.customerName]));$('customer').innerHTML='<option value="">All Customers 全部客户</option>'+[...customers].sort(([aId, aName], [bId, bName]) => compareCustomerText(aName, bName) || compareCustomerText(aId, bId)).map(([id,name])=>'<option value="'+esc(id)+'">'+esc(name)+'</option>').join('');$('customer').value=customers.has(selectedCustomer)?selectedCustomer:'';staffConfirmed=Boolean(result.staff?.staffName);$('staff').textContent=result.staff?.staffName||'';const chosen=$('supplier').value;
 const suppliers=new Map(rows.map(row=>[supplierKey(row.supplierId),String(row.supplierName||row.supplierShortName||'').trim()]).filter(([id,name])=>id&&name));
 $('supplier').innerHTML='<option value="">All Suppliers</option>'+[...suppliers].sort(([aId,aName],[bId,bName])=>compareCustomerText(aName,bName)||compareCustomerText(aId,bId)).map(([id,name])=>`<option value="${esc(id)}">${esc(name)}</option>`).join('');
 $('supplier').value=suppliers.has(chosen)?chosen:'';$('login').hidden=Boolean(result.staff?.staffName);const review=Array.isArray(result.receiptHistoryReview)?result.receiptHistoryReview:[];notice(review.length?'Receipt history needs review for '+review.join(', ')+'. These orders are locked for receiving. 收货记录待核对，相关采购单暂不可收货。':'',review.length>0,true);
 if(review.length){
  const reviewButton=document.createElement('button');
  reviewButton.type='button';
  reviewButton.textContent='Review blocked P.O.s';
  reviewButton.addEventListener('click',()=>window.warehouseWorkroom.reviewReceiptHistory(review));
  $('notice').append(' ',reviewButton);
 }
 render();
 if(fieldReceiptRefresh){
  const {poId,taskId,priorVersion,receiptId}=fieldReceiptRefresh;
  const refreshed=rows.find(row=>row.id===poId);
  if(refreshed&&(refreshed.version===priorVersion||receiptId&&!refreshed.history.some(event=>event.id===receiptId))){
   showFieldReceiptRefreshError();return;
  }
  fieldReceiptRefresh=null;
  if(refreshed&&selected?.id===poId&&fieldReceiptEnabled()&&$('entry').open&&$('entry').dataset.fieldReceiptScreen==='item'&&selected.lines[fieldReceiptItem]?.taskId!==taskId&&
     refreshed.lines.length===selected.lines.length&&refreshed.lines.every((line,index)=>line.taskId===selected.lines[index].taskId)){
   const previous=selected;
   selected=refreshed;savedReceiptTasks.add(taskId);receiptPhotos.delete(taskId);
   for(const [index,line] of selected.lines.entries()){
    const section=$('entryLines').querySelector('[data-line="'+index+'"]');
    if(line.taskId===taskId){receiptRows.delete(index);section.outerHTML=receiptRowMarkup(line,index);}
    else if(line.taskId===previous.lines[fieldReceiptItem]?.taskId){
     for(const field of ['accepted','rejected']){
      const input=section.querySelector('[data-field="'+field+'"]');
      if(input)input.max=line.remaining;
     }
    }
   }
   fieldReceiptFeedback('Receipt saved');
   setSaving(false);receiptHints();
  }else if(refreshed)openEntry(poId,taskId);
  else{$('entry').close();receiptFeedback('Receipt saved · '+selected.number);}
 }
 }
 if(message.type==='WAREHOUSE_RECEIPT_PHOTO_RESULT'){acceptSavedFieldPhoto(message);return;}
 if(message.type==='WAREHOUSE_RECEIPT_STATUS_RESULT'&&receiptRecovery?.lookupId===message.requestId&&receiptRecovery){
  const result=message.result;
  if(message.ok&&result?.ok===true&&result.company===pending.company&&result.requestId===pending.requestId&&result.poId===pending.input.id)finishReceipt(result);
  else scheduleReceiptCheck();
  return;
 }
 if(message.type==='WAREHOUSE_RECEIPT_RESULT'&&pending?.requestId===message.requestId){
  if(message.ok&&message.result?.ok===true){finishReceipt(message.result);return;}
  if(message.result?.retryable===false){
   clearTimeout(receiptRecovery?.timer);receiptRecovery=null;pending=null;fieldReceiptSubmitting=false;setSaving(false);fieldReceiptFeedback('');
   $('entryError').textContent=message.result.error||message.error||'Receiving could not be saved. 收货未保存。';
   if(backgroundReceipt)receiptFeedback('Receipt could not be saved · '+selected.number,true,true);
   return;
  }
  recoverReceipt(pending);
 }
});
function confirmDiscardReceiptDraft(section){
 if(!hasFieldReceiptDraft(section)&&!receiptPhotoReading?.draft&&
    !(section?.querySelector('[data-field="kind"] option:checked:not([value="DELIVERY"]):not(:disabled)')))return false;
 if(!$('receiptDiscard').open)$('receiptDiscard').showModal();
 return true;
}
function close(discardDraft=false){
 if(!$('entryPoReview').hidden){setReceiptReview(false);$('entryReview').focus();return;}
 if(backgroundReceipt&&pending){
  const section=fieldReceiptItemSection();
  if(isPreparingNextReceipt(section)){
   if(!discardDraft&&confirmDiscardReceiptDraft(section))return;
   if(discardDraft){
    const index=Number(section.dataset.line);
    receiptPhotos.delete(selected.lines[index].taskId);
    if(receiptPhotoReading?.draft)receiptPhotoReading=null;
    section.outerHTML=receiptRowMarkup(selected.lines[index],index);
    markFieldReceiptItem();
    setSaving(saving);
    receiptHints();
   }
  }
  $('entry').close();return;
 }
 if(saving)return;
 if(pending){$('entryError').textContent='这次保存尚未确认，请先重试以免重复登记。';return;}
 const onReceiptItem=fieldReceiptEnabled()&&$('entry').dataset.fieldReceiptScreen==='item';
 const returnToItems=onReceiptItem&&!fieldReceiptRefresh;
 if(!discardDraft&&onReceiptItem&&confirmDiscardReceiptDraft(fieldReceiptItemSection()))return;
 if(discardDraft)receiptPhotos.clear();
 if(fieldReceiptRefresh){
  fieldReceiptRefresh=null;receiptNeedsRefresh=true;
  receiptFeedback('Receipt saved · '+selected.number);
 }
 if(backgroundReceipt){backgroundReceipt=false;receiptFeedback('');}
 if(receiptPhotoReading){receiptPhotoReading=null;setSaving(false);}
 if(returnToItems){
  if(discardDraft||correcting){
   correcting=false;correctionLine=-1;
   $('entryWarning').textContent='';
   renderReceiptRows();
  }
  $('entryError').textContent='';
  showFieldReceiptItems();
  $('fieldReceiptItems').querySelector('[data-field-item="'+fieldReceiptItem+'"]')?.focus({preventScroll:true});
  return;
 }
 $('entry').close();
}
if(window.departmentMessages)window.departmentMessages.onIssue=issue=>{if(issue.kind==='STOCK'){document.querySelector('[data-view="issues"]').click();return view==='issues';}if(saving||!rows.some(r=>r.id===issue.poId))return false;openEntry(issue.poId);return true;};
function receiptHints(){
 $('entryLines').querySelectorAll('[data-line]').forEach(section=>{
  const index=Number(section.dataset.line);if(!receiptEditable(index))return;const line=selected.lines[index],field=name=>section.querySelector('[data-field="'+name+'"]'),input=field('accepted'),accepted=Number(input.value),waiting=Math.max(0,line.remaining-accepted);
  const previewWaiting=correcting?Math.max(0,line.planned-accepted):waiting;
  const mobileDraft=fieldReceiptEnabled();
  section.querySelector('[data-waiting]').textContent=mobileDraft?line.remaining:previewWaiting;
  const rejectedLabel=section.querySelector('[data-rejected-label]'),rejectedInput=field('rejected');
  const select=field('kind'),reason=field('reason'),blank=input.value.trim()==='',over=!blank&&accepted>(correcting?line.planned:line.remaining);const needsReason=!blank&&!over&&waiting>0;input.toggleAttribute('data-empty-quantity',blank&&!input.validity.badInput);section.querySelector('.receipt-reason').hidden=correcting||!needsReason;select.hidden=correcting||!needsReason;select.required=!select.hidden;input.setAttribute('aria-invalid',String(over));receiptPhotoLocks(section);section.querySelector('[data-reason-label]').hidden=select.hidden;
  const preview=section.querySelector('[data-field-receipt-preview]');
  const showPreview=mobileDraft&&!blank&&!over&&Number.isSafeInteger(accepted)&&accepted>=0&&(!correcting||accepted!==line.accepted);
  preview.hidden=!showPreview;
  if(showPreview)preview.textContent='Draft · '+previewWaiting+' CTN due after saving';
  const warning='More than the task quantity. Contact Purchase and enter at most '+input.max+' CTN. 超过任务箱数，请联系采购并输入不超过 '+input.max+' 箱。';
  if(over){section.dataset.receiptWarning=warning;}
  else delete section.dataset.receiptWarning;
  if(correcting){
   const zero=!blank&&!input.validity.badInput&&!over&&accepted===0&&line.accepted>0;
   const confirm=field('confirmZero');
   const label=section.querySelector('[data-confirm-zero-label]');
   label.hidden=!zero;
   section.querySelector('.receipt-reason').hidden=!zero;
   if(!zero)confirm.checked=false;
   if((!zero||confirm.checked)&&$('entryError').textContent===confirmZeroMessage)$('entryError').textContent='';
   return;
  }
  reason.hidden=true;
  const partial=select.querySelector('option[value="PARTIAL"]');
  if(partial){
   partial.disabled=!(accepted>0);
   if(partial.disabled&&select.value==='PARTIAL')select.value='DELIVERY';
  }
  const showRejection=needsReason&&rejectionReason(select.value);
  const summary=section.querySelector('.receipt-rejected-summary');
  const partialRejection=showRejection&&section.dataset.partialRejection==='true';
  const defaultRejection=showRejection&&mobileDraft&&!partialRejection;
  rejectedLabel.hidden=!showRejection||defaultRejection;
  rejectedInput.required=showRejection&&!defaultRejection;
  rejectedInput.max=Math.max(0,Math.min(waiting,9999-(line.rejected??0)));
  summary.hidden=!showRejection||!mobileDraft;
  if(defaultRejection)rejectedInput.value=rejectedInput.max;
  if(showRejection&&mobileDraft){
   summary.querySelector('[data-rejected-summary]').textContent=defaultRejection?'Reject 拒收 '+rejectedInput.value+' CTN':'';
   const choice=summary.querySelector('button');
   choice.textContent=defaultRejection?'Partial rejection 部分拒收':'Reject remaining 全部余量拒收';
   choice.disabled=saving&&!isPreparingNextReceipt(section)||Boolean(pending)&&!isPreparingNextReceipt(section);
  }
  if(!showRejection){rejectedInput.value='';delete section.dataset.partialRejection;}
  if(blank||over){const resolve=field('resolveIssue');if(resolve)resolve.checked=false;return;}
  if(waiting===0){select.value='DELIVERY';reason.value=line.issue?'Balance delivery completed 补货收齐':'';}
  else{reason.value=select.value==='DELIVERY'?'':select.selectedOptions[0].textContent;}
  const resolve=field('resolveIssue');if(resolve)resolve.checked=waiting===0;
 });
 const excess=$('entryLines').querySelector('[data-receipt-warning]');
 const warning=$('entryWarning');
 if(excess){warning.dataset.excess='1';warning.textContent=excess.dataset.receiptWarning;}
 else if(warning.dataset.excess){delete warning.dataset.excess;warning.textContent=correcting?'Correct total 更正累计数量':'';}
 const localErrors=['请填写分批到货、少货、拒收或解决异常的原因。','尚未收齐，请选择分批送货或少货原因。',missingRejectionQty,invalidRejectionQty];
 if(!pending&&!saving&&!correcting&&localErrors.includes($('entryError').textContent)&&[...$('entryLines').querySelectorAll('[data-line]')].every(section=>{
  const index=Number(section.dataset.line);if(!receiptEditable(index))return true;const line=selected.lines[index];
  const field=name=>section.querySelector('[data-field="'+name+'"]'),accepted=Number(field('accepted').value),rejected=Number(field('rejected').value),kind=field('kind').value;
  if(!Number.isSafeInteger(accepted)||!Number.isSafeInteger(rejected)||accepted<0||rejected<0||accepted>line.remaining)return false;
  if(field('accepted').value.trim()==='')return true;
  if(rejectionReason(kind)&&rejectionQtyError(field('rejected')))return false;
  return !((accepted<line.remaining||rejected>0||kind!=='DELIVERY'||line.issue)&&!field('reason').value.trim())&&!(accepted<line.remaining&&kind==='DELIVERY');
 }))$('entryError').textContent='';
 updateFieldReceiptActions();
}
$('entryLines').addEventListener('click',event=>{
 const adjust=event.target.closest('[data-edit-rejected]');
 if(adjust){
  const section=adjust.closest('[data-line]'),custom=section.dataset.partialRejection!=='true',input=section.querySelector('[data-field="rejected"]');
  section.dataset.partialRejection=String(custom);
  if(custom)input.value='';
  receiptHints();
  if(custom)input.focus();
  return;
 }
 const retry=event.target.closest('[data-receipt-photo-retry]');
 if(retry){
  const line=selected.lines[Number(retry.closest('[data-line]').dataset.line)],saved=savedFieldReceipt(line);
  const upload=saved&&fieldReceiptUploads.get(fieldReceiptPhotoKey(saved.id,line.taskId));
  if(upload?.state==='retry')postSavedFieldPhoto(upload);
  return;
 }
 const button=event.target.closest('[data-field-receipt-save]');
 if(button&&!button.disabled&&fieldReceiptEnabled())save(button.closest('[data-line]'));
});
$('entryLines').addEventListener('focusin',event=>{
 const field=event.target;
 if(!field.matches('input[type="number"][data-field]')||field.disabled||field.readOnly)return;
 if(!correcting&&field.dataset.field==='accepted'&&field.value==='0'){field.select();return;}
 field.dataset.beforeFocus=field.value;field.value='';
 if(fieldReceiptEnabled()&&field.dataset.field==='accepted'){
  field.toggleAttribute('data-empty-quantity',true);
  receiptPhotoLocks(field.closest('[data-line]'));
 }
});
$('entryLines').addEventListener('focusout',event=>{const field=event.target;if(!field.matches('input[type="number"][data-field]'))return;if(field.value===''&&!field.validity.badInput&&Number(field.dataset.beforeFocus)>0)field.value=field.dataset.beforeFocus;delete field.dataset.beforeFocus;receiptHints();});
$('entryLines').addEventListener('keydown',event=>{
      if((event.key==='ArrowUp'||event.key==='ArrowDown')&&event.target.matches('.receipt-quantities input[type="number"], .receipt-reject-entry input'))event.preventDefault();
    });
    function validReceiptDate(value){
 if(document.body.classList.contains('wh-mobile'))value=value.replaceAll('/','-');
 const match=/^(\d{2})-(\d{2})-(\d{2})$/.exec(value);
 if(!match)return false;
 const iso='20'+match[3]+'-'+match[2]+'-'+match[1],parsed=Date.parse(iso);
 return Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===iso;
}
function updateReceiptDateMessage(group){
 const fields=[...group.querySelectorAll('[data-receipt-expiry]')];
 for(const field of fields)field.setAttribute('aria-invalid',String(Boolean(field.value&&(field.value.length===8||field.dataset.checked==='true')&&!validReceiptDate(field.value))));
 group.querySelector('.receipt-date-error').hidden=!fields.some(field=>field.getAttribute('aria-invalid')==='true');
}
$('entryLines').addEventListener('input',event=>{
 const input=event.target;
 if(!input.matches('[data-receipt-expiry]'))return;
 const cursor=input.selectionStart;
 const prefix=input.value.slice(0,cursor).replace(/\D/g,'').length;
 const digits=input.value.replace(/\D/g,'').slice(0,6);
 const formatted=(digits.match(/.{1,2}/g)||[]).join(document.body.classList.contains('wh-mobile')?'/':'-');
 if(input.value!==formatted){
  input.value=formatted;
  const position=prefix>0?prefix+Math.floor((prefix-1)/2):0;
  input.setSelectionRange(position,position);
 }
 updateReceiptDateMessage(input.closest('.receipt-expiry'));
});
$('entryLines').addEventListener('focusout',event=>{
 if(!event.target.matches('[data-receipt-expiry]'))return;
 event.target.dataset.checked='true';
 updateReceiptDateMessage(event.target.closest('.receipt-expiry'));
});
$('entryLines').addEventListener('input',receiptHints);$('entryLines').addEventListener('change',receiptHints);
$('entryLines').addEventListener('change',selectReceiptPhoto);
$('entryLines').addEventListener('toggle',event=>{
 if(!event.target.matches?.('.warehouse-edit-history[open]'))return;
 for(const image of event.target.querySelectorAll('[data-history-photo]')){
  image.src=image.dataset.historyPhoto;
  delete image.dataset.historyPhoto;
 }
},true);
$('entryLines').addEventListener('click',removeReceiptPhoto);
$('entryLines').addEventListener('click',zoomReceiptPhoto);
$('entryLines').addEventListener('error',event=>{
 const image=event.target;
 if(!image.matches?.('.history-receipt-photo img'))return;
 image.hidden=true;
 const zoom=image.closest('.history-receipt-zoom');
 if(zoom){
  zoom.hidden=true;
  zoom.nextElementSibling.hidden=false;
 }
},true);
$('entryLines').addEventListener('load',event=>{
 const image=event.target;
 if(!image.matches?.('.history-receipt-photo img'))return;
 image.parentElement.classList.add('has-preview');
 const zoom=image.closest('.history-receipt-zoom');
 if(zoom)zoom.disabled=false;
},true);
$('entryLines').addEventListener('click',event=>{
 const button=event.target.closest('[data-history-receipt-item]');
 if(!button)return;
 const content=$(button.getAttribute('aria-controls')),opening=content.hidden;
 button.setAttribute('aria-expanded',String(opening));
 content.hidden=!opening;
 if(opening)for(const image of content.querySelectorAll('[data-history-photo]')){image.src=image.dataset.historyPhoto;delete image.dataset.historyPhoto;}
});
$('receiptPhotoViewer').addEventListener('keydown',event=>{
 if(event.key!=='Escape')return;
 event.preventDefault();
 $('receiptPhotoViewer').close();
});
$('receiptPhotoImage').addEventListener('error',event=>{
 const image=event.currentTarget;
 const original=$('receiptPhotoOriginal');
 const id=image.getAttribute('src')?.match(/^https:\/\/drive\.google\.com\/thumbnail\?id=([A-Za-z0-9_-]+)/)?.[1];
 if(!id)return;
 original.href=originalReceiptPhoto(id);
 original.hidden=false;
});
$('receiptPhotoViewer').addEventListener('close',()=>{
 $('receiptPhotoImage').removeAttribute('src');
 $('receiptPhotoOriginal').hidden=true;
 $('receiptPhotoOriginal').removeAttribute('href');
});
$('entryLines').addEventListener('click',chooseReceiptAction);
 $('entryLines').addEventListener('click',event=>{
  const toggle=event.target.closest('[data-warehouse-receipt-toggle]');
  if(!toggle)return;
  const index=Number(toggle.dataset.warehouseReceiptToggle);
  expandedReceiptLine=index===expandedReceiptLine?-1:index;
  $('entryLines').querySelectorAll('[data-warehouse-receipt-toggle]').forEach(button=>{
   button.setAttribute('aria-expanded',String(Number(button.dataset.warehouseReceiptToggle)===expandedReceiptLine));
  });
 });
 $('entryLines').addEventListener('input',event=>{
  if(!event.target.matches('[data-field="accepted"]'))return;
  const draft=event.target.closest('[data-line]')?.querySelector('.warehouse-item-draft');
  if(!draft)return;
  const value=event.target.value;
  draft.textContent=value===''?'':'Entered '+value+' CTN';
  draft.hidden=value==='';
 });
 function setReceiptReview(show) {
  const body=$('entryBody');
  const review=$('entryPoReview');
  if(show){
   receiptReviewScroll=body.scrollTop;
   review.innerHTML=window.warehouseWorkroom?.purchaseOrderItems(selected)||'';
  }
  body.hidden=show;
  $('entryFooter').hidden=show;
  review.hidden=!show;
  $('entryReview').textContent=show?'Back to Receipt':'Review P.O.';
  if(show)review.scrollTop=0;
  else body.scrollTop=receiptReviewScroll;
 }
 $('entryReview').onclick=()=>{
  if(!pending&&!saving&&!receiptPhotoReading)setReceiptReview($('entryPoReview').hidden);
 };
 $('entry').addEventListener('close',()=>{receiptReviewScroll=0;$('receiptDiscard').close();});
window.addEventListener('beforeunload',event=>{if(receiptPhotoReading||(backgroundReceipt&&pending)||pending?.input.lines.some(line=>line.photo)||[...fieldReceiptUploads.values()].some(upload=>upload.packet)){event.preventDefault();event.returnValue='';}});
$('fieldReceiptStart').onclick=beginFieldReceipt;
$('fieldReceiptAttach').onclick=showFieldReceiptItems;
$('fieldReceiptItems').onclick=event=>{
 const item=event.target.closest('[data-field-item]');
 if(!item||item.disabled||saving||pending||receiptPhotoReading)return;
 fieldReceiptListScroll=$('entryBody').scrollTop;
 selectFieldReceiptItem(Number(item.dataset.fieldItem));
};
$('fieldReceiptReload').onclick=refreshFieldReceipt;
$('fieldReceiptPrevious').onclick=()=>{if(leaveFieldReceiptItem())selectFieldReceiptItem(fieldReceiptItem-1);};
$('fieldReceiptNext').onclick=()=>{if(leaveFieldReceiptItem())selectFieldReceiptItem(fieldReceiptItem+1);};
$('reviewReceiptSave').onclick=reopenReceipt;
$('receiptKeepEditing').onclick=()=>$('receiptDiscard').close();
$('receiptDiscardDraft').onclick=()=>{
 $('receiptDiscard').close();
 close(true);
};
$('closeEntry').onclick=()=>close();$('cancelEntry').onclick=()=>close();$('entry').addEventListener('cancel',event=>{event.preventDefault();close();});$('saveReceipt').onclick=()=>save();$('refresh').onclick=request;$('login').onclick=()=>parent.postMessage({type:'WAREHOUSE_LOGIN_REQUEST'},'*');$('search').oninput=render;$('supplier').onchange=render;mobileIncoming?.addEventListener('change',()=>{
 if(view==='receiving')render();
 if($('entry').open&&selected)receiptPhotoLocks();
});
 $('receivingProgress').onclick=()=>{receivingFilter='progress';window.warehouseWorkroom?.resetFilter();render();};
 $('receivingComplete').onclick=()=>{receivingFilter='complete';window.warehouseWorkroom?.resetFilter();render();};$('customer').onchange=render;syncReceiptMonths();$('month').onchange=render;
$('company').onchange=()=>{if(window.masterStockExceptions?.hasDraft()){ $('company').value=company; notice('Save or go back in Stock Issues before switching company. 请先保存或返回库存异常列表。',true); return; }if(window.masterStockExceptions?.isBusy()||window.warehousePackingTab?.isBusy()||window.warehouseStockTab?.isBusy()||window.warehouseDispatch?.isBusy()||window.warehouseWorkroom?.isBusy()||$('entry').open||saving||pending){$('company').value=company;notice('请先完成或关闭发货窗口。',true);return;}company=$('company').value;locationStore.save('warehouse',{company,view});receiptNeedsRefresh=false;receivingFilter='progress';rows=[];customerLines=[];deliveryTasks=[];window.warehouseWorkroom?.resetFilter();$('customer').value='';$('supplier').innerHTML='<option value="">All Suppliers</option>';render();request();};
const warehouseViewKey='master.warehouse.view';
const warehouseViewButtons=Array.from(document.querySelectorAll('nav[aria-label="Warehouse navigation"] [data-view]'));
function switchWarehouseView(button,deliveryHistory=false,stockSources=null,restoring=false){
 const packing=window.warehousePackingTab,stockIssues=window.masterStockExceptions;
 const dialogOpen=document.querySelector('dialog[open]')||window.warehouseStockTab?.isBusy();
 const legacyBusy=window.warehouseDispatch?.isBusy()||window.warehouseWorkroom?.isBusy();
 const foregroundSave=!mobileIncoming?.matches&&(stockIssues?.isBusy()||packing?.isBusy()||saving||pending);
 if(dialogOpen||legacyBusy||foregroundSave){
  notice('Close the current window to switch Warehouse pages. 请先关闭当前窗口再切换。',true);
  return false;
 }
 const leavingStock=view==='stock';
 view=button.dataset.view;
 locationStore.save('warehouse',{company,view});
 window.warehouseWorkroom?.resetFilter();
 document.querySelectorAll('[data-view]').forEach(item=>item.classList.toggle('active',item===button));
 if(deliveryView(view)&&!restoring){
  if(deliveryHistory&&packing?.state?.company===company)packing.openHistory();
  else if(!deliveryHistory)packing?.openActive();
 }
 $('month').hidden=view!=='history';
 $('customer').hidden=true;
 $('customerQty').hidden=true;
 if(view==='dispatch')$('title').textContent='Customer Dispatch 客户发货';
 render();
 if(deliveryView(view)&&deliveryHistory&&packing&&!packing.state?.history){
  packing.openHistory();
  $('title').textContent='Delivery History 发货历史';
 }
 const refreshReceipt=receiptNeedsRefresh&&(view==='receiving'||view==='history');
 if(refreshReceipt&&!saving){
  receiptNeedsRefresh=false;
  request(true);
 }else if(view==='issues'){
  if(!mobileIncoming?.matches||!stockIssues?.hasDraft()){
   if(stockSources)stockIssues?.open(stockSources);
   else request();
  }
 }else if(leavingStock&&view!=='stock')request();
 else if(view==='receiving'&&!readRequest)request();
 else if(view==='receiving')refreshIncoming();
 return true;
}
warehouseViewButtons.forEach(button=>button.onclick=()=>switchWarehouseView(button));
window.addEventListener('warehouse-stock-open-issues',({detail})=>{
 if(view!=='stock'||!mobileIncoming?.matches||detail?.company!==company)return;
 const destination=warehouseViewButtons.find(button=>button.dataset.view==='issues');
 if(destination)switchWarehouseView(destination,false,detail.sourceIds);
});
document.addEventListener('DOMContentLoaded',()=>{
 let rememberedView=warehouseLocation?.view;
 if(!rememberedView)try{rememberedView=sessionStorage.getItem(warehouseViewKey);}catch{}
 const destination=warehouseViewButtons.find(button=>button.dataset.view===rememberedView);
 const restored=destination&&destination.dataset.view!==view&&switchWarehouseView(destination,false,null,true);
 if(!restored)render();
 if(view!=='issues')request();
},{once:true});
function canRefreshIncoming(){return view==='receiving'&&!document.hidden&&navigator.onLine!==false&&!saving&&!pending&&!$('entry').open&&!document.querySelector('dialog[open]')&&!document.activeElement?.matches?.('input,select,textarea,[contenteditable]');}
function refreshIncoming(){if(canRefreshIncoming()&&staffConfirmed&&!$('refresh').disabled&&Date.now()-lastReceivingRead>=20000)request(true,true);}
function refreshSplitTasks(){if(deliveryView(view)&&!document.hidden&&!saving&&!pending&&!$('refresh').disabled&&$('staff').textContent&&!document.querySelector('dialog[open]')&&!window.warehousePackingTab?.isBusy()&&!window.warehouseDispatch?.isBusy()&&!window.warehouseWorkroom?.isBusy())request(true);}
setInterval(refreshSplitTasks,10000);
setInterval(refreshIncoming,20000);
function refreshVisibleWarehouse(){refreshSplitTasks();refreshIncoming();}
window.addEventListener('focus',refreshVisibleWarehouse);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshVisibleWarehouse();});
window.addEventListener('customer-shipment-plan-changed',event=>{if(event.detail.company===company)refreshSplitTasks();});
const historyMenu=document.querySelector('.wh-history-menu');
document.querySelector('[data-delivery-history]').onclick=()=>{if(switchWarehouseView(document.querySelector('nav [data-view="customers"]'),true))historyMenu.open=false;};
document.querySelector('nav [data-view="history"]').addEventListener('click',()=>{historyMenu.open=false;});
document.addEventListener('click',event=>{
  if(historyMenu.open&&!historyMenu.contains(event.target))historyMenu.open=false;
});
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||!historyMenu.open||document.querySelector('dialog[open]'))return;
  historyMenu.open=false;
  if(historyMenu.contains(event.target))historyMenu.querySelector('summary').focus();
});
})();
