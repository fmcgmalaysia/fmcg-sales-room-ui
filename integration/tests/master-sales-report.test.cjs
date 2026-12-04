const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { projectMasterSalesReport } = require('./load-master-module.cjs')('masterSalesReportProjection.js');
const { createMasterSalesReportReader } = require('./load-master-module.cjs')('masterSalesReportAccess.js');
const { readMasterReportActivity } = require('./load-master-module.cjs')('masterSalesReportLedger.js', {
  'purchaseProjection.js': { PURCHASE_COLLECTIONS: { NCT: { activity: 'NCTActivity' }, GHR: { activity: 'NCTActivity1' } } }
});

function invoice({ id, customerId, orderId, date, cartons, value, unitCost, company = 'NCT', currency = 'MYR', rate = 1 }) {
  const sources = [{ sourceTaskId: id + '-stock', quantity: cartons }];
  const line = { taskId: id + '-line', orderId, quantity: cartons, sources };
  const base = { id, company, customerId, currency, lines: [line] };
  const event = (title, beforeRevision, shipment) => ({ title, description: id, action: 'CUSTOMER_SHIPMENT_CHANGED',
    result: 'SAVED', activityTime: date + 'T12:00:00Z', details: { beforeRevision, shipment } });
  return [
    event(id + '-request', '', { ...base, status: 'REQUESTED' }),
    event(id + '-issued', id + '-request', { ...base, status: 'INVOICED',
      lines: [{ ...line, costSources: unitCost === undefined ? [] : [{ ...sources[0], netCostCtn: unitCost }] }],
      invoice: { number: id, date, amountCents: value, currency, rateToMyr: rate, byStaffId: 'SUPPORT' } })
  ];
}

function credit({ id, customerId, date, value, invoiceId, currency = 'MYR' }) {
  return { action: 'CUSTOMER_ACCOUNT_DOCUMENT_SAVED', result: 'SAVED', details: { document: {
    id, company: 'NCT', type: 'SALES_CN', customerId, number: id, date, amountCents: value, currency,
    fileId: id + '-file', sha256: id + '-hash', byStaffId: 'FINANCE',
    allocations: invoiceId ? [{ invoiceId, amountCents: value }] : []
  } } };
}

const makeKey = (customerId, orderId) => JSON.stringify(['NCT', customerId, orderId]);
const nov = invoice({ id: 'AV-1', customerId: 'AVATA', orderId: 'ORDER-AVATA', date: '2026-11-18',
  cartons: 7, value: 70000, unitCost: 50 });
const dec = invoice({ id: 'AV-2', customerId: 'AVATA', orderId: 'ORDER-AVATA', date: '2026-12-04',
  cartons: 3, value: 30000, unitCost: 55 });
const other = invoice({ id: 'AL-1', customerId: 'ALAMAK', orderId: 'ORDER-ALAMAK', date: '2026-12-06',
  cartons: 4, value: 48000, unitCost: 62.5 });
const adjustment = credit({ id: 'CR-1', customerId: 'AVATA', date: '2026-12-12', value: 5000, invoiceId: 'AV-1' });
const ownerMap = new Map([[makeKey('AVATA', 'ORDER-AVATA'), 'FIRST-SELLER']]);
const baseline = { company: 'NCT', year: 2026, transactionOwners: ownerMap };

test('the MASTER ledger adapter scopes the collection and reads complete saved document chains over pages', async () => {
  const pages = [
    { items: [nov[0]], hasNext: () => true, next: async () => pages[1] },
    { items: [nov[1]], hasNext: () => false }
  ];
  const collections = [], predicates = [];
  const query = {
    eq(key, value) { predicates.push([key, value]); return this; },
    or() { return this; }, and() { return this; },
    ascending(key) { assert.equal(key, '_id'); return this; },
    limit(value) { assert.equal(value, 1000); return this; },
    async find(options) { assert.ok(options.suppressAuth && options.consistentRead); return pages[0]; }
  };
  const wixData = { query(collection) { collections.push(collection); return query; } };
  await assert.rejects(() => readMasterReportActivity(wixData, 'INVALID'));
  assert.deepEqual(collections, []);
  const activity = await readMasterReportActivity(wixData, 'GHR');
  assert.deepEqual([...new Set(collections)], ['NCTActivity1']);
  assert.deepEqual(predicates, [['result', 'SAVED'], ['action', 'CUSTOMER_SHIPMENT_CHANGED'],
    ['action', 'CUSTOMER_ACCOUNT_DOCUMENT_SAVED'], ['action', 'CUSTOMER_ACCOUNT_ALLOCATION_SAVED'],
    ['action', 'SUPPORT_DOCUMENT_UPLOADED']]);
  assert.deepEqual(Array.from(activity, row => row.title), ['AV-1-request', 'AV-1-issued']);
});

