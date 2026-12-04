import { connectWorkroomAccount } from 'public/wix-workroom-account.js';
import { runMasterQuotation } from 'backend/masterQuotation.web';
import { connectMasterQuotationFrame } from 'public/master-quotations-bridge.js';
import { readMasterSalesReport, listMasterSalesReportCompanies } from 'backend/masterSalesReport.web';

$w.onReady(() => {
  const frame = $w('#html2');
  connectMasterQuotationFrame(frame, runMasterQuotation);
  connectWorkroomAccount(frame, 'sales-management');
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
