/* The workrooms supply their existing permission-checked controls. */
(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
  const tz = 'Asia/Kuala_Lumpur';
  const stamps = new Intl.DateTimeFormat('en-GB', {timeZone:tz,day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const dates = new Intl.DateTimeFormat('en-GB', {timeZone:'UTC',day:'numeric',month:'short',year:'numeric'});
  const money = cents => Number.isSafeInteger(cents) ? 'MYR ' + (cents / 100).toLocaleString('en-MY', {minimumFractionDigits:2,maximumFractionDigits:2}) : '';
  const docNames = {PO:'Purchase Order', PI:'Proforma', SO:'Sales Order', INV:'Final Invoice', DO:'Delivery Order', GRN:'GRN', CN:'Credit Note', REBATE:'Rebate'};
  const stepNames = {...docNames, PO:'P.O.', INV:'Final Inv.', DO:'DO', CN:'CN', PAYMENT:'Paid', REFUND:'Refund', AUDIT:'Audit'};
  const paths = {
    PO:'M5 5h14v16H5zM9 3v4m6-4v4M8 11h8m-8 4h8m-8 3h4',
    PAYMENT:'M3 6h18v12H3zM3 10h18m-15 5h5',
    REFUND:'M3 9h10a5 5 0 0 1 0 10H9M3 9l5-5M3 9l5 5',
    DO:'M2 6h12v10H2zM14 10h5l3 3v3h-3m-5 0h-3M10 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0m9 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    GRN:'M4 6h16v14H4zM4 10h16m-8-4v8m-4 2h3',
    AUDIT:'M5 3h14v18H5zM8 8h8m-8 6 3 3 5-5',
    CLOCK:'M12 21a9 9 0 1 0 0-18 9 9 0 1 0 0 18m0-14v5l4 2',
    ALERT:'M12 21a9 9 0 1 0 0-18 9 9 0 1 0 0 18m0-14v6m0 3v.3',
    DONE:'m5 12 5 5L20 7'
  };
  const icon = type => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="'+
    (paths[type] || 'M5 3h14v18H5zM8 7h8m-8 4h8m-8 4h5')+'"/></svg>';
  const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
  function formatStamp(value) {
    if (!validDate(value)) return '';
    const fields = Object.fromEntries(stamps.formatToParts(new Date(value)).map(({type,value}) => [type,value]));
    return fields.day+'-'+fields.month+'-'+fields.year+' '+fields.hour+':'+fields.minute;
  }
  const dayLabel = value => validDate(value) ? dates.format(new Date(value)) : '';
  const currentFiles = row => (row.documents || []).filter(file => file.linked === true && file.fileId &&
    !file.superseded && !file.deletion && !file.invalidated && (!file.contentVersion || file.contentVersion === row.contentVersion));
  const validProofs = payment => (payment.proofs || [payment.proof]).filter(file => file?.linked === true && file.fileId &&
    !(payment.deletedProofs || []).some(removed => removed.fileId === file.fileId));

  function paymentRequest(row) {
    const submission = row.procurementHandoff?.submission;
    const request = submission?.paymentRequest;
    if (!request) return null;
    const basis = request.documents?.find(doc => doc.fileId === request.basisFileId);
    const referenced = (row.documents || []).find(doc => doc.fileId === request.basisFileId && basis?.sha256 && doc.sha256 === basis.sha256);
    const file = basis || referenced;
    const date = basis?.date || referenced?.date;
    let due = '';
    if (validDate(date) && Number.isSafeInteger(request.termDays)) {
      const deadline = new Date(date.slice(0,10)+'T00:00:00Z');
      deadline.setUTCDate(deadline.getUTCDate()+request.termDays);
      if (Number.isFinite(deadline.getTime())) due = deadline.toISOString().slice(0,10);
    }
    return {submission, request, file, due};
  }

  function difference(row) {
    const docs = row.docsWorkflow || {};
    if (!Number.isSafeInteger(docs.overpaymentCents) || docs.overpaymentCents <= 0) return null;
    const receipts = (row.quantityCases || []).filter(item => item.kind === 'RECEIPT' && item.status !== 'RESOLVED' && item.quantity > 0);
    if (receipts.some(item => item.decision?.supplierDeliveryDecision === 'WAIT')) return {waiting:true};
    const waitingDecision = receipts.some(item => !item.decision?.supplierDeliveryDecision);
    return {waitingDecision, uncovered:Number.isSafeInteger(docs.creditCoverage) ? Math.max(0,docs.overpaymentCents-docs.creditCoverage) : null};
  }

  function requestBalance(row, request) {
    if (Number.isSafeInteger(row.paymentHandoff?.instalmentBalanceCents)) return Math.max(0,row.paymentHandoff.instalmentBalanceCents);
    const paid = row.finance?.paidCents, credits = row.finance?.creditAppliedCents ?? 0;
    if (![paid,credits,request.paidCents,request.requestedCents].every(Number.isSafeInteger)) return null;
    return Math.max(0,request.requestedCents-Math.max(0,paid-request.paidCents)-Math.max(0,credits-(request.creditAppliedCents||0)));
  }

  function shortReceiptStatus(row, finance) {
    const cases = (row.quantityCases || []).filter(item => item.kind === 'RECEIPT' && item.status !== 'RESOLVED' && item.quantity > 0);
    const claims = row.finance?.quantityClaims || [];
    const pending = cases.filter(item => !claims.some(claim => claim.caseId === item.id && claim.signature === item.signature));
    const describe = items => items.length === 1 ? items[0].quantity+' CTN short' : items.length ? items.length+' short receipt lines' : '';
    const needsDecision = pending.filter(item => item.decision?.supplierDeliveryDecision !== 'WAIT' && (!item.decision || item.decision.supplierDecision === 'PENDING'));
    if (needsDecision.length) {
      return {tone:finance?'red':'orange',label:'Short receipt · Confirm supplier delivery',owner:'Purchase',action:finance?'shortAudit':'receipt',detail:describe(needsDecision)};
    }
    const cnRequired = pending.filter(item => item.decision?.supplierDecision === 'CN_PROMISED');
    const missingCn = cnRequired.filter(item => row.cnRequirements?.find(requirement => requirement.caseId === item.id)?.pending !== false);
    if (missingCn.length) return {tone:'red',label:'Short receipt · Supplier CN needed',owner:'Purchase',action:finance?'shortAudit':'credit',detail:describe(missingCn)};
    if (cnRequired.length) return {tone:finance?'red':'blue',label:'Short receipt · Match supplier CN',owner:'Finance',action:finance?'shortAudit':'credit',detail:describe(cnRequired)};
    const followUp = pending.filter(item => item.decision?.supplierDeliveryDecision === 'WAIT' || item.decision?.supplierDecision === 'REPLENISH');
    const unresolved = pending.filter(item => !followUp.includes(item));
    if (unresolved.length) {
      return {tone:finance?'red':'blue',label:'Short receipt · Review supplier response',owner:'Finance',action:finance?'shortAudit':'receipt',detail:describe(unresolved)};
    }
    if (followUp.length) return {tone:'blue',label:'Awaiting remaining delivery',owner:'Warehouse',action:'receipt',detail:describe(followUp)};
    return null;
  }

  function taskStatus(row, role, fallback, today) {
    const finance = role === 'ACCOUNT';
    const account = row.supplierAccount || {};
    const flow = row.docsWorkflow || {};
    const diff = difference(row);
    const ownership = row.procurementHandoff || {};
    const state = (tone,label,owner,action='',detail='') => ({tone,label,owner,action,detail});
    if (account.reviewRequired) return state('red','Audit review required','Finance','audit');
    if (row.state === 'HISTORY') return state('green','Archived','Audit complete','audit');
    if (account.closed) return state('blue','Awaiting sales invoice','Audit complete','audit');
    if (row.cancelled) return state('blue','Cancelled','');
    if (ownership.stage === 'UNKNOWN' || ownership.stage === 'PROCESSING') {
      return state(ownership.stage === 'UNKNOWN' ? 'red' : 'blue', ownership.stage === 'UNKNOWN' ? 'Resolve payment result' : 'Payment processing','Finance','review');
    }
    if (row.documentWorkflowV2) {
      const shortage = shortReceiptStatus(row, finance);
      if (shortage && shortage.action !== 'credit') return shortage;
      if (flow.invoiceDifference===null&&flow.invoiceDeclaredDifference)
        return state('red','Invoice difference · verify amount','Finance',finance?'amounts':'docs',money(Math.abs(flow.invoiceDeclaredDifference)));
      if (flow.quantityMismatch) return state('red','Invoice quantity does not match GRN','Purchase',finance?'amounts':'docs');
      if (flow.invoiceDifference > 0) {
        const remaining = Math.max(0,flow.invoiceDifference-(flow.uploadedCreditCents||0));
        return remaining
          ? state('red','Supplier CN outstanding','Purchase',finance?'cn':'credit',money(remaining))
          : state(finance?'orange':'blue','Awaiting Finance confirmation','Finance',finance?'amounts':'',money(flow.invoiceDifference));
      }
      if (flow.invoiceDifference < 0) return state('red','Invoice amount does not match GRN','Finance',finance?'amounts':'docs',money(-flow.invoiceDifference));
      if (flow.recoveryCents > 0) return state('red','Refund outstanding',finance?'Finance':'Purchase',finance?'refund':'credit',money(flow.recoveryCents));
      if (shortage) return shortage;
      const basis=row.paymentHandoff?.financeBasis;
      if(basis&&ownership.stage==='RETURNED')return state(finance?'orange':'blue','Finance review required','Finance',finance?'review':'');
      if (basis&&ownership.submitted&&!row.cancelled&&!row.documentIssues?.some(issue=>issue.status!=='RESOLVED')) {
        if (ownership.stage==='SUBMITTED') return state(finance?'orange':'blue','Awaiting Finance','Finance','review',money(basis.amount??ownership.submission.paymentRequest.requestedCents));
        if (ownership.stage==='OWNED') {
          const paid=row.finance?.paidCents>0;
          const files=currentFiles(row);
          if (paid&&!files.some(file=>file.type==='INV')) return state(finance?'blue':'orange','Final Invoice required','Purchase',finance?'':'docs');
          if (paid&&!flow.current&&basis.amount!==0) return state(finance?'blue':'orange','Current GRN required','Purchase',finance?'':'receipt');
          if (basis.blocker==='Verify Final Invoice and CN amounts') return state(finance?'orange':'blue',basis.blocker,'Finance',finance?'amounts':'');
          if (basis.amount>0) {
            const due=basis.dueDate;
            const label=due&&due<today?'Payment overdue':due&&due>today?'Due '+dayLabel(due):basis.final?'Balance ready for review':'Review payment';
            return state(finance?(due&&due<today?'red':due&&due>today?'blue':'orange'):'blue',
              finance?label:'Awaiting Finance','Finance','review',money(basis.amount));
          }
          if (basis.blocker) return state(finance?'orange':'blue',basis.blocker,'Finance',finance?'amounts':'');
          if (account.canClose) return state(finance?'orange':'blue','Awaiting Finance audit','Finance','audit');
        }
      }
    }
    if (flow.discrepancy) return state('red','GRN and Purchase Invoice differ','Finance','invoice');
    if (row.documentIssues?.some(issue => issue.status !== 'RESOLVED') ||
        ownership.stage === 'RETURNED' || ownership.stage === 'RETURN_REQUESTED' ||
        (ownership.editable && ownership.stale) || row.paymentHandoff?.reviewStale) {
      return state('red','Check supplier documents',finance ? 'Finance' : 'Purchase','docs');
    }
    const shortage = shortReceiptStatus(row, finance);
    if (shortage && shortage.action !== 'credit') return shortage;
    if (diff?.waiting) return state('blue','Awaiting remaining delivery','Warehouse','receipt');
    if (diff?.waitingDecision) return state('orange','Review short receipt','Purchase','receipt');
    if (diff?.uncovered > 0) return state('red',finance ? 'Credit note needed' : 'Follow up for supplier CN','Purchase follows up',finance ? 'cn' : '',money(diff.uncovered));
    if (diff?.uncovered === null) return state('red','Review overpayment','Finance','audit');
    if (diff?.uncovered === 0 && !flow.overpaymentResolved) return state(finance ? 'orange' : 'blue',finance ? 'Review supplier credit' : 'Awaiting Finance audit','Finance',finance?'creditReview':'audit');
    if (shortage) return shortage;
    if (account.canClose) return state(finance ? 'orange' : 'blue',finance ? 'Audit pending' : 'Awaiting Finance audit','Finance','audit');
    const activeRequest = paymentRequest(row);
    const requestStage = ['SUBMITTED','OWNED','REVIEWING'].includes(ownership.stage);
    const remaining = activeRequest ? requestBalance(row,activeRequest.request) : null;
    const settled = remaining === 0 || row.paymentCompleted || flow.reconciled || row.paymentHandoff?.status === 'PAID';
    if (activeRequest && requestStage && !settled) {
      const due = activeRequest.due;
      const dateText = due ? (due < today ? 'Overdue · ' : due === today ? 'Due today · ' : 'Due ') + dayLabel(due) : 'Confirm due date';
      return state(finance ? due && due < today ? 'red' : 'orange' : 'blue',
        finance ? dateText : 'Awaiting Finance','Finance','review',money(remaining));
    }
    if (finance) {
      if (row.finance?.paidCents > 0 && flow.current === false) return state('blue','Waiting for GRN','Support','receipt');
      if (row.finance?.paidCents > 0 && !currentFiles(row).some(file => file.type === 'INV')) return state('blue','Awaiting Final Invoice','Purchase','docs');
      if(row.financialRisk){
        const blocker=account.blockers?.[0];
        return state('red',blocker||'Review settlement','Finance','audit');
      }
      return state('blue','Check documents','Finance','audit');
    }
    return state(fallback.tone,fallback.label,fallback.tone === 'orange' ? 'Purchase' : '',fallback.open);
  }

  function entries(row) {
    const docs = currentFiles(row);
    const list = docs.filter(file => docNames[file.type]).map(file => ({
      type:file.type, label:docNames[file.type], number:file.number, file,
      cents:file.declaredCents, by:file.uploadedBy, at:file.uploadedAt || file.date,
      verb:file.type === 'PO' && file.systemIssued === true ? 'Issued' : 'Uploaded'
    }));
    if (!list.some(item => item.type === 'PO') && row.number) {
      list.push({type:'PO',label:'Purchase Order',number:row.number,by:row.createdBy,at:row.createdAt,
        verb:'Created',detail:'No current PDF',unavailable:true});
    }
    const submission = paymentRequest(row);
    if (submission) {
      const {request,file} = submission;
      list.push({type:'REQUEST',label:'Payment request',detail:file ? (docNames[file.type] || 'Supplier document')+' '+(file.number || '') : 'Basis to verify',
        cents:request.requestedCents,by:submission.submission.by,at:submission.submission.at,verb:'Requested'});
    }
    for (const payment of row.finance?.payments || []) {
      if (payment.confirmed !== true) continue;
      const currentSubmission = row.procurementHandoff?.submission;
      const version = payment.procurementInstruction?.version;
      const origin = version && [currentSubmission,row.procurementHandoff?.previousSubmission].find(saved => saved?.version === version);
      const basis = payment.procurementInstruction?.basis?.documents?.[0] ||
        origin?.paymentRequest?.documents?.find(file => file.fileId === origin.paymentRequest.basisFileId);
      list.push({type:row.documentWorkflowV2&&payment.direction==='REFUND'?'REFUND':'PAYMENT',label:payment.direction === 'REFUND' ? 'Refund' : 'Payment',number:payment.reference,payment,
        cents:payment.cents,by:payment.by,at:payment.at || payment.date,verb:'Recorded',
        detail:basis ? 'Against '+(docNames[basis.type] || 'supplier document')+' '+(basis.number || '') :
          payment.direction === 'REFUND' ? '' : 'Basis to verify'});
    }
    const audit = row.supplierAccount?.closure;
    if(row.documentWorkflowV2){
      const eventNames={ACCOUNT_AMOUNTS:'Invoice and CN amounts verified',ACCOUNT_PAYMENT_REVIEW:'Payment reviewed',
        ACCOUNT_TAKE_OWNERSHIP:'Finance accepted request',ACCOUNT_PAYMENT_RESOLVED:'Bank result reconciled',
        ACCOUNT_REOPEN_ACCOUNT:'Audit reopened',ACCOUNT_DOCUMENT_ISSUE_REPORT:'Document issue reported',
        ACCOUNT_DOCUMENT_ISSUE_REVIEW:'Document correction reviewed',PAYMENT_TERM_CHANGED:'Payment terms updated'};
      for(const event of row.history||[]){
        if(event.action==='SUPPLIER_DOCUMENT_UPDATED'){
          const before=event.changes?.before,after=event.changes?.after;
          if(after)list.push({type:after.type,label:(docNames[after.type]||'Document')+' updated',number:after.number,
            cents:after.declaredCents,by:event.actor,at:event.time,verb:'Updated',
            detail:[money(before?.declaredCents),money(after.declaredCents)].filter(Boolean).join(' → '),warning:true});
        } else if(eventNames[event.action]&&event.action!=='ACCOUNT_REOPEN_ACCOUNT'){
          list.push({type:'EDIT',label:eventNames[event.action],cents:event.changes?.after?.requestedCents,
            by:event.actor,at:event.time,verb:'Recorded',warning:event.action==='ACCOUNT_DOCUMENT_ISSUE_REPORT'});
        }
      }
    }
    if (audit?.at) list.push({type:'AUDIT',label:audit.enabled ? 'Audit complete' : 'Audit reopened',by:audit.by,at:audit.at,verb:audit.enabled?'Audited':'Reopened',
      detail:audit.snapshot?.supplierCreditCents > 0 ? 'Supplier credit · '+money(audit.snapshot.supplierCreditCents) : ''});
    return list.sort((a,b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
  }


  const mobileStepNames = {...stepNames, REQUEST:'Requested'};
  const mobileDate = new Intl.DateTimeFormat('en-GB',{timeZone:tz,day:'numeric',month:'short'});
  const mobileTime = new Intl.DateTimeFormat('en-GB',{timeZone:tz,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function moreSteps(row,steps) {
    if(!row.documentWorkflowV2)return;
    const flow=row.docsWorkflow||{},paid=row.finance?.paidCents>0;
    if(paid)for(const type of ['INV','GRN'])if(!steps.has(type))steps.set(type,{pending:true});
    if(flow.recoveryCents>0&&!steps.has('REFUND'))steps.set('REFUND',{pending:true});
    if(flow.invoiceDifference>0&&!steps.has('CN'))steps.set('CN',{pending:true});
  }
  function stepTone(row,type,entry){
    if(!row.documentWorkflowV2)return '';
    const flow=row.docsWorkflow||{};
    if(type==='REFUND'&&flow.recoveryCents>0||['INV','GRN'].includes(type)&&(flow.discrepancy||flow.invoiceDifference===null&&flow.invoiceDeclaredDifference)&&!entry.pending)return ' step-red';
    if(entry.pending)return ' step-orange';
    if(type==='INV'&&!flow.pi||type==='GRN'&&!flow.current||type==='CN'&&flow.uploadedCreditCents>0||
      type==='PAYMENT'&&row.paymentCompleted!==true)return ' step-blue';
    return ' step-green';
  }

  function renderMobile(row, {role,status,customers,control,action,orderLink,searchKey,hidden=false,extraRecords=''}) {
    const history = entries(row);
    const request = paymentRequest(row);
    const balance = request ? requestBalance(row,request.request) : null;
    const shortage = shortReceiptStatus(row,role==='ACCOUNT');
    const steps = new Map();
    for (const entry of history) {
      if (!mobileStepNames[entry.type] || entry.unavailable || !row.documentWorkflowV2&&entry.payment?.direction==='REFUND') continue;
      if (!steps.has(entry.type)) steps.set(entry.type,entry);
    }
    moreSteps(row,steps);
    const ordered=[...steps].sort(([a],[b])=>a==='PO'||b==='AUDIT'?-1:b==='PO'||a==='AUDIT'?1:0);
    const attention=ordered.filter(([type,entry])=>['INV','GRN','CN','REFUND'].includes(type)&&[' step-red',' step-orange'].includes(stepTone(row,type,entry)));
    const progress = (ordered.length>4&&attention.length?[...attention,...ordered.filter(entry=>!attention.includes(entry))]:ordered).map(([type,entry])=>{
      const partialReceipt = type==='GRN' && Boolean(shortage);
      const label = partialReceipt?'Partial GRN':type==='PAYMENT'&&balance>0?'Part paid':mobileStepNames[type];
      const tone = partialReceipt?' problem':type==='REQUEST'&&balance>0?' pending':'';
      const attr=entry.pending?'data-po-pending-step':'data-po-lane-jump';
      const target=entry.pending?' data-po-step-order="'+esc(row.id)+'" data-po-step-role="'+esc(role)+'"':'';
      return '<button type="button" class="po-mobile-step'+tone+stepTone(row,type,entry)+'" '+attr+'="'+esc(type)+'"'+target+' aria-label="'+esc(entry.pending?'Open '+label:'Show '+label+' in history')+'">'+
        '<span class="po-mobile-icon">'+icon(type==='REQUEST'?'CLOCK':type)+'</span><span>'+esc(label)+'</span></button>';
    });
    const more=progress.length>4?progress.slice(3):[];
    const due = role==='ACCOUNT' && status.action==='review' && request && balance>0
      ? '<div class="po-mobile-due"><div><small>'+esc(request.due?'Due '+mobileDate.format(new Date(request.due+'T12:00:00Z')):'Due date to verify')+
        '</small><strong>'+esc(money(balance))+'</strong></div><div><small>Payment basis</small><b>'+esc(request.file?
          [docNames[request.file.type]||'Supplier document',request.file.number].filter(Boolean).join(' '):'Verify supplier document')+'</b></div></div>':'';
    const terms=row.termDays===0?'Prepayment':row.termDays>0?'Net '+row.termDays:'';
    const record=(entry,proof=false)=>{
      const at=validDate(entry.at)?mobileDate.format(new Date(entry.at))+' '+mobileTime.format(new Date(entry.at)):'';
      const actor=entry.by && entry.type==='PO' ? entry.verb+' by '+entry.by : entry.by;
      const stamp=[actor,at].filter(Boolean).join(' · ');
      const links=entry.payment?validProofs(entry.payment).map((file,i,all)=>window.privatePurchasePdf?.control(row,file,entry.payment.id,
        (entry.payment.direction==='REFUND'?'Refund proof':'Proof')+(all.length>1?' '+(i+1):''))||'').join(''):
        entry.type==='EDIT'?'':control(entry,esc(entry.type==='REQUEST'?'View request':entry.type==='AUDIT'?'View audit':'View '+(mobileStepNames[entry.type]||entry.label)));
      const ref=[entry.label,entry.number].filter(Boolean).join(' ');
      return '<div class="po-lane-record po-mobile-record'+(proof?' proof':'')+(entry.warning?' po-lane-warning':'')+'" data-po-lane-record="'+esc(entry.type)+'"><div><strong>'+
        esc(proof?(entry.payment.direction==='REFUND'?'Refund · ':'')+(money(entry.cents)||ref):ref)+'</strong>'+
        (stamp?'<small>'+esc(stamp)+'</small>':'')+(!proof&&entry.detail?'<small>'+esc(entry.detail)+'</small>':'')+'</div>'+
        (!proof&&money(entry.cents)?'<b>'+esc(money(entry.cents))+'</b>':'')+'<span class="po-lane-files">'+links+'</span></div>';
    };
    const preview=row.documentWorkflowV2?history.slice(-3).reverse():[];
    const proofs=row.documentWorkflowV2?[]:history.filter(entry=>entry.payment&&validProofs(entry.payment).length);
    const rest=row.documentWorkflowV2?history.filter(entry=>!preview.includes(entry)).reverse():history.filter(entry=>!proofs.includes(entry));
    const paymentDetail = role==='PURCHASE' && status.label==='Awaiting Finance' && request?.file
      ? [[docNames[request.file.type],request.file.number].filter(Boolean).join(' '),status.detail].filter(Boolean).join(' · ')
      : [status.owner,status.detail].filter(Boolean).join(' · ');
    const signal=icon(status.tone==='red'||shortage&&status.label.startsWith('Short receipt')?'ALERT':status.tone==='green'?'DONE':'CLOCK');
    return '<article class="po-lane po-mobile-card '+esc(status.tone)+'"'+(searchKey===undefined?'':' data-mobile-po-search="'+esc(searchKey)+'"')+(hidden?' hidden':'')+'>'+
      '<div class="po-mobile-task"><div class="po-mobile-identity">'+orderLink+'<strong>'+esc(row.supplierName||row.supplierShortName||'—')+'</strong>'+
      '<div class="po-mobile-context">'+customers+(terms?'<span>'+(customers?' · ':'')+esc(terms)+'</span>':'')+'</div></div>'+due+
      (progress.length?'<div class="po-mobile-progress" aria-label="Order progress">'+
        (more.length?progress.slice(0,3).join('')+'<button type="button" class="po-mobile-step more" data-po-mobile-more aria-expanded="false" aria-label="Show '+more.length+' more steps">'+
          '<span class="po-mobile-icon">+'+more.length+'</span><span>More</span></button>':progress.join(''))+'</div>':'')+
      (more.length?'<div class="po-mobile-progress po-mobile-extra-steps" hidden>'+more.join('')+'</div>':'')+
      '<div class="po-mobile-next">'+signal+'<div><strong>'+esc(status.label)+'</strong>'+
      (paymentDetail?'<small>'+esc(paymentDetail)+'</small>':'')+'</div>'+action+'</div></div>'+
      (proofs.length||rest.length||preview.length||extraRecords?'<div class="po-mobile-history">'+preview.map(entry=>record(entry)).join('')+proofs.map(entry=>record(entry,true)).join('')+(row.documentWorkflowV2?'':extraRecords)+
        (rest.length?'<details class="po-lane-history"><summary>History <small>'+history.length+'</small></summary>'+rest.map(entry=>record(entry)).join('')+'</details>':'')+'</div>':'')+
      '</article>';
  }

  document.addEventListener('click', event => {
    const pending=event.target.closest('[data-po-pending-step]');
    if(pending){
      const card=pending.closest('.po-lane');
      const type=pending.dataset.poPendingStep;
      if(pending.dataset.poStepRole==='PURCHASE'&&['INV','GRN'].includes(type)){
        document.dispatchEvent(new CustomEvent('purchase-open-document-step',{detail:{id:pending.dataset.poStepOrder,type}}));
      }else card.querySelector('.po-lane-action')?.click();
      return;
    }
    const more=event.target.closest('[data-po-mobile-more]');
    if(more){
      const extra=more.closest('.po-mobile-card').querySelector('.po-mobile-extra-steps');
      extra.hidden=!extra.hidden;
      more.setAttribute('aria-expanded',String(!extra.hidden));
      return;
    }
    if(event.target.closest('button,a,input,select,textarea,summary'))return;
    const task=event.target.closest('.po-mobile-task');
    task?.querySelector('[data-po-mobile-default], .po-lane-order')?.click();
  });

  function render(row, {role, status, customers, control, action, orderLink, searchKey, hidden=false, headingExtra=''}) {
    const list = entries(row);
    const docs = new Map();
    for (const entry of list) {
      if (!stepNames[entry.type] || entry.unavailable || entry.type === 'PAYMENT' && entry.payment.direction === 'REFUND') continue;
      if (!docs.has(entry.type)) docs.set(entry.type,entry);
    }
    moreSteps(row,docs);
    if (status.action === 'audit' && /audit/i.test(status.label) && !docs.has('AUDIT')) docs.set('AUDIT',{type:'AUDIT',pending:true});
    const stepOrder = [...docs].sort(([a],[b]) => a === 'PO' || b === 'AUDIT' ? -1 : b === 'PO' || a === 'AUDIT' ? 1 : 0);
    const trail = stepOrder.map(([type, entry]) => {
      const request = paymentRequest(row);
      const paidPartial = type === 'PAYMENT' && request && requestBalance(row,request.request) > 0;
      if (type === 'AUDIT' && (row.supplierAccount?.reviewRequired || row.supplierAccount?.closure?.enabled === false)) entry = {...entry,pending:true};
      const label = paidPartial ? 'Part paid' : stepNames[type];
      const mark = '<span class="po-lane-mark">'+icon(type)+'</span><span>'+esc(label)+'</span>';
      const step = list.some(item=>item.type===type)
        ? '<button type="button" data-po-lane-jump="'+esc(type)+'" title="Show '+esc(label)+' in history">'+mark+'</button>'
        : entry.pending&&type!=='AUDIT'?'<button type="button" data-po-pending-step="'+esc(type)+'" data-po-step-order="'+esc(row.id)+'" data-po-step-role="'+esc(role)+'">'+mark+'</button>':mark;
      return '<span class="po-lane-step'+(entry.pending || paidPartial ? ' pending' : '')+stepTone(row,type,entry)+'">'+step+'</span>';
    }).join('');
    const renderRecord = entry => {
      const stamp = formatStamp(entry.at) || dayLabel(entry.at);
      const when = [entry.by ? entry.verb+' by '+entry.by : '',stamp].filter(Boolean).join(' ');
      const link = entry.payment ? validProofs(entry.payment).map((file,i,all) =>
        window.privatePurchasePdf?.control(row,file,entry.payment.id,(entry.payment.direction === 'REFUND' ? 'Download refund proof' : 'Download proof')+(all.length>1?' '+(i+1):'')) || '').join('') :
        entry.type==='EDIT'?'':control(entry,esc(entry.type === 'REQUEST' ? 'View request' : entry.type === 'AUDIT' ? 'View audit' : 'View '+(stepNames[entry.type] || entry.label)));
      return '<div class="po-lane-record'+(entry.warning?' po-lane-warning':'')+'" data-po-lane-record="'+esc(entry.type)+'"><strong>'+esc([entry.label,entry.number].filter(Boolean).join(' '))+'</strong><span>'+esc(when)+'</span><span>'+
        esc(entry.detail)+'</span><b>'+esc(money(entry.cents))+'</b><span class="po-lane-files">'+link+'</span></div>';
    };
    const visible = row.documentWorkflowV2 ? list.slice(-3).reverse() : list.filter(({type}) => type === 'PAYMENT' || type === 'AUDIT' ||
      (status.tone === 'red' ? ['INV','GRN','CN'].includes(type) : ['CN','REQUEST'].includes(type)));
    if (!visible.length && list.length) visible.push(list.at(-1));
    const hiddenRecords = list.filter(entry=>!visible.includes(entry));
    if(row.documentWorkflowV2)hiddenRecords.reverse();
    const records = visible.map(renderRecord).join('')+
      (hiddenRecords.length ? '<details class="po-lane-history"><summary>History</summary>'+hiddenRecords.map(renderRecord).join('')+'</details>' : '');
    const label = status.tone === 'red' ? 'ALERT' : status.tone === 'green' ? 'DONE' : 'CLOCK';
    const terms = row.termDays === 0 ? 'Prepayment' : row.termDays > 0 ? row.termDays+' days' : 'Not recorded';
    return '<article class="po-lane"'+(searchKey === undefined ? '' : ' data-mobile-po-search="'+esc(searchKey)+'"')+(hidden?' hidden':'')+'>'+
      '<div class="po-lane-main '+status.tone+'"><div class="po-lane-identity">'+orderLink+'<strong>'+esc(row.supplierName || row.supplierShortName || '—')+'</strong>'+
      '<small>Terms · '+esc(terms)+'</small>'+headingExtra+'</div>'+
      '<div class="po-lane-customer">'+customers+'</div><div class="po-lane-trail" aria-label="Order progress">'+trail+'</div>'+
      '<div class="po-lane-next">'+icon(label)+'<div><strong>'+esc(status.label)+'</strong><small>'+esc([status.owner,status.detail].filter(Boolean).join(' · '))+'</small></div>'+action+'</div></div>'+
      (records ? '<div class="po-lane-records">'+records+'</div>' : '')+'</article>';
  }
  document.addEventListener('click', event => {
    const step = event.target.closest('button[data-po-lane-jump]');
    const lane = step?.closest('.po-lane');
    if (!lane) return;
    const records = [...lane.querySelectorAll('.po-lane-record')];
    records.forEach(record => record.classList.remove('po-lane-record-highlight'));
    let firstRecord;
    for (const record of records) {
      if (record.dataset.poLaneRecord !== step.dataset.poLaneJump) continue;
      const details = record.closest('details');
      if (details) details.open = true;
      if (record.parentElement.closest('details:not([open])')) continue;
      void record.offsetWidth; // Restart the two flashes if the same icon is clicked again.
      record.classList.add('po-lane-record-highlight');
      firstRecord ||= record;
    }
    if (firstRecord && (firstRecord.getBoundingClientRect().bottom > window.innerHeight || lane.classList.contains('po-mobile-card') && firstRecord.getBoundingClientRect().top < 0)) {
      firstRecord.scrollIntoView({block:'nearest'});
    }
  });
  document.addEventListener('animationend', event => {
    if (event.animationName === 'po-history-flash') event.target.classList.remove('po-lane-record-highlight');
  });
  function previewFile(file) {
    const url = URL.createObjectURL(file);
    const dialog = document.createElement('dialog');
    dialog.className = 'po-lane-pdf';
    dialog.setAttribute('aria-label', file.name || 'PDF preview');
    dialog.innerHTML = '<header><strong></strong><div><a download>Download PDF</a><button type="button">Close</button></div></header><iframe title="PDF preview"></iframe>';
    dialog.querySelector('strong').textContent = file.name || 'PDF preview';
    const link = dialog.querySelector('a');
    link.href = url;
    link.download = file.name || 'document.pdf';
    dialog.querySelector('iframe').src = url;
    dialog.querySelector('button').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {dialog.remove(); URL.revokeObjectURL(url);}, {once:true});
    document.body.append(dialog);
    dialog.showModal();
  }
  window.poTaskLanes = {render,renderMobile,taskStatus,shortReceiptStatus,currentFiles,dayLabel,previewFile};
})();
