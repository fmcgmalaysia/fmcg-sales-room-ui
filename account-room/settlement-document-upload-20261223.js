/* Audited MYR reconciliation and proof records; never executes a bank payment. */
(()=>{
 const dialog=document.querySelector('#documents');let pending=null,saving=false;
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const money=c=>Number.isSafeInteger(c)?(c/100).toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
 const date=x=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(x).map(p=>[p.type,p.value]));return `${p.year}-${p.month}-${p.day}`;};
 const toCents=x=>/^\d{1,10}(\.\d{1,2})?$/.test(x)?Number(x.split('.')[0])*100+Number((x.split('.')[1]||'').padEnd(2,'0')):null;
 // Money display never turns an untouched unknown or optional amount into a recorded zero.
 const moneyFieldValue=field=>field.dataset.moneyUnset==='1'&&Number(field.value)===0?'':field.value.trim();
 function formatMoneyInput(field){const raw=field.value.trim();if(!raw){field.dataset.moneyUnset='1';field.value='0.00';}else{const cents=toCents(raw);if(cents!==null)field.value=(cents/100).toFixed(2);}}
 const closed=row=>window.accountPaymentLayout.isClosed(row);
 function restoreLinks(row){
  return window.paymentTasks.missing(row).map(p=>'<div><button type="button" data-settlement="proof:'+esc(p.id)+'" data-po="'+esc(row.id)+'">Add Payment Files · '+(p.direction==='REFUND'?'Refund ':'')+money(p.cents)+' · '+esc(p.date)+' · '+esc(p.reference||p.id)+'</button></div>').join('');
 }
 function closureTools(row){const account=row.supplierAccount;if(!account)return '';const record=account.closure;
  const thumb='<span class="acc-audit-thumb static"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21.8 10A10 10 0 1 1 17 3.3"/><path d="m9 11 3 3L22 4"/></svg></span>';
  if(account.closed)return '<section class="acc-closure">'+thumb+'<div><h3>Audit complete</h3><p>'+esc(record?.by||row.invoiceCheck?.by||'Finance')+' · '+esc(record?.at?new Date(record.at).toLocaleString('en-GB',{timeZone:'Asia/Kuala_Lumpur'}):'Previously checked')+'</p>'+(account.reviewRequired?'<p class="acc-chase-reason">New changes require review.</p><button data-settlement="reopen-account" data-po="'+esc(row.id)+'">Reopen</button>':'')+'<button class="acc-link" data-account-path="'+esc(row.id)+'">History</button></div></section>';
  return '<section class="acc-closure"><h3>'+ (account.blockers.length?account.blockers.length+' items remaining':'Ready to complete')+'</h3>'+(account.blockers.length?'<ul>'+account.blockers.map(value=>'<li>'+esc(value)+(value==='Restore payment or refund proof'?restoreLinks(row):'')+'</li>').join('')+'</ul>':'<p>Payment, documents and receiving are reconciled.</p><button class="acc-complete-audit" data-settlement="close-account" data-po="'+esc(row.id)+'">Complete Audit</button>')+'<button class="acc-link" data-account-path="'+esc(row.id)+'">History</button></section>';
 }
 const handoffLabels={REVIEW_LEGACY:'Review Legacy PO',TAKE_OWNERSHIP:'Confirm &amp; Lock P.O.',RETURN_PROCUREMENT:'Return to Purchase',PAYMENT_PROCESSING:'Start Payment Processing',PAYMENT_UNKNOWN:'Result Unknown',PAYMENT_RESOLVED:'Resolve Payment Result'};
 function receiptStep(row){
  const handoff=row.procurementHandoff;
  if(!handoff?.submission?.paymentRequest?.documentWorkflowV2)return null;
  const basis=row.paymentHandoff?.financeBasis;
  if(window.paymentTasks.returned(row))return {label:'Waiting for Purchase to resubmit'};
  if(handoff.stale&&(handoff.stage==='SUBMITTED'||!basis))return {label:'Payment request changed. Ask Purchase to update it.'};
  if(row.cancelled)return {label:'P.O. cancelled'};
  if(handoff.stage==='SUBMITTED')return {kind:'handoff:TAKE_OWNERSHIP',label:'Review P.O.'};
  if(handoff.stage==='RETURNED')return {label:'Waiting for Purchase to resubmit'};
  const remaining=row.paymentHandoff?.instalmentBalanceCents;
  const settled=Number.isSafeInteger(remaining)&&remaining<=0;
  if(['PROCESSING','UNKNOWN'].includes(handoff.stage)&&handoff.paymentInstruction){
   const recorded=(row.finance?.payments||[]).some(payment=>payment.confirmed&&payment.direction!=='REFUND'&&
     !(handoff.priorPaymentIds||[]).includes(payment.id)&&payment.at>=handoff.paymentStarted?.at);
   if(recorded)return {kind:'handoff:PAYMENT_RESOLVED',label:handoffLabels.PAYMENT_RESOLVED};
   return {kind:'payment',label:'Record Payment'};
  }
  if(basis?.blocker)return {label:basis.blocker};
  if(handoff.stage==='OWNED'&&basis?.amount===0)return {label:'Payment request settled'};
  if(settled&&!basis&&handoff.stage==='OWNED')return {label:'Payment request settled'};
  if(handoff.stage==='OWNED')return row.paymentHandoff?.review
   ?{kind:'handoff:PAYMENT_PROCESSING',label:handoffLabels.PAYMENT_PROCESSING}
   :{kind:'review',label:'Payment Review'};
  if(['PROCESSING','UNKNOWN'].includes(handoff.stage))return settled
   ?{kind:'handoff:PAYMENT_RESOLVED',label:handoffLabels.PAYMENT_RESOLVED}
   :{kind:'payment',label:'Record Payment'};
  return {label:'Waiting for a current payment request'};
 }
 function primaryReceiptAction(row,css=''){
  const step=receiptStep(row);
  if(!step)return null;
  return step.kind?'<button type="button" class="'+esc(css)+'" data-settlement="'+step.kind+'" data-po="'+esc(row.id)+'">'+esc(step.label)+'</button>'
   :'<span class="document-note">'+esc(step.label)+'</span>';
 }
 function handoffTools(row){
  if(!row.procurementHandoff||row.state==='HISTORY'||row.invoiceChecked)return '';
  const stage=row.procurementHandoff.stage,actions=stage==='LEGACY'?['REVIEW_LEGACY']:stage==='SUBMITTED'?['TAKE_OWNERSHIP','RETURN_PROCUREMENT']:stage==='OWNED'?['PAYMENT_PROCESSING','RETURN_PROCUREMENT']:stage==='RETURN_REQUESTED'?['RETURN_PROCUREMENT']:stage==='PROCESSING'?['PAYMENT_UNKNOWN','PAYMENT_RESOLVED']:stage==='UNKNOWN'?['PAYMENT_RESOLVED']:[];
  return '<div class="settlement-tools">'+actions.map(action=>'<button data-settlement="handoff:'+action+'" data-po="'+esc(row.id)+'">'+handoffLabels[action]+'</button>').join('')+'</div>';
 }
 function paymentSummary(row,cents){
  if(!Number.isSafeInteger(cents)||cents<=0)return 'Enter the payment amount to generate the summary.';
  const request=window.accountPaymentLayout.requestAmounts(row),f=row.finance||{},active=!Number.isSafeInteger(f.payableCents)&&Number.isSafeInteger(request.requested),requested=active?request.requested:f.payableCents,paid=active?request.paid:f.paidCents,balance=active?request.balance:f.balanceCents;
  const value=n=>Number.isSafeInteger(n)?'MYR '+money(n):'Not set',afterPaid=Number.isSafeInteger(paid)?paid+cents:null,afterBalance=Number.isSafeInteger(balance)?balance-cents:null,lines=[(active?'Requested amount: ':'Supplier payable: ')+value(requested),'This payment: '+value(cents),(active?'Paid against this request: ':'Net paid to date: ')+value(afterPaid)];
  const credit=active&&Number.isSafeInteger(paid)&&Number.isSafeInteger(balance)?requested-paid-balance:0;if(credit>0)lines.push('Credit applied to request: '+value(credit));
  lines.push((active?'Request balance due: ':'Supplier balance due: ')+value(afterBalance===null?null:Math.max(0,afterBalance)));if(afterBalance!==null&&afterBalance<0)lines.push('Amount above current balance: '+value(-afterBalance));return lines.join('\n');
 }
 function modal(row,title,body,{upload=false,submitLabel="Save"}={}){
  const note=submitLabel==='Confirm Return'?'<label class="account-field"><span>Reason for return</span><textarea name="reason" rows="2" maxlength="2000" placeholder="Describe what Purchase must correct" required></textarea></label>':submitLabel==='Confirm & Lock P.O.'?'<input type="hidden" name="reason" value="Finance confirmed and locked the reviewed P.O.">':upload?'':'<label class="account-field"><span>Note</span><textarea name="reason" rows="2" maxlength="2000" required></textarea></label>';
  dialog.innerHTML='<div class="dialog-header"><div><strong>'+esc(row.supplierName)+'</strong><h2 id="documentsTitle">'+title+'</h2><p>'+esc(row.company)+' · '+esc(row.number)+'</p></div><button id="closeDocuments" aria-label="Close documents">×</button></div><form id="settlementForm" class="dialog-body'+(upload?' finance-file-upload':'')+'"><input type="hidden" name="id" value="'+esc(row.id)+'">'+body+note+'<p id="settlementError" role="alert"></p></form><footer><button id="accountDialogDone">Cancel</button><button id="settlementSubmit" class="primary" data-label="'+submitLabel+'">'+submitLabel+'</button></footer>';
  dialog.querySelectorAll('input[inputmode="decimal"]').forEach(formatMoneyInput);
  dialog.classList.add('settlement-dialog');dialog.showModal();
 }
 function edit(row,kind){
  if(pending||kind==='plan')return;let body;
  if(closed(row)&&kind!=='reopen-account')return;
  if(kind.startsWith('proof:')&&(!window.paymentTasks.open(row)||!row.finance?.payments?.some(p=>p.id===kind.slice(6)&&p.confirmed)))return;
  if(kind==='payment'){
   const step=receiptStep(row);
   if(step&&!step.kind)return;
   if(step)kind=step.kind;
  }
  if(kind==='close-account'||kind==='reopen-account'){
   if(kind==='close-account'&&!row.supplierAccount?.canClose)return;
   modal(row,kind==='close-account'?'Complete Audit':'Reopen Supplier Account',kind==='close-account'?'<p>All supplier checks are complete. Move this account to History?</p>':'<p>Return this supplier account to Active for correction. Existing payments and documents remain recorded.</p>');
   const note=dialog.querySelector('[name="reason"]');note.required=kind==='reopen-account';note.placeholder='Explain what needs to be corrected.';if(kind==='close-account')note.closest('label').remove();dialog.querySelector('#settlementSubmit').textContent=kind==='close-account'?'Complete Audit':'Reopen account';
  }else if(kind.startsWith('document-report:')){
   const file=row.documents.find(d=>d.fileId===kind.slice(16)&&d.linked&&!d.superseded);if(!file)return;
   modal(row,'Report Document Issue','<p><b>'+esc(file.type+' · '+(file.number||file.name))+'</b></p>'+window.accountPaymentLayout.issueHelp());
   const note=dialog.querySelector('[name="reason"]');note.previousElementSibling.textContent='Issue';note.placeholder='Describe what Purchase needs to correct.';
  }else if(kind.startsWith('document-review:')){
   const [,id,outcome]=kind.split(':'),issue=(row.documentIssues||[]).find(i=>i.id===id);if(!issue)return;
   modal(row,outcome==='ACCEPT'?'Confirm Issue Resolved':'Return for Correction','<p>'+esc(issue.type+' · '+issue.reason)+'</p><p>Purchase: '+esc(issue.response?.reason||'')+'</p><p class="document-note">'+(outcome==='ACCEPT'?'Confirm you have checked the response and any replacement file. Existing payment amounts remain recorded.':'Explain what Purchase still needs to correct.')+'</p>');
  }else if(kind.startsWith('handoff:')){
   const action=kind.slice(8),bank=['REVIEW_LEGACY','RETURN_PROCUREMENT','PAYMENT_PROCESSING','PAYMENT_RESOLVED'].includes(action);
   body='<p>'+esc(row.number)+' · PO MYR '+money(Math.round(row.amount*100))+'</p>';
   if(action==='RETURN_PROCUREMENT'&&row.procurementHandoff?.submission?.paymentRequest?.documentWorkflowV2&&row.procurementHandoff.stage!=='SUBMITTED'){
    if(!window.poTaskLanes.canReturnUnpaid(row))return;
    modal(row,'Return to Purchase', '<p>Purchase can edit this P.O. and must resubmit it before payment.</p><label class="po-return-check"><input name="bankClear" type="checkbox" required><span>I checked the bank records. No payment has been made or is in progress.</span></label>',{submitLabel:'Confirm Return'});
   }else{
   const acceptedRequest=action==='TAKE_OWNERSHIP'&&row.procurementHandoff?.submission?.paymentRequest?.documentWorkflowV2;
   if(acceptedRequest){
    const request=row.procurementHandoff.submission.paymentRequest;
    const basis=(request.documents||[]).find(doc=>doc.fileId===request.basisFileId);
    const basisLabel=basis?({PI:'Proforma Invoice',INV:'Final Invoice',SO:'Sales Order'}[basis.type]||basis.type)+' '+basis.number:'';
    body='<p>P.O. MYR '+money(Math.round(row.amount*100))+' · Difference MYR '+money(Math.abs(Math.round(row.amount*100)-request.requestedCents))+'</p><p>Purchase cannot change this P.O. once locked. No payment is recorded.</p><p>Requested MYR '+money(request.requestedCents)+(basisLabel?' · '+esc(basisLabel):'')+'</p>';
   }
   if(acceptedRequest){
    const request=row.procurementHandoff.submission.paymentRequest;
    const packet=row.documents.find(doc=>doc.fileId===request.packetFileId&&doc.type==='SUPPLIER_PACKET');
    if(packet)body+=window.privatePurchasePdf.previewControl(row,packet,'View combined PDF');
    if(row.procurementHandoff.stage==='SUBMITTED')body+='<button type="button" data-settlement="handoff:RETURN_PROCUREMENT" data-po="'+esc(row.id)+'">Return to Purchase</button>';
   }
   if(action==='PAYMENT_PROCESSING')body+='<p>Record payment processing. Purchase remains locked; no bank transfer is executed.</p>';
   if(action==='PAYMENT_RESOLVED')body+='<label class="account-field"><span>Actual Result</span><select name="bankOutcome"><option value="NOT_PAID">Confirmed Not Paid</option><option value="RECORDED">Paid and Proof Recorded</option></select></label><label class="account-field"><span>Payment Proof</span><select name="paymentId"><option value="">Select</option>'+(row.finance?.payments||[]).filter(p=>p.confirmed&&p.direction!=='REFUND'&&p.proof?.linked&&!(row.procurementHandoff.priorPaymentIds||[]).includes(p.id)&&p.at>=row.procurementHandoff.paymentStarted?.at).map(p=>'<option value="'+esc(p.id)+'">'+esc(p.reference)+' · '+money(p.cents)+'</option>').join('')+'</select></label>';
   if(bank)body+='<label class="account-field"><span>Bank records checked; no unresolved payment</span><input name="bankClear" type="checkbox" required></label>';
   modal(row,acceptedRequest?(row.procurementHandoff?.stage==='RETURNED'?'Resume payment review':'Review P.O.'):handoffLabels[action]||'Finance Review',body,acceptedRequest?{submitLabel:'Confirm & Lock P.O.'}:{});
   }
  }else if(kind==='review'){
   const review=row.paymentHandoff?.review,basis=row.paymentHandoff?.financeBasis;
   const declared=basis?.amount??review?.requestedCents??row.procurementHandoff?.submission?.paymentRequest?.requestedCents??row.finance?.payableCents??row.documents.filter(doc=>doc.linked&&!doc.superseded&&['PI','SO','INV'].includes(doc.type)).at(-1)?.declaredCents;
   modal(row,'Payment Review',(row.documentReviewRequired?.length?'<p class="document-note">Procurement has changed or the document version is unknown. Current PO: MYR '+money(Number.isFinite(row.amount)?Math.round(row.amount*100):null)+'. Check the supplier amounts, quantities and any freight or CN differences against this PO. The original documents and their amounts are preserved.</p><label class="account-field"><span>I checked the supplier documents against the current PO</span><input name="confirmCurrentProcurement" type="checkbox" required></label>':'')+'<label class="account-field"><span>Supporting Documents</span><input name="paperReceived" type="checkbox" required '+(review?.paperReceived?'checked':'')+'></label><p class="document-note">Supplier documents and the payment request have been received.</p><label class="account-field"><span>Review Status</span><select name="reviewStage"><option value="RECEIVED">Documents Received</option><option value="REVIEWING">Reviewing</option></select></label><label class="account-field"><span>Requested MYR</span><input name="requestedAmount" inputmode="decimal" value="'+(Number.isSafeInteger(declared)?(declared/100).toFixed(2):'')+'" required></label>');
  }else if(kind.startsWith('claim:')){
   const item=(row.quantityCases||[]).find(item=>item.id===kind.slice(6));if(!item)return;
   const prior=row.finance?.quantityClaims?.find(claim=>claim.caseId===item.id),outcome=item.decision?.supplierDecision;
   body='<p><b>'+esc(item.barcode)+' · '+esc(item.name)+'</b><br>Shortage: '+item.quantity+' CTN · '+esc(outcome||'Pending Purchase Awaiting Purchase decision')+'</p><p class="document-note">Allocate actual CN and received refunds to this difference. Amounts cannot be reused. Reference cost MYR '+money(item.referenceCostCents)+'; confirm the actual claim amount from final documents.</p><label class="account-field"><span>Claim MYR</span><input name="claimAmount" inputmode="decimal" value="'+(prior?(prior.cents/100).toFixed(2):'')+'" required></label>';
   body+=(row.documents||[]).filter(doc=>doc.type==='CN'&&doc.linked&&!doc.superseded).map(doc=>'<label class="account-field"><span>CN '+esc(doc.number)+'</span><input inputmode="decimal" data-claim-cn="'+esc(doc.fileId)+'" placeholder="Allocated Amount" value="'+((prior?.cnAllocations||[]).find(value=>value.fileId===doc.fileId)?.cents/100||'')+'"></label>').join('');
   if(outcome==='REFUND')body+=(row.finance?.payments||[]).filter(payment=>payment.direction==='REFUND'&&payment.confirmed&&payment.proof?.linked).map(payment=>'<label class="account-field"><span>Refund '+esc(payment.reference)+'</span><input inputmode="decimal" data-claim-refund="'+esc(payment.id)+'" placeholder="Allocated Amount" value="'+((prior?.refundAllocations||[]).find(value=>value.paymentId===payment.id)?.cents/100||'')+'"></label>').join('');
   modal(row,'Reconcile Shortage Evidence',body);
  }else if(kind==='amounts'){
   const docs=row.documents.filter(d=>d.linked&&!d.superseded&&(['INV','CN'].includes(d.type)||d.type==='REBATE'&&d.supplierPacket));
   body='<p class="document-note">Enter final document amounts. Select whether CN is deducted separately or already included in the invoice.</p>'+docs.map(d=>{const value=row.finance?.amounts?.find(a=>a.fileId===d.fileId&&a.sha256===d.sha256)?.cents??d.declaredCents;return '<label class="account-field"><span>'+esc(d.type+' '+d.number)+'</span><input name="amount" data-file-id="'+esc(d.fileId)+'" inputmode="decimal" placeholder="0.00" value="'+(Number.isSafeInteger(value)?(value/100).toFixed(2):'')+'" required></label>'+(d.type==='INV'&&row.documentWorkflowV2?'<label class="account-field"><span>Invoiced quantity CTN</span><input type="number" min="1" step="1" data-invoice-qty="'+esc(d.fileId)+'" value="'+(row.finance?.amounts?.find(a=>a.fileId===d.fileId&&a.sha256===d.sha256)?.quantity??'')+'" required></label>':'')+(d.type!=='INV'?'<label class="account-field"><span>Deduction treatment</span><select data-cn-id="'+esc(d.fileId)+'" required><option value="">Select</option><option value="DEDUCT">Deduct</option><option value="ALREADY_INCLUDED">Already Included in INV</option></select></label>':'');}).join('');
   if(!docs.length)body+='<p>Upload the final supplier invoice first.</p>';
   modal(row,'Reconcile Amounts',body);
   const form=dialog.querySelector('#settlementForm');
   for(const select of form.querySelectorAll('[data-cn-id]')){
    const doc=docs.find(item=>item.fileId===select.dataset.cnId);
    const saved=row.finance?.amounts?.find(entry=>entry.fileId===doc.fileId&&entry.sha256===doc.sha256);
    if(saved?.treatment||doc.treatment)select.value=saved?.treatment||doc.treatment;
   }
   const update=()=>{if(!pending&&!saving)dialog.querySelector('#settlementSubmit').disabled=!docs.length||unchangedAmounts(row,form);};
   form.addEventListener('input',update);form.addEventListener('change',update);update();
  }else if(kind==='upload-cn'){
   const docs=row.documents.filter(doc=>doc.type==='CN'&&doc.linked&&!doc.superseded);
   modal(row,'Upload Credit Note','<label class="account-field"><span>Credit Note No.</span><input name="reference" maxlength="120" required></label>'+
     '<label class="account-field"><span>Amount MYR</span><input name="paid" inputmode="decimal" required></label>'+
     '<label class="account-field"><span>Date</span><input name="date" type="date" value="'+date(new Date())+'" required></label>'+
     (docs.length?'<label class="account-field"><span>Replaces</span><select name="replaceCn"><option value="">Additional Credit Note</option>'+docs.map(doc=>'<option value="'+esc(doc.fileId)+'">'+esc(doc.number)+'</option>').join('')+'</select></label>':'')+
     '<label class="account-field"><span>PDF, JPG, PNG or WebP</span><input name="pdf" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" required></label><div id="selectedProofNames"></div>',{upload:true,submitLabel:"Upload"});
  }else if(kind==='payment'||kind==='refund'||kind==='do'){
   const bank=row.supplierBank;
   body=(kind!=='do'?'<label class="account-field"><span>Paid Amount MYR</span><input name="paid" type="text" inputmode="decimal" placeholder="0.00" required></label>':'')+'<label class="account-field"><span>Date</span><input name="date" type="date" value="'+date(new Date())+'" required></label>'+(kind==='payment'?'<label class="account-field"><span>Payment Source</span><select name="paymentSource" required><option value="">Select source</option><option value="CASH">Cash</option><option value="LOAN">Loan</option></select></label><fieldset><legend>Confirm recipient account</legend><label><input type="radio" name="recipientChoice" value="SUPPLIER" required '+(bank?'':'disabled')+'>'+esc(bank?bank.bankName+' · '+bank.bankAccountNo:'Supplier account not provided')+'</label><label><input type="radio" name="recipientChoice" value="OTHER" required>Other account</label></fieldset>':'')+'<label class="account-field"><span>'+(kind==='do'?'Delivery Order No.':'Bank Reference')+'</span><input name="reference" maxlength="120" '+(kind==='do'?'required':'')+'></label><label class="account-field proof-upload"><span>Upload Files</span><input name="pdf" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" '+(kind==='do'?'':'multiple')+' required><small>PDF, JPG, PNG or WebP · 3 MiB total after preparation</small></label><div id="selectedProofNames"></div>';
   modal(row,kind==='refund'?'Record Received Refund':kind==='payment'?'Record Payment':'Upload Supplier DO',body,{upload:true,submitLabel:kind==='do'?'Upload':'Save'});
   if(kind==='payment'){
    const amount=dialog.querySelector('[name="paid"]'),summary=document.createElement('p');
    summary.className='payment-upload-totals';summary.setAttribute('aria-live','polite');summary.hidden=true;
    dialog.querySelector('#settlementError').before(summary);
    amount.addEventListener('input',()=>{const cents=toCents(moneyFieldValue(amount));summary.hidden=!(cents>0);summary.textContent=summary.hidden?'':paymentSummary(row,cents);});
   }
  }else if(kind.startsWith('delete-proof:')){
   modal(row,'Delete Payment File','<p>Remove this file from the Google folder? The payment amount and audit record will remain.</p>');dialog.querySelector('[name="reason"]').required=false;
  }else if(kind.startsWith('proof:')){
   const payment=(row.finance?.payments||[]).find(item=>item.id===kind.slice(6));if(!payment)return;
   modal(row,'Add Payment Files','<p>'+esc(payment.direction==='REFUND'?'Refund':'Payment')+' · MYR '+money(payment.cents)+' · '+esc(payment.date)+' · '+esc(payment.reference||payment.id)+'</p><small>Attaches files to this record. The paid amount stays unchanged.</small><label class="account-field"><span>Date</span><input name="date" type="date" value="'+date(new Date())+'" required></label><input name="reference" type="hidden" value="'+esc(payment.reference||'')+'"><label class="account-field proof-upload"><span>Upload Files</span><input name="pdf" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" multiple required><small>PDF, JPG, PNG or WebP · 3 MiB total after preparation</small></label><div id="selectedProofNames"></div>',{upload:true,submitLabel:'Upload'});
  }else if(kind==='credit'){
   modal(row,'Recognize Supplier Credit','<p>Retain supplier credit for a future purchase. Finance must check it before use.</p><p>MYR '+money(-(row.finance?.balanceCents||0))+'</p>');
  }else if(kind==='apply-credit'){
   const sources=window.accountPayments.creditSources(row);dialog.dataset.creditSources=JSON.stringify(sources);
   modal(row,'Apply Supplier Credit','<label class="account-field"><span>Source P.O.</span><select name="source">'+sources.map(source=>'<option value="'+esc(source.id)+'">'+esc(source.number)+' · MYR '+money(source.finance.supplierCreditCents)+'</option>').join('')+'</select></label><label class="account-field"><span>Amount</span><input name="creditAmount" inputmode="decimal" required></label>');
  }else if(kind==='cn')modal(row,'CN Applicability','<p>Mark CN not applicable only when no supplier credit note is required.</p><label class="account-field"><span>CN Not Applicable</span><input name="cn" type="checkbox" '+(row.finance?.cnNotApplicable?.enabled?'checked':'')+'></label>');
  else modal(row,'Transaction Checked','<p class="document-note">'+esc(row.invoiceChecked?'Enter a reason to cancel this check.':row.checkBlocker||'Confirm receiving and final documents reconcile with no unresolved shortage or overpayment.')+'</p>');
  dialog.dataset.settlementKind=kind;dialog.dataset.settlementRow=JSON.stringify(row);
  if(kind==='review')dialog.querySelector('[name="reviewStage"]').value=row.paymentHandoff?.review?.stage||'RECEIVED';
 }
 function paymentProofs(row){return '<section class="account-doc-section"><h3>Payment Records</h3>'+((row.finance?.payments||[]).map(p=>'<section class="account-payment-record"><b>MYR '+money(p.cents)+'</b> · '+esc(p.date)+'<small>'+esc(p.reference||'')+' · '+esc(p.by)+'</small>'+(p.recipientChoice?'<small>'+esc(p.recipientChoice==='OTHER'?'Other account':p.recipientBank?.bankName+' · '+p.recipientBank?.bankAccountNo)+'</small>':'')+(p.proofs||[p.proof]).filter(f=>f?.linked&&!p.deletedProofs?.some(d=>d.fileId===f.fileId)).map(f=>'<div class="account-file">'+window.privatePurchasePdf.control(row,f,p.id,f.name||'Download PDF')+''+(!closed(row)&&(row.canDeletePaymentFiles||[]).includes(f.fileId)?'<button data-settlement="delete-proof:'+esc(p.id)+':'+esc(f.fileId)+'" data-po="'+esc(row.id)+'">Delete</button>':'')+'</div>').join('')+(closed(row)?'':'<button data-settlement="proof:'+esc(p.id)+'" data-po="'+esc(row.id)+'">Add files</button>')+'</section>').join('')||'<small>No payment records</small>')+'</section>';}
 function lock(enabled){document.querySelector('#company').disabled=enabled;document.querySelectorAll('nav button').forEach(b=>b.disabled=enabled);dialog.querySelectorAll('input,select,textarea,button').forEach(e=>e.disabled=enabled);if(!enabled){const bank=JSON.parse(dialog.dataset.settlementRow||'{}').supplierBank;const radio=dialog.querySelector('[name="recipientChoice"][value="SUPPLIER"]');if(radio&&!bank)radio.disabled=true;}}
 let recovery=null;
 const delays=[5000,15000,45000];
 const confirmation='Confirming the original save. Your input is retained.';
 const message=text=>{document.querySelector('#settlementError').textContent=text;};
 function finish(){
  const original=pending;
  clearTimeout(recovery?.timer);recovery=null;pending=null;saving=false;
  lock(false);dialog.close();
  if(!window.accountSettlementReadback?.(original))document.querySelector('#accountRefresh')?.click();
 }
 function continueCheck(){
  const state=recovery;
  if(!state||pending!==state.original)return;
  clearTimeout(state.timer);
  state.id=null;
  if(state.attempts>delays.length){
   recovery=null;saving=false;lock(false);
   document.querySelector('#settlementSubmit').textContent='Retry same save';
   message('Save remains unconfirmed. Your input is retained.');
  }else if(!document.hidden&&navigator.onLine!==false){
   state.timer=setTimeout(checkReceipt,delays[state.attempts-1]);
  }
 }
 function checkReceipt(){
  const state=recovery;
  if(!state||pending!==state.original||state.id||document.hidden||navigator.onLine===false)return;
  clearTimeout(state.timer);
  state.id=crypto.randomUUID();state.attempts++;
  state.timer=setTimeout(continueCheck,20000);
  window.parent.postMessage({type:'ACCOUNT_SETTLEMENT_STATUS_REQUEST',company:pending.company,requestId:state.id,saveRequestId:pending.requestId,poId:pending.input.id},'*');
 }
 function recover(original){
  if(pending!==original||recovery)return;
  recovery={original,attempts:0,id:null,timer:null};saving=true;lock(true);
  document.querySelector('#settlementSubmit').textContent='Confirming…';
  message(confirmation);checkReceipt();
 }
 window.addEventListener('online',checkReceipt);
 document.addEventListener('visibilitychange',checkReceipt);
 function send(){
  if(!pending||saving)return;
  const current=pending;
  saving=true;lock(true);document.querySelector('#settlementSubmit').textContent='Saving…';
  message('Saving and verifying files. Please wait…');
  setTimeout(()=>{if(pending===current&&saving)recover(current);},30000);
  window.parent.postMessage(current,'*');
 }
 function readAmounts(form){return [...form.querySelectorAll('[data-file-id]')].map(e=>({fileId:e.dataset.fileId,cents:toCents(moneyFieldValue(e)),treatment:[...form.querySelectorAll('[data-cn-id]')].find(select=>select.dataset.cnId===e.dataset.fileId)?.value,quantity:[...form.querySelectorAll('[data-invoice-qty]')].find(field=>field.dataset.invoiceQty===e.dataset.fileId)?.valueAsNumber}));}
 function unchangedAmounts(row,form){
  const amounts=readAmounts(form);
  return amounts.length>0&&amounts.every(entry=>{
   const doc=row.documents.find(item=>item.fileId===entry.fileId&&!item.superseded&&item.linked);
   const saved=row.finance?.amounts?.find(item=>item.fileId===entry.fileId&&item.sha256===doc?.sha256);
   return Number.isSafeInteger(entry.cents)&&saved?.cents===entry.cents&&saved.treatment===entry.treatment&&saved.quantity===entry.quantity;
  });
 }
 async function submit(){
  if(pending){send();return;}if(dialog.querySelector('#settlementSubmit')?.disabled)return;const row=JSON.parse(dialog.dataset.settlementRow),kind=dialog.dataset.settlementKind,form=document.querySelector('#settlementForm');
  if(kind==='amounts'&&(dialog.querySelector('#settlementSubmit').disabled||unchangedAmounts(row,form)))return;
  if(!form.reportValidity())return;
  if(kind==='handoff:RETURN_PROCUREMENT'&&!form.elements.reason.value.trim()){message('Enter a reason for Purchase.');return;}
  const values=new FormData(form);form.querySelectorAll('input[inputmode="decimal"]').forEach(field=>{if(field.name)values.set(field.name,moneyFieldValue(field));});const input={id:row.id,version:row.version,reason:String(values.get('reason')||'').trim()};
  if(kind==='close-account'||kind==='reopen-account'){input.action=kind==='close-account'?'CLOSE_ACCOUNT':'REOPEN_ACCOUNT';if(kind==='close-account'&&!input.reason)input.reason='Supplier payment, documents and receiving reconciled.';}
  else if(kind.startsWith('document-report:')){const file=row.documents.find(d=>d.fileId===kind.slice(16));Object.assign(input,{action:'DOCUMENT_ISSUE_REPORT',fileId:file?.fileId,sha256:file?.sha256});}
  else if(kind.startsWith('document-review:')){const [,issueId,outcome]=kind.split(':');Object.assign(input,{action:'DOCUMENT_ISSUE_REVIEW',issueId,outcome});}
  else if(kind.startsWith('handoff:')){Object.assign(input,{action:kind.slice(8),bankClear:values.get('bankClear')==='on',...(kind==='handoff:PAYMENT_RESOLVED'?{outcome:values.get('bankOutcome'),paymentId:values.get('paymentId')}:{})});}
  else if(kind==='review'){Object.assign(input,{action:'PAYMENT_REVIEW',stage:values.get('reviewStage'),paperReceived:values.get('paperReceived')==='on',confirmCurrentProcurement:values.get('confirmCurrentProcurement')==='on',requestedCents:toCents(String(values.get('requestedAmount')).trim())});}
  else if(kind.startsWith('claim:')){
   const item=row.quantityCases.find(item=>item.id===kind.slice(6));
   Object.assign(input,{action:'SHORTAGE_CLAIM',caseId:item.id,signature:item.signature,quantity:item.quantity,outcome:item.decision?.supplierDecision,cents:toCents(String(values.get('claimAmount')).trim()),cnAllocations:[...form.querySelectorAll('[data-claim-cn]')].filter(element=>moneyFieldValue(element)).map(element=>({fileId:element.dataset.claimCn,cents:toCents(moneyFieldValue(element))})),refundAllocations:[...form.querySelectorAll('[data-claim-refund]')].filter(element=>moneyFieldValue(element)).map(element=>({paymentId:element.dataset.claimRefund,cents:toCents(moneyFieldValue(element))}))});
  }else if(kind==='amounts'){input.action='AMOUNTS';input.amounts=readAmounts(form);}
  else if(kind.startsWith('delete-proof:')){const [,paymentId,fileId]=kind.split(':');Object.assign(input,{action:'PAYMENT_FILE_DELETE',paymentId,fileId});}
  else if(kind==='credit'){input.action='RECOGNIZE_CREDIT';input.cents=-row.finance.balanceCents;}
  else if(kind==='apply-credit'){const source=JSON.parse(dialog.dataset.creditSources||'[]').find(item=>item.id===values.get('source'));input.action='APPLY_CREDIT';input.sourceId=source?.id;input.sourceVersion=source?.version;input.cents=toCents(String(values.get('creditAmount')).trim());}
  else if(kind==='cn'){input.action='CN_NOT_APPLICABLE';input.enabled=values.get('cn')==='on';}
  else if(kind==='check'){input.action='CHECK';input.enabled=!row.invoiceChecked;}
  else{
   const files=values.getAll('pdf');if(!files.length||files.length>6||files.some(f=>f.size<5)){document.querySelector('#settlementError').textContent='Select up to six PDF, JPG, PNG or WebP files.';return;}
   lock(true);document.querySelector('#settlementError').textContent='Preparing files…';try{const prepared=await window.localDocuments.prepared(form.elements.pdf);if(prepared.reduce((n,file)=>n+file.size,0)>3*1024*1024)throw Error('Prepared files must be at most 3 MiB in total.');const encoded=await Promise.all(prepared.map(file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file);})));Object.assign(input,{action:'DOCUMENT_UPLOAD',type:kind==='upload-cn'?'CN':kind==='do'?'DO':'PAYMENT',direction:kind==='refund'?'REFUND':'PAYMENT',date:values.get('date'),number:values.get('reference'),base64:encoded[0],...(kind==='upload-cn'?{cents:toCents(String(values.get('paid')).trim()),replaceCn:String(values.get('replaceCn')||'')}:(kind!=='do'?{attachments:encoded.slice(1).map(base64=>({base64})),cents:toCents(String(values.get('paid')).trim())}:{})),...(kind==='payment'?{recipientChoice:values.get('recipientChoice'),recipientBank:values.get('recipientChoice')==='SUPPLIER'?row.supplierBank:null,paymentSource:values.get('paymentSource')}:{})});}catch(problem){lock(false);document.querySelector('#settlementError').textContent=problem.message||'Could not read the selected files.';return;}
  }
  if(kind==='payment')input.reason=paymentSummary(row,input.cents);
  if(kind==='upload-cn')input.reason='Supplier Credit Note recorded.';
  if(kind==='do')input.reason='Supplier Delivery Order uploaded.';
  if(kind.startsWith('proof:'))input.paymentId=kind.slice(6);
  pending={type:'ACCOUNT_SETTLEMENT_REQUEST',company:row.company,requestId:crypto.randomUUID(),input};send();
 }
 window.accountSettlement={confirmOrder(row,version){
   if(pending||closed(row)||dialog.open||!version||version!==row.version||row.procurementHandoff?.stage!=='SUBMITTED'||row.procurementHandoff.stale)return;
   edit(row,'handoff:TAKE_OWNERSHIP');
   if(dialog.open&&dialog.dataset.settlementKind==='handoff:TAKE_OWNERSHIP')submit();
 },edit,money,primaryReceiptAction,restoreLinks,busy:()=>Boolean(pending),amountCell:row=>'<button class="account-money" data-settlement="amounts" data-po="'+esc(row.id)+'">'+money(row.finance?.payableCents)+'</button><small>PO '+(typeof row.amount==='number'?row.amount.toFixed(2):'—')+'</small>',paymentCell:row=>'<button class="account-money" data-settlement="payment" data-po="'+esc(row.id)+'">'+money(row.finance?.paidCents||0)+' / '+money(row.finance?.balanceCents)+'</button><small>Record Payment</small>'+(row.finance?.supplierCreditCents>0?'<small>Supplier Credit MYR '+money(row.finance.supplierCreditCents)+'</small>':''),closure:closureTools,tools:row=>(closed(row)?'':handoffTools(row)+'<button data-settlement="review" data-po="'+esc(row.id)+'">Payment Review</button>'+(row.quantityCases||[]).filter(item=>item.quantity>0).map(item=>'<button data-settlement="claim:'+esc(item.id)+'" data-po="'+esc(row.id)+'">Shortage '+item.quantity+' CTN</button>').join('')+'<div class="settlement-tools"><button data-settlement="refund" data-po="'+esc(row.id)+'">Received Refund</button><button data-settlement="credit" data-po="'+esc(row.id)+'">Retain Credit</button><button data-settlement="apply-credit" data-po="'+esc(row.id)+'">Apply Credit</button><button data-settlement="amounts" data-po="'+esc(row.id)+'">INV and CN Amounts</button><button data-settlement="do" data-po="'+esc(row.id)+'">Upload DO</button><button data-settlement="cn" data-po="'+esc(row.id)+'">CN Not Applicable</button></div>'),proofs:paymentProofs};
 document.addEventListener('click',event=>{if(event.target.closest('#settlementSubmit'))submit();},true);
 document.addEventListener('input',event=>{const field=event.target;if(field.closest?.('#settlementForm')&&field.matches?.('input[inputmode="decimal"]'))field.dataset.moneyUnset=field.value.trim()?'0':'1';},true);
 document.addEventListener('focusin',event=>{if(event.target.closest?.('#settlementForm')&&event.target.matches?.('input[inputmode="decimal"]'))event.target.select();});
 document.addEventListener('focusout',event=>{const field=event.target;if(field.closest?.('#settlementForm')&&field.matches?.('input[inputmode="decimal"]')&&!field.disabled&&!field.readOnly)formatMoneyInput(field);});
 document.addEventListener('keydown',event=>{if(event.target.name==='paid'&&event.key==='Enter'){event.preventDefault();event.target.blur();}});
 let localProofUrls=[];
 document.addEventListener('change',event=>{if(event.target.name!=='pdf')return;localProofUrls.forEach(url=>URL.revokeObjectURL(url));localProofUrls=[];const list=document.querySelector('#selectedProofNames');const kind=dialog.dataset.settlementKind||'';if(list&&dialog.contains(event.target)){if(!pending)message('');window.localDocuments.show(event.target,list,Array.from(event.target.files),event.target.multiple?6:1);return;}if(list)list.innerHTML=[...event.target.files].map(file=>{const href=URL.createObjectURL(file);localProofUrls.push(href);return '<a href="'+href+'" target="_blank" rel="noopener">'+esc(file.name)+'</a>';}).join('<br>');});
 document.addEventListener('click',event=>{if(pending&&event.target.closest('#closeDocuments,#accountDialogDone,nav button')){event.preventDefault();event.stopImmediatePropagation();document.querySelector('#settlementError').textContent='The original save is still unconfirmed. Your input is retained.';}},true);
 window.addEventListener('message',event=>{
  const m=event.data||{};
  if(event.source!==window.parent||!pending||m.company!==pending.company)return;
  if(m.type==='ACCOUNT_SETTLEMENT_STATUS_RESULT'&&recovery?.id&&m.requestId===recovery.id){
   const result=m.result;
   if(m.ok&&result?.ok===true&&result.company===pending.company&&result.requestId===pending.requestId&&result.poId===pending.input.id)finish();
   else continueCheck();
   return;
  }
  if(m.type!=='ACCOUNT_SETTLEMENT_RESULT'||m.requestId!==pending.requestId)return;
  if(m.ok&&m.result?.ok&&m.result.requestId===pending.requestId){finish();return;}
  if(m.result?.retryable===false){
   clearTimeout(recovery?.timer);recovery=null;pending=null;saving=false;lock(false);
   const submitButton=document.querySelector('#settlementSubmit');submitButton.textContent=submitButton.dataset.label;
   message(m.result.error||m.error||'Save could not be completed.');return;
  }
  recover(pending);
 });
 dialog.addEventListener('close',()=>{window.localDocuments.clear(dialog.querySelector('input[name=pdf]'));localProofUrls.forEach(url=>URL.revokeObjectURL(url));localProofUrls=[];dialog.classList.remove('settlement-dialog');});dialog.addEventListener('cancel',event=>{if(pending)event.preventDefault();});window.addEventListener('beforeunload',event=>{if(pending){event.preventDefault();event.returnValue='';}});
})();
