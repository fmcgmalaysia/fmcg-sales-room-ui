import { createHash } from 'crypto';
import { Buffer } from 'buffer';

export async function readPrivatePurchasePdf({ company, department, poId, fileId, paymentId, readStaff, canEnter, readOrder, requestPdf }) {
  if (!['NCT', 'GHR'].includes(company) || !['PURCHASE', 'ACCOUNT'].includes(department) ||
      !/^[a-f0-9]{32}$/i.test(poId || '') || !/^[A-Za-z0-9_-]{10,200}$/.test(fileId || '') ||
      paymentId != null && !/^[A-Za-z0-9_-]{1,160}$/.test(paymentId)) {
    throw Error('Invalid purchase document reference.');
  }
  const { record } = await readStaff();
  // These files require an explicit company and workroom grant, even for system administrators.
  const scope = record?.staffAccess;
  if (!canEnter(record, department, 'VIEW', company) || !Array.isArray(scope?.companyIds) || !scope.companyIds.includes(company) ||
      !['VIEW', 'EDIT'].includes(scope.departmentAccess?.[department])) {
    throw Error('You do not have access to this purchase document.');
  }

  const order = await readOrder(poId);
  if (order?.company !== company || !order.details?.taskIds?.length) throw Error('Purchase document unavailable.');
  let file;
  if (paymentId != null) {
    const payment = order.details.finance?.payments?.find(item => item.id === paymentId && item.confirmed === true);
    if (!payment || payment.deletedProofs?.some(item => item.fileId === fileId)) throw Error('Purchase document unavailable.');
    file = (payment.proofs || [payment.proof]).find(item => item?.fileId === fileId && item.linked === true);
    if (file?.type !== 'PAYMENT') throw Error('Purchase document unavailable.');
  } else {
    file = order.details.documents?.find(item => item.fileId === fileId && item.linked === true);
    if (!file || file.deletion || !['PO', 'PI', 'SO', 'INV', 'GRN', 'REBATE', 'CN', 'DO'].includes(file.type)) {
      throw Error('Purchase document unavailable.');
    }
  }
  if (!/^[a-f0-9]{64}$/.test(file.sha256 || '') || typeof file.name !== 'string' || !file.name.endsWith('.pdf') || file.name.length > 300) {
    throw Error('Purchase document unavailable.');
  }
  const response = await requestPdf({ action: 'READ_PRIVATE_PO_PDF', company, poId, fileId, sha256: file.sha256, name: file.name, type: file.type });
  if (response.company !== company || response.poId !== poId || response.fileId !== fileId ||
      response.sha256 !== file.sha256 || response.name !== file.name || response.type !== file.type ||
      typeof response.base64 !== 'string' || response.base64.length > 4194304) throw Error('Purchase document unavailable.');
  const bytes = Buffer.from(response.base64, 'base64');
  if (bytes.length < 5 || bytes.length > 3 * 1024 * 1024 || bytes.toString('base64') !== response.base64 ||
      bytes.subarray(0, 5).toString() !== '%PDF-' || createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    throw Error('Purchase document unavailable.');
  }
  return { name: file.name, base64: response.base64 };
}
