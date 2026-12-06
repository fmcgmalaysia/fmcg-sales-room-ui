const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '../..');
const file = name => fs.readFileSync(path.join(root, name), 'utf8');
const json = value => JSON.parse(JSON.stringify(value));
const requestId = '0e2ba2bc-06de-48b8-9ea2-a37f04b2da94';
const customerA = { customerId: 'QA-A', actorType: 'CUSTOMER_USER', actorUserId: 'BUYER-1', actorName: 'Buyer One', email: 'qa@example.test' };
const customerB = { ...customerA, customerId: 'QA-B' };
const epoch = Date.now();

function createStore() {
  const rows = new Map();
  const query = () => {
    const conditions = [];
    let count = 500;
    let direction = 1;
    const add = (field, op, value) => {
      conditions.push(item => op(item[field], value));
      return chain;
    };
    const page = (items, offset) => ({
      items: items.slice(offset, offset + count),
      hasNext: () => offset + count < items.length,
      next: async () => page(items, offset + count)
    });
    const chain = {
      hasSome: (field, ids) => add(field, (actual, expected) => expected.includes(actual), ids),
      ge: (field, value) => add(field, (actual, expected) => actual >= expected, value),
      le: (field, value) => add(field, (actual, expected) => actual <= expected, value),
      lt: (field, value) => add(field, (actual, expected) => actual < expected, value),
      descending: () => { direction = -1; return chain; },
      ascending: () => chain,
      limit: value => { count = value; return chain; },
      find: async () => page([...rows.values()].filter(item => conditions.every(match => match(item)))
        .sort((first, second) => direction * (first.occurredAt - second.occurredAt)), 0)
    };
    return chain;
  };
  const wixData = {
    query,
    async insert(collection, row) {
      assert.equal(collection, 'BuyerExcelActivity');
      if (rows.has(row._id)) throw Error('Duplicate');
      rows.set(row._id, row);
    },
    async get(collection, id) { return rows.get(id); },
    async bulkRemove(collection, ids) { for (const id of ids) rows.delete(id); }
  };
  const body = file('backend/buyerExcelActivity.js').replace(/^import .*;\r?$/gm, '').replaceAll('export async', 'async');
  const functions = vm.runInNewContext(body + '\n({writeBuyerExcelActivity,readBuyerExcelActivity,removeExpiredBuyerExcelActivity})',
    { wixData, createHash, console });
  return { ...functions, rows };
}

test('parallel retries insert once, two linked companies get separate records, and staff is excluded', async () => {
  const store = createStore();
  const write = store.writeBuyerExcelActivity;
  await Promise.all([write(customerA, requestId), write(customerA, requestId.toUpperCase())]);
  assert.equal(await write({ ...customerA, actorType: 'ADMIN' }, requestId), false);
  assert.equal(await write({ ...customerA, actorType: 'STAFF' }, requestId), false);
  assert.equal(await write(customerA, { customerId: 'QA-B' }), false);
  await write({ ...customerB, actorName: customerB.email }, requestId);
  const a = await store.readBuyerExcelActivity(['QA-A']);
  const b = await store.readBuyerExcelActivity(['QA-B']);
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  assert.equal(a[0].buyerName, 'Buyer One');
  assert.equal(b[0].buyerName, '');
  assert.deepEqual(Object.keys([...store.rows.values()][0]).sort(), ['_id', 'buyerName', 'customerId', 'occurredAt']);
});

test('activity is scoped, paginated and limited to 30 days', async () => {
  const store = createStore();
  for (let i = 0; i < 501; i++) store.rows.set(String(i), { _id: String(i), customerId: 'QA-A', occurredAt: new Date(epoch - i), buyerName: 'A' });
  store.rows.set('old', { _id: 'old', customerId: 'QA-A', occurredAt: new Date(epoch - 31 * 86400000) });
  store.rows.set('other', { _id: 'other', customerId: 'QA-B', occurredAt: new Date(epoch) });
  assert.equal((await store.readBuyerExcelActivity(['QA-A'], epoch)).length, 501);
  assert.equal((await store.readBuyerExcelActivity([], epoch)).length, 0);
  await store.removeExpiredBuyerExcelActivity();
  assert.equal(store.rows.has('old'), false);
  assert.equal(store.rows.has('other'), true);
  assert.equal(store.rows.size, 502);
});

test('native click sends activity in the background, including when the recorder fails', async () => {
  const source = file('buyer-room/wix/buyer-room-page.js');
  const content = source.slice(source.indexOf('downloadButton.onClick('), source.indexOf('  let workspaceRefreshPromise'));
  let action;
  const recorded = [];
  const refreshes = [];
  const context = {
    downloadButton: { onClick(callback) { action = callback; } },
    selectionDownloadUrl: '/already-prepared.xlsx',
    activeDownloadExpiresAt: epoch + 60000,
    assistCustomerId: '',
    activeBuyerRoomView: 'my',
    downloadOccluders: new Set(),
    companyAccess: { blocked: false },
    buyerScope: () => ({ buyerCompanyId: 'QA-A' }),
    recordBuyerSelectionDownloadRequest(id, scope) {
      recorded.push([id, scope]);
      throw Error('Temporary telemetry failure');
    },
    setTimeout: (_callback, time) => refreshes.push(time),
    prepareSelectionDownload: value => refreshes.push(value),
    crypto: { randomUUID: () => requestId },
    console: { warn() {} }
  };
  vm.runInNewContext(content, context);
  assert.deepEqual(recorded, []);
  action();
  assert.deepEqual(refreshes, [1500]);
  assert.deepEqual(recorded, []);
  await Promise.resolve();
  assert.deepEqual(json(recorded), [[requestId, { buyerCompanyId: 'QA-A' }]]);
  context.assistCustomerId = 'QA-A';
  action();
  context.assistCustomerId = '';
  context.activeDownloadExpiresAt = epoch - 1;
  action();
  await Promise.resolve();
  assert.equal(recorded.length, 1);
  assert.deepEqual(refreshes, [1500, 1500, true]);
});

