(() => {
  const labels = {PI:'Proforma Invoice', SO:'Sales Order', INV:'Final Invoice', CN:'Credit Note', REBATE:'Rebate', OTHER:'Other document'};
  const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const cents = value => /^\d{1,10}(\.\d{1,2})?$/.test(value) ? Math.round(Number(value)*100) : null;
  const money = value => Number.isSafeInteger(value) ? 'MYR '+(value/100).toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2}) : '—';
  const active = doc => doc.linked && !doc.superseded && !doc.deletion;
  const date = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kuala_Lumpur'}).format(new Date());
  const encode = window.purchaseDocumentGuides.encode;

  function open({row, formDialog, save, requestCurrent, busy, section}) {
    const documents=row.documents.filter(active);
    const allowed=!row.supplierPacketEditBlocker && !row.invoiceChecked && !row.supplierAccount?.closed && row.state!=='HISTORY';
    const returned=row.procurementHandoff?.stage==='RETURNED';
    const hasPayment=(row.finance?.payments||[]).some(payment=>payment.confirmed&&payment.direction!=='REFUND'&&payment.cents>0);
    const firstOrReturned=(!row.procurementHandoff?.submitted||returned)&&!hasPayment;
    const current=documents.filter(doc=>labels[doc.type]);
    const packet=documents.find(doc=>doc.type==='SUPPLIER_PACKET');
    const link=(doc,label)=>window.purchaseDocumentGuides.fileLink(row,doc,label);
    const dialog=window.purchaseDocumentGuides.mount(formDialog,row,'Supplier Documents',
      '<section class="supplier-packet"><ol class="guide-steps" aria-label="Payment steps"></ol>'+
      (returned?'<p class="packet-warning"><strong>Returned by Finance</strong> '+esc(row.procurementHandoff.bankClear?.reason||row.procurementHandoff.reason)+'</p>':'')+
      (!allowed?'<p>'+esc(row.supplierPacketEditBlocker||'Finance audit is locked.')+'</p>':'')+
      '<h3 data-packet-title></h3><div id="packetRows"></div><div id="packetAdd"></div><div data-packet-review hidden>'+
      '<ul data-packet-summary></ul><div data-packet-pdf></div><p class="guide-note" data-request-hint></p>'+
      '<dl class="guide-totals"><dt>Invoice total</dt><dd data-packet-gross></dd><dt>Credit notes</dt><dd data-packet-cn></dd><dt>Rebates</dt><dd data-packet-rebate></dd><dt>Net payable</dt><dd data-packet-net></dd><dt>Remaining to pay</dt><dd data-packet-balance></dd><dt>P.O. difference</dt><dd data-packet-difference></dd></dl></div>'+
      '<p class="error" id="packetError" role="alert"></p><div id="packetActions" class="guide-actions"></div></section>');

    const rows=dialog.querySelector('#packetRows');
    const actions=dialog.querySelector('#packetActions');
    const add=dialog.querySelector('#packetAdd');
    const error=dialog.querySelector('#packetError');
    const draft=current.map(doc=>({doc,type:doc.type}));
    const returnedReason=row.procurementHandoff?.bankClear?.reason||row.procurementHandoff?.reason||'';
    const stageFor=type=>['CN','REBATE','OTHER'].includes(type)?1:0;
    let step=!allowed?2:returned&&/\b(?:CN|credit note|rebate)\b/i.test(returnedReason)?1:stageFor(section);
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
      const basis=invoice.length?invoice:live.filter(item=>item.type==='PI'||item.type==='SO');
      const sum=items=>items.every(item=>Number.isSafeInteger(cost(item)))?items.reduce((n,item)=>n+cost(item),0):null;
      const gross=basis.length?sum(basis):null;
      const cn=sum(live.filter(item=>item.type==='CN'&&deduct(item)));
      const rebate=sum(live.filter(item=>item.type==='REBATE'&&deduct(item)));
      const net=[gross,cn,rebate].every(Number.isSafeInteger)?gross-cn-rebate:null;
      const balance=Number.isSafeInteger(net)&&Number.isSafeInteger(row.finance?.paidCents)?Math.max(0,net-row.finance.paidCents-(row.finance.creditAppliedCents||0)):null;
      const difference=Number.isSafeInteger(balance)&&Number.isFinite(row.amount)?Math.abs(Math.round(row.amount*100)-balance):null;
      for(const [key,value] of Object.entries({gross,cn,rebate,net,balance,difference}))dialog.querySelector('[data-packet-'+key+']').textContent=money(value);
      const complete=item=>!item.form||item.form.checkValidity()&&(item.type==='OTHER'||cost(item)>0);
      const ready=draft.every(complete);
      const changed=draft.some(item=>item.form||item.remove);
      dialog.querySelector('[data-packet-summary]').innerHTML=live.map(item=>'<li>'+esc(labels[item.type])+' · '+
        esc(item.form?.elements.namedItem('reference').value||item.doc?.number)+' · '+money(cost(item))+'</li>').join('');
      if(step===2){
        const preview=dialog.querySelector('[data-packet-pdf]');
        preview.innerHTML=packet&&!changed?link(packet,'View combined PDF'):
          changed&&ready?'<button type="button" class="btn" data-preview-draft>View combined PDF</button>':'';
        const draftButton=preview.querySelector('[data-preview-draft]');
        if(draftButton)draftButton.onclick=async()=>{
          draftButton.disabled=true;
          error.textContent='';
          try{
            const previewTypes=['PI','INV','CN','REBATE','OTHER'];
            const files=live.filter(item=>previewTypes.includes(item.type)&&(!invoice.length||item.type!=='PI'))
              .sort((a,b)=>previewTypes.indexOf(a.type)-previewTypes.indexOf(b.type))
              .map(item=>item.form?{file:fileField(item).files[0]}:{doc:item.doc});
            const file=await window.purchaseDocumentGuides.previewPacket(row,files);
            if(dialog.isConnected&&dialog.closest('dialog')?.open)window.poTaskLanes.previewFile(file);
          }catch(problem){error.textContent=problem.message;}
          finally{draftButton.disabled=false;}
        };
        dialog.querySelector('[data-request-hint]').textContent=firstOrReturned&&difference>100
          ?'The payment amount and P.O. must be within MYR 1.00.' :'';
      }
      if(allowed){
        actions.querySelector('[data-packet-save]').disabled=busy()||!ready||!changed;
        const submit=actions.querySelector('[data-packet-submit]');
        if(submit)submit.disabled=busy()||!ready||!balance||difference===null||difference>100;
        const forward=actions.querySelector('[data-packet-next]');
        forward.disabled=busy()||!basis.length||!ready;
        forward.textContent=step===0?'Continue':live.some(item=>stageFor(item.type)===1)?'Review payment':'No deductions · Continue';
        const addPi=add.querySelector('[data-add-packet="PI"]');
        if(addPi)addPi.disabled=live.some(item=>item.type==='PI');
      }
    }
    function edit(item) {
      const form=document.createElement('form');
      item.form=form;
      form.className='packet-edit';
      form.innerHTML='<strong>'+labels[item.type]+'</strong><label>Reference<input data-guide-field name="reference" maxlength="120" required value="'+esc(item.doc?.number||'')+'"></label>'+
        '<label>Date<input name="date" type="date" required value="'+esc(item.doc?.date||date())+'"></label>'+
        (item.type==='OTHER'?'':'<label>Amount (MYR)<input data-guide-field data-guide-money name="amount" inputmode="decimal" placeholder="0.00" required value="'+esc(item.doc?.declaredCents?(item.doc.declaredCents/100).toFixed(2):'')+'"></label>')+
        '<label>Upload '+labels[item.type]+'<input name="file" type="file" accept=".pdf,.jpg,.jpeg,application/pdf,image/jpeg" required></label>'+
        (isDeduction(item.type)?'<label class="packet-check"><input name="included" type="checkbox" '+(item.doc?.treatment==='ALREADY_INCLUDED'?'checked':'')+'>Already included in invoice</label>':'')+
        '<button type="button" class="btn">Cancel '+(item.doc?'replacement':'upload')+'</button>';
      form.querySelector('button').onclick=()=>{item.form=null;if(!item.doc)draft.splice(draft.indexOf(item),1);draw();};
      form.onsubmit=event=>event.preventDefault();
      form.oninput=update;
      draw();
      form.elements.namedItem('reference').focus();
    }
    function draw() {
      const titles=['Upload your invoice','Any deductions for this payment?','Review payment request'];
      window.purchaseDocumentGuides.steps(dialog.querySelector('.guide-steps'),['Invoice','CN & Rebate','Review & send'],step);
      dialog.querySelector('[data-packet-title]').textContent=titles[step];
      dialog.querySelector('[data-packet-review]').hidden=step!==2;
      rows.hidden=step===2;
      add.hidden=step===2 || !allowed;
      add.innerHTML=step===0?'<button type="button" class="btn" data-add-packet="PI">Proforma Invoice</button><button type="button" class="btn" data-add-packet="INV">Final Invoice</button>':
        '<button type="button" class="btn" data-add-packet="CN">Add credit note</button><button type="button" class="btn" data-add-packet="REBATE">Add rebate</button><button type="button" class="btn" data-add-packet="OTHER">Add other document</button>';
      add.querySelectorAll('[data-add-packet]').forEach(button=>button.onclick=()=>{
        const type=button.dataset.addPacket;
        const blank=draft.find(item=>item.form&&!item.doc&&stageFor(item.type)===step&&
          !fileField(item).files.length&&!item.form.elements.namedItem('reference').value);
        if(blank)draft.splice(draft.indexOf(blank),1);
        const item={type};draft.push(item);edit(item);
      });
      rows.replaceChildren();
      for(const item of draft){
        if(step!==stageFor(item.type))continue;
        if(item.form){rows.append(item.form);continue;}
        const line=document.createElement('div');
        line.className='packet-file';
        const doc=item.doc;
        const referenceOnly=['PI','SO'].includes(item.type)&&draft.some(entry=>entry.type==='INV'&&!entry.remove);
        line.innerHTML='<div><b>'+esc(labels[item.type]||'Sales Order')+'</b> · '+esc(doc.number)+' '+link(doc)+
          ' '+window.privatePurchasePdf.control(row,doc,null,'Download')+'<small>'+money(cost(item))+
          (item.remove?' · Will be removed':referenceOnly?' · Reference only':'')+'</small></div>';
        if(allowed&&item.type!=='SO'&&removable(item)){
          const buttons=document.createElement('div');
          buttons.innerHTML=item.remove?'<button class="btn">Undo</button>':'<button class="btn">Replace file</button><button class="btn">Remove from this package</button>';
          buttons.firstElementChild.onclick=()=>{if(item.remove){item.remove=false;draw();}else edit(item);};
          if(buttons.children[1])buttons.children[1].onclick=()=>{item.remove=true;draw();};
          line.append(buttons);
        }
        rows.append(line);
      }
      if(allowed){
        actions.querySelector('[data-packet-back]').hidden=step===0;
        actions.querySelector('[data-packet-next]').hidden=step===2;
        actions.querySelector('[data-packet-save]').hidden=step!==2;
        const submit=actions.querySelector('[data-packet-submit]');
        if(submit)submit.hidden=step!==2;
      }
      update();
    }
    function handleSave(submit) {
      if(busy())return;
      const changed=draft.some(item=>item.form||item.remove);
      if(submit&&!changed)return requestCurrent(dialog,error);
      return save(dialog,async()=>{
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
        return {edits,submit};
      },error);
    }
    actions.innerHTML='<button type="button" class="btn" id="closeModal">Close</button><span class="guide-spacer"></span>';
    if(allowed){
      actions.insertAdjacentHTML('beforeend','<button type="button" class="btn" data-packet-back>Back</button>'+
        '<button type="button" class="btn primary" data-packet-next>Continue</button><button type="button" class="btn" data-packet-save>Save draft</button>'+
        (firstOrReturned?'<button type="button" class="btn primary" data-packet-submit>'+(returned?'Resubmit to Finance':'Request payment')+'</button>':''));
      actions.querySelector('[data-packet-back]').onclick=()=>{step--;draw();};
      actions.querySelector('[data-packet-next]').onclick=()=>{step++;draw();};
      actions.querySelector('[data-packet-save]').onclick=()=>handleSave(false);
      if(firstOrReturned)actions.querySelector('[data-packet-submit]').onclick=()=>handleSave(true);
    }
    draw();
    if(allowed&&step===0&&(!draft.length||['PI','INV','INVOICE'].includes(section)&&!draft.some(item=>item.type===(section==='PI'?'PI':'INV')))){
      const type=section==='PI'?'PI':'INV';
      if(type==='PI'&&draft.some(item=>item.type==='INV'))return;
      const item={type};draft.push(item);edit(item);
    }
  }
  window.supplierPacket={open};
})();
