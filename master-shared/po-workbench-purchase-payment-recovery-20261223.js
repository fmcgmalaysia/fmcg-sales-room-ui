/* The workrooms supply their existing permission-checked controls. */
(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
  const tz = 'Asia/Kuala_Lumpur';
  const stamps = new Intl.DateTimeFormat('en-GB', {timeZone:tz,day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const dates = new Intl.DateTimeFormat('en-GB', {timeZone:'UTC',day:'numeric',month:'short',year:'numeric'});
  const money = cents => Number.isSafeInteger(cents) ? 'MYR ' + (cents / 100).toLocaleString('en-MY', {minimumFractionDigits:2,maximumFractionDigits:2}) : '';
  const docNames = {PO:'Purchase Order', PI:'Proforma', SO:'Sales Order', INV:'Final Invoice', DO:'Delivery Order', GRN:'GRN', CN:'Credit Note', REBATE:'Rebate', OTHER:'Other document', SUPPLIER_PACKET:'Supplier document package'};
  const stepNames = {...docNames, PO:'P.O.', INV:'Final Inv.', DO:'DO', CN:'CN', PAYMENT:'Paid', REFUND:'Refund', AUDIT:'Audit'};
  const paths = {
    LOCK:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',REQUEST:'M3 4l18 8-18 8 3-8zM6 12h15',REFUND:'M3 9h12a6 6 0 0 1 0 12h-3M8 4 3 9l5 5',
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
  function canReturnUnpaid(row) {
    return ['OWNED','RETURN_REQUESTED'].includes(row.procurementHandoff?.stage) &&
      row.procurementHandoff?.submission?.paymentRequest?.documentWorkflowV2===true &&
      !row.cancelled && row.state!=='HISTORY' && !row.invoiceChecked && !row.supplierAccount?.closed &&
      row.finance?.paidCents===0 && Array.isArray(row.finance.payments) &&
      !row.finance.payments.some(p=>p.confirmed && p.direction!=='REFUND');
  }
  function revisedPdf(row){
    const docs=row.documents||[];
    return !!row.contentVersion && !!row.taskIds?.length && !row.cancelled && row.state!=='HISTORY' &&
      !row.invoiceChecked && !row.supplierAccount?.closed && !row.procurementSavePending &&
      !row.procurementContentLocked && !['OWNED','RETURN_REQUESTED','PROCESSING','UNKNOWN'].includes(row.procurementHandoff?.stage) &&
      row.finance?.paidCents===0 && !row.finance?.payments?.some(p=>p.confirmed&&p.direction!=='REFUND') &&
      !row.documentIssues?.some(i=>i.type==='PO'&&i.status!=='RESOLVED') &&
      !docs.some(d=>d.type==='PO' && (d.linked&&!d.superseded || d.invalidatedReason==='Multiple PO files require one current replacement.')) &&
      docs.filter(d=>d.type==='PO'&&d.linked&&d.fileId&&!d.deletion&&d.invalidated&&
        d.invalidatedReason==='PO content changed. Upload the current PO.').length===1;
  }
  function lockIndicator(locked, blocked, editable, canReview, returnRow) {
    const state = locked ? 'locked' : blocked ? 'hold' : 'unlocked';
    const label = locked ? 'P.O. Locked' : blocked ? 'P.O. On Hold' : editable ? 'P.O. Editable' : 'P.O. Unlocked';
    const shackle = locked ? 'M7.5 10V6.5a4.5 4.5 0 0 1 9 0V10' : 'M14.5 10V6.5a4 4 0 0 1 8 0v2.75';
    const mark = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+shackle+'" fill="none" stroke="currentColor" stroke-width="2.5"/>'+
      '<path fill="currentColor" fill-rule="evenodd" d="M6.75 10h10.5A2.75 2.75 0 0 1 20 12.75v6.5A2.75 2.75 0 0 1 17.25 22H6.75A2.75 2.75 0 0 1 4 19.25v-6.5A2.75 2.75 0 0 1 6.75 10ZM12 13a1.8 1.8 0 0 1 .85 3.39V18a.85 .85 0 0 1-1.7 0v-1.61A1.8 1.8 0 0 1 12 13Z"/></svg>'+
      '<span class="wb-lock-label">'+label+'</span>';
    const attrs = ' class="wb-step wb-lock" data-lock-state="'+state+'"';
    if(locked&&returnRow&&canReturnUnpaid(returnRow)){
      return '<button type="button"'+attrs+' data-settlement="handoff:RETURN_PROCUREMENT" data-po="'+esc(returnRow.id)+'" aria-label="Return to Purchase" title="Return to Purchase">'+mark+'</button>';
    }
    return canReview
      ? '<button type="button"'+attrs+' data-wb-review aria-expanded="false" aria-label="'+label+' · Review P.O.">'+mark+'</button>'
      : '<span'+attrs+'>'+mark+'</span>';
  }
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
    const absent=window.paymentTasks.missing(row);
    if (absent.length) return state(finance?'red':'blue',finance?'Payment or refund proof missing':'Awaiting Finance proof','Finance',finance?'proof':'',absent.length+' record'+(absent.length===1?'':'s'));
    if (ownership.stage==='RETURNED'&&ownership.submission?.paymentRequest?.documentWorkflowV2)
      return state(finance?'blue':'red',finance?'Waiting for Purchase':'Payment request returned','Purchase','docs',ownership.bankClear?.reason||ownership.reason||'');
    if (row.documentWorkflowV2) {
      const shortage = shortReceiptStatus(row, finance);
      const cn = window.paymentTasks.credit(row,currentFiles(row));
      if (shortage && (shortage.action !== 'credit'||cn.needsFile)) return shortage;
      if (cn.issue) return state('red','Check supplier CN','Purchase','docs');
      if (cn.delivery && shortage) return shortage;
      if (flow.invoiceDifference===null&&flow.invoiceDeclaredDifference)
        return state('red','Invoice difference · verify amount','Finance',finance?'amounts':'docs',money(Math.abs(flow.invoiceDeclaredDifference)));
      if (flow.quantityMismatch) return state('red','Invoice quantity does not match GRN','Purchase',finance?'amounts':'docs');
      if (flow.invoiceDifference > 0) {
        const remaining = cn.gap;
        return remaining
          ? state('red','Supplier CN outstanding','Purchase',finance?'cn':'credit',money(remaining))
          : state(finance?'orange':'blue','Awaiting Finance confirmation','Finance',finance?'amounts':'',money(flow.invoiceDifference));
      }
      if (flow.invoiceDifference < 0) return state('red','Invoice amount does not match GRN','Finance',finance?'amounts':'docs',money(-flow.invoiceDifference));
      if (flow.recoveryCents > 0 && !flow.overpaymentResolved) return state('red','Refund outstanding',finance?'Finance':'Purchase',finance?'refund':'credit',money(flow.recoveryCents));
      if (shortage) return shortage;
      if (account.blockers?.length===1 && account.blockers[0]==='Confirm CN or CN not applicable' &&
          !cn.has && !flow.discrepancy && !row.documentIssues?.some(i=>i.status!=='RESOLVED')) {
        return state(finance?'orange':'blue','Confirm CN applicability','Finance',finance?'applicability':'');
      }
      const basis=row.paymentHandoff?.financeBasis;
      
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
    if (diff?.uncovered > 0 && !flow.overpaymentResolved) return state('red',finance ? 'Credit note needed' : 'Follow up for supplier CN','Purchase follows up',finance ? 'cn' : '',money(diff.uncovered));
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
        verb:'Created',detail:revisedPdf(row)?'Revised P.O.':'No current PDF',unavailable:true});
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
      const eventNames={ACCOUNT_AMOUNTS:'Supplier amounts verified',ACCOUNT_PAYMENT_REVIEW:'Payment reviewed',
        ACCOUNT_PAYMENT_RESOLVED:'Bank result reconciled',
        ACCOUNT_REOPEN_ACCOUNT:'Audit reopened',ACCOUNT_DOCUMENT_ISSUE_REPORT:'Document issue reported',
        ACCOUNT_DOCUMENT_ISSUE_REVIEW:'Document correction reviewed',PAYMENT_TERM_CHANGED:'Payment terms updated'};
      for(const event of row.history||[]){
        if(event.action==='SUPPLIER_DOCUMENT_UPDATED'&&row.procurementHandoff?.ownership?.at&&event.time>=row.procurementHandoff.ownership.at){
          const before=event.changes?.before,after=event.changes?.after;
          if(after)list.push({type:after.type,label:(docNames[after.type]||'Document')+' updated',number:after.number,
            cents:after.declaredCents,by:event.actor,at:event.time,verb:'Updated',
            detail:[money(before?.declaredCents),money(after.declaredCents)].filter(Boolean).join(' → '),warning:true});
        } else if(['SUPPLIER_PACKET_SAVED','SUPPLIER_PACKET_SUBMITTED'].includes(event.action)&&event.changes?.superseded?.length){
          for(const file of row.documents.filter(doc=>event.changes.superseded.includes(doc.fileId)))list.push({
            type:file.type,label:(docNames[file.type]||'Document')+' superseded',number:file.number,file,cents:file.declaredCents,
            by:event.actor,at:event.time,verb:'Updated'
          });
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
    if(flow.recoveryCents>0&&!flow.overpaymentResolved&&!steps.has('REFUND'))steps.set('REFUND',{pending:true});
    const cn=window.paymentTasks.credit(row,currentFiles(row));
    if(!cn.has)steps.delete('CN');
    if(window.paymentTasks.returned(row))steps.set('REQUEST',{pending:true});
    if(window.paymentTasks.missing(row).length)steps.set('SLIP',{pending:true});
  }
  function stepTone(row,type,entry){
    if(!row.documentWorkflowV2)return '';
    const flow=row.docsWorkflow||{};
    const credit=window.paymentTasks.credit(row,currentFiles(row));
    if(type==='REQUEST'&&window.paymentTasks.returned(row)||type==='SLIP')return ' step-red';
    if(type==='CN'&&credit.review)return ' step-orange';
    if(type==='REFUND'&&flow.recoveryCents>0&&!flow.overpaymentResolved||['INV','GRN'].includes(type)&&!credit.coveredByCredit&&(flow.discrepancy||flow.invoiceDifference===null&&flow.invoiceDeclaredDifference)&&!entry.pending)return ' step-red';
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
      if (['SUPPLIER_PACKET','OTHER','REBATE'].includes(entry.type)||!mobileStepNames[entry.type] || entry.unavailable || !row.documentWorkflowV2&&entry.payment?.direction==='REFUND') continue;
      if (!steps.has(entry.type)||role==='PURCHASE'&&entry.file?.paymentBasisLocked&&!steps.get(entry.type).file?.paymentBasisLocked)steps.set(entry.type,entry);
    }
    moreSteps(row,steps);
    const finance=role==='ACCOUNT',returned=window.paymentTasks.returned(row);
    const credit=window.paymentTasks.credit(row,currentFiles(row));
    const cnNeeded=window.paymentTasks.open(row)&&(credit.needsFile||['cn','credit'].includes(status.action)&&credit.gap>0||status.action==='cn'||/Follow up for supplier CN/.test(status.label));
    if(cnNeeded&&!steps.has('CN'))steps.set('CN',{pending:true});
    if(finance&&returned)action='';
    if(!finance&&returned)action='<button type="button" class="po-lane-action" data-supplier-packet="'+esc(row.id)+'">Correct &amp; Resubmit</button>';
    const ordered=[...steps].sort(([a],[b])=>a==='PO'||b==='AUDIT'?-1:b==='PO'||a==='AUDIT'?1:0);
    const attention=ordered.filter(([type,entry])=>['INV','GRN','CN','REFUND','REQUEST','SLIP'].includes(type)&&[' step-red',' step-orange'].includes(stepTone(row,type,entry)));
    const priority=type=>type==='SLIP'||type==='REQUEST'&&returned||type==='CN'&&cnNeeded?0:1;
    attention.sort(([a],[b])=>priority(a)-priority(b));
    const progress = (ordered.length>4&&attention.length?[...attention,...ordered.filter(entry=>!attention.includes(entry))]:ordered).map(([type,entry])=>{
      if(type==='SLIP'||type==='REQUEST'&&returned||type==='CN'&&cnNeeded){
        const label=type==='SLIP'?'Slip':type==='REQUEST'?'Request':'CN';
        const live=type==='SLIP'?finance&&status.action==='proof':type==='REQUEST'?!finance:['credit','cn','shortAudit'].includes(status.action);
        const mark='<span class="po-mobile-icon">'+icon(type==='SLIP'?'PAYMENT':type)+'</span><span>'+label+'</span>';
        return live&&action.startsWith('<button')?action.slice(0,action.indexOf('>')).replace(/ class="[^"]*"/g,'')+' class="po-mobile-step step-red" aria-label="'+label+'">'+mark+'</button>':'<span class="po-mobile-step step-red">'+mark+'</span>';
      }
      const partialReceipt = type==='GRN' && Boolean(shortage);
      const label = partialReceipt?'Partial GRN':type==='PAYMENT'&&balance>0?'Part paid':mobileStepNames[type];
      if(role==='PURCHASE'&&entry.file?.paymentBasisLocked){
        const file=entry.file, tone=stepTone(row,type,entry)===' step-red'?' step-red':' step-green';
        return '<button type="button" class="po-mobile-step'+tone+'" data-lane-pdf="'+esc(file.fileId)+'" data-lane-order="'+esc(row.id)+'" aria-label="'+esc('View '+label+' (read-only)')+'"><span class="po-mobile-icon">'+icon(type)+'</span><span>'+esc(label)+'</span><small role="status" hidden></small></button>';
      }
      const tone = type==='PO'&&deskFacts(row).mismatch?' problem':partialReceipt?' problem':type==='REQUEST'&&balance>0?' pending':'';
      const attr=entry.pending?'data-po-pending-step':'data-po-lane-jump';
      const target=entry.pending?' data-po-step-order="'+esc(row.id)+'" data-po-step-role="'+esc(role)+'"':'';
      return '<button type="button" class="po-mobile-step'+tone+stepTone(row,type,entry)+'" '+attr+'="'+esc(type)+'"'+target+' aria-label="'+esc(entry.pending?'Open '+label:'Show '+label+' in history')+'">'+
        '<span class="po-mobile-icon">'+icon(type==='REQUEST'?'CLOCK':type)+'</span><span>'+esc(label)+'</span></button>';
    });
    if(role==='ACCOUNT'&&deskFacts(row).locked)progress.splice(Math.min(2,progress.length),0,lockIndicator(true,false,false,false,row));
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

function deskFacts(row) {
    const hand=row.procurementHandoff||{},req=hand.submission?.paymentRequest,docs=currentFiles(row);
    const locked=['OWNED','RETURN_REQUESTED','PROCESSING','UNKNOWN'].includes(hand.stage)||row.procurementContentLocked===true||row.finance?.paidCents>0;
    const pos=docs.filter(d=>d.type==='PO'), finals=docs.filter(d=>d.type==='INV');
    const bases=finals.length?finals:docs.filter(d=>['PI','SO'].includes(d.type));
    const amounts=bases.map(d=>(row.finance?.amounts||[]).find(a=>a.fileId===d.fileId&&a.sha256===d.sha256)?.cents??d.declaredCents);
    const po=Number.isFinite(row.amount)?Math.round(row.amount*100):null;
    const current=hand.submitted&&!hand.stale?req:null;
    const amount=current?.requestedCents??(amounts.length&&amounts.every(Number.isSafeInteger)&&!docs.some(d=>d.type==='CN')?amounts.reduce((a,b)=>a+b,0):null);
    const delta=Number.isSafeInteger(amount)&&Number.isSafeInteger(po)?amount-po:null;
    const lines=row.receiptLines||[],qty=lines.length&&lines.every(l=>Number.isFinite(l.planned))?lines.reduce((n,l)=>n+l.planned,0):null;
    const submitted=hand.stage==='SUBMITTED',changed=submitted&&hand.stale;
    const inactive=row.state==='HISTORY'||row.supplierAccount?.closed||row.cancelled;
    const mismatch=!inactive&&!locked&&delta!==null&&Math.abs(delta)>100;
    const missing=!inactive&&!locked&&!revisedPdf(row)&&(pos.length!==1||row.procurementSavePending);
    return {hand,req,locked,docs,bases,po,amount,delta,qty,submitted,changed,inactive,mismatch,missing};
  }
  function deskStatus(row,role,status) {
    const f=deskFacts(row),finance=role==='ACCOUNT';
    if(f.inactive||f.locked||row.supplierAccount?.reviewRequired||window.paymentTasks.returned(row)||window.paymentTasks.missing(row).length)return status;
    if(f.mismatch)return {label:'P.O. difference',tone:'red',owner:'Purchase',action:'po',detail:money(Math.abs(f.delta))+' · Adjust P.O.'};
    if(f.missing)return {label:'Current PDF required',tone:'red',owner:'Purchase',action:'po',detail:'Issue P.O.'};
    if(f.changed)return {label:'Request changed',tone:'red',owner:'Purchase',action:'update',detail:'Review before locking'};
    if(status.tone==='red'||status.action==='receipt'&&/short/i.test(status.label))return status;
    if(f.submitted&&f.req?.documentWorkflowV2)return {label:finance?'Review required':'Awaiting Finance',tone:'orange',owner:'Finance',action:'review',detail:'Unlocked'};
    if(!f.hand.submitted&&!f.req&&!f.bases.length)return {label:'Supplier document needed',tone:'orange',owner:'Purchase',action:'docs'};
    if(!f.hand.submitted&&!f.req&&f.amount>0&&f.delta!==null)return {label:'Ready to request payment',tone:'orange',owner:'Purchase',action:'request',detail:'Within MYR 1.00'};
    return status;
  }
  function desktopCustomers(row) {
    const linked=row.customers?.length?row.customers:[{id:row.customerIds?.length>1?null:row.customerId,name:row.customerName}];
    const schedules=row.shipmentDates||[];
    const customers=linked.map(customer=>{
      const name=customer.shortName||(linked.length===1?row.customerName:'')||customer.name;
      const dates=customer.id?[...new Set(schedules.filter(item=>item.customerId===customer.id&&validDate(item.date)).map(item=>item.date.slice(0,10)))].sort():[];
      return {name,dates};
    }).filter(customer=>customer.name).sort((a,b)=>(a.dates[0]||'9999-12-31').localeCompare(b.dates[0]||'9999-12-31')||a.name.localeCompare(b.name));
    const lead=customers[0];
    if(!lead)return '<span class="wb-sub">—</span>';
    const label=customer=>'<b class="wb-customer-name" title="'+esc(customer.name)+'">'+esc(customer.name)+'</b>';
    const etd=dates=>'<span class="wb-sub">ETD '+(dates.length?dates.map(date=>esc(dayLabel(date))).join(' · '):'—')+'</span>';
    if(customers.length===1&&lead.dates.length<=1)return label(lead)+etd(lead.dates);
    const more=customers.length>1?customers.length-1:lead.dates.length-1;
    const summaryLabel=customers.length>1?'more '+(more===1?'customer':'customers'):'more '+(more===1?'ETD':'ETDs');
    return '<details class="wb-customer-more"><summary><span>'+label(lead)+etd(lead.dates.slice(0,1))+
      '</span><small title="Show '+more+' '+summaryLabel+'">+'+more+'<span class="wb-customer-count"> '+summaryLabel+'</span></small></summary>'+
      '<ul>'+customers.map(customer=>'<li>'+label(customer)+etd(customer.dates)+'</li>').join('')+'</ul></details>';
  }
  function deskHead(finance){
    return '<div class="wb-head" aria-hidden="true"><span>Row</span><span>P.O. &amp; supplier</span><span class="wb-customer-heading">Customer &amp; ETD</span><span class="wb-amount-heading">'+
      (finance?'Requested &amp; due':'P.O. amount')+'</span><span class="wb-progress-heading">Documents &amp; progress</span><span>Current status</span><span>Next action</span></div>';
  }
  function render(row,{role,status,control,action,orderLink,searchKey,hidden=false,headingExtra='',adjust='',update='',editable=false}){
    const f=deskFacts(row),finance=role==='ACCOUNT',id=esc(row.id);
    const {hand,locked,submitted,req,qty,inactive,docs}=f;
    const has=type=>docs.some(d=>d.type===type);
    const verified=hand.ownership,paid=row.finance?.paidCents,rem=row.paymentHandoff?.financeBasis?.amount??row.paymentHandoff?.instalmentBalanceCents;
    const partial=paid>0&&rem>0,progress=hand.stage==='PROCESSING'||hand.stage==='UNKNOWN';
    const terminal=inactive&&!row.supplierAccount?.reviewRequired;
    const lockNow=submitted&&!locked&&status.action==='review'&&req?.documentWorkflowV2;
    const onlyOther=finance?status.owner==='Purchase'&&!['cn','amounts','refund','shortAudit'].includes(status.action):status.owner==='Finance'&&!['docs','receipt'].includes(status.action);
    const blocked=f.missing||f.mismatch||f.changed;
    const tones={orange:'wait',green:'done',red:'urgent',blue:'edit'};
    let tone=terminal?'done':tones[status.tone]||'wait',label=status.label;
    const credit=window.paymentTasks.credit(row,docs),returned=window.paymentTasks.returned(row);
    const dueTone=window.paymentTasks.paymentTone(row,row.paymentHandoff?.financeBasis?.dueDate||paymentRequest(row)?.due);
    if(!terminal&&partial&&status.action==='review'&&!progress){
      tone=dueTone==='future'?'edit':dueTone;
      if(dueTone!=='future')label=dueTone==='urgent'?'Balance overdue':'Balance due';
    }
    if(!terminal&&status.action==='review'&&locked&&rem>0&&tone!=='urgent')tone='wait';
    if(onlyOther||terminal||blocked&&finance)action='';
    if(!finance&&lockNow){action=adjust;tone='edit';}
    if(locked&&!terminal&&verified&&status.action==='review'&&!partial&&!progress&&status.tone!=='red'){
      label=finance?'Locked by '+verified.by:'Locked by Finance';
      tone=finance?'wait':'done';
      status={...status,detail:[finance?'':verified.by,formatStamp(verified.at)].filter(Boolean).join(' · ')};
    }
    if(locked&&!terminal&&!finance&&status.action==='receipt'&&status.label==='Current GRN required'){
      action='<button type="button" data-mobile-po-open="'+id+'" data-mobile-po-section="receipt">Upload GRN</button>';
    }
    if(finance&&partial&&status.action==='review'&&!progress)action=action.replace(/>[^<]+<\/button>$/, '>Continue payment</button>');
    const paymentPanel=finance&&locked&&!terminal&&!progress&&status.action==='review'&&rem>0&&action.startsWith('<button')&&!row.paymentHandoff?.review;
    const savedAction=action;
    if(paymentPanel)action='<button type="button" data-wb-review aria-expanded="false">'+(partial?'Continue payment':'Review payment')+'</button>';
    if(finance&&blocked&&submitted)action='<button type="button" data-wb-review aria-expanded="false">Review change</button>';
    if(!finance&&returned&&!terminal)action='<button type="button" data-supplier-packet="'+id+'">Correct &amp; Resubmit</button>';
    else if(!finance&&blocked)action=f.mismatch?adjust:f.missing?'<button data-mobile-po-open="'+id+'" data-mobile-po-section="po">Review P.O.</button>':update;
    if(finance&&lockNow&&action.includes('handoff:TAKE_OWNERSHIP'))action='<button type="button" data-wb-review aria-expanded="false">Review P.O.</button>';
    const trigger=(attr,text)=>'<button type="button" '+attr+'>'+text+'</button>';
    const purchaseDoc=(section,text)=>!finance&&!terminal?trigger('data-mobile-po-open="'+id+'" data-mobile-po-section="'+section+'"',text):'';
    const steps=[];
    const add=(type,text,state,button='',preview=false)=>{
      const active=button.startsWith('<button')&&(preview||state!=='done'&&state!=='off'&&!terminal);
      const mark='<span class="wb-square">'+icon(type)+(state==='done'||state==='matched'?'<i>'+icon('DONE')+'</i>':'')+'</span><span>'+esc(text)+'</span>';
      const matched=state==='matched'?' title="P.O. matches the payment request within MYR 1.00"':'';
      const attrs=' class="wb-step" data-tone="'+state+'"'+matched;
      const node=active?button.slice(0,button.indexOf('>')).replace(/ class="[^"]*"/g,'')+attrs+' aria-label="'+esc(preview?'View '+text+' (read-only)':text)+'">'+mark+(preview?'<small role="status" hidden></small>':'')+'</button>':'<span'+attrs+'>'+mark+'</span>';
      steps.push(node);
    };
    const poMatchesRequest=submitted&&hand.submitted&&!blocked&&Number.isSafeInteger(req?.requestedCents)&&
      req.requestedCents>0&&f.delta!==null&&Math.abs(f.delta)<=100;
    const poTone=terminal||locked?'done':f.mismatch||f.missing?'urgent':poMatchesRequest?'matched':'edit';
    const canOpenSignedPreview=!finance&&row.company==='NCT'&&row.poRevision&&row.financeRevision&&
      row.taskIds?.length&&docs.some(file=>file.type==='PO'&&file.systemIssued===true);
    add('PO','P.O.',poTone,canOpenSignedPreview?trigger('data-wb-adjust="'+id+'"','P.O.'):!finance?(f.missing?action:adjust):'',Boolean(canOpenSignedPreview));
    const fileStep=(type,text,section)=>{
      const error=row.documentIssues?.some(i=>i.status!=='RESOLVED'&&docs.some(d=>d.fileId===i.fileId&&d.type===type));
      const file=(!finance&&docs.find(d=>d.type===type&&d.paymentBasisLocked))||docs.find(d=>d.type===type);
      const difference=['INV','GRN'].includes(type)&&!credit.coveredByCredit&&Boolean(row.docsWorkflow?.discrepancy||row.docsWorkflow?.invoiceDifference||row.docsWorkflow?.quantityMismatch);
      if(!finance&&file?.paymentBasisLocked)
        return add(type,text,error||difference?'urgent':'done',trigger('data-lane-pdf="'+esc(file.fileId)+'" data-lane-order="'+id+'"',text),true);
      const canEdit=!finance&&file&&((type==='GRN'&&editable)||(['INV','PI'].includes(type)&&!row.supplierPacketEditBlocker))&&!progress&&!error;
      const edit=canEdit?trigger(type==='GRN'?'data-po-edit-document="'+esc(file.fileId)+'" data-po-edit-order="'+id+'"':'data-supplier-packet="'+id+'"',text):'';
      add(type,text,error||difference?'urgent':file?(canEdit&&!terminal?'edit':'done'):'wait',error?purchaseDoc(section,text):file?edit:purchaseDoc(section,text));
    };
    if(has('PI'))fileStep('PI','Proforma','docs');
    if(has('SO'))fileStep('SO','Sales order','docs');
    if(has('INV')&&(!req||req.documents?.some(d=>d.type==='INV')))fileStep('INV','Final Inv.','docs');
    if(!f.bases.length&&!terminal)add('INV','Supplier doc','wait',purchaseDoc('docs','Supplier documents'));
    const requestActive=status.action==='request'||status.action==='update';
    const requestHasFiles=docs.some(file=>file.type==='PO')&&docs.some(file=>file.type==='PI'||file.type==='INV');
    const requestAvailable=!finance&&!terminal&&requestHasFiles;
    const requestTone=finance?(returned||f.changed?'urgent':hand.submitted?'done':'off'):
      requestAvailable?(returned||f.changed?'urgent':hand.submitted?'done':'wait'):'off';
    add('REQUEST','Request',requestTone,
      requestAvailable?trigger('data-po-request="'+id+'"','Request'):'',requestAvailable&&hand.submitted===true);
    const canReviewLock=finance&&lockNow&&!terminal&&!blocked&&f.delta!==null&&action.includes('data-wb-review');
    steps.push(lockIndicator(locked,blocked&&submitted,!terminal&&(editable||hand.editable||lockNow),canReviewLock,finance?row:null));
    const payNow=finance&&status.action==='review'&&locked;
    if(submitted||locked||paid>0)add('PAYMENT',paid>0&&rem===0&&!progress?'Paid':'Payment',paid>0&&rem===0&&!progress?'done':locked&&!terminal?(progress||partial||status.action==='review'&&rem>0?dueTone==='future'?'edit':dueTone:'wait'):'off',payNow?action:'');
    if(window.paymentTasks.missing(row).length)add('PAYMENT','Slip','urgent',finance&&status.action==='proof'?action:'');
    if((paid>0||has('INV'))&&req&&!req.documents?.some(d=>d.type==='INV'))fileStep('INV','Final Inv.','docs');
    if(has('DO'))fileStep('DO','DO','docs');
    if(has('GRN')||paid>0||status.action==='receipt')fileStep('GRN','GRN','receipt');
    const cnNeeded=!terminal&&(credit.needsFile||status.action==='cn'||status.action==='credit'&&credit.gap>0||status.label==='Follow up for supplier CN');
    if(has('CN')||cnNeeded){
      const draft=docs.some(doc=>doc.type==='CN'&&doc.supplierPacket&&!row.finance?.amounts?.some(entry=>entry.fileId===doc.fileId&&entry.sha256===doc.sha256));
      const editablePacket=!finance&&!row.supplierPacketEditBlocker&&draft;
      add('CN','CN',cnNeeded||credit.issue?'urgent':draft||credit.review?(editablePacket?'edit':'wait'):'done',
        cnNeeded&&['credit','shortAudit'].includes(status.action)?action:finance&&draft?trigger('data-settlement="amounts" data-po="'+id+'"','Verify CN'):finance&&status.action==='cn'?action:
        editablePacket?trigger('data-supplier-packet="'+id+'"','Supplier Documents'):'');
    }
    if(row.docsWorkflow?.recoveryCents>0&&!row.docsWorkflow.overpaymentResolved||status.action==='refund'||row.finance?.payments?.some(p=>p.direction==='REFUND'&&p.confirmed))add('REFUND','Refund',status.action==='refund'||row.docsWorkflow?.recoveryCents>0&&!row.docsWorkflow.overpaymentResolved?'urgent':'done',finance&&status.action==='refund'?action:'');
    if(status.action==='audit'||row.supplierAccount?.closed)add('AUDIT','Audit',terminal?'done':tone==='urgent'?'urgent':'wait',finance?action:'');
    const items=entries(row);
    if(verified?.at&&locked)items.push({type:'LOCK',label:'P.O. locked',verb:'Confirmed',by:verified.by,at:verified.at,cents:hand.submission?.amountCents});
    items.reverse().sort((a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0));
    const line=(entry,index)=>{
      const stamp=formatStamp(entry.at)||dayLabel(entry.at);
      const link=entry.payment?validProofs(entry.payment).map((file,i,all)=>window.privatePurchasePdf?.control(row,file,entry.payment.id,'View proof'+(all.length>1?' '+(i+1):''))||'').join(''):
        ['EDIT','LOCK'].includes(entry.type)||entry.unavailable?'':control(entry,esc(entry.type==='REQUEST'?'View request':entry.type==='AUDIT'?'View audit':'View '+(stepNames[entry.type]||entry.label)));
      const amount=money(entry.cents??(entry.type==='PO'&&!entry.unavailable?f.po:null));
      const documentName=[entry.label,entry.number].filter(Boolean).join(' · ');
      const editedBy=[entry.by?entry.verb+' by '+entry.by:'',stamp].filter(Boolean).join(' · ');
      return '<div class="wb-history-line'+(entry.warning?' wb-risk':'')+'" data-po-lane-record="'+esc(entry.type)+'">'+
        '<span>'+(index===0&&items.length>1?'<small>Latest</small>':'')+'</span>'+
        '<b class="wb-history-doc">'+esc(documentName)+'</b>'+
        '<span class="wb-history-amount"><b>'+esc(amount)+'</b><span>'+esc(entry.detail)+'</span></span>'+
        '<span class="wb-history-editor">'+esc(editedBy)+'</span><span aria-hidden="true"></span>'+
        '<span class="po-lane-files">'+link+'</span></div>';
    };
    const records=items.map(line),terms=row.termDays===0?'Prepayment':row.termDays>0?row.termDays+' days':'Not recorded';
    const due=row.paymentHandoff?.financeBasis?.dueDate||paymentRequest(row)?.due;
    const amount=finance?req?.requestedCents:f.po;
    const caption=[qty!=null?qty+' CTN':'',finance&&due?'Due '+dayLabel(due):''].filter(Boolean).join(' · ');
    const sub=terminal?'':!finance&&lockNow?'Editable until Finance locks':!finance&&requestActive&&f.bases[0]?'Basis · '+docNames[f.bases[0].type]:onlyOther?'Waiting for '+status.owner:lockNow?'Requested by '+(hand.submission?.by||'Purchase'):partial?money(paid)+' paid':status.owner;
    const head='<div class="wb-row"><div class="wb-num"></div><div>'+orderLink+'<div class="wb-supplier">'+esc(row.supplierName||row.supplierShortName)+'</div><div class="wb-sub">Terms · '+esc(terms)+'</div>'+headingExtra+'</div>'+
      '<div class="wb-customer">'+desktopCustomers(row)+'</div>'+
      '<div class="wb-amount"><div class="wb-money">'+(Number.isSafeInteger(amount)?'<small>MYR</small> '+esc(money(amount).slice(4)):'—')+'</div><div class="wb-sub">'+esc(caption)+'</div></div>'+
      '<div class="wb-progress"><div class="wb-steps" data-count="'+steps.length+'">'+steps.join('')+'</div></div><div class="wb-state"><b>'+icon(tone==='urgent'?'ALERT':tone==='done'?'DONE':'CLOCK')+esc(label)+'</b><div class="wb-sub">'+esc(status.detail)+'</div></div>'+
      '<div class="wb-action">'+(action||'<span class="wb-passive">'+esc(terminal?label:onlyOther&&locked&&status.action==='review'?'Awaiting payment':onlyOther?'Waiting for '+status.owner:'No action')+'</span>')+'<div class="wb-sub">'+esc(!action&&onlyOther?'':sub)+'</div></div></div>';
    const review=finance&&(lockNow||blocked&&submitted)?lockReview(row,f,control):paymentPanel?paymentReview(row,f,savedAction,rem):'';
    return '<article class="wb-card po-lane" data-tone="'+tone+'"'+(searchKey===undefined?'':' data-mobile-po-search="'+esc(searchKey)+'"')+' data-work="'+(terminal?'closed':onlyOther||!action||finance&&blocked?'waiting':'mine')+'"'+(hidden?' hidden':'')+'>'+head+review+
      '<div class="wb-history">'+records.slice(0,3).join('')+(records.length>3?'<details><summary>History ('+(records.length-3)+')</summary>'+records.slice(3).join('')+'</details>':'')+'</div></article>';
  }
  function paymentReview(row,f,action,remaining){
    const docs=row.paymentHandoff?.financeBasis?.documents||f.req?.documents||[];
    const showReturn=canReturnUnpaid(row);
    return '<section class="wb-review" hidden><div><h3>Approved payment basis</h3><div class="wb-compare"><b>Document</b><b>Approved</b><b>Paid</b><b>Balance</b><span>'+
      esc(docs.map(d=>[docNames[d.type],d.number].join(' ')).join(' · '))+'</span><span>'+esc(money(f.req?.requestedCents))+'</span><span>'+esc(money(row.finance?.paidCents))+'</span><b>'+esc(money(remaining))+'</b></div>'+
      (showReturn?'<p>Need a correction? Return only if no payment or bank transfer is pending.</p><button type="button" data-settlement="handoff:RETURN_PROCUREMENT" data-po="'+esc(row.id)+'">Return to Purchase</button>':'')+
      '</div><aside><h3>'+(row.finance?.paidCents?'Payment in progress':'Payment review')+'</h3><p>Remaining · '+esc(money(remaining))+'</p><div><button type="button" data-wb-review>Close</button>'+action+'</div></aside></section>';
  }
  function lockReview(row,f,control){
    const request=f.req,basis=f.bases.map(d=>docNames[d.type]+' '+d.number).join(' · ');
    const links=f.docs.filter(d=>d.type==='PO'||f.bases.includes(d)).map(file=>control({type:file.type,file},'View '+esc(stepNames[file.type]))).join(' ');
    const packet=row.documents.find(doc=>doc.type==='SUPPLIER_PACKET'&&doc.fileId===request.packetFileId);
    const packetLink=packet?window.privatePurchasePdf.previewControl(row,packet,'View combined PDF'):'';
    const safe=f.delta!=null&&Math.abs(f.delta)<=100&&!f.changed&&!f.missing;
    return '<section class="wb-review" hidden><div><h3>Payment basis · '+esc(basis)+'</h3><div class="wb-compare"><b>Item</b><b>P.O.</b><b>Supplier docs</b><b>Request</b>'+
      (f.qty!=null?'<span>Order quantity</span><span>'+esc(f.qty)+' CTN</span><span>Manual check</span><span>—</span>':'')+
      '<b>Amount</b><b>'+esc(money(f.po))+'</b><b>'+esc(money(request.documentCents))+'</b><b>'+esc(money(request.requestedCents))+'</b></div><div class="po-lane-files">' +links+' '+packetLink+'</div></div><aside><h3>'+(safe?'Confirm &amp; Lock P.O.':'P.O. on hold')+'</h3><p>'+(safe?'Purchase cannot change this P.O. after confirmation. This does not record a payment.':'Wait for Purchase to correct the P.O. or supplier documents. The difference must be within MYR 1.00.')+'</p><b>Difference · '+esc(money(f.delta===null?null:Math.abs(f.delta)))+'</b><div><button type="button" data-wb-review>Close</button> '+(f.hand.stage==='SUBMITTED'?'<button type="button" data-settlement="handoff:RETURN_PROCUREMENT" data-po="'+esc(row.id)+'">Return to Purchase</button> ':'')+(safe?'<button type="button" data-wb-lock data-po="'+esc(row.id)+'" data-version="'+esc(row.version)+'">Confirm &amp; Lock P.O.</button>':'<b>Waiting for Purchase</b>')+'</div></aside></section>';
  }
  document.addEventListener('click',event=>{
    const trigger=event.target.closest('[data-wb-review]');
    if(!trigger)return;
    const card=trigger.closest('.wb-card'),panel=card?.querySelector('.wb-review');
    if(!panel)return;
    panel.hidden=!panel.hidden;
    card.querySelectorAll('[data-wb-review]').forEach(el=>el.setAttribute('aria-expanded',String(!panel.hidden)));
  });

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
    dialog.innerHTML = '<header><strong></strong><div><a download>Download PDF</a><button type="button" class="wb-pdf-close" aria-label="Close PDF preview" title="Close PDF preview">×</button></div></header><iframe title="PDF preview"></iframe>';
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
  window.poTaskLanes = {revisedPdf,canReturnUnpaid,render,renderMobile,deskHead,deskFacts,taskStatus:(row,role,fallback,today)=>deskStatus(row,role,taskStatus(row,role,fallback,today)),shortReceiptStatus,currentFiles,dayLabel,previewFile};
})();