test('Sales Room timeline displays the same time without borrowing the login time zone', () => {
  const code = file('tools/master-mobile-chrome/files/sales-room-20261125-company-consent.html');
  const start = code.indexOf('function buyerActivityEvents(');
  const stop = code.indexOf('function buyerEventTime(', start);
  const read = vm.runInNewContext(code.slice(start, stop) + 'buyerActivityEvents', { confirmedOrders: [] });
  const [event] = read({ customerId: 'QA-A', buyerExcelActivity: [{ occurredAt: epoch, buyerName: 'Buyer One' }] });
  assert.equal(event.time.getTime(), epoch);
  assert.equal(event.title, 'Excel download requested');
  assert.equal(event.detail, 'Buyer One');
  assert.equal(event.buyerSignIn, null);
});

test('MASTER receives only the latest download for each permitted customer and preserves the login sample', async () => {
  const code = file('integration/backend/masterQuotation.web.js');
  const start = code.indexOf('  async readDashboard(');
  const stop = code.indexOf('  readPurchaseHistory:', start);
  const validate = vm.runInNewContext('({' + code.slice(start, stop) + '}).readDashboard', {
    read: async () => ({
      selections: [],
      buyerSignIn: { customerId: 'QA-A', loginAt: '2026-12-06T10:00:00Z', timeZone: 'Asia/Kuala_Lumpur', countryCode: 'MY' },
      buyerExcelActivity: [
        { customerId: 'DENIED', occurredAt: epoch + 1, buyerName: 'Restricted' },
        { customerId: 'QA-A', occurredAt: epoch, buyerName: 'Buyer One' },
        { customerId: 'QA-A', occurredAt: epoch - 60000, buyerName: 'Earlier' }
      ]
    }),
    readCurrentAdminFx: async () => [],
    quotation: { dashboard: async customers => customers }
  });
  const rows = await validate([{ customerId: 'QA-A' }, { customerId: 'QA-B' }], epoch);
  assert.deepEqual(json(rows[0].latestExcelDownload), { occurredAt: epoch, buyerName: 'Buyer One' });
  assert.equal(rows[0].buyerSignIn.countryCode, 'MY');
  assert.equal(rows[1].latestExcelDownload, undefined);
  assert.equal((await validate([{ customerId: 'QA-A' }], epoch, true))[0].latestExcelDownload, undefined);
});

test('the FMCG dashboard projection reads the same record with only the supplied company scope', async () => {
  const store = createStore();
  await store.writeBuyerExcelActivity(customerA, requestId);
  await store.writeBuyerExcelActivity(customerB, requestId);
  const code = file('backend/masterWebQuotationData.js').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '');
  const read = vm.runInNewContext(code + '\nreadMasterWebQuotationData', {
    readBuyerExcelActivity: store.readBuyerExcelActivity,
    createMasterQuoteProjection: () => null,
    wixData: {
      query(collection) {
        assert.ok(['WixBuyerListItems', 'BuyerLoginRegionPilot'].includes(collection));
        return {
          hasSome() { return this; },
          eq() { return this; },
          limit() { return this; },
          find: async () => ({ items: [], hasNext: () => false })
        };
      }
    }
  });
  const result = await read({ action: 'dashboard-selections', customerIds: ['QA-A'] });
  assert.deepEqual(json(result.buyerExcelActivity), json(await store.readBuyerExcelActivity(['QA-A'])));
  assert.equal(result.buyerExcelActivity.length, 1);
});

test('MASTER timeline renders the plain event, buyer name and MYT timestamp without rendering HTML from the name', () => {
  const code = file('integration/wix/master-quotations-20261126-account.inline.html');
  const filter = code.slice(code.indexOf('    const activity = summaries.flatMap'), code.indexOf("    const counts = ['awaiting', 'risk'"));
  const renderStart = code.indexOf("    $('#sales-dashboard-activity-list').innerHTML = activity.length");
  const render = code.slice(renderStart, code.indexOf("    $('.sales-dashboard-activity').hidden = false;", renderStart));
  const container = {};
  vm.runInNewContext(filter + render, {
    summaries: [{ customerId: 'QA-A', latestSelectionAt: null, latestExcelDownload: { occurredAt: epoch, buyerName: '<b>Buyer</b>' } }],
    asOf: epoch,
    permitted: new Map([['QA-A', 'Sample Company']]),
    escapeHtml: value => String(value).replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    dashboardSelectionTime: () => '18:35',
    $: () => container
  });
  assert.match(container.innerHTML, /18:35 MYT/);
  assert.match(container.innerHTML, /Excel download requested · &lt;b&gt;Buyer&lt;\/b&gt;/);
  assert.match(container.innerHTML, /Sample Company/);
});
