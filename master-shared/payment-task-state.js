(() => {
  // Pure projection from the current order. No reads, persisted flags or payment mutations.
  const open = row => !row.cancelled && row.state !== 'HISTORY' && !row.supplierAccount?.closed;
  const returned = row => open(row) && row.procurementHandoff?.stage === 'RETURNED' &&
    !!row.procurementHandoff.submission?.paymentRequest?.documentWorkflowV2;
  function missing(row) {
    if (!open(row)) return [];
    return (row.finance?.payments || []).filter(p => p.id && p.confirmed === true &&
      !(p.proofs || [p.proof]).some(file => file?.linked && file.fileId && file.sha256 &&
        !p.deletedProofs?.some(deleted => deleted.fileId === file.fileId)));
  }
  function paymentTone(row, due) {
    const h = row.procurementHandoff || {};
    if (h.stage === 'UNKNOWN') return 'urgent';
    if (h.stage === 'PROCESSING') return 'wait';
    const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kuala_Lumpur'}).format(new Date());
    return !due || due === today ? 'wait' : due < today ? 'urgent' : 'future';
  }
  function credit(row, docs) {
    const flow = row.docsWorkflow || {};
    const files = docs.filter(d => d.type === 'CN');
    const outstanding = (row.quantityCases || []).filter(c => c.kind === 'RECEIPT' && c.status !== 'RESOLVED' && c.quantity > 0 &&
      !row.finance?.quantityClaims?.some(a => a.caseId === c.id && a.signature === c.signature));
    const delivery = outstanding.length>0 && outstanding.every(c => c.decision?.supplierDeliveryDecision === 'WAIT' || c.decision?.supplierDecision === 'REPLENISH');
    const promised = outstanding.filter(c => c.decision?.supplierDecision === 'CN_PROMISED');
    const needsFile = promised.some(c => row.cnRequirements?.find(r => r.caseId === c.id)?.pending !== false);
    const drafts = files.filter(d => !row.finance?.amounts?.some(a => a.fileId === d.fileId && a.sha256 === d.sha256));
    const declared = drafts.reduce((sum,d) => sum + (d.treatment !== 'ALREADY_INCLUDED' &&
      Number.isSafeInteger(d.declaredCents) && d.declaredCents > 0 ? d.declaredCents : 0),0);
    const applied = Math.min(declared, Math.max(0,flow.uploadedCreditCents || 0));
    const gap = flow.invoiceDifference > 0 ? Math.max(0,flow.invoiceDifference - applied) : 0;
    const issue = row.documentIssues?.some(i => i.status !== 'RESOLVED' && i.type === 'CN');
    const coveredByCredit = !delivery && !flow.quantityMismatch && !flow.recoveryCents &&
      flow.invoiceDifference > 0 && (promised.length > 0 || applied > 0);
    return {delivery,needsFile,gap,issue,coveredByCredit,has:files.length>0,review:drafts.length>0 || promised.length>0};
  }
  window.paymentTasks = {open,returned,missing,paymentTone,credit};
})();