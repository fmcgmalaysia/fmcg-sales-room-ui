(()=>{const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));let company='',data=null,requestId='',active=false,query='',customer='';const app=document.querySelector('#app'),attempts=new Map(),drafts=new Map();let proofDialog=null,reviewId='',notice='';
 let readTimer, pageTop=0;
 const confirmationDelays=[5000,15000,45000];
 function request(){
  if(requestId)return;
  const current=requestId=crypto.randomUUID();
  notice='Updating customer records…';updateNotice();
  clearTimeout(readTimer);
  readTimer=setTimeout(()=>{if(requestId===current){requestId='';notice='Customer records could not be confirmed.';updateNotice();reviewState();}},15000);
  parent.postMessage({type:'ACCOUNT_CUSTOMER_LEDGER_REQUEST',company,requestId},'*');
 }
 function schedulePosting(attempt,delay){
  attempt.checkTimer=setTimeout(()=>{attempt.checkTimer=null;checkPosting(attempt);},delay);
 }
 function checkPosting(attempt){
  if(attempt.done||attempt.rejected||attempt.sending||attempt.company!==company||!active||document.hidden||navigator.onLine===false)return;
  clearTimeout(attempt.checkTimer);
  const checks=attempt.checks??0;
  if(checks>confirmationDelays.length){
   attempt.checking=false;attempt.error='The result is still unconfirmed. Your input is retained.';reviewState();return;
  }
  if(requestId){
   schedulePosting(attempt,1000);
   return;
  }
  attempt.checking=true;attempt.checks=checks+1;
  attempt.error='Confirming the original posting. Your input is retained.';reviewState();request();
  schedulePosting(attempt,confirmationDelays[checks]??45000);
 }
 function resumePostings(){
  for(const attempt of attempts.values())if(attempt.checking&&!attempt.checkTimer)checkPosting(attempt);
 }
 window.addEventListener('online',resumePostings);
 document.addEventListener('visibilitychange',resumePostings);
 const customerCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const compareCustomerText = (a, b) => customerCollator.compare(String(a ?? '').trim(), String(b ?? '').trim());
 function paint(){if(!active)return;
  if(data?.verifiedLedger?.company===company){
    const ledger=data.verifiedLedger,x=ledger.invoice;
    app.innerHTML='<div class="title-row"><h1>Accounts Receivable</h1><button id="refreshDebtors">Refresh</button></div><p class="account-notice" id="debtorError">'+esc(notice||ledger.scope+' · Original invoice PDF pending upload. No balance inferred.')+'</p>'+
     (x?'<section class="panel"><div class="table-scroll"><table><thead><tr><th>Customer</th><th>Invoice</th><th>Date</th><th>Amount</th><th>Receipts</th><th>Credit notes</th><th>Outstanding</th></tr></thead><tbody><tr>'+[x.customer,x.number,x.date,x.currency+' '+(x.amountCents/100).toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2}),'Pending verification','Pending verification','Pending verification'].map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr></tbody></table></div></section>':'<p>Invoice verification unavailable.</p>');
    app.querySelector('#refreshDebtors').onclick=request;return;
  }
  const rows=(data?.customerAccount?.entries||[]).filter(row=>(!customer||row.customerId===customer)&&(!query||[row.customerName,row.number].join(' ').toLowerCase().includes(query.toLowerCase()))).sort((a, b) => compareCustomerText(a.customerName, b.customerName) || compareCustomerText(a.customerId, b.customerId));app.innerHTML='<div class="title-row"><h1>Accounts Receivable</h1><button id="refreshDebtors">Refresh</button></div><p id="debtorError" class="account-notice">Sales invoices, credit notes, debit notes and receipts. Currencies are shown separately.</p><div class="filters"><input id="debtorSearch" aria-label="Search customer invoices" placeholder="Customer or Invoice" value="'+esc(query)+'"><select id="debtorCustomer"><option value="">All Customers</option>'+[...(data?.customers||[])].sort((a, b) => compareCustomerText(a.name, b.name) || compareCustomerText(a.id, b.id)).map(row=>'<option value="'+esc(row.id)+'" '+(customer===row.id?'selected':'')+'>'+esc(row.name)+'</option>').join('')+'</select></div><section class="panel"><div style="padding:10px;display:flex;gap:18px;flex-wrap:wrap">'+(data?.customerAccount?.balances||[]).filter(row=>!customer||row.customerId===customer).sort((a, b) => compareCustomerText(a.customerName, b.customerName) || compareCustomerText(a.customerId, b.customerId)).map(row=>'<span>'+esc(row.customerName)+' · '+esc(row.currency)+' <b>'+ (row.balanceCents/100).toFixed(2)+'</b> '+(row.balanceCents<0?'Credit':'Outstanding')+'</span>').join('')+'</div><div class="table-scroll"><table><thead><tr><th>Invoice Date</th><th>Payment Term</th><th>Due Date</th><th>Customer</th><th>Type</th><th>Document No.</th><th>Currency</th><th class="numeric">Amount</th><th>Entered By</th><th>Files</th></tr></thead><tbody>'+rows.map(row=>'<tr><td>'+esc(row.date)+'</td><td>'+esc(row.paymentTerm||'—')+'</td><td>'+esc(date(row.dueDate))+'</td><td>'+esc(row.customerName)+'</td><td>'+esc({SALES_INV:'Sales INV',SALES_CN:'Sales CN',DEBIT_NOTE:'Debit Note',CUSTOMER_RECEIPT:'Receipt',CHARGE_INV:'Charge Invoice'}[row.type])+'</td><td>'+esc(row.number)+'</td><td>'+esc(row.currency)+'</td><td class="numeric">'+(row.signedCents/100).toFixed(2)+'</td><td>'+esc(row.by)+'</td><td>'+row.documents.map(doc=>'<a href="https://drive.google.com/file/d/'+encodeURIComponent(doc.fileId)+'/view" target="_blank" rel="noopener">View</a>').join(' · ')+(row.documents.length?'':'<span style="color:#F58A00" aria-description="Support attachment required">●</span>')+(data?.permissions?.customerAccountConfirm&&['CUSTOMER_RECEIPT','SALES_CN','DEBIT_NOTE'].includes(row.type)&&row.invoiceKind!=='STANDALONE_DN'?'<button data-match-document="'+esc(row.id)+'">Match invoices</button>':'')+'</td></tr>').join('')+(rows.length?'':'<tr><td colspan="10" class="empty-cell">'+(data?'No customer records':'Loading')+'</td></tr>')+'</tbody></table></div></section>';document.querySelector('#refreshDebtors').onclick=request;document.querySelector('#debtorCustomer').onchange=event=>{customer=event.target.value;paint();};document.querySelector('#debtorSearch').onchange=event=>{query=event.target.value;paint();};mountEvidence();app.querySelectorAll('[data-match-document]').forEach(button=>button.onclick=()=>{const key=company+':'+button.dataset.matchDocument;if(attempts.get(key)?.done)attempts.delete(key);openReview(button.dataset.matchDocument);});updateNotice();}

 const label=type=>({CUSTOMER_RECEIPT:'Receipt',SALES_CN:'Credit Note',DEBIT_NOTE:'Debit Note',CHARGE_INV:'Charge Invoice'})[type]||type;
 const money=c=>Number.isSafeInteger(c)?(c/100).toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
 const date=value=>{if(!value||!Number.isFinite(Date.parse(value)))return '—';return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'2-digit',month:'2-digit',year:'2-digit'}).format(new Date(value)).replaceAll('/','-');};
 const proof=()=>data?.customerAccount?.pendingDocuments?.find(row=>row.sourceDocumentId===reviewId)||(()=>{const row=data?.customerAccount?.entries?.find(row=>row.id===reviewId&&['CUSTOMER_RECEIPT','SALES_CN','DEBIT_NOTE'].includes(row.type)&&row.invoiceKind!=='STANDALONE_DN');return row?{...row,matchingOnly:true,sourceDocumentId:row.id,status:'AWAITING_REVIEW',reference:row.number,referenceCurrency:row.currency,referenceAmountCents:row.amountCents}:null;})();
 const parseCents=raw=>{raw=String(raw||'').trim();if(!/^\d{1,10}(\.\d{1,2})?$/.test(raw))return null;const [whole,fraction='']=raw.split('.'),value=Number(whole)*100+Number(fraction.padEnd(2,'0'));return Number.isSafeInteger(value)?value:null;};
 function matchingFields(source,actual){
  const existing=data?.customerAccount?.invoicePayments?.unapplied?.find(row=>row.documentId===source.sourceDocumentId)?.allocations||[],values=actual.allocations||existing;
  return '<details open><summary>Match to invoices'+(source.matchingOnly?'':' (optional)')+'</summary><table><thead><tr><th>Invoice</th><th>Currency</th><th>Current due</th><th>Allocate</th></tr></thead><tbody>'+(data?.customerAccount?.invoicePayments?.invoices||[]).filter(row=>row.customerId===source.customerId).map(row=>'<tr><td>'+esc(row.number)+'</td><td>'+esc(row.currency)+'</td><td>'+money(row.dueCents)+'</td><td><input aria-label="Allocate to '+esc(row.number)+'" name="allocation:'+esc(row.id)+'" inputmode="decimal" value="'+esc(((values.find(x=>x.invoiceId===row.id)?.amountCents||0)/100).toFixed(2))+'"></td></tr>').join('')+'</tbody></table><p class="document-note">Leave unmatched amounts as customer credit. Match only the same company, customer and currency.</p></details>';
 }
 function chargeFields(source,actual){return '<h3>Actual charge lines</h3>'+source.chargeLines.map((row,i)=>'<label class="account-field"><input name="charge-description:'+i+'" aria-label="Charge description '+(i+1)+'" maxlength="200" value="'+esc(actual.chargeLines?.[i]?.description||row.description)+'"><input name="charge-amount:'+i+'" aria-label="Charge amount '+(i+1)+'" inputmode="decimal" value="'+esc(((actual.chargeLines?.[i]?.amountCents||0)/100).toFixed(2))+'"></label>').join('')+(standaloneDebit(source)?'':'<label class="account-field"><span>Posting basis</span><select name="existingDebitNoteId"><option value="">New charge, not previously posted</option>'+(data?.customerAccount?.entries||[]).filter(row=>row.type==='DEBIT_NOTE'&&row.customerId===source.customerId).map(row=>'<option value="'+esc(row.id)+'" '+(actual.existingDebitNoteId===row.id?'selected':'')+'>Already posted: '+esc(row.number)+' · '+esc(row.currency)+' '+money(row.amountCents)+'</option>').join('')+'</select></label>');}
 const standaloneDebit=source=>source?.invoiceKind==='STANDALONE_DN';
 const hasChargeLines=source=>source?.type==='CHARGE_INV'||standaloneDebit(source);
 function extraInputs(values){
  const source=proof(),allocations=[],chargeLines=[];
  for(const [name,value] of values)if(name.startsWith('allocation:')){const amount=parseCents(value);if(amount===null)throw Error('Enter valid invoice allocation amounts.');if(amount)allocations.push({invoiceId:name.slice(11),amountCents:amount});}
  if(hasChargeLines(source))source.chargeLines.forEach((_,i)=>{const amount=parseCents(values.get('charge-amount:'+i));if(amount===null)throw Error('Enter valid actual charge amounts.');chargeLines.push({description:String(values.get('charge-description:'+i)||'').trim(),amountCents:amount});});
  return standaloneDebit(source)?{chargeLines}:source?.type==='CHARGE_INV'?{chargeLines,existingDebitNoteId:String(values.get('existingDebitNoteId')||'')}:{allocations};
 }
 function updateNotice(){if(active){const node=document.querySelector('#debtorError');if(node)node.textContent=notice||'Only Finance-recorded amounts affect this statement. Support amounts are for reference.';}}
 function mountEvidence(){
  const pending=(data?.customerAccount?.pendingDocuments||[]).filter(row=>row.status==='AWAITING_REVIEW'&&(!customer||row.customerId===customer)&&(!query||[row.customerName,row.reference].join(' ').toLowerCase().includes(query.toLowerCase())));
  if(!pending.length)return;
  const rows=pending.map(row=>'<tr><td>'+esc(date(row.uploadedAt))+'</td><td>'+esc(row.customerName)+'</td><td>'+esc(label(row.type))+'</td><td>'+esc(row.reference)+'</td><td class="numeric">'+esc(row.referenceCurrency)+' '+money(row.referenceAmountCents)+'</td><td><a href="https://drive.google.com/file/d/'+encodeURIComponent(row.fileId)+'/view" target="_blank" rel="noopener">View PDF</a></td><td>'+(data.permissions?.customerAccountConfirm?'<button data-review-proof="'+esc(row.sourceDocumentId)+'">'+(attempts.has(company+':'+row.sourceDocumentId)?'Check result':'Review')+'</button>':'Awaiting Finance')+'</td></tr>').join('');
  app.querySelector('.filters').insertAdjacentHTML('afterend','<section class="panel customer-proof-queue" style="margin-bottom:14px"><details open><summary style="padding:10px;cursor:pointer">Pending review <b>'+pending.length+'</b></summary><div class="table-scroll"><table><thead><tr><th>Uploaded</th><th>Customer</th><th>Type</th><th>Reference</th><th class="numeric">Reference amount</th><th>File</th><th></th></tr></thead><tbody>'+rows+'</tbody></table></div></details></section>');
  app.querySelectorAll('[data-review-proof]').forEach(button=>button.onclick=()=>openReview(button.dataset.reviewProof));
 }
 function retainReview(){if(!proofDialog?.open||!reviewId||proofDialog.querySelector('input[name="amount"]').disabled)return;const values=new FormData(proofDialog.querySelector('form'));drafts.set(company+':'+reviewId,{number:String(values.get('number')||''),date:String(values.get('date')||''),currency:String(values.get('currency')||''),amountRaw:String(values.get('amount')||'0.00'),...(()=>{try{return extraInputs(values);}catch{return {};}})()});}
 function closeReview(){retainReview();if(proofDialog){proofDialog.close();proofDialog.remove();proofDialog=null;}reviewId='';}
 function openReview(id){
  if(!data?.permissions?.customerAccountConfirm)return;closeReview();reviewId=id;const source=proof();if(!source||source.status!=='AWAITING_REVIEW')return;
  proofDialog=document.createElement('dialog');proofDialog.className='settlement-dialog';proofDialog.setAttribute('aria-label','Record customer '+label(source.type));
  const attempt=attempts.get(company+':'+id),actual=attempt?.input||drafts.get(company+':'+id)||(source.matchingOnly?{number:source.number,date:source.date,currency:source.currency,amountCents:source.amountCents}:{});
  proofDialog.innerHTML='<div class="dialog-header"><div><strong>'+esc(source.customerName)+'</strong><h2>Record '+esc(label(source.type))+'</h2><p>'+esc(company)+' · '+esc(source.reference)+'</p></div><button data-close-review aria-label="Close">×</button></div><form class="dialog-body" id="customerPostingForm"><p class="document-note">Support reference: <b>'+esc(source.referenceCurrency)+' '+money(source.referenceAmountCents)+'</b> · <a href="https://drive.google.com/file/d/'+encodeURIComponent(source.fileId)+'/view" target="_blank" rel="noopener">View PDF</a><br>Reference only. Enter the actual posting details below.</p><label class="account-field"><span>Document No.</span><input name="number" maxlength="100" required value="'+esc(actual.number??source.reference)+'"></label><label class="account-field"><span>Actual date</span><input name="date" type="date" required value="'+esc(actual.date||'')+'"></label><label class="account-field"><span>Actual currency</span><input name="currency" maxlength="3" pattern="[A-Za-z]{3}" required placeholder="e.g. USD" value="'+esc(actual.currency||(standaloneDebit(source)?source.referenceCurrency:''))+'"></label><label class="account-field"><span>Actual amount</span><input name="amount" inputmode="decimal" pattern="[0-9]{1,10}([.][0-9]{1,2})?" required placeholder="0.00" value="'+esc(actual.amountRaw??(Number.isSafeInteger(actual.amountCents)?(actual.amountCents/100).toFixed(2):'0.00'))+'"></label>'+(hasChargeLines(source)?chargeFields(source,actual):matchingFields(source,actual))+'<p id="customerPostingStatus" role="status"></p></form><footer><button data-close-review>Close</button><button id="checkCustomerPosting">Check result</button><button id="confirmCustomerPosting" class="primary">Confirm</button></footer>';
  if(source.matchingOnly){proofDialog.querySelector('h2').textContent='Match invoices';proofDialog.querySelector('.document-note').textContent='Posted '+source.currency+' '+money(source.amountCents)+'. Matching changes invoice ownership, not the posted receipt amount.';proofDialog.querySelectorAll('[name=number],[name=date],[name=currency],[name=amount]').forEach(input=>input.readOnly=true);}
  if(standaloneDebit(source)){for(const field of ['number','currency'])proofDialog.querySelector('[name='+field+']').readOnly=true;}
  if(hasChargeLines(source)){proofDialog.querySelector('[name=amount]').readOnly=true;proofDialog.addEventListener('input',()=>{try{const fields=extraInputs(new FormData(proofDialog.querySelector('form')));proofDialog.querySelector('[name=amount]').value=(fields.chargeLines.reduce((n,row)=>n+row.amountCents,0)/100).toFixed(2);}catch{}});}
  proofDialog.addEventListener('input',retainReview);proofDialog.addEventListener('focusout',event=>{const input=event.target;if(!(input.name==='amount'||input.name.startsWith('allocation:')||input.name.startsWith('charge-amount:'))||input.disabled)return;const raw=input.value.trim();if(!raw)input.value='0.00';else if(/^\d{1,10}(\.\d{1,2})?$/.test(raw))input.value=Number(raw).toFixed(2);retainReview();});document.body.append(proofDialog);proofDialog.querySelectorAll('[data-close-review]').forEach(button=>button.onclick=closeReview);proofDialog.querySelector('#checkCustomerPosting').onclick=request;proofDialog.querySelector('#confirmCustomerPosting').onclick=confirmReview;proofDialog.querySelector('form').onsubmit=event=>{event.preventDefault();confirmReview();};proofDialog.showModal();reviewState();
 }
 function reviewState(){
  if(!proofDialog?.open)return;const row=proof(),attempt=attempts.get(company+':'+reviewId),done=row?.status==='RECORDED'||attempt?.done,locked=!!attempt&&!attempt.rejected;
  proofDialog.querySelectorAll('input,select').forEach(input=>input.disabled=locked||done);
  const button=proofDialog.querySelector('#confirmCustomerPosting'),check=proofDialog.querySelector('#checkCustomerPosting');
  const focusClose=!!done&&[button,check].includes(document.activeElement);
  button.hidden=!!done;
  button.disabled=!!done||!!attempt?.sending||!!attempt?.checking||!row||requestId!=='';
  button.textContent=attempt?.sending||attempt?.checking?'Confirming…':attempt?.rejected?'Review again':attempt?'Retry confirmation':'Confirm';
  check.hidden=!!done||!attempt||!!attempt.checking;
  proofDialog.querySelector('#customerPostingStatus').textContent=done?(row?.status==='RECORDED'?'Recorded: '+row.postedCurrency+' '+money(row.postedAmountCents)+' · '+date(row.postedDate):attempt.error):(attempt?.error||'This records the customer account; it does not transfer money.');
  if(focusClose)proofDialog.querySelector('footer [data-close-review]')?.focus();
 }
 function confirmReview(){
  const source=proof();if(!source||source.status!=='AWAITING_REVIEW'||!data?.permissions?.customerAccountConfirm||requestId)return;
  const key=company+':'+reviewId;let attempt=attempts.get(key);if(attempt?.sending||attempt?.checking||attempt?.done)return;
  if(attempt?.rejected){attempts.delete(key);openReview(reviewId);return;}
  if(!attempt){const form=proofDialog.querySelector('form');if(!form.reportValidity())return;const values=new FormData(form),raw=String(values.get('amount')||'').trim();const parts=raw.split('.'),cents=/^\d{1,10}(\.\d{1,2})?$/.test(raw)?Number(parts[0])*100+Number((parts[1]||'').padEnd(2,'0')):0;if(!Number.isSafeInteger(cents)||cents<=0){proofDialog.querySelector('#customerPostingStatus').textContent='Enter a positive actual amount.';return;}
   let extra;try{extra=extraInputs(values);}catch(error){proofDialog.querySelector('#customerPostingStatus').textContent=error.message;return;}
   if(extra.allocations?.some(row=>data.customerAccount.invoicePayments.invoices.find(i=>i.id===row.invoiceId)?.currency!==String(values.get('currency')||'').trim().toUpperCase())){proofDialog.querySelector('#customerPostingStatus').textContent='Invoice allocations must use the actual currency.';return;}
   attempt={company,requestId:crypto.randomUUID(),input:source.matchingOnly?{action:'ALLOCATE_DOCUMENT',documentId:source.sourceDocumentId,customerId:source.customerId,version:data.accountVersion,allocations:extra.allocations}:{action:'CONFIRM_DOCUMENT',sourceDocumentId:source.sourceDocumentId,customerId:source.customerId,version:data.accountVersion,number:String(values.get('number')||'').trim(),date:String(values.get('date')||''),currency:String(values.get('currency')||'').trim().toUpperCase(),amountCents:cents,...extra}};attempts.set(key,attempt);
  }
  attempt.checks=0;attempt.sending=true;attempt.error='Confirming. You can close this window and continue other work.';reviewState();parent.postMessage({type:'ACCOUNT_CUSTOMER_CONFIRM_REQUEST',company:attempt.company,requestId:attempt.requestId,input:attempt.input},'*');
  attempt.timer=setTimeout(()=>{
   if(!attempt.sending)return;
   attempt.sending=false;attempt.checking=true;checkPosting(attempt);
  },20000);
 }

 window.accountCustomerDebtors={
  retain(context){if(active&&company===context.company&&context.view!=='debtor')pageTop=scrollY;},
  render(context){
   if(company!==context.company){closeReview();clearTimeout(readTimer);company=context.company;data=null;requestId='';query='';customer='';notice='';pageTop=0;}
   active=context.view==='debtor';
   if(!active){closeReview();return false;}
   const cached=window.financeCustomerLedger?.get(company);
   if(cached?.data)data=cached.data;
   paint();
   if(scrollY!==pageTop)window.scrollTo(0,pageTop);
   if(!requestId&&(!data||cached&&cached.at+30000<=Date.now()))request();
   resumePostings();return true;
  }
 };
 window.addEventListener('message',event=>{
  const m=event.data||{};if(event.source!==parent)return;
  if(m.type==='ACCOUNT_CUSTOMER_CONFIRM_RESULT'){
   const pending=[...attempts.values()].find(row=>row.company===m.company&&row.requestId===m.requestId);if(!pending)return;
   pending.sending=false;clearTimeout(pending.timer);pending.error=m.result?.error||m.error||'Result not confirmed. Check the result or retry the same confirmation.';
   if(m.ok&&m.result?.ok){pending.done=true;pending.error='Recorded. Updating the statement…';window.financeCustomerLedger?.invalidate(m.company);}
   else if(m.result?.rejected){pending.rejected=true;}
   else {pending.checking=true;checkPosting(pending);return;}
   pending.checking=false;clearTimeout(pending.checkTimer);
   if(m.company===company){notice=pending.error;if(proofDialog?.open&&reviewId===pending.input.sourceDocumentId)reviewState();updateNotice();request();}return;
  }
  if(m.type!=='ACCOUNT_CUSTOMER_LEDGER_RESULT'||m.company!==company||m.requestId!==requestId)return;
  if(m.ok&&!m.result?.verifiedLedger)window.financeCustomerLedger?.save(m.result);
  clearTimeout(readTimer);requestId='';if(m.ok){data=m.result;notice='';for(const row of data?.customerAccount?.pendingDocuments||[]){const attempt=attempts.get(company+':'+row.sourceDocumentId);if(attempt&&row.status==='RECORDED'){attempt.done=true;attempt.sending=false;attempt.checking=false;clearTimeout(attempt.timer);clearTimeout(attempt.checkTimer);attempt.error='Recorded by Finance. Review the posted entry in the statement.';}}for(const attempt of attempts.values()){if(attempt.company!==company||attempt.input.action!=='ALLOCATE_DOCUMENT')continue;const row=data?.customerAccount?.invoicePayments?.unapplied?.find(row=>row.documentId===attempt.input.documentId);if(row?.matchingRequestId===attempt.requestId){attempt.done=true;attempt.sending=false;attempt.checking=false;clearTimeout(attempt.timer);clearTimeout(attempt.checkTimer);attempt.error='Invoice matching confirmed.';}}paint();reviewState();}
  else{notice=m.error||'Customer invoices could not be loaded';updateNotice();reviewState();}
 });
})();
