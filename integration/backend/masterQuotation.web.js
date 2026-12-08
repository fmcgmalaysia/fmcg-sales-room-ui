import { webMethod, Permissions } from 'wix-web-module';
import wixData from 'wix-data';
import { auth } from '@wix/essentials';
import { items } from '@wix/data';
import { getSecret } from 'wix-secrets-backend';
import { readManagedStaffIdentity } from 'backend/staffManagementAccess.js';
import { createMasterQuoteSender, createMasterQuotationReader, createMasterSalesOrderRequester } from 'backend/masterQuoteTransport.js';
import { createMasterSalesOrderReview } from 'backend/masterSalesOrderReview.js';
import { createMasterQuotationActions } from 'backend/masterQuotationAccess.js';
import { createMasterQuotationService } from 'backend/masterQuotationService.js';
import { createMasterQuotationHistoryWixStore } from 'backend/masterQuotationHistoryWixStore.js';
import { captureQuotationCosts, readQuotationCosts, readQuotationCostResult } from 'backend/pointbaseCostClient.js';
import { readCurrentAdminFx } from 'backend/adminFxClient.js';
import { createLastInvoicedPrices } from 'backend/masterQuotationLastSale.js';
import { readQuotationPaidPurchaseCosts } from 'backend/settledPurchaseReferenceWix.js';

const source = 'https://www.fmcgmalaysia.com/_functions/';
const getQuotationSecret = () => getSecret('MASTER_WEB_QUOTATION_SHARED_SECRET');
const read = createMasterQuotationReader({ endpoint: source + 'masterWebQuotationRead', getSecret: getQuotationSecret });
const deliver = createMasterQuoteSender({ endpoint: source + 'masterWebQuotation', getSecret: getQuotationSecret });
const { revisions, currentDrafts } = createMasterQuotationHistoryWixStore(wixData, auth.elevate(items.patch));

const quotation = createMasterQuotationService({
  revisions, currentDrafts, deliver,
  readSelections: async customerId => (await read({ action: 'selections', customerId })).selections,
  readSelection: async (customerId, selectionId) => (await read({ action: 'selection', customerId, selectionId })).selection,
  readCosts: captureQuotationCosts, readCurrentCosts: readQuotationCosts, readCostResult: readQuotationCostResult,
  readLastInvoicedPrices: createLastInvoicedPrices(wixData)
});

const operate = createMasterQuotationActions({
  readIdentity: readManagedStaffIdentity,
  async readCustomers(record) {
    // Filter ownership on the server before returning dropdown rows.
    // Customer service grants are independent of internal quotation permission.
    return (await read({ action: 'customers', customerIds: null })).customers;
  },
  async readCustomer(customerId) {
    return (await read({ action: 'customer', customerId })).customer;
  },
  async readQuoteContext(customerId) {
    try { return await read({ action: 'selections', customerId }); }
    catch { return null; }
  },
  async readRate(customer) {
    const [{ rateToMyr }] = await readCurrentAdminFx([customer.preferredCurrency]);
    return rateToMyr;
  },
  async readSelectionCounts(ids) {
    const counts = [];
    for (let index = 0; index < ids.length; index += 1000) {
      const result = await read({ action: 'selection-counts', customerIds: ids.slice(index, index + 1000) });
      counts.push(...result.counts);
    }
    return counts;
  },
  async readDashboard(customers, asOf, checkRisk = false) {
    const ids = [...new Set(customers.map(customer => customer.customerId))];
    if (ids.length !== customers.length) throw Error('Duplicate quotation customers.');
    const selections = [];
    let buyerSignIn = null;
    const latestExcelByCustomer = new Map();
    const currencies = [...new Set(customers.map(customer => customer.preferredCurrency))];
    const exchangeRates = checkRisk ? readCurrentAdminFx(currencies).catch(() => []) : [];
    for (let offset = 0; offset < ids.length; offset += 16) {
      const batches = [ids.slice(offset, offset + 8), ids.slice(offset + 8, offset + 16)].filter(batch => batch.length);
      const results = await Promise.all(batches.map(customerIds => read({ action: 'dashboard-selections', customerIds })));
      for (const [index, result] of results.entries()) {
        if (!Array.isArray(result.selections)) throw Error('Quotation selections could not be confirmed.');
        selections.push(...result.selections);
        if (!checkRisk && batches[index].includes(result.buyerSignIn?.customerId)) buyerSignIn = result.buyerSignIn;
        if (checkRisk || !Array.isArray(result.buyerExcelActivity)) continue;
        for (const event of result.buyerExcelActivity) {
          if (!batches[index].includes(event?.customerId) || !Number.isFinite(event.occurredAt) ||
              event.occurredAt <= (latestExcelByCustomer.get(event.customerId)?.occurredAt ?? 0)) continue;
          const { occurredAt, buyerName } = event;
          latestExcelByCustomer.set(event.customerId, { occurredAt, buyerName });
        }
      }
    }
    const rates = new Map((await exchangeRates).map(row => [row.currency, row.rateToMyr]));
    const summaries = await quotation.dashboard(customers, selections, rates, asOf, { checkRisk });
    return summaries.map(row => {
      const excel = latestExcelByCustomer.get(row.customerId);
      const signIn = buyerSignIn?.customerId === row.customerId ? buyerSignIn : null;
      if (!excel && !signIn) return row;
      return {
        ...row,
        ...(excel ? { latestExcelDownload: excel } : {}),
        ...(signIn ? { buyerSignIn: { loginAt: signIn.loginAt, timeZone: signIn.timeZone, countryCode: signIn.countryCode } } : {})
      };
    });
  },
  readPurchaseHistory: request => readQuotationPaidPurchaseCosts({ ...request,
    readSelections: async customerId => (await read({ action: 'selections', customerId })).selections }),
  quotation
});

export const runMasterQuotation = webMethod(Permissions.SiteMember, operate);
const orderReview = createMasterSalesOrderReview({
  readIdentity: readManagedStaffIdentity,
  readCustomer: async customerId => (await read({ action: 'customer', customerId })).customer,
  request: createMasterSalesOrderRequester({ endpoint: source + 'masterSalesOrderReview', getSecret: getQuotationSecret }),
  readQuotes: scope => quotation.list(scope, undefined, { deferCosts: true }),
  readCosts: readQuotationCosts,
  readRate: async currency => (await readCurrentAdminFx([currency]))[0].rateToMyr
});
export const runMasterSalesOrderReview = webMethod(Permissions.SiteMember, orderReview);
