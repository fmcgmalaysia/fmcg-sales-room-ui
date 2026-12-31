(() => {
  'use strict';
  document.documentElement.dataset.supportDesktopCandidate='support-qty-pending-dashboard-v1';
  document.documentElement.dataset.supportBuild='20261204-support-dashboard-v2';
  const $=id=>document.getElementById(id),esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number=(value,places=0)=>typeof value==='number'&&Number.isFinite(value)?value.toLocaleString('en-GB',{minimumFractionDigits:places,maximumFractionDigits:places}):'—';
  const supportDayFormat=new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'2-digit',timeZone:'UTC'});
  const day=value=>{if(!value||!/^\d{4}-\d{2}-\d{2}/.test(value))return '—';return supportDayFormat.format(new Date(value.slice(0,10)+'T00:00:00Z'));};
  const expiryDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')?value.slice(8,10)+'/'+value.slice(5,7)+'/'+value.slice(2,4):'—', planningToday=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const guides=[['SO','Sales Order','销售订单'],['BL','Bill of Lading','海运提单'],['BC','Booking Confirmation','订舱确认'],['SI','Sales Invoice','销售发票'],['DO','Delivery Order','送货单'],['CN','Credit Note','贷项通知单'],['DN','Debit Note','借项通知单'],['PL','Packing List','装箱单'],['INS','Insurance','保险'],['CF','Customs Form','报关单'],['$','Payment Slip','客户付款凭证']];
  const locationStore=window.masterWorkroomLocation;
  let restoredLocation=locationStore.read('support');
  const supportPages=new Set(['dashboard','customers','orders','order','transactions','invoiceRegister']);
  let company=restoredLocation?.company||(new URLSearchParams(location.search).get('company')==='GHR'?'GHR':'NCT'),
    view=supportPages.has(restoredLocation?.view)?restoredLocation.view:'dashboard',tab='invoices',data=null,selectedCustomer='',selectedOrder='',busy=false,readSequence=0,readCache=null,deskReceiptEpoch=0;
  const defaultDesk=1;
  let activeDesk=defaultDesk,deskBusy=false,deskAssignmentQueue=null;const deskAttempts=new Map();
  const deskBulkSelection=new Set();
  let deskBulkResult='';
  let deskProductQuery='';
  const deskToolbarSizing=new ResizeObserver(updateDeskToolbarLayout);
  const deliveryAttempts=new Map();let delivering=false;
  const detailsDrafts=new Map();let detailsContext=null,detailOpener=null;
  const ciplAttempts=new Map();let ciplCreating='',ciplDownloading=false;
  const pending=new Map(),activeReadSets=new Map(),bookingAttempts=new Map(),invoiceAttempts=new Map(),selectedLines=new Set(),documentAttempts=new Map();let parentOrigin='',bookingOrder='',bookingBusy=false,invoiceBusy=false,reviewOrder='',documentContext=null,documentBusy=false;
  try{const ref=new URL(location.ancestorOrigins?.[0]||document.referrer);if((['fmcg999.wixstudio.com','fmcg999-master.editor.wix.com'].includes(ref.hostname)||['https://www.ltpos.ai','https://ltpos.ai'].includes(ref.origin)))parentOrigin=ref.origin;}catch(_){}
  $('guide-items').innerHTML=guides.map(([code,label,zh])=>'<div class="guide-item"><strong>'+code+'</strong><span>'+label+'<small>'+zh+'</small></span></div>').join('');
  function send(type,input,identity){
    if(parent===window||!parentOrigin)return Promise.reject(Error('Open this workroom from the MASTER Support page. 请从 MASTER Support 页面打开。'));
    const requestId=identity||crypto.randomUUID(),requestCompany=company;
    return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(requestId);reject(Error('Loading could not be confirmed. Click Refresh to try again.'));},30000);
      pending.set(requestId,{company:requestCompany,resultType:type.replace('_REQUEST','_RESULT'),resolve,reject,timer});parent.postMessage({type,company:requestCompany,requestId,...(input?{input}:{})},parentOrigin);});
  }
  window.addEventListener('message',event=>{
    if(event.source!==parent||event.origin!==parentOrigin)return;
    const message=event.data||{},request=pending.get(message.requestId);
    if(message.type==='FULFILMENT_LOGIN_RESULT'&&message.ok){load();return;}
    if(!request||message.company!==request.company||message.type!==request.resultType)return;
    clearTimeout(request.timer);pending.delete(message.requestId);
    if(message.ok!==true||message.result?.ok===false){const error=Error(message.error||message.result?.error||'Could not load current orders.');error.retryable=message.result?.retryable;error.failedTaskId=message.result?.failedTaskId;if(message.type==='FULFILMENT_READ_RESULT')error.readStatus=message.readStatus;request.reject(error);}
    else request.resolve(message.result);
  });
  let productCbm=null;
  const productOrders=new Map();
  const productSortLimit=300;
