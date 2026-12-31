(() => {
 'use strict';
 // Build: 20261119-master-workroom-domain-v1
 const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 const number=value=>Number.isFinite(value)?value.toLocaleString('en-GB',{maximumFractionDigits:3}):'—';
 const reasonNames={DAMAGED:'Damaged goods 货有坏',INSUFFICIENT:'Not enough stock 不够货',OTHER:'Other 其他'};
 const requests=new Map();let parentOrigin='';
 try{const origin=new URL(location.ancestorOrigins?.[0]||document.referrer);if((['fmcg999.wixstudio.com','fmcg999-master.editor.wix.com'].includes(origin.hostname)||['https://www.ltpos.ai','https://ltpos.ai'].includes(origin.origin)))parentOrigin=origin.origin;}catch(_){}
 function sendParent(type,company,input,requestId=crypto.randomUUID()){
  if(parent===window||!parentOrigin)return Promise.reject(Error('Open Delivery Task from MASTER.'));
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{requests.delete(requestId);const error=Error('Confirmation is unknown. Retry the same request.');error.retryable=true;reject(error);},30000);requests.set(requestId,{company,type:type.replace('_REQUEST','_RESULT'),resolve,reject,timer});parent.postMessage({type,company,requestId,...(input?{input}:{})},parentOrigin);});
 }
 window.addEventListener('message',event=>{if(event.source!==parent||event.origin!==parentOrigin)return;const message=event.data||{},request=requests.get(message.requestId);if(!request||message.company!==request.company||message.type!==request.type)return;clearTimeout(request.timer);requests.delete(message.requestId);if(message.ok!==true||message.result?.ok===false){const error=Error(message.error||message.result?.error||'Confirmation is unknown. Retry the same request.');error.retryable=message.result?.retryable!==false;request.reject(error);}else request.resolve(message.result);});
 const packingWait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const wixPackingFileId=/^[a-z\d_-]{10,180}~mv2\.(?:jpe?g|png|webp)$/i;
 function packingUploadUrl(value){
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password||url.port||
   !['.wixmp.com','.wixapis.com','.wix.com'].some(suffix=>url.hostname.endsWith(suffix)))
   throw Error('Packing photo upload address could not be verified.');
  return url;
 }
 async function uploadPackingPhoto(ticket,photo){
  const url=packingUploadUrl(ticket.uploadUrl);
  url.searchParams.set('filename',ticket.name);
  const bytes=Uint8Array.from(atob(photo.base64),character=>character.charCodeAt(0));
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),45000);
  try{
   const response=await fetch(url.href,{method:'PUT',headers:{'Content-Type':photo.mimeType},
    credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',body:bytes,signal:controller.signal});
   if(!response.ok)throw Error('Packing photo upload could not be confirmed. Retry the photo.');
   const {file}=await response.json();
   if(!wixPackingFileId.test(file?.id||''))throw Error('Packing photo transfer returned no verified file ID.');
   return file.id;
  }catch(error){
   if(error.name==='AbortError'||error instanceof TypeError)
    throw Error('Photo upload interrupted. Retry the photo. 照片上传中断，请重传。');
   throw error;
  }finally{clearTimeout(timer);}
 }
 const packingBasis=line=>({
  quantity:line.quantity,packed:line.packed,loaded:line.loaded,expiryDate:line.expiryDate||'',
  expiryDates:line.packedExpiryDates||[],historyCount:line.packingHistory?.length||0,
  lastChange:line.packingHistory?.at(-1)?.at||''
 });
 function packingDeviceQueue(){
  let opening;
  function open(){
   if(!opening)opening=new Promise((resolve,reject)=>{
    const request=indexedDB.open('master-warehouse-packing-saves',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('saves',{keyPath:'requestId'});
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
   }).catch(error=>{opening=null;throw error;});
   return opening;
  }
  async function run(mode,operation){
   const db=await open();
   return new Promise((resolve,reject)=>{
    const tx=db.transaction('saves',mode),result=operation(tx.objectStore('saves'));
    tx.oncomplete=()=>resolve(result.result);
    tx.onabort=()=>reject(tx.error);
   });
  }
  return {read:()=>run('readonly',store=>store.getAll()),
   put:record=>run('readwrite',store=>store.put(record)),
   remove:id=>run('readwrite',store=>store.delete(id))};
 }
 function createPackingSaveQueue({send,device,changed,confirmed,review,canFinish,wait=packingWait,uploadPhoto=uploadPackingPhoto}){
  const jobs=new Map(),sessions=new Map();
  const limits={STAGE:3,EVIDENCE:2,FINISH:1},active={STAGE:0,EVIDENCE:0,FINISH:0};
  const key=job=>job.company+'|'+job.listId+'|'+job.taskId;
  let company='',restored='';
  const session=company=>{
   if(!sessions.has(company))sessions.set(company,send('PACKING_SAVE_REQUEST',company,{action:'DESK_PACK_SESSION'}).then(result=>{
    if(result.company!==company||!result.session)throw Error('Packing staff session is unconfirmed.');
    return result.session;
   }).catch(error=>{sessions.delete(company);throw error;}));
   return sessions.get(company);
  };
  const persist=job=>{
   const {requestId,listId,taskId,customerId,company,session,draft,basis,authorized,membershipVersion,phase,error,preview,wixFileId}=job;
   return device.put({requestId,listId,taskId,customerId,company,session,draft,basis,authorized,membershipVersion,phase,error,preview,wixFileId});
  };
  const status=job=>send('PACKING_WAREHOUSE_STATUS_REQUEST',job.company,{saveRequestId:job.requestId,listId:job.listId});
  async function finish(job,packet){
   let finished=false;
   const commit=send('PACKING_SAVE_REQUEST',job.company,packet);
   const check=async()=>{
    for(const delay of [3500,5500,8500]){
     await wait(delay);
     if(finished)return;
     try{const result=await status(job);if(result?.list)return result;}catch(_){}
    }
    return new Promise(()=>{});
   };
   try{
    const result=await Promise.race([commit,check()]);
    const line=result?.list?.lines.find(row=>row.taskId===job.taskId),event=line?.packingHistory?.at(-1);
    if(result?.ok!==true||result.company!==job.company||result.id!==job.listId||result.requestId!==job.requestId||
     line?.packed!==job.draft.packed||!event||
     job.draft.photos?.[0]&&event.photo?.sha256!==job.draft.photos[0].sha256||
     JSON.stringify(line.packedExpiryDates)!==JSON.stringify(job.draft.packed?job.draft.expiryDates:[]))
     throw Error('Packing receipt is unconfirmed. Retry the same save.');
    return result;
   }finally{finished=true;}
  }
  async function evidence(job,packet,photo){
   async function exchange(action,fields={}){
    const reply=await send('PACKING_SAVE_REQUEST',job.company,{...packet,action,...fields});
    if(reply?.ok!==true||reply.company!==job.company||reply.id!==job.listId||
     reply.taskId!==job.taskId||reply.requestId!==job.requestId)
     throw Error('Packing photo receipt is unconfirmed.');
    return reply;
   }
   if(!job.wixFileId){
    const ticket=await exchange('DESK_PACK_WIX_TICKET');
    if(ticket.phase==='PHOTO_READY')return ticket;
    if(ticket.phase!=='UPLOAD_TICKET'||!ticket.name)throw Error('Packing photo upload ticket is unconfirmed.');
    job.wixFileId=await uploadPhoto(ticket,photo);
    await persist(job);
   }
   for(const delay of [0,650,1300,2600,5200]){
    if(delay)await wait(delay);
    const checked=await exchange('DESK_PACK_WIX_CONFIRM',{fileId:job.wixFileId});
    if(checked.phase==='PHOTO_READY')return checked;
    if(checked.phase!=='PHOTO_PENDING'){
     delete job.wixFileId;
     await persist(job);
     throw Error('Wix could not verify this photo. Retry the photo. 照片无法核实，请重传。');
    }
   }
   throw Error('Photo processing has not finished. Retry to check this upload. 照片尚未处理完毕，请重试核对。');
  }
  async function run(job,phase){
   const photo=job.draft.photos?.[0];
   const packet={action:'DESK_PACK_'+phase,saveRequestId:job.requestId,id:job.listId,taskId:job.taskId,customerId:job.customerId,session:job.session};
   if(phase==='STAGE'){
    const {packed,expiryDates,warning,splitRevision,editPacking}=job.draft;
    Object.assign(packet,{packed,expiryDates,warning,splitRevision,editPacking,basis:job.basis,
     membershipVersion:job.membershipVersion,photoHash:photo?.sha256||'',
     ...(photo?{photoMime:photo.mimeType,photoSize:Math.floor(photo.base64.length*3/4)-(photo.base64.match(/=+$/)?.[0].length||0)}:{})});
   }
   try{
    if(phase==='FINISH'){
     const result=await finish(job,packet);
     jobs.delete(key(job));
     device.remove(job.requestId).catch(()=>{});
     confirmed(job,result);
    }else{
     const receipt=phase==='EVIDENCE'?await evidence(job,packet,photo):await send('PACKING_SAVE_REQUEST',job.company,packet);
     if(receipt?.ok!==true||receipt.company!==job.company||receipt.id!==job.listId||
      receipt.taskId!==job.taskId||receipt.requestId!==job.requestId||
      receipt.phase!==(phase==='STAGE'?'ACCEPTED':'PHOTO_READY'))throw Error('Packing stage is unconfirmed.');
     job.phase=phase==='STAGE'&&photo?'EVIDENCE':'FINISH';
     job.attempts=0;
     persist(job).catch(()=>{});
    }
   }catch(error){
    job.error=error.message;
    if(error.retryable===false&&phase!=='EVIDENCE'){
     job.phase='REVIEW';
     persist(job).catch(()=>{});
     review(job);
    }else if(phase==='EVIDENCE'||++job.attempts>=4){
     job.uncertain=true;
    }else{
     job.delayed=true;
     wait([2000,5000,10000][job.attempts-1]).then(()=>{job.delayed=false;drain();});
    }
   }finally{active[phase]--;job.running=false;changed(job);drain();}
  }
  function drain(){
   for(const job of jobs.values()){
    const {phase}=job;
    if(job.company!==company||job.running||job.delayed||job.uncertain||!(active[phase]<limits[phase])||
     phase==='FINISH'&&!canFinish(job))continue;
    active[phase]++;job.running=true;changed(job);void run(job,phase);
   }
  }
  return {
   async enter(next){
    if(company===next&&restored===next){drain();return;}
    company=next;
    const owner=await session(next);
    let saved;
    try{saved=await device.read();}catch(_){return;}
    if(company!==next)return;
    restored=next;
    for(const record of saved){
     if(record.company!==next||record.session!==owner||jobs.has(key(record)))continue;
     const job={...record,action:'DESK_PACK',attempts:0};
     jobs.set(key(job),job);
     if(job.phase==='REVIEW')review(job);
    }
    changed();drain();
   },
   add(job){
    const previous=jobs.get(key(job));
    if(previous&&previous.phase!=='REVIEW')return;
    if(previous)device.remove(previous.requestId).catch(()=>{});
    Object.assign(job,{action:'DESK_PACK',phase:'LOCAL',attempts:0});
    jobs.set(key(job),job);
    changed(job);
    this.retry(job);
   },
   retry(job){
    if(job.running)return;
    job.uncertain=false;job.attempts=0;job.error='';
    if(job.phase==='LOCAL'){
     job.running=true;
     session(job.company).then(owner=>{job.session=owner;return persist({...job,phase:'STAGE'});})
      .then(()=>{job.phase='STAGE';})
      .catch(error=>{job.uncertain=true;job.error=error.message||'Could not retain the packing input on this device.';})
      .finally(()=>{job.running=false;changed(job);drain();});
    }else drain();
    changed(job);
   },
   discard(job){
    if(job?.phase!=='REVIEW')return;
    jobs.delete(key(job));device.remove(job.requestId).catch(()=>{});
   },
   pending(company,listId,taskId){
    const job=jobs.get(company+'|'+listId+'|'+taskId);
    return job?.phase!=='REVIEW'?job:undefined;
   },
   hasDraft:listId=>[...jobs.values()].some(job=>job.company===company&&job.listId===listId&&job.phase!=='REVIEW'),
   hasUnretained:()=>[...jobs.values()].some(job=>job.company===company&&job.phase==='LOCAL'),
   drain
  };
 }
 let channel=null;try{channel=new BroadcastChannel('master-desk-delivery-invalidate');}catch(_){}
 const notify=(company,list)=>channel?.postMessage({company,customerId:list.customerId,desk:list.desk.number});
 const supportPending=new Map();let supportContext=null,purchaseModel=null,purchaseQueued=false;
 function summaryPill(summary,quantity){return '<span class="dd-status '+(summary?.issue?'dd-issue':summary?.pending?'dd-waiting':'dd-stable')+'">'+number(quantity)+'</span>';}
 const resolutionPending=new Map();let resolutionDialog=null;
 const resolutionKey=(company,listId,taskId)=>company+'|'+listId+'|'+taskId;
 function openResolution(context,list,line){
  if(!resolutionDialog){resolutionDialog=document.createElement('dialog');resolutionDialog.className='dd-modal';resolutionDialog.setAttribute('aria-label','Resolve remaining cartons 处理剩余数量');document.body.append(resolutionDialog);}
  const key=resolutionKey(context.company,list.id,line.taskId),pending=resolutionPending.get(key),packingReview=line.resolution?.packingReview,remaining=packingReview?.quantity||line.resolution?.capacityRemaining||line.resolution?.remaining||pending?.input.parts.reduce((n,part)=>n+part.quantity,0)||0;
  resolutionDialog.innerHTML='<header><strong>'+esc(list.customerName)+' · Desk '+list.desk.number+'</strong><button type="button" data-resolution-close>×</button></header><div class="dd-modal-body"><strong>'+esc(line.name)+'</strong><p>'+(line.containerCheck?'Packed 已备 <b>'+number(line.containerCheck.packed)+'</b> · Loaded 实装 <b>'+number(line.containerCheck.actual)+'</b> · Desk total 本批数量':packingReview?'Packed 已备 <b>'+number(line.packed)+'</b> · To arrange 待分批':line.resolution?.capacityRemaining?'Packed 已备 <b>'+number(line.packed)+'</b> · Won’t fit 装不下':'Loaded 已装 <b>'+number(line.loaded)+'</b> · Remaining 剩余')+' <b>'+number(remaining)+'</b> CTN</p><fieldset '+(pending?'disabled':'')+'><label>'+(packingReview||line.resolution?.capacityRemaining?'Keep on this Desk 留在本工作台':'Continue this loading 继续补装')+'<input data-resolution-continue type="number" min="0" max="'+remaining+'" step="1" value="'+(line.containerCheck?.actual??(packingReview?Math.min(line.packed,remaining):remaining))+'"></label><label>Next shipment 转下次出货<input data-resolution-transfer type="number" min="0" max="'+remaining+'" step="1" value="'+(line.containerCheck?remaining-line.containerCheck.actual:packingReview?remaining-Math.min(line.packed,remaining):0)+'"></label><label>Destination Desk 目标工作台<select data-resolution-desk>'+[0,1,2,3].filter(desk=>desk!==list.desk.number).map(desk=>'<option value="'+desk+'">'+(desk?'Desk '+desk:'Awaiting arrangement 待安排')+'</option>').join('')+'</select></label></fieldset><p>Enter a total of '+remaining+' CTN. 以上合计须为 '+remaining+' 箱。</p><p data-resolution-error role="alert">'+esc(pending?.error||'')+'</p></div><footer><button type="button" data-resolution-close>Cancel 取消</button><button type="button" class="dd-action" data-resolution-confirm>'+(pending?'Retry same decision 重试本次处理':'Confirm 确认')+'</button></footer>';
  if(pending)for(const [mode,field] of [['CONTINUE','continue'],['TRANSFER','transfer']])resolutionDialog.querySelector('[data-resolution-'+field+']').value=pending.input.parts.find(part=>part.mode===mode)?.quantity||0;
  if(line.containerCheck){
   resolutionDialog.querySelector('[data-resolution-continue]').readOnly=true;
   resolutionDialog.querySelector('[data-resolution-transfer]').readOnly=true;
  }
  if(packingReview&&!pending)resolutionDialog.querySelector('[data-resolution-desk]').value=String(list.desk.number===1?2:1);
  if(pending?.input.parts.some(part=>part.mode==='TRANSFER'))resolutionDialog.querySelector('[data-resolution-desk]').value=String(pending.input.parts.find(part=>part.mode==='TRANSFER').desk);
  resolutionDialog.querySelectorAll('[data-resolution-close]').forEach(button=>button.onclick=()=>{if(!resolutionPending.get(key)?.running){resolutionDialog.close();if(resolutionDialog.dataset.refresh==='yes')context.invalidate();}});
  resolutionDialog.oncancel=event=>{if(resolutionPending.get(key)?.running)event.preventDefault();};
  const confirm=resolutionDialog.querySelector('[data-resolution-confirm]'),notice=resolutionDialog.querySelector('[data-resolution-error]');
  resolutionDialog.dataset.refresh='';confirm.disabled=Boolean(pending?.running);confirm.onclick=async()=>{
   let operation=resolutionPending.get(key);if(operation?.running)return;
   if(!operation){const parts=[['CONTINUE','continue'],['TRANSFER','transfer']].map(([mode,field])=>({mode,quantity:Number(resolutionDialog.querySelector('[data-resolution-'+field+']').value),...(mode==='TRANSFER'?{desk:Number(resolutionDialog.querySelector('[data-resolution-desk]').value)}:{})}));if(parts.some(part=>!Number.isSafeInteger(part.quantity)||part.quantity<0)||parts.reduce((n,part)=>n+part.quantity,0)!==remaining){notice.textContent='The quantities must add up to '+remaining+' CTN. 数量合计不符。';return;}
    operation={requestId:crypto.randomUUID(),input:{action:'DESK_RESOLVE',version:context.model.delivery.version,id:list.id,revision:list.revision,taskId:line.taskId,deskRevision:context.model.desks.find(row=>row.customerId===list.customerId)?.revision||'',resolutionRevision:line.resolution?.revision||'',parts:parts.filter(part=>part.quantity>0)}};resolutionPending.set(key,operation);
   }
   operation.running=true;confirm.disabled=true;resolutionDialog.querySelector('fieldset').disabled=true;notice.textContent='Confirming 确认中…';
   try{const result=await context.send('PACKING_SAVE_REQUEST',operation.input,operation.requestId);if(result.company!==context.company||result.requestId!==operation.requestId||result.id!==list.id||result.taskId!==line.taskId||!result.resolutionId)throw Error('Decision is unconfirmed. Retry the same decision.');resolutionPending.delete(key);resolutionDialog.close();notify(context.company,list);context.invalidate();}
   catch(error){operation.error=error.message;notice.textContent=error.message;if(error.retryable===false){resolutionPending.delete(key);operation.blocked=true;resolutionDialog.dataset.refresh='yes';}else confirm.textContent='Retry same decision 重试本次处理';}
   finally{operation.running=false;confirm.disabled=Boolean(operation.blocked);}
  };if(!resolutionDialog.open)resolutionDialog.showModal();
 }
 const photoLinks=photos=>photos?.length?'<details class="dd-saved-photos"><summary>Photos 照片 · '+photos.length+'</summary>'+photos.map(photo=>'<a target="_blank" rel="noopener" href="https://drive.google.com/file/d/'+encodeURIComponent(photo.fileId)+'/view">'+esc(photo.at||photo.name||'View photo 查看照片')+'</a>').join('')+'</details>':'';
 function supportKey(context){return context.company+'|'+context.customerId+'|'+context.desk;}
 function mountSupport(context){
  supportContext=context;const {model,root,company,customerId,desk}=context;
  const packing=document.getElementById('packing');if(packing)packing.style.display='none';
  root.querySelector('.dd-support-actions')?.remove();if(!desk||!model)return;
  const delivery=model.delivery,lists=delivery?.lists||[],active=lists.find(list=>list.customerId===customerId&&list.desk?.number===desk&&['SENT','PROCESSING'].includes(list.status));
  for(const pending of delivery?.pendingResolutions||[]){const key=resolutionKey(company,pending.input.id,pending.input.taskId);if(!resolutionPending.has(key))resolutionPending.set(key,{...pending,error:'Earlier decision is unconfirmed. Resume the same decision. 上次处理未确认，请继续核对。'});}
  const key=supportKey(context),restored=delivery?.pendingAuthorizations?.find(row=>row.input.customerId===customerId&&row.input.desk===desk);if(restored&&!supportPending.has(key))supportPending.set(key,{...restored,error:'Earlier authorization is unconfirmed. Resume the same request. 上次授权未确认，请继续核对。'});
  const pending=supportPending.get(key),lines=context.lines.filter(line=>Number.isSafeInteger(line.orderQty)&&Number.isSafeInteger(line.loadedQty)&&line.orderQty>line.loadedQty).map(line=>({taskId:line.taskId,quantity:line.orderQty-line.loadedQty}));
  const bar=document.createElement('div');bar.className='dd-support-actions';bar.innerHTML='<button type="button" class="dd-action" '+(delivery?.deskDeliveryVersion!==2||!context.canSend||(!active&&!lines.length)||pending?.running?'disabled':'')+'>'+(pending?'Retry same task 重试本次任务':active?'Task Opened · Recall':'Open Task to Warehouse')+'</button><span class="dd-support-notice" role="status">'+esc(pending?.error||(!delivery?.deskDeliveryVersion?'Loading task authorization…':active?'Desk '+desk+' authorized to Warehouse':'All Desk tasks will be visible. Loading requires allocated, received stock. 整张任务先开放，配货到货后才可装货。'))+'</span>';
  if(active&&context.showOpenedTime&&!pending){
   const date=new Date(active.sentAt),valid=Boolean(active.sentAt)&&Number.isFinite(date.getTime());
   const parts=valid?Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).map(part=>[part.type,part.value])):null;
   const opened=document.createElement('span');opened.className='dd-opened-status';opened.textContent=parts?'Task Opened on '+parts.day+'-'+parts.month+'-'+parts.year+' '+parts.hour+':'+parts.minute:'Task Opened';
   const action=bar.querySelector('button');action.hidden=true;action.before(opened);bar.querySelector('[role="status"]').textContent='';
  }
  const slot=root.querySelector('.shipment-delivery-actions'),anchor=root.querySelector('.shipment-task-count');if(slot)slot.append(bar);else if(anchor)anchor.after(bar);else root.prepend(bar);
  const button=bar.querySelector('button'),notice=root.querySelector('.shipment-authorization-status')||bar.querySelector('[role="status"]');if(active)button.classList.add('dd-opened');if(active?.lines.some(line=>line.loaded>0||active.packingWorkflow===2&&line.packed>0))button.disabled=true;const warnings=active?.lines.flatMap(line=>line.resolution?.packingReview?[line.name+' · '+line.resolution.packingReview.reason]:line.resolution?.capacityRemaining>0?[line.name+' · Container full 货柜装不下']:[])||[];if(warnings.length){const deskSwitch=root.querySelector('.desk-dispatch-warning');if(deskSwitch){deskSwitch.style.backgroundColor='#E51B2B';deskSwitch.style.color='#fff';}notice.textContent='⚠ Desk '+desk+' · '+warnings.join(' · ');notice.setAttribute('role','alert');}
  if(pending?.error)notice.textContent=pending.error;const unresolved=lists.some(list=>list.customerId===customerId&&list.desk?.number===desk&&list.status==='COMPLETED'&&list.lines.some(line=>line.resolution?.remaining>0));if(unresolved&&!active){button.disabled=true;notice.textContent='Resolve or complete the existing remainder below. 请先处理或完成下方剩余数量。';}
  button.onclick=async()=>{
   if(pending?.running||(active&&context.showOpenedTime&&!supportPending.has(key)))return;
   let operation=supportPending.get(key);
   if(!operation){const state=model.desks.find(row=>row.customerId===customerId);operation={requestId:crypto.randomUUID(),input:active?{action:'DESK_RECALL',id:active.id,revision:active.revision,reason:'Support recalled the Desk task'}:{action:'DESK_SEND',packingWorkflow:3,customerId,desk,deskRevision:state?.revision||'',lines}};supportPending.set(key,operation);}
   operation.running=true;button.disabled=true;notice.textContent='Sending… Existing quantities remain unchanged until confirmed.';
   try{const result=await context.send('PACKING_SAVE_REQUEST',operation.input,operation.requestId);if(!result.list?.desk||result.company!==company)throw Error('Desk task receipt is unconfirmed. Retry the same task.');supportPending.delete(key);context.applyReceipt(result);notify(company,result.list);}
   catch(error){operation.error=error.message;if(error.retryable===false)supportPending.delete(key);notice.textContent=error.message;button.textContent=error.retryable===false?'Refresh quantities and try again':'Retry same task 重试本次任务';}
   finally{operation.running=false;button.disabled=false;}
  };
  for(const row of root.querySelectorAll('tr[data-task]')){
   const taskId=row.dataset.task,summary=delivery?.deskSummaries?.find(item=>item.taskId===taskId),line=context.lines.find(item=>item.taskId===taskId);
   if(summary?.confirmed&&line&&row.cells.length>6)row.cells[6].innerHTML=summaryPill(summary,line.loadedQty)+photoLinks(lists.flatMap(list=>list.lines.filter(item=>item.taskId===taskId).flatMap(item=>item.photos||[])));
   const taskLists=lists.filter(list=>list.customerId===customerId&&list.desk?.number===desk&&list.status!=='CANCELLED'&&list.lines.some(item=>item.taskId===taskId)),entry=taskLists.map(list=>({list,line:list.lines.find(item=>item.taskId===taskId)})).find(item=>item.line.resolution?.issue||resolutionPending.has(resolutionKey(company,item.list.id,taskId)));
   if(taskLists.length&&line&&row.cells.length>6){const states=taskLists.map(list=>list.lines.find(item=>item.taskId===taskId).resolution);row.cells[6].innerHTML=summaryPill({issue:states.some(item=>item?.issue),pending:states.some(item=>item?.pending)||taskLists.some(list=>list.lines.some(item=>item.taskId===taskId&&!item.loadedConfirmedAt))},line.loadedQty)+photoLinks(taskLists.flatMap(list=>list.lines.filter(item=>item.taskId===taskId).flatMap(item=>item.photos||[])));}
   if(Number.isSafeInteger(line?.portionDesk)){const select=row.querySelector('select[data-desk-task]');if(select){select.value=String(line.portionDesk);for(const option of select.options)if(option.value!=='SPLIT'&&option.value!==select.value)option.disabled=true;}}
   if(entry&&context.canSend){const button=document.createElement('button');button.type='button';button.className='dd-resolve';button.textContent=entry.line.resolution?.packingReview?'Split shipment 分批发货':'Resolve '+number(entry.line.resolution?.capacityRemaining||entry.line.resolution?.remaining||0)+' 处理';button.onclick=()=>openResolution(context,entry.list,entry.line);row.cells[6].append(button);}
  }
 }
 function control(form, labelText, type) {
  const label = form.ownerDocument.createElement('label');
  const input = type === 'select'
    ? form.ownerDocument.createElement('select') : form.ownerDocument.createElement('input');
  if (type !== 'select') input.type = type;
  label.append(form.ownerDocument.createTextNode(labelText), input);
  form.append(label);
  return input;
}

