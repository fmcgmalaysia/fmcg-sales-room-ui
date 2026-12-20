(()=>{const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));let host,company='',data=null,readId='',pending=null,saving=false,dialog,onDeparted;const customer=id=>data?.customers.find(row=>row.id===id)?.name||id;
 function request(){if(saving||pending)return;readId=crypto.randomUUID();parent.postMessage({type:'FULFILMENT_READ_REQUEST',company,requestId:readId},'*');}
 function paint(){if(!host)return;host.innerHTML='<section class="panel"><h2 style="padding:10px;font-size:13px">Customer Dispatch 客户发货</h2><p data-dispatch-error class="account-notice"></p><div class="table-scroll"><table><thead><tr><th>Customer 客户</th><th>Sales Invoice 销售发票</th><th>Barcode · Item 产品</th><th>Qty 箱数</th><th>Status 状态</th><th>Dispatch 发货</th></tr></thead><tbody>'+(data?.shipments||[]).filter(row=>row.status!=='CANCELLED'&&row.status!=='DISPATCHED').map(row=>'<tr><td>'+esc(customer(row.customerId))+'</td><td>'+esc(row.invoice?.number||'Awaiting Support 等待文员开票')+'</td><td>'+row.lines.map(line=>esc(line.barcode)+' · '+esc(line.name)).join('<br>')+'</td><td>'+row.lines.reduce((sum,line)=>sum+line.quantity,0)+'</td><td>'+esc(row.status==='INVOICED'?'Ready to dispatch 可安排发货':'Blocked by Support 等待文员开票')+'</td><td>'+(row.status==='INVOICED'&&data.permissions.dispatch?'<button data-dispatch="'+esc(row.id)+'">Confirm Dispatch 确认已发货</button>':'<span style="color:#F58A00">●</span>')+'</td></tr>').join('')+'</tbody></table></div></section>';host.querySelectorAll('[data-dispatch]').forEach(button=>button.onclick=()=>open(button.dataset.dispatch));}
 function open(id,invoiceReference=''){
  const row=data.shipments.find(row=>row.id===id),issued=Boolean(invoiceReference);
  if(!dialog){
   dialog=document.createElement('dialog');dialog.style.width='480px';document.body.appendChild(dialog);
   dialog.addEventListener('cancel',event=>{if(pending||saving)event.preventDefault();else onDeparted=null;});
  }
  dialog.classList.toggle('dd-dispatch-confirmation',issued);
  if(issued)dialog.setAttribute('aria-labelledby','warehouse-dispatch-title');
  else dialog.removeAttribute('aria-labelledby');
  const total=row.lines.reduce((sum,line)=>sum+line.quantity,0);
  const title=issued?'Confirm dispatch of '+total+' CTN?<small>确定发出 '+total+' 箱？</small>':'Confirm Dispatch 确认实际发货';
  const details=issued?'<p>Sales Invoice · '+esc(row.invoice.number)+'</p>':
   '<p>'+row.lines.map(line=>esc(line.barcode)+' · '+line.quantity+' CTN').join('<br>')+'</p><label>Container / DO reference · 柜号或出库单<input data-reference maxlength="120"></label><label>Reason 说明<textarea data-reason rows="2" maxlength="2000"></textarea></label><label><input data-confirm type="checkbox">Goods physically dispatched 确认货物已实际发出</label>';
  dialog.innerHTML='<div class="dialog-header"><div><h2 id="warehouse-dispatch-title">'+title+'</h2><strong>'+esc(customer(row.customerId))+(issued?'':' · '+esc(row.invoice.number))+'</strong></div></div><div class="dialog-body">'+details+'<p data-error role="alert"></p></div><footer><button data-close '+(issued?'autofocus':'')+'>Cancel 取消</button><button data-save class="primary">Confirm 确认</button></footer>';
  dialog.querySelector('[data-close]').onclick=()=>{if(!pending&&!saving){onDeparted=null;dialog.close();}};
  dialog.querySelector('[data-save]').onclick=()=>{
   if(saving)return;
   if(!pending){
    const reference=invoiceReference||dialog.querySelector('[data-reference]').value.trim();
    const reason=issued?'Warehouse confirmed physical departure':dialog.querySelector('[data-reason]').value.trim();
    if(!issued&&(!reference||!reason||!dialog.querySelector('[data-confirm]').checked)){
     dialog.querySelector('[data-error]').textContent='请填写出库参考、说明，并确认实际已发货。';return;
    }
    pending={type:'FULFILMENT_SAVE_REQUEST',company,requestId:crypto.randomUUID(),input:{action:'DISPATCH',id:row.id,version:data.version,reference,reason}};
   }
   send();
  };
  dialog.showModal();
 }
 function send(){saving=true;dialog.querySelectorAll('button,input,textarea').forEach(el=>el.disabled=true);parent.postMessage(pending,'*');const current=pending;setTimeout(()=>{if(pending===current){saving=false;dialog.querySelectorAll('button,input,textarea').forEach(el=>el.disabled=false);dialog.querySelector('[data-error]').textContent='Save not confirmed 尚未确认，请重试同一次操作';}},30000);}
 window.warehouseDispatch={openIssued(value,view,id,customerId,done){
  if(pending||saving||dialog?.open)throw Error('Finish the open dispatch first.');
  const row=view.shipments?.find(row=>row.id===id&&row.customerId===customerId&&row.status==='INVOICED');
  const invoiceNumber=row?.invoice?.number?.trim();
  if(!view.permissions?.dispatch||!invoiceNumber||invoiceNumber.length>100)throw Error('Refresh the Desk to check dispatch status.');
  company=value;data=view;onDeparted=done;open(id,'Sales Invoice '+invoiceNumber);
 },isBusy:()=>Boolean(pending||saving||dialog?.open),render(element,value){host=element;if(company!==value){company=value;data=null;readId='';}paint();if(!data&&!readId)request();},refresh:request};
 window.addEventListener('message',event=>{const m=event.data||{};if(event.source!==parent||m.company!==company)return;if(m.type==='FULFILMENT_READ_RESULT'&&m.requestId===readId){readId='';if(m.ok){data=m.result;paint();}else if(host)host.querySelector('[data-dispatch-error]').textContent=m.error||'Read failed';}if(m.type==='FULFILMENT_SAVE_RESULT'&&m.requestId===pending?.requestId){saving=false;dialog.querySelectorAll('button,input,textarea').forEach(el=>el.disabled=false);if(m.ok&&m.result?.ok&&m.result.shipmentId===pending.input.id&&m.result.status==='DISPATCHED'){pending=null;dialog.close();if(onDeparted){const done=onDeparted;onDeparted=null;done();}else request();}else{const error=m.error||m.result?.error||'Save not confirmed';dialog.querySelector('[data-error]').textContent=error;if(/changed|required|not authorized/.test(error))pending=null;}}});
})();