function productOrderScope(rows){
    const allIds=[...new Set(data.orders.filter(order=>order.customerId===selectedCustomer)
      .flatMap(order=>order.lines.filter(line=>line.invoicedQty<(line.orderQty??0)).map(line=>line.taskId)))];
    if(allIds.length<=productSortLimit)return {key:JSON.stringify([company,selectedCustomer]),ids:allIds};
    // The existing SORT endpoint returns relative order for at most 300 IDs.
    const ids=[...new Set(rows.map(line=>line.taskId))];
    return {key:JSON.stringify([company,selectedCustomer,activeDesk,activeDesk?deskBatch():null]),ids};
  }
  function productDeskOrder(rows,frozen){
    if(frozen)return null;
    const {key,ids}=productOrderScope(rows);
    if(ids.length<2)return null;
    if(ids.length>productSortLimit)return {unavailable:true};
    const saved=productOrders.get(key);
    if(saved&&ids.every(id=>saved.members.has(id)))return saved;
    let rank=saved?.rank||null;
    if(!rank)try{
      const previous=JSON.parse(sessionStorage.getItem('support-sort:'+key));
      if(Array.isArray(previous)&&new Set(previous).size===previous.length)
        rank=new Map(previous.map((id,index)=>[id,index]));
    }catch(_){}
    const state={key,ids,members:new Set(ids),rank,error:'',pending:false};
    if(productOrders.size>=64)productOrders.delete(productOrders.keys().next().value);
    productOrders.set(key,state);
    if(!rank||!ids.every(id=>rank.has(id)))void readProductDeskOrder(state);
    return state;
  }
  async function readProductDeskOrder(state){
    if(state.pending)return;
    state.pending=true;
    state.error='';
    const {key,ids,members}=state;
    try{
      const result=await send('SUPPORT_PRODUCT_REQUEST',{action:'SORT',taskIds:ids});
      if(!Array.isArray(result.taskIds)||result.taskIds.length!==ids.length||new Set(result.taskIds).size!==ids.length||
         result.taskIds.some(id=>!members.has(id)))throw Error('Product order could not be confirmed.');
      if(!result.matched)throw Error('Pointbase product order was unavailable for these rows.');
      state.rank=new Map(result.taskIds.map((id,index)=>[id,index]));
      if(productOrders.get(key)===state)try{sessionStorage.setItem('support-sort:'+key,JSON.stringify(result.taskIds));}catch(_){}
    }catch(error){state.error=error.message||'Sort ID unavailable.';}
    finally{state.pending=false;}
    if(view==='orders'&&productOrders.get(key)===state&&!deskLock()&&!currentDeskInvoice()
      &&activeOrder()&&productOrderScope(activeOrder().lines).key===key
      &&!resumeWouldInterruptWork()&&!document.activeElement?.closest('tr[data-task]')){
      renderDeskAssignmentUpdate('confirmed-sort');
    }
  }
  function retryProductDeskOrder(key){
    const state=productOrders.get(key);
    if(state?.error)void readProductDeskOrder(state);
  }
  function productOrderStatus(state){
    if(!state)return '';
    if(state.unavailable)return '<span>Sort ID unavailable for more than 300 tasks in this view</span>';
    if(state.error)return '<button type="button" class="link" data-product-sort="'+esc(state.key)+'" title="'+esc(state.error)+'">Retry Sort ID</button>';
    return state.rank?'':'<span role="status">Sorting by Sort ID…</span>';
  }
  function openProductCbm(taskId){
    const row=activeOrder()?.lines.find(line=>line.taskId===taskId);
    if(!row||row.cbm>0||currentDeskInvoice())return;
    productCbm={taskId,key:productOrderKey(),preview:null};
    info('Missing CBM','<p><strong>'+esc(row.name)+'</strong> · '+esc(row.barcode)+'</p>'+
      '<p>Ask Super Admin to update CBM / CTN in Pointbase first.</p><p id="product-cbm-status" role="status"></p>'+
      '<button type="button" data-product-cbm="CBM_PREVIEW">Fetch from Pointbase</button>');
  }
  async function runProductCbm(button){
    const context=productCbm,action=button.dataset.productCbm,status=$('product-cbm-status');
    if(!context||context.key!==productOrderKey()||button.disabled||!status)return;
    button.disabled=true;
    status.textContent=action==='CBM_PREVIEW'?'Checking Pointbase…':'Confirming CBM…';
    const current=()=>productCbm===context&&context.key===productOrderKey()&&$('information').open;
    try{
      const result=await send('SUPPORT_PRODUCT_REQUEST',{action,taskId:context.taskId,...(action==='CBM_APPLY'?{preview:context.preview}:{})});
      if(action==='CBM_APPLY'){
        if(context.key===productOrderKey())await load([0,1]);
        if(!current())return;
        const saved=result.results.filter(row=>row.status!=='unconfirmed').length;
        const remaining=result.results.length-saved;
        status.textContent=saved+' task'+(saved===1?'':'s')+' updated.'+(remaining?' '+remaining+' unconfirmed. Refresh and reopen remaining red CBM alerts.':'');
        button.hidden=true;
        return;
      }
      if(!current())return;
      context.preview={revision:result.revision,cbmPerCtn:result.cbmPerCtn};
      status.textContent=number(result.cbmPerCtn,4)+' m³ / CTN · '+result.affected.length+' active task'+(result.affected.length===1?'':'s');
      button.dataset.productCbm='CBM_APPLY';
      button.textContent='Apply CBM';
    }catch(error){
      if(current()){
        status.textContent=error.message;
        button.dataset.productCbm='CBM_PREVIEW';
        button.textContent='Fetch again';
      }
    }finally{button.disabled=false;}
  }
  function info(title,html){$('print-saved-invoice').hidden=true;$('information-title').textContent=title;$('information-body').innerHTML=html;$('information').showModal();}
  function matching(rows,filterCustomer=true){const query=$('search').value.trim().toLowerCase(),customer=filterCustomer?$('customer-filter').value:'';return rows.filter(row=>(!customer||row.customerId===customer||row.id===customer)&&(!query||[row.customerName,row.name,row.orderId,row.number,row.currency,...(row.invoices||[]).map(invoice=>invoice.number)].filter(Boolean).join(' ').toLowerCase().includes(query)));}
  function table(headers,rows,cls=''){return '<table class="work-table '+cls+'"><thead><tr>'+headers.map(([label,num,key])=>'<th'+(key?' data-col="'+key+'"':'')+(num?' class="num"':'')+'>'+label+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+(rows.length?'':'<tr><td class="empty" colspan="'+headers.length+'">No matching records</td></tr>')+'</tbody></table>';}
  function documents(customerId,shipmentIds){const entries=data.customers.find(customer=>customer.id===customerId)?.transactions||[];return entries.flatMap(entry=>entry.documents||[]).filter(doc=>!shipmentIds||shipmentIds.includes(doc.shipmentId));}
  const documentGuides=['SO','DO','SI','PL','CN','BC','CF','BL','INS','$','DN'].map(code=>guides.find(guide=>guide[0]===code));
  const documentLabel=code=>code==='$'?'TT':code;
  function matchesDeskDocument(doc,customerId,desk,batchId,invoiceId=''){
    if(doc.customerId!==customerId)return false;
    if(doc.scope==='INVOICE')return Boolean(invoiceId)&&doc.invoiceId===invoiceId;
    return doc.scope==='DESK'&&doc.desk===desk&&
      (doc.invoiceId?doc.invoiceId===invoiceId:Boolean(batchId)&&(doc.batchId||initialDeskBatch(desk,customerId))===batchId);
  }
  function supportDocs(customerId,orderId,invoiceId,code){const invoice=data.invoices.find(row=>row.id===invoiceId),desk=invoice?.deskNumber;if(desk)return (data.documents||[]).filter(doc=>doc.code===code&&matchesDeskDocument(doc,customerId,desk,invoice.deskBatchId||initialDeskBatch(desk,customerId),invoiceId));const scope=invoiceId&&['SI','CN','DN','$'].includes(code)?'INVOICE':'ORDER';return (data.documents||[]).filter(doc=>doc.customerId===customerId&&doc.orderId===orderId&&doc.code===code&&doc.scope===scope&&(scope==='ORDER'||doc.invoiceId===invoiceId));}
  function docs(customerId,ids,orderId='',invoiceId=''){const records=documents(customerId,ids);return '<div class="doc-strip">'+documentGuides.map(([code,label])=>{const type={SI:'SALES_INV',CN:'SALES_CN',DN:'DEBIT_NOTE','$':'CUSTOMER_RECEIPT'}[code],count=supportDocs(customerId,orderId,invoiceId,code).length+(type?records.filter(doc=>doc.type===type).length:0);return '<button class="'+(count?'available':'')+'" data-doc="'+code+'" data-customer="'+esc(customerId)+'" data-order-id="'+esc(orderId)+'" data-invoice-id="'+esc(invoiceId)+'" aria-label="'+label+'">'+documentLabel(code)+'</button>';}).join('')+'</div>';}
  const customerCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const compareCustomerText = (a, b) => customerCollator.compare(String(a ?? '').trim(), String(b ?? '').trim());
  function ordersTable(rows){return table([['Customer'],['Currency'],['Items',true],['Country'],['Port'],['Order Progress'],['Shipment Details'],['Invoice No.'],['Docs']],[...rows].sort((a, b) => compareCustomerText(a.customerName, b.customerName) || compareCustomerText(a.customerId, b.customerId)).map(row=>'<tr data-order-row="'+esc(row.id)+'"><td><button class="link customer-link" '+(row.invoiceId?'data-invoice="'+esc(row.invoiceId)+'"':'data-order="'+esc(row.id)+'"')+'>'+esc(row.customerName)+'</button><small>'+esc(row.orderId)+'</small></td><td>'+esc(row.currency||'—')+'</td><td class="num">'+(row.lines.length?row.items:'—')+'</td><td>'+esc(row.country||'—')+'</td><td>'+esc(row.port||'—')+'</td><td><span class="plain-status '+(row.progress==='Dispatched'?'blue':'')+'">'+row.progress+'</span></td><td><button class="link" data-shipment="'+esc(row.bookingOrderId||row.id)+'" aria-label="Shipment details">'+(row.booking?esc(transportLabel(row.booking.transport))+'<small>'+day(row.booking.date)+'</small>':'✎')+'</button></td><td>'+row.shipments.filter(shipment=>shipment.invoice).map(shipment=>'<button class="link" data-invoice="'+esc(shipment.id)+'">'+esc(shipment.invoice.number)+'</button>').join('<br>')+'</td><td>'+docs(row.customerId,row.shipments.map(s=>s.id),row.orderId,row.invoiceId||'')+'</td></tr>'));}
  function canListShipmentInvoice(row,files){
    const number=typeof row?.number==='string'?row.number.trim().toUpperCase():'';
    if(!number||!row.id||row.pending||row.cancelled||['DRAFT','CANCELLED','VOID'].includes(row.status))return false;
    return files.some(file=>file?.customerId===row.customerId&&!file.superseded&&!file.cancelled&&
      !['CANCELLED','VOID','DELETED'].includes(file.status)&&/^[A-Za-z0-9_-]{10,200}$/.test(file.fileId||'')&&
      (!file.number||String(file.number).trim().toUpperCase()===number));
  }
  function isSameRegisterInvoice(row,reference){
    const normalize=value=>typeof value==='string'?value.trim().toUpperCase():'';
    const desk=value=>String(value?.deskNumber??value?.desk??'');
    return row.type==='SALES_INV'&&row.invoiceKind!=='STANDALONE_DN'&&
      (!row.company||row.company===reference.company)&&row.customerId===reference.customerId&&
      Boolean(normalize(reference.number))&&normalize(row.number)===normalize(reference.number)&&
      Boolean(normalize(reference.currency))&&normalize(row.currency)===normalize(reference.currency)&&
      /^[1-9]\d*$/.test(desk(reference))&&desk(row)===desk(reference);
  }
  function hasVerifiedRegisterInvoice(row){
    const orderId=String(row.lines?.[0]?.orderId||row.orderId||'');
    const files=supportDocs(row.customerId,orderId,row.id,'SI');
    const linked=documents(row.customerId,[row.id]).filter(file=>file.type==='SALES_INV'&&file.shipmentId===row.id)
      .map(file=>({...file,customerId:row.customerId}));
    return canListShipmentInvoice(row,[...files,...linked]);
  }
  function renderInvoiceRegister(){
    const month=$('invoice-month').value;
    if(!month){$('count').textContent='';$('content').innerHTML='<div class="empty">Select an invoice month.</div>';return;}
    const evidence=readCache?.company===company&&readCache.results[0]?.value?.externalInvoiceReference;
    const reference=evidence?.company===company&&data.company===company&&
      typeof evidence.number==='string'&&evidence.number.trim()&&evidence.date?.slice(0,7)===month?evidence:null;
    const owner=reference&&data.customers.find(customer=>customer.id===reference.customerId);
    const invoices=new Map();
    let verifiedReference=false;
    for(const customer of data.customers){
      const issued=(customer.transactions||[]).filter(row=>row.type==='SALES_INV'||row.type==='CHARGE_INV'||row.invoiceKind==='STANDALONE_DN');
      for(const row of issued){
        if(!row.id||row.pending||row.customerId!==customer.id||(row.company&&row.company!==data.company))continue;
        if(owner===customer&&isSameRegisterInvoice(row,reference)){
          if(!hasVerifiedRegisterInvoice(row))continue;
          verifiedReference=true;
        }
        if(String(row.date||'').slice(0,7)!==month)continue;
        invoices.set(row.id,{...row,customerName:customer.name});
      }
    }
    const issuedCount=invoices.size;
    if(owner&&!verifiedReference){
      invoices.set('reference:'+reference.number,{...reference,customerName:owner.name,referenceOnly:true});
    }
    const rows=matching([...invoices.values()],false).sort((a,b)=>b.date.localeCompare(a.date)||String(a.number).localeCompare(String(b.number)));
    $('count').textContent=issuedCount+' issued'+(invoices.size>issuedCount?' · 1 reference':'')+(rows.length!==invoices.size?' · '+rows.length+' shown':'');
    $('content').innerHTML=table([['Invoice'],['Customer'],['Invoice Date'],['Type'],['Currency'],['Invoice Amount',true]],rows.map(row=>{
      const debit=row.invoiceKind==='STANDALONE_DN',charge=row.type==='CHARGE_INV'||debit,label=esc(row.number);
      const invoice=row.referenceOnly?label:charge?(/^[A-Za-z0-9_-]{10,200}$/.test(row.fileId||'')?'<a class="link" target="_blank" rel="noopener noreferrer" href="https://drive.google.com/file/d/'+encodeURIComponent(row.fileId)+'/view">'+label+'</a>':label):'<button type="button" class="link" data-invoice="'+esc(row.id)+'">'+label+'</button>';
      return '<tr><td>'+invoice+'</td><td>'+esc(row.customerName)+'</td><td>'+day(row.date)+'</td><td>'+(row.referenceOnly?'AutoCount · Reference only · Pending verification':debit?'Debit Note':charge?'Charge':'Goods')+'</td><td>'+esc(row.currency)+'</td><td class="num">'+(Number.isSafeInteger(row.amountCents)?number(row.amountCents/100,2):'—')+'</td></tr>';
    }),'invoice-register');
  }

  function chargeInvoiceDetails(row){
    const names=(row.chargeLines||[]).map(line=>String(line.description||'').trim()).filter(Boolean);
    return [...new Set(names.map(name=>/^ocean freight$/i.test(name)?'Ocean Fee':name))].join(' + ')||'Charge invoice';
  }
  function chargeInvoiceDocs(row){
    const fileId=row.fileId||'';
    return '<div class="doc-strip">'+documentGuides.map(([code,label])=>{
      if(code===(row.invoiceKind==='STANDALONE_DN'?'DN':'SI')&&/^[A-Za-z0-9_-]{10,200}$/.test(fileId))return '<a class="invoice-file" target="_blank" rel="noopener noreferrer" aria-label="'+esc(label)+'" href="https://drive.google.com/file/d/'+encodeURIComponent(fileId)+'/view">'+code+'</a>';
      if(row.type==='CHARGE_INV'&&['$','CN','DN'].includes(code)||row.type==='DEBIT_NOTE'&&!row.pending&&row.invoiceKind==='STANDALONE_DN'&&code==='$'){
        const available=supportDocs(row.customerId,'',row.id,code).length>0;
        return '<button type="button" class="'+(available?'available':'')+'" data-doc="'+code+'" data-customer="'+esc(row.customerId)+'" data-order-id="" data-invoice-id="'+esc(row.id)+'" aria-label="'+esc(label)+'">'+documentLabel(code)+'</button>';
      }
      return '<span class="invoice-file-muted" title="'+esc(label)+'" aria-label="'+esc(label)+' unavailable">'+documentLabel(code)+'</span>';
    }).join('')+'</div>';
  }
  function invoiceTable(rows){
    const ordersById=new Map(data.orders.map(order=>[JSON.stringify([order.customerId,order.orderId]),order]));
    return table([['Invoice'],['Details'],['Shipped On'],['Currency'],['Invoice Amount',true],['Balance Due',true],['Payment Status'],['Docs']],rows.map(row=>{
      const debit=row.invoiceKind==='STANDALONE_DN',charge=debit||['CHARGE_INV','CHARGE_INVOICE_DOCUMENT'].includes(row.type);
      const lines=row.lines||[],order=ordersById.get(JSON.stringify([row.customerId,lines[0]?.orderId]));
      const qty=lines.length&&lines.every(line=>Number.isSafeInteger(line.quantity)&&line.quantity>=0)?lines.reduce((sum,line)=>sum+line.quantity,0):null;
      const details=charge?(debit?'Debit Note · ':'')+chargeInvoiceDetails(row):'Order of goods'+(qty===null?'':' '+qty+' ctn');
      const numberLabel=charge?'<strong>'+esc(row.number)+'</strong>':'<button class="link" data-invoice="'+esc(row.id)+'">'+esc(row.number)+'</button>';
      const shippedOn=charge?'—':day(row.dispatch?.at||(row.deskNumber?row.deskShipment?.departureDate:order?.booking?.departureDate));
      const status=charge&&row.pending?'Awaiting Finance':row.paymentStatus;
      const files=charge?chargeInvoiceDocs(row):docs(row.customerId,[row.id],lines[0]?.orderId||'',row.id);
      return '<tr><td>'+numberLabel+'<small>Inv Date '+day(row.pending?null:row.date)+'</small></td><td class="invoice-details">'+esc(details)+'</td><td>'+shippedOn+'</td><td>'+esc(row.currency)+'</td><td class="num">'+number(row.amountCents/100,2)+'</td><td class="num">'+(Number.isSafeInteger(row.balanceCents)?number(row.balanceCents/100,2):'—')+'</td><td><span class="plain-status neutral">'+esc(status)+'</span></td><td>'+files+'</td></tr>';
    }),'invoice-list');
  }
  function transportLabel(value){return {LAND:'LAND',SEA_20FT:'SEA 20FT',SEA_40FT:'SEA 40FT',OTHER:'Other'}[value]||'—';}
  function openBooking(id){
    const order=data.orders.find(row=>row.id===id);if(!order)return;
    if(!order.bookingAvailable){info('Shipment Details','<p>Shipment details have not loaded. Refresh before editing.</p><p>订船资料尚未读取成功，请刷新后再修改。</p>');return;}
    bookingOrder=id;const retained=bookingAttempts.get(company+'|'+id),value=retained?.input||order.booking||{};$('booking-arrival-label').hidden=true;$('booking-date').min='1000-01-01';
    $('booking-order').textContent=order.customerName+' · '+order.orderId;
    document.querySelectorAll('input[name="transport"]').forEach(input=>input.checked=input.value===value.transport);
    $('booking-date').value=value.date||'';$('booking-date').min=value.date&&value.date<planningToday()?value.date:planningToday();$('booking-fields').disabled=Boolean(retained);$('booking-save').disabled=bookingBusy;
    $('booking-save').textContent=retained?'Retry Save':'Save';$('booking-status').textContent=retained?'The previous save was not confirmed. Retry the same details. 上次保存未确认，请重试。':'';
    $('booking').showModal();
  }
  $('booking-form').onsubmit=async event=>{
    event.preventDefault();if(bookingBusy)return;
    if(bookingOrder.startsWith('DESK:')){const order=activeOrder();if(!order||activeDesk===0)return;const transport=document.querySelector('input[name="transport"]:checked')?.value,date=$('booking-date').value,arrival=$('booking-arrival').value;if(!transport||!date)return;const saved=deskState().shipments.find(row=>row.desk===activeDesk)||{};if([['date',date],['arrival',arrival]].some(([key,value])=>value&&value!==saved[key]&&value<planningToday())){$('booking-status').textContent='Select today or a future shipment date.';return;}const ok=await saveDeskChange({action:'DESK_SHIPMENT',customerId:selectedCustomer,desk:activeDesk,revision:deskState().revision,transport,date,arrival},'booking-status');if(ok)$('booking').close();return;}
    const order=data?.orders.find(row=>row.id===bookingOrder);if(!order||!order.bookingAvailable)return;
    const saveCompany=company,key=company+'|'+bookingOrder;
    let attempt=bookingAttempts.get(key);
    if(!attempt){const transport=document.querySelector('input[name="transport"]:checked')?.value,date=$('booking-date').value;if(!transport||!date)return;if(date!==order.booking?.date&&date<planningToday()){$('booking-status').textContent='Select today or a future shipment date.';return;}attempt={requestId:crypto.randomUUID(),input:{customerId:order.customerId,orderId:order.orderId,transport,date,revision:order.booking?.revision||''}};bookingAttempts.set(key,attempt);}
    bookingBusy=true;$('booking-fields').disabled=true;$('booking-save').disabled=true;$('booking-status').textContent='Saving…';
    try{const result=await send('SUPPORT_BOOKING_SAVE_REQUEST',attempt.input,attempt.requestId);if(result.company!==saveCompany||result.requestId!==attempt.requestId||!result.booking?.revision||result.booking.customerId!==order.customerId||result.booking.orderId!==order.orderId)throw Error('Booking save could not be confirmed.');bookingAttempts.delete(key);$('booking').close();if(company===saveCompany)await load([2]);}
    catch(error){$('booking-status').textContent=error.message;$('booking-save').textContent='Retry Save';}
    finally{bookingBusy=false;$('booking-save').disabled=false;}
  };
  function preferenceKey(order){return 'support-row-order|'+company+'|'+order.id;}
  function viewLines(order){
    let saved=[];
    if(activeDesk){
      saved=deskLock()?.snapshot?.rowOrder??deskState().rowOrders?.find(row=>row.desk===activeDesk&&row.batchId===deskBatch())?.taskIds??[];
    }else{
      try{saved=JSON.parse(localStorage.getItem(preferenceKey(order))||'[]');}catch(_){saved=[];}
    }
    if(!Array.isArray(saved))saved=[];
    const byId=new Map(order.lines.map(line=>[line.taskId,line]));
    const ids=new Set(saved.filter(id=>byId.has(id)));
    const newIds=[...byId.keys()].filter(id=>!ids.has(id));
    if(activeDesk)newIds.sort((a,b)=>a<b?-1:a>b?1:0);
    return [...ids,...newIds].map(id=>byId.get(id));
  }
  function selectedReview(order){return order?viewLines(order).filter(line=>line.invoiceReadyQty>0).map(line=>({...line,quantity:line.invoiceReadyQty})):[];}
  function reviewTotal(){const attempt=invoiceAttempts.get(company+'|'+reviewOrder),order=activeOrder(),lines=attempt?.review||selectedReview(order);let total=0;for(const line of lines){const value=Number(document.querySelector('[data-invoice-qty="'+line.taskId+'"]')?.value);total+=Math.round(value*line.priceCtn*100);} $('invoice-total').textContent=(lines[0]?.currency||order?.currency||'')+' '+number(total/100,2);}
  function openInvoiceReview(id){
    const order=activeOrder();if(!order||order.id!==id||!data.invoiceVersion||!data.deskAvailable||data.deskMetadataVersion<2||activeDesk===0||deskBusy||deskPending()||deskLock()?.status==='ISSUED')return;if(new Set(selectedReview(order).map(line=>line.currency)).size>1){info('Invoice Currency','<p>Move different currencies to separate Desks before invoicing.</p><p>请先将不同货币的任务分到不同工作台。</p>');return;}
    const attempt=invoiceAttempts.get(company+'|'+id);if(!attempt&&!deskReceiptsComplete(order))return;reviewOrder=id;const lines=attempt?.review||selectedReview(order);
    dialogCustomer('invoice-context',order.customerName,'Desk '+activeDesk+' · '+(attempt?.review?.[0]?.currency||invoiceCurrency(order)));
    $('invoice-review-lines').innerHTML=table([['Description'],['Loaded',true],['Amount',true]],lines.map(line=>'<tr><td class="description"><small>'+esc(line.barcode)+'</small><strong>'+esc(line.name)+'</strong><small>'+esc(line.packing)+'</small></td><td class="num"><input class="invoice-qty" readonly data-invoice-qty="'+esc(line.taskId)+'" type="number" min="1" max="'+line.invoiceReadyQty+'" step="1" value="'+line.quantity+'" '+(attempt?'disabled':'')+' required></td><td class="num">'+number(Math.round(line.quantity*line.priceCtn*100)/100,2)+'</td></tr>'));
    $('invoice-number').value=attempt?.input.number||'';$('invoice-fields').disabled=Boolean(attempt);$('invoice-status').textContent=attempt?'The earlier save is not confirmed. Retry the same save or withdraw the unissued request. 上次保存尚未确认，请重试或撤回未开出的请求。':order.lines.some(line=>line.invoiceReadyQty<(line.orderQty??0)-line.invoicedQty)?'Resolve the remaining Desk quantities before confirming this invoice.':'';
    $('invoice-withdraw').hidden=!attempt;$('invoice-withdraw').disabled=invoiceBusy;$('invoice-confirm').disabled=invoiceBusy||!lines.length||(!attempt&&order.lines.some(line=>line.invoiceReadyQty<(line.orderQty??0)-line.invoicedQty));$('invoice-confirm').textContent=attempt?'Retry Confirmation':'Confirm';reviewTotal();$('invoice-review').showModal();
  }
  document.addEventListener('change',event=>{
    const input=event.target,taskId=input.dataset.deskTask;
    if(!taskId||!data?.deskAvailable||(!deskAssignmentQueue&&(deskBusy||deskPending())))return;
    const line=activeOrder()?.lines.find(row=>row.taskId===taskId);
    if(!line)return;
    if(input.value==='DELETE'){
      input.value=activeDesk?'':'0';
      if(!activeDesk&&!deskAssignmentQueue)openPendingCancellation(line);
      return;
    }
    if(input.value==='SPLIT'){
      input.value=String(activeDesk?displayedDesk(taskId):0);
      if(!deskAssignmentQueue)openDeskSplit(taskId);
      return;
    }
    const desk=Number(input.value);
    if(![0,1,2,3].includes(desk)||desk===displayedDesk(taskId))return;
    if(deskAssignmentQueue?.bulk){input.value=String(displayedDesk(taskId));return;}
    const origin=displayedDesk(taskId);
    if(origin>0){
      input.value=String(origin);
      if(canMoveAssignedDesk())confirmDeskMove(line,origin,desk);
      return;
    }
    deskBulkSelection.delete(taskId);
    input.classList.toggle('unassigned',desk===0);
    enqueueDeskAssignments([{taskId,desk,name:line.name||taskId}],false);
  });

  const desktopDesk = matchMedia('(min-width: 1024px)');
  const editIcon = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 6 4 4M4 20l5-1L20 8a2.8 2.8 0 0 0-4-4L5 15z"/></svg>';
  function finishDeskMove(snapshot,line,origin,target){
    if(snapshot.company!==company||snapshot.customer!==selectedCustomer||snapshot.revision!==deskState().revision||!canMoveAssignedDesk()||displayedDesk(line.taskId)!==origin||deskLock(target)){
      info('Desk changed','<p>Review the current Desk and try again.</p>');
      return;
    }
    deskBulkSelection.delete(line.taskId);
    enqueueDeskAssignments([{taskId:line.taskId,desk:target,name:line.name,
      followPending:target===0&&desktopDesk.matches}],false);
  }
  function supportDeskPages(order){
    const state=deskState(),assignments=new Map(state.assignments.map(row=>[row.taskId,row]));
    const open=order.orders.flatMap(row=>row.lines).filter(line=>line.invoicedQty<(line.orderQty??0));
    return [1,2,3,0].map(desk=>{
      const lock=desk?deskLock(desk):null;
      const invoiceId=lock?.invoiceId;
      const invoice=invoiceId&&data.invoices.find(row=>row.id===invoiceId);
      const label=desk?'Desk '+desk:'Pending';
      let count=null;
      if(invoice)count=invoice.lines.length;
      else if(data.deskAvailable)count=open.filter(line=>{
        if(!desk)return pendingOrderLines(line,assignments).length>0;
        const part=line.deskPortions?.find(row=>row.desk===desk);
        return line.deskPortions?.length?Boolean(part&&part.quantity>(part.invoiced||0)):assignments.get(line.taskId)?.desk===desk;
      }).length;
      const editable=!lock&&data.deskAvailable&&data.deskMetadataVersion>=2;
      const tone=count>0?(!desk?'pending':editable?'editable':'neutral'):'neutral';
      const status=(count===null?'task count unavailable':count+' product rows')+(lock?', locked':'');
      return {desk,label,count,tone,status};
    });
  }
  function deskCountBadge({count,tone,status}){
    return '<span class="desk-count-badge" data-tone="'+tone+'" aria-label="'+status+'">'+(count??'—')+'</span>';
  }
  function supportDeskTabs(pages){
    return '<nav class="desktop-desk-tabs" aria-label="Desk pages">'+pages.map(page=>
      '<button type="button" data-desktop-desk="'+page.desk+'" aria-current="'+(activeDesk===page.desk?'page':'false')+'" aria-label="'+page.label+', '+page.status+'">'+page.label+' '+deskCountBadge(page)+'</button>'
    ).join('')+'</nav>';
  }
  function quantityHistoryMarker(taskId){
    const rows=(readCache?.results[2]?.value?.quantityHistory||[]).filter(row=>row.taskId===taskId&&row.customerId===selectedCustomer&&row.desk===activeDesk);
    if(!rows.length)return '';
    const stamp=new Intl.DateTimeFormat('en-MY',{timeZone:'Asia/Kuala_Lumpur',dateStyle:'short',timeStyle:'short'});
    const id='support-qty-history-'+taskId;
    return '<span class="support-qty-history"><button type="button" aria-label="Quantity change history" aria-describedby="'+esc(id)+'"><span aria-hidden="true"></span></button><span role="tooltip" id="'+esc(id)+'"><strong>Qty history</strong>'+rows.slice(0,6).map(row=>
      '<span>'+esc(stamp.format(new Date(row.at)))+' · '+esc(row.by)+'<b>'+number(row.beforeQuantity)+' → '+number(row.afterQuantity)+' CTN</b></span>').join('')+'</span></span>';
  }
  const quantityOptionsUnavailable='Quantity options are unavailable. Reopen this line to retry.';
  const quantityOptionsLoading='Checking current quantity…';
  function deskQuantityScopeCurrent(scope){
    return scope.company===company&&scope.customer===selectedCustomer&&scope.revision===deskState().revision;
  }
  async function readDeskQuantityOptions(scope,taskId,desk,current){
    const result=await send('SUPPORT_BOOKING_SAVE_REQUEST',{
      action:'DESK_QTY_OPTIONS',customerId:scope.customer,taskId,desk,revision:scope.revision
    });
    if(!deskQuantityScopeCurrent(scope)||result?.ok!==true||result.company!==scope.company||
      result.taskId!==taskId||result.desk!==desk||result.current!==current||
      (result.customerId!==undefined&&result.customerId!==scope.customer))
      throw Error(quantityOptionsUnavailable);
    return result;
  }
  function loadDesktopQuantityOptions(dialog,snapshot,line,origin,confirm,moveAction,destination,onReady){
    const input={customerId:snapshot.customer,taskId:line.taskId,desk:origin,revision:snapshot.revision};
    const actions=dialog.querySelector('[data-quantity-actions]'),editor=dialog.querySelector('[data-quantity-editor]');
    const cartons=editor.querySelector('input'),summary=editor.querySelector('output'),status=dialog.querySelector('[data-quantity-status]');
    let choice, pending, busy=false, limits;
    const sameDesk=()=>snapshot.company===company&&snapshot.customer===selectedCustomer&&origin===activeDesk;
    const currentContext=()=>sameDesk()&&snapshot.revision===deskState().revision;
    const moveMode=()=>{
      choice=undefined;editor.hidden=true;confirm.disabled=true;confirm.value='move';confirm.textContent='Confirm change';
      actions.querySelectorAll('button[data-mode]').forEach(button=>button.setAttribute('aria-pressed','false'));
    };
    moveAction?.addEventListener('click',moveMode);
    actions.onclick=event=>{
      const button=event.target.closest('button[data-mode]');
      if(!button||pending)return;
      choice=button.dataset.mode;
      for(const entry of actions.querySelectorAll('button[data-mode]'))entry.setAttribute('aria-pressed',String(entry===button));
      if(moveAction)moveAction.setAttribute('aria-expanded','false');
      destination.hidden=true;
      editor.hidden=false;cartons.value='';cartons.max=limits[choice];
      confirm.hidden=false;confirm.value='quantity';confirm.textContent=choice==='add'?'Add quantity':'Reduce quantity';
      dialog.querySelector('.desktop-edit-hint').textContent='The original price per carton stays the same.';
      status.textContent='';
      update();cartons.focus();
    };
    function update(){
      if(pending)return;
      const value=cartons.valueAsNumber;
      const valid=choice&&Number.isSafeInteger(value)&&value>0&&value<=limits[choice];
      confirm.disabled=!valid;
      summary.textContent=valid?'Desk '+origin+' · '+number(limits.current)+' → '+number(limits.current+(choice==='add'?value:-value))+' CTN':'';
    }
    cartons.oninput=update;
    dialog.addEventListener('submit',async event=>{
      if(event.submitter?.value==='cancel'&&busy){event.preventDefault();return;}
      if(event.submitter?.value!=='quantity')return;
      event.preventDefault();
      if(busy||confirm.disabled)return;
      if(!pending){
        if(!currentContext()){status.textContent='Desk changed. Reopen the line and try again.';return;}
        const delta=cartons.valueAsNumber*(choice==='add'?1:-1);
        pending={requestId:crypto.randomUUID(),input:{...input,action:'DESK_QTY_ADJUST',version:limits.version,delta}};
      }
      busy=true;confirm.disabled=true;cartons.disabled=true;
      for(const b of dialog.querySelectorAll('.desktop-edit-action'))b.disabled=true;
      status.textContent='Saving quantity…';
      const priorScroll=document.scrollingElement.scrollTop;
      try{
        const receipt=pending.receipt||await send('SUPPORT_BOOKING_SAVE_REQUEST',pending.input,pending.requestId);
        if(receipt?.ok!==true||receipt.company!==snapshot.company||receipt.requestId!==pending.requestId||receipt.deskState?.customerId!==snapshot.customer||!receipt.deskState?.revision)throw Error(receipt?.error||'Save could not be confirmed.');
        pending.receipt=receipt;
        if(sameDesk()){
          const result=await load([0,1,2],true,false,true,false,null,true);
          if(result===false||deskState().revision===snapshot.revision)status.textContent='Saved. Retry to refresh the confirmed quantity.';
          else{dialog.close('saved');document.scrollingElement.scrollTop=priorScroll;}
        }else dialog.close('saved');
      }catch(error){status.textContent=error.message||'Save could not be confirmed.';}
      finally{busy=false;if(dialog.open){confirm.disabled=false;confirm.textContent='Retry same save';}}
    });
    dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
    status.textContent=quantityOptionsLoading;
    void readDeskQuantityOptions(snapshot,line.taskId,origin,line.orderQty).then(result=>{
      if(!dialog.open||!currentContext())return;
      limits=result;
      status.textContent=result.reason||'';
      const pendingTarget=destination.querySelector('[data-target="0"]');
      if(pendingTarget&&Number.isSafeInteger(result.pendingMoveLimit)){
        pendingTarget.hidden=result.pendingMoveLimit<line.orderQty;
        pendingTarget.disabled=pendingTarget.hidden;
      }
      for(const mode of ['add','reduce']){
        if(!Number.isSafeInteger(result[mode])||result[mode]<=0)continue;
        const button=document.createElement('button');
        button.type='button';button.className='desktop-edit-action';button.dataset.mode=mode;button.setAttribute('aria-pressed','false');
        button.innerHTML='<span class="desktop-edit-glyph" aria-hidden="true">'+(mode==='add'?'+':'−')+'</span><span><b>'+(mode==='add'?'Add Qty':'Reduce Qty')+'</b><small>'+(mode==='add'?'Add cartons to this Desk.':'Reduce cartons on this Desk.')+'</small></span><span aria-hidden="true">›</span>';
        actions.append(button);
      }
      onReady();
    }).catch(()=>{if(dialog.open)status.textContent=quantityOptionsUnavailable;});
  }
  function openDesktopDeskEdit(taskId,opener){
    const order=activeOrder();
    const line=order&&viewLines(order).find(row=>row.taskId===taskId);
    if(!line||!activeDesk||!canMoveAssignedDesk()||opener.disabled||deskLock())return;
    if(line.customerShortfall?.splitRequired){openPurchaseSplit(line);return;}
    const splitLine=opener.dataset.split==='true';
    const origin=activeDesk,snapshot={company,customer:selectedCustomer,revision:deskState().revision};
    const destinations=[1,2,3,0].filter(desk=>desk!==origin&&!deskLock(desk));
    const canMove=splitLine||destinations.length>0&&displayedDesk(taskId)===origin;
    const dialog=document.createElement('dialog');
    dialog.className='support-desktop-edit';
    dialog.setAttribute('aria-labelledby','desktop-edit-title');
    dialog.innerHTML=`<form method="dialog">
      <header class="desktop-edit-header"><div><h2 id="desktop-edit-title">${esc(activeOrder().customerName)}</h2><span>${esc(company)} · Desk ${origin} · Row ${esc(opener.dataset.row)}</span></div>
        <button type="submit" class="desktop-edit-x" value="cancel" aria-label="Close">×</button></header>
      <div class="desktop-edit-body">
        <div class="desktop-edit-product"><div><b>${esc(line.name)}</b><small>${esc(line.barcode)} · ${esc(line.packing||'')} · ${esc(line.currency)} ${number(line.priceCtn,2)} per CTN</small></div><strong class="desktop-edit-item-quantity"><small>Desk ${origin}</small><b>${number(line.orderQty)} <em>CTN</em></b></strong></div>
        <div class="desktop-edit-step"><span>1</span> What needs to change?</div>
        <div data-quantity-actions>${canMove?`<button type="button" class="desktop-edit-action" aria-expanded="false"><span class="desktop-edit-glyph">${editIcon}</span><span><b>Change Desk</b><small>${splitLine?'Review how the cartons are split across Desks.':'Move this line to another Desk.'}</small></span><span aria-hidden="true">›</span></button>`:'<p>Other Desks are locked.</p>'}
        </div>
        <section class="desktop-edit-destination" hidden>
          <div class="desktop-edit-step"><span>2</span> Choose the destination</div>
          <div class="desktop-edit-choices">${destinations.map(desk=>'<button type="button" data-target="'+desk+'" aria-pressed="false" '+(desk===0?'hidden disabled':'')+'>'+deskAssignmentLabel(desk)+'</button>').join('')}</div>
          <p class="desktop-edit-review" aria-live="polite" hidden></p>
          <button type="button" class="desktop-edit-split">Split shipment</button>
        </section>
        <section data-quantity-editor hidden>
          <div class="desktop-edit-step"><span>2</span> Enter the carton change</div>
          <label>Cartons<input type="number" min="1" step="1" inputmode="numeric"></label>
          <output class="desktop-edit-review" aria-live="polite"></output>
        </section>
        <p data-quantity-status role="status"></p>
      </div>
      <footer><button type="submit" value="cancel">Cancel</button><span class="desktop-edit-hint">Choose an action to continue.</span><button type="submit" class="primary" value="move" hidden disabled>Confirm change</button></footer></form>`;
    const action=dialog.querySelector('.desktop-edit-action[aria-expanded]'), destination=dialog.querySelector('.desktop-edit-destination'),review=dialog.querySelector('.desktop-edit-review'), confirm=dialog.querySelector('[value=move]');
    let target,quantityReady=false;
    const moveReady=()=>quantityReady&&deskQuantityScopeCurrent(snapshot)&&activeDesk===origin&&
      destinations.includes(target)&&!destination.querySelector('[data-target="'+target+'"]')?.disabled;
    const hint=dialog.querySelector('.desktop-edit-hint');
    if(action)action.onclick=()=>{
      if(splitLine){dialog.addEventListener('close',()=>{openDeskSplit(taskId);},{once:true});dialog.close('split');return;}
      action.setAttribute('aria-expanded','true');
      destination.hidden=false;
      hint.textContent='This keeps the customer’s total order unchanged.';
      confirm.hidden=false;
      destination.querySelector('[data-target]:not([disabled])')?.focus();
    };
    destination.onclick=event=>{
      if(event.target.closest('.desktop-edit-split')){
        dialog.addEventListener('close',()=>{openDeskSplit(taskId);},{once:true});
        dialog.close('split');
        return;
      }
      const choice=event.target.closest('[data-target]');
      if(!choice)return;
      target=Number(choice.dataset.target);
      destination.querySelectorAll('[data-target]').forEach(button=>button.setAttribute('aria-pressed',String(button===choice)));
      review.textContent='Desk '+origin+' → '+deskAssignmentLabel(target)+' · '+number(line.orderQty)+' CTN';
      review.hidden=false;
      confirm.textContent='Move to '+deskAssignmentLabel(target);
      confirm.disabled=!moveReady();
    };
    dialog.querySelector('form').addEventListener('submit',event=>{
      if(event.submitter?.value==='move'&&!moveReady())event.preventDefault();
    });
    dialog.onclose=()=>{
      dialog.remove();
      if(dialog.returnValue==='move'&&moveReady())finishDeskMove(snapshot,line,origin,target);
      else if(opener.isConnected)opener.focus({preventScroll:true});
    };
    document.body.append(dialog);dialog.showModal();
    loadDesktopQuantityOptions(dialog,snapshot,line,origin,confirm,action,destination,()=>{
      quantityReady=true;
      if(confirm.value==='move'&&target!==undefined)confirm.disabled=!moveReady();
    });
  }

  function canMoveAssignedDesk(){
    if(deskPending()||invoiceBusy)return false;
    const queue=deskAssignmentQueue;
    return queue ? !queue.bulk&&!queue.running&&!queue.error&&!queue.changes.size : !deskBusy;
  }
  function confirmDeskMove(line,origin,target){
    const snapshot={company,customer:selectedCustomer,revision:deskState().revision};
    const dialog=document.createElement('dialog');
    dialog.className='desk-split-dialog';
    const destination=target?'Desk '+target:'Pending';
    dialog.setAttribute('aria-label','Confirm Desk change');
    dialog.innerHTML='<form method="dialog"><header class="dialog-header"><h2>Change Desk 更换工作台</h2></header><div class="split-body"><strong>'+esc(line.name)+'</strong><p>Desk '+origin+' → '+destination+' · '+number(line.orderQty-line.invoicedQty)+' CTN</p><p role="status">'+quantityOptionsLoading+'</p></div><footer><button value="cancel" autofocus>Cancel 取消</button><button class="primary" value="move" disabled>Move to '+destination+'</button></footer></form>';
    const confirm=dialog.querySelector('[value="move"]'),status=dialog.querySelector('[role="status"]');
    let quantityReady=false;
    dialog.querySelector('form').addEventListener('submit',event=>{
      if(event.submitter?.value==='move'&&(!quantityReady||!deskQuantityScopeCurrent(snapshot)))event.preventDefault();
    });
    dialog.onclose=()=>{
      dialog.remove();
      if(dialog.returnValue!=='move'||!quantityReady||!deskQuantityScopeCurrent(snapshot))return;
      finishDeskMove(snapshot,line,origin,target);
    };
    document.body.append(dialog);dialog.showModal();
    void readDeskQuantityOptions(snapshot,line.taskId,origin,line.orderQty-line.invoicedQty).then(()=>{
      if(!dialog.open)return;
      quantityReady=true;confirm.disabled=false;status.textContent='';
    }).catch(()=>{if(dialog.open)status.textContent=quantityOptionsUnavailable;});
  }
  function enqueueDeskAssignments(changes,bulk){
    const first=!deskAssignmentQueue;
    if(first)deskAssignmentQueue={changes:new Map(),current:null,inFlight:null,running:false,error:'',refreshNeeded:false,saved:false,affectedDesks:new Set(),bulk:bulk?{total:changes.length,saved:0,skipped:0,moved:new Set()}:null};
    for(const change of changes)deskAssignmentQueue.changes.set(change.taskId,change);
    if(first){
      deskBusy=true;
      renderDeskAssignmentUpdate();
      if(!bulk)document.querySelector('[data-desk-task="'+CSS.escape(changes[0].taskId)+'"]')?.focus({preventScroll:true});
    }
    updateDeskAssignmentStatus();
    void saveQueuedDeskAssignments();
  }
  document.addEventListener('input',event=>{if(event.target.hasAttribute('data-invoice-qty'))reviewTotal();});
  function confirmedInvoiceAttempt(attempt,model,customerId){
    if(!attempt||!model)return null;const hold=model.deskLocks.find(row=>row.customerId===customerId&&row.desk===attempt.input.desk.number&&row.status==='ISSUED'&&row.requestId===attempt.requestId),invoice=hold&&model.invoices.find(row=>row.id===hold.invoiceId);
    return invoice&&invoice.customerId===customerId&&invoice.number===attempt.input.number&&invoice.lines.length===attempt.input.lines.length&&attempt.input.lines.every(line=>invoice.lines.some(saved=>saved.taskId===line.taskId&&saved.quantity===line.quantity))?invoice:null;
  }
  async function checkSupportReceipt(parts,saveCompany,confirmed,definiteRejection){
    const retryDelays=definiteRejection?[]:[5000,15000,45000];
    for(let i=0;i<=retryDelays.length;i++){
      if(company!==saveCompany)return false;
      await load(parts,true);
      if(company!==saveCompany)return false;
      if(confirmed())return true;
      if(i<retryDelays.length){
        await new Promise(resolve=>setTimeout(resolve,retryDelays[i]));
        if(document.hidden||navigator.onLine===false)return false;
      }
    }
    return false;
  }
  $('invoice-form').onsubmit=async event=>{
    event.preventDefault();if(invoiceBusy)return;const order=activeOrder();if(!order)return;const saveCompany=company,key=company+'|'+reviewOrder;let attempt=invoiceAttempts.get(key);
    if(!attempt&&!deskReceiptsComplete(order)){$('invoice-status').textContent='Complete receiving for every line on this Desk before confirming its invoice.';return;}
    if(!attempt&&order.lines.some(line=>line.invoiceReadyQty<(line.orderQty??0)-line.invoicedQty)){$('invoice-status').textContent='Resolve the remaining Desk quantities before confirming this invoice.';return;}
    if(!attempt){const lines=selectedReview(order).map(line=>({...line,quantity:Number(document.querySelector('[data-invoice-qty="'+line.taskId+'"]')?.value)}));if(!lines.length||lines.some(line=>!Number.isSafeInteger(line.quantity)||line.quantity<1||line.quantity>line.invoiceReadyQty))return;attempt={requestId:crypto.randomUUID(),review:lines,input:{version:data.invoiceVersion,desk:{number:activeDesk,revision:deskState().revision},customerId:order.customerId,orderId:lines[0].orderId,...(new Set(lines.map(line=>line.orderId)).size>1?{orderIds:[...new Set(lines.map(line=>line.orderId))]}:{}),number:$('invoice-number').value.trim(),lines:lines.map(line=>({taskId:line.taskId,quantity:line.quantity}))}};if(!attempt.input.number)return;invoiceAttempts.set(key,attempt);}
    invoiceBusy=true;$('invoice-confirm').disabled=true;$('invoice-fields').disabled=true;$('invoice-withdraw').disabled=true;document.querySelectorAll('[data-invoice-qty]').forEach(input=>input.disabled=true);$('invoice-status').textContent='Creating invoice…';
    try{const result=await send('SUPPORT_INVOICE_SAVE_REQUEST',attempt.input,attempt.requestId);if(result.company!==saveCompany||result.requestId!==attempt.requestId||!result.shipmentId)throw Error('Invoice creation could not be confirmed.');invoiceAttempts.delete(key);selectedLines.clear();$('invoice-review').close();if(company===saveCompany){await load([0,1,2,3]);selectedCustomer=order.customerId;if(deskLock()?.archiveRequired===true){render();return;}view='transactions';$('customer-filter').value=selectedCustomer;render();}}
    catch(error){$('invoice-status').textContent='Checking the original invoice request…';if(await checkSupportReceipt([0,2,3],saveCompany,()=>confirmedInvoiceAttempt(attempt,data,order.customerId),error.retryable===false)){invoiceAttempts.delete(key);selectedLines.clear();$('invoice-review').close();selectedCustomer=order.customerId;if(deskLock()?.archiveRequired===true){render();return;}view='transactions';$('customer-filter').value=selectedCustomer;render();}else{$('invoice-status').textContent=error.message;$('invoice-confirm').textContent='Retry Confirmation';$('invoice-withdraw').hidden=false;}}
    finally{invoiceBusy=false;$('invoice-confirm').disabled=false;$('invoice-withdraw').disabled=false;}
  };
  $('invoice-withdraw').onclick=async()=>{const key=company+'|'+reviewOrder,attempt=invoiceAttempts.get(key);if(!attempt||invoiceBusy)return;invoiceBusy=true;$('invoice-withdraw').disabled=true;$('invoice-confirm').disabled=true;attempt.cancelId=attempt.cancelId||crypto.randomUUID();try{const result=await send('SUPPORT_INVOICE_CANCEL_REQUEST',{invoiceRequestId:attempt.requestId},attempt.cancelId);if(!result.cancelled||result.requestId!==attempt.cancelId)throw Error('Withdrawal is not confirmed.');invoiceAttempts.delete(key);selectedLines.clear();$('invoice-review').close();await load([0,1,2,3]);}catch(error){$('invoice-status').textContent=error.message;}finally{invoiceBusy=false;$('invoice-withdraw').disabled=false;$('invoice-confirm').disabled=false;}};
  function documentKey(ctx){return JSON.stringify([company,ctx.customerId,ctx.orderId,ctx.invoiceId||'',ctx.code,ctx.desk||0,ctx.batchId||'',ctx.replacesDocumentId||'',ctx.charge||false]);}
  function renderDocumentHistory(){
    const c=documentContext,invoiceId=$('document-invoice').value||c.invoiceId,type={SI:'SALES_INV',CN:'SALES_CN',DN:'DEBIT_NOTE','$':'CUSTOMER_RECEIPT'}[c.code];
    const records=(data.customerFiles?.length?data.customerFiles:(data.documents||[]).map(row=>({...row,sourceKind:'SUPPORT'}))).filter(row=>row.customerId===c.customerId&&(row.code===c.code||type&&row.type===type)&&(c.customerScope?row.scope==='CUSTOMER'||row.sourceKind==='ACCOUNT':c.desk?matchesDeskDocument(row,c.customerId,c.desk,c.batchId,c.invoiceId):row.orderId===c.orderId&&(!invoiceId||row.invoiceId===invoiceId||row.shipmentId===invoiceId||row.scope==='ORDER'&&!type)));
    $('document-history').innerHTML=records.map(row=>{const safe=/^[A-Za-z0-9_-]{10,200}$/.test(row.fileId||''),financial=['$','CN','DN'].includes(row.code),status=row.superseded?'Superseded 已替换':row.financeRecorded||row.sourceKind==='ACCOUNT'?'Recorded 已记录':financial?'Awaiting Finance 待财务核对':'';return '<div class="document-item">'+(safe?'<a target="_blank" rel="noopener noreferrer" href="https://drive.google.com/file/d/'+encodeURIComponent(row.fileId)+'/view">'+esc(row.name||row.number)+'</a>':esc(row.name||row.number))+'<small>'+esc(row.by||'')+' · '+day(row.at)+(status?' · '+status:'')+'</small>'+(!row.superseded&&!row.customerLinkReady?'<button type="button" data-prepare-file="'+esc(row.id)+'" data-file-source="'+row.sourceKind+'" '+(delivering?'disabled':'')+'>Prepare customer download 准备客户下载</button>':'')+(financial&&!row.superseded&&!row.financeRecorded?'<button type="button" data-replace-proof="'+esc(row.id)+'" '+(documentBusy?'disabled':'')+'>Replace 更换</button>':'')+'</div>';}).join('')||'<p class="muted">No uploaded document. 尚未上传文件。</p>';
  }
  async function prepareCustomerFile(id,sourceKind){
    if(delivering||!documentContext||!data.documentVersion)return;const c={...documentContext},saveCompany=company,key=JSON.stringify([company,sourceKind,id]);let attempt=deliveryAttempts.get(key);if(!attempt){attempt={requestId:crypto.randomUUID(),input:{action:'DELIVER',documentId:id,sourceKind,customerId:c.customerId,version:data.documentVersion}};deliveryAttempts.set(key,attempt);}delivering=true;renderDocumentHistory();$('document-status').textContent='Preparing customer download…';
    try{const result=await send('SUPPORT_DOCUMENT_SAVE_REQUEST',attempt.input,attempt.requestId);if(result.company!==saveCompany||result.requestId!==attempt.requestId||result.documentId!==id||result.customerLinkReady!==true)throw Error('Customer download is not confirmed. Retry the same preparation.');deliveryAttempts.delete(key);if(company===saveCompany){await load([4]);renderDocumentHistory();$('document-status').textContent='Customer download ready.';}}catch(error){$('document-status').textContent=error.message;}finally{delivering=false;renderDocumentHistory();}
  }
  document.addEventListener('click',event=>{const button=event.target.closest('button');if(!button)return;if(button.dataset.prepareFile)prepareCustomerFile(button.dataset.prepareFile,button.dataset.fileSource);if(button.dataset.replaceProof&&!documentBusy&&!delivering){const d=(data.documents||[]).find(row=>row.id===button.dataset.replaceProof);if(d&&!d.superseded&&!d.financeRecorded){$('documents').close();openDocument(d.code,d.customerId,d.orderId,d.invoiceId,d.desk||0,d.id);}}});
  function openDocument(code,customerId,orderId,invoiceId,desk=0,replacesDocumentId='',charge=false,historicalBatch=''){
    if(company==='NCT'&&readCache?.results[4]?.value?.historicalOnly&&(code!=='DO'||!historicalBatch))return;
    document.getElementById('charge-lines')?.remove();$('document-amount').readOnly=false;$('charge-currency')?.closest('label').remove();$('document-reference').readOnly=false;$('document-reference').placeholder='';$('document-invoice').disabled=false;$('document-deposit').disabled=false;
    desk=desk||data.invoices.find(row=>row.id===invoiceId)?.deskNumber||0;
    const customerScope=!orderId&&!invoiceId&&['$','CN','DN'].includes(code);$('documents').classList.toggle('charge-form',Boolean(charge));$('documents').classList.toggle('standalone-debit-form',charge==='STANDALONE_DN');documentContext={code,customerId,orderId:orderId||'',invoiceId:invoiceId||'',desk,batchId:invoiceId?data.invoices.find(row=>row.id===invoiceId)?.deskBatchId||initialDeskBatch(desk,customerId):(historicalBatch||deskBatch(desk,customerId)),customerScope,replacesDocumentId,charge};const customer=data.customers.find(row=>row.id===customerId),invoices=data.invoices.filter(row=>row.customerId===customerId&&row.lines.some(line=>line.orderId===orderId)&&(!desk||invoiceId?(!desk||row.id===invoiceId):row.deskNumber===desk&&row.deskBatchId===documentContext.batchId));
    $('document-title').textContent=guides.find(row=>row[0]===code)?.[1]||'Document';dialogCustomer('document-context',customer?.name||customerId,customerScope?'Customer account 客户账户':!orderId&&invoiceId?customer?.transactions?.find(row=>row.id===invoiceId)?.number||invoiceId:desk?'Desk '+desk:day(data.orders.find(row=>row.orderId===orderId)?.orderDate));
    window.localDocuments.clear($('document-file'));delete $('document-status').dataset.localFileError;$('document-form').reset();$('document-invoice-label').hidden=code!=='SI'||Boolean(desk);$('document-invoice').innerHTML=invoices.map(row=>'<option value="'+esc(row.id)+'">'+esc(row.number)+'</option>').join('');$('document-invoice').value=invoiceId||invoices[0]?.id||'';
    $('document-reference-label').hidden=code==='SI';$('document-reference').required=['CN','DN','$'].includes(code);$('document-amount-label').hidden=!['CN','DN','$'].includes(code);$('document-amount').required=['CN','DN','$'].includes(code);$('document-deposit-label').hidden=code!=='$';
    const replaced=(data.documents||[]).find(row=>row.id===replacesDocumentId);if(replaced){$('document-reference').value=replaced.reference||'';$('document-amount').value=(replaced.amountCents/100).toFixed(2);}
    const attempt=documentAttempts.get(documentKey(documentContext)),recovery=attempt?null:window.SupportWorkroom.pendingDocumentAttempt({...documentContext,invoiceKind:charge==='STANDALONE_DN'?charge:undefined},data);documentContext.recovery=recovery;if(attempt){$('document-amount').value=(attempt.input.amountCents/100).toFixed(2);$('document-reference').value=attempt.input.reference||'';}$('document-fields').disabled=Boolean(attempt)||!data.documentVersion;$('document-upload').disabled=documentBusy||!data.documentVersion||code==='SI'&&!invoices.length;$('document-upload').textContent=attempt?'Retry Upload':'Upload';$('document-file').required=!attempt;
    $('document-status').textContent=attempt?'The earlier upload is not confirmed. Retry the same upload. 上次上传尚未确认，请重试。':!data.documentVersion?'Refresh to load current documents. 请刷新文件资料。':code==='SI'&&!invoices.length?'Create the Sales Invoice first. 请先开出销售发票。':'';
    if(charge){$('document-title').textContent=charge==='STANDALONE_DN'?'Debit Note':'Charge Invoice';dialogCustomer('document-context',customer?.name||customerId,company);
    $('document-invoice-label').hidden=true;$('document-reference-label').hidden=false;$('document-reference').required=true;$('document-amount-label').hidden=false;$('document-amount').readOnly=true;$('document-amount').value=attempt?(attempt.input.amountCents/100).toFixed(2):'0.00';$('document-upload').disabled=documentBusy||!data.documentVersion;$('document-status').textContent=attempt?'Retry this same upload.':'Reference only. Finance confirms the actual charges before they enter the customer account.';const container=document.createElement('div');container.id='charge-lines';$('document-fields').append(container);const lines=attempt?.input.chargeLines||recovery?.input?.chargeLines||[{description:'',amountCents:0}];const pendingInput=attempt?.input||recovery?.input;
const allowedCurrencies=['MYR','SGD','USD','RMB','EUR'];
const originalCurrency=pendingInput?.chargeCurrency||'';
const preferred=originalCurrency||(allowedCurrencies.includes(customer?.currency)?customer.currency:'');
const reference=$('document-reference'),prefix=company+(charge==='STANDALONE_DN'?'-DN-':'-INV-');
reference.placeholder=prefix+'000000';reference.value=pendingInput?.reference||prefix;
const currencies=originalCurrency&&!allowedCurrencies.includes(originalCurrency)?[...allowedCurrencies,originalCurrency]:allowedCurrencies;
const choices=charge==='STANDALONE_DN'?['On behalf of customer','Other']:['Ocean Fee','Insurance','Sticker Printing','Labour Charges','Other'];
container.innerHTML='<label>Currency<select id="charge-currency" required>'+(!preferred?'<option value="">Select currency</option>':'')+currencies.map(code=>'<option value="'+code+'"'+(code===preferred?' selected':'')+'>'+code+'</option>').join('')+'</select></label>'+
  (attempt||recovery?(pendingInput?lines.map(row=>chargeLineHtml(row)).join(''):''):'<fieldset class="charge-options"><legend>Charge Types</legend>'+choices.map(label=>'<div><label class="charge-option"><input type="checkbox" data-charge-option> '+label+'</label>'+chargeLineHtml({description:['Other','On behalf of customer'].includes(label)?'':label,amountCents:0},label)+'</div>').join('')+'</fieldset>');
for(const option of container.querySelectorAll('[data-charge-option]')){const row=option.parentElement.nextElementSibling;const update=()=>{row.hidden=!option.checked;for(const input of row.querySelectorAll('input'))input.disabled=row.hidden;};option.addEventListener('input',update);update();}
const currency=container.querySelector('#charge-currency');$('charge-document-identity').append(currency.closest('label'));if(attempt||recovery)currency.disabled=true;container.addEventListener('click',event=>{if(event.target.hasAttribute('data-add-charge')&&container.querySelectorAll('[data-charge-line]').length<20){event.target.insertAdjacentHTML('beforebegin',chargeLineHtml({description:'',amountCents:0}));}});container.addEventListener('input',()=>{try{$('document-amount').value=(chargeValues(false).reduce((n,row)=>n+row.amountCents,0)/100).toFixed(2);$('document-status').textContent='Reference only. Finance confirms the actual charges.';}catch(error){$('document-status').textContent=error.message;}});}
    if(recovery){
      $('document-upload').disabled=Boolean(recovery.blocked)||!data.documentVersion;$('document-upload').textContent='Resume Original Upload';
      $('document-status').textContent=recovery.blocked?'The original request needs review. No new upload will be created. 原请求需核对，不会建立新上传。':'Choose the original PDF to resume the same upload. 请选择原PDF，继续原上传。';
      if(!recovery.blocked){$('document-reference').value=recovery.input.reference||'';$('document-amount').value=(recovery.input.amountCents/100).toFixed(2);$('document-deposit').checked=recovery.input.depositPayment===true;}
      $('document-reference').readOnly=true;$('document-amount').readOnly=true;$('document-invoice').disabled=true;$('document-deposit').disabled=true;document.querySelectorAll('#charge-lines input').forEach(field=>field.readOnly=true);
    }
    renderDocumentHistory();$('documents').showModal();
  }
  function chargeLineHtml(row,label=''){
    const named=label&&label!=='Other'&&label!=='On behalf of customer';
    return '<div data-charge-line class="charge-inputs"><input data-charge-description maxlength="200" aria-label="Charge description" placeholder="Describe charge" required '+(named?'hidden ':'')+'value="'+esc(row.description)+'"><input data-charge-amount aria-label="'+esc(label||'Charge')+' amount" inputmode="decimal" value="'+(row.amountCents/100).toFixed(2)+'"></div>';
  }
  function chargeValues(strict=true){
    const rows=[...document.querySelectorAll('#charge-lines [data-charge-line]:not([hidden])')];
    if(strict&&!rows.length)throw Error('Select at least one charge type.');
    return rows.map(row=>{
      const raw=row.querySelector('[data-charge-amount]').value.trim();
      if(!/^\d{1,10}(\.\d{1,2})?$/.test(raw))throw Error('Enter valid charge amounts.');
      if(strict&&Number(raw)<=0)throw Error('Enter a charge amount greater than zero for each selected type.');
      const description=row.querySelector('[data-charge-description]').value.trim();
      if(strict&&!description)throw Error('Enter a description for Other.');
      const [whole,fraction='']=raw.split('.');
      return {description,amountCents:Number(whole)*100+Number(fraction.padEnd(2,'0'))};
    });
  }
  $('document-invoice').onchange=renderDocumentHistory;
  document.addEventListener('focusout',event=>{const field=event.target;if(!(field.id==='document-amount'||field.hasAttribute('data-charge-amount')||field.name==='depositAmount'&&field.closest('#desk-details-form'))||field.disabled||field.readOnly)return;const raw=field.value.trim();if(!raw)field.value='0.00';else if(/^\d{1,10}(\.\d{1,2})?$/.test(raw))field.value=Number(raw).toFixed(2);if(field.name==='depositAmount')retainDetails();});
  $('document-file').onchange=event=>{const status=$('document-status');if(status.dataset.localFileError==='1'){status.textContent='';delete status.dataset.localFileError;}window.localDocuments.bind(event.target);};
  $('documents').addEventListener('close',()=>window.localDocuments.clear($('document-file')));
  $('document-form').onsubmit=async event=>{
    event.preventDefault();if(documentBusy||!documentContext||!data.documentVersion)return;const ctx={...documentContext},saveCompany=company,key=documentKey(ctx);let attempt=documentAttempts.get(key);documentBusy=true;$('document-upload').disabled=true;$('document-status').textContent='Uploading…';
    try{if(!attempt){const [file]=await window.localDocuments.prepared($('document-file'));if(!file||file.size>3*1024*1024||file.size<5)throw Error('Select a PDF up to 3 MiB.');const bytes=new Uint8Array(await file.arrayBuffer());if(new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-')throw Error('Select a valid PDF.');if(ctx.recovery){if(ctx.recovery.blocked)throw Error('The original request needs review.');const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(value=>value.toString(16).padStart(2,'0')).join('');if(file.size!==ctx.recovery.size||digest!==ctx.recovery.sha256)throw Error('Select the exact original PDF. The original request is retained. 请选择原PDF，原请求已保留。');}const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('File could not be read.'));reader.readAsDataURL(file);});const chargeLines=ctx.charge&&!ctx.recovery?chargeValues():null;const invoiceId=ctx.charge?'':ctx.code==='SI'?$('document-invoice').value:ctx.invoiceId,scope=ctx.charge==='STANDALONE_DN'?'CUSTOMER':ctx.charge?'INVOICE':ctx.customerScope?'CUSTOMER':ctx.desk?'DESK':invoiceId&&['SI','CN','DN','$'].includes(ctx.code)?'INVOICE':'ORDER',amountCents=ctx.charge?(chargeLines?.reduce((n,row)=>n+row.amountCents,0)??ctx.recovery.input.amountCents):['CN','DN','$'].includes(ctx.code)?Math.round(Number($('document-amount').value)*100):0;attempt=ctx.recovery?{requestId:ctx.recovery.requestId,input:{...ctx.recovery.input,base64}}:{requestId:crypto.randomUUID(),input:{version:data.documentVersion,code:ctx.code,customerId:ctx.customerId,orderId:ctx.orderId,invoiceId,scope,...(ctx.charge?{invoiceKind:ctx.charge,chargeCurrency:$('charge-currency').value,chargeLines}:{}),...(ctx.replacesDocumentId?{replacesDocumentId:ctx.replacesDocumentId}:{}),...(ctx.desk?{desk:ctx.desk,batchId:ctx.batchId}:{}),...(ctx.code==='$'?{depositPayment:$('document-deposit').checked}:{}),reference:$('document-reference').value.trim(),amountCents,base64}};documentAttempts.set(key,attempt);}
      $('document-fields').disabled=true;const result=await send('SUPPORT_DOCUMENT_SAVE_REQUEST',attempt.input,attempt.requestId);if(result.company!==saveCompany||result.requestId!==attempt.requestId||!result.documentId)throw Error('Document upload could not be confirmed.');documentAttempts.delete(key);$('documents').close();if(company===saveCompany)await load(ctx.charge==='STANDALONE_DN'?[0,4]:[4]);
    }catch(error){
      if(attempt)$('document-status').textContent='Checking the original upload…';
      if(attempt&&await checkSupportReceipt([4],saveCompany,()=>window.SupportWorkroom.confirmedDocumentAttempt(attempt,data),error.retryable===false)){documentAttempts.delete(key);$('documents').close();}
      else{if(!attempt)$('document-status').dataset.localFileError='1';$('document-status').textContent=error.message;if(attempt)$('document-upload').textContent='Retry Upload';}
    }
    finally{documentBusy=false;$('document-upload').disabled=false;}
  };
  function showInvoice(id){const invoice=data.invoices.find(row=>row.id===id);if(!invoice)return;const customer=data.customers.find(row=>row.id===invoice.customerId),body='<div class="invoice-heading"><b>'+(company==='NCT'?'North Cape Trading Sdn. Bhd.':'GHR')+'</b><h2>Sales Invoice</h2></div><p><b>'+esc(invoice.number)+'</b><br>'+esc(customer?.name||invoice.customerId)+'<br>'+day(invoice.date)+' · '+esc(invoice.currency)+'</p>'+table([['Description'],['Qty',true],['Price/Ctn',true],['Amount',true]],invoice.lines.map(line=>'<tr><td class="description"><small>'+esc(line.barcode)+'</small><strong>'+esc(line.name)+'</strong><small>'+esc(line.packing)+'</small></td><td class="num">'+number(line.quantity)+'</td><td class="num">'+number(line.sellingPriceCtn,2)+'</td><td class="num">'+number(Math.round(line.quantity*line.sellingPriceCtn*100)/100,2)+'</td></tr>'))+'<p class="invoice-total">'+esc(invoice.currency)+' '+number(invoice.amountCents/100,2)+'</p>';info('Sales Invoice',body);$('print-saved-invoice').hidden=false;$('print-saved-invoice').onclick=()=>{$('print-invoice').innerHTML=body;$('print-invoice').hidden=false;document.body.classList.add('printing-invoice');window.print();};}
  window.addEventListener('afterprint',()=>{document.body.classList.remove('printing-invoice');$('print-invoice').hidden=true;});
  const profileIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2z"/></svg>';
  function customerOrders(id){return data.orders.filter(order=>order.customerId===id&&order.lines.some(line=>line.invoicedQty<(line.orderQty??0)));}
  function pendingOrderLines(line,assignments){
    if(deskAssignmentQueue?.bulk?.moved.has(line.taskId))return [];
    const assignment=assignments.get(line.taskId);
    const parts=line.deskPortions?.length?line.deskPortions:assignment?.parts;
    if(parts?.length){
      const part=parts.find(part=>part.desk===0);
      if(!part||part.quantity<=(part.invoiced||0))return [];
      return [{...line,portionDesk:0,orderQty:part.quantity-(part.invoiced||0),deskAllocDisplay:part.allocated,
        allocQty:part.planned??part.allocated,loadedQty:part.loaded,invoicedQty:0}];
    }
    if(assignment?.desk)return [];
    return [{...line,orderQty:line.orderQty-line.invoicedQty,allocQty:Math.max(0,line.allocQty-line.invoicedQty),
      loadedQty:Math.max(0,line.loadedQty-line.invoicedQty),invoicedQty:0}];
  }
  function activeOrder(){
    const orders=data.orders.filter(row=>row.customerId===selectedCustomer),customer=data.customers.find(row=>row.id===selectedCustomer);if(!customer)return null;
    const hold=deskLock(),invoice=currentDeskInvoice(),all=orders.flatMap(row=>row.lines),open=all.filter(line=>line.invoicedQty<(line.orderQty??0));
    const frozen=invoice?invoice.lines.map(part=>{const source=all.find(row=>row.taskId===part.taskId)||{},ea=source.pricePc>0&&source.priceCtn>0?source.priceCtn/source.pricePc:null;return {...source,...part,cbm:Number.isFinite(part.cbm)&&part.cbm>0?part.cbm:null,orderQty:part.quantity,allocQty:part.quantity,loadedQty:part.quantity,invoiceReadyQty:0,invoicedQty:part.quantity,priceCtn:part.sellingPriceCtn,pricePc:ea?part.sellingPriceCtn/ea:null,currency:invoice.currency};}):null;
    const assignments=new Map(deskState().assignments.map(row=>[row.taskId,row]));
    const lines=frozen||open.flatMap(line=>{if(!activeDesk)return data.deskAvailable?pendingOrderLines(line,assignments):[];if(line.deskPortions?.length){const part=line.deskPortions.find(row=>row.desk===activeDesk);return part&&part.quantity>(part.invoiced||0)?[{...line,portionDesk:part.desk,orderQty:part.quantity-(part.invoiced||0),allocQty:Math.max(0,(part.planned??part.allocated)-(part.invoiced||0)),deskAllocDisplay:Math.max(0,part.allocated-(part.invoiced||0)),loadedQty:Math.max(0,part.loaded-(part.invoiced||0)),invoicedQty:0,invoiceReadyQty:part.invoiceReadyQty}]:[];}return taskDesk(line.taskId)===activeDesk?[line]:[];}),currencies=[...new Set(lines.map(line=>line.currency).filter(Boolean))];
    return {...(orders[0]||{}),id:'TASKS:'+selectedCustomer+':DESK:'+activeDesk,customerId:selectedCustomer,customerName:customer.name,country:customer.country||orders[0]?.country||'',port:customer.port||orders[0]?.port||'',orders,lines,currency:currencies.length===1?currencies[0]:currencies.length?currencies.join(', '):customer.currency||orders[0]?.currency||''};
  }
  function invoiceCurrency(order){const currencies=[...new Set(selectedReview(order).map(line=>line.currency))];return currencies.length===1?currencies[0]:'';}
  function canSelect(line,order){const selectedCurrency=invoiceCurrency(order);return line.invoiceReadyQty>0&&(!selectedCurrency||line.currency===selectedCurrency);}
  function chooseCustomer(id){if(id!==selectedCustomer&&['Saved','Warehouse task recalled.','Desk authorized to Warehouse.'].includes($('notice').textContent))$('notice').textContent='';deskProductQuery='';activeDesk=defaultDesk;selectedCustomer=id;$('customer-filter').value=id;selectedOrder='';selectedLines.clear();deskBulkSelection.clear();deskBulkResult='';}
  function deskState(){return data?.desks?.find(row=>row.customerId===selectedCustomer)||{company,customerId:selectedCustomer,revision:'',assignments:[],shipments:[]};}
  function deskBatch(desk=activeDesk,customerId=selectedCustomer){return data.desks?.find(row=>row.customerId===customerId)?.batches?.find(row=>row.desk===desk)?.id||'';}
  function initialDeskBatch(desk,customerId=selectedCustomer){return data.desks?.find(row=>row.customerId===customerId)?.batches?.find(row=>row.desk===desk)?.initialId||'';}
  function taskDesk(taskId){return deskState().assignments.find(row=>row.taskId===taskId)?.desk||0;}
  function deskPending(){return deskAttempts.get(company+'|'+selectedCustomer);}
  function displayedDesk(taskId){return deskAssignmentQueue?.changes.get(taskId)?.desk??taskDesk(taskId);}
  function pendingDeskRows(order){
    if(view!=='orders'||activeDesk||!order||!data.deskAvailable||data.deskMetadataVersion<2||data.delivery?.deskDeliveryVersion!==2)return [];
    const assignments=new Map(deskState().assignments.map(row=>[row.taskId,row]));
    const locked=new Set((data.deskLocks||[]).filter(hold=>hold.customerId===selectedCustomer&&(hold.status!=='ISSUED'||hold.archiveRequired===true)).flatMap(hold=>hold.taskIds||[]));
    return order.lines.flatMap(line=>{
      if(line.customerShortfall?.splitRequired||line.loadedQty>0)return [];
      const current=assignments.get(line.taskId);
      const parts=line.deskPortions?.length?line.deskPortions:current?.parts;
      if(!current?.desk&&!current?.parts&&!parts?.some(part=>part.desk>0)){
        return !locked.has(line.taskId)&&line.loadedQty===0?[line]:[];
      }
      const remainder=parts?.find(part=>part.desk===0);
      if(!remainder?.quantity||remainder.invoiced||remainder.loaded)return [];
      return [{...line,pendingParts:parts,anchorDesk:current?.desk||0}];
    });
  }
  function updateDeskBulkSelection(){
    const toggle=$('desk-bulk-all');
    if(!toggle)return;
    const rows=[...document.querySelectorAll('[data-desk-bulk-row]:enabled')];
    for(const row of rows)row.checked=deskBulkSelection.has(row.dataset.deskBulkRow);
    const visible=rows.filter(row=>!row.closest('tr').hidden);
    const count=rows.filter(row=>row.checked).length,visibleCount=visible.filter(row=>row.checked).length;
    toggle.checked=visible.length>0&&visibleCount===visible.length;
    toggle.indeterminate=visibleCount>0&&visibleCount<visible.length;
    toggle.disabled=visible.length===0;
    toggle.setAttribute('aria-label',deskProductQuery.trim()?'Select all matching Pending':'Select all Pending');
    $('desk-bulk-selected').textContent=number(count)+' selected'+(count>visibleCount?' · '+number(count-visibleCount)+' hidden by search':'');
    $('desk-bulk-selected').hidden=count===0;
    $('desk-bulk-assign').hidden=count===0;
    updateDeskAssignmentStatus();
  }
  function openDeskBulkAssignment(){
    if(view!=='orders'||activeDesk||deskAssignmentQueue||deskBusy||deskPending()||invoiceBusy)return;
    const available=[1,2,3].filter(desk=>!deskLock(desk));
    const order=activeOrder();
    const selected=pendingDeskRows(order).filter(line=>deskBulkSelection.has(line.taskId));
    if(!available.length||!selected.length)return;
    const context={company,customerId:selectedCustomer,revision:deskState().revision};
    info('Move to Desk','<form id="desk-bulk-form" class="desk-bulk-form"><p>'+esc(order.customerName)+' · '+number(selected.length)+' selected</p><label for="desk-bulk-target">Desk</label><select id="desk-bulk-target" required><option value="" selected disabled>Select a Desk</option>'+available.map(desk=>'<option value="'+desk+'">Desk '+desk+'</option>').join('')+'</select><p id="desk-bulk-status" role="status"></p><div class="desk-bulk-footer"><button type="button" data-close="information">Cancel</button><button type="submit" class="primary" disabled>Confirm</button></div></form>');
    const form=$('desk-bulk-form'),target=$('desk-bulk-target'),confirm=form.querySelector('[type="submit"]');
    target.onchange=()=>{
      confirm.disabled=!target.value;
      confirm.textContent=target.value?'Move '+number(selected.length)+(selected.length===1?' item':' items')+' to Desk '+target.value:'Confirm';
    };
    form.onsubmit=event=>{
      event.preventDefault();
      const desk=Number(target.value);
      if(!available.includes(desk))return;
      const eligible=new Set(pendingDeskRows(activeOrder()).map(line=>line.taskId));
      if(activeDesk||company!==context.company||selectedCustomer!==context.customerId||deskState().revision!==context.revision||deskAssignmentQueue||deskBusy||deskPending()||invoiceBusy||deskLock(desk)||selected.some(line=>!eligible.has(line.taskId))){
        $('desk-bulk-status').textContent='Desk assignments changed. Close and check the selected items again.';
        confirm.disabled=true;
        return;
      }
      $('information').close();
      deskBulkSelection.clear();
      deskBulkResult='';
      enqueueDeskAssignments(selected.map(line=>({taskId:line.taskId,desk,name:line.name||line.taskId,pendingOnly:true,quantity:line.orderQty})),true);
    };
  }
  function renderDeskAssignmentUpdate(mode=true){
    const scroller=document.scrollingElement;
    const scrollTop=scroller.scrollTop;
    render(mode);
    scroller.scrollTop=scrollTop;
  }
  function updateDeskAssignmentStatus(){
    const status=$('desk-assignment-status');
    if(!status)return;
    const listScroller=document.scrollingElement,position=listScroller.scrollTop;
    const queue=deskAssignmentQueue, error=queue?.error||queue?.refreshError;
    const bulk=queue?.bulk;
    const progress=bulk?number(bulk.saved)+' of '+number(bulk.total)+' saved · ':'';
    status.textContent=error
      ? progress+'Desk assignment for '+(queue.current?.name||'this customer')+' needs attention. '+error
      : queue?.changes.size ? progress+'Saving Desk assignments… '+queue.changes.size+' pending'
      : queue?.saved ? 'Saved · Refreshing Desk' : queue ? 'Refreshing Desk tasks…' : deskBulkResult;
    $('desk-assignment-controls').hidden=!queue&&!deskBulkResult;
    $('desk-assignment-retry').hidden=!error;
    $('desk-assignment-skip').hidden=!error||!queue?.current||Boolean(deskPending());
    const moveAvailable=canMoveAssignedDesk();
    for(const button of document.querySelectorAll('[data-desktop-task]'))button.disabled=!moveAvailable;
    if(listScroller.scrollTop!==position)listScroller.scrollTop=position;
  }
  async function saveQueuedDeskAssignments(retry=false,skip=false){
    const queue=deskAssignmentQueue;
    if(!queue||queue.running||queue.error&&!retry)return;
if(retry&&queue.refreshError&&!queue.error){
      queue.refreshError='';
      queue.refreshNeeded=true;
      updateDeskAssignmentStatus();
      void refreshQueuedDeskAssignments(queue);
      return;
    }
    queue.running=true;
    if(retry){
      queue.error='';
      updateDeskAssignmentStatus();
      if(!deskPending()){
        if(skip&&queue.current&&queue.changes.get(queue.current.taskId)===queue.current){
          queue.changes.delete(queue.current.taskId);
          if(queue.current.pendingOnly)queue.bulk.skipped++;
        }
        queue.current=null;
        queue.inFlight=null;
        if(!await load([1,2],true,false,true)){
          queue.error='Could not refresh the current tasks. Retry when connected.';
          queue.running=false;
          updateDeskAssignmentStatus();
          return;
        }
        renderDeskAssignmentUpdate();
      }
    }
    while(queue.changes.size&&!queue.error){
      const original=deskPending()?.input;
      if(!original){
        const limit=readCache?.results[2]?.value?.deskAssignmentBatchLimit;
        const pendingRows=queue.bulk?new Map(pendingDeskRows(activeOrder()).map(line=>[line.taskId,line])):null;
        queue.inFlight=[];
        for(const change of queue.changes.values()){
          const line=pendingRows?.get(change.taskId);
          const sourceDesk=change.pendingOnly?0:taskDesk(change.taskId);
          if(sourceDesk===change.desk||change.pendingOnly&&(!line||line.orderQty!==change.quantity||deskLock(change.desk))){
            queue.changes.delete(change.taskId);
            if(change.pendingOnly)queue.bulk.skipped++;
          }
          else if(line?.pendingParts){
            if(queue.inFlight.length)break;
            const parts=line.pendingParts.filter(part=>part.desk>0).map(({desk,quantity})=>({desk,quantity}));
            const target=parts.find(part=>part.desk===change.desk);
            if(target)target.quantity+=change.quantity;
            else parts.push({desk:change.desk,quantity:change.quantity});
            queue.inFlight.push({change,sourceDesk,split:{desk:line.anchorDesk,parts}});
            break;
          }
          else queue.inFlight.push({change,sourceDesk});
          if(queue.inFlight.length>=(Number.isSafeInteger(limit)&&limit>1?Math.min(limit,24):1))break;
        }
        if(!queue.inFlight.length)break;
      }
      const pending=queue.inFlight;
      queue.current=pending[0].change;
      queue.failedTaskId='';
      const membership={customerId:selectedCustomer,revision:deskState().revision};
      const split=pending[0].split;
      const input=original||(split?{action:'DESK_SPLIT',...membership,taskId:queue.current.taskId,...split}:pending.length>1
        ? {action:'DESK_ASSIGN_BATCH',...membership,changes:pending.map(({change:{taskId,desk}})=>({taskId,desk}))}
        : {action:'DESK_ASSIGN',...membership,taskId:queue.current.taskId,desk:queue.current.desk});
      queue.refreshNeeded=true;
      if(!await saveDeskChange(input,'desk-assignment-status',true)){
        if(input.action==='DESK_ASSIGN_BATCH'&&!deskPending())
          queue.current=pending.find(({change})=>change.taskId===queue.failedTaskId)?.change??null;
        queue.error=$('desk-assignment-status')?.textContent||'Save could not be confirmed.';
        break;
      }
      queue.saved=true;
      queue.refreshNeeded=true;
      queue.refreshError='';
      for(const {change,sourceDesk} of pending){
        if(change.pendingOnly){queue.bulk.saved++;queue.bulk.moved.add(change.taskId);}
        if(change.followPending)queue.followPending=change.taskId;
        queue.affectedDesks.add(sourceDesk);
        queue.affectedDesks.add(change.desk);
        if(queue.changes.get(change.taskId)===change)queue.changes.delete(change.taskId);
      }
      queue.current=null;
      queue.inFlight=null;
      renderDeskAssignmentUpdate();
    }
    for(const desk of queue.affectedDesks)window.DeskDelivery?.invalidate(company,selectedCustomer,desk);
    queue.affectedDesks.clear();
    queue.running=false;
    updateDeskAssignmentStatus();
    if(queue.error){if(queue.bulk)renderDeskAssignmentUpdate();else updateDeskAssignmentStatus();return;}
    if(queue.changes.size){void saveQueuedDeskAssignments();return;}
    void refreshQueuedDeskAssignments(queue);
  }
  async function refreshQueuedDeskAssignments(queue){
    if(deskAssignmentQueue!==queue||queue.refreshing||queue.running||queue.changes.size||queue.error)return;
    if(queue.refreshNeeded){
      queue.refreshNeeded=false;
      queue.refreshing=true;
      const epoch=deskReceiptEpoch;
      updateDeskAssignmentStatus();
      const refreshed=await load([1,2],true,false,true,false,queue);
      queue.refreshing=false;
      if(deskAssignmentQueue!==queue)return;
      if(epoch!==deskReceiptEpoch||queue.running||queue.changes.size){
        // A newer receipt needs its own read. A slow snapshot cannot replace it.
        queue.refreshNeeded=true;
        if(!queue.running&&!queue.error&&!queue.changes.size)void refreshQueuedDeskAssignments(queue);
        return;
      }
      if(!refreshed){
        queue.refreshError='Desk saves confirmed. Retry to refresh before opening a Warehouse task.';
        updateDeskAssignmentStatus();
        return;
      }
    }
    if(queue.refreshError||queue.error)return;
    deskAssignmentQueue=null;
    deskBusy=false;
    if(queue.bulk)deskBulkResult=number(queue.bulk.saved)+' saved'+(queue.bulk.skipped?' · '+number(queue.bulk.skipped)+' skipped':'')+'.';
    if(queue.saved)$('notice').textContent='Desk assignments saved.';
    if(queue.followPending&&view==='orders'){
      focusConfirmedPending(queue.followPending);
      return;
    }
    renderDeskAssignmentUpdate();
  }
  function focusConfirmedPending(taskId){
    deskBulkSelection.clear();
    desktopDeskFilter='all';deskProductQuery='';activeDesk=0;
    render();
    const row=document.querySelector('tr[data-task="'+CSS.escape(taskId)+'"]');
    row?.scrollIntoView({block:'center'});
    row?.querySelector('select')?.focus({preventScroll:true});
    $('notice').textContent='Moved to Pending. The customer order quantity is unchanged.';
  }
  let deskSplitDialog;
  async function openPendingCancellation(line){
    if(desktopDesk.matches)return openDesktopPendingCancellation(line);
    const input={action:'PREVIEW_PENDING_CANCEL',customerId:selectedCustomer,taskId:line.taskId,quantity:line.orderQty,revision:deskState().revision};
    const expectedCompany=company;
    const dialog=$('pending-cancellation'),body=$('pending-cancellation-body'),button=$('confirm-pending-cancel');
    body.innerHTML='<p id="cancel-pending-review" role="status">Checking current quantities…</p>';
    const target=$('cancel-pending-review');
    button.disabled=true;
    button.textContent='Cancel '+number(input.quantity)+' CTN';
    button.onclick=null;
    dialog.showModal();
    try{
      const review=await send('SUPPORT_BOOKING_SAVE_REQUEST',input);
      if(!dialog.open||target!==$('cancel-pending-review')||company!==expectedCompany||selectedCustomer!==input.customerId)return;
      if(review.company!==company||review.taskId!==line.taskId||review.customerId!==input.customerId||review.quantity!==input.quantity||!review.version)throw Error('Refresh to review the current pending quantity.');
      target.outerHTML='<div class="pending-cancel-impact"><strong>Cancel '+number(review.quantity)+' CTN</strong><span>These cartons will be removed from the customer’s order.</span></div>'+
        '<div class="pending-cancel-product"><b>'+esc(line.name)+'</b><span>'+esc(activeOrder().customerName)+' · '+esc(line.barcode)+'</span></div>'+
        '<dl class="pending-cancel-totals"><div><dt>Left on order</dt><dd>'+number(review.remaining)+' CTN</dd></div>'+
        '<div><dt>Released to stock now</dt><dd>'+number(review.released-review.returned)+' CTN</dd></div></dl>'+
        (review.returned?'<p class="pending-cancel-note">'+number(review.returned)+' CTN returned to the lending customer.</p>':'')+
        '<p class="pending-cancel-note">Any supplier cartons no longer needed for this order go to stock when received.</p>'+
        '<fieldset class="pending-cancel-reasons"><legend>Select reason</legend>'+
        '<label><input type="radio" name="pending-cancellation-reason" value="CUSTOMER_CANCELLED">Customer cancelled</label>'+
        '<label><input type="radio" name="pending-cancellation-reason" value="SUPPLY_STOPPED">Company stopped supply</label></fieldset>';
      const selectedReason=()=>body.querySelector('input[name="pending-cancellation-reason"]:checked');
      body.querySelector('fieldset').onchange=()=>{button.disabled=!selectedReason();};
      button.onclick=async()=>{
        const reason=selectedReason();
        if(button.disabled||!reason||deskBusy||deskPending())return;
        button.disabled=true;dialog.close();
        if(await saveDeskChange({...input,action:'CANCEL_PENDING',reason:reason.value,confirmCancelled:true,version:review.version}))await load([0,1,2]);
      };
    }catch(error){if(target===$('cancel-pending-review'))target.textContent=error.message;}
  }
  function openDesktopPendingCancellation(line){
    const dialog=$('pending-cancellation'),body=$('pending-cancellation-body'),confirm=$('confirm-pending-cancel');
    const scope={customerId:selectedCustomer,taskId:line.taskId,revision:deskState().revision};
    const expectedCompany=company;
    const current=()=>dialog.open&&company===expectedCompany&&selectedCustomer===scope.customerId&&deskState().revision===scope.revision;
    body.innerHTML=`<div class="pending-cancel-product"><b>${esc(line.name)}</b><span>Pending · ${number(line.orderQty)} CTN</span></div>
      <label class="pending-cancel-quantity">Cancel quantity <input type="number" min="1" max="${line.orderQty}" step="1" inputmode="numeric" ${line.orderQty===1?'value="1"':''}></label>
      <button type="button" data-preview-cancel>Review cancellation</button><div data-cancel-preview aria-live="polite"></div>`;
    const field=body.querySelector('input'),previewButton=body.querySelector('[data-preview-cancel]'),result=body.querySelector('[data-cancel-preview]');
    const selectedReason=()=>result.querySelector('input:checked');
    let reviewed=null;
    function reset(){
      reviewed=null;result.replaceChildren();confirm.disabled=true;confirm.textContent='Confirm cancellation';
      previewButton.disabled=!Number.isSafeInteger(field.valueAsNumber)||field.valueAsNumber<1||field.valueAsNumber>line.orderQty;
    }
    field.oninput=reset;
    field.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();previewButton.click();}};
    previewButton.onclick=async()=>{
      reset();
      if(!current()||previewButton.disabled)return;
      const input={...scope,quantity:field.valueAsNumber,action:'PREVIEW_PENDING_CANCEL'};
      field.disabled=true;previewButton.disabled=true;result.textContent='Checking current quantities…';
      try{
        const summary=await send('SUPPORT_BOOKING_SAVE_REQUEST',input);
        if(!current()||!body.contains(field))return;
        if(summary.company!==company||summary.customerId!==scope.customerId||summary.taskId!==scope.taskId||summary.quantity!==input.quantity||
          summary.pendingBefore!==line.orderQty||summary.pendingRemaining!==line.orderQty-input.quantity||!summary.version)throw Error('Pending has changed. Reopen this line to review it.');
        reviewed={...input,version:summary.version};
        result.innerHTML=`<dl class="pending-cancel-totals"><div><dt>Cancel</dt><dd>${number(summary.quantity)} CTN</dd></div>
          <div><dt>Pending after cancellation</dt><dd>${number(summary.pendingRemaining)} CTN</dd></div>
          <div><dt>Left on customer order</dt><dd>${number(summary.remaining)} CTN</dd></div>
          <div><dt>Released to stock now</dt><dd>${number(summary.released-summary.returned)} CTN</dd></div></dl>
          ${summary.returned?'<p>'+number(summary.returned)+' CTN returned to the lending customer.</p>':''}
          <fieldset class="pending-cancel-reasons"><legend>Select reason</legend>
            <label><input type="radio" name="pending-cancellation-reason" value="CUSTOMER_CANCELLED">Customer cancelled</label>
            <label><input type="radio" name="pending-cancellation-reason" value="SUPPLY_STOPPED">Company stopped supply</label>
          </fieldset>`;
        result.querySelector('fieldset').onchange=()=>{confirm.disabled=!current()||!selectedReason();};
      }catch(error){if(current()&&body.contains(field))result.textContent=error.message;}
      finally{field.disabled=false;previewButton.disabled=false;}
    };
    confirm.onclick=async()=>{
      const reason=selectedReason();
      if(!current()||confirm.disabled||!reviewed||!reason||deskBusy||deskPending())return;
      confirm.disabled=true;dialog.close();
      if(await saveDeskChange({...reviewed,action:'CANCEL_PENDING',reason:reason.value,confirmCancelled:true}))await load([0,1,2]);
    };
    reset();dialog.showModal();
    if(line.orderQty===1)previewButton.click();
  }
  function openDeskSplit(taskId){
    const line=data.orders.flatMap(order=>order.lines).find(line=>line.taskId===taskId);if(!line||deskBusy||deskPending())return;
    if(line.customerShortfall?.splitRequired)return openPurchaseSplit(line);
    const assignment=deskState().assignments.find(row=>row.taskId===taskId),total=line.orderQty-line.invoicedQty,parts=line.deskPortions?.length?line.deskPortions:assignment?.parts||[{desk:assignment?.desk||0,quantity:total}];
    const unassigned=Math.max(0,(parts.find(part=>part.desk===0)?.quantity||0)-(parts.find(part=>part.desk===0)?.invoiced||0));
    const sources=parts.filter(part=>part.desk>0&&part.quantity>(part.invoiced||0));
    if(!sources.length&&!unassigned)return;
    if(!deskSplitDialog){deskSplitDialog=document.createElement('dialog');deskSplitDialog.className='desk-split-dialog';document.body.append(deskSplitDialog);}
    const currentQty=part=>part.quantity-(part.invoiced||0);
    const scope={company,customerId:selectedCustomer,revision:deskState().revision};
    const quantityScope={company,customer:selectedCustomer,revision:scope.revision};
    let quantityState=sources.length?'loading':'ready';
    const destinations=[1,2,3].filter(desk=>!deskLock(desk)&&!(sources.length===1&&sources[0].desk===desk));
    deskSplitDialog.setAttribute('aria-labelledby','desk-split-title');
    deskSplitDialog.innerHTML=`<form>
      <header class="dialog-header"><h2 id="desk-split-title">Split shipment 分批出货</h2><button type="button" data-close aria-label="Close">×</button></header>
      <div class="split-body"><b>${esc(line.name)}</b>
      ${sources.length?`<div class="split-quantities">
        <div class="split-quantity-row split-quantity-head"><span>Desk</span><span>Current Qty <small>原数量</small></span><span>Keep in Desk <small>保留数量</small></span></div>
        ${sources.map(part=>`<div class="split-quantity-row">
          <span>Desk ${part.desk}</span><strong>${number(currentQty(part))} CTN</strong>
          <input aria-label="Keep in Desk ${part.desk} 保留数量" data-part="${part.desk}" type="number" inputmode="numeric" step="1" value="${currentQty(part)}">
        </div>`).join('')}
      </div>`:''}
      ${unassigned?`<details><summary>Assign pending 安排待办 · ${number(unassigned)} CTN</summary><label>Qty<input data-assign-qty type="number" min="0" max="${unassigned}" step="1" value="0"></label><label>Desk<select data-assign-desk><option value="">Choose Desk</option>${[1,2,3].map(desk=>'<option value="'+desk+'">Desk '+desk+'</option>').join('')}</select></label></details>`:''}
      ${sources.length&&destinations.length?`<div data-direct-split hidden>
        <label class="split-quantity-row"><span>Move split cartons to</span><select data-split-destination>
          <option value="0">Pending</option>${destinations.map(desk=>'<option value="'+desk+'">Desk '+desk+'</option>').join('')}</select>
          <output data-split-destination-total aria-live="polite"></output>
        </label>
      </div>`:''}
      <div class="split-pending"><span>Pending after split <small>拆分后待安排</small></span><strong id="split-pending-qty" aria-live="polite"></strong></div>
      <p id="split-status" role="status"></p></div>
      <footer><button type="button" data-close>Cancel 取消</button><button type="submit" class="primary">Confirm 确认</button></footer>
    </form>`;
    const form=deskSplitDialog.querySelector('form'),button=form.querySelector('[type=submit]');let saving=false;
    const fields=()=>[...form.querySelectorAll('[data-part]')];
    const locked=input=>input.min===input.max||data.deskLocks.some(lock=>lock.customerId===selectedCustomer&&lock.desk===Number(input.dataset.part)&&(lock.status!=='ISSUED'||lock.archiveRequired===true));
    for(const input of fields()){
      const desk=Number(input.dataset.part),part=parts.find(row=>row.desk===desk);
      const relevant=(data.delivery?.lists||[]).filter(list=>list.customerId===selectedCustomer&&list.desk?.number===desk&&!['DRAFT','CANCELLED'].includes(list.status));
      const warehouseLines=relevant.flatMap(list=>list.lines.filter(item=>item.taskId===taskId));
      const reportedTotal=key=>warehouseLines.length&&warehouseLines.every(row=>Number.isSafeInteger(row[key])&&row[key]>=0)
        ?warehouseLines.reduce((total,row)=>total+row[key],0):null;
      const loaded=reportedTotal('loaded'),packed=reportedTotal('packed');
      if(loaded>0)input.dataset.loaded=String(loaded);
      if(packed>0)input.dataset.packed=String(packed);
      const floor=relevant.reduce((sum,list)=>{
        const row=list.lines.find(item=>item.taskId===taskId);
        if(!row)return sum;
        const adjustable=list.currentAuthorization===true&&!row.resolution?.revision&&(!row.loadedConfirmedAt||row.loaded===row.quantity);
        const carry=adjustable&&list.packingWorkflow===2&&!list.batchLoadedAt&&!row.loadedConfirmedAt&&!row.containerCheck&&!row.packingWarning;
        return sum+(adjustable?Math.max(row.loaded||0,carry?0:row.packed||0):(row.resolution?.maximum??row.quantity));
      },0);
      input.max=String(currentQty(part));
      const movable=Math.max(0,part.quantity-Math.max(floor,part.invoiced||0));
      input.min=String(currentQty(part)-movable);
      input.disabled=locked(input);
    }
    const splitTotal=()=>fields().reduce((sum,input)=>sum+Number(input.max)-Number(input.value),0);
    const assignQty=()=>Number(form.querySelector('[data-assign-qty]')?.value||0),assignDesk=()=>Number(form.querySelector('[data-assign-desk]')?.value||0);
    const directWrap=form.querySelector('[data-direct-split]'),destination=form.querySelector('[data-split-destination]');
    const directDesk=()=>splitTotal()>0?Number(destination?.value||0):0;
    const preview=()=>{
      const split=splitTotal(),assign=assignQty(),target=directDesk();
      if(directWrap)directWrap.hidden=!(split>0);
      const destinationPart=parts.find(part=>part.desk===target);
      const reducesDestination=target&&fields().some(input=>Number(input.dataset.part)===target&&Number(input.value)<Number(input.max));
      const movesPacked=target&&fields().some(input=>{
        const part=parts.find(row=>row.desk===Number(input.dataset.part));
        return Number(input.value)+(part?.invoiced||0)<Number(input.dataset.packed||0);
      });
      const stale=target&&(scope.company!==company||scope.customerId!==selectedCustomer||scope.revision!==deskState().revision);
      const valid=Number.isSafeInteger(assign)&&assign>=0&&assign<=unassigned&&fields().every(input=>{
        const keep=Number(input.value);
        return input.value.trim()&&Number.isSafeInteger(keep)&&keep>=Number(input.min)&&keep<=Number(input.max);
      });
      form.querySelector('#split-pending-qty').textContent=valid?number(unassigned+(target?0:split)-assign)+' CTN':'—';
      if(destination)form.querySelector('[data-split-destination-total]').textContent=valid&&target
        ?number((destinationPart?currentQty(destinationPart):0)+split+(assignDesk()===target?assign:0))+' CTN after split':'';

      const blocked=fields().find(input=>input.value.trim()&&Number.isSafeInteger(Number(input.value))&&Number(input.value)>=0&&Number(input.value)<Number(input.min));
      const status=form.querySelector('#split-status');
      if(quantityState!=='ready'||!deskQuantityScopeCurrent(quantityScope)){
        status.textContent=quantityState==='loading'?quantityOptionsLoading:quantityOptionsUnavailable;
        status.dataset.quantityNotice='true';
      }else if(valid&&target&&(movesPacked||reducesDestination||deskLock(target)||stale)){
        status.textContent=stale?'Desk details changed. Close this window and refresh before splitting.':deskLock(target)
          ?'Choose a Desk that is available.'
          :reducesDestination?'Choose a destination Desk whose quantity you are keeping.'
          :'Keep already packed cartons on their current Desk.';
        status.dataset.quantityNotice='true';
      }else if(blocked){
        const keep=Number(blocked.value),desk=blocked.dataset.part;
        const part=parts.find(item=>item.desk===Number(desk)),totalKeep=keep+(part?.invoiced||0);
        status.textContent=Number(blocked.dataset.loaded)>totalKeep
          ?'Desk '+desk+' · '+blocked.dataset.loaded+' CTN already loaded. Review loading before reducing this Desk.'
          :Number(blocked.dataset.packed)>totalKeep
            ?'Desk '+desk+' · '+blocked.dataset.packed+' CTN already packed. The current packing record keeps these cartons on this Desk.'
            :'Desk '+desk+' · Minimum remaining quantity: '+blocked.min+' CTN.';
        status.dataset.quantityNotice='true';
      }else{
        const movedPacked=fields().reduce((n,input)=>n+Math.max(0,Number(input.dataset.packed||0)-Number(input.value)-(parts.find(p=>p.desk===Number(input.dataset.part))?.invoiced||0)),0);
        if(valid&&!target&&movedPacked&&!assign){
          status.textContent=movedPacked+' packed CTN move to Pending with their packing record.';
          status.dataset.quantityNotice='true';
        }else if(status.dataset.quantityNotice){status.textContent='';delete status.dataset.quantityNotice;}
      }
      button.disabled=quantityState!=='ready'||!deskQuantityScopeCurrent(quantityScope)||!valid||split+assign<=0||(assign>0&&![1,2,3].includes(assignDesk()))||
        Boolean(target&&(!destinations.includes(target)||deskLock(target)||movesPacked||reducesDestination||stale));
    };
    destination?.addEventListener('change',preview);
    form.querySelector('[data-assign-qty]')?.addEventListener('input',preview);form.querySelector('[data-assign-desk]')?.addEventListener('change',preview);
    fields().forEach(input=>input.oninput=preview);form.querySelectorAll('[data-close]').forEach(close=>close.onclick=()=>{if(!saving&&!deskPending())deskSplitDialog.close();});deskSplitDialog.oncancel=event=>{if(saving||deskPending())event.preventDefault();};
    form.onsubmit=async event=>{event.preventDefault();if(saving)return;const retained=deskPending();if(!retained)preview();if(button.disabled)return;saving=true;button.disabled=true;
      const moved=splitTotal(),next=parts.filter(part=>part.desk!==0).map(part=>{
        const keep=form.querySelector('[data-part="'+part.desk+'"]');
        return {desk:part.desk,quantity:keep?Number(keep.value)+(part.invoiced||0):part.quantity};
      });
      const target=directDesk();
      const addToDesk=(desk,quantity)=>{
        const part=next.find(row=>row.desk===desk);
        if(part)part.quantity+=quantity;else next.push({desk,quantity});
      };
      if(target)addToDesk(target,moved);
      if(assignQty())addToDesk(assignDesk(),assignQty());
      next.push({desk:0,quantity:(parts.find(part=>part.desk===0)?.quantity||0)+(target?0:moved)-assignQty()});if(destination)destination.disabled=true;fields().forEach(input=>input.disabled=true);form.querySelector('[data-assign-qty]')?.setAttribute('disabled','');form.querySelector('[data-assign-desk]')?.setAttribute('disabled','');
      const ok=await saveDeskChange(retained?.input||{action:'DESK_SPLIT',customerId:selectedCustomer,taskId,desk:assignment?.desk||0,revision:deskState().revision,parts:next.filter(part=>part.quantity>0)},'split-status');saving=false;button.disabled=false;
      if(ok){deskSplitDialog.close();await load([0,1,2]);}else if(deskPending())button.textContent='Retry same save 重试本次保存';else{if(destination)destination.disabled=false;fields().forEach(input=>input.disabled=locked(input));preview();}
    };preview();deskSplitDialog.showModal();
    if(sources.length){
      void Promise.all(sources.map(part=>readDeskQuantityOptions(quantityScope,taskId,part.desk,currentQty(part))))
        .then(()=>{quantityState='ready';},()=>{quantityState='failed';})
        .then(()=>{if(form.isConnected&&deskSplitDialog.open&&!saving)preview();});
    }
  }
  function openPurchaseSplit(line){
    const {received,demand,revision,stage,splitQuantity=received,purchaseSourcingReason}=line.customerShortfall;
    const sourcing=stage==='SOURCING';
    const reason=sourcing&&purchaseSourcingReason?'<p><strong>Purchase reason</strong><br>'+esc(purchaseSourcingReason)+'</p>':'';
    const remaining=demand-splitQuantity;
    const details=sourcing?'Purchase stopped sourcing. '+number(splitQuantity)+' CTN have confirmed coverage, including '+number(received)+' CTN physically received. The remaining '+number(remaining)+' CTN will stay unassigned. Shipment still requires physical stock.':
      'Purchase stopped waiting for the supplier. '+number(received)+' CTN can be arranged for this shipment. The remaining '+number(remaining)+' CTN will appear in To Do.<br><small>Purchase 通知不再等货。已收到 '+number(received)+' 箱，可安排本批出货。余下 '+number(remaining)+' 箱本批无法出货，拆单后进入待办列表。</small>';
    const current=taskDesk(line.taskId);
    const desk=current||[1,2,3].find(number=>!deskLock(number));
    if(!desk||deskLock(desk)){$('notice').textContent='No Desk is available for this split 当前没有可拆分的 Desk。';return;}
    if(!deskSplitDialog){deskSplitDialog=document.createElement('dialog');deskSplitDialog.className='desk-split-dialog';document.body.append(deskSplitDialog);}
    deskSplitDialog.setAttribute('aria-labelledby','desk-split-title');
    deskSplitDialog.innerHTML='<form><header class="dialog-header"><h2 id="desk-split-title">Split shipment 分批出货</h2></header><div class="split-body"><b>'+esc(line.name)+'</b>'+reason+'<p>'+details+'</p><div class="split-pending"><span>Desk '+desk+' 本批</span><strong>'+number(splitQuantity)+' CTN</strong></div><div class="split-pending"><span>Unassigned 未分配</span><strong>'+number(remaining)+' CTN</strong></div><p id="split-status" role="status"></p></div><footer><button type="button" data-close>Cancel 取消</button><button type="submit" class="primary">Confirm split 确认拆单</button></footer></form>';
    const form=deskSplitDialog.querySelector('form'),button=form.querySelector('[type=submit]');
    const quantityScope={company,customer:line.customerId,revision:deskState().revision};
    const portions=line.deskPortions?.filter(part=>part.desk>0&&part.quantity>(part.invoiced||0));
    const assigned=portions?.length?portions:current?[{desk:current,quantity:line.orderQty,invoiced:line.invoicedQty}]:[];
    let quantityReady=!assigned.length;
    const status=form.querySelector('#split-status');
    if(!quantityReady&&!deskPending()){
      button.disabled=true;status.textContent=quantityOptionsLoading;
    }
    const canClose=()=>!deskBusy&&!deskPending();
    form.querySelector('[data-close]').onclick=()=>{if(canClose())deskSplitDialog.close();};
    deskSplitDialog.oncancel=event=>{if(!canClose())event.preventDefault();};
    form.onsubmit=async event=>{
      event.preventDefault();if(deskBusy||button.disabled||(!deskPending()&&(!quantityReady||!deskQuantityScopeCurrent(quantityScope))))return;
      button.disabled=true;
      const input=deskPending()?.input||{action:'DESK_SPLIT',customerId:line.customerId,taskId:line.taskId,desk,revision:deskState().revision,shortfallRevision:revision,parts:[{desk,quantity:splitQuantity},{desk:0,quantity:remaining}]};
      const ok=await saveDeskChange(input,'split-status');
      if(ok){deskSplitDialog.close();await load([0,1,2]);return;}
      button.disabled=false;
      if(deskPending())button.textContent='Retry same save 重试本次保存';
      else {const message=form.querySelector('#split-status').textContent;deskSplitDialog.close();await load([0,1,2]);if(message)$('notice').textContent=message;}
    };
    deskSplitDialog.showModal();
    if(assigned.length&&!deskPending()){
      void Promise.all(assigned.map(part=>readDeskQuantityOptions(quantityScope,line.taskId,part.desk,part.quantity-(part.invoiced||0))))
        .then(()=>{
          if(!form.isConnected||!deskSplitDialog.open)return;
          quantityReady=true;button.disabled=false;status.textContent='';
        }).catch(()=>{if(form.isConnected&&deskSplitDialog.open)status.textContent=quantityOptionsUnavailable;});
    }
  }
  async function saveDeskChange(input,statusId='notice',backgroundAssignment=false){
    if(deskBusy&&!backgroundAssignment)return false;const saveCompany=company,customerId=input.customerId,key=company+'|'+customerId;let attempt=deskAttempts.get(key);
    if(!attempt){attempt={requestId:crypto.randomUUID(),input};deskAttempts.set(key,attempt);}deskBusy=true;
    if(!backgroundAssignment)render();
    const status=$(statusId);if(status&&!backgroundAssignment)status.textContent='Saving Desk details…';
    try{
      const result=await send('SUPPORT_BOOKING_SAVE_REQUEST',attempt.input,attempt.requestId),archive=attempt.input.action==='DESK_ARCHIVE';
      if(result.noChange===true&&!archive&&attempt.input.action==='DESK_SHIPMENT'
        &&result.company===saveCompany&&result.requestId===attempt.requestId
        &&result.deskState?.customerId===customerId&&result.deskState.company===saveCompany
        &&result.deskState.revision===attempt.input.revision){
        deskAttempts.delete(key);
        detailsDrafts.delete(saveCompany+'|'+customerId+'|'+attempt.input.desk);
        if(company===saveCompany&&selectedCustomer===customerId)$('notice').textContent='No changes to save.';
        return true;
      }
      if(result.company!==saveCompany||result.requestId!==attempt.requestId||archive&&result.archivedInvoiceId!==attempt.input.invoiceId||result.deskState?.customerId!==customerId||!result.deskState.revision||!Array.isArray(result.deskState.assignments)||!Array.isArray(result.deskState.shipments)||result.deskState.company!==saveCompany)throw Error('Desk save could not be confirmed. Retry the same save.');
      deskAttempts.delete(key);
      if(company===saveCompany&&data){
        const priorDesk=data.desks.find(row=>row.customerId===customerId);
        if(!archive||!priorDesk||priorDesk.revision===attempt.input.revision||priorDesk.revision===result.deskState.revision){
          deskReceiptEpoch++;
          if(priorDesk?.batches){result.deskState.batches=priorDesk.batches.map(batch=>({...batch,...result.deskState.batches?.find(saved=>saved.desk===batch.desk)}));}
          data.desks=data.desks.filter(row=>row.customerId!==customerId).concat(result.deskState);
          if(readCache?.company===company&&readCache.results[2].status==='fulfilled')readCache.results[2].value.desks=data.desks;
        }
        detailsDrafts.delete(saveCompany+'|'+customerId+'|'+attempt.input.desk);
        if(!backgroundAssignment){
          window.DeskDelivery?.invalidate(saveCompany,customerId,attempt.input.desk);
          if(selectedCustomer===customerId)$('notice').textContent='Saved';
        }
      }
      return true;
    }
    catch(error){
      if(backgroundAssignment&&deskAssignmentQueue)deskAssignmentQueue.failedTaskId=error.failedTaskId;
      const rejected=/Desk details changed|Select an active customer task|Enter valid shipment|Enter valid Desk|New shipment dates|Select Last Gate In|Desk deposit currency|Select a customer|Desk is locked|valid SO|whole customer demand|split form|existing delivery remainder|Issued Desk batch changed|authorized to Warehouse|locked by its Sales Invoice|Confirmed, loaded or invoiced|authorization is still processing|Complete receiving for every line/.test(error.message)||error.retryable===false;
      if(rejected)deskAttempts.delete(key);
      else if(company===saveCompany){
        if(status&&$(statusId)===status)status.textContent='Checking the original Desk save…';
        for(const delay of [0,5000,15000,45000]){
          if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
          if(company!==saveCompany||document.hidden||navigator.onLine===false)break;
          let receipt;
          try{receipt=await send('SUPPORT_DESK_STATUS_REQUEST',{saveRequestId:attempt.requestId,customerId,revision:attempt.input.revision,action:attempt.input.action});}catch(_){}
          if(company!==saveCompany)break;
          if(receipt?.ok===true&&receipt.company===saveCompany&&receipt.requestId===attempt.requestId&&receipt.customerId===customerId){
            if(!backgroundAssignment){
              deskAttempts.delete(key);
              window.DeskDelivery?.invalidate(saveCompany,customerId,attempt.input.desk);
            }
            detailsDrafts.delete(saveCompany+'|'+customerId+'|'+attempt.input.desk);
            const refreshed=await load(attempt.input.action==='DESK_ARCHIVE'?[0,1,2,3]:attempt.input.action==='CANCEL_PENDING'?[0,1,2]:[1,2],true,false,backgroundAssignment);
            if(backgroundAssignment){
              if(!refreshed||deskState().revision===attempt.input.revision){
                if($(statusId))$(statusId).textContent='Original save confirmed. Refresh is needed before saving another row.';
                return false;
              }
              deskAttempts.delete(key);
            }
            if(!backgroundAssignment&&company===saveCompany&&selectedCustomer===customerId)$('notice').textContent='Saved';
            return true;
          }
        }
      }
      if($(statusId)&&(backgroundAssignment||$(statusId)===status))$(statusId).textContent=error.message;return false;}
    finally{if(!backgroundAssignment){deskBusy=false;render();if(referenceEdit?.waiting){referenceEdit.waiting=false;queueMicrotask(()=>saveReferenceDraft());}}}
  }
  function openDeskBooking(){
    const order=activeOrder();if(!order||activeDesk===0||!data.deskAvailable||deskLock())return;
    bookingOrder='DESK:'+selectedCustomer+':'+activeDesk;const retained=deskPending(),value=retained?.input.action==='DESK_SHIPMENT'?retained.input:deskState().shipments.find(row=>row.desk===activeDesk)||{};
    $('booking-order').textContent=order.customerName+' · Desk '+activeDesk;document.querySelectorAll('input[name="transport"]').forEach(input=>input.checked=input.value===value.transport);
    $('booking-date').value=value.date||'';$('booking-date').min=value.date&&value.date<planningToday()?value.date:planningToday();$('booking-arrival').min=value.arrival&&value.arrival<planningToday()?value.arrival:planningToday();$('booking-arrival-label').hidden=false;$('booking-arrival').value=value.arrival||'';$('booking-fields').disabled=Boolean(retained)||deskBusy;$('booking-save').disabled=deskBusy;
    $('booking-save').textContent=retained?'Retry Save':'Save';$('booking-status').textContent=retained?'The earlier Desk save is not confirmed. Retry the same save. 上次工作台保存未确认，请重试。':'';$('booking').showModal();
  }
  function detailsKey(){return company+'|'+selectedCustomer+'|'+activeDesk+'|'+deskBatch(activeDesk);}
  function detailsValues(order){const references=deskReferences(order),shipment=deskState().shipments.find(row=>row.desk===activeDesk)||{};return {poNo:references.poNo,soNo:references.soNo,depositAmount:references.depositAmountCents===null||references.depositAmountCents===undefined?'':(references.depositAmountCents/100).toFixed(2),depositDate:references.depositDate||'',transport:shipment.transport||'',date:shipment.date||'',lastGateIn:shipment.lastGateIn||'',departureDate:shipment.departureDate||'',arrival:shipment.arrival||'',invoiceNoDraft:references.invoiceNoDraft||''};}
  function inputFromDetails(values,order){const raw=values.depositAmount.trim();if(raw&&!/^(?:\d+|\d*\.\d{1,2})$/.test(raw))throw Error('Enter a deposit amount with up to two decimal places.');const [whole,fraction='']=raw.split('.'),depositAmountCents=raw?Number(whole||0)*100+Number((fraction+'00').slice(0,2)):null;return {action:'DESK_SHIPMENT',customerId:selectedCustomer,desk:activeDesk,revision:deskState().revision,transport:values.transport,date:values.date,arrival:values.arrival,lastGateIn:values.lastGateIn,departureDate:values.departureDate,details:{poNo:values.poNo.trim(),soNo:values.soNo.trim(),invoiceNoDraft:values.invoiceNoDraft.trim(),depositAmountCents,depositDate:values.depositDate,depositCurrency:depositAmountCents===null?'':order.currency}};}
  function openDetails(section,opener){
    const shipment=section==='shipment';$('desk-details').dataset.section=section;$('desk-details').querySelector('h2').textContent=shipment?'Shipment Details':'Order Details';const order=activeOrder();if(!order||!activeDesk||deskLock()||deskBusy)return;detailOpener=opener;const key=detailsKey(),values=detailsDrafts.get(key)||detailsValues(order);detailsContext={company,customerId:selectedCustomer,desk:activeDesk,key,original:detailsValues(order)};dialogCustomer('desk-details-context',order.customerName,'Desk '+activeDesk);for(const input of $('desk-details-form').elements)if(input.name){input.disabled=(input.closest('section')===input.closest('fieldset')?.lastElementChild)!==shipment;input.value=values[input.name]??'';if(input.name==='depositAmount'){input.dataset.moneyUnset=input.value.trim()?'0':'1';if(!input.value.trim())input.value='0.00';input.oninput=()=>{input.dataset.moneyUnset=input.value.trim()?'0':'1';};}}showPlanningControls(values,shipment);$('desk-details-fields').disabled=Boolean(deskPending());$('desk-details-status').textContent=deskPending()?'The earlier save is unconfirmed. Retry the original save before editing.':shipment?'':'Deposit is recorded for this Desk only; it does not post a financial receipt. 订金资料不自动入账。';updateDeskDetailsSave(values,order);$('desk-details').showModal();$(section==='shipment'?'details-transport':'details-po').focus();}
  function showPlanningControls(values,shipment){
    const gateDate=$('gate-date'),hour=$('gate-hour'),minute=$('gate-minute'),legacy=$('gate-legacy-minute');
    const value=values.lastGateIn||'';
    const oldMinute=value.slice(14,16);
    legacy.value=/^(00|15|30|45)$/.test(oldMinute)?'':oldMinute;legacy.textContent=legacy.value;
    gateDate.value=value.slice(0,10);hour.value=value.slice(11,13);minute.value=oldMinute;
    $('gate-booked-by').value=deskState().shipments.find(row=>row.desk===activeDesk)?.bookedBy||'';
    for(const field of [gateDate,hour,minute])field.disabled=!shipment;
    const fields=$('desk-details-form').elements,today=planningToday();
    for(const key of ['date','departureDate','arrival'])fields[key].min=today;
    gateDate.min=today;
  }
  function validatePlanningDetails(values,saved){
    const form=$('desk-details-form'),gateDate=$('gate-date'),hour=$('gate-hour'),minute=$('gate-minute');
    if(!gateDate.disabled&&gateDate.value&&(!hour.value||!minute.value))throw Error('Select an hour and minutes for Last Gate In.');
    const today=planningToday();
    for(const key of ['date','departureDate','arrival','lastGateIn']){
      const field=key==='lastGateIn'?gateDate:form.elements[key],value=values[key]||'';
      if(field.disabled)continue;
      if(field.validity.badInput||field.validity.rangeOverflow)throw Error('Enter a valid shipment date.');
      if(value&&value!==saved[key]&&value.slice(0,10)<today)throw Error('Select today or a future shipment date.');
    }
    if(values.lastGateIn&&values.lastGateIn!==saved.lastGateIn&&!/:(00|15|30|45)$/.test(values.lastGateIn))throw Error('Select Last Gate In minutes 00, 15, 30 or 45.');
    const deposit=form.elements.depositAmount;
    if(!deposit.disabled&&!deposit.checkValidity())throw Error('Enter a valid deposit amount.');
    const depositDate=form.elements.depositDate;
    if(!depositDate.disabled&&!depositDate.checkValidity())throw Error('Enter a valid deposit date.');
  }
  function retainDetails(){if(!detailsContext||$('desk-details-fields').disabled)return;const values={...detailsValues(activeOrder()),...Object.fromEntries(new FormData($('desk-details-form')))},deposit=$('desk-details-form').elements.namedItem('depositAmount');if(!deposit.disabled&&deposit.dataset.moneyUnset==='1'&&Number(deposit.value)===0)values.depositAmount='';const gateDate=$('gate-date'),hour=$('gate-hour').value,minute=$('gate-minute').value;if(!gateDate.disabled)values.lastGateIn=gateDate.value&&hour&&minute?gateDate.value+'T'+hour+':'+minute:'';values.invoiceNoDraft=detailsDrafts.get(detailsContext.key)?.invoiceNoDraft||detailsValues(activeOrder()).invoiceNoDraft;detailsDrafts.set(detailsContext.key,values);updateDeskDetailsSave(values,activeOrder());}
  function sameDeskDetails(values,original,order){
    return JSON.stringify(inputFromDetails(values,order))===JSON.stringify(inputFromDetails(original,order));
  }
  function updateDeskDetailsSave(values,order){
    const button=$('desk-details-form').querySelector('[type="submit"]');
    let unchanged=false;
    try{unchanged=sameDeskDetails(values,detailsContext.original,order);}catch(_){}
    button.disabled=deskBusy||(!deskPending()&&unchanged);
  }
  $('desk-details-fields').addEventListener('input',retainDetails);$('desk-details-fields').addEventListener('change',retainDetails);
  $('desk-details-form').onsubmit=event=>{event.preventDefault();if(deskBusy||!detailsContext)return;const order=activeOrder();retainDetails();try{if(!deskPending()){const values=detailsDrafts.get(detailsContext.key);if(sameDeskDetails(values,detailsContext.original,order))return;validatePlanningDetails(values,detailsValues(order));}const input=deskPending()?.input||inputFromDetails(detailsDrafts.get(detailsContext.key),order);detailsContext.submitted=true;$('desk-details').close();saveDeskChange(input);}catch(error){$('desk-details-status').textContent=error.message;}};
  $('desk-details').addEventListener('close',()=>{if(detailsContext&&!detailsContext.submitted&&!deskPending())detailsDrafts.delete(detailsContext.key);});
  function deskReceiptsComplete(order){
    return Boolean(activeDesk&&order?.lines.length&&data?.delivery?.receiptReadiness?.some(row=>row.customerId===selectedCustomer&&row.desk===activeDesk&&row.batchId===deskBatch()&&row.revision===deskState().revision));
  }
  function openInvoiceNumber(opener){const order=activeOrder();if(!order||!activeDesk||deskLock()||deskBusy||!deskReceiptsComplete(order))return;detailOpener=opener;detailsContext={company,customerId:selectedCustomer,desk:activeDesk,key:detailsKey()};dialogCustomer('desk-invoice-context',order.customerName,'Desk '+activeDesk);$('desk-invoice-input').value=deskReferences(order).invoiceNoDraft||company+'-INV-';$('desk-invoice-status').textContent='Number draft only. Formal invoice review and locking remain required. 此处只记录待开票号码。';$('desk-invoice-review').disabled=Boolean(deskPending())||!order.lines.length||order.lines.some(line=>line.invoiceReadyQty<(line.orderQty-line.invoicedQty));updateDeskInvoiceSave();$('desk-invoice-number').showModal();$('desk-invoice-input').focus();}
  function deskInvoiceDraft(){
    const number=$('desk-invoice-input').value.trim();
    return number===company+'-INV-'?'':number;
  }
  function updateDeskInvoiceSave(){
    $('desk-invoice-form').querySelector('[type="submit"]').disabled=deskBusy||(!deskPending()
      &&deskInvoiceDraft()===(deskReferences(activeOrder()).invoiceNoDraft||''));
  }
  $('desk-invoice-input').addEventListener('input',updateDeskInvoiceSave);
  $('desk-invoice-form').onsubmit=async event=>{
    event.preventDefault();
    if(deskBusy||!detailsContext)return;
    const order=activeOrder();
    if(!deskReceiptsComplete(order)){$('desk-invoice-status').textContent='Complete receiving for every line on this Desk before editing the Invoice No.';return;}
    const values=detailsValues(order),draft=deskInvoiceDraft();
    if(!deskPending()&&draft===values.invoiceNoDraft)return;
    values.invoiceNoDraft=draft;
    const {key}=detailsContext,saveCompany=company;
    detailsDrafts.set(key,values);
    const input=deskPending()?.input||inputFromDetails(values,order);
    $('desk-invoice-number').close();
    if(await saveDeskChange(input)){
      if(detailsDrafts.get(key)===values)detailsDrafts.delete(key);
      if(company===saveCompany&&!document.querySelector('dialog[open]'))void load([1,2],true);
    }
  };
  $('desk-invoice-review').onclick=()=>{const order=activeOrder();if(!order||deskPending()||deskBusy)return;if(!deskReceiptsComplete(order)){$('desk-invoice-status').textContent='Complete receiving for every line on this Desk before editing the Invoice No.';return;}const number=$('desk-invoice-input').value.trim();$('desk-invoice-number').close();openInvoiceReview(order.id);if($('invoice-review').open)$('invoice-number').value=number===company+'-INV-'?'':number;};
  window.addEventListener('beforeunload',event=>{if(detailsDrafts.size){event.preventDefault();event.returnValue='';}});

  function countryLabel(value){try{return value?.length===2?new Intl.DisplayNames(['en'],{type:'region'}).of(value.toUpperCase()).toUpperCase():value||'—';}catch(_){return value||'—';}}
  function deskLock(desk=activeDesk){return (data?.deskLocks||[]).find(row=>row.customerId===selectedCustomer&&row.desk===desk&&(row.status!=='ISSUED'||row.archiveRequired===true&&row.snapshot?.batchId===deskBatch(desk)));}
  function currentDeskInvoice(){const hold=deskLock();return hold?.invoiceId?data.invoices.find(row=>row.id===hold.invoiceId):null;}
  function openDeskArchive(){
    const hold=deskLock(),invoice=currentDeskInvoice(),batchId=deskBatch(),customerId=selectedCustomer,desk=activeDesk;
    const pending=deskPending();
    if(deskBusy||invoiceBusy)return;
    if(pending){
      if(pending.input.action!=='DESK_ARCHIVE'||pending.input.desk!==desk)return;
    }else if(!invoice||hold?.status!=='ISSUED'||hold.archiveRequired!==true||!batchId)return;
    const invoiceNumber=data.invoices.find(row=>row.id===(pending?.input.invoiceId||invoice?.id))?.number||'the issued invoice';
    info('Archive & Free Desk','<p>Archive <strong>'+esc(invoiceNumber)+'</strong> and free Desk '+desk+' for the next shipment?</p><p>The invoice and documents remain in Invoices &amp; Payments and Invoice Register.</p><p id="archive-desk-status" role="status"></p><button type="button" class="primary" id="confirm-desk-archive">'+(pending?'Retry original confirmation':'Confirm Archive')+'</button>');
    $('confirm-desk-archive').onclick=async event=>{
      const button=event.currentTarget;button.disabled=true;
      const input=pending?.input||{action:'DESK_ARCHIVE',customerId,desk,revision:deskState().revision,invoiceId:invoice.id,batchId};
      const archiveView=$('information');
      const result=await saveDeskChange(input,'archive-desk-status');
      if(!result){button.disabled=false;button.textContent='Retry original confirmation';return;}
      void load([1,2]);
      if(!archiveView.open||$('confirm-desk-archive')!==button)return;
      $('information-title').textContent='Desk Archived';
      $('information-body').innerHTML='<p><strong>'+esc(invoiceNumber)+'</strong> was archived and Desk '+desk+' was released.</p><button type="button" data-customer-transactions="'+esc(customerId)+'" id="archive-open-invoices">Open Invoices &amp; Payments</button>';
      $('archive-open-invoices').onclick=()=>$('information').close();
    };
  }
  function originalPoNumbers(order){return [...new Set(order.lines.map(line=>line.customerPo).filter(Boolean))];}
  function deskReferences(order){const hold=deskLock(),saved=hold?.snapshot?.references||(deskState().references||[]).find(row=>row.desk===activeDesk);return {...saved,soNo:saved?.soNo||'',poNo:saved?.poNo||originalPoNumbers(order).join(' · ')};}
  function deskDocuments(code,invoiceId=''){return (data.documents||[]).filter(row=>matchesDeskDocument(row,selectedCustomer,activeDesk,deskBatch(activeDesk),invoiceId)&&(!code||row.code===code));}
  function currentDeskFiles(code,invoiceId,historicalBatch=''){
    const docs=historicalBatch?(data.documents||[]).filter(row=>row.code===code&&matchesDeskDocument(row,selectedCustomer,activeDesk,historicalBatch,invoiceId)):deskDocuments(code,invoiceId);
    return docs.filter(row=>row.company===company&&!row.superseded&&/^[A-Za-z0-9_-]{10,200}$/.test(row.fileId||''));
  }
  function deskFileCanReplace(row,invoiceId){
    return row?.scope==='DESK'&&row.financeRecorded===false&&(row.invoiceId||'')===invoiceId&&['$','CN','DN'].includes(row.code);
  }
  function currentCiplFiles(){
    if(company!=='NCT'||readCache?.company!==company||!activeDesk)return [];
    const batchId=deskBatch();
    return (readCache.results[4]?.value?.ciplDocuments||[]).filter(row=>
      row.company===company&&row.customerId===selectedCustomer&&row.desk===activeDesk&&row.batchId===batchId)
      .sort((a,b)=>String(b.at).localeCompare(String(a.at)));
  }
  function ciplKey(){return JSON.stringify([company,selectedCustomer,activeDesk,deskBatch()]);}
  async function createDeskCipl(){
    if(company!=='NCT'||!activeDesk||!deskBatch()||ciplCreating)return;
    const key=ciplKey(),input={action:'CREATE',customerId:selectedCustomer,desk:activeDesk,batchId:deskBatch()};
    const requestId=ciplAttempts.get(key)||crypto.randomUUID();
    ciplAttempts.set(key,requestId);ciplCreating=key;render();
    let status;
    try{
      const result=await send('SUPPORT_CIPL_REQUEST',input,requestId);
      if(result.company!=='NCT'||result.requestId!==requestId||!result.documentId)throw Error('Excel save could not be confirmed.');
      ciplAttempts.delete(key);
      if(company==='NCT')await load([4],true);
      status=currentCiplFiles().some(file=>file.id===result.documentId)?'CIPL saved in PL.':'CIPL saved. Refresh PL to see the Excel file.';
    }catch(error){status=error.message;}
    finally{
      ciplCreating='';
      if(ciplKey()===key){render();$('notice').textContent=status;}
    }
  }
  async function downloadDeskCipl(button){
    const file=currentCiplFiles().find(row=>row.id===button.dataset.ciplDownload);
    if(!file||ciplDownloading)return;
    const key=ciplKey(),status=$('cipl-file-status');
    ciplDownloading=true;button.disabled=true;status.textContent='Preparing Excel…';
    try{
      const requestId=crypto.randomUUID(),input={action:'DOWNLOAD',documentId:file.id,customerId:selectedCustomer,desk:activeDesk,batchId:deskBatch()};
      const result=await send('SUPPORT_CIPL_REQUEST',input,requestId);
      if(ciplKey()!==key||!button.isConnected)return;
      if(result.company!==company||result.requestId!==requestId||result.documentId!==file.id||result.name!==file.name||
        typeof result.base64!=='string'||result.base64.length>4200000)throw Error('Excel download could not be confirmed.');
      const bytes=Uint8Array.from(atob(result.base64),value=>value.charCodeAt(0));
      const url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
      const link=document.createElement('a');link.href=url;link.download=file.name;document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),30000);status.textContent='';
    }catch(error){if(button.isConnected)status.textContent=error.message;}
    finally{ciplDownloading=false;button.disabled=false;}
  }
  function historicalDeskDo(code){
    if(code!=='DO'||!['GHR','NCT'].includes(company)||activeDesk!==1||!data?.documentVersion||
       readCache?.company!==company||readCache.results[4]?.status!=='fulfilled')return null;
    const doc=readCache.results[4].value,historic=doc?.historicalDeskDo;
    return historic?.company===company&&historic.customerId===selectedCustomer&&historic.desk===activeDesk&&
      typeof historic.orderId==='string'&&historic.orderId&&historic.batchId&&(company==='NCT'?doc.historicalOnly===true:historic.batchId===deskBatch(activeDesk))&&
      historic.version===doc.version&&historic.version===data.documentVersion?historic:null;
  }
  function openDeskFile(code,{upload=false,replaceId=''}={}){
    if(!activeDesk||!data?.documentVersion||data.deskMetadataVersion<2||documentBusy||delivering||
      !documentGuides.some(([key])=>key===code&&key!=='DN'))return;
    const order=activeOrder(),historic=historicalDeskDo(code);
    const invoiceId=historic?'':currentDeskInvoice()?.id||deskLock()?.invoiceId||'';
    const files=currentDeskFiles(code,invoiceId,historic?.batchId),excel=code==='PL'?currentCiplFiles():[];
    const orderId=historic?.orderId||(order?.lines.length&&(order.lines[0].orderId||order.orders[0]?.orderId));
    if(!order||historic&&(replaceId||upload&&files.length))return;
    const replaced=replaceId?files.find(row=>row.id===replaceId):null;
    if(replaceId&&!deskFileCanReplace(replaced,invoiceId))return;
    if(upload||replaceId||!files.length&&!excel.length){
      if(!orderId)return;
      if($('information').open)$('information').close();
      openDocument(code,selectedCustomer,replaced?.orderId||orderId,replaced?.invoiceId||invoiceId,activeDesk,replaced?.id||'',false,historic?.batchId||'');
      if(replaced&&$('document-upload').textContent==='Upload')$('document-upload').textContent='Save replacement';
      return;
    }
    const title=documentGuides.find(([key])=>key===code)[1];
    const rows=files.map(row=>
      '<li><div><strong>'+esc(row.name||title)+'</strong><small>'+esc([day(row.at),row.by,row.financeRecorded?'Recorded by Finance':''].filter(Boolean).join(' · '))+'</small></div>'+
      '<div class="desk-file-actions"><a href="https://drive.google.com/file/d/'+encodeURIComponent(row.fileId)+'/view" target="_blank" rel="noopener noreferrer" aria-label="View '+esc(row.name||title)+'">View PDF</a>'+
      (!historic&&orderId&&deskFileCanReplace(row,invoiceId)?'<button type="button" data-desk-file-code="'+esc(code)+'" data-desk-file-replace="'+esc(row.id)+'">Replace PDF</button>':'')+'</div></li>'
    ).join('');
    const workbooks=excel.map(row=>'<li><div><strong>'+esc(row.name)+'</strong><small>'+esc([day(row.at),row.by].filter(Boolean).join(' · '))+
      '</small></div><div class="desk-file-actions"><button type="button" data-cipl-download="'+esc(row.id)+'">Download Excel</button></div></li>').join('');
    info(title,'<div class="desk-file-manager"><p>'+esc(order.customerName)+' · Desk '+activeDesk+'</p><ul>'+workbooks+rows+'</ul>'+
      (excel.length?'<p id="cipl-file-status" role="status"></p>':'')+
      (orderId&&(!historic||!files.length)?'<button type="button" data-desk-file-code="'+esc(code)+'" data-desk-file-add>'+(files.length?'Upload another PDF':'Upload PDF')+'</button>':'')+'</div>');
  }
  let referenceEdit=null,referenceTimer;
  const referenceValue=value=>JSON.stringify([value.soNo||'',value.poNo||'']);
  function referenceDirty(){return Boolean(referenceEdit&&(referenceEdit.saving||referenceEdit.saved!==referenceValue(referenceEdit.values)));}
  function openDeskReferences(){
    const order=activeOrder();if(!order||activeDesk===0||deskLock()||data.deskMetadataVersion<2)return;
    if(referenceDirty()&&(referenceEdit.company!==company||referenceEdit.customerId!==selectedCustomer||referenceEdit.desk!==activeDesk)){info('References pending','<p>Confirm the pending reference save before editing another Desk.</p>');return;}
    const retained=deskPending(),values=retained?.input.action==='DESK_REFERENCES'?retained.input:deskReferences(order);
    if(!referenceDirty())referenceEdit={company,customerId:selectedCustomer,desk:activeDesk,values:{soNo:values.soNo||'',poNo:values.poNo||''},saved:retained?null:referenceValue(values),failed:Boolean(retained),saving:false};
    dialogCustomer('desk-reference-context',order.customerName,'Desk '+activeDesk);$('desk-so-number').value=referenceEdit.values.soNo;$('desk-po-number').value=referenceEdit.values.poNo;
    $('desk-original-po').textContent=originalPoNumbers(order).join(' · ')||'No customer PO provided.';$('desk-reference-fields').disabled=false;$('desk-reference-save').disabled=referenceEdit.saving;$('desk-reference-save').hidden=!referenceDirty();
    $('desk-reference-save').textContent=referenceEdit.failed?'Retry Save':'Save now';$('desk-reference-status').textContent=referenceEdit.failed?'The previous save is not confirmed. Retry the same references.':'Changes save automatically. 自动保存修改。';
    $('desk-references').querySelector('footer [data-close]').textContent='Close';$('desk-references').showModal();
  }
  async function saveReferenceDraft(retry=false,close=false){
    clearTimeout(referenceTimer);const edit=referenceEdit;if(!edit)return;edit.close=edit.close||close;
    if(edit.saving)return;if(edit.failed&&!retry)return;if(edit.company!==company||!data)return;
    if(edit.saved===referenceValue(edit.values)){$('desk-reference-save').hidden=true;if(edit.close)$('desk-references').close();return;}
    if(deskBusy){edit.waiting=true;return;}edit.waiting=false;edit.failed=false;edit.saving=true;
    const state=data.desks.find(row=>row.customerId===edit.customerId),retained=deskAttempts.get(company+'|'+edit.customerId);
    const input=retained?.input||{action:'DESK_REFERENCES',customerId:edit.customerId,desk:edit.desk,revision:state?.revision||'',...edit.values};
    $('desk-reference-save').disabled=true;$('desk-reference-save').textContent='Saving…';
    const ok=await saveDeskChange(input,'desk-reference-status');edit.saving=false;if(referenceEdit!==edit)return;$('desk-reference-save').disabled=false;
    if(!ok){edit.failed=true;$('desk-reference-save').textContent='Retry Save';return;}
    edit.saved=referenceValue(input);$('desk-reference-save').textContent='Save now';
    if(edit.saved!==referenceValue(edit.values)){queueMicrotask(()=>saveReferenceDraft());return;}
    $('desk-reference-status').textContent='Saved 已保存';$('desk-reference-save').hidden=true;if(edit.close)$('desk-references').close();
  }
  $('desk-reference-fields').addEventListener('input',()=>{
    if(!referenceEdit)return;referenceEdit.values={soNo:$('desk-so-number').value.trim(),poNo:$('desk-po-number').value.trim()};$('desk-reference-save').hidden=!referenceDirty();
    if(!referenceDirty()){$('desk-reference-status').textContent='';clearTimeout(referenceTimer);return;}
    $('desk-reference-status').textContent=referenceEdit.failed?'Changes retained. Retry the unconfirmed save first.':'Changes pending 自动保存待处理';
    clearTimeout(referenceTimer);if(!referenceEdit.failed)referenceTimer=setTimeout(()=>saveReferenceDraft(),600);
  });
  $('desk-reference-form').onsubmit=event=>{event.preventDefault();saveReferenceDraft(true,true);};
  $('desk-references').addEventListener('close',()=>{clearTimeout(referenceTimer);if(referenceDirty()&&!referenceEdit.failed)saveReferenceDraft();});
  window.addEventListener('change',event=>{if(event.target===$('company')&&referenceDirty()){event.stopImmediatePropagation();event.target.value=company;$('notice').textContent='Confirm the pending reference save before changing company.';}},true);
  window.addEventListener('beforeunload',event=>{if(referenceDirty()||deskAttempts.size||deskAssignmentQueue){event.preventDefault();event.returnValue='';}});
  function headerDocuments(order){
    const unavailable=!data.documentVersion||data.deskMetadataVersion<2;
    const desktop=desktopDesk.matches,invoiceId=currentDeskInvoice()?.id||deskLock()?.invoiceId||'';
    return '<section class="shipment-documents" aria-label="Documents"><b class="desktop-files-label">Files</b><div class="shipment-doc-grid">'+documentGuides.filter(([code])=>code!=='DN').map(([code,label])=>{
      const excel=code==='PL'?currentCiplFiles().length:0;
      const historic=historicalDeskDo(code);
      const count=(historic?currentDeskFiles(code,'',historic.batchId):(desktop?currentDeskFiles(code,invoiceId):deskDocuments(code,currentDeskInvoice()?.id))).length+excel;
      const onlyHistoric=company==='NCT'&&readCache?.results[4]?.value?.historicalOnly===true;
      const disabled=unavailable||(onlyHistoric?!historic:!order.lines.length&&!historic&&!(desktop&&count)&&!excel);
      return '<div><button type="button" class="'+(count?'available':'')+'" data-desk-doc="'+code+'" '+(disabled?'disabled':'')+' aria-label="'+esc(label)+'">'+documentLabel(code)+'</button><span>'+esc(label)+'</span></div>';
    }).join('')+'</div></section>';
  }
  function dialogCustomer(id,name,detail){
    const context=$(id), customer=document.createElement('strong'), subtitle=document.createElement('small');
    customer.textContent=name;
    subtitle.textContent=detail;
    context.replaceChildren(customer,subtitle);
  }
  function autoCountRows(lines,mode){
    const invoice=mode==='SI';
    if(invoice&&lines.some(line=>line.loadedQty!==line.invoiceReadyQty||line.invoiceReadyQty<line.orderQty)){
      throw Error('Complete or resolve the remaining Desk quantities before copying Loaded Qty.');
    }
    const quantity=invoice?'invoiceReadyQty':'orderQty';
    if(lines.some(line=>!Number.isSafeInteger(line[quantity])||line[quantity]<0))throw Error('Check the carton quantities on this Desk.');
    const details=lines.filter(line=>line[quantity]>0);
    if(!details.length)throw Error('This Desk has no cartons to copy.');
    const currency=details[0].currency;
    if(!/^[A-Z]{3}$/.test(currency||'')||details.some(line=>line.currency!==currency))throw Error('Check the currency on this Desk.');
    if(details.some(line=>!/^\d{1,15}$/.test(line.barcode||'')))throw Error('Check the product barcodes on this Desk.');
    if(invoice&&details.some(line=>!Number.isFinite(line.priceCtn)||line.priceCtn<=0))throw Error('Check the carton prices on this Desk.');
    let exportLines=details;
    if(invoice){
      const grouped=new Map();
      for(const line of details){
        const key=JSON.stringify([line.barcode,line.priceCtn,line.packing||'']);
        const previous=grouped.get(key);
        const cartons=(previous?.[quantity]??0)+line[quantity];
        if(!Number.isSafeInteger(cartons))throw Error('Check the carton quantities on this Desk.');
        grouped.set(key,previous?{...previous,[quantity]:cartons}:line);
      }
      exportLines=[...grouped.values()];
    }
    const text=exportLines.map(line=>{
      const cells=Array(invoice?13:11).fill('');
      cells[0]=line.barcode;
      cells[10]=line[quantity];
      if(invoice)cells[12]=line.priceCtn.toFixed(2);
      return cells.join('\t');
    }).join('\r\n');
    return {currency,text};
  }
  function openAutoCount(){
    const order=activeOrder();
    if(!order||!activeDesk||deskLock()||deskPending()||deskBusy||invoiceBusy)return;
    info('Copy to AutoCount','<p id="autocount-context"></p><div class="autocount-actions"><button type="button" data-copy-qty="DO">Delivery Order · Order Qty</button><button type="button" data-copy-qty="SI">Sales Invoice · Loaded Qty</button></div><p id="autocount-status" role="status"></p><textarea id="autocount-data" hidden readonly aria-label="AutoCount rows"></textarea>');
    dialogCustomer('autocount-context',order.customerName,'Desk '+activeDesk+' · '+order.currency);
    const lines=viewLines(order);
    $('information-body').querySelectorAll('[data-copy-qty]').forEach(button=>{
      button.onclick=async()=>{
        const status=$('autocount-status'),output=$('autocount-data');
        output.hidden=true;
        let rows;
        try{rows=autoCountRows(lines,button.dataset.copyQty);}catch(error){status.textContent=error.message;return;}
        const destination='Set the document currency to '+rows.currency+'.';
        try{
          await navigator.clipboard.writeText(rows.text);
          status.textContent='Copied. '+destination;
        }catch(_){
          output.value=rows.text;
          output.hidden=false;
          output.focus();
          output.select();
          status.textContent='Press Ctrl+C to copy the selected rows. '+destination;
        }
      };
    });
  }
  let shipmentStageScope = "", shipmentStage = "packed";
  function headerTotals(lines,currency,invoice){
    const cells=totals=>[[totals.qty,0,'CTN'],[totals.cbm,4,'m³'],[totals.amount,2,currency]].map(([value,places,unit])=>
      '<td>'+(value===null?'<span class="shipment-metric-incomplete">Incomplete</span>':'<strong>'+number(value,places)+'</strong>'+(unit?' <small>'+esc(unit)+'</small>':''))+'</td>').join('');
    const row=(key,label,totals)=>'<tr data-total="'+key+'"><th scope="row">'+label+'</th>'+cells(totals)+'</tr>';
    const stages=invoice?[['invoiced','Invoiced',{...quantityTotals(lines,'loaded'),amount:invoice.amountCents/100}]]:
      progressColumns.map(([key,label])=>[key,label,{...quantityTotals(lines,key),cbm:stageCbm(lines,key)}]);
    const totals=stages.map(stage=>row(...stage)).join('');
    const scope=JSON.stringify([company,selectedCustomer,activeDesk]);
    if(shipmentStageScope!==scope){shipmentStageScope=scope;shipmentStage='packed';}
    const amountLabel='Amount'+(currency?' ('+esc(currency)+')':'');
    const metric=(value,precision)=>value===null?'<span class="shipment-metric-incomplete">Incomplete</span>':number(value,precision);
    const desktop=invoice?
      '<div class="desktop-shipment-summary is-invoiced"><div class="desktop-shipment-lines"><div class="desktop-shipment-metric-title"><b>Invoice totals</b>'+
      '<span class="desktop-metric-qty">Qty (CTN)</span><span>CBM (m³)</span><span>'+amountLabel+'</span></div>'+
      '<div id="desktop-shipment-stages">'+stages.map(([stage,label,t])=>'<div class="desktop-shipment-metric" data-metric="'+stage+'"><b>'+label+'</b><span class="desktop-metric-qty">'+number(t.qty)+'</span><span>'+metric(t.cbm,4)+'</span><strong>'+metric(t.amount,2)+'</strong></div>').join('')+'</div></div></div>':
      '<div class="desktop-shipment-summary"><div class="desktop-stage-rail" role="group" aria-label="Cartons by stage">'+stages.map(([stage,label,t])=>
        '<button type="button" data-stage="'+stage+'" aria-pressed="'+(stage===shipmentStage)+'" aria-controls="desktop-shipment-stages"><span>'+label+'</span><strong>'+number(t.qty)+(t.qty===null?'':' <small>CTN</small>')+'</strong></button>').join('')+'</div>'+
      '<div id="desktop-shipment-stages" class="desktop-stage-totals" aria-live="polite">'+stages.map(([stage,,t])=>
        '<div data-metric="'+stage+'"'+(stage===shipmentStage?'':' hidden')+'><div><span>CBM (m³)</span><strong>'+metric(t.cbm,4)+'</strong></div><div><span>'+amountLabel+'</span><strong>'+metric(t.amount,2)+'</strong></div></div>').join('')+'</div></div>';
    return '<section class="shipment-totals"><div class="shipment-metrics"><table aria-label="Shipment totals">'+
      '<thead><tr><td></td><th scope="col">Qty</th><th scope="col">CBM</th><th scope="col">Amount</th></tr></thead><tbody>'+totals+'</tbody></table></div>'+desktop+'</section>';
  }
  // Display projections only: allocation plans and confirmed loading keep separate quantities.
  function quantityTotals(lines,key){
    const valid=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
    const quantitiesKnown=lines.every(line=>valid(line[key]));
    const currencies=[...new Set(lines.map(line=>line.currency).filter(Boolean))];
    const currencyKnown=!lines.length||currencies.length===1&&lines.every(line=>line.currency===currencies[0]);
    return {qty:quantitiesKnown?lines.reduce((sum,line)=>sum+line[key],0):null,
      cbm:quantitiesKnown&&lines.every(line=>line[key]===0||valid(line.cbm)&&line.cbm>0)?lines.reduce((sum,line)=>sum+(line[key]===0?0:line[key]*line.cbm),0):null,
      amount:quantitiesKnown&&currencyKnown&&lines.every(line=>line[key]===0||valid(line.priceCtn))?lines.reduce((sum,line)=>sum+(line[key]===0?0:Math.round(line[key]*line.priceCtn*100)),0)/100:null};
  }
  function stageCbm(lines,key){
    let volume=0;
    for(const line of lines){
      const quantity=(line.verifiedDisplay??line)[key];
      if(!isCartonCount(quantity))return null;
      if(quantity===0)continue;
      if(typeof line.cbm!=='number'||!Number.isFinite(line.cbm)||line.cbm<=0)return null;
      volume+=quantity*line.cbm;
    }
    return Number.isFinite(volume)?volume:null;
  }
  const progressColumns=[['requested','Requested'],['covered','Covered'],['on-hand','On Hand'],['packed','Packed'],['loaded','Loaded']];
  const isCartonCount=value=>Number.isSafeInteger(value)&&value>=0;
  // Read-only evidence never drives warehouse controls or invoice amounts.
  function verifiedProgressForDisplay(base,proof,desk,invoice){
    if(invoice||!proof||proof.desk!==desk)return base;
    const value=key=>isCartonCount(proof[key])?proof[key]:null;
    return {...base,covered:value('covered'),'on-hand':value('onHand'),packed:value('packed'),loaded:value('loaded'),
      evidenceSource:proof.source,expiryDates:Array.isArray(proof.expiryDates)?proof.expiryDates:[]};
  }
  function verifiedProgressSummary(lines,invoice){
    if(invoice||!activeDesk||!lines.some(row=>row.evidenceSource))return '';
    const desk=(data.delivery?.desks||[]).find(row=>row.company===company&&row.customerId===selectedCustomer);
    const extra=(desk?.supportVerifiedSummaries||[]).find(row=>row.desk===activeDesk);
    const parts=progressColumns.slice(1).map(([key,label])=>{
      const known=lines.filter(row=>isCartonCount(row[key]));
      if(!known.length)return '';
      const historic=known.some(row=>['ORIGINAL_PACKING','COMPLETED_LOADING'].includes(row.evidenceSource));
      return label+(historic?' (includes history)':'')+' '+number(known.reduce((n,row)=>n+row[key],0))+' CTN'+
        (known.length<lines.length?' · '+known.length+'/'+lines.length+' verified lines':'');
    }).filter(Boolean);
    for(const [key,label] of [['originalPacked','Original packing snapshot'],['confirmedDispatch','Dispatch confirmed, line quantities pending'],['originalReceived','Original receipt']]){
      if(isCartonCount(extra?.[key]))parts.push(label+' · '+number(extra[key])+' CTN');
    }
    return parts.length?'<p class="support-verified-summary" aria-label="Verified Desk quantities">'+esc(parts.join(' | '))+'</p>':'';
  }

  function packingQtyForProgress(source,desk,loaded,invoiced,holds,state){
    if(data.delivery?.deskDeliveryVersion!==2||!Array.isArray(data.delivery.lists))return null;
    const lists=holds.get(desk)||[];
    if(lists.length>1)return null;
    const packing=lists[0];
    const warehouseLine=packing?.lines.find(row=>row.taskId===source.taskId);
    if(warehouseLine){
      if(packing.packingWorkflow!==2||!isCartonCount(warehouseLine.packed))return null;
      if(warehouseLine.resolution?.packingTransferred)return loaded===0?0:null;
      return Math.max(0,warehouseLine.packed-invoiced);
    }
    const batch=deskBatch(desk,state.customerId);
    const carry=state.assignments.find(row=>row.taskId===source.taskId)?.packedCarry?.find(part=>part.desk===desk&&
      (part.listId?part.listId===packing?.id:!desk||Boolean(part.batch)&&(!batch||part.batch===batch)));
    if(carry&&!carry.listId&&desk&&data.delivery.lists.some(list=>list.customerId===state.customerId&&
      list.id!==packing?.id&&list.desk?.number===desk&&list.lines.some(row=>row.taskId===source.taskId&&row.packingCarryApplied===carry.id)))return loaded===0?0:null;
    return isCartonCount(carry?.packed)?Math.max(0,carry.packed-invoiced):loaded===0?0:null;
  }
  function orderProgress(line,source,desks,forecast,holds,state,invoice){
    const requested=isCartonCount(line.orderQty)?line.orderQty:null;
    if(invoice){
      const packed=packingQtyForProgress(source,activeDesk,requested,0,holds,state);
      return {requested,covered:requested,'on-hand':requested,packed,loaded:requested};
    }
    const parts=source.deskPortions||[];
    const incomingKnown=isCartonCount(forecast?.incoming);
    let incomingRemaining=incomingKnown?forecast.incoming:0;
    let covered=0,onHand=0,packed=0,loaded=0,validScope=false;
    const sum=(left,right)=>left===null||right===null?null:left+right;
    for(const desk of parts.length?parts:[{desk:desks[0],quantity:source.orderQty,allocated:forecast?.allocated,loaded:source.loadedQty,invoiced:source.invoicedQty}]){
      const physical=isCartonCount(desk.allocated)?desk.allocated:null;
      const planned=parts.length?(desk.planned??desk.allocated):desk.quantity;
      const capacity=physical!==null&&isCartonCount(planned)?Math.max(0,planned-physical):0;
      const incoming=Math.min(incomingRemaining,capacity);
      incomingRemaining-=incoming;
      if(!desks.includes(desk.desk))continue;
      validScope=true;
      const invoiced=desk.invoiced??0;
      const physicallyHeld=physical===null?null:Math.max(0,physical-invoiced);
      const loadedHere=isCartonCount(desk.loaded)?Math.max(0,desk.loaded-invoiced):null;
      onHand=sum(onHand,physicallyHeld);
      loaded=sum(loaded,loadedHere);
      covered=sum(covered,physicallyHeld===null||!incomingKnown?null:physicallyHeld+incoming);
      packed=sum(packed,packingQtyForProgress(source,desk.desk,loadedHere,invoiced,holds,state));
    }
    return {requested,covered:validScope&&incomingRemaining===0?covered:null,'on-hand':validScope?onHand:null,
      packed:validScope?packed:null,loaded:validScope?loaded:null};
  }
  function progressCells(line,progress,locked,invoice,operation=progress){
    return progressColumns.map(([key,label])=>{
      const value=progress[key],known=isCartonCount(value),display=known?number(value):'—';
      const split=key==='on-hand'&&!invoice&&isCartonCount(operation[key])&&line.portionDesk!==0&&line.customerShortfall?.splitRequired&&
        !locked&&(!line.portionDesk||line.portionDesk===taskDesk(line.taskId));
      const tone=key==='covered'||key==='on-hand'?(known&&value>=progress.requested&&progress.requested>0?'support-allocation-covered':'support-allocation-waiting'):'';
      const markup=split?'<button type="button" class="support-allocation-qty support-shortfall-split" data-desk-split="'+esc(line.taskId)+'" '+
        (!data.deskAvailable||deskBusy||deskPending()||invoiceBusy?'disabled':'')+'>'+display+' · Split</button>':
        '<span class="support-progress-value '+(known?tone:'')+'">'+display+'</span>';
      const history=key==='requested'?quantityHistoryMarker(line.taskId):'';
      return '<td class="num" data-col="'+key+'" data-label="'+label+'">'+(history?'<span class="support-qty-value">'+history+markup+'</span>':markup)+'</td>';
    }).join('');
  }
  function loadedMetric(value,places,cbmTaskId=''){
    if(cbmTaskId)return '<button type="button" class="cbm-issue-pill" data-cbm="'+esc(cbmTaskId)+'" aria-label="Missing CBM" title="CBM unavailable">Missing CBM</button>';
    return value===null?'Incomplete':number(value,places);
  }
  function deskCartonMeasurement(taskId,holds){
    const matching=(holds.get(activeDesk)||[]).flatMap(list=>list.lines
      .filter(line=>line.taskId===taskId&&line.cartonDimensions&&!line.resolution?.packingTransferred)
      .map(line=>({list,line,dimensions:line.cartonDimensions})));
    return matching.length===1?matching[0]:null;
  }
  let cartonReview=null;
  function openCartonReview(listId,taskId){
    const list=data.delivery?.lists.find(row=>row.id===listId&&row.customerId===selectedCustomer&&row.desk?.number===activeDesk&&row.currentAuthorization);
    const line=list?.lines.find(row=>row.taskId===taskId);
    const measurement=line?.cartonDimensions;
    if(!measurement||measurement.status!=='PENDING'||currentDeskInvoice())return;
    const dimensions=[measurement.lengthMm,measurement.widthMm,measurement.heightMm];
    if(!dimensions.every(value=>Number.isSafeInteger(value)&&value>=1&&value<=999))return;
    cartonReview={company,customer:selectedCustomer,input:{action:'DESK_CARTON_CONFIRM',id:list.id,revision:list.revision,taskId,membershipVersion:line.membershipVersion||'',measurementRevision:measurement.revision},requestId:crypto.randomUUID()};
    info('Review carton dimensions','<p><strong>'+esc(line.name)+'</strong> · '+esc(line.barcode)+'</p>'+
      '<p>'+dimensions.join(' × ')+' mm · '+number(dimensions.reduce((volume,side)=>volume*side,1)/1e9,4)+' m³ per carton</p>'+
      '<p>Measured '+esc(new Date(measurement.measuredAt).toLocaleString('en-MY',{timeZone:'Asia/Kuala_Lumpur'}))+'</p>'+
      '<p id="carton-review-status" role="status"></p><button class="primary" type="button" data-confirm-carton>Confirm for this Desk</button>');
  }
  async function confirmCartonReview(button){
    const review=cartonReview;
    if(!review||review.company!==company||review.customer!==selectedCustomer||button.disabled)return;
    button.disabled=true;
    const status=$('carton-review-status');
    try{
      await send('PACKING_SAVE_REQUEST',review.input,review.requestId);
      if(cartonReview===review){cartonReview=null;if(status?.isConnected)$('information').close();await load([0,1]);}
    }catch(error){
      if(cartonReview===review&&status?.isConnected){status.textContent=error.message;button.disabled=error.retryable===false;}
    }
  }
  let desktopDeskFilter='all',initialOrdersVisible=false;
  const deskFilterLabels=[['all','All items'],['short','Shortages'],['changed','Qty changed']];
  const desktopDeskFilters=()=>'<div class="desktop-desk-filters" role="group" aria-label="Filter Desk products">'+deskFilterLabels.map(([key,title])=>
    '<button type="button" data-desk-filter="'+key+'" aria-pressed="'+(desktopDeskFilter===key)+'">'+(key==='changed'?'<span class="desk-filter-diamond" aria-hidden="true"></span>':'')+title+' <b data-desk-filter-count>0</b></button>').join('')+'</div>';
  function desktopDeskNotice(line,progress,missingCbm,cartonNotice='',canReviewSplit=false){
    let label='',tone='';
    const purchasingHeld=!activeDesk&&pendingPurchasingPaused();
    if(line.customerShortfall?.splitRequired){label='Supplier stopped delivery · Split shipment';tone='urgent';}
    else if(progress.requested>0&&progress.loaded>=progress.requested){label='Loaded';tone='complete';}
    else if(progress.requested>0&&progress.packed>=progress.requested){label='Ready to load';}
    else if(!purchasingHeld&&isCartonCount(progress.covered)&&progress.covered<progress.requested){label='Waiting for Purchase';tone='waiting';}
    else if(!purchasingHeld&&isCartonCount(progress.covered)&&isCartonCount(progress['on-hand'])&&progress['on-hand']<progress.covered){label='Due '+number(progress.covered-progress['on-hand'])+' CTN';tone='waiting';}
    const reason=line.customerShortfall?.purchaseSourcingReason;
    const state=canReviewSplit?splitNoticeButton(line.taskId,label):label?'<span data-tone="'+tone+'">'+esc(label)+'</span>':'';
    return '<div class="desktop-desk-notice">'+state+
      (reason?'<small>'+esc(reason)+'</small>':'')+(cartonNotice||(missingCbm?loadedMetric(null,4,missingCbm):''))+'</div>';
  }
  function deskHeader(order,lines,sortState,progressRows=[],bulkAvailable=false){
    const pages=supportDeskPages(order),currentPage=pages.find(page=>page.desk===activeDesk);
    const hold=deskLock(),invoice=currentDeskInvoice(),shipment=hold?.snapshot?.shipment||(activeDesk?deskState().shipments.find(row=>row.desk===activeDesk):null),references=deskReferences(order),currencies=[...new Set(lines.map(line=>line.currency).filter(Boolean))],currency=currencies.length===1?currencies[0]:order.currency;
    const dispatchWarning=(data.delivery?.lists||[]).some(list=>list.currentAuthorization&&list.customerId===selectedCustomer&&(!activeDesk||list.desk.number===activeDesk)&&list.lines.some(line=>line.resolution?.packingReview||line.resolution?.capacityRemaining>0));
    const pendingDesk=deskPending(),attempt=invoiceAttempts.has(company+'|'+order.id),canReview=activeDesk>0&&data.deskMetadataVersion>=2&&!deskBusy&&!pendingDesk&&(!hold||invoice||attempt),canEdit=activeDesk>0&&data.deskMetadataVersion>=2&&data.delivery?.deskDeliveryVersion===2&&!hold&&!deskBusy;
    // Header deposit is a manual Desk declaration, separate from posted payment documents.
    const read=(label,value,style='')=>'<div class="shipment-kv '+style+'"><span>'+label+'</span><strong>'+esc(value||'—')+'</strong></div>';
    const section=(title,key)=>'<div class="shipment-section-title"><h3>'+title+'</h3><button type="button" class="shipment-section-pencil" data-edit-details="'+key+'" aria-label="Edit '+title+'" '+(canEdit?'':'disabled')+'><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M8 16h4L21 7a2.8 2.8 0 0 0-4-4l-9 9zM15 5l4 4"/></svg></button></div>';
    const depositAmount=references.depositAmountCents===null||references.depositAmountCents===undefined?'—':references.depositCurrency+' '+number(references.depositAmountCents/100,2),invoiceLabel=invoice?.number||hold?.number||references.invoiceNoDraft||company+'-INV-';
    const copyAvailable=activeDesk&&!hold&&!pendingDesk&&!deskAssignmentQueue&&!attempt&&lines.length;
    const ciplAvailable=company==='NCT'&&activeDesk&&deskBatch()&&Array.isArray(readCache?.results[4]?.value?.ciplDocuments)&&
      lines.length>0&&!deskAssignmentQueue;
    const copyAction=copyAvailable||ciplAvailable?'<div class="autocount-toolbar"><button type="button" class="autocount-launch" data-create-cipl '+
      (ciplAvailable&&!ciplCreating?'':'disabled')+'>'+(ciplCreating===ciplKey()?'Creating CIPL…':'Create CIPL')+'</button>'+
      (copyAvailable?'<button type="button" class="autocount-launch" data-autocount>Copy to AutoCount</button>':'')+'</div>':'';
    const productSearch='<div class="desk-product-search-field"><input id="desk-product-search" type="search" placeholder="'+(desktopDesk.matches?'Search product or barcode':'Search products')+'" aria-label="Search Desk products by name or barcode" aria-controls="desk-product-table" value="'+esc(deskProductQuery)+'"><button type="button" id="desk-product-clear" aria-label="Clear product search" '+(deskProductQuery?'':'hidden')+'>×</button><span id="desk-product-count" role="status" class="desk-product-count"></span></div>';
    const warehouseAction='<div class="shipment-delivery-actions"></div>';
    const headerActions=desktopDesk.matches?'<div class="desktop-desk-header-actions">'+warehouseAction+'</div>':warehouseAction;
    const customerTitle=desktopDesk.matches?'<button type="button" class="desktop-customer-title" data-desk-customer-picker aria-label="Choose customer" '+(deskAssignmentQueue?'disabled':'')+'>'+esc(order.customerName)+' <span aria-hidden="true">⌄</span></button>':esc(order.customerName);
    return '<article class="desk-header shipment-header shipment-compact">'+
      '<div class="desk-heading"><div class="shipment-customer-desk"><h2>'+customerTitle+'</h2><div class="desk-switcher"><button type="button" data-desk-step="-1" aria-label="Previous Desk" '+(activeDesk===0?'disabled':'')+'>‹</button><b class="'+(dispatchWarning?'desk-dispatch-warning':'')+'">'+currentPage.label+' '+deskCountBadge(currentPage)+(dispatchWarning?' ⚠':'')+'</b><button type="button" data-desk-step="1" aria-label="Next Desk" '+(activeDesk===3?'disabled':'')+'>›</button></div>'+supportDeskTabs(pages)+'</div>'+headerActions+'</div>'+

      '<div class="shipment-columns '+(activeDesk?'':'shipment-overview')+'"><section class="shipment-details"><h3>Customer Details</h3>'+read('Country',countryLabel(order.country))+read('Port Name',order.port)+read('Currency',currencies.length>1?'Mixed currencies':currency)+(activeDesk?'<div class="shipment-invoice"><span>Sales Invoice No.</span><button type="button" class="invoice-number-link '+(!invoice&&!hold?.number&&!references.invoiceNoDraft?'invoice-prefix':'invoice-assigned')+'" '+(invoice?'data-invoice="'+esc(invoice.id)+'"':'data-edit-invoice-number')+' '+(invoice||canEdit&&deskReceiptsComplete(order)?'':'disabled')+(!invoice&&activeDesk&&!deskReceiptsComplete(order)?' aria-describedby="desk-invoice-wait"':'')+'>'+esc(invoiceLabel)+'</button>'+(!invoice&&activeDesk&&!deskReceiptsComplete(order)?'<small id="desk-invoice-wait">Awaiting complete receipt'+(desktopDesk.matches?'':' 待收齐')+'</small>':'')+'</div>':'')+'</section>'+
      (activeDesk?'<section class="shipment-order">'+section('Order Details','order')+read('PO',activeDesk?references.poNo:'Per Desk')+read('SO',activeDesk?references.soNo:'Per Desk')+read('Deposit Amount',activeDesk?depositAmount:'Per Desk')+read('Deposit Date',activeDesk?day(references.depositDate):'Per Desk')+read('ETD',activeDesk?day(shipment?.date):'Per Desk')+'</section>'+
      '<section class="shipment-shipping">'+section('Shipment Details','shipment')+read('Logistic',activeDesk?transportLabel(shipment?.transport):'Per Desk')+read('Booked By',activeDesk?shipment?.bookedBy:'Per Desk')+read('Last Gate In',activeDesk&&shipment?.lastGateIn?day(shipment.lastGateIn)+' · '+shipment.lastGateIn.slice(11,16):activeDesk?'—':'Per Desk')+read('Departure Date',activeDesk?day(shipment?.departureDate):'Per Desk')+read('ETA',activeDesk?day(shipment?.arrival):'Per Desk')+'</section>':'')+(activeDesk?headerTotals(progressRows,currency,invoice):'')+'</div>'+verifiedProgressSummary(progressRows.map(row=>row.verifiedDisplay??row),invoice)+(activeDesk?headerDocuments(order):'')+(hold?.status==='ISSUED'&&hold.archiveRequired===true?'<div class="shipment-save-retry"><button type="button" class="primary" data-archive-desk>Archive &amp; Free Desk</button></div>':'')+
      '<div class="shipment-authorization-status" role="status"></div><div id="desk-assignment-controls" class="shipment-save-retry" hidden><span id="desk-assignment-status" role="status"></span> <button id="desk-assignment-retry" type="button" class="link" hidden>Retry Desk Assignment</button> <button id="desk-assignment-skip" type="button" class="link" hidden>Discard Rejected Assignment</button></div>'+(pendingDesk&&!deskAssignmentQueue?'<div class="shipment-save-retry"><button type="button" class="link" data-retry-desk '+(deskBusy?'disabled':'')+'>Retry Desk Save</button></div>':'')+'</article>'+pendingPurchaseNotice()+'<div id="desk-product-toolbar" class="shipment-task-count desk-product-toolbar">'+productSearch+desktopDeskFilters()+copyAction+'<div class="desk-product-toolbar-meta">'+(hold?'<span>Desk locked · Documents and payments remain available</span>':'')+productOrderStatus(sortState)+(bulkAvailable?pendingBulkActions():'')+'</div></div>';
  }

  function deskAssignmentLabel(desk){return desk?'Desk '+desk:'Pending';}

  function splitDeskLabel(line){
    const desk=line.portionDesk??(currentDeskInvoice()?activeDesk:null);
    const portions=Number.isSafeInteger(desk)
      ? [{desk,quantity:line.orderQty}]
      : (line.deskPortions||[]).map(part=>({desk:part.desk,quantity:part.quantity-(part.invoiced||0)}));
    return portions.filter(part=>part.quantity>0).sort((a,b)=>(a.desk||4)-(b.desk||4)).map(part=>
      '<span class="desk-portion'+(part.desk?'':' desk-portion-pending')+'">'+
      deskAssignmentLabel(part.desk)+(activeDesk?'':' · '+number(part.quantity)+' CTN')+'</span>').join('')||'—';
  }

  function deskAssignees(line,hasSplit,names){
    const desks=hasSplit
      ? activeDesk?[activeDesk]:(line.deskPortions||[]).filter(part=>part.desk&&part.quantity>(part.invoiced||0)).map(part=>part.desk)
      : [displayedDesk(line.taskId)];
    if(!desks.some(Boolean))return '';
    const entries=desks.filter(Boolean).map(desk=>({desk,name:names.get(JSON.stringify([line.taskId,desk]))}));
    const people=[...new Set(entries.map(entry=>entry.name).filter(Boolean))];
    const detail=entries.map(entry=>'Desk '+entry.desk+' · '+(entry.name||'Assignment not recorded')).join(' · ');
    return '<small class="desk-assignee" title="'+esc(detail)+'">'+esc(people.join(' · ')||'—')+'</small>';
  }

  function sourcingMessage(line){
    const reason=line.customerShortfall?.purchaseSourcingReason;
    return reason?'<span class="purchase-sourcing-message"><strong>Purchase stopped sourcing</strong><br><small>'+esc(reason)+'</small></span>':'';
  }
  function splitNoticeButton(taskId,label){
    return '<button type="button" class="support-notice-split" data-tone="urgent" data-desk-split="'+esc(taskId)+'">'+esc(label)+'</button>';
  }
  function shortfallRemainderLine(line,pending,project){
    const origin=deskState().assignments.find(row=>row.taskId===line.taskId)?.shortfallSplitOrigin;
    const at=origin?.at&&Number.isFinite(Date.parse(origin.at))?shortfallStamp.format(new Date(origin.at)):'';
    const source=at?'<small>Split from Desk '+number(origin.desk)+' · '+esc(at)+'</small>':'';
    const progress=project({...line,portionDesk:0,orderQty:pending.quantity-(pending.invoiced||0)},[0]);
    const desktop=desktopDesk.matches, canSplit=data.deskAvailable&&!deskBusy&&!deskPending()&&!invoiceBusy;
    const action='<button type="button" class="desk-portions" data-desk-split="'+esc(line.taskId)+'" '+(canSplit?'':'disabled')+'>'+(desktop?'Assign to Desk':'Unassigned 未分配')+'</button>';
    const product='<small>'+esc(line.barcode)+'</small><strong>'+esc(line.name)+'</strong><small>'+esc(line.packing)+'</small>';
    return '<tr data-shortfall-remainder="'+esc(line.taskId)+'" data-desk-short="true"><td class="desk-cell" data-col="desk"><div class="desk-grid">'+(desktop?'—':'<span class="desk-control">'+action+'</span>')+'</div></td><td class="description" data-col="product">'+product+source+'</td><td data-col="price"></td>'+progressCells({...line,portionDesk:0},progress,false,false)+'<td data-col="cbm"></td><td data-col="amount"></td><td data-col="expiry"></td><td data-col="message">'+(desktop?desktopDeskNotice(line,progress,''):sourcingMessage(line))+'</td><td data-col="action">'+(desktop?action:'')+'</td></tr>';
  }
  const shortfallStamp=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function pendingPurchasingPaused(){
    const bookings=readCache?.company===company&&readCache.results[2];
    return bookings?.status==='fulfilled'&&bookings.value?.pendingPurchasingPaused===true;
  }
  function pendingPurchaseNotice(){
    if(activeDesk)return '';
    const notice=pendingPurchasingPaused()
      ?'<strong>Purchasing on hold.</strong> The Purchase team can’t see items on this page. Move them to a Desk before Purchase can order or allocate stock for them.'
      :'Select items and choose <strong>Move to Desk</strong> when they’re ready to schedule.';
    return '<p class="pending-purchase-notice" role="note">'+notice+'</p>';
  }
  function pendingBulkActions(){
    return '<div class="pending-desk-actions"><label><input id="desk-bulk-all" type="checkbox" aria-label="Select all Pending"> Select all</label><span id="desk-bulk-selected" role="status" hidden></span><button id="desk-bulk-assign" type="button" class="primary" hidden>Move to Desk</button></div>';
  }
  function orderContent(order){
    const invoiced=Boolean(currentDeskInvoice()),frozen=invoiced||Boolean(deskLock()),desktop=desktopDesk.matches;
    const rows=viewLines(order),sortState=productDeskOrder(rows,frozen),rank=sortState?.rank;
    const lines=rank?[...rows].sort((a,b)=>(rank.get(a.taskId)??rank.size)-(rank.get(b.taskId)??rank.size)):rows;
    const bulkSelectionAvailable=!activeDesk&&!deskAssignmentQueue&&!deskBusy&&!deskPending()&&!invoiceBusy&&[1,2,3].some(desk=>!deskLock(desk));
    const pendingIds=new Set(bulkSelectionAvailable?pendingDeskRows(order).map(line=>line.taskId):[]);
    if(bulkSelectionAvailable)for(const taskId of deskBulkSelection)if(!pendingIds.has(taskId))deskBulkSelection.delete(taskId);
    const showBulkColumn=pendingIds.size>0||Boolean(!activeDesk&&deskAssignmentQueue?.bulk);
    const names=new Map((readCache?.results[2]?.value?.deskAssignedBy?.find(row=>row.customerId===selectedCustomer)?.assignments||[])
      .map(({taskId,desk,name})=>[JSON.stringify([taskId,desk]),name]));
    const deskHeading='<div class="desk-grid"><span class="desk-control">Desk</span></div>';
    $('count').textContent=lines.length+' tasks';
    if(!activeDesk&&!lines.length)return deskHeader(order,lines,sortState)+'<div id="desk-product-table" class="empty">'+(data.deskAvailable?'No products waiting for Desk assignment.':'Desk assignments unavailable. Refresh to retry.')+'</div>';
    const state=deskState(),delivery=data.delivery;
    const orderSources=new Map(order.orders.flatMap(entry=>entry.lines).map(line=>[line.taskId,line]));
    const forecasts=new Map((delivery?.tasks||[]).filter(task=>task.customerId===selectedCustomer).map(task=>[task.taskId,task.forecast]));
    const holds=new Map();
    for(const list of delivery?.lists||[]){
      if(!list.currentAuthorization||list.customerId!==selectedCustomer||!list.desk?.number||['DRAFT','CANCELLED'].includes(list.status))continue;
      if(!holds.has(list.desk.number))holds.set(list.desk.number,[]);
      holds.get(list.desk.number).push(list);
    }
    const progressRows=[];
    const proven=new Map((delivery?.tasks||[]).filter(task=>task.customerId===selectedCustomer&&task.supportProgress)
      .map(task=>[task.taskId,task.supportProgress]));
    const project=(line,desks)=>{
      const source=orderSources.get(line.taskId)||line;
      const progress=orderProgress(line,source,desks,forecasts.get(line.taskId),holds,state,invoiced);
      const measured=deskCartonMeasurement(line.taskId,holds);
      const cbm=measured?.dimensions.status==='CONFIRMED'&&measured.line.cbm>0?measured.line.cbm:line.cbm;
      const displayed=verifiedProgressForDisplay(progress,proven.get(line.taskId),desks.length===1?desks[0]:null,invoiced);
      progressRows.push({...line,...progress,cbm,verifiedDisplay:displayed});
      return {progress,displayed};
    };
    const currencies=[...new Set(lines.map(line=>line.currency).filter(Boolean))];
    const currency=currencies.length===1?currencies[0]:currencies.length?'':order.currency||'';
    const columns=[[desktop?'<span>Row</span>':deskHeading,false,'desk'],['Description',false,'product'],[desktop?(currency?esc(currency)+' / CTN':'Per CTN'):'Price',true,'price'],
      ...progressColumns.map(([key,label])=>[label,true,key]),
      ['Line CBM',true,'cbm'],[desktop?('Desk'+(currency?' '+esc(currency):' amount')):'Line Amount',true,'amount'],['Expiry',false,'expiry'],[desktop?'Notice':'Message',false,'message'],['Action',false,'action']];
    const body=lines.map((entry,index)=>{
      const pending=!activeDesk&&entry.portionDesk!==0&&!invoiced&&entry.customerShortfall?.arranged?entry.deskPortions?.find(part=>part.desk===0):null;
      const pendingRow=pending?shortfallRemainderLine(entry,pending,project):'';
      const assigned=pending?entry.deskPortions.filter(part=>part.desk>0&&part.quantity>(part.invoiced||0)):[];
      if(pending&&!assigned.length)return pendingRow;
      const line=pending?{...entry,deskPortions:assigned,portionDesk:assigned.length===1?assigned[0].desk:undefined,
        orderQty:assigned.reduce((n,part)=>n+part.quantity-(part.invoiced||0),0),
        allocQty:assigned.reduce((n,part)=>n+Math.max(0,(part.planned??part.allocated)-(part.invoiced||0)),0),
        deskAllocDisplay:assigned.reduce((n,part)=>n+Math.max(0,part.allocated-(part.invoiced||0)),0)}:entry;
      const inBulkQueue=deskAssignmentQueue?.bulk&&deskAssignmentQueue.changes.has(line.taskId);
      const checkbox=pendingIds.has(line.taskId)||inBulkQueue?'<label class="desk-bulk-check"><input type="checkbox" data-desk-bulk-row="'+esc(line.taskId)+'" aria-label="Select '+esc(line.name||line.taskId)+'" '+(inBulkQueue?'checked disabled':deskBulkSelection.has(line.taskId)?'checked':'')+'></label>':'';
      const desks=pending?assigned.map(part=>part.desk):[line.portionDesk??activeDesk];
      const {progress,displayed}=project(line,desks);
      const measured=deskCartonMeasurement(line.taskId,holds);
      const cbm=measured?.dimensions.status==='CONFIRMED'&&measured.line.cbm>0?measured.line.cbm:line.cbm;
      const loaded=quantityTotals([{...line,cbm,loaded:progress.loaded}],'loaded'),locked=(data.deskLocks||[]).some(hold=>hold.customerId===selectedCustomer&&hold.desk===(line.portionDesk??taskDesk(line.taskId))&&(hold.status!=='ISSUED'||hold.archiveRequired===true)),hasSplit=Boolean(data.desks?.some(state=>state.customerId===selectedCustomer&&state.assignments.some(row=>row.taskId===line.taskId&&row.parts))||line.deskPortions?.length>1);
      const optionKnown=activeDesk&&data.deskAvailable&&data.deskMetadataVersion>=2&&!locked&&!invoiced&&line.orderQty>0;
      const editable=optionKnown;
      const edit=editable?"<button type=\"button\" data-desktop-task=\""+esc(line.taskId)+'" data-split="'+hasSplit+'" data-row="'+String(index+1).padStart(3,"0")+'" aria-label="Edit '+esc(line.name)+'" '+(canMoveAssignedDesk()?'':'disabled')+'>'+editIcon+' Edit</button>':'';
      const cartonNotice=!invoiced&&!locked&&!(cbm>0)&&measured?.dimensions.status==='PENDING'?
        '<button type="button" class="cbm-issue-pill carton-review-notice" data-carton-list="'+esc(measured.list.id)+'" data-carton-task="'+esc(line.taskId)+'">Dimensions ready for review</button>':'';
      const missingCbm=!cartonNotice&&!invoiced&&!locked&&line.orderQty>0&&!(cbm>0)?line.taskId:'';
      const short=Boolean(line.customerShortfall?.splitRequired||line.customerShortfall?.toArrange>0&&line.customerShortfall?.route==='SUPPORT_SPLIT');
      const changed=Boolean(quantityHistoryMarker(line.taskId));
      const product='<small>'+esc(line.barcode)+'</small><strong>'+esc(line.name)+'</strong><small>'+esc(line.packing)+'</small>';
      const amount=desktop?quantityTotals([{...line,requested:progress.requested}],'requested').amount:loaded.amount;
      const canReviewSplit=line.customerShortfall?.splitRequired===true&&optionKnown&&canMoveAssignedDesk()&&activeDesk===taskDesk(line.taskId);
      const notice=desktop?desktopDeskNotice(line,progress,missingCbm,cartonNotice,canReviewSplit):
        (line.customerShortfall?.splitRequired?(sourcingMessage(line)||'<span>Purchase stopped waiting. Please split the shipment.<br><small>Purchase 通知不再等货，请进行拆单。</small></span>'):(pending?'':sourcingMessage(line)))+
        (canReviewSplit?splitNoticeButton(line.taskId,'Review split'):'')+cartonNotice;
      const desktopRow='<small class="desktop-desk-label">'+String(index+1).padStart(3,'0')+'</small>';
      const deskControl='<div class="desk-control">'+(hasSplit&&!activeDesk?'<select class="unassigned" data-desk-task="'+esc(line.taskId)+'" aria-label="Pending actions" '+(!data.deskAvailable||deskBusy||deskPending()||deskAssignmentQueue||invoiceBusy?'disabled':'')+'><option value="0" hidden>Pending</option><option value="SPLIT">Assign to Desk…</option><option value="DELETE">Delete</option></select>':hasSplit?'<button type="button" class="desk-portions" title="Manage split shipment 分批出货" data-desk-split="'+esc(line.taskId)+'" '+(!data.deskAvailable||deskBusy||deskPending()||invoiceBusy?'disabled':'')+'>'+splitDeskLabel(line)+'</button>':'<select class="'+(displayedDesk(line.taskId)===0?'unassigned':'')+'" data-desk-task="'+esc(line.taskId)+'" aria-label="Desk for '+esc(line.name||line.taskId)+'" '+(!data.deskAvailable||data.deskMetadataVersion<2||(!deskAssignmentQueue&&(deskBusy||deskPending()))||deskAssignmentQueue?.bulk||invoiceBusy||locked||invoiceAttempts.has(company+'|'+order.id)?'disabled':'')+'><option value="0" '+(displayedDesk(line.taskId)===0?'selected hidden':'')+'>'+deskAssignmentLabel(0)+'</option>'+[1,2,3].map(desk=>'<option value="'+desk+'" '+(displayedDesk(line.taskId)===desk?'selected':'')+' '+(deskLock(desk)&&taskDesk(line.taskId)!==desk?'disabled':'')+'>'+deskAssignmentLabel(desk)+'</option>').join('')+'<option value="SPLIT" '+(deskAssignmentQueue?'disabled':'')+'>Split</option>'+(!activeDesk?'<option value="DELETE">Delete</option>':'')+'</select>')+deskAssignees(line,hasSplit,names)+'</div>';
      const action=desktop?(invoiced?'<span>Invoiced</span>':locked?'<span>Locked</span>':edit||deskControl):'';
      return '<tr data-task="'+esc(line.taskId)+'" data-desk-short="'+short+'" data-desk-changed="'+changed+'"><td class="desk-cell" data-col="desk"><div class="desk-grid">'+checkbox+(desktop?desktopRow+(edit?deskControl:''):deskControl)+'</div></td><td class="description" data-col="product">'+product+'</td><td class="num price-cell" data-col="price" data-label="Price">'+(desktop?'':'<span>'+number(line.pricePc,2)+'</span>')+'<span>'+number(line.priceCtn,2)+'</span></td>'+progressCells(line,displayed,locked,invoiced,progress)+'<td class="num" data-col="cbm" data-label="Line CBM">'+loadedMetric(stageCbm([{cbm,verifiedDisplay:displayed}],'loaded'),4,missingCbm)+'</td><td class="num" data-col="amount" data-label="Line Amount">'+loadedMetric(amount,2)+'</td><td data-col="expiry" data-label="Expiry">'+esc((displayed.expiryDates??line.expiryDates??[]).map(expiryDay).join(' · ')||'—')+'</td><td data-col="message">'+notice+'</td><td data-col="action" class="desktop-row-edit">'+action+'</td></tr>'+pendingRow;
    });
    const deskTotal=quantityTotals(progressRows,'requested').amount;
    const footer=desktop?'<footer class="desktop-desk-footer"><b>'+(activeDesk?'Desk '+activeDesk:'Pending')+' · '+lines.length+' products</b><span class="desktop-desk-total">'+(activeDesk?'Desk '+activeDesk+' total':'Pending total')+' <strong>'+esc(currency)+' '+loadedMetric(deskTotal,2)+'</strong></span></footer>':'';
    return deskHeader(order,lines,sortState,progressRows,pendingIds.size>0)+
      '<div id="desk-product-table" class="desk-task-table'+(showBulkColumn?' has-bulk-desk':'')+'"><p id="desk-product-empty" hidden>No matching products</p>'+table(columns,body,'detail order-tasks support-order-quantities')+footer+'</div>';
  }

  function updateDeskToolbarLayout(){
    const toolbar=$('desk-product-toolbar');
    if(!toolbar)return;
    const masthead=document.querySelector('body>header');
    const layout=document.body.style;
    layout.setProperty('--desk-masthead-height',masthead.getBoundingClientRect().height+'px');
    // The mobile dropdown menu is an overlay. Anchor the toolbar below its fixed trigger row.
    const menuBottom=[masthead,...document.querySelectorAll('body>nav,body>.master-mobile-page-heading')].reduce((bottom,layer)=>{
      const style=getComputedStyle(layer),height=layer.getBoundingClientRect().height;
      return style.position==='sticky'&&height?Math.max(bottom,(parseFloat(style.top)||0)+height):bottom;
    },0);
    layout.setProperty('--desk-toolbar-top',menuBottom+'px');
    layout.setProperty('--desk-toolbar-height',toolbar.getBoundingClientRect().height+'px');
  }

  function filterDeskProducts(){
    const status=$('desk-product-count');
    if(!status)return;
    const query=deskProductQuery.trim().toLowerCase();
    const tokens=query?query.split(/\s+/):[];
    const rows=$('content').querySelectorAll('.support-order-quantities tbody tr:is([data-task],[data-shortfall-remainder])');
    let matches=0;
    const counts={all:0,short:0,changed:0};
    const mode=desktopDesk.matches?desktopDeskFilter:'all';
    for(const row of rows){
      const product=[...row.querySelector('[data-col="product"]').children].map(field=>field.textContent.toLowerCase()).join(' ');
      const searchMatch=tokens.every(token=>product.includes(token));
      const short=row.dataset.deskShort==='true'||row.hasAttribute('data-shortfall-remainder');
      const changed=row.dataset.deskChanged==='true';
      if(searchMatch){counts.all++;counts.short+=Number(short);counts.changed+=Number(changed);}
      row.hidden=!searchMatch||(mode==='short'&&!short)||(mode==='changed'&&!changed);
      if(!row.hidden)matches++;
    }
    for(const button of document.querySelectorAll('[data-desk-filter]')){
      button.setAttribute('aria-pressed',String(button.dataset.deskFilter===mode));
      button.querySelector('[data-desk-filter-count]').textContent=number(counts[button.dataset.deskFilter]);
    }
    $('desk-product-clear').hidden=!deskProductQuery;
    const empty=$('desk-product-empty');
    if(empty)empty.hidden=(!(query||mode!=='all')||matches!==0||rows.length===0);
    status.textContent=query?(matches?number(matches)+' of '+number(rows.length)+' tasks':'No matching products'):'';
    updateDeskBulkSelection();
  }

  function boardCard(title,tone,count,rows,empty,filter=false){
    const heading='<h3>'+esc(title)+'</h3><span class="support-board-count">'+esc(count)+'</span>';
    const wrapper='<article class="support-board-card" data-tone="'+tone+'">'+(filter
      ?'<button type="button" class="support-board-card-heading" data-dashboard-filter="'+esc(title)+'" aria-pressed="false">'+heading+'</button>'
      :'<div class="support-board-card-heading">'+heading+'</div>');
    const more=rows.length>5?'<details><summary>Show '+(rows.length-5)+' more</summary>'+rows.slice(5).join('')+'</details>':'';
    return wrapper+(rows.length?rows.slice(0,5).join('')+more:'<p>'+esc(empty)+'</p>')+'</article>';
  }
  function boardRow(title,description,attributes){
    return '<button type="button" '+attributes+'><span><strong>'+esc(title)+'</strong><small>'+esc(description)+'</small></span><span class="support-board-arrow" aria-hidden="true">›</span></button>';
  }
  const dashboardLocations=new Map();
  function desktopDashboardLocation(){
    const key=company+'|'+view;
    if(!dashboardLocations.has(key))dashboardLocations.set(key,{search:'',scroll:0,filter:''});
    return dashboardLocations.get(key);
  }
  function renderDesktopDashboard(activeOnly=false){
    const location=desktopDashboardLocation();
    if($('content').querySelector('.support-dashboard-desktop[data-active-only="'+activeOnly+'"]'))location.scroll=document.scrollingElement.scrollTop;
    const buckets={'Urgent':[],'My Actions':[],'Awaiting Others':[],'Ready to Close':[],'Collection':[]};
    const groups=new Map();
    const customerAccount=readCache?.company===company&&readCache.results[0]?.value?.customerAccount;
    const account=customerAccount?.invoicePayments;
    const today=new Date(Date.now()+8*60*60*1000).toISOString().slice(0,10);
    const dayOf=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')&&Number.isFinite(Date.parse(value))?value:'';
    const deadlineSoon=value=>{const days=(Date.parse(value)-Date.parse(today))/86400000;return days<=3;};
    const note=(label,details=[],tone='unknown')=>({label,details,tone});
    function deskAttributes(customerId,desk){
      return 'data-customer-orders="'+esc(customerId)+'" data-dashboard-desk="'+desk+'"';
    }
    function addGroup(customer,desk,line,part){
      const key=JSON.stringify([customer.id,desk,deskBatch(desk,customer.id)]);
      if(!groups.has(key))groups.set(key,{customer,desk,rows:[]});
      if(line)groups.get(key).rows.push({line,part});
      return groups.get(key);
    }
    for(const customer of data.customers){
      const state=data.desks.find(row=>row.customerId===customer.id);
      const assignments=new Map((state?.assignments||[]).map(row=>[row.taskId,row]));
      for(const line of customer.orders.flatMap(order=>order.lines)){
        if(!(line.orderQty>line.invoicedQty))continue;
        const assignment=assignments.get(line.taskId);
        const parts=line.deskPortions?.length?line.deskPortions:assignment?.parts||[];
        for(const part of parts.filter(part=>part.desk&&part.quantity>(part.invoiced||0)))addGroup(customer,part.desk,line,part);
        const pending=pendingOrderLines(line,assignments)[0];
        if(pending&&(!pendingPurchasingPaused()||!assignment||line.customerShortfall?.splitRequired))addGroup(customer,0,line,pending);
        else if(assignment?.desk&&!parts.length)addGroup(customer,assignment.desk,line,null);
      }
      for(const lock of data.deskLocks.filter(row=>row.customerId===customer.id&&row.status==='ISSUED'&&row.archiveRequired)){
        addGroup(customer,lock.desk).archive=true;
      }
    }
    const documentsReady=Boolean(data.documentVersion);
    const collections=new Map();
    let collectionUncertain=!Array.isArray(account?.invoices);
    const financeEntry=new Map((customerAccount?.entries||[]).filter(row=>row.company===company&&row.id&&row.customerId&&row.currency)
      .map(row=>[JSON.stringify([row.customerId,row.currency,row.id]),row]));
    for(const invoice of account?.invoices||[]){
      if(invoice.company!==company||!invoice.id||!invoice.customerId||!invoice.currency)continue;
      const id=JSON.stringify([invoice.customerId,invoice.currency,invoice.id]);
      if(collections.has(id)||!Number.isSafeInteger(invoice.dueCents)||invoice.dueCents<0){
        collections.set(id,null);collectionUncertain=true;continue;
      }
      collections.set(id,{...invoice,dueDate:dayOf(invoice.dueDate)||dayOf(financeEntry.get(id)?.dueDate)});
    }
    const receivables=[...collections.values()].filter(invoice=>invoice&&Number.isSafeInteger(invoice.dueCents)&&invoice.dueCents>0)
      .sort((a,b)=>String(a.dueDate||'9999').localeCompare(String(b.dueDate||'9999')));
    for(const invoice of receivables){
      const due=dayOf(invoice.dueDate),customer=data.customers.find(row=>row.id===invoice.customerId);
      const description=invoice.number+' · '+invoice.currency+' '+number(invoice.dueCents/100,2)+(due?' · Due '+day(due):' · Due date unavailable');
      const row=boardRow(customer?.name||invoice.customerName||invoice.customerId,description,'data-customer-transactions="'+esc(invoice.customerId)+'"');
      buckets.Collection.push(row);
      if(due&&due<today)buckets.Urgent.push(row);
    }
    const detailRows=[];
    const rows=[];
    for(const group of groups.values()){
      const {customer,desk}=group,label=desk?'Desk '+desk:'Pending';
      const state=data.desks.find(row=>row.customerId===customer.id);
      const shipment=state?.shipments?.find(row=>row.desk===desk);
      const batch=deskBatch(desk,customer.id);
      const shipmentDocs=(data.documents||[]).filter(row=>row.customerId===customer.id&&row.desk===desk&&batch&&row.batchId===batch&&!row.superseded);
      const financeReview=shipmentDocs.filter(row=>['$','CN','DN'].includes(row.code)&&!row.financeRecorded);
      const invoiceId=data.deskLocks.find(lock=>lock.customerId===customer.id&&lock.desk===desk&&lock.status==='ISSUED'&&lock.snapshot?.batchId===batch)?.invoiceId;
      const invoice=invoiceId&&data.invoices.find(row=>row.id===invoiceId);
      const due=dayOf(shipment?.lastGateIn?.slice(0,10))||dayOf(shipment?.date);
      const parts=group.rows;
      const shortages=parts.filter(({line})=>line.customerShortfall?.splitRequired);
      const purchaseWaiting=parts.filter(({part})=>part&&isCartonCount(part.planned)&&part.planned<part.quantity-(part.invoiced||0));
      const receiving=parts.filter(({part})=>part&&isCartonCount(part.planned)&&isCartonCount(part.allocated)&&part.allocated<part.planned);
      const packing=(data.delivery?.lists||[]).filter(list=>list.customerId===customer.id&&list.desk?.number===desk&&list.currentAuthorization===true);
      const toPack=packing.flatMap(list=>list.lines).filter(line=>isCartonCount(line.packed)&&isCartonCount(line.quantity)&&line.packed<line.quantity);
      const toLoad=packing.flatMap(list=>list.lines).filter(line=>isCartonCount(line.packed)&&isCartonCount(line.loaded)&&line.loaded<line.packed);
      const ready=Boolean(desk&&data.invoiceVersion&&data.delivery&&parts.length&&parts.every(({part})=>part&&part.invoiceReadyQty>=part.quantity-(part.invoiced||0)));
      const people=parts.map(({line,part})=>line.name+(part?.quantity?' · '+number(part.quantity)+' CTN':''));
      const financeBalance=receivables.filter(row=>row.customerId===customer.id&&row.id===invoiceId);
      const statuses={
        Sales:note('Order received',people,'complete'),
        Purchase:shortages.length?note('Review short delivery',shortages.map(({line})=>line.name),'urgent'):
          purchaseWaiting.length?note('Waiting for purchase',purchaseWaiting.map(({line})=>line.name),'waiting'):
          receiving.length?note('Awaiting supplier delivery',receiving.map(({line})=>line.name),'waiting'):
          parts.length&&parts.every(({part})=>part&&isCartonCount(part.planned))?note('Supply arranged',people,'complete'):note('Status unavailable'),
        Warehouse:toPack.length?note('Packing',toPack.map(line=>line.name),'waiting'):
          toLoad.length?note('To load',toLoad.map(line=>line.name),'waiting'):
          ready||invoice?note('Loaded',[],'complete'):
          !data.delivery?note('Status unavailable'):
          !packing.length&&(purchaseWaiting.length||receiving.length)?note('Awaiting stock',[],'neutral'):
          packing.length?note('Warehouse task open',[], 'waiting'):note('Task not opened',[],'neutral'),
        Finance:financeReview.length?note('Awaiting finance review',financeReview.map(row=>row.reference||row.code),'waiting'):
          !documentsReady?note('Status unavailable'):note('Finance documents',shipmentDocs.filter(row=>['$','CN','DN'].includes(row.code)).map(row=>row.reference||row.code),'neutral'),
        Shipping:invoice?.shipmentStatus==='Dispatched'?note('Dispatched',[],'complete'):
          shipment?.date?note('ETD '+day(shipment.date),[shipment.transport,shipment.lastGateIn&&'Last gate in · '+shipment.lastGateIn.replace('T',' ')].filter(Boolean),'neutral'):
          note('ETD unavailable'),
        Collection:financeBalance.length?note('Balance due',financeBalance.map(row=>row.number+' · '+row.currency+' '+number(row.dueCents/100,2)),'waiting'):
          invoice?.balanceCents===0?note('Settled',[],'complete'):note('View customer invoices',[],'neutral')
      };
      const urgent=shortages.length>0||Boolean(due&&deadlineSoon(due)&&!group.archive&&invoice?.shipmentStatus!=='Dispatched');
      const next=group.archive?'Archive invoice':shortages.length?'Review supplier shortfall':!desk?'Assign to Desk':
        ready?'Review sales invoice':purchaseWaiting.length?'Wait for Purchase':receiving.length?'Wait for supplier delivery':
        toPack.length?'Wait for packing':toLoad.length?'Wait for loading':financeReview.length?'Wait for Finance':
        !shipment?.date?'Set shipment date':'Review Desk progress';
      const category=urgent?'Urgent':group.archive?'Ready to Close':!desk||ready||next==='Set shipment date'?'My Actions':'Awaiting Others';
      const attrs=deskAttributes(customer.id,desk);
      buckets[category].push(boardRow(customer.name,label+' · '+next,attrs));
      const index=detailRows.push({customer,desk,statuses,attrs,category,hasCollection:financeBalance.length>0})-1;
      rows.push('<tr><th scope="row">'+esc(customer.name)+'</th><td>'+label+'</td><td>'+day(due)+'</td>'+
        Object.entries(statuses).map(([department,status])=>'<td><button type="button" class="support-stage-button" data-tone="'+status.tone+'" data-dashboard-row="'+index+'" data-dashboard-department="'+department+'" title="'+esc(status.label)+'">'+esc(status.label)+'</button></td>').join('')+
        '<td>'+esc(urgent&&due?due<today?'Overdue':'Due within 3 days':shortages.length?'Supplier shortfall':'—')+'</td><td>'+esc(next)+'</td>'+
        '<td><button type="button" class="primary" '+attrs+'>Open Desk</button></td></tr>');
    }
    const available=Boolean(data.deskAvailable&&data.delivery&&data.invoiceVersion);
    const cards=Object.entries(buckets).map(([title,items])=>boardCard(title,title==='Urgent'?'urgent':title==='My Actions'?'waiting':'normal',
      (title==='Collection'?!collectionUncertain:available)?items.length:'—',items,
      (title==='Collection'?!collectionUncertain:available)?'No tasks':'Status unavailable',true)).join('');
    const headers=['Customer','Desk','Deadline','Sales','Purchase','Warehouse','Finance','Shipping','Collection','Notice','Next Step',''];
    const unresolvedCustomers=!data.deskAvailable?data.customers.filter(customer=>customer.openTaskCount>0):[];
    $('content').innerHTML='<div class="support-dashboard support-dashboard-desktop" data-active-only="'+activeOnly+'">'+(activeOnly?'':'<section class="support-board" aria-label="Action queue"><div class="support-board-grid">'+cards+'</div></section>')+
      '<section class="support-order-progress"><div class="support-dashboard-table-toolbar"><h2>Active Orders</h2><input type="search" placeholder="Find a customer" aria-label="Find a customer" data-dashboard-search></div>'+
      (data.deskAvailable&&rows.length?'<div class="support-progress-table" role="region" aria-label="Customer Desk progress"><table><thead><tr>'+headers.map(header=>'<th scope="col">'+esc(header)+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>':
        !data.deskAvailable?'<p>'+(initialOrdersVisible?'Loading Desk details…':'Desk details unavailable.')+'</p><ul class="support-dashboard-customers">'+unresolvedCustomers.map(customer=>'<li>'+esc(customer.name)+'</li>').join('')+'</ul>':'<p>No active Desks.</p>')+
      '</section></div>';
    const root=$('content');
    const search=root.querySelector('[data-dashboard-search]');
    function applySearch(){
      const query=location.search.trim().toLowerCase();
      root.querySelectorAll('tbody tr').forEach((row,index)=>{
        const detail=detailRows[index];
        row.hidden=!detail.customer.name.toLowerCase().includes(query)||Boolean(location.filter&&
          (location.filter==='Collection'?!detail.hasCollection:detail.category!==location.filter));
      });
      root.querySelectorAll('.support-dashboard-customers li').forEach(row=>{row.hidden=!row.textContent.toLowerCase().includes(query);});
      root.querySelectorAll('[data-dashboard-filter]').forEach(button=>button.setAttribute('aria-pressed',String(location.filter===button.dataset.dashboardFilter)));
    }
    search.value=location.search;
    search.oninput=()=>{location.search=search.value;applySearch();};
    for(const button of root.querySelectorAll('[data-dashboard-filter]'))button.onclick=()=>{
      location.filter=location.filter===button.dataset.dashboardFilter?'':button.dataset.dashboardFilter;
      applySearch();
    };
    applySearch();
    if(location.scroll)requestAnimationFrame(()=>{if(search.isConnected)document.scrollingElement.scrollTop=location.scroll;});
    for(const button of root.querySelectorAll('[data-dashboard-department]'))button.onclick=()=>{
      const group=detailRows[Number(button.dataset.dashboardRow)],department=button.dataset.dashboardDepartment,status=group.statuses[department];
      const dialog=document.createElement('dialog');
      dialog.className='desk-split-dialog support-desktop-split support-dashboard-dialog';
      dialog.setAttribute('aria-label',department+' details');
      const destination=department==='Collection'?'data-customer-transactions="'+esc(group.customer.id)+'"':group.attrs;
      dialog.innerHTML='<header class="dialog-header"><h2>'+esc(group.customer.name)+'</h2><button type="button" aria-label="Close">×</button></header>'+
        '<div class="split-body"><h3>'+esc(department)+' · '+(group.desk?'Desk '+group.desk:'Pending')+'</h3><p>'+esc(status.label)+'</p>'+
        (status.details.length?'<ul>'+status.details.map(text=>'<li>'+esc(text)+'</li>').join('')+'</ul>':'')+'</div>'+
        '<footer><button type="button" class="primary" '+destination+'>'+ (department==='Collection'?'Open invoices':'Open Desk')+'</button></footer>';
      document.body.append(dialog);
      dialog.querySelector('header button').onclick=()=>dialog.close();
      dialog.querySelector('footer button').onclick=()=>dialog.close();
      dialog.addEventListener('close',()=>dialog.remove(),{once:true});
      dialog.showModal();
    };
    $('count').textContent='';
  }
  function renderDashboard(customerId=''){
    const active=data.customers.filter(customer=>customer.openTaskCount>0&&(!customerId||customer.id===customerId));
    const needsReview=[];
    const needsDesk=[];
    const archives=[];
    const invoices=[];
    const ordersByCustomer=new Map(active.map(customer=>[customer.id,customerOrders(customer.id)]));
    const stateByCustomer=new Map(data.desks.map(state=>[state.customerId,state]));
    for(const order of data.orders){
      for(const line of order.lines){
        if(!(line.orderQty>line.invoicedQty)||!line.customerShortfall?.splitRequired)continue;
        const reason=line.customerShortfall.purchaseSourcingReason;
        const desk=stateByCustomer.get(order.customerId)?.assignments.find(row=>row.taskId===line.taskId)?.desk;
        needsReview.push(boardRow(order.customerName,line.name+(reason?' · '+reason:''),'data-customer-orders="'+esc(order.customerId)+'" data-dashboard-task="'+esc(line.taskId)+'"'+(desk?' data-dashboard-desk="'+desk+'"':'')));
      }
    }
    const pendingArchives=new Map();
    for(const customer of data.customers){
      const attempt=deskAttempts.get(company+'|'+customer.id)?.input;
      if(attempt?.action!=='DESK_ARCHIVE')continue;
      pendingArchives.set(customer.id,attempt.desk);
      archives.push(boardRow(customer.name,'Desk '+attempt.desk+' · Archive confirmation pending',
        'data-customer-orders="'+esc(customer.id)+'" data-dashboard-desk="'+attempt.desk+'"'));
    }
    for(const state of data.desks){
      for(const desk of [1,2,3]){
        const customer=data.customers.find(row=>row.id===state.customerId);
        if(!customer)continue;
        const action='data-customer-orders="'+esc(customer.id)+'" data-dashboard-desk="'+desk+'"';
        const lock=data.deskLocks.find(row=>row.customerId===state.customerId&&row.desk===desk);
        if(lock?.status==='ISSUED'&&lock.archiveRequired&&pendingArchives.get(customer.id)!==desk){
          archives.push(boardRow(customer.name,'Desk '+desk+' · Archive invoice',action));
        }
        if(lock||pendingArchives.get(customer.id)===desk||!data.invoiceVersion||!data.delivery)continue;
        const portions=customerOrders(customer.id).flatMap(order=>order.lines.flatMap(line=>(line.deskPortions||[])
          .filter(part=>part.desk===desk&&part.quantity>(part.invoiced||0))));
        if(portions.length&&portions.every(part=>part.invoiceReadyQty>=part.quantity-(part.invoiced||0))){
          invoices.push(boardRow(customer.name,'Desk '+desk+' · Loaded and ready for review',action));
        }
      }
    }
    const invoiceDataReady=Boolean(data.deskAvailable&&data.invoiceVersion&&data.delivery);
    const progress=active.map(customer=>{
      const orders=ordersByCustomer.get(customer.id);
      const lines=orders.flatMap(order=>order.lines.filter(line=>line.orderQty>line.invoicedQty));
      const state=stateByCustomer.get(customer.id);
      const assignments=new Map((state?.assignments||[]).map(row=>[row.taskId,row]));
      const unassigned=data.deskAvailable?lines.filter(line=>!line.customerShortfall?.splitRequired&&pendingOrderLines(line,assignments).length).length:null;
      const link='data-customer-orders="'+esc(customer.id)+'"';
      if(unassigned>0)needsDesk.push(boardRow(customer.name,number(unassigned)+(unassigned===1?' line needs a Desk':' lines need a Desk'),link));
      const nextShipment=(state?.shipments||[]).filter(row=>row.date&&lines.some(line=>
        line.deskPortions.some(part=>part.desk===row.desk&&part.quantity>(part.invoiced||0))||
        assignments.get(line.taskId)?.desk===row.desk)).map(row=>row.date).sort()[0];
      const outstanding=lines.reduce((sum,line)=>sum+line.orderQty-line.invoicedQty,0);
      const loaded=data.delivery&&lines.every(line=>Number.isFinite(line.loadedQty))
        ?lines.reduce((sum,line)=>sum+Math.max(0,line.loadedQty-line.invoicedQty),0):null;
      return '<tr><th scope="row">'+esc(customer.name)+'</th><td data-label="Orders">'+number(orders.length)+'</td><td data-label="Open lines">'+number(lines.length)
        +'</td><td data-label="Pending invoice · CTN">'+number(outstanding)+'</td><td data-label="Loaded · CTN">'+number(loaded)+'</td><td data-label="Next ETD">'+day(nextShipment)
        +'</td><td><button type="button" '+link+' aria-label="Open orders for '+esc(customer.name)+'">Open orders <span aria-hidden="true">→</span></button></td></tr>';
    });
    const board='<section class="support-board" aria-label="Action queue"><h2>Action queue</h2><div class="support-board-grid">'
      +boardCard('Resolve purchase exceptions',needsReview.length?'urgent':'normal',data.delivery?needsReview.length:'—',needsReview,data.delivery?'No open exceptions':'Shipment status unavailable')
      +boardCard('Assign to Desk',needsDesk.length?'waiting':'normal',data.deskAvailable?needsDesk.length:'—',needsDesk,data.deskAvailable?'All open lines have a Desk':'Desk status unavailable')
      +boardCard('Review sales invoices',invoices.length?'waiting':'normal',invoiceDataReady?invoices.length:'—',invoices,invoiceDataReady?'No Desks ready for invoicing':'Invoice readiness unavailable')
      +boardCard('Archive issued invoices',archives.length?'waiting':'normal',data.deskAvailable?archives.length:'—',archives,data.deskAvailable?'No invoices awaiting archive':'Archive status unavailable')
      +'</div></section>';
    $('content').innerHTML='<div class="support-dashboard">'+(initialOrdersVisible?'':board)+'<section class="support-order-progress"><h2>Order progress</h2>'
      +(progress.length?'<div class="support-progress-table" role="region" aria-label="Customer order progress" tabindex="0"><table><thead><tr><th scope="col">Customer</th><th scope="col">Orders</th><th scope="col">Open lines</th><th scope="col">Pending invoice · CTN</th><th scope="col">Loaded · CTN</th><th scope="col">Next ETD</th><th scope="col"><span class="support-sr-only">Action</span></th></tr></thead><tbody>'
        +progress.join('')+'</tbody></table></div>':'<p>No open customer orders.</p>')+'</section></div>';
    $('count').textContent='';
  }
  function applyRememberedLocation(){
    const saved=restoredLocation;
    restoredLocation=null;
    if(saved?.company!==company||!supportPages.has(saved.view))return;
    const member=data.staff?.memberId||data.staff?.staffId;
    view=saved.view;
    if(typeof member==='string'&&member&&saved.member===member){
      if(data.customers.some(customer=>customer.id===saved.customer))selectedCustomer=saved.customer;
      if(data.orders.some(order=>order.id===saved.order&&order.customerId===selectedCustomer))selectedOrder=saved.order;
      if(view==='orders'&&selectedCustomer&&[1,2,3].includes(saved.desk))activeDesk=saved.desk;
    }
    if(view==='orders'&&!selectedCustomer)view='customers';
    if(view==='order'&&!selectedOrder)view=selectedCustomer?'orders':'customers';
  }
// Compare the view's own markup, excluding enhancements mounted by DeskDelivery.
  const renderedOrderMarkup=new WeakMap();
  let renderedOrderId='';
  function rememberOrderMarkup(root){
    for(const element of root.querySelectorAll('.desk-header,#desk-product-toolbar,thead,tbody td,.desktop-desk-footer'))
      renderedOrderMarkup.set(element,element.outerHTML);
  }
  function updateOrderElement(existing,replacement){
    if(renderedOrderMarkup.get(existing)===replacement.outerHTML)return existing;
    renderedOrderMarkup.set(replacement,replacement.outerHTML);
    existing.replaceWith(replacement);
    return replacement;
  }
  function deskRowKey(row,index){
    if(row.hasAttribute('data-task'))return 'task:'+row.dataset.task;
    if(row.hasAttribute('data-shortfall-remainder'))return 'remainder:'+row.dataset.shortfallRemainder;
    return 'other:'+index;
  }
  function updateDeskTable(existing,replacement,allowReorder){
    const oldTable=existing.querySelector('.support-order-quantities');
    const newTable=replacement.querySelector('.support-order-quantities');
    if(!oldTable||!newTable){
      if(existing.outerHTML!==replacement.outerHTML)existing.replaceWith(replacement);
      return;
    }
    existing.className=replacement.className;
    updateOrderElement(oldTable.tHead,newTable.tHead);
    const footer=existing.querySelector('.desktop-desk-footer'),nextFooter=replacement.querySelector('.desktop-desk-footer');
    if(footer&&nextFooter)updateOrderElement(footer,nextFooter);
    const body=oldTable.tBodies[0];
    const next=new Map([...newTable.tBodies[0].rows].map((row,index)=>[deskRowKey(row,index),row]));
    const prior=new Map([...body.rows].map((row,index)=>[deskRowKey(row,index),row]));
    for(const [key,row] of prior)if(!next.has(key))row.remove();
    let sequence=[...next.keys()];
    if(!allowReorder){
      // Insert new rows beside a known neighbour without moving any surviving row.
      const before=new Map();
      let anchor=null;
      for(const key of sequence.slice().reverse()){
        if(prior.has(key))anchor=key;
        else{
          if(!before.has(anchor))before.set(anchor,[]);
          before.get(anchor).push(key);
        }
      }
      sequence=[...prior.keys()].filter(key=>next.has(key))
        .flatMap(key=>[...(before.get(key)||[]).reverse(),key]).concat((before.get(null)||[]).reverse());
    }
    let cursor=body.firstElementChild;
    for(const key of sequence){
      const replacementRow=next.get(key);
      let row=prior.get(key);
      if(!row){
        row=replacementRow;
        for(const cell of row.cells)renderedOrderMarkup.set(cell,cell.outerHTML);
      }else{
        // Keep the row itself, including unchanged controls and scroll anchoring.
        row.dataset.deskShort=replacementRow.dataset.deskShort??'false';
        row.dataset.deskChanged=replacementRow.dataset.deskChanged??'false';
        const cells=[...replacementRow.cells];
        if(row.cells.length===cells.length)[...row.cells].forEach((cell,column)=>updateOrderElement(cell,cells[column]));
        else{
          if(row===cursor)cursor=replacementRow;
          row.replaceWith(replacementRow);
          row=replacementRow;
          for(const cell of row.cells)renderedOrderMarkup.set(cell,cell.outerHTML);
        }
      }
      if(row!==cursor)body.insertBefore(row,cursor);
      cursor=row.nextElementSibling;
    }
  }
  function paintOrderContent(order,patch,allowReorder){
    const root=$('content');
    const header=root.querySelector(':scope > .desk-header');
    const toolbar=$('desk-product-toolbar'),products=$('desk-product-table');
    const orderId=company+'|'+order.id;
    if(!patch||renderedOrderId!==orderId||!header||!toolbar||!products){
      root.innerHTML=orderContent(order);
      renderedOrderId=orderId;
      rememberOrderMarkup(root);
      return;
    }
    const block=document.createElement('template');
    block.innerHTML=orderContent(order);
    const next=block.content;
    const search=$('desk-product-search');
    const hadSearchFocus=document.activeElement===search;
    const start=hadSearchFocus?search.selectionStart:null,end=hadSearchFocus?search.selectionEnd:null;
    updateOrderElement(header,next.querySelector('.desk-header'));
    updateOrderElement(toolbar,next.querySelector('#desk-product-toolbar'));
    updateDeskTable(products,next.querySelector('#desk-product-table'),allowReorder);
    if(hadSearchFocus&&$('desk-product-search')!==search){
      $('desk-product-search').focus({preventScroll:true});
      if(start!==null&&end!==null)$('desk-product-search').setSelectionRange(start,end);
    }
  }
  const originalPending=document.createElement('details');
  const originalPendingSummary=document.createElement('summary');
  originalPendingSummary.textContent='New orders awaiting Desk assignment';
  const originalPendingStatus=document.createElement('p');
  originalPendingStatus.setAttribute('role','status');
  const originalPendingRows=document.createElement('ul');
  const originalPendingButton=document.createElement('button');
  originalPendingButton.type='button';
  originalPendingButton.textContent='Load orders';
  originalPending.append(originalPendingSummary,originalPendingStatus,originalPendingRows,originalPendingButton);
  let originalPendingScope='', originalPendingCursor='', originalPendingSequence=0;
  function renderOriginalPending(){
    const scope=company==='NCT'&&data?.company===company&&selectedCustomer?
      JSON.stringify([company,selectedCustomer]):'';
    if(!originalPending.isConnected)$('notice').after(originalPending);
    if(scope!==originalPendingScope){
      originalPendingScope=scope; originalPendingSequence++; originalPendingCursor='';
      originalPendingRows.replaceChildren(); originalPendingStatus.textContent='';
      originalPendingButton.disabled=false; originalPendingButton.textContent='Load orders';
      originalPending.open=false;
    }
    originalPending.hidden=!scope;
  }
  originalPendingButton.onclick=async()=>{
    if(!originalPendingScope)return;
    const scope=originalPendingScope, sequence=++originalPendingSequence;
    const customerId=selectedCustomer, after=originalPendingCursor;
    originalPendingButton.disabled=true;
    originalPendingStatus.textContent='Loading pending orders.';
    try{
      const result=await send('SUPPORT_ORIGINAL_PENDING_READ_REQUEST',{customerId,after});
      if(sequence!==originalPendingSequence||scope!==originalPendingScope||company!=='NCT'||selectedCustomer!==customerId)return;
      if(!Array.isArray(result?.rows)||result.rows.some(row=>row.company!==company||row.customerId!==customerId||!Array.isArray(row.lines)))throw Error();
      if(!after)originalPendingRows.replaceChildren();
      for(const row of result.rows){
        const item=document.createElement('li');
        item.textContent=row.receivedAt+' | '+row.receiptId+' | '+row.lines.length+' lines, '+
          row.lines.reduce((sum,line)=>sum+line.requestedCartons,0)+' CTN';
        originalPendingRows.append(item);
      }
      originalPendingCursor=result.next||'';
      originalPendingButton.textContent=originalPendingCursor?'Load more':'Refresh';
      originalPendingStatus.textContent=originalPendingRows.children.length?'Awaiting Desk assignment.':
        originalPendingCursor?'Continue to the next results.':'No new orders awaiting Desk assignment.';
    }catch(_){
      if(sequence!==originalPendingSequence||scope!==originalPendingScope)return;
      originalPendingStatus.textContent='Pending orders could not be verified. Try again.';
    }finally{
      if(sequence===originalPendingSequence)originalPendingButton.disabled=false;
    }
  };

  function render(patchOrder=false){
    renderOriginalPending();
    $('notice').classList.toggle('support-initial-read-status',initialOrdersVisible&&busy);
    if(data?.company===company&&supportPages.has(view)&&!(initialOrdersVisible&&restoredLocation)){
      const member=data.staff?.memberId||data.staff?.staffId||'';
      locationStore.save('support',{company,view,member,customer:selectedCustomer,order:selectedOrder,desk:activeDesk});
    }
    deskToolbarSizing.disconnect();
    if(view!=='orders')deskProductQuery='';
    document.body.classList.toggle('support-dashboard-view',view==='dashboard');document.body.classList.toggle('support-orders-view',view==='orders');document.body.classList.toggle('support-customers-view',view==='customers');document.body.classList.toggle('support-invoices-view',view==='transactions');$('back').hidden=true;$('guide').hidden=true;$('summary').hidden=true;$('subnav').hidden=true;$('customer-filter').hidden=view!=='transactions';$('order-filter').hidden=true;$('invoice-period').hidden=view!=='invoiceRegister';
    document.querySelectorAll('nav [data-view]').forEach(button=>button.classList.toggle('active',button.dataset.view===view));
    $('company-name').textContent=company==='NCT'?'North Cape Trading Sdn. Bhd.':'Global HR';$('title').textContent={dashboard:'Dashboard',customers:'Customers',orders:'Orders',transactions:'Invoices & Payments',invoiceRegister:'Invoice Register'}[view]||'Customers';
    if(!data){$('content').innerHTML='<div class="loading">'+(busy?'Loading customer orders…':'Customer orders have not loaded.')+'</div>';$('count').textContent='';return;}
    if(view==='dashboard'){
      if(desktopDesk.matches)renderDesktopDashboard();
      else renderDashboard();
      return;
    }
    if(initialOrdersVisible){
      if(view==='orders'&&desktopDesk.matches&&!selectedCustomer){renderDesktopDashboard(true);return;}
      if((view==='orders'||view==='order')&&selectedCustomer){
        const name=data.customers.find(row=>row.id===selectedCustomer)?.name;
        if(name)$('company-name').textContent=name;
        renderDashboard(selectedCustomer);
      }else{
        $('content').innerHTML='<div class="loading">Loading '+(view==='customers'?'the customer directory':'invoice details')+'…</div>';
        $('count').textContent='';
      }
      return;
    }
    if(view==='customers'){
      const query=$('search').value.trim().toLowerCase();
      const rows=query?data.customers.filter(row=>[row.name,row.country,row.port].some(value=>String(value||'').toLowerCase().includes(query))):data.customers;
      const ordered = [...rows].sort((a, b) => compareCustomerText(a.name, b.name) || compareCustomerText(a.id, b.id));
      $('count').textContent=rows.length+' customers';
      $('content').innerHTML=table([['Customer'],['Country'],['Port Name'],['Currency'],['Payment Term'],['Profile']],ordered.map(row=>{
        const edit=row.profile?'<button type="button" class="icon-link overview-profile" data-profile="'+esc(row.id)+'" aria-label="Edit profile for '+esc(row.name)+'">'+profileIcon+'</button>':'—';
        return '<tr><td><strong>'+esc(row.name)+'</strong></td><td>'+esc(row.country||'—')+'</td><td>'+esc(row.port||'—')+'</td><td>'+esc(row.currency||'—')+'</td><td>'+esc(row.profile?.paymentTerm||'—')+'</td><td class="overview-profile-cell">'+edit+'</td></tr>';
      }),'support-directory');
      return;
    }
    if(view==='invoiceRegister'){renderInvoiceRegister();return;}
    const customer=data.customers.find(row=>row.id===selectedCustomer);
    if(!customer){
      if(view==='orders'&&desktopDesk.matches){renderDesktopDashboard(true);return;}
      $('content').innerHTML='<div class="empty">Select a customer to view '+(view==='orders'?'order tasks.':'transactions.')+'</div>';$('count').textContent='';return;
    }
    if(view!=='transactions')$('company-name').textContent=customer.name;
    if(view==='transactions'){
      const charges=(customer.transactions||[]).filter(row=>['CHARGE_INV','CHARGE_INVOICE_DOCUMENT'].includes(row.type)||row.invoiceKind==='STANDALONE_DN');
      const qualified=customer.invoices.filter(row=>{
        const orderId=String(row.lines?.[0]?.orderId||row.orderId||'');
        const files=supportDocs(row.customerId,orderId,row.id,'SI');
        return canListShipmentInvoice(row,[...files,...documents(row.customerId,[row.id])
          .filter(file=>file.type==='SALES_INV'&&file.shipmentId===row.id)
          .map(file=>({...file,customerId:row.customerId}))]);
      });
      const otherCharges=charges.filter(row=>row.invoiceKind==='STANDALONE_DN'||
        canListShipmentInvoice(row,[{...row,customerId:customer.id}]));
      const rows=matching([...qualified,...otherCharges].map(row=>({...row,customerName:customer.name})))
        .sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));
      const legend=documentGuides.map(([code,label])=>'<li><strong>'+documentLabel(code)+'</strong> '+esc(label)+'</li>').join('');
      $('content').innerHTML='<section class="invoice-toolbar"><button type="button" class="primary invoice-add" data-new-charge="'+esc(customer.id)+'">+ Add Invoice / Debit Note</button><ul class="invoice-legend" aria-label="Document codes">'+legend+'</ul></section>'+invoiceTable(rows);
      $('count').textContent=rows.length+' invoices';return;
    }
    const order=activeOrder();
    if(!order){$('content').innerHTML='<div class="empty">No outstanding order tasks.</div>';$('count').textContent='0 tasks';return;}
    $('order-filter').hidden=true;
    paintOrderContent(order,patchOrder===true||patchOrder==='confirmed-sort',patchOrder==='confirmed-sort');
    updateDeskAssignmentStatus();
    filterDeskProducts();
    updateDeskToolbarLayout();
    for(const layer of document.querySelectorAll('body>header,body>nav,body>.master-mobile-page-heading,#desk-product-toolbar'))deskToolbarSizing.observe(layer);
    const deliveryCompany=company,deliveryCustomer=selectedCustomer;
    window.DeskDelivery?.mountSupport({company,model:data,root:$('content'),customerId:selectedCustomer,desk:activeDesk,lines:viewLines(order),showOpenedTime:true,canSend:activeDesk>0&&!busy&&!deskBusy&&!deskPending()&&!invoiceBusy&&!deskLock(),send,
      applyReceipt(result){if(company!==deliveryCompany||!data)return;deskReceiptEpoch++;if(result.deskState){data.desks=data.desks.filter(row=>row.customerId!==result.deskState.customerId).concat(result.deskState);if(readCache?.company===company&&readCache.results[2].status==='fulfilled')readCache.results[2].value.desks=data.desks;}data.delivery.pendingAuthorizations=(data.delivery.pendingAuthorizations||[]).filter(row=>row.requestId!==result.requestId);data.delivery.lists=data.delivery.lists.filter(row=>row.id!==result.list.id).concat(result.list);if(readCache?.company===company&&readCache.results[1].status==='fulfilled')readCache.results[1].value=data.delivery;if(selectedCustomer===deliveryCustomer)$('notice').textContent=result.status==='CANCELLED'?'Warehouse task recalled.':'Desk authorized to Warehouse.';render();},invalidate(){queueDeliveryInvalidation(deliveryCompany);}});
  }
  const profileFields=[['preferredCurrency','Currency',['','USD','MYR','SGD','RMB','JPY']],['paymentTerm','Payment Term',["","COD","30%+70%","7 Days","14 Days","21 Days","30 Days","45 Days","60 Days"]],['destinationPortName','Port Name'],['picTitle','Contact Title',['','MR','MRS','MS','DR']],['picName','Contact Name'],['mobileNo','Mobile No.'],['whatsapp','WhatsApp',['','YES','NO']],['primaryEmail','Email'],['companyWebsite','Website'],['address1','Address Line 1'],['address2','Address Line 2'],['address3','Address Line 3'],['natureOfBusiness','Business Type',['','WHOLESALE','RETAIL','E-COMMERCE','SOURCING AGENT','OTHERS']]];
  let profileCustomer='',profileBusy=false,profileSnapshot=null;const profileAttempts=new Map();
  let profileOriginalValues,profileSession=0,profileNeedsReadback=false;
  function editableProfileValues() {
    return Object.fromEntries(profileFields.map(([key]) => {
      const value = $('profile-fields').querySelector('[name="'+key+'"]').value.trim();
      return [key, key==='primaryEmail' ? value.toLowerCase() : value];
    }));
  }
  function changedProfileFields() {
    return Object.fromEntries(Object.entries(editableProfileValues()).filter(([key,value]) => value !== profileOriginalValues[key]));
  }
  function updateProfileSaveButton() {
    const attempt=profileAttempts.get(company+'|'+profileCustomer);
    $('profile-save').disabled=profileBusy || profileNeedsReadback || (!attempt && !Object.keys(changedProfileFields()).length);
  }
  $('profile-fields').addEventListener('input',()=>{
    if(!profileBusy&&!profileNeedsReadback&&Object.keys(changedProfileFields()).length&&$('profile-status').dataset.saved==='true'){
      $('profile-status').dataset.saved='false';
      $('profile-status').textContent='Changes are shared with Sales.';
    }
    updateProfileSaveButton();
  });
  function openProfile(id,focusField){const customer=data.customers.find(row=>row.id===id);if(!customer?.profile||profileBusy)return;profileSession++;profileNeedsReadback=false;$('profile-status').dataset.saved='false';profileCustomer=id;profileSnapshot=customer.profile;const attempt=profileAttempts.get(company+'|'+id);$('profile-identity').textContent=customer.name+' · '+(customer.country||'—');$('profile-fields').innerHTML=profileFields.map(([key,label,choices])=>'<label>'+label+(choices?'<select name="'+key+'"'+(key==='paymentTerm'&&!profileSnapshot[key]?' class="payment-term-unset"':'')+'>'+choices.map(value=>'<option '+(String(profileSnapshot[key]||'')===value?'selected ':'')+'value="'+esc(value)+'">'+esc(value||'—')+'</option>').join('')+'</select>':'<input name="'+key+'" maxlength="500" value="'+esc(profileSnapshot[key]||'')+'">')+'</label>').join('');$('profile-fields').disabled=Boolean(attempt);profileOriginalValues=editableProfileValues();updateProfileSaveButton();$('profile-save').textContent=attempt?'Retry Save':'Save';$('profile-status').textContent=attempt?'The earlier save was not confirmed. Retry the same changes.':focusField==='paymentTerm'?'Choose the customer’s payment term.':'Changes are shared with Sales.';$('customer-profile').showModal();if(focusField==='paymentTerm')$('profile-fields').querySelector('[name=paymentTerm]').focus();}
  $('profile-form').onsubmit=async event=>{
    event.preventDefault();
    if(profileBusy||profileNeedsReadback||!profileSnapshot)return;
    const saveCompany=company,customerId=profileCustomer,key=company+'|'+customerId,session=profileSession;
    const sameForm=()=>company===saveCompany&&profileSession===session&&$('customer-profile').open;
    let attempt=profileAttempts.get(key);
    if(!attempt){
      const patch=changedProfileFields();
      if(!Object.keys(patch).length)return;
      attempt={requestId:crypto.randomUUID(),input:{customerId,revision:profileSnapshot.revision,patch}};
      profileAttempts.set(key,attempt);
    }
    profileBusy=true;
    $('profile-fields').disabled=true;
    $('profile-save').disabled=true;
    $('profile-status').textContent='Saving…';
    try{
      const result=await send('SUPPORT_CUSTOMER_SAVE_REQUEST',attempt.input,attempt.requestId);
      if(result.company!==saveCompany||result.requestId!==attempt.requestId||result.customerId!==customerId||!result.saved)
        throw Error('Customer profile save could not be confirmed.');
      profileAttempts.delete(key);
      if(sameForm()){
        profileNeedsReadback=!result.unchanged;
        $('profile-save').textContent='Save';
        $('profile-status').dataset.saved=String(!result.unchanged);
        $('profile-status').textContent=result.unchanged?'No changes to save.':'Saved 已保存';
        if(result.unchanged)profileOriginalValues=editableProfileValues();
      }
      if(!result.unchanged&&company===saveCompany){
        try{await load([5],true);}catch(_){}
        if(sameForm()){
          const fresh=data?.customers.find(row=>row.id===customerId)?.profile;
          if(fresh?.revision&&fresh.revision!==attempt.input.revision){
            profileSnapshot=fresh;
            for(const [field] of profileFields)$('profile-fields').querySelector('[name="'+field+'"]').value=fresh[field]||'';
            profileOriginalValues=editableProfileValues();
            profileNeedsReadback=false;
          }else{
            $('profile-status').textContent='Saved 已保存 · Close and reopen before making another change.';
          }
        }
      }
    }catch(error){
      const rejected=/profile changed|Invalid |Only editable/.test(error.message);
      if(rejected)profileAttempts.delete(key);
      if(sameForm()){
        $('profile-status').textContent=error.message;
        $('profile-save').textContent=rejected?'Save':'Retry Save';
      }
    }finally{
      profileBusy=false;
      if(sameForm()){
        $('profile-fields').disabled=profileNeedsReadback||profileAttempts.has(key);
        updateProfileSaveButton();
      }
    }
  };
  // Resume reads share the normal request sequence and never submit a write.
  let resumeNeeded=false,hiddenAt=null,lastResumeAt=-Infinity;
  function resumeWouldInterruptWork(){
    return deskBusy||bookingBusy||invoiceBusy||documentBusy||profileBusy||delivering
      ||deskAttempts.size||bookingAttempts.size||invoiceAttempts.size||documentAttempts.size
      ||profileAttempts.size||deliveryAttempts.size||window.DeskDelivery?.supportPending()
      ||referenceDirty()||detailsDrafts.size||document.querySelector('dialog[open]')
      ||document.activeElement?.matches('input,select,textarea');
  }
  function resumeSupportRead(){
    if(!resumeNeeded||busy||document.hidden||navigator.onLine===false||resumeWouldInterruptWork()
      ||Date.now()-lastResumeAt<10000)return false;
    lastResumeAt=Date.now();
    if(!data)$('notice').textContent='Restoring connection… 正在恢复连接…';
    load(undefined,true,true);
    return true;
  }