test('Sales Reports use invoice date, split purchase sources and distinct order IDs across periods', () => {
  const report = projectMasterSalesReport({ ...baseline, scope: { type: 'company' }, activity: [...nov, ...dec, ...other] });
  assert.equal(report.annual.netSalesCents, 148000);
  assert.equal(report.annual.grossProfitCents, 71500);
  assert.equal(report.annual.orders, 2);
  assert.equal(report.annual.customers[0].customerId, 'AVATA');
  assert.equal(report.annual.customers[0].orders, 1);
  assert.equal(report.months[10].netSalesCents, 70000);
  assert.equal(report.months[11].netSalesCents, 78000);
  assert.equal(report.quarters[3].orders, 2);
  assert.equal(report.attributionPending, 1);
});

test('personal Reports follow saved transaction ownership and never credit the invoice issuer', () => {
  const activity = [...nov, ...dec, ...other, adjustment];
  const report = projectMasterSalesReport({ ...baseline, scope: { type: 'personal', staffId: 'FIRST-SELLER' }, activity });
  assert.equal(report.annual.netSalesCents, 95000);
  assert.equal(report.annual.grossProfitCents, null);
  assert.equal(report.annual.profitPending, 1);
  assert.equal(report.months[10].grossProfitCents, 35000);
  assert.equal(report.months[11].netSalesCents, 25000);
  assert.deepEqual(Array.from(report.annual.customers, row => row.customerId), ['AVATA']);
  const otherStaff = projectMasterSalesReport({ ...baseline, scope: { type: 'personal', staffId: 'SUPPORT' }, activity });
  assert.equal(otherStaff.annual.orders, 0);
  assert.equal(otherStaff.annual.customers.length, 0);
});

test('unknown adjustment FX and missing invoice costs remain pending instead of using present-day FX or zero', () => {
  const foreign = invoice({ id: 'USD-1', customerId: 'ALAMAK', orderId: 'ORDER-USD', date: '2026-11-10',
    cartons: 3, value: 10000, currency: 'USD', rate: 4.2 });
  const foreignCredit = credit({ id: 'USD-CN', customerId: 'ALAMAK', date: '2026-12-12',
    value: 1000, invoiceId: 'USD-1', currency: 'USD' });
  const report = projectMasterSalesReport({ ...baseline, scope: { type: 'company' }, activity: [...foreign, foreignCredit] });
  assert.equal(report.months[10].netSalesCents, 42000);
  assert.equal(report.months[10].grossProfitCents, null);
  assert.equal(report.months[11].netSalesCents, null);
  assert.equal(report.annual.salesPending, 1);
  assert.equal(report.annual.profitPending, 2);
});

test('legacy invoices without an order reference leave order totals pending', () => {
  const legacy = invoice({ id: 'LEGACY', customerId: 'AVATA', date: '2026-10-10',
    cartons: 1, value: 10000, unitCost: 40 });
  const report = projectMasterSalesReport({ ...baseline, scope: { type: 'company' }, activity: [...nov, ...legacy] });
  assert.equal(report.annual.netSalesCents, 80000);
  assert.equal(report.annual.knownOrders, 1);
  assert.equal(report.annual.orders, null);
  assert.equal(report.annual.orderIdentityPending, 1);
  assert.equal(report.attributionPending, 1);
});

