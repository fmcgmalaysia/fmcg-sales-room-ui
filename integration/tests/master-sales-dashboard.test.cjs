const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const load = require('./load-master-module.cjs');
const { createMasterQuotationActions } = load('masterQuotationAccess.js');
const { createMasterQuotationService } = load('masterQuotationService.js');

const staff = { title: 'STAFF-1', staffName: 'Example seller', staffStatus: 'ACTIVE',
  role: 'EMPLOYEE', staffAccess: { quotationAccess: 'EDIT' } };
const customer = { customerId: 'EXAMPLE', name: 'Example customer', assignedStaffId: staff.title,
  preferredCurrency: 'USD', quotationMode: 'WEB', webQuotationStatus: 'READY', accessStatus: 'ACTIVE' };

test('the signed FMCG read only sends active, scoped selections and buyer selection timestamps', async () => {
  const sourceOf = path => readFileSync(join(__dirname, '../../backend', path), 'utf8')
    .replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '');
  const now = Date.parse('2026-12-03T12:00:00Z');
  const selection = { customerId: customer.customerId, barcode: '9556001234567', ea: 24, selectedAt: new Date(now).toISOString() };
  const item = (id, fields = {}, actor = 'CUSTOMER_USER') => ({
    _id: id, customerId: customer.customerId, payload: { ...selection, selectedByType: actor }, ...fields
  });
  const saved = [item('buyer'), item('staff', {}, 'STAFF'), item('removed', { removed: true }),
    item('wrong-owner', { payload: { ...selection, customerId: 'OTHER' } })];
  const wixData = { query: () => ({
    hasSome(key, ids) { assert.deepEqual(Array.from(ids), [customer.customerId]); return this; },
    limit() { return this; },
    async find(options) {
      assert.equal(options.suppressAuth, true);
      return { items: saved, hasNext: () => false };
    }
  }) };
  const data = runInNewContext(sourceOf('masterWebQuotationData.js') + '\nreadMasterWebQuotationData', {
    wixData, createMasterQuoteProjection: () => null, matchesPublishedCartonPrice: () => false
  });
  const key = 'fixture-signing-key';
  const { createHmac, timingSafeEqual } = require('node:crypto');
  const { createMasterQuotationReader, createFmcgQuotationReader } = runInNewContext(
    sourceOf('masterQuoteTransport.js') + '\n({ createMasterQuotationReader, createFmcgQuotationReader })',
    { createHmac, timingSafeEqual, Buffer, URL }
  );
  const getSecret = async () => key;
  const receive = createFmcgQuotationReader({ getSecret, read: data, now: () => now });
  const read = createMasterQuotationReader({
    endpoint: 'https://www.fmcgmalaysia.com/_functions/masterWebQuotationRead', getSecret, now: () => now,
    async fetch(_url, input) {
      const result = await receive({ headers: input.headers, body: { text: async () => input.body } });
      return { ok: result.status === 200, json: async () => JSON.parse(result.body) };
    }
  });
  const result = await read({ action: 'dashboard-selections', customerIds: [customer.customerId] });
  assert.deepEqual(result.selections.map(row => [row.id, row.selectedAt]), [['buyer', now], ['staff', null]]);
  assert.deepEqual(Object.keys(result.selections[0]).sort(), ['barcode', 'customerId', 'ea', 'id', 'selectedAt', 'selectionEpoch']);
  await assert.rejects(read({ action: 'dashboard-selections', customerIds: [] }), /Invalid quotation data request/);
  await assert.rejects(read({ action: 'dashboard-selections', customerIds: Array(9).fill(customer.customerId) }), /Invalid quotation data request/);
  const invalid = await receive({ headers: {}, body: { text: async () => '' } });
  assert.equal(invalid.status, 401);
});

test('dashboard derives its scope from the bound staff and preserves the normal customer gate', async () => {
  let identity = staff;
  const denied = { ...customer, customerId: 'PRIVATE', assignedStaffId: 'STAFF-2' };
  const archived = { ...customer, customerId: 'ARCHIVED', lifecycleStatus: 'ARCHIVED' };
  const calls = [];
  const run = createMasterQuotationActions({
    readIdentity: async () => ({ record: identity }),
    readCustomers: async () => [customer, denied, archived],
    readCustomer: async id => [customer, denied, archived].find(row => row.customerId === id),
    readDashboard: async customers => {
      calls.push(customers.map(row => row.customerId));
      return [{ customerId: customer.customerId, awaiting: 3 }, { customerId: denied.customerId, awaiting: 90 }];
    }
  });
  assert.equal((await run('dashboard', 'PRIVATE')).accessDenied, true);
  assert.equal((await run('dashboard', '', { customerIds: ['PRIVATE'] })).accessDenied, true);
  const result = await run('dashboard', '');
  assert.equal(result.staffId, staff.title);
  assert.deepEqual(Array.from(result.summaries.map(row => row.customerId)), [customer.customerId]);
  assert.deepEqual(Array.from(calls[0]), [customer.customerId]);
  assert.equal((await run('dashboard-risk', 'PRIVATE')).accessDenied, true);
  identity = { ...staff, staffStatus: 'SUSPENDED' };
  assert.equal((await run('dashboard', '')).accessDenied, true);
  assert.equal(calls.length, 1);
});

