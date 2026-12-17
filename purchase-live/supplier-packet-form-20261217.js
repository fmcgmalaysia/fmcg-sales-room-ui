(() => {
  const labels = {PI:'Proforma Invoice', INV:'Final Invoice', CN:'Credit Note', REBATE:'Rebate', OTHER:'Other document'};
  const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const cents = value => /^\d{1,10}(\.\d{1,2})?$/.test(value) ? Math.round(Number(value)*100) : null;
  const money = value => Number.isSafeInteger(value) ? 'MYR '+(value/100).toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2}) : '—';
  const active = doc => doc.linked && !doc.superseded && !doc.deletion;
  const date = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kuala_Lumpur'}).format(new Date());
  const encode = async file => {
    const bytes = new Uint8Array(await (await window.prepareSupplierDocument(file)).arrayBuffer());
    let binary='';
    for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
    return btoa(binary);
  };

  function open({row, formDialog, save, requestCurrent, busy, section}) {
    const documents=row.documents.filter(active);
    const allowed=!row.supplierPacketEditBlocker && !row.invoiceChecked && !row.supplierAccount?.closed && row.state!=='HISTORY';
    const returned=row.procurementHandoff?.stage==='RETURNED';
    const hasPayment=(row.finance?.payments||[]).some(payment=>payment.confirmed&&payment.direction!=='REFUND'&&payment.cents>0);
    const firstOrReturned=(!row.procurementHandoff?.submitted||returned)&&!hasPayment;
    const current=documents.filter(doc=>labels[doc.type]);
    const packet=documents.find(doc=>doc.type==='SUPPLIER_PACKET');
    const link=doc=>window.privatePurchasePdf.control(row,doc,null,doc.number||'View combined PDF');
    formDialog('Supplier Documents',row.number,
      '<section class="supplier-packet"><div class="packet-links">'+(packet?link(packet):'')+'</div>'+
      (returned?'<p class="packet-warning"><strong>Returned by Finance</strong> '+esc(row.procurementHandoff.bankClear?.reason||row.procurementHandoff.reason)+'</p>':'')+
      (!allowed?'<p>'+esc(row.supplierPacketEditBlocker||'Finance audit is locked.')+'</p>':'')+
      '<div id="packetRows"></div><div id="packetAdd"></div>'+
      '<dl class="packet-totals"><div><dt>Invoice total</dt><dd data-packet-gross></dd></div><div><dt>CN</dt><dd data-packet-cn></dd></div><div><dt>Rebate</dt><dd data-packet-rebate></dd></div><div><dt>Net payable</dt><dd data-packet-net></dd></div><div><dt>Remaining to pay</dt><dd data-packet-balance></dd></div><div><dt>P.O. difference</dt><dd data-packet-difference></dd></div></dl>'+
      '<p class="error" id="packetError" role="alert"></p><div id="packetActions"></div></section>','','po-packet',row.supplierName);

    const dialog=document.querySelector('.supplier-packet');
    const rows=dialog.querySelector('#packetRows');
    const actions=dialog.querySelector('#packetActions');
    const add=dialog.querySelector('#packetAdd');
    const error=dialog.querySelector('#packetError');
    const draft=current.map(doc=>({doc,type:doc.type}));
    let reading=false;
    const dateField=item=>item.form.elements.namedItem('date');
    const amountField=item=>item.form.elements.namedItem('amount');
    const includedField=item=>item.form.elements.namedItem('included');
    const fileField=item=>item.form.elements.namedItem('file');
    const isDeduction=t=>['CN','REBATE'].includes(t);
    const verified=doc=>row.finance?.amounts?.find(entry=>entry.fileId===doc.fileId&&entry.sha256===doc.sha256);
    const removable=item=>!item.doc || item.type!=='CN' || item.doc.supplierPacket&&!verified(item.doc);
    const cost=item=>item.form?cents(amountField(item)?.value||''):verified(item.doc)?.cents??item.doc.declaredCents;
    const deduct=item=>item.form?!includedField(item)?.checked:(verified(item.doc)?.treatment??item.doc.treatment)!=='ALREADY_INCLUDED';
    function update() {
      const live=draft.filter(item=>!item.remove);
      const invoice=live.filter(item=>item.type==='INV');
      const basis=invoice.length?invoice:live.filter(item=>item.type==='PI');
      const sum=items=>items.every(item=>Number.isSafeInteger(cost(item)))?items.reduce((n,item)=>n+cost(item),0):null;
      const gross=basis.length?sum(basis):null;
      const cn=sum(live.filter(item=>item.type==='CN'&&deduct(item)));
      const rebate=sum(live.filter(item=>item.type==='REBATE'&&deduct(item)));
      const net=[gross,cn,rebate].every(Number.isSafeInteger)?gross-cn-rebate:null;
      const balance=Number.isSafeInteger(net)&&Number.isSafeInteger(row.finance?.paidCents)?Math.max(0,net-row.finance.paidCents-(row.finance.creditAppliedCents||0)):null;
      const difference=Number.isSafeInteger(balance)&&Number.isFinite(row.amount)?Math.abs(Math.round(row.amount*100)-balance):null;
      for(const [key,value] of Object.entries({gross,cn,rebate,net,balance,difference}))dialog.querySelector('[data-packet-'+key+']').textContent=money(value);
      const ready=draft.every(item=>!item.form||item.form.checkValidity());
      const changed=draft.some(item=>item.form||item.remove);
      if(allowed){
        actions.querySelector('[data-packet-save]').disabled=reading||!ready||!changed;
        const submit=actions.querySelector('[data-packet-submit]');
        if(submit)submit.disabled=reading||!ready||!balance||difference===null||difference>100;
        const select=add.querySelector('select');
        if(select)select.querySelector('[value=PI]').disabled=live.some(item=>item.type==='PI');
      }
    }
    function edit(item) {
      const form=document.createElement('form');
      item.form=form;
      form.className='packet-edit';
      form.innerHTML='<strong>'+labels[item.type]+'</strong><label>Reference<input name="reference" maxlength="120" required value="'+esc(item.doc?.number||'')+'"></label>'+
        '<label>Date<input name="date" type="date" required value="'+esc(item.doc?.date||date())+'"></label>'+
        (item.type==='OTHER'?'':'<label>Amount (MYR)<input name="amount" inputmode="decimal" required value="'+esc(item.doc?.declaredCents?(item.doc.declaredCents/100).toFixed(2):'')+'"></label>')+
        '<label>File<input name="file" type="file" accept=".pdf,.jpg,.jpeg,application/pdf,image/jpeg" required></label>'+
        (isDeduction(item.type)?'<label class="packet-check"><input name="included" type="checkbox" '+(item.doc?.treatment==='ALREADY_INCLUDED'?'checked':'')+'>Already included in invoice</label>':'')+
        '<button type="button" class="btn">Cancel '+(item.doc?'replacement':'upload')+'</button>';
      form.querySelector('button').onclick=()=>{item.form=null;if(!item.doc)draft.splice(draft.indexOf(item),1);draw();};
      form.onsubmit=event=>event.preventDefault();
      form.oninput=update;
      draw();
      form.elements.namedItem('reference').focus();
    }
    function draw() {
      rows.replaceChildren();
      for(const item of draft){
        if(item.form){rows.append(item.form);continue;}
        const line=document.createElement('div');
        line.className='packet-file';
        const doc=item.doc;
        line.innerHTML='<div><b>'+labels[item.type]+'</b> '+link(doc)+'<small>'+money(cost(item))+(item.remove?' · Will be removed':'')+'</small></div>';
        if(allowed&&removable(item)){
          const buttons=document.createElement('div');
          buttons.innerHTML=item.remove?'<button class="btn">Undo</button>':'<button class="btn">Replace</button><button class="btn">Remove</button>';
          buttons.firstElementChild.onclick=()=>{if(item.remove){item.remove=false;draw();}else edit(item);};
          if(buttons.children[1])buttons.children[1].onclick=()=>{item.remove=true;draw();};
          line.append(buttons);
        }
        rows.append(line);
      }
      update();
    }
    async function handleSave(submit) {
      if(busy()||reading)return;
      const changed=draft.some(item=>item.form||item.remove);
      if(submit&&!changed)return requestCurrent();
      reading=true;update();error.textContent='';
      try{
        const edits=[];
        for(const item of draft){
          const fileId=item.doc?.fileId||'';
          if(item.remove){edits.push({type:item.type,fileId,remove:true});continue;}
          if(!item.form)continue;
          const declaredCents=cost(item);
          if(item.type!=='OTHER'&&!(declaredCents>0))throw Error('Enter a positive amount for '+labels[item.type]+'.');
          edits.push({type:item.type,fileId,number:item.form.elements.namedItem('reference').value,date:dateField(item).value,
            ...(item.type==='OTHER'?{}:{declaredCents}),...(isDeduction(item.type)?{treatment:deduct(item)?'DEDUCT':'ALREADY_INCLUDED'}:{}),
            base64:await encode(fileField(item).files[0])});
        }
        if(dialog.isConnected)save(edits,submit);
      }catch(problem){error.textContent=problem.message;}
      finally{reading=false;if(dialog.isConnected)update();}
    }
    if(allowed){
      add.innerHTML='<label>Document type<select aria-label="Document type">'+Object.entries(labels).map(([type,label])=>'<option value="'+type+'" '+(type==='INV'?'selected':'')+'>'+label+'</option>').join('')+'</select></label><button type="button" class="btn">Add document</button>';
      add.querySelector('button').onclick=()=>{const item={type:add.querySelector('select').value};draft.push(item);edit(item);};
      actions.innerHTML='<button type="button" class="btn" data-packet-save>Save</button>'+
        (firstOrReturned?'<button type="button" class="btn primary" data-packet-submit>'+(returned?'Resubmit':'Request Payment')+'</button>':'');
      actions.querySelector('[data-packet-save]').onclick=()=>handleSave(false);
      if(firstOrReturned)actions.querySelector('[data-packet-submit]').onclick=()=>handleSave(true);
    }
    draw();
    if(allowed&&!draft.length){
      const type=section==='PI'?'PI':'INV';
      const item={type};draft.push(item);edit(item);
    }
  }
  window.supplierPacket={open};
})();
