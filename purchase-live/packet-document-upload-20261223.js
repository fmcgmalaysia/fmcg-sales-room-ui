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
      '<section class="supplier-packet payment-layout"><ol class="guide-steps" aria-label="Payment steps"></ol>'+
      (returned?'<p class="packet-warning"><strong>Returned by Finance</strong> Save draft does not resubmit. Review the total and choose Save &amp; Resubmit. '+esc(row.procurementHandoff.bankClear?.reason||row.procurementHandoff.reason)+'</p>':'')+
      (!allowed?'<p>'+esc(row.supplierPacketEditBlocker||'Finance audit is locked.')+'</p>':'')+
      '<h3 data-packet-title></h3><div class="packet-invoice-tabs" hidden></div><div id="packetRows"></div>'+
      '<div class="packet-step-net" hidden><strong>Net payable</strong><b data-packet-net-inline></b></div>'+
      '<div data-packet-review hidden><div class="packet-review-grid"><ul data-packet-summary></ul>'+
      '<div class="packet-review-amount"><strong>Net payable</strong><b data-packet-net></b><div data-packet-pdf></div></div></div>'+
      '<p class="guide-note" data-request-hint hidden></p>'+
      '<details class="packet-payment-details"><summary>Payment details</summary>'+
      '<dl class="guide-totals"><dt>Invoice total</dt><dd data-packet-gross></dd><dt>Credit notes</dt><dd data-packet-cn></dd><dt>Rebates</dt><dd data-packet-rebate></dd><dt>Remaining to pay</dt><dd data-packet-balance></dd><dt>P.O. difference</dt><dd data-packet-difference></dd></dl></details></div>'+
      '<p class="error" id="packetError" role="alert"></p><div id="packetActions" class="guide-actions"></div></section>');
    const head=dialog.closest('dialog').querySelector('.dialoghead');
    const supplier=head.querySelector('.po-dialog-supplier');
    head.querySelector('h2').textContent=supplier?.textContent || row.supplierShortName || row.number;
    supplier?.remove();

    const rows=dialog.querySelector('#packetRows');
    const actions=dialog.querySelector('#packetActions');
    const invoiceTabs=dialog.querySelector('.packet-invoice-tabs');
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
    const removable=item=>!item.doc || !item.doc.paymentBasisLocked&&(item.type!=='CN'||item.doc.supplierPacket&&!verified(item.doc));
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
      dialog.querySelector('[data-packet-net-inline]').textContent=money(net);
      dialog.querySelector('.packet-payment-details').hidden=net===balance&&difference===0;
      const complete=item=>!item.form||item.form.checkValidity()&&(item.type==='OTHER'||cost(item)>0);
      const ready=draft.every(complete);
      const changed=draft.some(item=>item.form||item.remove);
      dialog.querySelector('[data-packet-summary]').innerHTML=live.map(item=>{
        const isDiscount=isDeduction(item.type)&&deduct(item);
        const total=cost(item);
        const value=(isDiscount&&Number.isSafeInteger(total)?'− ':'')+money(total);
        return '<li><span>'+esc(labels[item.type])+' '+esc(item.form?.elements.namedItem('reference').value||item.doc?.number)+
          '</span><b>'+value+'</b></li>';
      }).join('');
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
        const hint=dialog.querySelector('[data-request-hint]');
        hint.hidden=!firstOrReturned||!(difference>100);
        hint.textContent=hint.hidden?'':'The payment amount and P.O. must be within MYR 1.00.';
      }
      if(allowed){
        const saveDraft=actions.querySelector('[data-packet-save]');
        if(returned)saveDraft.title="Saves documents only. Finance will still be waiting for resubmission.";
        saveDraft.disabled=busy()||!ready||!changed;
        const submit=actions.querySelector('[data-packet-submit]');
        if(submit)submit.disabled=busy()||!ready||!balance||difference===null||difference>100;
        const forward=actions.querySelector('[data-packet-next]');
        forward.disabled=busy()||!basis.length||!ready;
        forward.textContent=step===0?'Continue':live.some(item=>stageFor(item.type)===1)?'Review payment':'No deductions · Continue';
        const addPi=invoiceTabs.querySelector('[data-add-packet="PI"]');
        if(addPi)addPi.disabled=live.some(item=>item.type==='PI');
      }
    }
    function edit(item) {
      const form=document.createElement('form');
      item.form=form;
      const invoice=stageFor(item.type)===0;
      form.className='packet-edit '+(invoice?'packet-invoice-form':'packet-deduction-form');
      const uploadTitle=({PI:'Upload Proforma',INV:'Upload Final Invoice',CN:'Upload Credit Note',REBATE:'Upload Rebate'})[item.type]||'Upload file';
      const refLabel=invoice?'Invoice number':labels[item.type]+' number';
      form.innerHTML='<strong>'+labels[item.type]+'</strong><label class="packet-reference"><span>'+refLabel+'</span><input data-guide-field name="reference" maxlength="120" required value="'+esc(item.doc?.number||'')+'"></label>'+
        (item.type==='OTHER'?'':'<label class="packet-amount"><span>Amount (MYR)</span><input data-guide-field data-guide-money name="amount" inputmode="decimal" placeholder="0.00" required value="'+esc(item.doc?.declaredCents?(item.doc.declaredCents/100).toFixed(2):'')+'"></label>')+
        '<label class="packet-file-drop"><span aria-hidden="true" class="packet-upload-icon"></span><span data-packet-upload-label>'+uploadTitle+'</span><input name="file" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" required></label>'+
        '<details class="packet-file-date"><summary aria-label="File options" title="File options">⋯</summary><div><label>Document date<input name="date" type="date" required value="'+esc(item.doc?.date||date())+'"></label>'+
        (isDeduction(item.type)?'<label class="packet-check"><input name="included" type="checkbox" '+(item.doc?.treatment==='ALREADY_INCLUDED'?'checked':'')+'>Already included in invoice</label>':'')+
        '<button type="button" class="btn packet-cancel-file">Cancel '+(item.doc?'replacement':'upload')+'</button></div></details>';
      form.querySelector('button').onclick=()=>{window.localDocuments.clear(fileField(item));item.form=null;if(!item.doc)draft.splice(draft.indexOf(item),1);draw();};
      form.onsubmit=event=>event.preventDefault();
      form.oninput=event=>{
        if(event.target===fileField(item)){
          const attached=fileField(item).files[0];
          window.localDocuments.bind(fileField(item));
          form.toggleAttribute('data-file-ready',Boolean(attached));
          form.querySelector('[data-packet-upload-label]').textContent=attached?.name||uploadTitle;
          form.querySelector('.packet-file-drop').title=attached?.name||uploadTitle;
        }
        update();
      };
      draw();
      form.elements.namedItem('reference').focus();
    }
    function addDocument(type) {
      const blank=draft.find(item=>item.form&&!item.doc&&stageFor(item.type)===step&&
        !fileField(item).files.length&&!item.form.elements.namedItem('reference').value);
      if(blank)draft.splice(draft.indexOf(blank),1);
      const item={type};draft.push(item);edit(item);
    }
    function draw() {
      const titles=['Upload your invoice','Any deductions for this payment?','Review payment request'];
      window.purchaseDocumentGuides.steps(dialog.querySelector('.guide-steps'),['Invoice','CN & Rebate','Review & send'],step);
      dialog.querySelector('.payment-layout').dataset.paymentStep=step;
      dialog.querySelector('[data-packet-title]').textContent=titles[step];
      dialog.querySelector('[data-packet-review]').hidden=step!==2;
      dialog.querySelector('.packet-step-net').hidden=step!==1;
      rows.hidden=step===2;
      invoiceTabs.hidden=step!==0||!allowed;
      const invoices=draft.filter(item=>stageFor(item.type)===0&&!item.remove);
      const selectedInvoice=invoices.findLast(item=>item.form)?.type||(invoices.some(item=>item.type==='INV')?'INV':'PI');
      invoiceTabs.innerHTML='<button type="button" class="btn" data-add-packet="PI" aria-pressed="'+(selectedInvoice==='PI')+'">Proforma Invoice</button>'+
        '<button type="button" class="btn" data-add-packet="INV" aria-pressed="'+(selectedInvoice==='INV')+'">Final Invoice</button>';
      invoiceTabs.querySelectorAll('[data-add-packet]').forEach(button=>button.onclick=()=>addDocument(button.dataset.addPacket));
      rows.replaceChildren();
      const groups=new Map();
      if(step===1){
        for(const [type,title,action] of [['CN','Credit note','Add credit note'],['REBATE','Rebate','Add rebate'],['OTHER','Other document','Add other document']]){
          const group=document.createElement('div');
          group.className='packet-deduction-group';
          group.dataset.deductionType=type;
          group.innerHTML='<strong class="packet-deduction-name">'+title+'</strong><div class="packet-deduction-items"></div>'+
            (allowed?'<button class="btn packet-add-file" type="button"><span aria-hidden="true">+ </span>'+action+'</button>':'');
          const add=group.querySelector('button');
          if(add)add.onclick=()=>addDocument(type);
          const items=group.querySelector('.packet-deduction-items');
          groups.set(type,items);
          if(type==='OTHER'&&!draft.some(item=>item.type===type)){
            if(add){
              add.className='btn packet-add-file packet-more-attachment';
              add.textContent='⋯';
              add.setAttribute('aria-label',action);
              add.title=action;
              rows.append(add);
            }
          }else rows.append(group);
        }
      }
      for(const item of draft){
        if(step!==stageFor(item.type))continue;
        const target=groups.get(item.type)||rows;
        if(item.form){target.append(item.form);continue;}
        const line=document.createElement('div');
        line.className='packet-file';
        const doc=item.doc;
        const referenceOnly=['PI','SO'].includes(item.type)&&draft.some(entry=>entry.type==='INV'&&!entry.remove);
        line.innerHTML='<div><b>'+esc(labels[item.type]||'Sales Order')+'</b> · '+esc(doc.number)+' '+link(doc)+
          ' '+window.privatePurchasePdf.control(row,doc,null,'Download')+'<small>'+money(cost(item))+
          (doc.paymentBasisLocked?' · Locked payment document':item.remove?' · Will be removed':referenceOnly?' · Reference only':'')+'</small></div>';
        if(allowed&&item.type!=='SO'&&removable(item)){
          const buttons=document.createElement('div');
          buttons.innerHTML=item.remove?'<button class="btn">Undo</button>':'<button class="btn">Replace file</button><button class="btn">Remove from this package</button>';
          buttons.firstElementChild.onclick=()=>{if(item.remove){item.remove=false;draw();}else edit(item);};
          if(buttons.children[1])buttons.children[1].onclick=()=>{item.remove=true;draw();};
          line.append(buttons);
        }
        target.append(line);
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
    actions.innerHTML='<span class="guide-spacer"></span>';
    if(allowed){
      actions.insertAdjacentHTML('beforeend','<button type="button" class="btn" data-packet-back>Back</button>'+
        '<button type="button" class="btn primary" data-packet-next>Continue</button><button type="button" class="btn" data-packet-save>Save draft</button>'+
        (firstOrReturned?'<button type="button" class="btn primary" data-packet-submit>'+(returned?'Save &amp; Resubmit':'Request payment')+'</button>':''));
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