test('the Wix dashboard call omits the unused argument across JSON transport', async () => {
  const source = readFileSync(join(__dirname, '../wix/master-quotations-bridge.js'), 'utf8').replace(/^export /gm, '');
  const connect = runInNewContext(source + '\nconnectMasterQuotationFrame');
  const run = createMasterQuotationActions({ readIdentity: async () => ({ record: staff }),
    readCustomers: async () => [customer], readDashboard: async () => [] });
  let listener, response;
  connect({ onMessage(fn) { listener = fn; }, postMessage(value) { response = value; } },
    (...args) => run(...JSON.parse(JSON.stringify(args))));
  await listener({ data: { type: 'MASTER_QUOTATION_REQUEST', action: 'dashboard', customerId: '',
    requestId: '10000000-0000-4000-8000-000000000001' } });
  assert.equal(response.ok, true);
  assert.equal(response.result.staffId, staff.title);
});

test('dashboard only counts active quotes and separates missing data from confirmed risk', async () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  const base = { customerId: customer.customerId, barcode: '9556001234567', ea: 100, selectionEpoch: '' };
  const priced = { mode: 'EA', value: 1, priceCtn: 100 };
  const selections = [
    { ...base, id: 'published', selectedAt: now - 5000 },
    { ...base, id: 'draft', selectedAt: null },
    { ...base, id: 'restored', selectionEpoch: '2026-12-02T00:00:00Z', selectedAt: now - 86400000 },
    { ...base, id: 'cost-not-known', ea: null, selectedAt: now - 8 * 86400000 },
    { ...base, id: 'boundary', selectedAt: null },
    { ...base, id: 'first-today', selectedAt: Date.parse('2026-12-02T16:00:00Z') },
    { ...base, id: 'before-today', selectedAt: Date.parse('2026-12-02T15:59:59Z') }
  ];
  const snapshots = new Map([
    ['published', { snapshot: { costMyr: 372, published: { ...priced, priceEa: 1, enabled: true, selectionEpoch: '' } } }],
    ['draft', { snapshot: { costMyr: 350, draft: priced } }],
    ['restored', { snapshot: { costMyr: 399, published: { ...priced, priceEa: 1, enabled: true, selectionEpoch: '' }, draft: priced } }],
    ['cost-not-known', { snapshot: { draft: priced } }],
    ['boundary', { snapshot: { costMyr: 368.016, draft: priced } }]
  ]);
  const newDraft = new Map([['draft', { selectionEpoch: '', draft: priced, cost: { costMyr: 380 } }]]);
  let costReads = 0;
  const service = createMasterQuotationService({ revisions: { latestFor: async () => snapshots },
    currentDrafts: { latestFor: async () => newDraft }, readCurrentCosts: async () => { costReads++; return {}; } });
  const [summary] = await service.dashboard([customer], selections, new Map([['USD', 4]]), now);
  assert.deepEqual({ ...summary }, {
    customerId: customer.customerId, name: customer.name, awaiting: 6, riskPending: 4,
    newToday: 2, latestSelectionAt: now - 5000
  });
  assert.equal(costReads, 0);
  const [risk] = await service.dashboard([customer], selections, new Map([['USD', 4]]), now, { checkRisk: true });
  assert.deepEqual({ ...risk }, { customerId: customer.customerId, risk: 2, unverifiedRisk: 1 });
  assert.equal(costReads, 1);
  const [noFx] = await service.dashboard([customer], selections, new Map(), now, { checkRisk: true });
  assert.equal(noFx.risk, 0);
  assert.equal(noFx.unverifiedRisk, 4);
  await assert.rejects(service.dashboard([customer], [{ ...base, customerId: 'PRIVATE' }], new Map()), /scope/);
});

