import { connectWorkroomAccount } from 'public/wix-workroom-account.js';
import { runMasterQuotation, runMasterSalesOrderReview } from 'backend/masterQuotation.web';
import wixLocation from 'wix-location';
import { connectMasterQuotationFrame } from 'public/master-quotations-bridge.js';
import { readMasterSalesReport, listMasterSalesReportCompanies } from 'backend/masterSalesReport.web';

$w.onReady(() => {
  const frame = $w('#html2');
  connectMasterQuotationFrame(frame, runMasterQuotation);
  connectWorkroomAccount(frame, 'sales-management');
  const { reviewOrder: orderId, reviewCustomer: customerId } = wixLocation.query;
  const key = /^[A-Za-z0-9_-]{1,160}$/;
  if (typeof orderId === 'string' && key.test(orderId) && typeof customerId === 'string' && key.test(customerId)) {
    const scope = { type: 'MASTER_ORDER_REVIEW_SCOPE', orderId, customerId };
    frame.onMessage(async ({ data }) => {
      if (data?.type === 'MASTER_ORDER_REVIEW_BOOT') { frame.postMessage(scope); return; }
      if (data?.type !== 'MASTER_ORDER_REVIEW_REQUEST' || !/^[a-f0-9-]{36}$/i.test(data.requestId || '') ||
          data.customerId !== customerId || data.input?.orderId !== orderId) return;
      const response = { type: 'MASTER_ORDER_REVIEW_RESULT', requestId: data.requestId, action: data.action };
      try { response.result = await runMasterSalesOrderReview(data.action, customerId, data.input); }
      catch (_) { response.unavailable = true; }
      frame.postMessage(response);
    });
    frame.postMessage(scope);
  }
  frame.onMessage(async ({ data }) => {
    if (data?.type !== 'MASTER_REPORT_REQUEST' ||
        typeof data.requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(data.requestId)) return;
    const response = { type: 'MASTER_REPORT_RESULT', requestId: data.requestId };
    try {
      const result = data.input === undefined ? await listMasterSalesReportCompanies() : await readMasterSalesReport(data.input);
      frame.postMessage({ ...response, result });
    } catch {
      frame.postMessage({ ...response, unavailable: true });
    }
  });
});