test('Reports rejects quotation-only access, another company and client-supplied ownership before reading the ledger', async () => {
  const staff = { title: 'FIRST-SELLER', staffStatus: 'ACTIVE', role: 'EMPLOYEE' };
  let record = { ...staff, staffAccess: { quotationAccess: 'EDIT', companyIds: ['NCT'] } };
  const reads = [];
  const read = createMasterSalesReportReader({
    readIdentity: async () => ({ record }),
    readLedger: async company => { reads.push(company); return [...nov, ...dec, ...other]; },
    readTransactionOwners: async () => ownerMap
  });
  assert.equal((await read({ company: 'NCT', year: 2026 })).accessDenied, true);
  record = { ...staff, staffAccess: { performanceAccess: 'VIEW', companyIds: ['NCT'] } };
  assert.equal((await read({ company: 'GHR', year: 2026 })).accessDenied, true);
  assert.equal((await read({ company: 'NCT', year: 2026, staffId: 'SUPPORT' })).accessDenied, true);
  assert.deepEqual(reads, []);
  const personal = await read({ company: 'NCT', year: 2026 });
  assert.equal(personal.scope, 'personal');
  assert.deepEqual(Array.from(personal.report.annual.customers, row => row.customerId), ['AVATA']);
  record = { ...staff, role: 'SUPER ADMIN' };
  const company = await read({ company: 'NCT', year: 2026 });
  assert.equal(company.scope, 'company');
  assert.equal(company.report.annual.customers.length, 2);
});

test('two sellers retain their own orders after an AVATA handover and reconcile to Finance including unattributed sales', async () => {
  const handover = invoice({ id: 'AV-3', customerId: 'AVATA', orderId: 'ORDER-NEW', date: '2026-12-07',
    cartons: 2, value: 20000, unitCost: 60 });
  const unassigned = invoice({ id: 'OLD-1', customerId: 'LEGACY', orderId: 'ORDER-OLD', date: '2026-12-07',
    cartons: 1, value: 10000, unitCost: 40 });
  const activity = [...nov, ...dec, ...other, ...handover, ...unassigned];
  const historical = new Map([...ownerMap, [makeKey('ALAMAK', 'ORDER-ALAMAK'), 'SECOND-SELLER'],
    [makeKey('AVATA', 'ORDER-NEW'), 'SECOND-SELLER']]);
  const request = { company: 'NCT', year: 2026 };
  const readAs = (staffId, role, customerAccess) => createMasterSalesReportReader({
    readIdentity: async () => ({ record: { title: staffId, staffStatus: 'ACTIVE', role,
      staffAccess: { performanceAccess: 'VIEW', companyIds: ['NCT'], customerAccess } } }),
    readLedger: async () => activity,
    readTransactionOwners: async () => historical
  })(request);
  const [first, second, boss] = await Promise.all([readAs('FIRST-SELLER', 'EMPLOYEE', {}),
    readAs('SECOND-SELLER', 'EMPLOYEE', { AVATA: 'EDIT' }), readAs('BOSS', 'SUPER ADMIN', {})]);
  function check(summary, sales, profit, orders) {
    assert.equal(summary.netSalesCents, sales);
    assert.equal(summary.grossProfitCents, profit);
    assert.equal(summary.orders, orders);
    assert.equal(summary.margin, sales ? profit / sales : null);
  }
  check(first.report.annual, 100000, 48500, 1);
  check(first.report.months[10], 70000, 35000, 1);
  check(first.report.months[11], 30000, 13500, 1);
  check(first.report.quarters[3], 100000, 48500, 1);
  check(second.report.annual, 68000, 31000, 2);
  check(boss.report.annual, 178000, 85500, 4);
  check(boss.report.quarters[3], 178000, 85500, 4);
  assert.equal(boss.report.attributionPending, 1);
  const [pending] = boss.report.attributionReview;
  assert.equal(pending.invoiceNumber, 'OLD-1');
  assert.equal(pending.orderIds[0], 'ORDER-OLD');
  assert.equal(pending.reason, 'Salesperson unconfirmed');
  const detail = data => Object.fromEntries(data.report.annual.customers.map(row =>
    [row.customerId, [row.netSalesCents, row.grossProfitCents, row.orders]]));
  assert.deepEqual(detail(first), { AVATA: [100000, 48500, 1] });
  assert.deepEqual(detail(second), { AVATA: [20000, 8000, 1], ALAMAK: [48000, 23000, 1] });
  assert.deepEqual(detail(boss), { AVATA: [120000, 56500, 2], ALAMAK: [48000, 23000, 1], LEGACY: [10000, 6000, 1] });
  for (const personal of [first, second]) {
    assert.equal(personal.scope, 'personal');
    assert.doesNotMatch(JSON.stringify(personal), /LEGACY|OLD-1|ORDER-OLD|attributionPending|attributionReview/);
  }
  assert.doesNotMatch(JSON.stringify(first), /ALAMAK/);
  assert.equal(boss.scope, 'company');
  if (process.env.REPORT_QA_PREVIEW_DIR) {
    const template = fs.readFileSync(path.join(__dirname, '../wix/master-sales-reports-view.inline.html'), 'utf8');
    const render = fs.readFileSync(path.join(__dirname, '../wix/master-sales-reports-view.js'), 'utf8').replace(/^export /gm, '');
    for (const [name, response] of [['Company', boss], ['Seller-A', first], ['Seller-B', second]]) {
      const payload = JSON.stringify(response.report).replace(/</g, '\\u003c');
      fs.writeFileSync(path.join(process.env.REPORT_QA_PREVIEW_DIR, 'reports-qa-' + name + '.html'),
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Reports QA · ' +
        name + '</title>' + template + '<script>' + render +
        '\nmountMasterSalesReports(document.querySelector("#master-sales-reports"),' + payload +
        ',{scopeLabel:"Test data · ' + name + '"});</script>');
    }
  }
});