function mergeSupportDeskGroup(prior, scoped, company, customerId) {
 if(prior?.company!==company||scoped?.company!==company||scoped.scopeCustomerId!==customerId||
    scoped.desks?.length!==1||scoped.desks[0]?.customerId!==customerId||!scoped.desks[0].revision||
    !prior.desks?.some(desk=>desk.customerId===customerId))throw Error('Check the selected Desk.');
 const oldTasks=new Set(prior.lines.filter(line=>line.customerId===customerId).map(line=>line.taskId));
 const newTasks=new Set(scoped.lines.map(line=>line.taskId));
 if(newTasks.size!==scoped.lines.length||oldTasks.size!==newTasks.size||[...oldTasks].some(id=>!newTasks.has(id))||
    scoped.lines.some(line=>line.customerId!==customerId))throw Error('Original order group changed.');
 const result={...prior,externalInvoiceReference:scoped.externalInvoiceReference,documentState:scoped.documentState,readiness:scoped.readiness};
 for(const key of ['lines','desks','customers','tasks','lists','shipments','deskSummaries','invoiceDesks']){
  const before=prior[key]??[],after=scoped[key]??[];
  if(!Array.isArray(before)||!Array.isArray(after))throw Error('Check the selected Desk projection.');
  const originalInvoices=new Set((prior.shipments??[]).filter(row=>row.customerId===customerId).map(row=>row.id));
  const currentInvoices=new Set((scoped.shipments??[]).filter(row=>row.customerId===customerId).map(row=>row.id));
  const belongs=(row,invoices)=>row.customerId===customerId||key==='customers'&&row.id===customerId||
   key==='deskSummaries'&&newTasks.has(row.taskId)||key==='invoiceDesks'&&invoices.has(row.invoiceId);
  if(after.some(row=>!belongs(row,currentInvoices)))throw Error('Desk result contains another customer.');
  // Replace the affected group in place, so other groups keep their previous order.
  let inserted=false;
  result[key]=before.flatMap(row=>{
   if(!belongs(row,originalInvoices))return [row];
   if(inserted)return [];
   inserted=true;
   return after;
  });
  if(!inserted)result[key].push(...after);
 }
 return result;
}
  async function load(parts,quiet=false,fromResume=false,forceProjection=false,fromDashboard=false,backgroundDeskQueue=null,retainDeskRows=false,deliveryInvalidationCompany=null){
    resumeNeeded=false;
    if(!data)initialOrdersVisible=false;
    const sequence=++readSequence,epoch=deskReceiptEpoch,cache=readCache?.company===company&&data?readCache:null;busy=true;$('refresh').disabled=true;
    if(!quiet){$('login').hidden=true;$('notice').textContent=desktopDesk.matches&&!data?'':'Loading customer orders…';render();}
    const requested=new Set(Array.isArray(parts)&&cache?parts:[0,1,2,3,4,5]);for(const active of activeReadSets.values())for(const index of active)requested.add(index);activeReadSets.set(sequence,requested);
    const types=['FULFILMENT_READ_REQUEST','PACKING_READ_REQUEST','SUPPORT_BOOKING_READ_REQUEST','SUPPORT_INVOICE_READ_REQUEST','SUPPORT_DOCUMENT_READ_REQUEST','SUPPORT_CUSTOMER_READ_REQUEST'];
    const settled=promise=>promise.then(value=>({status:'fulfilled',value}),reason=>({status:'rejected',reason}));
    const scopedCustomer=company==='GHR'&&backgroundDeskQueue&&requested.size===2&&requested.has(1)&&requested.has(2)
      &&[1,2].every(index=>cache?.results[index]?.value?.desks?.some(desk=>desk.customerId===selectedCustomer))?selectedCustomer:null;
    const deskRefresh=quiet&&!deliveryInvalidationCompany&&cache&&requested.has(1)&&requested.has(2)
      ?settled(send('SUPPORT_DESK_REFRESH_READ_REQUEST',scopedCustomer?{customerId:scopedCustomer}:undefined)):null;
    const reads=types.map((type,index)=>{
      if(cache&&!requested.has(index))return cache.results[index];
      if(!deskRefresh||(index!==1&&index!==2))return settled(send(type));
      return deskRefresh.then(result=>{
        if(result.status==='rejected')return result;
        const section=result.value?.[index===1?'packing':'bookings'];
        if(section?.ok!==true)return {status:'rejected'};
        if(!scopedCustomer)return {status:'fulfilled',value:section.value};
        try{return {status:'fulfilled',value:mergeSupportDeskGroup(cache.results[index].value,section.value,cache.company,scopedCustomer)};}
        catch(reason){return {status:'rejected',reason};}
      });
    });
    let ordersPreview=null;
    const showOrdersEarly=desktopDesk.matches&&!cache&&!data&&['dashboard','orders','order'].includes(view);
    const preview=showOrdersEarly?reads[0].then(result=>{
      if(sequence!==readSequence||!['dashboard','orders','order'].includes(view)||data||result.status!=='fulfilled')return;
      try{
        ordersPreview=window.SupportWorkroom.project(result.value,null,null,null,null,null);
      }catch(_){return;}
      data=ordersPreview;
      initialOrdersVisible=true;
      if(restoredLocation&&data.customers.some(customer=>customer.id===restoredLocation.customer))applyRememberedLocation();
      $('staff').textContent=data.staff?.staffName||'';
      $('login').hidden=true;
      $('notice').textContent='Orders loaded. Loading warehouse, Desk, invoice and file details…';
      render();
    }):null;
    const results=await Promise.all(reads);
    await preview;
    activeReadSets.delete(sequence);if(sequence!==readSequence)return;
    scheduleDeliveryInvalidation();
    initialOrdersVisible=false;
    if(deliveryInvalidationCompany&&(company!==deliveryInvalidationCompany||!canReadDeliveryInvalidation())){
      deliveryInvalidations.add(deliveryInvalidationCompany);
      busy=false;$('refresh').disabled=false;
      return;
    }
    if(fromDashboard&&(view!=='dashboard'||document.hidden||resumeWouldInterruptWork()
      ||[0,1,2,3].some(index=>results[index].status==='rejected'))){
      busy=false;$('refresh').disabled=false;
      return false;
    }
    if(fromResume&&resumeWouldInterruptWork()){
      resumeNeeded=true;
      busy=false;$('refresh').disabled=false;
      return;
    }
    if(backgroundDeskQueue&&(deskAssignmentQueue!==backgroundDeskQueue||backgroundDeskQueue.running||epoch!==deskReceiptEpoch)){
      busy=false;
      $('refresh').disabled=false;
      return false;
    }
    if(epoch!==deskReceiptEpoch&&readCache?.company===company){results[2]=readCache.results[2];results[1]=readCache.results[1];}
    const currentDeskRead=results[1].status==='fulfilled'&&results[2].status==='fulfilled';
    if(quiet&&!deliveryInvalidationCompany&&cache){
      for(const index of [1,2])if(results[index].status==='rejected')results[index]=cache.results[index];
      const businessPayload=result=>{const {readAt,...payload}=result?.value||{};return JSON.stringify(payload);};
      if(!forceProjection&&results.every((result,index)=>result===cache.results[index]||businessPayload(result)===businessPayload(cache.results[index]))){busy=false;$('refresh').disabled=false;return;}
    }
    readCache={company,results};
    busy=false;$('refresh').disabled=false;$('refresh').hidden=true;
    if(results[0].status==='rejected'){
      data=null;
      const status=results[0].reason?.readStatus;
      resumeNeeded=status!=='SIGN_IN_REQUIRED'&&status!=='ACCESS_DENIED';
      $('refresh').hidden=!resumeNeeded;
      if(resumeNeeded&&!fromResume){
        setTimeout(()=>{if(sequence===readSequence)resumeSupportRead();},1000);
      }
      $('login').hidden=status!=='SIGN_IN_REQUIRED';
      $('notice').textContent={
        SIGN_IN_REQUIRED:'Sign in to continue. 请登入后继续。',
        ACCESS_DENIED:'You do not have access to this workspace. 你没有这个工作室的访问权限。',
        SESSION_UNCONFIRMED:'Could not check your sign-in status. 暂时无法确认登入状态。'
      }[status]||'Could not load customer orders. 暂时无法读取客户订单。';
      render();
      return;
    }
    try{data=window.SupportWorkroom.project(results[0].value,results[1].status==='fulfilled'?results[1].value:null,results[2].status==='fulfilled'?results[2].value:null,results[3].status==='fulfilled'?results[3].value:null,results[4].status==='fulfilled'?results[4].value:null,results[5].status==='fulfilled'?results[5].value:null);$('staff').textContent=data.staff?.staffName||'';$('login').hidden=true;$('notice').textContent=[results[1].status==='rejected'?'Warehouse quantities could not be loaded; shown as —.':'',results[2].status==='rejected'?'Shipment details could not be loaded.':'',results[3].status==='rejected'?'Invoice readiness could not be loaded.':'',results[4].status==='rejected'?'Support documents could not be loaded.':'',results[5].status==='rejected'?'Full customer directory is unavailable; showing customers with existing orders only.':''].filter(Boolean).join(' ');
      for(const held of results[2].status==='fulfilled'?results[2].value.pendingDeskInvoices||[]:[]){const key=company+'|TASKS:'+held.customerId+':DESK:'+held.desk;if(!invoiceAttempts.has(key)){const lines=held.input.lines.map(part=>{const original=data.orders.flatMap(row=>row.lines).find(line=>line.taskId===part.taskId);return {...original,taskId:part.taskId,quantity:part.quantity,invoiceReadyQty:part.quantity};});invoiceAttempts.set(key,{requestId:held.requestId,input:held.input,review:lines});}}
      for(const hold of data.deskLocks.filter(row=>row.status==='ISSUED')){const key=company+'|TASKS:'+hold.customerId+':DESK:'+hold.desk;if(invoiceAttempts.get(key)?.requestId===hold.requestId)invoiceAttempts.delete(key);}
      for(const [key,attempt]of documentAttempts){if(JSON.parse(key)[0]===company&&window.SupportWorkroom.confirmedDocumentAttempt(attempt,data)){documentAttempts.delete(key);if(documentContext&&documentKey(documentContext)===key)$('documents').close();}}
      const restoring=Boolean(restoredLocation);
      if(restoring)applyRememberedLocation();
      const filter=restoring?selectedCustomer:$('customer-filter').value;$('customer-filter').innerHTML='<option value="">Select Customer</option>'+[...data.customers].sort((a, b) => compareCustomerText(a.name, b.name) || compareCustomerText(a.id, b.id)).map(row=>'<option value="'+esc(row.id)+'">'+esc(row.name)+'</option>').join('');$('customer-filter').value=data.customers.some(row=>row.id===filter)?filter:'';
    }catch(error){data=ordersPreview;initialOrdersVisible=Boolean(ordersPreview);$('refresh').hidden=false;$('notice').textContent=error.message;}
    if(forceProjection&&(deskAssignmentQueue||retainDeskRows))renderDeskAssignmentUpdate();else render();
    return currentDeskRead&&Boolean(data?.deskAvailable);
  }
  const deliveryInvalidations=new Set();
  let deliveryInvalidationTimer=null;
  function scheduleDeliveryInvalidation(){
    if(deliveryInvalidations.has(company)&&deliveryInvalidationTimer===null){
      deliveryInvalidationTimer=setTimeout(()=>{
        deliveryInvalidationTimer=null;
        refreshDeliveryInvalidation();
      },100);
    }
  }
  function queueDeliveryInvalidation(affectedCompany){
    if(company!==affectedCompany)return;
    deliveryInvalidations.add(affectedCompany);
    scheduleDeliveryInvalidation();
  }
  function canReadDeliveryInvalidation(){
    return !document.hidden&&navigator.onLine!==false&&data&&readCache?.company===company
      &&!deskAssignmentQueue&&!resumeWouldInterruptWork();
  }
  function refreshDeliveryInvalidation(){
    if(!deliveryInvalidations.has(company)||busy||resumeNeeded||!canReadDeliveryInvalidation())return false;
    const affectedCompany=company;
    deliveryInvalidations.delete(affectedCompany);
    void load([0,1,2,3],true,false,false,false,null,false,affectedCompany)
      .finally(scheduleDeliveryInvalidation);
    return true;
  }
  let lastWarehouseRefresh=0;
  function refreshWarehouseWhenIdle(){
    if(view!=='orders'||!selectedCustomer||document.hidden||navigator.onLine===false||!data||busy||deskBusy||invoiceBusy||documentBusy
      ||deskAttempts.size||invoiceAttempts.size||document.querySelector('dialog[open]')
      ||document.activeElement?.matches('input,select,textarea')||Date.now()-lastWarehouseRefresh<30000)return;
    lastWarehouseRefresh=Date.now();
    load([1,2],true);
  }
  let lastDashboardRefresh=0;
  function refreshDashboardWhenIdle(){
    if(view!=='dashboard'||document.hidden||navigator.onLine===false||!data||busy
      ||resumeWouldInterruptWork()||Date.now()-lastDashboardRefresh<30000)return;
    lastDashboardRefresh=Date.now();
    void load([0,1,2,3],true,false,false,true);
  }
  setInterval(()=>{
    if(!refreshDeliveryInvalidation()&&!deliveryInvalidations.has(company)){refreshWarehouseWhenIdle();refreshDashboardWhenIdle();}
  },30000);
  document.addEventListener('close',scheduleDeliveryInvalidation,true);
  document.addEventListener('focusout',scheduleDeliveryInvalidation);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){hiddenAt=Date.now();return;}
    if(data&&!busy&&hiddenAt!==null&&Date.now()-hiddenAt>=60000)resumeNeeded=true;
    hiddenAt=null;
    if(!resumeSupportRead()&&!resumeNeeded&&!refreshDeliveryInvalidation()){refreshWarehouseWhenIdle();refreshDashboardWhenIdle();}
  });
  window.addEventListener('offline',()=>{if(data)resumeNeeded=true;});
  window.addEventListener('online',()=>{if(!resumeSupportRead())scheduleDeliveryInvalidation();});
  window.addEventListener('pageshow',event=>{
    if(!event.persisted)return;
    if(data&&!busy)resumeNeeded=true;
    resumeSupportRead();
  });
  document.addEventListener('click',event=>{const target=event.target;
    const control=target.closest('button,a,input,select,textarea,label');
    const button=control?.closest('button');
    if(!button)return;
    if(button.hasAttribute('data-desk-filter')){desktopDeskFilter=button.dataset.deskFilter;filterDeskProducts();return;}
    if(button.hasAttribute('data-desk-customer-picker')){
      if(deskAssignmentQueue)return;
      const active=data.customers.filter(customer=>customer.openTaskCount>0||customer.id===selectedCustomer)
        .sort((a,b)=>compareCustomerText(a.name,b.name)||compareCustomerText(a.id,b.id));
      info('Choose customer','<div class="desktop-file-picker">'+active.map(customer=>
        '<button type="button" data-customer-orders="'+esc(customer.id)+'" data-desk-customer-option '+(customer.id===selectedCustomer?'disabled':'')+'>'+esc(customer.name)+'</button>').join('')+'</div>');
      return;
    }
    if(button.dataset.stage&&button.closest('.desktop-stage-rail')){
      shipmentStage=button.dataset.stage;
      const summary=button.closest('.desktop-shipment-summary');
      for(const stage of summary.querySelectorAll('.desktop-stage-rail [data-stage]'))
        stage.setAttribute('aria-pressed',String(stage===button));
      for(const totals of summary.querySelectorAll('.desktop-stage-totals [data-metric]'))
        totals.hidden=totals.dataset.metric!==shipmentStage;
      return;
    }
    if(button.dataset.deskFileCode){
      openDeskFile(button.dataset.deskFileCode,{upload:button.hasAttribute('data-desk-file-add'),replaceId:button.dataset.deskFileReplace||''});
      return;
    }
    if(button.dataset.desktopTask&&desktopDesk.matches){openDesktopDeskEdit(button.dataset.desktopTask,button);return;}
    if(button.id==='desk-product-clear'){
      const search=$('desk-product-search');
      deskProductQuery=search.value='';
      filterDeskProducts();
      search.focus({preventScroll:true});
      return;
    }
    if(button.id==='desk-assignment-retry'||button.id==='desk-assignment-skip'){void saveQueuedDeskAssignments(true,button.id==='desk-assignment-skip');return;}
    if(button.id==='desk-bulk-assign'){openDeskBulkAssignment();return;}
    if(deskAssignmentQueue&&(button.dataset.view||button.dataset.customerOrders||button.dataset.customerTransactions)){
      $('notice').textContent='Confirm pending Desk assignments before leaving this customer.';
      return;
    }
    if(button.hasAttribute('data-archive-desk')){openDeskArchive();return;}if(button.dataset.deskSplit){openDeskSplit(button.dataset.deskSplit);return;}
    if(button.dataset.close){$(button.dataset.close).close();return;}
    if((button.dataset.view||button.dataset.customerOrders||button.dataset.customerTransactions)&&$('content').querySelector('.support-dashboard-desktop')){
      desktopDashboardLocation().scroll=document.scrollingElement.scrollTop;
    }
    if(button.dataset.view){deskBulkSelection.clear();deskBulkResult='';desktopDeskFilter='all';view=button.dataset.view;
      if(view==='customers'||view==='dashboard'||view==='orders'&&desktopDesk.matches)selectedCustomer='';
      $('search').value='';$('customer-filter').value=selectedCustomer;render();}
    if(button.dataset.customerOrders||button.dataset.customerTransactions){
      if(button.hasAttribute('data-desk-customer-option'))$('information').close();
      desktopDeskFilter='all';
      chooseCustomer(button.dataset.customerOrders||button.dataset.customerTransactions);
      view=button.dataset.customerOrders?'orders':'transactions';
      const recovery=deskPending()?.input;
      if(view==='orders'&&recovery?.action==='DESK_ARCHIVE')activeDesk=recovery.desk;
      else if(view==='orders'&&button.dataset.dashboardDesk)activeDesk=Number(button.dataset.dashboardDesk);
      $('search').value='';
      render();
      if(view==='orders'&&!busy&&!resumeWouldInterruptWork())void load([1,2],true);
      if(button.dataset.dashboardTask)document.querySelector('[data-task="'+CSS.escape(button.dataset.dashboardTask)+'"]')?.scrollIntoView({block:'center'});
    }
    if(button.dataset.profile)openProfile(button.dataset.profile,button.dataset.profileFocus);
    if(button.dataset.order){selectedOrder=button.dataset.order;selectedLines.clear();view='order';render();}
    if(button.hasAttribute('data-clear-selection')){selectedLines.clear();render();}
    if(button.hasAttribute('data-autocount'))openAutoCount();
    if(button.hasAttribute('data-create-cipl'))void createDeskCipl();
    if(button.dataset.ciplDownload)void downloadDeskCipl(button);
    if(button.hasAttribute('data-desktop-desk')){
      if(deskAssignmentQueue?.bulk)return;
      const desk=Number(button.dataset.desktopDesk);
      if(desk===activeDesk)return;
      deskBulkSelection.clear();deskBulkResult='';desktopDeskFilter='all';activeDesk=desk;selectedLines.clear();render();return;
    }
    if(button.dataset.deskStep){if(deskAssignmentQueue?.bulk)return;deskBulkSelection.clear();deskBulkResult='';activeDesk=Math.max(0,Math.min(3,activeDesk+Number(button.dataset.deskStep)));selectedLines.clear();render();}
    if(button.dataset.editDetails)openDetails(button.dataset.editDetails,button);
    if(button.hasAttribute('data-edit-invoice-number'))openInvoiceNumber(button);
    if(button.hasAttribute('data-desk-shipment'))openDeskBooking();
    if(button.hasAttribute('data-desk-references'))openDeskReferences();
    if(button.dataset.deskDoc){
      if(desktopDesk.matches||button.dataset.deskDoc==='PL'&&currentCiplFiles().length){openDeskFile(button.dataset.deskDoc);return;}
      const order=activeOrder(),hold=deskLock(),orderId=order?.lines[0]?.orderId||order?.orders[0]?.orderId;
      if(activeDesk&&orderId)openDocument(button.dataset.deskDoc,selectedCustomer,orderId,hold?.invoiceId||'',activeDesk);
    }
    if(button.hasAttribute('data-retry-desk')){const attempt=deskPending();if(attempt){if(attempt.input.action==='DESK_ARCHIVE')openDeskArchive();else if(attempt.input.action==='DESK_REFERENCES'&&referenceEdit?.customerId===attempt.input.customerId)saveReferenceDraft(true);else if(attempt.input.action==='CANCEL_PENDING')saveDeskChange(attempt.input).then(saved=>{if(saved)load([0,1,2]);});else saveDeskChange(attempt.input);}}
    if(button.hasAttribute('data-create-invoice')){const invoice=currentDeskInvoice();if(invoice)showInvoice(invoice.id);else openInvoiceReview(activeOrder()?.id);}
    if(button.dataset.tab){tab=button.dataset.tab;render();}
    if(button.dataset.cbm)openProductCbm(button.dataset.cbm);
    if(button.dataset.cartonList)openCartonReview(button.dataset.cartonList,button.dataset.cartonTask);
    if(button.hasAttribute('data-confirm-carton'))void confirmCartonReview(button);
    if(button.dataset.productCbm)void runProductCbm(button);
    if(button.dataset.productSort)retryProductDeskOrder(button.dataset.productSort);
    if(button.hasAttribute('data-booking-picker')){const order=activeOrder();info('Shipment Details',order.orders.map(item=>'<p><button class="link" data-shipment="'+esc(item.id)+'">'+day(item.orderDate)+' · '+esc(item.currency)+' · '+esc(transportLabel(item.booking?.transport))+' · '+day(item.booking?.date)+'</button></p>').join(''));}
    if(button.dataset.shipment){$('information').close();openBooking(button.dataset.shipment);}
    if(button.dataset.newCharge)info('Add document','<div class="charge-document-choice"><button type="button" class="primary" data-charge-choice="CHARGE" data-customer="'+esc(button.dataset.newCharge)+'">Invoice</button><button type="button" data-charge-choice="STANDALONE_DN" data-customer="'+esc(button.dataset.newCharge)+'">Debit Note</button></div>');
    if(button.dataset.chargeChoice){$('information').close();openDocument(button.dataset.chargeChoice==='STANDALONE_DN'?'DN':'SI',button.dataset.customer,'','',0,'',button.dataset.chargeChoice);}
    if(button.dataset.invoice)showInvoice(button.dataset.invoice);
    if(button.dataset.doc)openDocument(button.dataset.doc,button.dataset.customer,button.dataset.orderId,button.dataset.invoiceId);
  });
  document.addEventListener('change',event=>{
    const row=event.target,taskId=row.dataset.deskBulkRow;
    if(row.disabled||activeDesk||deskAssignmentQueue)return;
    if(row.id==='desk-bulk-all'){
      for(const checkbox of document.querySelectorAll('tr:not([hidden]) [data-desk-bulk-row]:enabled')){
        if(row.checked)deskBulkSelection.add(checkbox.dataset.deskBulkRow);
        else deskBulkSelection.delete(checkbox.dataset.deskBulkRow);
      }
    }else if(taskId){
      if(row.checked)deskBulkSelection.add(taskId);else deskBulkSelection.delete(taskId);
    }else return;
    deskBulkResult='';
    updateDeskBulkSelection();
  });
  $('back').onclick=()=>{if(deskAssignmentQueue)return;view=view==='customer'?'customers':'orders';$('search').value='';render();};$('search').oninput=render;
  $('content').addEventListener('input',event=>{
    if(event.target.id!=='desk-product-search')return;
    deskProductQuery=event.target.value;
    filterDeskProducts();
  });
  desktopDesk.addEventListener('change',()=>{if((view==='orders'||view==='customers'&&$('search').value)&&!document.querySelector('dialog[open]'))render();});
  const monthParts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit'}).formatToParts(new Date()).map(part=>[part.type,part.value]));
  $('invoice-month').value=monthParts.year+'-'+monthParts.month;
  const yearLabel=$('invoice-year'),monthSelect=$('invoice-month-select');
  const setInvoicePeriod=(year,month)=>{
    $('invoice-month').value=year+'-'+month;
    yearLabel.textContent=year;monthSelect.value=month;
  };
  setInvoicePeriod(monthParts.year,monthParts.month);
  monthSelect.onchange=()=>{setInvoicePeriod(yearLabel.textContent,monthSelect.value);render();};
  for(const button of $('invoice-period').querySelectorAll('button'))button.onclick=()=>{
    setInvoicePeriod(Number(yearLabel.textContent)+Number(button.dataset.yearStep),monthSelect.value);render();
  };$('customer-filter').onchange=()=>{if(deskAssignmentQueue){$('customer-filter').value=selectedCustomer;return;}chooseCustomer($('customer-filter').value);render();};$('order-filter').onchange=()=>{selectedOrder=$('order-filter').value;selectedLines.clear();render();};$('refresh').onclick=()=>{if(!deskAssignmentQueue)load();};
  $('company').onchange=()=>{if(deskAssignmentQueue){$('company').value=company;$('notice').textContent='Confirm pending Desk assignments before changing company.';return;}if($('desk-details').open||$('desk-invoice-number').open){$('company').value=company;$('notice').textContent='Close the Desk details window before changing company.';return;}if(window.DeskDelivery?.supportPending()){$('company').value=company;$('notice').textContent='Confirm the pending Warehouse authorization before changing company.';return;}$('customer-profile').close();$('desk-references').close();$('booking').close();$('invoice-review').close();$('documents').close();selectedLines.clear();deskBulkSelection.clear();deskBulkResult='';company=$('company').value;restoredLocation=null;locationStore.save('support',{company,view:'dashboard'});data=null;view='dashboard';selectedCustomer='';selectedOrder='';activeDesk=defaultDesk;readCache=null;activeReadSets.clear();$('search').value='';$('customer-filter').value='';$('staff').textContent='';load();};
  $('company').value=company;
  $('login').onclick=()=>{if(parentOrigin)parent.postMessage({type:'FULFILMENT_LOGIN_REQUEST'},parentOrigin);};load();
})();