function mountCovoCustodyCard(host, rows, saveObservation, newRef = () => crypto.randomUUID()) {
  const document = host.ownerDocument;
  for (const row of rows) {
    if (row.expectedCartons !== 2 || !['026','027'].includes(row.row)) continue;
    const form = document.createElement('form');
    const heading = document.createElement('h3');
    heading.textContent = 'Original carton check · '+row.row+' · '+row.barcode;
    form.append(heading);
    const cartons = control(form,'Cartons seen','number');
    cartons.required = true;
    cartons.min = '0';
    cartons.max = '2';
    const condition = control(form,'Stock condition','select');
    for (const [value,label] of [
      ['','Choose actual condition'],
      ['AVAILABLE_UNPACKED','Present, undamaged and unpacked'],
      ['ALREADY_PACKED','Already packed'],
      ['DAMAGED','Damaged'],
      ['LABEL_MISSING','Label missing'],
      ['STOCK_MISMATCH','Stock mismatch'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      condition.append(option);
    }
    condition.required = true;
    const cartonsLabels = [1,2].map(i => ({
      batchLabel:control(form,'Carton '+i+' printed batch','text'),
      expiryDate:control(form,'Carton '+i+' printed expiry','date'),
    }));
    const send = document.createElement('button');
    send.type = 'submit';
    send.textContent = 'Save stock observation';
    const status = document.createElement('p');
    status.setAttribute('role','status');
    form.append(send,status);
    host.append(form);
    let saved = false;
    let pending;
    form.addEventListener('input',()=>{if(!send.disabled) pending=undefined;});
    form.addEventListener('submit',async event => {
      event.preventDefault();
      if (saved || send.disabled || !form.reportValidity()) return;
      const cartonLabels = cartonsLabels.filter(l=>l.batchLabel.value || l.expiryDate.value)
        .map(l=>({batchLabel:l.batchLabel.value,expiryDate:l.expiryDate.value}));
      if (cartonLabels.some(l=>!l.batchLabel || !l.expiryDate) ||
        condition.value==='AVAILABLE_UNPACKED' && (cartonLabels.length!==2 || cartons.valueAsNumber!==2)) {
        status.textContent='Enter both printed labels, or select the actual issue.';
        return;
      }
      pending ??= {requestId:newRef(),row:row.row,barcode:row.barcode,version:row.version,
        cartons:cartons.valueAsNumber,condition:condition.value,cartonLabels};
      const inputs=[cartons,condition,...cartonsLabels.flatMap(l=>[l.batchLabel,l.expiryDate])];
      send.disabled=true;
      inputs.forEach(input=>{input.disabled=true;});
      try {
        const result=await saveObservation(pending);
        if (!['OBSERVED_AWAITING_BINDING','SUPERVISOR_REVIEW'].includes(result?.status) || !result.confirmationId) {
          throw Error('Observation could not be confirmed.');
        }
        saved=true;
        status.textContent=result.status==='OBSERVED_AWAITING_BINDING'
          ? 'Observation saved. Awaiting stock and Desk confirmation.'
          : 'Observation saved for supervisor review.';
      } catch {
        status.textContent='Could not confirm the save. Retry this same observation.';
      } finally {
        send.disabled=saved;
      }
    });
  }
}

  function createWarehouse(sender=sendParent){
  const hasQuantityGuide=Boolean(document.getElementById('fieldReceiptQuantityGuide'));
  const state={company:'',container:null,lists:[],completedLists:[],packingHistoryReviews:[],loadingCompleted:false,packingCompleted:false,transferNotices:[],history:false,month:'',staff:'',loaded:false,reading:false,generation:0,selected:'',readyUnavailable:false,queue:[],running:false,notice:'',readNotice:'',failed:new Map()};
  const dialog=document.createElement('dialog');dialog.className='dd-modal dd-execution-modal';document.body.append(dialog);
  const containerImages=new Map(),previews=new Map(),productOrders=new Map(),photoSelections=new Map(),jumpCursors=new Map();let editing=null,preparing=false,fieldItem=null,packingItem=null,jumpDesk='';
   const sortKey=list=>JSON.stringify([state.company,list.id,[...new Set(list.lines.map(line=>line.taskId))].sort()]);
  function applyPackingOrder(list){
   if(typeof list.loadingSortReady==='boolean')return list;
   const order=productOrders.get(sortKey(list));
   if(!order?.rank)return list;
   return {...list,lines:[...list.lines].sort((a,b)=>order.rank.get(a.taskId)-order.rank.get(b.taskId))};
  }
  function packingOrder(list){
   if(typeof list.loadingSortReady==='boolean')return list.loadingSortReady?null:{error:list.sortNotice||'Sort ID is incomplete. The retained order needs review.'};
   if(state.history||list.batchLoadedAt||list.batchComplete||list.currentAuthorization===false||list.lines.length<2||
      loadingPage()&&list.stockAtDeparture&&loadingRows(list).every(loadingChecked))return null;
   const key=sortKey(list);
   let order=productOrders.get(key);
   if(order)return order;
   if(productOrders.size>=64)productOrders.delete(productOrders.keys().next().value);
   order={pending:true,error:'',rank:null};productOrders.set(key,order);
   const company=state.company;
   sender('PACKING_READ_REQUEST',company,{action:'SORT',id:list.id}).then(result=>{
    const ids=new Set(list.lines.map(line=>line.taskId));
    if(result.company!==company||result.id!==list.id||!result.matched||!Array.isArray(result.taskIds)||
       result.taskIds.length!==ids.size||new Set(result.taskIds).size!==ids.size||result.taskIds.some(id=>!ids.has(id)))throw Error('Sort ID could not be confirmed.');
    order.rank=new Map(result.taskIds.map((id,index)=>[id,index]));
   }).catch(error=>{order.error=error.message||'Sort ID unavailable.';}).finally(()=>{
    order.pending=false;
    if(state.company!==company||productOrders.get(key)!==order)return;
    state.lists=state.lists.map(row=>applyPackingOrder(row));
    if(!busy()&&!dialog.open)render();
   });
   return order;
  }


  const date=value=>{if(!value)return '—';const day=String(value).slice(0,10);return /^\d{4}-\d{2}-\d{2}$/.test(day)?day.slice(8)+'-'+day.slice(5,7)+'-'+day.slice(2,4):'—';};
  const expiryDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')?value.slice(8,10)+'/'+value.slice(5,7)+'/'+value.slice(2,4):'—';
  const stamp=value=>{if(!value||!Number.isFinite(Date.parse(value)))return '—';return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)).replaceAll('/','-').replace(',','');};
  const period=value=>{if(!value||!Number.isFinite(Date.parse(value)))return '';return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit'}).format(new Date(value));};
  let packingRenderScheduled=false;
  const packingSaves=createPackingSaveQueue({
   send:sender,device:packingDeviceQueue(),
   changed(job){
    if(job&&job.company!==state.company)return;
    if(job)updatePackingItem(job);
    if(!dialog.open&&!packingRenderScheduled){
     packingRenderScheduled=true;
     requestAnimationFrame(()=>{packingRenderScheduled=false;if(!dialog.open)render();});
    }
   },
   review(job){if(job.company===state.company)state.failed.set(job.listId+'|'+job.taskId,job);},
   canFinish(job){
    return !state.queue.some(command=>command.listId===job.listId&&
     (command.action!=='DESK_CARTON_DIMENSIONS'||command.taskId===job.taskId));
   },
   confirmed(job,result){
    if(state.company!==job.company)return;
    const saved=result.list,stored=saved.lines.find(line=>line.taskId===job.taskId);
    job.confirmed=true;
    packingDrafts.delete(job.listId+'|'+job.taskId);
    state.generation++;state.reading=false;
    state.lists=state.lists.map(list=>list.id!==saved.id?list:{...list,
     ...(list.revision===result.previousRevision?{revision:saved.revision,status:saved.status}:{}),
     lines:list.lines.map(line=>line.taskId===job.taskId&&
      (JSON.stringify(packingBasis(line))===JSON.stringify(job.basis)||list.revision===saved.revision)?
      {...line,...stored,readiness:line.readiness,readyQuantity:line.readyQuantity,chatContexts:line.chatContexts||[]}:line)});
    notify(job.company,saved);
    if(!packingSaves.hasDraft(job.listId))queueMicrotask(()=>void refresh());
   }
  });
  const pendingFor=(id,taskId)=>packingSaves.pending(state.company,id,taskId)||state.queue.find(item=>item.listId===id&&item.taskId===taskId);
  const activePage=()=>Boolean(state.container?.isConnected&&document.querySelector('nav[aria-label="Warehouse navigation"] :is([data-view="customers"],[data-view="loading"]).active'));
  const loadingPage=()=>!state.history&&Boolean(document.querySelector('[data-view="loading"].active'));
  const busy=()=>dialog.open||preparing||Boolean(state.queue.length);
  const age=value=>{const start=period(value);if(!start)return '';const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Kuala_Lumpur'}),then=new Date(value).toLocaleDateString('sv-SE',{timeZone:'Asia/Kuala_Lumpur'}),days=Math.max(0,Math.round((Date.parse(today)-Date.parse(then))/86400000));return days===0?'Today':days===1?'Yesterday':days+' Days ago';};
  function hasUnallocatedRemainder(line){
   return (line.resolution?.maximum??line.quantity)<(line.requestedQuantity??line.quantity)-(line.resolution?.removed??0);
  }
  function canLoadLine(line){
   const maximum=line.resolution?.maximum??line.quantity;
   const remaining=maximum-line.loaded;
   if(line.resolution?.resolved||hasUnallocatedRemainder(line)||!(remaining>0&&line.readyQuantity>=remaining))return false;
   if(!line.loadedConfirmedAt)return line.readiness?.state==='READY';
   return Boolean(line.resolution?.pending||(line.resolution?.issue??line.loaded!==maximum));
  }
  function deliveryStatus(list){
   if(list.awaitingDeskArchive)return ["Awaiting Support archive","pending"];
   const lines=list.lines;
   if(lines.some(line=>line.resolution?.issue))return ['Support review','review'];
   const states=lines.map(line=>readinessFor(line,list));
   if(states.includes('READY'))return states.every(status=>['READY','LOADED','CLOSED'].includes(status))?['Ready for loading','ready']:['Partially ready','pending'];
   if(states.includes('WAITING_STOCK'))return ['Waiting for stock','pending'];
   if(states.includes('AWAITING_ALLOCATION'))return [lines.some(line=>line.quantity>0&&hasUnallocatedRemainder(line))?'Awaiting Support':'Pending allocation','pending'];
   if(states.includes('REVIEW'))return ['Check stock','review'];
   if(!lines.length||lines.every(line=>!line.quantity&&!line.resolution?.resolved))return ['Pending allocation','pending'];
   if(lines.every(line=>line.resolution?.resolved||Boolean(line.loadedConfirmedAt)&&line.loaded>=(line.resolution?.maximum??line.quantity))){
    const loaded=lines.some(line=>line.loadedConfirmedAt&&line.loaded>0);
    return loaded?['Loaded','ready']:['Closed · 0 loaded','closed'];
   }
   return ['Waiting for stock','pending'];
  }
  const image=line=>/^https:\/\//i.test(line.productImageUrl||'')?'<img class="dd-zoom-image" src="'+esc(line.productImageUrl)+'" alt="'+esc(line.name)+'" loading="lazy">':'<span class="dd-image-empty" aria-label="No product image">□</span>';
  const pill=(value,tone)=>'<span class="dd-qty '+tone+'">'+number(value)+'</span>';
  const compactDelivery=matchMedia('(max-width: 700px)');
  const deskShipment=list=>list.currentDesk?.shipment??list.desk.shipment;
  const shipmentDay=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',timeZone:'UTC'});
  function etdMarkup(list,history=state.history,desktop=false){
   const iso=String(deskShipment(list)?.date??'').slice(0,10),due=Date.parse(iso+'T00:00:00Z');
   if(!/^\d{4}-\d{2}-\d{2}$/.test(iso)||!Number.isFinite(due)||new Date(due).toISOString().slice(0,10)!==iso)
    return desktop?'<span>ETD <b>—</b></span>':'<span class="dd-field-etd"><small>ETD</small> Not set</span>';
   const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Kuala_Lumpur'}),days=(due-Date.parse(today+'T00:00:00Z'))/86400000;
   const dueClass=!history&&!loadingPage()&&days>=0&&days<=3?' dd-etd-due':'';
   if(desktop)return '<span class="dd-etd-desktop'+dueClass+'">ETD <b>'+date(iso)+'</b></span>';
   const count=Math.abs(days)+' '+(Math.abs(days)===1?'Day':'Days');
   const label=days===0?'Today':days>0?count+' left':count+' overdue';
   return '<span class="dd-field-etd'+dueClass+'"><small>ETD</small>'+(!history?'<b>'+label+'</b>':'')+'<time datetime="'+iso+'">'+esc(shipmentDay.format(due))+'</time></span>';
  }
  const hasCbm=value=>Number.isFinite(value)&&value>0;
  function cbmMarkup(value,cartons=1){
   return hasCbm(value)?esc((value*cartons).toFixed(4)):'<span class="dd-field-cbm-missing" title="CBM missing. Measure the carton and send the dimensions to the Pointbase administrator." aria-label="0.0000, CBM missing">0.0000</span>';
  }
  const readinessLabels={READY:'Ready to load',WAITING_STOCK:'Waiting for stock',AWAITING_ALLOCATION:'Awaiting allocation',REVIEW:'Check stock',LOADED:'Loaded',CLOSED:'Closed'};
  const readinessPaths={READY:'M7 10v11H3V10z M7 11l5-8h2v7h6l1 2-3 9H7',
   WAITING_STOCK:'M4 5h16l-6 7v5l-4 2v-7z',AWAITING_ALLOCATION:'M4 12h16',
   REVIEW:'M12 7v6m0 4v.1',LOADED:'m5 12 4 4L19 6',CLOSED:'M5 12h14'};
  function readinessFor(line,list){
   if(!state.readyUnavailable&&readinessLabels[line.readiness?.state])return line.readiness.state;
   if(list?.batchComplete)return line.loadedConfirmedAt&&line.loaded>0?'LOADED':'CLOSED';
   return 'REVIEW';
  }
  function readinessIcon(status,label=readinessLabels[status]){
   return '<span class="dd-ready-icon" data-readiness="'+status+'" role="img" aria-label="'+label+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+readinessPaths[status]+'"/></svg></span>';
  }
  const loadComplete=(line,maximum)=>Boolean(line.loadedConfirmedAt&&maximum>0&&line.loaded>=maximum&&!hasUnallocatedRemainder(line)&&!line.resolution?.issue&&!line.resolution?.pending);
  const packingTarget=line=>{
   const requested=line.requestedQuantity??line.quantity;
   return Number.isSafeInteger(requested)?Math.max(0,requested-(line.resolution?.removed??0)):null;
  };
  const targetCartons=list=>list.lines.reduce((sum,line)=>sum+(list.packingWorkflow===2?(packingTarget(line)??0):(line.resolution?.maximum??line.quantity??0)),0);
  function openingPickMarkup(line){
   return (line.openingPickLots||[]).map(lot=>'<small>Batch <strong>'+esc(lot.number)+'</strong> · Expiry '+esc(lot.expiryDate)+' · '+number(lot.quantity)+' CTN</small>').join('');
  }
  const packingAllocated=line=>Math.min(packingTarget(line)??0,line.resolution?.maximum??line.quantity??0);
  const packingAvailable=line=>Number.isSafeInteger(line.packingLimit)?Math.min(packingAllocated(line),line.packingLimit):null;
  const packingChecked=(list,line)=>Boolean(list.batchLoadedAt||line.containerCheck?.loadingList||line.loadedConfirmedAt);
  const dimensionsAction='DESK_CARTON_DIMENSIONS';
  const dimensionSides=[['lengthMm','Length'],['widthMm','Width'],['heightMm','Height']];
  const dimensionKey=(listId,taskId)=>listId+'|'+taskId+'|dimensions';
  function cartonNotice(before,quantity,after=' CTN'){
   return '<small class="dd-packing-notice">'+before+'<b>'+number(quantity)+'</b>'+after+'</small>';
  }
  function stockPickNotice(list,line){
   if(packingChecked(list,line)||line.resolution?.issue||line.resolution?.packingReview||!(packingAvailable(line)>line.packed)||!(line.stockPickQuantity>0))return '';
   // Packing records only carry the total packed, not packed cartons by source.
   return cartonNotice(line.packed?'Stock allocated · ':'Pick from stock · ',line.stockPickQuantity);
  }
  function packingNotices(list,line){
   if(packingChecked(list,line))return '';
   const target=packingTarget(line),available=packingAvailable(line),allocated=packingAllocated(line);
   if(target===null||available===null||line.resolution?.issue||line.resolution?.packingReview)return '';
   const stillToPack=Math.max(0,available-line.packed);
   const waiting=Math.max(0,target-Math.max(available,line.packed));
   const targetLabel=line.resolution?.removed>0?'This shipment':'Requested';
   return cartonNotice('Alloc ',allocated,' · '+targetLabel+' <b>'+number(target)+'</b>')
    +(stillToPack>0&&line.packed>0?cartonNotice('Pack ',stillToPack,' more CTN'):'')
    +(waiting>0?cartonNotice('Waiting for ',waiting,' CTN'):'')
    +stockPickNotice(list,line);
  }
  function fieldStatus(list,line){
   if(list.packingWorkflow===2){
    if(packingChecked(list,line))return ['Loaded','done','LOADED'];
    if(line.resolution?.packingReview)return [line.resolution.packingReview.reason,'issue','REVIEW'];
    if(line.resolution?.packingSplit)return ['Confirm revised shipment 确认分批后可发货','action','READY'];
    if(line.resolution?.issue)return ['Desk '+list.desk.number+' · Awaiting Support','issue','REVIEW'];
    const available=packingAvailable(line);
    if(line.packed>0&&available!==null&&line.packed===available){
     return line.packed===packingTarget(line)?['Packed 已备货','done','LOADED']:['All available stock packed','done','LOADED'];
    }
    if(line.packingLimit>0)return ['Ready to pack 可备货','action','READY'];
    return ['Waiting for stock 等待到货','idle','WAITING_STOCK'];
   }
   const maximum=line.resolution?.maximum??line.quantity;
   if(line.resolution?.issue||!line.resolution?.resolved&&line.loadedConfirmedAt&&line.loaded<maximum&&line.reasonCodes?.length)return ['Short load reported','issue','REVIEW'];
   if(loadComplete(line,maximum))return ['Loaded','done','LOADED'];
   const status=readinessFor(line,list);
   if(status==='AWAITING_ALLOCATION')return [line.readiness?.needsSupportDecision===true?'Awaiting Support Decision':'Pending allocation','support',status];
   if(status==='READY'){
    if(!state.history&&!list.awaitingDeskArchive&&!list.batchComplete&&list.currentAuthorization!==false&&canLoadLine(line))return ['Ready to load','action',status];
    return ['Check stock','idle','REVIEW'];
   }
   return [readinessLabels[status],'idle',status];
  }
   function packingReviewTargets(list){
    const lines=list.lines.filter(line=>packingTarget(line)>0&&!line.resolution?.packingTransferred);
    const pending=lines.filter(line=>!packingChecked(list,line)&&Number.isSafeInteger(line.packed)&&line.packed<packingTarget(line));
    const missing=lines.filter(line=>!hasCbm(line.cbm));
    const seenSku=new Set(),missingIds=missing.filter(line=>{const key=String(line.barcode??'').trim()||line.taskId;if(seenSku.has(key))return false;seenSku.add(key);return true;}).map(line=>line.taskId);
    return {
     pending:{taskIds:pending.map(line=>line.taskId),count:pending.reduce((total,line)=>total+packingTarget(line)-line.packed,0),
      taskId:(pending.find(line=>fieldStatus(list,line)[1]==='action')||pending[0])?.taskId},
     missing:{taskIds:missingIds,count:missingIds.length,
      taskId:(missing.find(line=>!line.cartonDimensions)||missing[0])?.taskId}
    };
   }
   const packingJumpIcon='<svg class="quote-jump-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6"/><circle cx="10" cy="10" r="1.5"/><path d="M10 1.5v2.5m0 12v2.5M1.5 10H4m12 0h2.5"/></svg>';
   function packingReviewButton({taskId,count},label,unit,kind){
    return '<button type="button" class="dd-review-jump" data-packing-jump="'+esc(taskId||'')+'" data-kind="'+kind+'" '+(taskId?'':'disabled')+'><span class="dd-review-label"><span>'+label+'</span> <span class="dd-review-value"><strong>'+number(count)+'</strong> <small>'+unit+'</small></span></span>'+(taskId?packingJumpIcon:'')+'</button>';
   }
  const shelfIcon='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 18V7l8-4 8 4v11H2ZM6 18v-5h8v5m-4 0v-5m-2 0V9h4v4"/></svg>';
  function packingStockHint(line,available){
   const stock=line.stockPickQuantity;
   if(!(stock>0))return '';
   // A partially packed total doesn't identify which sources were already picked.
   const qty='<b>'+number(stock)+'</b>';
   const text=line.packed?'Stock plan '+qty+' CTN <span>核对已取库存</span>'
    :stock===available?'All from stock <span>全部从库存取</span>'
    :'Pick '+qty+' from stock <span>其中 '+qty+' 箱取自库存</span>';
   return '<span class="pc-pick">'+shelfIcon+text+'</span>';
  }
  function packingInstruction(list,line,target){
   const {packed,resolution:r}=line,available=packingAvailable(line);
   const pending=pendingFor(list.id,line.taskId);
   const failed=state.failed.get(list.id+'|'+line.taskId)||state.failed.get(dimensionKey(list.id,line.taskId));
   const missing=!hasCbm(line.cbm),sent=missing&&line.cartonDimensions;
   const size=sent?'Size sent 尺寸已提交，待确认':missing?'CBM missing 缺少体积':'';
   if(r?.packingTransferred){
    const dest=r.parts?.length===1&&r.parts[0].mode==='TRANSFER'&&r.parts[0].desk;
    return dest>0?['neutral','Moved to Desk '+esc(dest),'已转到 Desk '+esc(dest),r.removed]:['neutral','Moved out','已转出',r.removed];
   }
   if(packingChecked(list,line))return [list.batchLoadedAt?'loaded':'neutral','Loaded','本批已装柜',line.containerCheck?.actual??line.loaded,'','tick'];
   if(pending?.uncertain)return pending.phase==='EVIDENCE'
    ?['issue','Retry photo','重传照片',null,'Qty and expiry saved 数量和有效期已记录','next']
    :['issue','Retry same save','重试本次保存',null,'Input retained 已保留输入','next'];
   if(pending?.phase==='EVIDENCE')return ['neutral',pending.running?'Uploading photo…':'Waiting to upload',pending.running?'正在上传照片':'等待上传照片',null,'Qty and expiry saved 数量和有效期已记录'];
   if(pending?.phase==='FINISH')return ['neutral',pending.running?'Confirming packed qty…':'Queued for confirmation',pending.running?'正在确认备货':'等待确认备货'];
   if(pending)return ['neutral','Sending quantity…','正在提交数量'];
   if(failed)return failed.authorized!==line.quantity?['issue','Review new target','核对新目标',null,'Input retained 已保留输入','next']
    :['issue','Review & retry','核对后重试',null,'Save failed 保存失败，已保留输入','next'];
   if(r?.packingReview||r?.issue)return ['issue','Awaiting Support','等 Support 处理',null,esc(r.packingReview?.reason||'')];
   if(list.currentAuthorization===false||list.awaitingDeskArchive||list.batchComplete)return ['neutral','View details','查看详情'];
   if(r?.packingSplit){
    const transfers=r.packingSplit.transfers||[],dest=transfers.length===1&&transfers[0].desk;
    const moved=dest>0?number(transfers[0].quantity)+' CTN moved to Desk '+esc(dest)+' 已转出 '+number(transfers[0].quantity)+' 箱':'';
    return ['action','Confirm qty','确认本批数量',r.packingSplit.kept,moved,'next'];
   }
   if(!Number.isSafeInteger(packed)||packed<0||!Number.isSafeInteger(target)||target<=0||available===null||packed>target||available<packed)
    return ['issue','Check quantity','核对数量'];
   if(packed===target)return ['done','Packed','本批备货完成',null,size,'tick'];
   if(available===packed)return ['idle','Waiting for stock','等待到货',target-packed,
    missing?(sent?size:'CBM missing 货到后量纸箱'):packed?'Available stock packed 现有货已备齐':''];
   const stock=line.stockPickQuantity;
   if((stock==null&&'purchasedQuantity' in line)||(stock!=null&&(!Number.isSafeInteger(stock)||stock<0||stock>available)))
    return ['issue','Verify source','先核对货源',null,'Check Desk allocation 核对本批库存分配','next'];
   const pick=packingStockHint(line,available);
   if(missing&&!sent&&list.cartonDimensionsEnabled)return ['issue','Add carton size','补填纸箱尺寸',null,pick,'next'];
   const due=number(target-available);
   const note=pick||size||(target>available?'<b>'+due+'</b> CTN still due 另有 <b>'+due+'</b> 箱待到货':'');
   return packed&&pick?['action','Left to pack','还需备货',available-packed,note,'next']:['action','Pack now','现在备货',available-packed,note,'next'];
  }
  function packingCard(list,line){
   const target=packingTarget(line),packed=line.packed;
   const [tone,en,zh,qty,note,mark]=packingInstruction(list,line,target);
   const savedPacking=tone==='done'?line.packingHistory?.at(-1):null;
   const completedAt=savedPacking&&savedPacking.packed===packed&&(!savedPacking.reason||savedPacking.reason==='Correction 修改')
    &&typeof savedPacking.at==='string'&&savedPacking.at.includes('T')?stamp(savedPacking.at):'—';
   const display=value=>Number.isSafeInteger(value)&&value>=0?number(value):'—';
   const progress=Number.isSafeInteger(packed)&&packed>0&&target>0?Math.min(100,packed*100/target):0;
   const done=tone==='done';
   const completionDate=completedAt==='—'?'':
    '<time class="pc-detail" datetime="'+esc(savedPacking.at)+'">'+completedAt.replaceAll('-','/')+'</time>';
   const displayedQty=done?packed:qty;
   const metrics=done||line.resolution?.packingTransferred||packingChecked(list,line)?'':
    '<span class="pc-metrics"><span>Packed 已备 <b>'+display(packed)+'</b></span><span>Target 本批目标 <b>'+display(target)+'</b> <small>CTN</small></span></span>'
    +'<span class="pc-meter" aria-hidden="true"><span style="width:'+progress+'%"></span></span>';
   return '<li><button type="button" class="packing-card" data-tone="'+tone+'" data-dd-item="'+esc(line.taskId)+'" aria-haspopup="dialog">'
    +'<span class="pc-product"><span class="pc-photo">'+image(line)+'</span><span><strong>'+esc(line.name)+'</strong>'
    +(line.packing?'<span class="pc-size">'+esc(line.packing)+'</span>':'')+'</span></span>'+metrics
    +'<span class="pc-band"><span><span class="pc-verb'+(done?' pc-completion':'')+'">'+en+' <span>'+(done?'已完成':zh)+'</span></span>'
    +completionDate+(note?'<span class="pc-detail">'+note+'</span>':'')+'</span>'
    +'<span class="pc-amount">'+(displayedQty!=null?'<span>'+display(displayedQty)+' <small>CTN</small></span>':'')
    +(mark?'<span class="pc-end-mark" aria-hidden="true">'+(mark==='tick'?loadingTick:'<span class="pc-next"></span>')+'</span>':'')+'</span></span></button></li>';
  }
  function fieldLine(list,line,index){
   const [label,tone,icon]=fieldStatus(list,line),pending=pendingFor(list.id,line.taskId);
   const quantity=line.resolution?.maximum??line.quantity;
   const cartons=number(quantity);
   const target=tone==='support'&&quantity===0&&line.resolution?.resolved!==true?'—':cartons;
   const loaded=line.loadedConfirmedAt&&line.loaded>0?number(line.loaded):'';
   const units=list.packingWorkflow===2
    ?packingChecked(list,line)?'<span class="warehouse-task-quantity dd-packed-pair" aria-label="Loaded '+number(line.containerCheck?.actual??line.loaded)+' CTN"><span>'+number(line.containerCheck?.actual??line.loaded)+'</span></span>'
     :'<span class="warehouse-task-quantity dd-packed-pair" aria-label="Packed '+number(line.packed)+' CTN, needed '+number(packingTarget(line))+' CTN"><span>'+number(line.packed)+'</span><b>'+number(packingTarget(line))+'</b></span>'
    :state.history||!hasQuantityGuide
    ?'<span class="dd-field-units" aria-label="Target '+cartons+' CTN"><strong>'+cartons+'</strong><small>CTN</small></span>'
    :'<span class="warehouse-task-quantity"><span class="warehouse-quantity-sr">Loaded '+(loaded?loaded+' CTN':line.loaded===0?'0 CTN':'not confirmed')+'. Target '+(target==='—'?'unknown':target+' CTN')+'.</span><span aria-hidden="true">'+loaded+'</span><b aria-hidden="true">'+target+'</b></span>';
   const waiting=tone==='support'||list.packingWorkflow!==2&&icon==='WAITING_STOCK';
   return '<li><button type="button" class="dd-field-line" data-tone="'+tone+'" data-dd-item="'+esc(line.taskId)+'" aria-haspopup="dialog" '+(waiting?'disabled':'')+'>'
    +'<span class="dd-field-media"><span class="dd-field-row">'+String(index+1).padStart(3,'0')+'</span><span class="dd-field-thumb">'+image(line)+'</span></span>'
    +'<span class="dd-field-product"><strong>'+esc(line.name)+'</strong>'
    +(line.packing?'<small class="dd-field-packing">'+esc(line.packing)+'</small>':'')
    +'<small'+(list.packingWorkflow===2?' class="dd-packing-supply-status"':'')+'>'+readinessIcon(icon,label)+esc(pending?'Saving…':label)+'</small>'
    +(list.packingWorkflow===2?packingNotices(list,line):'')
     +(!state.history&&!hasCbm(line.cbm)?'<span class="dd-cbm-badge">'+(line.cartonDimensions?'Dimensions sent':'CBM missing')+'</span>':'')+'</span>'
    +units+'<span class="dd-field-chevron" aria-hidden="true">›</span></button></li>';
  }
  function fieldDeskStatus(list){
   const status=list.lines.map(line=>fieldStatus(list,line)),ready=status.filter(([,tone])=>tone==='action').length;
   const issue=status.some(([,tone])=>tone==='issue');
   const [fallback]=deliveryStatus(list);
   const supportWait=fallback==='Awaiting Support'||fallback==='Awaiting Support archive';
   const loaded=!state.history&&Boolean(list.batchLoadedAt);
   const tone=state.history||loaded?'done':issue?'issue':ready?'action':supportWait?'support':'idle';
   const waiting=tone==='support'||tone==='idle'&&['Waiting for stock','Pending allocation'].includes(fallback);
   const allocationLabel=fallback==='Awaiting Support'
    ?(status.some(([label])=>label==='Awaiting Support Decision')?'Awaiting Support Decision':'Pending allocation')
    :fallback;
   const label=loaded?'Loading complete 装柜完成':state.history?'Completed':issue?(list.packingWorkflow===2?'Dispatch warning · Awaiting Support':'Short load reported'):ready?ready+' '+(ready===1?'item':'items')+(list.packingWorkflow===2?' ready to pack':' ready to load'):allocationLabel;
   return {tone,waiting,label};
  }
  function deskLoadBadges(list){
   if(state.history||!list.lines.length||!list.lines.every(line=>{
    const maximum=line.resolution?.maximum??line.quantity;
    return line.loaded===maximum&&loadComplete(line,maximum);
   }))return '';
   if(list.departures?.length&&list.departures.every(row=>row.status==='DISPATCHED'))return '<span class="warehouse-complete-badge">✓ Dispatched 已离仓</span>';
   return '<span class="dd-desk-load-badges"><span class="warehouse-complete-badge">✓ Fully loaded 装齐</span><span class="dd-desk-dispatch-pending">Dispatch not confirmed 待确认发货</span></span>';
  }
  const seenNotices=new Set();
  function noticeMarkup(keys,label){
   let animate=false;
   for(const key of keys){
    let seen=seenNotices.has(key);
    try{seen=seen||sessionStorage.getItem('warehouse-split/'+key)==='1';}catch(_){}
    if(seen)continue;
    animate=true;
    seenNotices.add(key);
    try{sessionStorage.setItem('warehouse-split/'+key,'1');}catch(_){}
   }
   return '<span class="dd-split-notice"><span'+(animate?' class="dd-split-scroll"':'')+'>'+esc(label)+'</span></span>';
  }
  function transferNoticeMarkup(item){
   const label=item.transfers.map(part=>number(part.quantity)+' CTN 从 Desk '+part.from+' 转入').join(' · ')+' · '+(item.listId?'待备货确认':'待安排');
   return noticeMarkup(item.transfers.map(part=>part.revision+'|'+item.desk),label);
  }
  function fieldDeskCard(list){
   const {tone,waiting,label}=fieldDeskStatus(list);
   const id=esc(list.id);
   const badges=deskLoadBadges(list);
   const splits=list.lines.flatMap(line=>line.resolution?.packingSplit?[line.resolution.packingSplit]:[]);
   const destinations=new Map();
   for(const split of splits)for(const part of split.transfers)destinations.set(part.desk,(destinations.get(part.desk)||0)+part.quantity);
   const transfers=[...destinations].map(([desk,quantity])=>' · '+number(quantity)+' CTN → '+(desk?'Desk '+desk:'待安排')).join('');
   const notice=splits.length?noticeMarkup(splits.map(split=>split.revision),'Support '+(transfers?'已分批':'已确认')+' · 本批 '+number(targetCartons(list))+' CTN'+transfers+' · 点击确认可发货'):'';
   const transfer=state.transferNotices.find(item=>item.listId===list.id);
   const completed=Boolean(list.batchLoadedAt);
   const summary='<span><strong>'+esc(list.customerName)+'</strong>'+(completed?'':etdMarkup(list))
    +'<b>Desk '+esc(list.desk.number)+(badges&&label==='Loaded'?'':' · '+esc(label))+'</b>'+badges+'<small>Target 应装 <strong>'+number(targetCartons(list))+' CTN</strong></small>'+notice+(transfer?transferNoticeMarkup(transfer):'')+'</span>';
   if(waiting)return '<div class="dd-field-desk dd-field-desk-waiting" data-tone="'+tone+'">'+summary
    +'<button type="button" class="dd-field-view-order" data-dd-open="'+id+'"><span>View order</span> <span>查看订单</span></button></div>';
   const card='<button type="button" class="dd-field-desk'+(!state.history&&list.batchLoadedAt?' dd-desk-loading-complete':'')+'" data-tone="'+tone+'" data-dd-open="'+id+'">'+summary+'<span aria-hidden="true">›</span></button>';
   if(!completed)return card;
   const invoices=list.departures||[];
   const invoiceRows=invoices.map(row=>'<div><span>Sales Invoice · '+esc(row.number)+'</span> <time>'+esc(/^\d{4}-\d{2}-\d{2}$/.test(row.date||'')?date(row.date).replaceAll('-','/'):'Date pending')+'</time></div>').join('');
   return '<article class="dd-completed-card">'+card+'<div class="dd-completed-invoices">'+(invoices.length>1?'<details><summary>Sales Invoices · '+invoices.length+'</summary>'+invoiceRows+'</details>':invoiceRows||'<span>Awaiting Sales Invoice</span>')+'</div></article>';
  }
  function render(){
   if(!activePage())return;
   const source=state.history?state.completedLists:state.lists.filter(list=>list.status!=='CANCELLED'&&(list.currentAuthorization!==false||list.departures?.some(row=>row.status==='INVOICED'))),months=[...new Set(state.completedLists.map(list=>period(list.completedAt||list.updatedAt||list.sentAt)).filter(Boolean))].sort().reverse();
   const loading=loadingPage();
   const groupKey=loading?'loadingCompleted':'packingCompleted';
   const groupedDesks=state.history?[]:[...source,...state.completedLists.filter(list=>list.batchLoadedAt&&!source.some(row=>row.id===list.id))];
   if(!state.month)state.month=months[0]||period(new Date().toISOString());
    let active=state.history?source.filter(list=>period(list.completedAt||list.updatedAt||list.sentAt)===state.month):source;
    const selected=(state.history?active:groupedDesks).find(list=>list.id===state.selected);
    const nextJumpDesk=state.company+'|'+(selected?.id||'');
    if(nextJumpDesk!==jumpDesk){jumpDesk=nextJumpDesk;jumpCursors.clear();}
    if(!state.history){
     if(selected)state[groupKey]=Boolean(selected.batchLoadedAt);
     active=groupedDesks.filter(list=>Boolean(list.batchLoadedAt)===state[groupKey]);
    }
   if(state.loaded&&!state.readyUnavailable){
    window.masterWorkroomLocation.save('warehouse-packing:'+state.company,{
     company:state.company,history:state.history,month:state.month,selected:selected?.id||''
    });
   }
   const caption=document.getElementById("whCompanyCaption")?.textContent;
   const field=compactDelivery.matches;
   let html='<section class="dd-workspace'+(field?' dd-field-workspace':'')+'"><div class="dd-heading"><div><h2>'+(state.history&&!field?'Delivery History 发货历史':loadingPage()?'Loading List 装柜清单':'Packing List 备货单')+'</h2>'+(caption?'<p class="dd-company-caption">'+esc(caption)+'</p>':'')+'</div>';
   if(state.history&&(!field||!selected))html+='<label class="dd-month-label">Month <input type="month" data-dd-month value="'+esc(state.month)+'"></label>';
   else if(!field&&(active.length||selected))html+='<select data-dd-select aria-label="Customer and Desk"><option value="">All Desks 全部任务</option>'+active.map(list=>'<option value="'+esc(list.id)+'" '+(list.id===state.selected?'selected':'')+'>'+esc(list.customerName)+' · Desk '+list.desk.number+'</option>').join('')+'</select>';
   html+='</div>'+[state.notice,state.readNotice].filter(Boolean).map(text=>'<p class="dd-notice" role="status">'+esc(text)+'</p>').join('');
   if(!state.history&&!selected){
    const done=groupedDesks.filter(list=>list.batchLoadedAt).length;
    const mode=loading?'Loading':'Packing';
    html+='<div class="dd-field-tabs dd-loading-tabs" role="group" aria-label="'+mode+' status">'
     +'<button type="button" data-dd-loading-group="active" aria-pressed="'+!state[groupKey]+'">In Progress · '+(groupedDesks.length-done)+'</button>'
     +'<button type="button" data-dd-loading-group="complete" aria-pressed="'+state[groupKey]+'">Completed · '+done+'</button></div>';
   }else if(field&&!selected){
    const openCount=state.lists.filter(list=>list.status!=='CANCELLED'&&(list.currentAuthorization!==false||list.departures?.some(row=>row.status==='INVOICED'))).length+state.transferNotices.filter(item=>!item.listId).length;
    html+='<div class="dd-field-tabs"><button type="button" data-dd-tab="active" aria-pressed="'+!state.history+'">In Progress · '+openCount+'</button><button type="button" data-dd-tab="history" aria-pressed="'+state.history+'">Completed · '+state.completedLists.filter(list=>period(list.completedAt||list.updatedAt||list.sentAt)===state.month).length+'</button></div>';
   }
    if(state.loaded&&!selected&&state.packingHistoryReviews.length){
      html+='<section aria-label="Archived packing records"><h3>Archived packing records</h3>'+
        state.packingHistoryReviews.map(list=>'<details class="dd-history-review"><summary><strong>'+esc(list.customerName)+
          '</strong> · Desk '+esc(list.desk)+' · '+esc(list.packed)+' CTN packed · Loaded quantities pending review</summary>'+
          '<p>'+esc(stamp(list.originalEventTime))+'</p><div class="table-scroll"><table><thead><tr><th>Product</th>'+
          '<th>Packing list CTN</th><th>Packed CTN</th><th>Loaded CTN</th></tr></thead><tbody>'+
          list.lines.map(line=>'<tr><td><strong>'+esc(line.name)+'</strong><br><small>'+esc(line.barcode)+' · '+esc(line.packing)+
            '</small></td><td>'+esc(line.requested)+'</td><td>'+esc(line.packed)+
            '</td><td>Pending review</td></tr>').join('')+
          '</tbody></table></div></details>').join('')+'</section>';
    }
    if(!state.loaded)html+='<p class="dd-empty">Loading Desk tasks… 正在读取任务</p>';
   else if(!selected){
    const cards=active.map(list=>{
     if(field)return fieldDeskCard(list);
     const status=deliveryStatus(list);
     const badges=deskLoadBadges(list);
     const opened=list.sentAt?age(list.sentAt):"";
     const timing=state.history?stamp(list.completedAt||list.updatedAt||list.sentAt):opened;
     const statusLabel=!state.history&&list.batchLoadedAt?'<span class="warehouse-complete-badge">✓ Loading complete 装柜完成</span>':state.history||badges&&status[0]==='Loaded'?'':`<span class="dd-list-status ${status[1]}">${status[0]}</span>`;
     return `<button type="button" class="dd-customer${!state.history&&list.batchLoadedAt?" dd-desk-loading-complete":""}" data-dd-open="${esc(list.id)}"><span class="dd-list-name"><strong>${esc(list.customerName)}</strong><b>Desk ${esc(list.desk.number)}</b></span><span class="dd-list-meta">${etdMarkup(list,state.history,true)}<span>${number(list.lines.length)} ${list.lines.length===1?"item":"items"}</span></span><span class="dd-list-state">${statusLabel}${badges}${timing?`<small>${esc(timing)}</small>`:""}</span><span class="dd-list-arrow" aria-hidden="true">→</span></button>`;
    });
    if(!state.history&&!state[groupKey])for(const item of state.transferNotices.filter(row=>!row.listId)){
     cards.push('<div class="dd-field-desk dd-field-desk-waiting dd-transfer-card"><span><strong>'+esc(item.customerName)+'</strong><b>Desk '+number(item.desk)+'</b>'+transferNoticeMarkup(item)+'</span></div>');
    }
    html+='<div class="dd-customers">'+(cards.join('')||'<p class="dd-empty">No tasks 暂无任务</p>')+'</div>';
   }
   else{
     const sortState=packingOrder(selected);
    const sortNotice=sortState?.error?'<button type="button" data-packing-sort-retry>Retry Sort ID</button>':sortState?.pending?'<span role="status">Sorting by Sort ID…</span>':'';
    const shipment=deskShipment(selected);
    const loadedLines=loadingPage()&&!selected.batchLoadedAt?selected.lines.filter(line=>line.containerCheck?.actual>0).map(line=>({...line,loaded:line.containerCheck.actual})):selected.lines.filter(line=>line.loadedConfirmedAt&&line.loaded>0);
    const loadedCartons=loadedLines.reduce((sum,line)=>sum+line.loaded,0);
    const allocatedCartons=targetCartons(selected);
     const knownCbm=loadedLines.filter(line=>hasCbm(line.cbm)),partialCbm=knownCbm.length<loadedLines.length;
     const loadedCbm=loadedLines.length&&!knownCbm.length?null:knownCbm.reduce((sum,line)=>sum+line.loaded*line.cbm,0);
     const loadedCbmLabel=loadedCbm===null?'—<small class="dd-cbm-partial">CBM pending</small>':loadedCbm.toFixed(4)+' <small>m³</small>'+(partialCbm?' <small class="dd-cbm-partial">Partial</small>':'');
     let packingReview='';
     if(!loadingPage()&&!state.history&&selected.packingWorkflow===2){
      const {pending,missing}=packingReviewTargets(selected);
      packingReview='<div class="dd-packing-review">'+
       packingReviewButton(pending,'Pending','Ctn','unfinished')+
       packingReviewButton(missing,'Missing CBM','SKU','cbm')+'</div>';
     }
    const elapsed=selected.sentAt&&!state.history?age(selected.sentAt):'';
     const totals=packingReview||'<dl class="dd-totals"><div><dt>Total CTN</dt><dd>'+number(allocatedCartons)+' <small>Alloc</small> · '+number(loadedCartons)+' <small>Loaded</small></dd></div><div><dt>Total CBM</dt><dd>'+loadedCbmLabel+' <small>Loaded</small></dd></div></dl>';
    const shipmentFields='<span>Logistics <b>'+esc(({LAND:'Land delivery',SEA_20FT:'Sea 20ft',SEA_40FT:'Sea 40ft',OTHER:'Other'})[shipment?.transport]||shipment?.transport||'—')+'</b></span>'+etdMarkup(selected,state.history,true)+'<span>Last Gate In <b>'+esc(shipment?.lastGateIn?date(shipment.lastGateIn)+' '+shipment.lastGateIn.slice(11,16):'—')+'</b></span>';
    const status=deliveryStatus(selected);
    const detailsOpen=state.container.querySelector('.dd-logistics-details')?.open;
    const locked=state.history||selected.awaitingDeskArchive||selected.batchComplete||selected.currentAuthorization===false;
    let loadingAction='';
    if(loadingPage()&&!selected.stockAtDeparture&&selected.packingWorkflow===2&&!locked&&!selected.batchLoadedAt){
     const complete=selected.lines.some(line=>line.packed>0)&&selected.lines.every(line=>(!line.resolution?.packingSplit||selected.stockAtDeparture&&line.containerCheck)&&!line.resolution?.issue&&line.packed===(line.requestedQuantity??line.quantity)-(line.resolution?.removed||0)&&line.packed<=line.packingLimit);
     loadingAction='<button type="button" class="dd-action" data-load-batch '+(complete&&!state.queue.length&&!packingSaves.hasDraft(selected.id)?'':'disabled')+'>'+ (selected.stockAtDeparture?'<span class="dd-stacked-button">Check<br>Loaded<br>Qty</span>':'Confirm dispatch 确认整批发货')+'</button>';
    }
    if(field){
     html+='<header class="dd-field-desk-header"><button type="button" class="dd-field-close" data-dd-desk-close aria-label="Back to Desks 返回任务卡"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 5-7 7 7 7"/></svg></button><div><h3>'+esc(selected.customerName)+'</h3><span>Desk '+esc(selected.desk.number)+'</span>'+etdMarkup(selected)+'</div></header>'
       + (selected.stockAtDeparture&&loadingAction?'<div class="dd-target-controls">'+loadingAction:'')+(packingReview||'<dl class="dd-field-stats"><div><dt>'+(selected.packingWorkflow===2?'Desk target 本批目标':'Target 应装')+'</dt><dd>'+number(allocatedCartons)+' <small>CTN</small></dd></div><div><dt>Loaded CBM</dt><dd>'+loadedCbmLabel+'</dd></div></dl>')+(selected.stockAtDeparture&&loadingAction?'</div>':'');
    }else{
     html+='<header class="dd-customer-header"><div class="dd-customer-title"><h3>'+esc(selected.customerName)+' <span>Desk '+selected.desk.number+'</span></h3>'+(elapsed?'<strong class="dd-task-age">Opened '+esc(elapsed)+'</strong>':'')+'</div><div class="dd-desk-overview"><div class="dd-shipment">'+shipmentFields+'</div>'+(selected.stockAtDeparture&&loadingAction?'<div class="dd-target-controls">'+loadingAction+totals+'</div>':totals)+'</div></header>';
    }
    const photoCount=selected.photos?.length||0;
    const readOnly=field&&fieldDeskStatus(selected).waiting;
    const photoAction=locked?'<small class="dd-photo-lock">'+(selected.awaitingDeskArchive?'Uploads locked · awaiting Support archive':'Uploads locked · completed')+'</small>':
     readOnly?'':photoCount>=100?'<small class="dd-photo-lock">100 photo limit reached</small>':'<label class="dd-photo-add '+(photoCount?'dd-operation-complete':'dd-operation-pending')+'"><span aria-hidden="true">＋</span> Add Photo<input aria-label="Add container photos" data-dd-photos type="file" accept="image/jpeg,image/png,image/webp" multiple '+((state.queue.length||preparing)?'disabled':'')+'></label>';
    const photoStrip='<div class="dd-photo-strip">'+(selected.photos||[]).map(photo=>{
     const preview=containerImages.get(photo.fileId);
     const thumb=preview?.thumb||'https://drive.google.com/thumbnail?id='+encodeURIComponent(photo.fileId)+'&sz=w220';
     return '<button type="button" data-dd-preview="'+esc(photo.fileId)+'" title="'+esc(stamp(photo.at))+'"><img loading="lazy" decoding="async" src="'+esc(thumb)+'" alt="Container photo"></button>';
    }).join('')+'</div>';
    if(loadingPage()||state.history)html+=selected.stockAtDeparture
     ?'<div class="dd-container-photos dd-photo-toolbar">'+photoAction+photoStrip+'<strong>Container photos <span>'+photoCount+' / 100</span></strong></div>'
     :'<div class="dd-container-photos"><strong>Container photos <span>'+photoCount+' / 100</span></strong>'+photoAction+photoStrip+'</div>';
    if(loadingPage())html+=containerPhotoProgress(selected,locked||readOnly);
    if(loadingPage()&&selected.stockAtDeparture)html+=loadingDispatchPanel(selected);
    if(state.history&&selected.stockAtDeparture&&selected.batchLoadedAt){
     const departures=selected.departures||[];
     html+=departures.length?departures.map(row=>row.status==='INVOICED'?'<span>Awaiting dispatch 等待离仓</span>':'<span class="warehouse-complete-badge">✓ Dispatched 已离仓 · '+esc(row.number)+'</span>').join(''):'<p>Loaded 已装柜 · Awaiting Sales Invoice 等待开票</p>';
    }
    if(!selected.stockAtDeparture)html+=loadingAction;
    if(sortNotice)html+='<div class="dd-sort-status">'+sortNotice+'</div>';
    if(selected.stockAtDeparture&&(loadingPage()||state.history&&selected.lines.some(line=>line.containerCheck?.loadingList))){
     html+=loadingItems(selected,state.history||locked||Boolean(selected.batchLoadedAt));
    }else if(field||selected.packingWorkflow===2){
     if(!packingReview&&selected.packingWorkflow===2&&selected.lines.length)html+='<p class="warehouse-task-quantity-guide dd-packed-guide"><b>CTN</b> <span>上 已备 · 下 客户所需</span></p>';
     if(selected.packingWorkflow!==2&&hasQuantityGuide&&!state.history&&selected.lines.length)html+='<p class="warehouse-task-quantity-guide"><b>CTN</b> <span>上 已装 · 下 应装</span></p>';
     html+=(packingReview?'<ul class="packing-cards">'+selected.lines.map(line=>packingCard(selected,line)).join('')+'</ul>'
      :'<ul class="dd-field-items">'+selected.lines.map((line,index)=>fieldLine(selected,line,index)).join('')+'</ul>')
      +'<details class="dd-logistics-details" '+(detailsOpen?'open':'')+'><summary>Desk details</summary><div class="dd-shipment">'+shipmentFields+'<span>Loaded 已装 <b>'+number(loadedCartons)+' CTN</b></span><span>P.I.C. <b>'+esc(selected.sentBy||'—')+'</b></span><span>'+esc(status[0])+'</span></div></details>';
    }else{
    html+='<div class="dd-table-scroll"><table class="dd-task-table"><thead><tr>'+['No.','Image','Descriptions','Alloc Qty','Loaded Qty','P.I.C','Line CBM','Expiry','Message'].map(label=>'<th>'+label+'</th>').join('')+'</tr></thead><tbody>';
    html+=selected.lines.map((line,index)=>{const pending=pendingFor(selected.id,line.taskId),confirmed=Boolean(line.loadedConfirmedAt),maximum=line.resolution?.maximum??line.quantity,difference=confirmed&&(line.resolution?.issue??line.loaded!==maximum),message=window.departmentMessages?.cell?.({...line,id:line.chatContexts?.[0]?.id||line.taskId},'','SUPPORT','DELIVERY')||'',failed=state.failed.get(selected.id+'|'+line.taskId);
     const canLoad=!locked&&!state.readyUnavailable&&!pending&&canLoadLine(line);
     const awaitingSupport=!locked&&maximum>0&&hasUnallocatedRemainder(line);
     const waiting=awaitingSupport?'<small class="dd-muted">Awaiting Support</small>':
      !locked&&readinessFor(line,selected)==='WAITING_STOCK'?'<small class="dd-muted">Waiting for stock</small>':'';
     const loaded=confirmed?pill(line.loaded,loadComplete(line,maximum)?'dd-operation-complete':difference?'dd-qty-problem':'dd-qty-done'):'<span class="dd-load-icon" aria-hidden="true">⇧</span>';
     return '<tr><td class="dd-row-no">'+String(index+1).padStart(3,'0')+'</td><td class="dd-product-image">'+image(line)+'</td><td class="dd-description"><small>'+esc(line.barcode)+'</small><strong>'+esc(line.name)+'</strong><small>'+esc(line.packing)+'</small>'+openingPickMarkup(line)+'</td><td class="dd-number">'+(maximum?pill(maximum,'dd-qty-done'):'<span class="dd-muted">Pending</span>')+'</td><td class="dd-number">'+(canLoad?'<button type="button" class="dd-loaded-action dd-operation-pending" data-dd-load="'+esc(line.taskId)+'" aria-label="Confirm Loaded '+esc(line.name)+'">'+loaded+'</button>':confirmed?loaded:maximum?pill(line.loaded,'dd-qty-pending'):'<span class="dd-muted">Pending</span>')+waiting+(pending?'<small>Saving…</small>':'')+(failed?'<small class="dd-input-error">'+esc(failed.error)+'</small>':'')+'</td><td class="dd-pic"><span>'+esc(selected.sentBy||'—')+'</span><small>'+esc(stamp(selected.sentAt))+'</small></td><td class="dd-number">'+(hasCbm(line.cbm)?number(line.cbm*(confirmed?line.loaded:maximum)):cbmMarkup(line.cbm))+'</td><td class="dd-expiry">'+(state.history||selected.awaitingDeskArchive?expiryDay(line.expiryDate):'<button type="button" class="'+(line.expiryDate?'dd-operation-complete':'dd-operation-pending')+'" data-dd-expiry="'+esc(line.taskId)+'" aria-label="Edit expiry '+esc(line.name)+'" '+(state.queue.length?'disabled':'')+'>'+(line.expiryDate?expiryDay(line.expiryDate):'✎')+'</button>')+'</td><td>'+message+'</td></tr>';}).join('');
    html+='</tbody></table></div>';
    }
   }
   const uncertain=state.queue[0]?.uncertain;
   if(uncertain)html+='<div class="dd-save-warning"><span>'+esc(state.queue[0].error)+'</span><button type="button" data-dd-retry>'+(checksOriginalDeliveryOnly(state.queue[0])?'Check original save Ref 查询原保存':'Retry same save 重试本次保存')+'</button></div>';
   state.container.querySelector(".dd-image-preview")?.remove();
   if(state.originalCartonCheck&&!loading&&!state.history&&!selected&&!state[groupKey]){
    html+='<button type="button" data-original-carton-check>Check original cartons</button>';
   }
   state.container.innerHTML=html+'</section>';
   const originalCheck=state.container.querySelector('[data-original-carton-check]');
   if(originalCheck)originalCheck.onclick=async ()=>{
    originalCheck.disabled=true;
    const company=state.company;
    try{
     const rows=await sender('WAREHOUSE_CARTON_CHECK_OPEN_REQUEST',company);
     if(state.company!==company)return;
     if(!Array.isArray(rows)||!rows.length){state.notice='No cartons currently available for this check.';render();return;}
     if(document.querySelector('[data-original-custody-dialog]'))return;
     const popup=document.createElement('dialog');
     popup.dataset.originalCustodyDialog='';
     popup.setAttribute('aria-label','Check original cartons');
     const close=document.createElement('button');
     close.type='button';
     close.textContent='Close';
     close.onclick=()=>popup.close();
     popup.addEventListener('close',()=>popup.remove(),{once:true});
     popup.append(close);
     mountCovoCustodyCard(popup,rows,input=>{
      if(state.company!==company)throw Error('Warehouse company changed.');
      return sender('WAREHOUSE_CARTON_CHECK_SAVE_REQUEST',company,input,input.requestId);
     });
     document.body.append(popup);
     popup.showModal();
    }catch(_){state.notice='Carton check unavailable. Refresh the original task.';render();}
    finally{originalCheck.disabled=false;}
   };

   const sortRetry=state.container.querySelector('[data-packing-sort-retry]');
   if(sortRetry)sortRetry.onclick=()=>{const list=[...state.lists,...state.completedLists].find(row=>row.id===state.selected);if(list){if(typeof list.loadingSortReady==='boolean'){refresh(true);return;}productOrders.delete(sortKey(list));render();}};
    for(const button of state.container.querySelectorAll('[data-packing-jump]:not(:disabled)')){
     button.onclick=()=>{
      const review=packingReviewTargets(selected),targets=review[button.dataset.kind==='unfinished'?'pending':'missing'].taskIds;
      const previous=jumpCursors.get(button.dataset.kind),next=(targets.indexOf(previous)+1)%targets.length;
      const targetId=targets[next];
      if(!targetId)return;
      const target=state.container.querySelector('[data-dd-item="'+CSS.escape(targetId)+'"]');
      if(!target)return;
      jumpCursors.set(button.dataset.kind,targetId);
      state.container.querySelector('.dd-packing-jump-target')?.classList.remove('dd-packing-jump-target');
      target.classList.add('dd-packing-jump-target');
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'center',inline:'nearest'});
     };
    }
   for(const thumbnail of state.container.querySelectorAll(".dd-zoom-image")){
    if(field)continue;
    thumbnail.onpointermove=event=>{
     if(event.pointerType!=="mouse"||!thumbnail.complete||!thumbnail.naturalWidth)return;
     let preview=state.container.querySelector(".dd-image-preview");
     if(!preview){
      preview=document.createElement("div");preview.className="dd-image-preview";preview.setAttribute("aria-hidden","true");
      const image=thumbnail.cloneNode();image.removeAttribute("loading");image.alt="";preview.append(image);state.container.append(preview);
     }
     const {width,height}=preview.getBoundingClientRect(),gap=14,edge=10;
     const left=event.clientX+gap+width>innerWidth-edge?event.clientX-width-gap:event.clientX+gap;
     const top=event.clientY+gap+height>innerHeight-edge?event.clientY-height-gap:event.clientY+gap;
     preview.style.left=Math.max(edge,left)+"px";preview.style.top=Math.max(edge,top)+"px";
    };
    thumbnail.onpointerleave=()=>state.container.querySelector(".dd-image-preview")?.remove();
   }
   state.container.querySelector('[data-dd-select]')?.addEventListener('change',event=>{state.selected=event.target.value;render();});
   state.container.querySelector('[data-dd-month]')?.addEventListener('change',event=>{state.month=event.target.value;state.selected='';render();});
   state.container.querySelectorAll('[data-dd-open]').forEach(button=>button.onclick=()=>{state.selected=button.dataset.ddOpen;render();
    const opened=state.lists.find(row=>row.id===state.selected),toConfirm=opened?.lines.filter(line=>line.resolution?.packingSplit);
    if(!state.history&&!loadingPage()&&toConfirm?.length===1&&!toConfirm[0].containerCheck)openPackingItem(opened,toConfirm[0]);});
   state.container.querySelectorAll('[data-dd-loading-group]').forEach(button=>button.onclick=()=>{
    state[groupKey]=button.dataset.ddLoadingGroup==='complete';state.selected='';render();
   });
   state.container.querySelectorAll('[data-dd-tab]').forEach(button=>button.onclick=()=>setDeliveryMode(button.dataset.ddTab==='history'));
   state.container.querySelector('[data-dd-desk-close]')?.addEventListener('click',()=>{const key=state.selected;state.selected='';render();focusDeliveryControl('ddOpen',key);});
   state.container.querySelectorAll('[data-confirm-departure]').forEach(button=>button.onclick=async()=>{
    const company=state.company,id=button.dataset.confirmDeparture;
    button.disabled=true;
    try{
     const view=await sendParent('FULFILMENT_READ_REQUEST',company);
     if(!button.isConnected||state.company!==company)return;
     await window.warehouseDispatch.openIssued(company,view,id,selected.customerId,()=>{notify(company,selected);refresh(true);});
    }catch(error){state.notice=error.message;render();}
    finally{button.disabled=false;}
   });
   state.container.querySelectorAll('[data-loading-confirm]').forEach(button=>button.onclick=()=>{
    const line=selected.lines.find(row=>row.taskId===button.dataset.loadingConfirm);
    confirmLoadingCheck(selected,line);
   });
   state.container.querySelector('[data-loading-finish-retry]')?.addEventListener('click',async event=>{
    event.currentTarget.disabled=true;
    const company=state.company;
    await refresh(true);
    if(state.company!==company||state.selected!==selected.id||!activePage()||!loadingPage())return;
    if(!state.readyUnavailable)state.failed.delete(loadingCompletionKey(selected.id));
    render();
   });
   state.container.querySelector('[data-load-batch]')?.addEventListener('click',()=>selected.stockAtDeparture?openContainerCheck(selected):modal('Confirm batch loaded 确认整批已装','<p>Desk '+selected.desk.number+' · '+selected.lines.reduce((sum,line)=>sum+line.packed,0)+' CTN</p><p>确认整批已实际装货后扣库。</p>',()=>{
    if(state.queue.length||packingSaves.hasDraft(selected.id))return;
    const openingPickVersions=Object.fromEntries(selected.lines.filter(line=>line.openingPickVersion).map(line=>[line.taskId,line.openingPickVersion]));
    state.queue.push({listId:selected.id,action:'DESK_BATCH_LOAD',requestId:crypto.randomUUID(),draft:{openingPickVersions},expectedRevision:selected.revision});
    dialog.close();render();pump();
   }));
   state.container.querySelectorAll('[data-dd-item]').forEach(button=>button.onclick=()=>openFieldItem(selected,button.dataset.ddItem));
   state.container.querySelectorAll('[data-dd-load]').forEach(button=>button.onclick=()=>open(selected,selected.lines.find(line=>line.taskId===button.dataset.ddLoad)));
   state.container.querySelectorAll('[data-dd-expiry]').forEach(button=>button.onclick=()=>openExpiry(selected,selected.lines.find(line=>line.taskId===button.dataset.ddExpiry)));
   state.container.querySelectorAll('[data-dd-preview]').forEach(button=>button.onclick=()=>openPhoto(button.dataset.ddPreview));
   state.container.querySelector('[data-dd-photos]')?.addEventListener('change',event=>addPhotos(selected,Array.from(event.target.files)));
   state.container.querySelectorAll('[data-dd-photo-replace]').forEach(input=>input.onchange=()=>{
    if(input.files[0])addPhotos(selected,[input.files[0]],Number(input.dataset.ddPhotoReplace));
   });
   state.container.querySelector('[data-dd-retry]')?.addEventListener('click',()=>{state.queue[0].uncertain=false;state.queue[0].confirming=false;pump();});
    if(selected&&loadingPage()&&canFinishLoading(selected)&&!state.failed.has(loadingCompletionKey(selected.id))){
    queueMicrotask(()=>finishLoadingWhenReady(selected.id));
   }
  }
  async function refresh(manual=false){
   if(state.reading||busy()||document.hidden&&!manual||!activePage())return;
   const company=state.company,generation=++state.generation;state.reading=true;
   let changed=false;
   try{
    const result=await sender('PACKING_READ_REQUEST',company);
    if(company!==state.company||generation!==state.generation||busy())return;
    if(result.company!==company||result.deskDeliveryVersion!==2)throw Error('Desk task service is not ready.');
    void packingSaves.enter(company).catch(()=>{});
    const lists=result.lists.filter(list=>list.desk).map(list=>applyPackingOrder(list));
    const completed=(result.completedLists||[]).filter(list=>list.desk&&list.batchComplete);
    const packingHistoryReviews=(result.packingHistoryReviews||[]).filter(list=>
      list.company===company&&Array.isArray(list.lines)&&list.lines.length>0&&
      Number.isSafeInteger(list.packed)&&list.lines.every(line=>line.loaded===null&&Number.isSafeInteger(line.packed)));
    const transferNotices=result.transferNotices||[];
    const staff=result.staff?.staffName||'';
    const day=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Kuala_Lumpur'});
    changed=state.originalCartonCheck!==(result.originalCartonCheck===true)||manual||!state.loaded||Boolean(state.readNotice)||staff!==state.staff||day!==state.refreshDay||
      JSON.stringify([lists,completed,transferNotices,packingHistoryReviews])!==JSON.stringify([state.lists,state.completedLists,state.transferNotices,state.packingHistoryReviews]);
    state.readyUnavailable=false;
    if(changed){state.lists=lists;state.completedLists=completed;state.packingHistoryReviews=packingHistoryReviews;state.originalCartonCheck=result.originalCartonCheck===true;state.transferNotices=transferNotices;state.staff=staff;state.loaded=true;state.readNotice='';state.refreshDay=day;}
   }catch(error){
    if(generation===state.generation){changed=error.message!==state.readNotice||!state.readyUnavailable;state.readyUnavailable=true;state.readNotice=error.message;}
   }finally{if(generation===state.generation){state.reading=false;if(changed&&!busy())render();}}
  }
  function selectCartonsOnFocus(input){
   let replaceOnInput=false;
   input.addEventListener('focus',()=>{
    replaceOnInput=true;
    input.select();
    requestAnimationFrame(()=>{if(replaceOnInput&&document.activeElement===input)input.select();});
   });
   input.addEventListener('beforeinput',event=>{
    // Some iPhone keyboards collapse a selection when they first open.
    if(!replaceOnInput||!event.cancelable||!/^\d+$/.test(event.data||'')||input.selectionStart===0&&input.selectionEnd===input.value.length)return;
    event.preventDefault();
    input.setRangeText(event.data,0,input.value.length,'end');
    input.dispatchEvent(new Event('input',{bubbles:true}));
   });
   input.addEventListener('input',()=>{replaceOnInput=false;});
  }
  const loadingTarget=line=>(line.requestedQuantity??line.quantity)-(line.resolution?.removed||0);
  const loadingChecked=line=>Boolean(line.containerCheck||line.loadedConfirmedAt||line.resolution?.packingTransferred);
  const loadingRows=list=>list.lines.filter(line=>loadingTarget(line)>0||loadingChecked(line));
  const loadingCompletionKey=listId=>listId+'|finish-loading';
  const loadingTick='<svg class="dd-loading-tick" viewBox="0 0 28 24" fill="currentColor" aria-hidden="true"><path d="M.8 10.9c3.7-4.2 8.2-3.1 10.4 2.2C15.7 6.4 21.4 2 27.8.6c-5.7 4-10.2 10.5-14.6 19.7-.8 1.6-1.6 2.7-2.7 3.2-3.8-2.9-4.1-12.5-9.7-12.6Z"/></svg>';
  function canFinishLoading(list){
   return list.stockAtDeparture&&!list.batchLoadedAt&&!list.batchComplete&&!list.awaitingDeskArchive&&list.currentAuthorization!==false&&
    list.status!=='CANCELLED'&&!busy()&&!state.reading&&!state.readyUnavailable&&
    list.lines.some(line=>line.containerCheck?.loadingList&&line.containerCheck.actual>0)&&
    list.lines.every(line=>line.containerCheck?.loadingList||loadingTarget(line)===0&&line.resolution?.packingTransferred);
  }
  function finishLoadingWhenReady(listId){
   if(!activePage()||!loadingPage()||document.hidden||state.selected!==listId)return;
   const list=state.lists.find(row=>row.id===listId);
   if(!list||!canFinishLoading(list)||state.failed.has(loadingCompletionKey(listId)))return;
   const openingPickVersions=Object.fromEntries(list.lines.filter(line=>line.openingPickVersion).map(line=>[line.taskId,line.openingPickVersion]));
   const splitVersions=Object.fromEntries(list.lines.filter(line=>line.resolution?.packingSplit).map(line=>[line.taskId,line.resolution.packingSplit.revision]));
   queueLoading(list,{finishLoading:true,openingPickVersions,splitVersions});
  }
  function loadingDispatchPanel(list){
   const rows=loadingRows(list),checked=rows.filter(loadingChecked).length;
   const departures=list.departures||[];
   const fullyDispatched=departures.length&&departures.every(row=>row.status==='DISPATCHED');
   const progress='<small>'+checked+' of '+rows.length+' checked</small>';
   const panel=(title,detail='')=>'<section class="dd-loading-dispatch-panel" aria-label="Loading and dispatch"><div class="dd-loading-dispatch-status" role="status">'+title+progress+'</div>'+detail+'</section>';
   if(list.batchLoadedAt){
    const action=departures.filter(row=>row.status==='INVOICED').map(row=>
     '<button type="button" class="dd-action dd-loading-dispatch-action" data-confirm-departure="'+esc(row.id)+'">Confirm dispatch 确认发货'+(departures.length>1?' · '+esc(row.number):'')+'</button>').join('');
    const completed=stamp(list.batchLoadedAt);
    const weekdayOptions={timeZone:'Asia/Kuala_Lumpur',weekday:'short'};
    const weekday=completed==='—'?'':['en-GB','zh-CN'].map(locale=>new Intl.DateTimeFormat(locale,weekdayOptions).format(new Date(list.batchLoadedAt))).join(' ');
    const dateLabel=weekday?'<time class="dd-loading-completed-date" datetime="'+esc(list.batchLoadedAt)+'">'+completed.split(' ')[0].replaceAll('-','/')+' <span aria-hidden="true">·</span> '+weekday+'</time>':'';
    const title=fullyDispatched?'Dispatched 已离仓':'Loading complete 装柜完成';
    return panel('<div class="dd-loading-completed-heading"><strong>'+loadingTick+'<span>'+title+'</span></strong>'+dateLabel+'</div>',
     action||(!departures.length?'<p class="dd-loading-invoice-wait">Awaiting Sales Invoice</p>':''));
   }
   const finishing=state.queue.some(command=>command.listId===list.id&&command.draft.finishLoading);
   const failed=state.failed.get(loadingCompletionKey(list.id));
   if(finishing)return panel('<strong>Completing loading 正在完成装柜</strong>');
   if(failed)return panel('<strong>Loading needs review 装柜需要核对</strong>',
    '<p class="dd-loading-invoice-wait">'+esc(failed.error)+'</p><button type="button" class="dd-action dd-loading-dispatch-action" data-loading-finish-retry>Retry completion 重试完成装柜</button>');
   return panel('');
  }
  function loadingItems(list,locked){
   const rows=loadingRows(list);
   const canCheck=!locked&&!state.queue.length&&!packingSaves.hasDraft(list.id)&&!state.readyUnavailable;
   const lineReady=line=>!line.resolution?.issue&&!line.resolution?.packingSplit;
   const renderRow=(line,index)=>{
    const actual=line.containerCheck?.actual??line.loaded;
    const shortage=line.containerCheck?.loadingList?Math.max(0,line.containerCheck.packed-actual):0;
    const isChecked=loadingChecked(line);
    const available=canCheck&&lineReady(line);
    const key=esc(line.taskId);
    const saving=state.queue[0]?.listId===list.id&&state.queue[0]?.draft.confirmLoading?.taskId===line.taskId;
    const quantity=(value,label)=>'<strong class="dd-loading-count">'+number(value)+'</strong>'+(label?'<span class="dd-loading-caption">'+label+'</span>':'');
    let actions='<span class="dd-loading-quantity">'+quantity(line.packed,'Packed')+'</span>';
    let message='';
    if(isChecked){
     actions='<span class="dd-loading-quantity dd-loading-checked" aria-label="Loaded '+number(actual)+' CTN">'+quantity(actual)+(loadingPage()?loadingTick:'')+'</span>';
     message=shortage?'<small class="dd-loading-shortage">'+number(shortage)+' CTN not loaded · 已核对</small>':'<small class="dd-loading-verified">Checked 已核对</small>';
    }else if(!available&&(line.resolution?.issue||line.resolution?.packingSplit)){
     message='<small>'+(line.resolution.issue?'Awaiting Support 等待客服':'Confirm packing 确认备货')+'</small>';
    }else if(saving){
     actions='<span class="dd-loading-quantity">'+quantity(line.packed)+'</span>';
     message='<small role="status">Saving… 正在保存</small>';
    }else if(!locked){
     actions='<button type="button" class="dd-loading-open" data-loading-confirm="'+key+'" aria-label="'+esc(line.name+(line.packed?' · Packed '+number(line.packed)+' CTN':' · Not loaded'))+'" '+(available?'':'disabled')+'><span class="dd-loading-quantity">'+quantity(line.packed,'Packed')+'</span><span class="dd-loading-chevron" aria-hidden="true">›</span></button>';
    }
    return '<li class="dd-loading-row'+(shortage&&!list.batchLoadedAt?' dd-loading-row-short':isChecked||list.batchLoadedAt?' dd-loading-row-checked':'')+'" data-loading-item="'+key+'"><div class="dd-loading-media"><span class="dd-loading-index">'+String(index+1).padStart(3,'0')+'</span><div class="dd-loading-thumb">'+image(line)+'</div></div>'+
     '<div class="dd-loading-product"><strong>'+esc(line.name)+'</strong><small>'+esc(line.packing)+'</small>'+message+'</div>'+actions+'</li>';
   };
   return '<section class="dd-loading-items" aria-label="Container loading">'+
    (loadingPage()?'':'<div class="dd-loading-progress"><strong>'+rows.filter(loadingChecked).length+' of '+rows.length+' checked</strong></div>')+
    '<ul>'+rows.map(renderRow).join('')+'</ul></section>';
  }
  function queueLoading(list,draft){
   if(state.queue.length||packingSaves.hasDraft(list.id)||state.readyUnavailable||!loadingPage())return;
   state.queue.push({listId:list.id,action:'DESK_BATCH_LOAD',requestId:crypto.randomUUID(),draft,expectedRevision:list.revision});
   render();pump();
  }
  function submitLoadingCheck(list,line,actual,reason){
   if(!line||loadingChecked(line))return;
   queueLoading(list,{confirmLoading:{taskId:line.taskId,membershipVersion:line.membershipVersion||'',actual,reason,openingPickVersion:line.openingPickVersion||''}});
  }
  function confirmLoadingCheck(list,line){
   if(!line||dialog.open||state.queue.length||loadingChecked(line))return;
   packingItem=null;
   dialog.classList.remove('dd-field-dialog','dd-packing-item');
   const question=line.packed?'确定上货 '+number(line.packed)+' 箱？':'确定本柜不装这款？';
   const product='<p class="dd-loading-dialog-product">'+esc(line.name)+'</p>';
   const heading=title=>'<h2>'+esc(title)+'</h2>';
   const header=title=>product+heading(title);
   const buttons='<footer><button type="button" data-loading-no>No</button><button type="button" class="dd-action" data-loading-yes>Yes</button></footer>';
   function commit(event,actual,reason){event.currentTarget.disabled=true;dialog.close();submitLoadingCheck(list,line,actual,reason);}
   function review(actual,reason){
    const title='是否确定最终上货 '+number(actual)+' 箱？';
    dialog.setAttribute('aria-label',title);
    dialog.innerHTML=header(title)+'<p class="dd-loading-dialog-note">已备 '+number(line.packed)+' 箱 · '+number(line.packed-actual)+' 箱未上货</p>'+buttons;
    dialog.querySelector('[data-loading-no]').onclick=()=>adjust(actual,reason);
    dialog.querySelector('[data-loading-no]').focus();
    dialog.querySelector('[data-loading-yes]').onclick=event=>commit(event,actual,reason);
   }
   function adjust(value='',selected=''){
    dialog.setAttribute('aria-label','最终上货数量');
    dialog.innerHTML='<div class="dd-loading-adjustment-top">'+product+'<button type="button" data-loading-close aria-label="Close">×</button></div>'+heading(question)+'<form data-loading-adjustment><div><label for="dd-load-actual">最终上货数量</label><input id="dd-load-actual" type="number" inputmode="numeric" min="0" max="'+(line.packed-1)+'" step="1" placeholder="输入 0–'+(line.packed-1)+'" required></div>'+
     '<div><label for="dd-load-reason">未上货原因</label><select id="dd-load-reason" required><option value="" disabled>Select reason</option><option value="DAMAGED">发现货有问题</option><option value="MISSING">找不到货</option><option value="ACCIDENT">意外</option></select></div><footer><button type="submit" class="dd-action" disabled>Save</button></footer></form>';
    dialog.querySelector('[data-loading-close]').onclick=()=>dialog.close();
    const form=dialog.querySelector('form'),count=form.querySelector('input'),reason=form.querySelector('select'),save=form.querySelector('button');
    const validate=()=>{save.disabled=!count.validity.valid||!reason.value;};
    count.value=value;reason.value=selected;
    form.addEventListener('input',validate);form.addEventListener('change',validate);validate();
    form.onsubmit=event=>{event.preventDefault();if(!save.disabled)review(count.valueAsNumber,reason.value);};
    count.focus({preventScroll:true});
   }
   dialog.setAttribute('aria-label',question);
   dialog.innerHTML=header(question)+buttons;
   dialog.oncancel=null;
   dialog.querySelector('[data-loading-no]').onclick=()=>line.packed?adjust():dialog.close();
   dialog.querySelector('[data-loading-yes]').onclick=event=>commit(event,line.packed,'');
   dialog.showModal();
  }
  function openContainerCheck(list){
   if(packingSaves.hasDraft(list.id))return;
   const lines=list.lines.filter(line=>line.packed>0);
   const pencil='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 6.5l4 4M5 19l4-.9L20 7l-4-4L5 14z"/></svg>';
   const content=lines.map((line,index)=>{
    const name=esc(line.name);
    return '<div class="dd-container-line"><span class="dd-container-image">'+image(line)+'</span>'
     +'<div class="dd-container-product"><strong>'+name+'</strong><small>'+esc(line.packing)+'</small></div>'
     +'<input type="text" inputmode="numeric" pattern="[0-9]+" readonly data-container-index="'+index+'" aria-label="Loaded quantity 实装 '+name+'" value="'+line.packed+'">'
     +'<label class="dd-container-tick"><input type="checkbox" data-container-confirm aria-label="Checked 已核对 '+name+'"></label>'
     +'<button type="button" class="dd-container-edit" data-container-edit aria-pressed="false" aria-label="Edit loaded quantity 修改实装 '+name+'">'+pencil+'</button></div>';
   }).join('');
   const readQty=(input,maximum)=>{
    const qty=Number(input.value);
    return /^\d+$/.test(input.value)&&Number.isSafeInteger(qty)&&qty<=maximum?qty:null;
   };
   const splitVersions=Object.fromEntries(lines.filter(line=>line.resolution?.packingSplit).map(line=>[line.taskId,line.resolution.packingSplit.revision]));
   const openingPickVersions=Object.fromEntries(lines.filter(line=>line.openingPickVersion).map(line=>[line.taskId,line.openingPickVersion]));
   const reason='<label data-container-reason hidden>Short load reason 少装原因<select><option value="">Select reason 选择原因</option><option value="CAPACITY">Container full 货柜装不下</option></select><small>Saving will notify Support 保存时会通知 Support</small></label>';
   modal('Loaded Qty 实装数量','<p class="dd-load-instructions">Tap ✓ to check or the pencil to edit. 勾选核对，点铅笔改数量。</p>'+content+reason,()=>{
    if(state.queue.length)return;
    const loadDifferences=[];
    for(const [i,input] of inputs.entries()){
     const actual=readQty(input,lines[i].packed);
     if(actual===null){
      dialog.querySelector('#dd-error').textContent='Enter 0–'+lines[i].packed+' CTN for '+lines[i].name+'. 请输入有效箱数。';
      input.closest('.dd-container-line').querySelector('[data-container-edit]').click();return;
     }
     if(actual!==lines[i].packed)loadDifferences.push({taskId:lines[i].taskId,actual,reason:choice.value});
    }
    if(loadDifferences.length&&!choice.value){choice.focus();dialog.querySelector('#dd-error').textContent='Select reason 请选择原因';return;}
    state.queue.push({listId:list.id,action:'DESK_BATCH_LOAD',requestId:crypto.randomUUID(),draft:{loadDifferences,openingPickVersions,splitVersions},expectedRevision:list.revision});
    dialog.close();render();pump();
   });
   const inputs=[...dialog.querySelectorAll('[data-container-index]')],reasonBox=dialog.querySelector('[data-container-reason]'),choice=reasonBox.querySelector('select'),button=dialog.querySelector('#dd-confirm');
   button.textContent='Save changes 保存修改';
   dialog.querySelector('footer [data-dd-close]').textContent='Discard 放弃';
   const update=()=>{
    const short=inputs.some((input,i)=>{const qty=readQty(input,lines[i].packed);return qty!==null&&qty<lines[i].packed;});
    reasonBox.hidden=!short;
    button.classList.toggle('dd-container-split',Object.keys(splitVersions).length>0&&!short);
   };
   inputs.forEach((input,index)=>{
    const row=input.closest('.dd-container-line'),tick=row.querySelector('[data-container-confirm]'),edit=row.querySelector('[data-container-edit]');
    const finishEdit=()=>{input.readOnly=true;edit.setAttribute('aria-pressed','false');};
    input.required=true;
    selectCartonsOnFocus(input);
    input.oninput=()=>{tick.checked=false;update();};
    input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();finishEdit();edit.focus();}};
    input.onblur=finishEdit;
    edit.onclick=()=>{input.readOnly=false;edit.setAttribute('aria-pressed','true');input.focus();input.select();};
    tick.onchange=()=>{if(tick.checked&&readQty(input,lines[index].packed)===null){tick.checked=false;edit.click();}};
   });
   update();
  }
  function modal(title,body,confirm,returnToItem){
   packingItem=null;
   dialog.classList.remove('dd-field-dialog','dd-packing-item');
   dialog.setAttribute('aria-label',title);dialog.innerHTML='<header><strong>'+esc(title)+'</strong><button type="button" data-dd-close aria-label="Close">×</button></header><div class="dd-modal-body">'+body+'<p id="dd-error" role="alert"></p></div><footer><button type="button" data-dd-close>Cancel 取消</button><button type="button" id="dd-confirm" class="dd-action">Confirm 确认</button></footer>';
   dialog.querySelectorAll('[data-dd-close]').forEach(button=>button.onclick=returnToItem||(()=>dialog.close()));
   dialog.oncancel=returnToItem?event=>{event.preventDefault();returnToItem();}:null;
   dialog.querySelector('#dd-confirm').onclick=confirm;if(!dialog.open)dialog.showModal();
  }
  function loadReasons(retained,line,showLegend=false){
   const picked=retained?.reasonCodes||line.reasonCodes||[];
   const choices=Object.entries(reasonNames).map(([value,label])=>'<label><input type="checkbox" value="'+value+'" '+(picked.includes(value)?'checked':'')+'>'+label+'</label>').join('');
   return showLegend?'<fieldset class="dd-reasons" hidden><legend>Short load reason 少装原因</legend>'+choices+'</fieldset>':'<div class="dd-reasons" hidden>'+choices+'</div>';
  }
  function submitLoad(list,line,maximum,available){
   const input=dialog.querySelector('#dd-loaded-input'),loaded=Number(input.value),codes=Array.from(dialog.querySelectorAll('.dd-reasons input:checked'),node=>node.value),error=dialog.querySelector('#dd-error');
   if(!input.value.trim()||!Number.isSafeInteger(loaded)||loaded<line.loaded||loaded>available){error.textContent='Enter cumulative Loaded within '+line.loaded+'–'+available+' CTN.';return;}
   if(loaded!==maximum&&!codes.length){error.textContent='Select a shortfall reason 请选择少装原因';return;}
   queue(list,line,{loaded,reasonCodes:loaded===maximum?[]:codes,note:'',...(line.openingPickVersion?{openingPickVersion:line.openingPickVersion}:{})});
  }
  function focusDeliveryControl(key,id){
   const button=[...state.container.querySelectorAll('button')].find(item=>item.dataset[key]===id);
   button?.focus();
  }
  function setDeliveryMode(history){
   state.history=history;state.selected='';render();refresh(true);
  }
  function updateFieldItem(command){
   if(!fieldItem||!dialog.open||fieldItem.listId!==command.listId||fieldItem.taskId!==command.taskId)return;
   const list=state.lists.find(row=>row.id===command.listId);
   if(list?.lines.some(line=>line.taskId===command.taskId))openFieldItem(list,command.taskId,command.action==='DESK_LOAD'&&command.confirmed);
  }
  function updatePackingItem(command){
   if(command.action!=='DESK_PACK'||!dialog.open||!dialog.querySelector('#pack-qty')||
    packingItem?.listId!==command.listId||packingItem.taskId!==command.taskId)return;
   if(command.confirmed){dialog.close();return;}
   const list=state.lists.find(row=>row.id===command.listId),line=list?.lines.find(row=>row.taskId===command.taskId);
   if(!line)return;
   const scroll=dialog.scrollTop;
   openPackingItem(list,line,packingItem.correction);
   dialog.scrollTop=scroll;
  }
  function packingPhotoMarkup(photo){
   const id=photo?.fileId;
   if(photo?.provider==='WIX')return wixPackingFileId.test(id||'')?
    '<button type="button" class="packing-photo-preview" data-pack-wix-photo-id="'+esc(id)+'">View photo 查看照片</button>':'';
   return /^[A-Za-z0-9_-]{10,200}$/.test(id||'')?'<button type="button" class="packing-photo-preview" data-pack-photo-id="'+esc(id)+'" aria-label="Enlarge packing photo 放大备货照"><img loading="lazy" src="https://drive.google.com/thumbnail?id='+encodeURIComponent(id)+'&amp;sz=w220" alt="Packing photo"></button>':'';
  }
  function packingHistoryMarkup(line){
   const events=[...(line.packingHistory||[])].reverse();
   return '<details class="warehouse-edit-history"><summary>Edit history 编辑历史 ('+events.length+')</summary>'+
    (events.length?'<ul>'+events.map(event=>{
     const thumb=packingPhotoMarkup(event.photo);
     const count=event.before===event.packed?number(event.packed):number(event.before)+' → '+number(event.packed);
     return '<li><strong>'+count+' CTN</strong><br><small>'+esc(stamp(event.at))+' · '+esc(event.by)+'</small>'+
      (event.expiryDates?.length?'<p>Expiry '+event.expiryDates.map(esc).join(' · ')+'</p>':'')+
      (event.reason?'<p>'+esc(event.reason)+'</p>':'')+thumb+'</li>';
    }).join('')+'</ul>':'<p>No packing events recorded 暂无备货记录</p>')+'</details>';
  }
  const packingDrafts=new Map();
  function openPackingItem(list,line,editRequested=false){
   const key=list.id+'|'+line.taskId;
   const queued=pendingFor(list.id,line.taskId),pending=queued?.action==='DESK_PACK'?queued:null,failure=state.failed.get(key);
   const savedDraft=packingDrafts.get(key);
   const currentDraft=savedDraft&&savedDraft.company===state.company&&savedDraft.authorized===line.quantity&&savedDraft.membershipVersion===(line.membershipVersion||'')?savedDraft:null;
   if(savedDraft&&!currentDraft)packingDrafts.delete(key);
   const retained=pending||failure||currentDraft;
   const failed=retained?.draft;
   const split=line.resolution?.packingSplit,evidence=line.packingHistory?.at(-1);
   const confirmed=!split&&evidence&&(!evidence.reason||evidence.reason==='Correction 修改');
   const canEdit=!state.history&&!line.containerCheck&&!packingChecked(list,line)&&!line.resolution?.issue&&!list.awaitingDeskArchive&&list.currentAuthorization!==false&&(!queued||Boolean(pending))&&(line.packingLimit>0||line.packed===0);
   const correction=Boolean(confirmed&&(editRequested||failed?.editPacking));
   const editable=canEdit&&(!confirmed||correction)&&packingAvailable(line)>0;
   const dates=[...new Set([...(line.receiptExpiryDates||[]),...(!editable?line.packedExpiryDates||[]:[])])],chosen=failed?.expiryDates||line.packedExpiryDates||[];
   const index=list.lines.indexOf(line);
   const nav=(step,label)=>'<button type="button" data-pack-step="'+step+'" aria-label="'+label+'" '+(list.lines[index+step]?'':'disabled')+'>'+ (step<0?'❮':'❯')+'</button>';
   const savedPhoto=confirmed?packingPhotoMarkup(evidence.photo):'';
   const lockedQty=packingChecked(list,line)?line.containerCheck?.actual??line.loaded:null;
   const needed=lockedQty??packingTarget(line);
   const needsDimensions=!hasCbm(line.cbm)&&list.cartonDimensionsEnabled===true;
   const currentDimensions=()=>state.lists.find(row=>row.id===list.id)?.lines.find(row=>row.taskId===line.taskId)?.cartonDimensions;
   const queuedDimensions=()=>state.queue.find(item=>item.listId===list.id&&item.taskId===line.taskId&&item.action===dimensionsAction);
   const retainedDimensions=()=>state.failed.get(dimensionKey(list.id,line.taskId));
   const dimensionsPanel=needsDimensions&&canEdit?'<details class="dd-carton-dimensions"><summary>Missing CBM · Add carton size</summary><div class="dd-carton-dimensions-body"><p data-dimensions-warning role="alert" hidden></p><div class="dd-carton-dimensions-row">'
    +dimensionSides.map(([side,label])=>'<label><span>'+label+'<small>mm</small></span><input type="text" inputmode="numeric" autocomplete="off" aria-label="'+label+' (mm)" data-dimensions-field="'+side+'"></label>').join('')
    +'<button type="button" data-dimensions-save aria-label="Save dimensions">Save</button></div><small data-dimensions-feedback role="status"></small></div></details>':'';
   const originalQty=lockedQty??split?.kept??line.packed;
   const qty=failed?.packed??originalQty;
   let draftPhoto=failed?.photos?.[0]||null;
   let photoPreview=retained?.preview||'';
   let readingPhoto=false;
   const body='<div class="dd-field-image-nav">'+nav(-1,'Previous item')+'<div class="dd-field-image">'+image(line)+'</div>'+nav(1,'Next item')+'</div><strong>'+esc(line.name)+'</strong> '+esc(line.packing)+'<small> '+esc(line.barcode)+'</small>'
    +(!state.history&&!hasCbm(line.cbm)&&!needsDimensions?'<p class="dd-packing-cbm-warning"><strong>CBM missing 缺少体积</strong>Measure carton L × W × H (cm) and send to the Pointbase administrator. 请量外箱长、宽、高并通知管理员。</p>':'')
    +(split?'<p class="dd-split-notice">Support 已处理 · 本批 '+number(split.kept)+' CTN</p>':'')
    +'<dl class="dd-field-stats"><div><dt>Needed 客户所需</dt><dd>'+number(needed)+'</dd></div><div><dt>'+(lockedQty===null?'Packed 已备':'Loaded 已装')+'</dt><dd><input type="text" inputmode="numeric" pattern="[0-9]+" id="pack-qty" value="'+esc(qty)+'" '+(editable?'':'disabled')+'></dd></div>'+(lockedQty===null?'<div><dt>Can pack 可备</dt><dd>'+number(line.packingLimit)+'</dd></div>':'')+'</dl>'
    +stockPickNotice(list,line)+openingPickMarkup(line)+'<fieldset '+(editable?'':'disabled')+'><legend>Expiry 有效日期</legend><div class="packing-expiries">'+(dates.length?dates.map(d=>'<label><input type="checkbox" data-pack-expiry value="'+esc(d)+'" '+(chosen.includes(d)?'checked':'')+'>'+esc(d)+'</label>').join(''):'No date recorded 未记录日期')+'</div></fieldset>'
    +(editable?'<div class="packing-photo-actions"><label class="receipt-camera packing-camera" title="Take packing photo 拍备货照"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 7h4l2-3h6l2 3h4v14H3z"/><circle cx="12" cy="13" r="3.5"/></svg><input class="packing-photo-input" type="file" id="pack-photo" accept="image/*" capture="environment" aria-label="Take packing photo 拍备货照"></label><span id="pack-preview"></span>'+(savedPhoto?'<span data-saved-pack-photo>'+savedPhoto+'</span>':'')+'</div>'+
     '<div id="pack-risk" hidden><p id="pack-risk-scope"><strong data-pack-risk-count></strong><span>On hold for Support</span><span>本商品暂停发货，等 Support 确认可发箱数</span></p><label>Reason 原因<select id="pack-capacity" aria-describedby="pack-risk-scope"><option value="">Select reason 选择原因</option><option value="CAPACITY">Container full 货柜装不下</option><option value="WAITING_STOCK">Waiting for stock 货还没到齐</option><option value="DAMAGED">Damaged stock 货物损坏</option><option value="EXPIRY">Expiry issue 有效期有问题</option><option value="REVIEW">Supervisor review 需要主管查看</option></select></label></div>':savedPhoto?'<div class="packing-photo-actions">'+savedPhoto+'</div>':'')+dimensionsPanel;
   let reportRisk=Boolean(failed?.noSpace||failed?.warning);
   const savedDates=(line.packedExpiryDates||[]).filter(date=>dates.includes(date));
   const sameDates=(left,right)=>left.length===right.length&&left.every(date=>right.includes(date));
   function readDraft(){
    const value=quantity.value,packed=Number(value);
    const valid=/^\d+$/.test(value)&&Number.isSafeInteger(packed)&&packed<=line.packingLimit;
    const expiryDates=[...dialog.querySelectorAll('[data-pack-expiry]:checked')].map(input=>input.value);
    const reason=reportRisk?choice.value:'';
    const qtyChanged=valid&&packed!==originalQty;
    const dateChanged=!sameDates(expiryDates,savedDates);
    const reasonChanged=Boolean(reason&&choice.selectedOptions[0].textContent!==line.packingWarning?.reason);
    const reusablePhoto=Boolean(evidence?.photo&&(correction||split&&packed===split.kept&&evidence.packed===packed&&sameDates(expiryDates,evidence.expiryDates||[])));
    const photoReady=packed===0||Boolean(draftPhoto)||reusablePhoto;
    const canReady=valid&&(correction?qtyChanged||dateChanged||Boolean(draftPhoto):packed>0&&(qtyChanged||Boolean(split)));
    return {packed,expiryDates,valid,reason,photoReady,canReady,canReport:valid&&Boolean(reason)&&(qtyChanged||reasonChanged),
     dirty:Boolean(failed||(!valid&&value!==String(originalQty))||qtyChanged||dateChanged||draftPhoto||reasonChanged)};
   }
   function save(warning=false){
    if(pending){
     if(!warning&&pending.uncertain)packingSaves.retry(pending);
     return;
    }
    if(!editable||readingPhoto)return;
    const draft=readDraft();
    if(warning?!draft.canReport:!draft.canReady)return;
    if(!warning&&needsDimensions&&!currentDimensions()&&!queuedDimensions()){
     const block=dialog.querySelector('.dd-carton-dimensions');
     if(block){
      block.open=true;
      const warning=block.querySelector('[data-dimensions-warning]');
      warning.textContent='Enter and save carton dimensions before marking this item Ready.';
      warning.hidden=false;
      const fields=[...block.querySelectorAll('[data-dimensions-field]')];
      (fields.find(field=>!validDimensionInput(field))||block.querySelector('[data-dimensions-save]')).focus();
     }
     return;
    }
    const {packed,expiryDates}=draft,reason=warning?draft.reason:'';
    if(packed>0&&dates.length&&!expiryDates.length){
     dialog.querySelector('#dd-error').textContent='Select the expiry date on the packed cartons. 请选择已备货品的有效期。';
     dialog.querySelector('[data-pack-expiry]')?.focus();
     return;
    }
    if(!draft.photoReady){dialog.querySelector('#dd-error').textContent='Take a packing photo first 请先拍备货照';return;}
    editing={action:'DESK_PACK'};fieldItem=null;
    const photo=packed>0?draftPhoto:null;
    queue(list,line,{packed,expiryDates,...(reason?{warning:reason}:{}),...(split&&!reason?{splitRevision:split.revision}:{}),...(correction?{editPacking:true}:{}),...(photo?{photos:[photo]}:{})},photo?photoPreview:'',!warning&&list.cartonDimensionsEnabled===true);
   }
   modal(list.customerName+' · Desk '+list.desk.number,body,()=>save());
   packingItem={listId:list.id,taskId:line.taskId,correction};
   dialog.classList.add('dd-packing-item');dialog.querySelector('#dd-confirm').disabled=!editable;
   dialog.querySelector('footer').insertAdjacentHTML('afterend','<div class="packing-history-footer">'+packingHistoryMarkup(line)+'</div>');
   const footer=dialog.querySelector('footer'),quantity=dialog.querySelector('#pack-qty');
   function validDimensionInput(field){return /^[0-9]{1,3}$/.test(field.value)&&Number(field.value)>=1;}
   const dimensionBlock=dialog.querySelector('.dd-carton-dimensions');
   if(dimensionBlock){
    const fields=[...dimensionBlock.querySelectorAll('[data-dimensions-field]')];
    const button=dimensionBlock.querySelector('[data-dimensions-save]');
    const feedback=dimensionBlock.querySelector('[data-dimensions-feedback]');
    const updateDimensions=()=>{
     const draft=queuedDimensions(),stored=currentDimensions(),failure=retainedDimensions();
     const values=stored||draft?.draft.dimensions||failure?.draft.dimensions;
     if(values)for(const field of fields)field.value=values[field.dataset.dimensionsField];
     for(const field of fields)field.readOnly=Boolean(draft||stored);
     button.hidden=Boolean(stored);
     button.textContent=draft?.uncertain?'Retry':draft?'Saving…':'Save';
     button.disabled=draft?!draft.uncertain:!fields.every(validDimensionInput);
     dimensionBlock.querySelector('summary').textContent=stored?'Dimensions sent for review':draft?'Saving dimensions…':'Missing CBM · Add carton size';
     feedback.textContent=stored?'Support can review these dimensions.':draft?.error||failure?.error||'';
     if(stored||draft)dimensionBlock.querySelector('[data-dimensions-warning]').hidden=true;
    };
    for(const field of fields){
     field.onfocus=()=>{if(!field.readOnly)field.value='';button.disabled=!fields.every(validDimensionInput);};
     field.oninput=()=>{button.disabled=!fields.every(validDimensionInput);};
    }
    button.onclick=()=>{
     const pending=queuedDimensions();
     if(pending?.uncertain){pending.uncertain=false;pending.confirming=false;updateDimensions();pump();return;}
     if(pending||currentDimensions()||!fields.every(validDimensionInput))return;
     const dimensions=Object.fromEntries(fields.map(field=>[field.dataset.dimensionsField,Number(field.value)]));
     if(document.body.classList.contains('wh-mobile')){
      const draft=readDraft();
      packingDrafts.set(key,{company:state.company,authorized:line.quantity,membershipVersion:line.membershipVersion||'',preview:photoPreview,
       draft:{packed:quantity.value,expiryDates:draft.expiryDates,...(draftPhoto?{photos:[draftPhoto]}:{}),...(draft.reason?{warning:draft.reason}:{})}});
     }
     editing={action:dimensionsAction};
     queue(list,line,{dimensions});
    };
    packingItem.syncDimensions=updateDimensions;
    updateDimensions();
   }
   if(editable){
    footer.querySelector('[data-dd-close]').outerHTML='<button type="button" class="dd-action" id="pack-report" aria-controls="pack-risk" aria-expanded="false">At Risk 可能无法发货</button>';
    footer.insertAdjacentHTML('afterend','<div class="packing-draft-actions" hidden><button type="button" data-pack-discard>Discard 放弃修改</button></div>');
    dialog.querySelector('[data-pack-discard]').onclick=()=>{
     packingSaves.discard(failure);state.failed.delete(key);packingDrafts.delete(key);
     openPackingItem(list,line);
    };
   }
   const confirmButton=dialog.querySelector('#dd-confirm');
   if(!editable){
    if(pending?.uncertain){
     confirmButton.insertAdjacentHTML('beforebegin','<button type="button" data-pack-pending-retry>'
      +(pending.phase==='EVIDENCE'?'Retry photo 重传照片':'Retry same save 重试本次保存')+'</button>');
     dialog.querySelector('[data-pack-pending-retry]').onclick=()=>packingSaves.retry(pending);
    }else if(confirmed&&canEdit&&!pending){
     confirmButton.insertAdjacentHTML('beforebegin','<button type="button" data-pack-edit>Edit packing 修改备货</button>');
     dialog.querySelector('[data-pack-edit]').onclick=()=>openPackingItem(list,line,true);
    }
    confirmButton.remove();
   }
   const photoControl=dialog.querySelector('#pack-photo'),preview=dialog.querySelector('#pack-preview');
   const risk=dialog.querySelector('#pack-risk'),choice=dialog.querySelector('#pack-capacity'),report=dialog.querySelector('#pack-report');
   const riskCount=dialog.querySelector('[data-pack-risk-count]');
   const draftActions=dialog.querySelector('.packing-draft-actions');
   const feedback=dialog.querySelector('#dd-error');
   if(pending){
    feedback.textContent=pending.uncertain?pending.error:pending.phase==='EVIDENCE'?'Qty and expiry saved. Photo pending. 数量和有效期已记录，等待照片。':'Packing save pending. 备货保存待确认。';
   }else if(failure)feedback.textContent=failure.error;
   function packingActionLabel(button,english,translated){
    if(button.firstChild?.textContent===english&&button.lastElementChild?.textContent===translated)return;
    const secondary=document.createElement('span');
    secondary.textContent=translated;
    button.replaceChildren(english,secondary);
   }
   function updateDraft(){
    quantity.toggleAttribute('data-packing-empty',quantity.value===''||Number(quantity.value)===0);
    if(!editable)return;
    if(pending){
     quantity.disabled=true;
     dialog.querySelector('fieldset').disabled=true;
     photoControl.disabled=true;
     confirmButton.disabled=!pending.uncertain;
     report.disabled=true;
     draftActions.hidden=true;
     if(choice)choice.disabled=true;
     packingActionLabel(confirmButton,pending.uncertain?(pending.phase==='EVIDENCE'?'Retry photo':'Retry same save'):'Pending…',pending.uncertain?(pending.phase==='EVIDENCE'?'重传照片':'重试本次保存'):'等待确认');
     return;
    }
    const draft=readDraft();
    photoControl.disabled=readingPhoto||Boolean(draftPhoto)||!draft.valid||draft.packed===0;
    confirmButton.disabled=readingPhoto||!draft.canReady||!needsDimensions&&!draft.photoReady;
    const packingQty=draft.valid?draft.packed:originalQty;
    if(correction)packingActionLabel(confirmButton,'Save changes','保存修改');
    else if(!list.cartonDimensionsEnabled&&!split&&packingQty<needed)packingActionLabel(confirmButton,'Save packing','保存备货');
    else packingActionLabel(confirmButton,'Ready','确定可发货');
    report.disabled=readingPhoto||Boolean(draft.reason&&(!draft.canReport||!draft.photoReady));
    report.setAttribute('aria-expanded',String(reportRisk));
    if(draft.reason)packingActionLabel(report,'Save & notify','保存并通知');
    else packingActionLabel(report,'At Risk','可能无法发货');
    risk.hidden=!reportRisk;
    if(reportRisk)riskCount.textContent='Needed '+number(needed)+' · Packed '+number(draft.valid?draft.packed:NaN)+' CTN';
    draftActions.hidden=!draft.dirty;
   }
   const viewer=document.getElementById('receiptPhotoViewer');
   function enlarge(url){
    document.getElementById('receiptPhotoTitle').textContent=line.name;
    document.getElementById('receiptPhotoImage').src=url;
    viewer.showModal();
   }
   function renderPhoto(){
    if(!preview)return;
    preview.innerHTML=draftPhoto?'<span class="packing-draft-photo"><button type="button" class="packing-photo-preview" aria-label="Enlarge packing photo 放大备货照"><img alt="Packing photo" src="'+esc(photoPreview)+'"></button>'+
     (!pending?'<button type="button" data-pack-remove-photo aria-label="Remove packing photo 移除备货照">×</button>':'')+'</span>':'';
    if(draftPhoto){
     preview.querySelector('.packing-photo-preview').onclick=()=>enlarge('data:'+draftPhoto.mimeType+';base64,'+draftPhoto.base64);
     const remove=preview.querySelector('[data-pack-remove-photo]');
     if(remove)remove.onclick=()=>{
      draftPhoto=null;photoPreview='';photoControl.value='';
      if(failure){delete failure.draft.photos;failure.preview='';failure.packet=null;failure.error='';}
      feedback.textContent='';
      renderPhoto();updateDraft();
      if(!photoControl.disabled)photoControl.focus();
     };
    }
    const saved=dialog.querySelector('[data-saved-pack-photo]');
    if(saved)saved.hidden=Boolean(draftPhoto);
   }
   renderPhoto();
   dialog.querySelectorAll('[data-pack-photo-id]').forEach(button=>{
    const id=button.dataset.packPhotoId;
    const img=button.querySelector('img');
    const cached=previews.get(id);
    if(cached?.thumb)img.src=cached.thumb;
    button.onclick=()=>enlarge(cached?.large||'https://drive.google.com/thumbnail?id='+encodeURIComponent(id)+'&sz=w1600');
    img.onerror=()=>{button.textContent='Open photo 查看照片';};
   });
   dialog.querySelectorAll('[data-pack-wix-photo-id]').forEach(button=>{
    button.onclick=async()=>{
     const company=state.company,fileId=button.dataset.packWixPhotoId;
     button.disabled=true;button.textContent='Opening… 正在打开…';
     try{
      const result=await sender('PACKING_WAREHOUSE_STATUS_REQUEST',company,{
       action:'VIEW_PACKING_PHOTO',listId:list.id,taskId:line.taskId,fileId
      });
      if(result?.ok!==true||result.company!==company||result.id!==list.id||
       result.taskId!==line.taskId||result.fileId!==fileId)throw Error('Packing photo is unavailable.');
      const url=new URL(result.url);
      if(url.protocol!=='https:'||url.hostname!=='download-files.wixmp.com'||url.username||url.password||url.port)
       throw Error('Packing photo address could not be verified.');
      if(button.isConnected&&state.company===company&&dialog.open)enlarge(url.href);
     }catch(error){if(button.isConnected)feedback.textContent=error.message;}
     finally{button.disabled=false;button.textContent='View photo 查看照片';}
    };
   });
   if(photoControl)photoControl.onchange=async()=>{
    const file=photoControl.files[0];
    if(!file||draftPhoto||photoControl.disabled||readingPhoto)return;
    photoControl.value='';
    readingPhoto=true;
    updateDraft();
    const error=dialog.querySelector('#dd-error');
    error.textContent='Preparing photo 正在处理照片…';
    let timer;
    try{
     const {preview,...photo}=await Promise.race([window.warehouseWorkroom.preparePhoto(file,{preview:true}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Photo processing timed out. 照片处理超时')),20000);})]);
     if(!dialog.open||!photoControl.isConnected)return;
     draftPhoto=photo;photoPreview=preview;renderPhoto();error.textContent='';
    }catch(failure){if(photoControl.isConnected)error.textContent=failure.message;}
    finally{clearTimeout(timer);readingPhoto=false;if(photoControl.isConnected)updateDraft();}
   };
   if(editable){
    selectCartonsOnFocus(quantity);
    confirmButton.classList.toggle('dd-split-confirm',Boolean(split?.transfers?.length));
    report.onclick=()=>{
     if(reportRisk&&choice.value){save(true);return;}
     reportRisk=!reportRisk;
     updateDraft();
     dialog.querySelector('#dd-error').textContent='';
     if(reportRisk)choice.focus();
    };
    if(reportRisk)choice.value=failed.warning||'CAPACITY';
   }
   updateDraft();
   const panel=dialog.querySelector('.dd-modal-body');
   panel.insertAdjacentHTML('beforeend','<div class="dd-field-discard" hidden><p>Discard changes? 放弃未保存的修改？</p><button type="button" data-keep>Keep editing 继续编辑</button><button type="button" data-discard>Discard 放弃</button></div>');
   const prompt=panel.querySelector('.dd-field-discard');
   panel.oninput=()=>{updateDraft();prompt.hidden=true;};
   function leave(next){
    if(pending||!editable||!readDraft().dirty){next();return;}
    prompt.hidden=false;
    prompt.querySelector('[data-keep]').onclick=()=>{prompt.hidden=true;dialog.querySelector('#pack-qty').focus();};
    prompt.querySelector('[data-discard]').onclick=next;
    prompt.querySelector('[data-keep]').focus();
   }
   const close=()=>{
    if(readingPhoto)return;
    leave(()=>{
     dialog.close();
     if(busy()||!activePage()||state.history||loadingPage()||list.company!==state.company||list.id!==state.selected)return;
     const selected=state.lists.find(row=>row.id===list.id);
     const order=selected&&productOrders.get(sortKey(selected));
     // The sort result may have arrived while painting was paused for the open dialog.
     if(!order||order.pending||!state.container.querySelector('.dd-sort-status [role="status"]'))return;
     render();
     state.container.querySelector('[data-dd-item="'+CSS.escape(line.taskId)+'"]')?.focus({preventScroll:true});
    });
   };
   dialog.querySelectorAll('[data-dd-close]').forEach(button=>button.onclick=close);
   dialog.oncancel=event=>{event.preventDefault();close();};
   dialog.querySelectorAll('[data-pack-step]').forEach(button=>button.onclick=()=>leave(()=>openPackingItem(list,list.lines[index+Number(button.dataset.packStep)])));
   if(editRequested&&editable){
    quantity.focus();
    quantity.select();
   }
  }
  function openFieldItem(list,taskId,justSaved=false){
   if(list.packingWorkflow===2){const line=list.lines.find(row=>row.taskId===taskId);if(line)openPackingItem(list,line);return;}
   const index=list.lines.findIndex(line=>line.taskId===taskId);
   if(index<0)return;
   const line=list.lines[index],maximum=line.resolution?.maximum??line.quantity,available=Math.min(maximum,line.loaded+line.readyQuantity);
   const [statusLabel,tone,status]=fieldStatus(list,line),pending=pendingFor(list.id,taskId),failed=state.failed.get(list.id+'|'+taskId);
   const readOnly=fieldDeskStatus(list).waiting;
   const editable=!readOnly&&!state.history&&!list.awaitingDeskArchive&&!list.batchComplete&&list.currentAuthorization!==false;
   const loadable=editable&&!state.readyUnavailable&&canLoadLine(line)&&!pending&&!justSaved;
   const hasSaved=Boolean(line.loadedConfirmedAt)&&!loadable;
   const waiting=status==='AWAITING_ALLOCATION';
   const waitingMessage=line.readiness?.needsSupportDecision===true
    ?'Support must confirm the remaining cartons before loading.':'This item is waiting for allocation.';
   fieldItem={listId:list.id,taskId};
   editing=loadable?{listId:list.id,taskId,action:'DESK_LOAD'}:null;
   const navigation=(id,name,target)=>'<button type="button" class="dd-field-arrow dd-field-'+id+'" data-dd-direction="'+id+'" aria-label="'+name+'" '+(target?'':'disabled')+'></button>';
   const expiry=editable?'<button type="button" class="dd-field-expiry" data-dd-field-expiry '+(state.queue.length?'disabled':'')+'>'
    +esc(line.expiryDate?expiryDay(line.expiryDate):'Edit expiry')+'</button>':expiryDay(line.expiryDate);
   const photos=(line.photos||[]).map(photo=>'<a href="https://drive.google.com/file/d/'+encodeURIComponent(photo.fileId)+'/view" target="_blank" rel="noopener">'+esc(photo.name||'View photo')+'</a>').join('');
   const saving=pending?.uncertain?'Retry same save':pending?'Saving…':hasSaved?'Saved':'';
   const entry=!readOnly&&(loadable||saving)?'<label for="dd-loaded-input" class="dd-field-qty-label">Total Loaded 累计实装</label><div class="dd-field-quantity">'
     +'<div class="dd-field-number"><input type="number" id="dd-loaded-input" inputmode="numeric" placeholder=" " min="'+line.loaded+'" max="'+available+'" step="1" value="'+esc(loadable&&failed?.action==='DESK_LOAD'?failed.draft.loaded:pending?.draft?.loaded??(hasSaved?line.loaded:''))+'" '+(loadable?'':'disabled')+'><small>CTN</small></div>'
     +'<button type="button" class="dd-field-save'+(hasSaved&&!pending?' dd-field-saved':'')+'" data-dd-field-save '+(pending?.uncertain?'': 'disabled')+'>'+esc(saving||'Save')+'</button></div>'
     +(loadable?loadReasons(failed?.action==='DESK_LOAD'?failed.draft:null,line,true):''):'';
   dialog.classList.add('dd-field-dialog');
   dialog.setAttribute('aria-label',line.name||'Delivery item');
   dialog.innerHTML='<header><div><strong>'+esc(list.customerName)+'</strong><span>Desk '+esc(list.desk.number)+'</span>'+etdMarkup(list)+'</div><button type="button" class="dd-field-close" data-dd-field-close aria-label="Back to items">×</button></header>'
    +'<div class="dd-field-item"><header class="dd-field-index"><b>Item '+(index+1)+' of '+list.lines.length+'</b><small data-tone="'+tone+'">'+esc(statusLabel)+'</small></header>'
    +'<div class="dd-field-image-nav">'+navigation('previous','Previous item',list.lines[index-1])+'<div class="dd-field-image">'+image(line)+'</div>'+navigation('next','Next item',list.lines[index+1])+'</div>'
    +'<div class="dd-field-item-name"><strong>'+esc(line.name)+'</strong>'+(line.packing?' <span>'+esc(line.packing)+'</span>':'')+'</div><div class="dd-field-barcode">'+esc(line.barcode)+'</div>'
    +'<dl class="dd-field-stats"><div><dt>Target 应装</dt><dd>'+number(waiting?null:maximum)+'</dd></div><div><dt>Loaded 已装</dt><dd>'+number(line.loaded)+'</dd></div><div><dt>Remaining 待装</dt><dd>'+number(waiting?null:Math.max(0,maximum-line.loaded))+'</dd></div></dl>'
    +(waiting?'<p class="dd-field-wait">'+waitingMessage+'</p>':'')
    +'<dl class="dd-field-extra"><div><dt>Expiry 有效日期</dt><dd>'+expiry+'</dd></div><div><dt>CBM / CTN 每箱体积</dt><dd>'+cbmMarkup(line.cbm)+'</dd></div></dl>'
    +(!state.history&&!hasCbm(line.cbm)?'<p class="dd-field-cbm-note"><strong>CBM missing.</strong> Measure carton L × W × H (cm) and send to the Pointbase administrator.</p>':'')
    +openingPickMarkup(line)+(photos?'<details class="dd-saved-photos"><summary>Line photos</summary>'+photos+'</details>':'')
    +entry+'<p id="dd-error" role="alert">'+esc(failed?.error||pending?.error||'')+'</p>'
    +'<div class="dd-field-discard" hidden><p>Save or discard your changes before leaving this item.</p><button type="button" data-dd-keep>Keep editing</button><button type="button" data-dd-discard>Discard changes</button></div></div>';
   if(!dialog.open)dialog.showModal();
   dialog.scrollTop=0;
   const input=dialog.querySelector('#dd-loaded-input'),save=dialog.querySelector('[data-dd-field-save]');
   let dirty=Boolean(loadable&&failed?.action==='DESK_LOAD');
   const discard=dialog.querySelector('.dd-field-discard');
   function leave(next){
    if(!dirty){next();return;}
    discard.hidden=false;
    discard.querySelector('[data-dd-keep]').onclick=()=>{discard.hidden=true;input.focus();};
    discard.querySelector('[data-dd-discard]').onclick=next;
    discard.querySelector('[data-dd-keep]').scrollIntoView({block:'nearest'});
    discard.querySelector('[data-dd-keep]').focus();
   }
   const close=()=>leave(()=>{fieldItem=null;editing=null;dialog.close();focusDeliveryControl('ddItem',taskId);refresh();});
   dialog.oncancel=event=>{event.preventDefault();close();};
   dialog.querySelector('[data-dd-field-close]').onclick=close;
   dialog.querySelector('[data-dd-direction="previous"]').onclick=()=>leave(()=>openFieldItem(list,list.lines[index-1].taskId));
   dialog.querySelector('[data-dd-direction="next"]').onclick=()=>leave(()=>openFieldItem(list,list.lines[index+1].taskId));
   const expiryButton=dialog.querySelector('[data-dd-field-expiry]');
   if(expiryButton)expiryButton.onclick=()=>leave(()=>openExpiry(list,line,()=>openFieldItem(list,taskId)));
   if(loadable){
    const reasons=dialog.querySelector('.dd-reasons');
    const update=()=>{save.disabled=!input.value.trim();reasons.hidden=!input.value.trim()||Number(input.value)===maximum;};
    input.oninput=()=>{dirty=true;discard.hidden=true;update();};
    reasons.onchange=()=>{dirty=true;};
    save.onclick=()=>submitLoad(list,line,maximum,available);
    update();
   }else if(save&&pending?.uncertain&&state.queue[0]===pending){
    save.onclick=()=>{pending.uncertain=false;openFieldItem(list,taskId);pump();};
   }
   dialog.querySelector('[data-dd-field-close]').focus({preventScroll:true});
  }
  function open(list,line){
   if(state.history||!list||!line||list.awaitingDeskArchive||list.batchComplete||list.currentAuthorization===false||state.readyUnavailable||!canLoadLine(line)||pendingFor(list.id,line.taskId))return;
   const retained=state.failed.get(list.id+'|'+line.taskId)?.draft;editing={listId:list.id,taskId:line.taskId,action:'DESK_LOAD'};const maximum=line.resolution?.maximum??line.quantity;
   const available=Math.min(maximum,line.loaded+line.readyQuantity);
   modal('Loaded Qty 实装数量','<strong>'+esc(line.name)+'</strong>'+openingPickMarkup(line)+'<p class="dd-allocation-hint">Alloc '+number(maximum)+' CTN'+(available<maximum?' · Available '+number(available):'')+'</p><label>Loaded<input type="number" id="dd-loaded-input" min="'+line.loaded+'" max="'+available+'" step="1" value="'+(retained?.loaded??available)+'"></label>'+loadReasons(retained,line),()=>submitLoad(list,line,maximum,available));
   const input=dialog.querySelector('#dd-loaded-input');input.oninput=()=>dialog.querySelector('.dd-reasons').hidden=Number(input.value)===maximum;input.oninput();input.select();
  }
  function expiryInputDate(value){
   const match=/^(\d{2})\/(\d{2})\/(\d{2})$/.exec(value);
   return match?'20'+match[3]+'-'+match[2]+'-'+match[1]:'';
  }
  function openExpiry(list,line,returnToItem){
   if(state.history||list?.awaitingDeskArchive||!line||state.queue.length)return;editing={listId:list.id,taskId:line.taskId,action:'DESK_EXPIRY'};
   const draftExpiry=state.failed.get(list.id+'|'+line.taskId)?.draft.expiryDate||line.expiryDate;
   modal('Expiry 有效日期','<label class="dd-expiry-entry">DD / MM / YY<input id="dd-expiry-input" inputmode="numeric" maxlength="8" placeholder="DD/MM/YY" value="'+(draftExpiry?draftExpiry.slice(8)+'/'+draftExpiry.slice(5,7)+'/'+draftExpiry.slice(2,4):'')+'"></label>',()=>{
    const iso=expiryInputDate(dialog.querySelector('#dd-expiry-input').value);
    if(iso===(line.expiryDate||''))return;
    if(!iso||!Number.isFinite(Date.parse(iso))||new Date(iso).toISOString().slice(0,10)!==iso){dialog.querySelector('#dd-error').textContent='Enter a valid DD/MM/YY date.';return;}queue(list,line,{expiryDate:iso});
   },returnToItem);
   const input=dialog.querySelector('#dd-expiry-input'),button=dialog.querySelector('#dd-confirm');
   const update=()=>{const iso=expiryInputDate(input.value);button.disabled=!iso||iso===line.expiryDate||!Number.isFinite(Date.parse(iso))||new Date(iso).toISOString().slice(0,10)!==iso;};
   input.oninput=event=>{const value=event.target.value.replace(/\D/g,'').slice(0,6);event.target.value=value.slice(0,2)+(value.length>2?'/'+value.slice(2,4):'')+(value.length>4?'/'+value.slice(4):'');update();};
   update();input.focus();
  }
  function openPhoto(id){
   const ids=Array.from(state.container.querySelectorAll('[data-dd-preview]'),button=>button.dataset.ddPreview);
   let index=ids.indexOf(id);
   if(index<0)return;
   const arrow=(name,side,path)=>ids.length<2?'':'<button type="button" aria-label="'+name+' photo" data-dd-step="'+side+'" style="position:absolute;'+side+':6px;top:50%;transform:translateY(-50%);display:grid;place-items:center;width:44px;height:44px;padding:0;border:1px solid #ffffff80;border-radius:50%;background:rgba(13,40,66,.74);color:white"><svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24"><path d="'+path+'" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';
   dialog.oncancel=null;dialog.classList.remove('dd-field-dialog');
   dialog.setAttribute('aria-label','Container photo');
   dialog.innerHTML='<header><strong>Container photo 整柜照片</strong><span data-dd-position aria-live="polite" style="margin-left:auto;white-space:nowrap;font-size:14px;font-weight:600"></span><button type="button" data-dd-close aria-label="Close photo">×</button></header>'+
    '<div style="background:#142d44;text-align:center;position:relative;min-height:64px;display:grid;place-items:center"><img class="dd-photo-full" style="max-height:66dvh;max-width:100%;width:auto;height:auto;object-fit:contain;pointer-events:auto;-webkit-touch-callout:default;user-select:auto;-webkit-user-select:auto" alt="Container photo">'+arrow('Previous','left','M15 5l-7 7 7 7')+arrow('Next','right','M9 5l7 7-7 7')+'</div>'+
    '<footer style="display:flex;flex-wrap:wrap;align-items:center;gap:10px"><span role="status">Loading…</span><a hidden download style="background:#2563eb;color:white;padding:10px;border-radius:6px">Download 保存图片</a></footer>';
   const position=dialog.querySelector('[data-dd-position]'),prev=dialog.querySelector('[data-dd-step="left"]'),next=dialog.querySelector('[data-dd-step="right"]');
   const note=dialog.querySelector('[role=status]'),save=dialog.querySelector('[download]');
   dialog.querySelector('[data-dd-close]').onclick=()=>dialog.close();
   function show(i){
    if(i<0||i>=ids.length)return;
    index=i;
    const file=ids[i],local=containerImages.get(file);
    const source=local?.large||'https://drive.google.com/thumbnail?id='+encodeURIComponent(file)+'&sz=w1600';
    position.textContent=(i+1)+' / '+ids.length;
    if(prev&&next){
     prev.disabled=i===0;next.disabled=i===ids.length-1;
     for(const button of [prev,next])button.style.opacity=button.disabled?'.35':'1';
    }
    save.hidden=true;save.removeAttribute('href');note.textContent='Loading…';
    const old=dialog.querySelector('img.dd-photo-full'),img=old.cloneNode(false);
    img.removeAttribute('src');img.alt='Container photo '+(i+1);old.replaceWith(img);
    img.onerror=()=>{if(img.isConnected)note.textContent='Photo unavailable. Check access. 照片暂时无法读取。';};
    img.onload=()=>{
     if(!img.isConnected)return;
     note.textContent='Touch and hold to save 长按保存';
     if(local){save.download='Container-'+file+'.jpg';save.href=source;save.hidden=false;}
    };
    img.src=source;
   }
   if(prev&&next){
    prev.onclick=()=>show(index-1);next.onclick=()=>show(index+1);
    const keys=event=>{
     if(!dialog.open||!position.isConnected||event.altKey||event.ctrlKey||event.metaKey||!['ArrowLeft','ArrowRight'].includes(event.key))return;
     event.preventDefault();show(index+(event.key==='ArrowLeft'?-1:1));
    };
    document.addEventListener('keydown',keys);
    dialog.addEventListener('close',()=>document.removeEventListener('keydown',keys),{once:true});
   }
   show(index);
   if(!dialog.open)dialog.showModal();
  }

  function queue(list,line,draft,preview,closeOnStart=false){
   const action=editing.action;
   if(action==='DESK_PACK'){
    editing=null;packingItem=null;fieldItem=null;dialog.close();
    const key=list.id+'|'+line.taskId;
    state.failed.delete(key);
    packingSaves.add({company:state.company,requestId:crypto.randomUUID(),listId:list.id,taskId:line.taskId,
     customerId:list.customerId,authorized:line.quantity,membershipVersion:line.membershipVersion||'',
     basis:packingBasis(line),draft,preview});
    return;
   }
   const isDimensions=action===dimensionsAction;
   state.generation++;state.reading=false;
   state.failed.delete(isDimensions?dimensionKey(list.id,line.taskId):list.id+'|'+line.taskId);
   const command={listId:list.id,taskId:line.taskId,authorized:line.quantity,membershipVersion:line.membershipVersion||'',...(action==='DESK_PACK'||isDimensions?{expectedRevision:state.lists.find(row=>row.id===list.id)?.revision||list.revision}:{}),action,requestId:crypto.randomUUID(),draft,preview,packet:null,uncertain:false};
   state.queue.push(command);editing=null;
   if(document.body.classList.contains('wh-mobile')){packingItem=null;fieldItem=null;dialog.close();}
   else if(isDimensions)packingItem?.syncDimensions?.();
   else if(closeOnStart){packingItem=null;dialog.close();}
   else if(action==='DESK_PACK')updatePackingItem(command);
   else if(fieldItem)updateFieldItem(command);else dialog.close();
   state.notice='Saving… You can continue with another item. 正在保存，可继续其他产品。';render();pump();
  }
  function containerPhotoProgress(list,locked){
   const selection=photoSelections.get(list.id);
   if(!selection)return '';
   const {confirmed,total,failed,working}=selection;
   const disabled=preparing||state.queue.length?'disabled':'';
   const progress='<p data-container-progress class="dd-notice" role="status">Uploaded '+confirmed+' / '+total+' photos · 已上传 '+confirmed+' / '+total+(working?' · '+esc(working):'')+'</p>';
   const skipped=selection.skipped?' · '+selection.skipped+' already saved or selected 已跳过重复照片':'';
   return progress.replace('</p>',skipped+'</p>')+[...failed].map(([index,{name,error}])=>'<div class="dd-save-warning"><span><strong>Photo '+index+' · '+esc(name)+'</strong><br>'+esc(error)+'</span>'+
    (locked?'':'<label class="dd-photo-add dd-operation-pending">Replace photo 换照片<input type="file" aria-label="Replace photo '+index+'" data-dd-photo-replace="'+index+'" accept="image/jpeg,image/png,image/webp" '+disabled+'></label>')+'</div>').join('');
  }
  async function addPhotos(list,files,replacement){
   if(!files.length||preparing||state.queue.length||state.history||list.awaitingDeskArchive||list.batchComplete||list.currentAuthorization===false)return;
   const existing=photoSelections.get(list.id);
   if(replacement&&!existing?.failed.has(replacement))return;
   const selection=existing?.failed.size?existing:{total:0,confirmed:0,failed:new Map(),working:''};
   const remaining=Math.max(0,100-(list.photos?.length||0)-(replacement?0:selection.failed.size));
   if(files.length>100||remaining<1||replacement&&files.length!==1){state.notice='Up to 100 photos per Desk. Available slots: '+remaining;render();return;}
   const known=new Set((list.photos||[]).map(p=>p.sha256));
   let slots=remaining;
   const items=files.map((file,index)=>({index:replacement||selection.total+index+1,file,name:file.name||'Image'}));
   if(replacement)selection.failed.delete(replacement);
   else selection.total+=items.length;
   photoSelections.set(list.id,selection);
   preparing=true;state.generation++;state.reading=false;state.notice='';
   try{
    let batch=[];
    for(const [position,item] of items.entries()){
     selection.working='Preparing photo '+item.index+' 正在处理照片';
     const progress=state.container.querySelector('[data-container-progress]');
     if(progress)progress.textContent='Uploaded '+selection.confirmed+' / '+selection.total+' · '+selection.working;
     else render();
     let timeout;
     try{
      const {preview,legacyHash,...photo}=await Promise.race([
       window.warehouseWorkroom.preparePhoto(item.file,{container:true,preview:true}),
       new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Photo preparation timed out. Choose a replacement. 照片处理超时，请更换照片。')),20000);})
      ]);
      if(known.has(photo.sha256)||legacyHash&&known.has(legacyHash)){
       selection.skipped=(selection.skipped||0)+1;
      }else if(slots>0){
       known.add(photo.sha256);slots--;
       batch.push({index:item.index,name:item.name,photo,preview});
      }else selection.full=(selection.full||0)+1;
     }catch(error){
      selection.failed.set(item.index,{name:item.name,error:error.message});
     }finally{clearTimeout(timeout);item.file=null;files[position]=null;}
     if(batch.length===3||batch.length&&position===items.length-1){
      selection.working='Uploading… 正在上传';
      await new Promise(resolve=>{
       state.queue.push({listId:list.id,action:'DESK_PHOTOS',requestId:crypto.randomUUID(),draft:{photos:batch.map(item=>item.photo)},photoUpload:{selection,batch,resolve},packet:null,uncertain:false});
       render();pump();
      });
      batch=[];
     }
    }
   }finally{
    selection.working=selection.full?selection.full+' not uploaded · Desk limit 100 已达上限':'';
    preparing=false;render();pump();
   }
  }
  function finishPhotoUpload(command,error){
   const {selection,batch,resolve}=command.photoUpload;
   if(error)for(const {index,name} of batch)selection.failed.set(index,{name,error});
   else selection.confirmed+=batch.length;
   resolve();
  }
  function checksOriginalDeliveryOnly(command){
   return command.dispatched&&(command.action==='DESK_LOAD'||command.action==='DESK_EXPIRY');
  }
  async function readDeliveryReceipt(command,error){
   if(error.retryable===false)throw error;
   // DESK_PACK can repeat the exact packet against the durable photo and quantity receipts.
   const packing=command.action==='DESK_PACK';
   const delays=packing?[0,5000,15000,45000,240000]:[0,5000,15000,45000];
   for(const delay of delays){
    if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
    if(state.queue[0]!==command||document.hidden||navigator.onLine===false)break;
    try{
     const receipt=await sender('PACKING_WAREHOUSE_STATUS_REQUEST',state.company,{saveRequestId:command.requestId,listId:command.listId});
     if(receipt?.ok===true&&receipt.company===state.company&&receipt.requestId===command.requestId&&receipt.id===command.listId)return receipt;
    }catch(_){}
    if(command.photoUpload&&(delay===5000||delay===45000)&&!document.hidden&&navigator.onLine!==false&&state.queue[0]===command){
     try{return await sender('PACKING_SAVE_REQUEST',state.company,command.packet,command.requestId);}
     catch(retryError){if(retryError.retryable===false)throw retryError;error=retryError;}
    }
    if(packing&&(delay===5000||delay===240000)){
     try{return await sender('PACKING_SAVE_REQUEST',state.company,command.packet,command.requestId);}
     catch(retryError){if(retryError.retryable===false)throw retryError;error=retryError;}
    }
   }
   throw error;
  }
  async function pump(){
   if(state.running||!state.queue.length||state.queue[0].uncertain)return;
   const command=state.queue[0],list=state.lists.find(row=>row.id===command.listId),line=list?.lines.find(row=>row.taskId===command.taskId);state.running=true;
   try{
    if(command.photoUpload&&!command.packet&&(!list||list.awaitingDeskArchive||list.batchComplete||list.currentAuthorization===false)){
     const error=Error('Desk uploads are no longer available. 此任务已无法上载照片。');
     error.retryable=false;
     throw error;
    }
    if(!command.packet){if(!list||(command.expectedRevision&&command.expectedRevision!==list.revision)||!['DESK_PHOTOS','DESK_BATCH_LOAD'].includes(command.action)&&(!line||line.quantity!==command.authorized||(line.membershipVersion||'')!==command.membershipVersion)){const error=Error('Authorized task changed. Refresh and confirm again.');error.retryable=false;throw error;}command.packet={action:command.action,id:list.id,revision:list.revision,...(command.taskId?{taskId:command.taskId,...(command.membershipVersion?{membershipVersion:command.membershipVersion}:{})}:{}),...(command.action==='DESK_LOAD'?{resolutionRevision:line.resolution?.revision||''}:{}),...command.draft};}
    let result;
    if(checksOriginalDeliveryOnly(command)){
     result=await readDeliveryReceipt(command,Error('Save is unconfirmed. Check original Ref '+command.requestId+'. Your input is retained.'));
    }else{
     command.dispatched=true;
     try{result=await sender('PACKING_SAVE_REQUEST',state.company,command.packet,command.requestId);}
     catch(error){if(error.retryable!==false){command.confirming=true;state.notice='Confirming the original save. Your input is retained. 正在确认原保存，已保留输入。';render();updatePackingItem(command);}result=await readDeliveryReceipt(command,error);}
    }
    const saved=result.list;
    if(command.action===dimensionsAction){
     const record=saved?.lines.find(row=>row.taskId===command.taskId)?.cartonDimensions;
     if(record?.status!=='PENDING'||!dimensionSides.every(([side])=>record[side]===command.draft.dimensions[side]))throw Error('Carton dimensions save is unconfirmed. Retry the same save.');
    }
    if(command.action==='DESK_PACK'){
     const stored=saved?.lines.find(row=>row.taskId===command.taskId),draft=command.draft;
     const expectedDates=draft.packed?draft.expiryDates:[];
     const photo=stored?.packingHistory?.at(-1)?.photo;
     if(stored?.packed!==draft.packed||draft.splitRevision&&stored.packingSplitConfirmed!==draft.splitRevision||!stored.packingDate||JSON.stringify(stored.packedExpiryDates)!==JSON.stringify(expectedDates)||draft.photos?.[0]&&photo?.sha256!==draft.photos[0].sha256)throw Error('Packing receipt is unconfirmed. Retry the same save.');
     if(photo&&command.preview)previews.set(photo.fileId,{thumb:command.preview,large:'data:'+draft.photos[0].mimeType+';base64,'+draft.photos[0].base64});
    }
    if(command.action==='DESK_BATCH_LOAD'){
     const check=command.draft.confirmLoading;
     const diffs=command.draft.loadDifferences||[];
     if(check?!saved?.lines.some(line=>line.taskId===check.taskId&&line.containerCheck?.actual===check.actual&&line.containerCheck?.revision===saved.revision):diffs.length?!diffs.every(diff=>saved?.lines.some(line=>line.taskId===diff.taskId&&line.containerCheck?.actual===diff.actual&&line.containerCheck?.revision===saved.revision)):!saved?.batchLoadedAt)throw Error('Container check is unconfirmed. Retry the same save.');
    }
    if(!saved?.desk||result.company!==state.company||saved.company!==state.company||saved.id!==command.listId||result.id!==command.listId||result.requestId!==command.requestId||command.action==='DESK_LOAD'&&saved.lines.find(row=>row.taskId===command.taskId)?.loaded!==command.draft.loaded||command.action==='DESK_EXPIRY'&&saved.lines.find(row=>row.taskId===command.taskId)?.expiryDate!==command.draft.expiryDate||command.action==='DESK_PHOTOS'&&command.draft.photos.some(photo=>!saved.photos?.some(item=>item.sha256===photo.sha256)))throw Error('Delivery receipt is unconfirmed. Retry the same save.');
    if(command.photoUpload)for(const {photo,preview} of command.photoUpload.batch){
     const item=saved.photos.find(row=>row.sha256===photo.sha256);
     if(containerImages.has(item.fileId))continue;
     const bytes=Uint8Array.from(atob(photo.base64),c=>c.charCodeAt(0));
     containerImages.set(item.fileId,{thumb:preview,large:URL.createObjectURL(new Blob([bytes],{type:photo.mimeType}))});
    }
    if(command.action==='DESK_PACK')packingDrafts.delete(command.listId+'|'+command.taskId);
    state.lists=state.lists.map(row=>row.id===saved.id?{...saved,lines:row.lines.map(previous=>{const line=saved.lines.find(item=>item.taskId===previous.taskId)||previous;const loadedNow=command.action==='DESK_LOAD'&&line.taskId===command.taskId;const remaining=Math.max(0,(line.requestedQuantity??line.quantity)-(line.resolution?.removed||0)-line.loaded);const readiness=loadedNow?{state:remaining?'REVIEW':line.loaded>0?'LOADED':'CLOSED',remaining,ready:false}:previous.readiness;return {...previous,...line,readiness,readyQuantity:Math.max(0,(previous.readyQuantity||0)-Math.max(0,line.loaded-(previous.loaded||0))),chatContexts:previous.chatContexts||[]};}),currentAuthorization:row.currentAuthorization,currentDesk:row.currentDesk,cartonDimensionsEnabled:row.cartonDimensionsEnabled}:row);state.queue.shift();
    if(command.action==='DESK_PACK'||command.action===dimensionsAction||command.photoUpload)for(const queued of state.queue){
     if(!queued.packet&&['DESK_PACK',dimensionsAction].includes(queued.action)&&queued.listId===saved.id&&queued.expectedRevision===command.packet.revision)queued.expectedRevision=saved.revision;
    }
    command.confirmed=true;
    if(command.photoUpload){finishPhotoUpload(command);state.notice='';}
    else if(command.draft.finishLoading)state.notice='';
    else state.notice=state.queue.length?'Saving… 正在保存':'Saved 保存成功';
    notify(state.company,saved);
   }catch(error){
    state.notice=error.message;
    if(error.retryable===false&&command.photoUpload){
     state.queue.shift();
     finishPhotoUpload(command,error.message);
    }else if((error.retryable===false||error.message.includes('Authorized task changed.'))&&command.action!=='DESK_PHOTOS'){
     for(const retained of state.queue){
      if(retained.photoUpload)finishPhotoUpload(retained,error.message);
      else{retained.error=error.message;state.failed.set(retained.action===dimensionsAction?dimensionKey(retained.listId,retained.taskId):retained.draft.finishLoading?loadingCompletionKey(retained.listId):retained.listId+'|'+retained.taskId,retained);}
     }
     state.queue=[];state.notice+=' Input retained. Reopen the affected row after refresh.';
    }else{command.uncertain=true;command.error=error.message;}
   }
   finally{
    state.running=false;render();updateFieldItem(command);updatePackingItem(command);
    packingSaves.drain();
    if(command.action===dimensionsAction&&dialog.open&&packingItem?.listId===command.listId&&packingItem.taskId===command.taskId)packingItem.syncDimensions?.();
    if(state.queue.length&&!state.queue[0].uncertain)pump();
    else if(command.confirmed&&['DESK_PACK','DESK_BATCH_LOAD'].includes(command.action))refresh();
   }
  }
  function resumeContainer(){
   const next=state.queue[0];
   if(!next?.photoUpload||!next.uncertain||state.running||document.hidden||navigator.onLine===false||next.resumed)return;
   next.resumed=true;next.uncertain=false;next.confirming=false;pump();
  }
  window.addEventListener('online',resumeContainer);
  document.addEventListener('visibilitychange',resumeContainer);
  compactDelivery.addEventListener('change',()=>{if(!busy())render();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!busy()&&loadingPage())refresh(true);});
  document.getElementById('company')?.addEventListener('change',event=>{if(state.queue.length||preparing){event.stopImmediatePropagation();event.target.value=state.company;state.notice='Confirm pending saves before changing company.';render();}},true);
  window.addEventListener('online',()=>packingSaves.drain());
  window.addEventListener('beforeunload',event=>{if(state.queue.length||preparing||packingSaves.hasUnretained()){event.preventDefault();event.returnValue='';}});
  return {render(container,company,_legacy,restoreLocation=false){state.container=container;if(company!==state.company){state.company=company;productOrders.clear();photoSelections.clear();for(const image of containerImages.values())URL.revokeObjectURL(image.large);containerImages.clear();state.lists=[];state.completedLists=[];state.packingHistoryReviews=[];state.originalCartonCheck=false;state.loadingCompleted=false;state.packingCompleted=false;state.transferNotices=[];state.history=false;state.failed.clear();previews.clear();state.selected='';state.loaded=false;state.reading=false;state.notice='';state.readNotice='';state.generation++;
   if(restoreLocation){
    const saved=window.masterWorkroomLocation.read('warehouse-packing:'+company);
    if(saved?.company===company){
     state.history=saved.history===true;
     if(/^\d{4}-\d{2}$/.test(saved.month))state.month=saved.month;
     if(typeof saved.selected==='string')state.selected=saved.selected;
    }
   }
  }render();if(!state.loaded&&!state.reading)refresh();},openHistory(){state.history=true;state.selected='';render();refresh(true);},openActive(){state.history=false;state.selected='';render();refresh(true);},refresh:()=>refresh(),isBusy:busy,state};
 }

 function decoratePurchase(){
  purchaseQueued=false;if(!purchaseModel)return;const root=document.getElementById('app');if(!root)return;
  for(const table of root.querySelectorAll('table')){const headers=Array.from(table.querySelectorAll('thead th')),index=headers.findIndex(cell=>/Alloc Qty/.test(cell.textContent));if(index<0)continue;for(const row of table.querySelectorAll('tr[data-id]')){const summary=purchaseModel.deskDeliveries?.find(item=>item.taskId===row.dataset.id);if(!summary||!row.cells[index])continue;const signature=JSON.stringify(summary),old=row.cells[index].querySelector('.dd-purchase-loaded');if(old?.dataset.signature===signature)continue;old?.remove();const node=document.createElement('small');node.className='dd-purchase-loaded';node.dataset.signature=signature;node.innerHTML='Loaded '+summaryPill(summary.loadedQty===0?{...summary,pending:true}:summary,summary.loadedQty);row.cells[index].append(node);}}
 }
 const queuePurchase=()=>{if(!purchaseQueued){purchaseQueued=true;queueMicrotask(decoratePurchase);}};
 const purchaseRoot=document.getElementById('app');if(purchaseRoot)new MutationObserver(queuePurchase).observe(purchaseRoot,{childList:true,subtree:true});
 if(channel)channel.onmessage=event=>{const message=event.data;if(!message||!['NCT','GHR'].includes(message.company))return;if(supportContext?.company===message.company&&!document.querySelector('dialog[open]'))supportContext.invalidate?.();if(window.warehousePackingTab?.state.company===message.company&&document.querySelector('nav[aria-label="Warehouse navigation"] :is([data-view="customers"],[data-view="loading"]).active'))window.warehousePackingTab.refresh();};
 const api={mountSupport,createWarehouse,invalidate(company,customerId,desk){channel?.postMessage({company,customerId,desk});},setPurchase(model){purchaseModel=model;queuePurchase();},supportPending:()=>supportPending.size>0||resolutionPending.size>0||Boolean(resolutionDialog?.open)};window.DeskDelivery=api;
 if(document.querySelector('nav[aria-label="Warehouse navigation"]')){window.warehousePackingTab=createWarehouse();window.warehouseDeskDelivery=true;}
 window.addEventListener('beforeunload',event=>{if(supportPending.size||resolutionPending.size){event.preventDefault();event.returnValue='';}});
})();
