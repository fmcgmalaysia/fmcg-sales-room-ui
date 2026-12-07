const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const backend = read('backend/catalogueAuth.web.js');
const host = read('buyer-room/wix/buyer-room-page.js').replace(/^import .*\r?\n/gm, '');
const html = read('tools/master-mobile-chrome/files/buyer-room-20261125-company-entry.html');
const requestId = '00000000-0000-4000-8000-000000000201';
const customerId = 'CUS-QA';
const orderId = 'ORD-' + customerId + '-' + requestId.replace(/-/g, '').toUpperCase();
const confirmedAt = '2026-12-07T01:45:00.000Z';
const oldEdit = '2026-12-07T01:43:00.000Z';
const newEdit = '2026-12-07T01:46:00.000Z';

function buyerBackend() {
  const orders = new Map(), audit = new Map(), lines = new Map(), drafts = new Map();
  const writes = [];
  const tables = { orders, audit, lines, drafts };
  let retryItem = '';
  const candidates = Array.from({ length: 84 }, (_, index) => ({
    itemId: 'item-' + index, lineId: 'L-' + index, quantityCtn: index === 0 ? 52 : 17,
    qtyEditedAt: oldEdit, qtyEditedBy: 'QA'
  }));
  const order = { orderId, requestId, customerId, confirmedAt, isComplete: false, pendingLines: candidates,
    lineCount: candidates.length, requestFingerprint: JSON.stringify(candidates.map(row => [row.itemId, row.quantityCtn])) };
  for (const line of candidates) drafts.set(line.itemId, { ...line, orderQtyCtn: line.quantityCtn, customerId });

  const begin = backend.indexOf('async function finishBuyerOrder');
  const end = backend.indexOf('async function withBuyerSubmissionLock', begin);
  const nextId = backend.slice(backend.indexOf('function nextOrderId('), backend.indexOf('export const submitBuyerOrder'));
  const program = nextId + backend.slice(begin, end).replace(/^export /gm, '') +
    '\n({ finishBuyerOrder, getBuyerOrderSubmissionStatus, clearBuyerOrderDrafts })';
  const clone = value => value && structuredClone(value);
  const api = vm.runInNewContext(program, {
    BUYER_ORDER_COLLECTION: 'orders', BUYER_ORDER_AUDIT_COLLECTION: 'audit', BUYER_LINE_COLLECTION: 'lines',
    BUYER_LIST_COLLECTION: 'drafts', Permissions: { SiteMember: 'member' }, webMethod: (_, method) => method,
    normalize: value => String(value || '').trim(), quantity: Number, Date, console,
    payloadData: row => row?.payload || {},
    resolveBuyerContext: async (scope = customerId, permission) => {
      assert.equal(permission, 'SEND_ORDER_REQUEST');
      return { customerId: scope || customerId, email: 'qa@example.test', actorName: 'QA', actorType: 'STAFF' };
    },
    findOwnedItem: async (buyer, itemId) => ({ record: { title: itemId }, data: clone(drafts.get(itemId)) }),
    buyerQuantityLockId: itemId => itemId,
    withBuyerWriteLock: async (itemId, context, message, action) => {
      if (itemId === retryItem) { retryItem = ''; throw new Error('QA busy'); }
      return action();
    },
    putPayload: async (collection, title, data) => {
      writes.push([collection, title]);
      tables[collection].set(title, clone(data));
      if (collection === 'orders') tables[collection].set(data.requestId, clone(data));
    },
    wixData: { query: name => ({
      eq(field, value) { this.field = field; this.value = value; return this; },
      limit() { return this; },
      async find() {
        const table = tables[name];
        const filtered = ['_id', 'title'].includes(this.field)
          ? [table.get(this.value)].filter(Boolean)
          : [...table.values()].filter(row => row[this.field] === this.value);
        return { items: filtered.map(payload => ({ payload: clone(payload) })) };
      }
    }) }
  });
  return { api, order, drafts, writes, audit, lines, retry: itemId => { retryItem = itemId; } };
}

test('an 84-product receipt is readable before cleanup and an interrupted batch resumes safely', async () => {
  const { api, order, drafts, writes, retry } = buyerBackend();
  const buyer = { customerId, email: 'qa@example.test', actorName: 'QA', actorType: 'STAFF' };
  assert.equal(order.pendingLines.reduce((sum, line) => sum + line.quantityCtn, 0), 1463);
  await api.finishBuyerOrder(order, buyer, true);
  assert.equal(writes.filter(([table]) => table === 'drafts').length, 0);
  const before = writes.length;
  assert.equal((await api.getBuyerOrderSubmissionStatus(requestId, customerId)).orderId, orderId);
  assert.equal(writes.length, before);
  await assert.rejects(api.getBuyerOrderSubmissionStatus(requestId, 'CUS-OTHER'), /conflict/);
  drafts.set('item-1', { ...drafts.get('item-1'), qtyEditedAt: newEdit });
  retry('item-3');
  const failed = await api.clearBuyerOrderDrafts(requestId, 0, customerId);
  assert.equal(failed.retry, true);
  assert.equal(failed.nextOffset, 0);
  for (let offset = 0; offset !== null;) {
    const batch = await api.clearBuyerOrderDrafts(requestId, offset, customerId);
    assert.equal(batch.retry, false);
    offset = batch.nextOffset;
  }
  assert.equal(drafts.get('item-1').orderQtyCtn, 17);
  assert.equal([...drafts.values()].filter(row => row.orderQtyCtn > 0).length, 1);
  assert.equal(writes.filter(([table]) => table === 'drafts').length, 83);
  await api.clearBuyerOrderDrafts(requestId, 0, customerId);
  assert.equal(writes.filter(([table]) => table === 'drafts').length, 83);
});