test('browser dashboard opens the matching customer and jumps to the matching quotation row', async () => {
  const { chromium } = require(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
  const html = readFileSync(join(__dirname, '../wix/master-quotations-20261126-account.inline.html'), 'utf8');
  const outer = 'https://www.ltpos.ai/quotation-test';
  const embedded = 'https://fixture.invalid/quotation-workroom';
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const width of [1440, 768, 550, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(8000);
      if (width === 1440) await page.clock.install();
      const requests = [];
      let sawRiskRefresh;
      const riskRefresh = new Promise(resolve => { sawRiskRefresh = resolve; });
      let awaiting = 40;
      let failActivity = false;
      let denyActivity = false;
      let finishRisk;
      const riskGate = new Promise(resolve => { finishRisk = resolve; });
      const aster = { ...customer, name: 'Aster Imports' };
      const other = { ...customer, customerId: 'OTHER', name: 'Coral Distribution' };
      const row = { id: 'product-one', name: 'Example product', barcode: '9556001234567', packing: '24 EA', ea: 24,
        costMyr: 102, draft: { mode: 'EA', value: 1, priceCtn: 24 }, revision: 0, selectionEpoch: '' };
      await page.exposeFunction('dashboardFixture', ({ action, customerId }) => {
        requests.push([action, customerId]);
        const identity = { staffId: staff.title, staffName: staff.staffName };
        if (action === 'customers') return { ...identity, customers: [other, aster] };
        if (action === 'dashboard' && denyActivity) return { accessDenied: true };
        if (action === 'dashboard' && failActivity) return { failed: true };
        if (action === 'dashboard') return { ...identity, asOf: Date.parse('2026-12-03T03:00:00Z'),
          summaries: [{ customerId: aster.customerId, awaiting, riskPending: 7, newToday: 32,
            latestSelectionAt: Date.parse('2026-12-03T02:12:00Z') },
          { customerId: other.customerId, awaiting: 8, riskPending: 2, newToday: 0,
            latestSelectionAt: Date.parse('2026-12-02T07:28:00Z') }] };
        if (action === 'dashboard-risk') {
          if (requests.filter(([type, id]) => type === 'dashboard-risk' && id === aster.customerId).length > 1) sawRiskRefresh();
          return riskGate.then(() => customerId === other.customerId
            ? { staffId: identity.staffId, invalid: true }
            : { ...identity, customerId, risk: 7, unverifiedRisk: 0 });
        }
        if (action === 'quotes') return { ...identity, customer: { ...(customerId === customer.customerId ? aster : other), rateToMyr: 4.5 },
          canEdit: true, canPublish: true, rows: customerId === customer.customerId ? [row] : [] };
        return { ...identity, rows: [], counts: [], items: [] };
      });
      const parent = `<meta name="viewport" content="width=device-width"><body style="margin:0"><iframe style="width:100%;height:100vh;border:0" src="${embedded}"></iframe><script>
        onmessage=async ({data,source,origin}) => {
          if(data.type==='MASTER_REPORT_REQUEST'){
            const empty={orders:0,netSalesCents:0,grossProfitCents:0,margin:null,customers:[]};
            const company=data.input?.company;
            const result=!data.input ? {companies:['NCT','GHR']} : {scope:'company',report:{company,year:data.input.year,
              attributionReview:[],annual:empty,months:Array(12).fill(empty),quarters:Array(4).fill(empty)}};
            source.postMessage({type:'MASTER_REPORT_RESULT',requestId:data.requestId,result},origin);
            return;
          }
          if(data.type!=='MASTER_QUOTATION_REQUEST')return;
          const result=await dashboardFixture(data);
          source.postMessage({...data,type:'MASTER_QUOTATION_RESULT',ok:!result.accessDenied&&!result.failed,
            accessDenied:result.accessDenied,result},origin);
        };
      </script>`;
      await page.route('**/*', route => route.request().url() === outer
        ? route.fulfill({ contentType: 'text/html', body: parent }) : route.request().url() === embedded
          ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
      await page.goto(outer);
      const frame = page.frameLocator('iframe');
      await frame.getByRole('heading', { name: 'Coral Distribution', exact: true }).waitFor();
      await frame.getByRole('button', { name: 'Reports', exact: true }).click();
      await frame.getByText('Company performance', { exact: true }).waitFor();
      await frame.getByLabel('Company', { exact: true }).selectOption('GHR');
      await frame.getByText('No invoiced sales in this period.', { exact: true }).waitFor();
      await frame.getByRole('button', { name: 'Quotations', exact: true }).click();
      await frame.getByRole('heading', { name: 'Coral Distribution', exact: true }).waitFor();
      await frame.getByRole('button', { name: 'Open Sales Dashboard', exact: true }).click();
      await frame.getByRole('heading', { name: 'Sales Dashboard', exact: true }).waitFor();
      await frame.getByText('Today 10:12', { exact: true }).waitFor();
      await frame.getByText('Yesterday 15:28', { exact: true }).waitFor();
      assert.deepEqual(await frame.locator('#sales-dashboard-list th').allTextContents(),
        ['Customer', 'Awaiting', 'High risk', 'Action']);
      assert.deepEqual(await frame.locator('#sales-dashboard-summary strong').allTextContents(),
        ['—', '48 SKUs across 2 customers', '32 SKUs today']);
      assert.equal(await frame.getByRole('button', { name: 'Open Quotation for Aster Imports' }).count(), 1);
      assert.equal(await frame.locator('#sales-dashboard').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      assert.equal(await frame.locator('#sales-dashboard-list').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      if (process.env.SALES_DASHBOARD_SCREENSHOTS) {
        await page.screenshot({ path: join(process.env.SALES_DASHBOARD_SCREENSHOTS, 'sales-dashboard-priority-candidate-' + width + '.png') });
      }
      await frame.getByRole('button', { name: /New buyer selections 32/ }).click();
      await frame.getByRole('heading', { name: 'New buyer selections', exact: true }).waitFor();
      assert.equal(await frame.locator('#sales-dashboard-list tbody tr:visible').count(), 1);
      finishRisk();
      await frame.getByText(/2 unverified/).first().waitFor();
      assert.equal(await frame.locator('#sales-dashboard-list tbody tr:visible').count(), 1);
      await frame.getByRole('button', { name: /Awaiting quote 48/ }).click();
      assert.equal(await frame.locator('#sales-dashboard-list tbody tr:visible').count(), 2);
      if (width === 1440) {
        await frame.locator('#sales-dashboard-list').evaluate(el => { el.style.minHeight = '130vh'; });
        await frame.locator('main').evaluate(el => { el.scrollTop = 250; });
        assert.equal(await frame.locator('main').evaluate(el => el.scrollTop), 250);
        await frame.getByRole('button', { name: 'Quotations', exact: true }).click();
        await frame.getByRole('button', { name: 'Open Sales Dashboard', exact: true }).click();
        assert.equal(await frame.locator('main').evaluate(el => el.scrollTop), 250);
        assert.equal(await frame.locator('#sales-dashboard-queue-heading').textContent(), 'Awaiting quote');
        assert.equal(requests.filter(([action]) => action === 'dashboard').length, 1);
      }
      await frame.getByRole('button', { name: 'Review quotes', exact: true }).click();
      await frame.getByRole('heading', { name: 'Aster Imports', exact: true }).waitFor();
      await frame.locator('[data-quote-target="risk"]').waitFor();
      await frame.getByRole('button', { name: 'Dashboard', exact: true }).click();
      assert.equal(await frame.locator('#sales-dashboard-queue-heading').textContent(), 'Awaiting quote');
      assert.equal(await frame.getByRole('region', { name: 'High-risk quotes' }).locator('strong').textContent(), '7 quotes');
      assert.equal(requests.filter(([action]) => action === 'dashboard-risk').length, 2);
      await frame.getByRole('button', { name: 'Open Quotation for Aster Imports' }).click();
      await frame.locator('[data-quote-target="awaiting"]').waitFor();
      assert.deepEqual(requests.filter(([action]) => action === 'dashboard' || action === 'quotes'),
        [['quotes', other.customerId], ['dashboard', ''], ['quotes', customer.customerId], ['quotes', customer.customerId]]);
      if (width === 1440) {
        await frame.getByRole('button', { name: 'Dashboard', exact: true }).click();
        awaiting = 42;
        await page.clock.fastForward(61_000);
        await frame.getByRole('button', { name: /Awaiting quote 50/ }).waitFor();
        assert.equal(requests.filter(([action]) => action === 'dashboard').length, 2);
        assert.equal(requests.filter(([action, id]) => action === 'dashboard-risk' && id === aster.customerId).length, 1);
        failActivity = true;
        await frame.getByRole('button', { name: 'Refresh', exact: true }).click();
        await frame.getByText(/Update unavailable/).waitFor();
        assert.equal(await frame.getByRole('button', { name: /Awaiting quote 50/ }).isVisible(), true);
        failActivity = false;
        await page.clock.fastForward(301_000);
        await frame.getByText(/Update unavailable/).waitFor({ state: 'hidden' });
        await riskRefresh;
        assert.equal(await frame.getByRole('button', { name: /Awaiting quote 50/ }).isVisible(), true);
        denyActivity = true;
        await frame.getByRole('button', { name: 'Refresh', exact: true }).click();
        await frame.getByText('Dashboard access could not be confirmed.', { exact: true }).waitFor();
        assert.equal(await frame.locator('#sales-dashboard-list tbody tr').count(), 0);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