test('Reports layout reads the ledger projection and keeps pending or negative results visible', async () => {
  const { chromium } = require(path.join(require('node:os').homedir(),
    '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
  const largeCredit = credit({ id: 'CR-2', customerId: 'AVATA', date: '2026-12-15', value: 40000, invoiceId: 'AV-1' });
  const report = projectMasterSalesReport({ ...baseline, scope: { type: 'personal', staffId: 'FIRST-SELLER' },
    activity: [...nov, ...dec, ...other, largeCredit] });
  const template = fs.readFileSync(path.join(__dirname, '../wix/master-sales-reports-view.inline.html'), 'utf8');
  const renderer = fs.readFileSync(path.join(__dirname, '../wix/master-sales-reports-view.js'), 'utf8').replace(/^export /gm, '');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent('<meta name="viewport" content="width=device-width">' + template);
      await page.addScriptTag({ content: renderer });
      await page.evaluate(data => mountMasterSalesReports(document.getElementById('master-sales-reports'), data,
        { scopeLabel: 'My performance', customerName: id => id === 'AVATA' ? 'AVATA <Example>' : id }), report);
      assert.match(await page.locator('#report-kpis').innerText(), /MYR 600\.00/);
      assert.match(await page.locator('#report-status').innerText(), /awaiting Finance verification/);
      await page.getByRole('button', { name: 'Dec Net sales MYR -100.00', exact: true }).click();
      assert.match(await page.locator('#report-chart-selection').innerText(), /Dec · Net sales MYR -100\.00/);
      assert.equal(await page.getByRole('button', { name: 'Dec Gross profit unverified', exact: true }).count(), 1);
      await page.getByRole('button', { name: 'Quarterly', exact: true }).click();
      await page.getByRole('button', { name: 'Q4 2026', exact: true }).click();
      assert.equal(await page.locator('#report-period').innerText(), 'Oct–Dec 2026');
      await page.getByRole('button', { name: 'By customer', exact: true }).click();
      assert.match(await page.locator('#report-customer-rows').innerText(), /AVATA <Example>/);
      assert.equal(await page.getByText('ALAMAK', { exact: true }).count(), 0);
      assert.equal(await page.locator('#report-attribution').isVisible(), false);
      assert.equal(await page.locator('#master-sales-reports').evaluate(root => root.scrollWidth > root.clientWidth + 1), false);
      const manager = projectMasterSalesReport({ ...baseline, scope: { type: 'company' }, activity: [...nov, ...other] });
      await page.setContent('<meta name="viewport" content="width=device-width">' + template);
      await page.evaluate(data => mountMasterSalesReports(document.getElementById('master-sales-reports'), data,
        { scopeLabel: 'Company performance' }), manager);
      await page.locator('#report-attribution-label').click();
      assert.match(await page.locator('#report-attribution-rows').innerText(), /ALAMAK[\s\S]*AL-1[\s\S]*ORDER-ALAMAK[\s\S]*Salesperson unconfirmed/);
      await page.close();
    }
  } finally { await browser.close(); }
});