test('historical reconciliation keeps a draft when order evidence was edited or timestamp is missing', async () => {
  const { api, order, drafts, audit, lines } = buyerBackend();
  await api.finishBuyerOrder(order, { customerId, email: 'qa@example.test' }, true);
  const evidence = audit.get('OA-' + requestId);
  delete evidence.submittedDrafts;
  drafts.set('item-1', { ...drafts.get('item-1'), qtyEditedAt: '' });
  drafts.set('item-2', { ...drafts.get('item-2'), qtyEditedAt: newEdit });
  lines.get(orderId + '|L-3').quantityCtn = 15;
  const result = await api.clearBuyerOrderDrafts(requestId, 0, customerId);
  assert.equal(result.cleared, 5);
  assert.equal(drafts.get('item-1').orderQtyCtn, 17);
  assert.equal(drafts.get('item-2').orderQtyCtn, 17);
  assert.equal(drafts.get('item-3').orderQtyCtn, 17);
});

test('a 504 is checked automatically by original request ID and cleanup runs without another submit', async () => {
  let ready, handler, submits = 0, checks = 0, cleanups = 0;
  const posted = [];
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const frame = { onMessage: callback => { handler = callback; }, postMessage: message => posted.push(message) };
  const button = { disable() {}, enable() {}, show() {}, hide() {}, onClick() {} };
  const $w = id => id === '#html1' ? frame : button;
  $w.onReady = callback => { ready = callback; };
  vm.runInNewContext(host, {
    $w, URL, console, setInterval() {}, setTimeout: (callback) => queueMicrotask(callback),
    local: storage, session: storage, connectAccountSession: () => ({ handle() {}, handleMessage() { return false; } }),
    getBuyerWorkspace: async () => ({ ok: true, context: { customerId, actorUserId: 'qa', actorType: 'CUSTOMER_USER', status: 'ACTIVE' } }),
    createBuyerSelectionDownload: async () => ({ ok: true, url: '/selection.xlsx', expiresAt: Date.now() + 60000 }),
    authentication: { loggedIn: () => true },
    wixWindowFrontend: { rendering: { env: 'browser' } },
    wixLocationFrontend: { url: 'https://buyer.test/buyer-room', query: {}, baseUrl: 'https://buyer.test', to() {} },
    wixRealtimeFrontend: { subscribe: async () => {} },
    selectedBuyerCompanyId: () => customerId, buyerCompanyPath: () => '/catalogue',
    getBuyerCompanies: async () => ({ companies: [{ customerId }] }),
    loadBuyerCompanyAccess: async () => ({ currentId: customerId, scoped: true, companies: [{ customerId }] }),
    submitBuyerOrder: async () => { submits++; throw new Error('Request failed with status code 504'); },
    getBuyerOrderSubmissionStatus: async (id, scope) => {
      assert.equal(id, requestId);
      assert.equal(scope.buyerCompanyId, customerId);
      return ++checks < 2 ? { ok: false } : { ok: true, orderId, status: 'CONFIRMED' };
    },
    clearBuyerOrderDrafts: async (id, offset) => {
      assert.equal(id, requestId);
      cleanups++;
      return { ok: true, nextOffset: offset === 0 ? 8 : null };
    }
  });
  await ready();
  const send = (type, details = {}) => handler({ data: { type, ...details } });
  await send('BUYER_ROOM_REQUEST_DATA');
  await send('BUYER_ROOM_SUBMIT_ORDER', { requestId, lines: [{ itemId: 'item-0', quantityCtn: 52 }], confirmationRecovery: true });
  assert.equal(posted.filter(message => message.type === 'BUYER_ROOM_ORDER_RESULT').at(-1).pendingOrderRequestId, requestId);
  await ready();
  await send('BUYER_ROOM_REQUEST_DATA');
  assert.equal(posted.filter(message => message.type === 'BUYER_ROOM_DATA').at(-1).data.pendingOrderRequestId, requestId);
  await send('BUYER_ROOM_CHECK_ORDER_STATUS', { requestId, automatic: true });
  for (let tick = 0; tick < 6; tick++) await new Promise(setImmediate);
  assert.equal(submits, 1);
  assert.equal(checks, 2);
  assert.equal(cleanups, 2);
  assert.equal(posted.find(message => message.type === 'BUYER_ROOM_ORDER_RESULT' && message.ok).orderId, orderId);
  assert.equal(posted.find(message => message.type === 'BUYER_ROOM_ORDER_CLEANUP').pending, false);
  assert.equal([...data.keys()].some(key => key.endsWith(':pending')), false);
  assert.match(html, /if\(orderConfirmationRecovery\)startOrderStatusCheck\(pendingOrderRequestId,true\)/);
});
