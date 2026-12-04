import { PURCHASE_COLLECTIONS } from 'backend/purchaseProjection.js';
import { FULFILMENT_ACTION } from 'backend/customerShipmentLedger.js';
import { CUSTOMER_ACCOUNT_ACTION } from 'backend/customerAccountLedger.js';
import { CUSTOMER_ALLOCATION_ACTION } from 'backend/customerInvoicePayments.js';

// The Finance projection reconstructs invoice and matching chains across years.
// Apply the report date range after reading those chains.
export async function readMasterReportActivity(wixData, company) {
  if (!['NCT', 'GHR'].includes(company)) throw Error('Select a report company.');
  const collection = PURCHASE_COLLECTIONS[company].activity;
  const actions = [FULFILMENT_ACTION, CUSTOMER_ACCOUNT_ACTION, CUSTOMER_ALLOCATION_ACTION, 'SUPPORT_DOCUMENT_UPLOADED'];
  const saved = wixData.query(collection).eq('result', 'SAVED');
  const relevant = actions.map(action => wixData.query(collection).eq('action', action))
    .reduce((query, next) => query.or(next));
  let page = await saved.and(relevant).ascending('_id').limit(1000)
    .find({ suppressAuth: true, consistentRead: true });
  const rows = [];
  while (true) {
    rows.push(...page.items);
    if (!page.hasNext()) return rows;
    page = await page.next();
  }
}
