const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function load(name, bindings, exports) {
  const source = fs.readFileSync(path.join(__dirname, '../backend', name), 'utf8')
    .replace(/^import[^\n]+\n/gm, '').replace(/^export /gm, '');
  return vm.runInNewContext(source + '\n({' + exports.join(',') + '})', bindings);
}

function warehouseService({ products = new Map(), fail = false, invoice = false, count = 4, tasks = [],
  quantities = [], readiness = 'WAITING_STOCK', projectWarehouseDeliveryList = value => value } = {}) {
  const lines = Array.from({ length: count }, (_, i) => ({
    taskId: 'T' + (i + 1), barcode: String(i + 1), quantity: quantities[i] ?? 20, loaded: i === 0 ? 3 : 0, cbm: 0.0118
  }));
  const oldOrder = lines.map(line => line.taskId);
  const list = {
    id: 'list', company: 'NCT', customerId: 'buyer', status: 'PROCESSING', revision: 'r1',
    desk: { number: 1, batchId: 'batch' }, lines
  };
  const historic = { ...list, id: 'old', desk: { number: 1, batchId: 'closed' } };
  const state = { customerId: 'buyer', assignments: [], deliveryHolds: [{ listId: list.id }], shipments: [], rowOrders: [
    { desk: 1, batchId: 'batch', taskIds: oldOrder }
  ] };
  const locks = [{ status: 'ISSUED', customerId: 'buyer', desk: 1, snapshot: { batchId: 'closed', rowOrder: oldOrder.slice().reverse() } }];
  if (invoice) locks.push({ status: 'ISSUED', customerId: 'buyer', desk: 1, archiveRequired: true,
    snapshot: { batchId: 'batch', rowOrder: oldOrder.slice().reverse() } });
  let lookups = 0;
  const warnings = [];
  const { readPackingWorkroom } = load('packingListService.js', {
    fulfilmentStore: {}, readFulfilmentContext: async () => ({ physicalContext: { tasks, activity: [] } }),
    PURCHASE_COLLECTIONS: {}, createPackingListOperations: () => () => { throw Error('Unexpected save'); },
    createShortloadResolutionOperations: () => {}, projectPackingContext: ctx => ctx,
    projectPackingWorkroom: () => ({ lists: [list, historic], tasks: [] }),
    readSupportDeskLocks: () => locks, readSupportDesks: () => [state], currentSupportDeskState: (_, s) => s,
    currentDeskDeliveries: rows => rows.filter(row => row.currentAuthorization), indexWarehouseCbm: () => new Map(),
    packingAvailability: () => [], validCbm: n => Number.isFinite(n) && n > 0,
    deskLineReadiness: () => ({ state: readiness, ready: false }), projectWarehouseDeliveryList,
    readPhysicalOutflows: () => [], readShortloadResolutions: () => [], deskReceiptsComplete: () => false,
    projectDeskDeliverySummaries: () => [], pendingShortloadResolutions: () => [], pendingDeskAuthorizations: () => [],
    requestPurchaseDocument: () => {}, console: { warn: (...args) => warnings.push(args) },
    readWarehouseProductIndex: async (barcodes, options) => {
      lookups++;
      assert.equal(options.snapshotOnly, true);
      assert.deepEqual(Array.from(barcodes), lines.map(line => line.barcode));
      if (fail) throw Error('Index offline');
      return { products };
    }
  }, ['readPackingWorkroom']);
  return { list, oldOrder, warnings, calls: () => lookups,
    read: (packingDepartment = 'WAREHOUSE') => readPackingWorkroom('NCT', { packingDepartment }) };
}
const ids = list => Array.from(list.lines, line => line.taskId);
const index = entries => new Map(entries.map(([barcode, sortId]) => [String(barcode), { sortId }]));

test('Warehouse only identifies a Support decision when the same customer has a recorded split requirement and some allocation', async () => {
  const { projectWarehouseDeliveryList } = load('warehouseDeliveryView.js', {}, ['projectWarehouseDeliveryList']);
  const tasks = [
    { id: 'T1', customerId: 'buyer' },
    { id: 'T2', customerId: 'buyer', customerShortfall: { splitRequired: true, purchaseSourcingReason: 'private' } },
    { id: 'T3', customerId: 'buyer', customerShortfall: { splitRequired: true } },
    { id: 'T4', customerId: 'another buyer', customerShortfall: { splitRequired: true } }
  ];
  const f = warehouseService({ tasks, quantities: [10, 10, 0, 10], readiness: 'AWAITING_ALLOCATION', projectWarehouseDeliveryList });
  const projected = (await f.read()).lists[0].lines;
  assert.deepEqual(Array.from(projected, line => line.readiness.needsSupportDecision), [undefined, true, undefined, undefined]);
  assert.deepEqual(Array.from(projected, line => line.quantity), [10, 10, 0, 10]);
  assert.ok(projected.every(line => !line.readiness.ready));
  assert.ok(!JSON.stringify(projected).includes('private'));
});

test('active Warehouse order sorts naturally, puts missing Sort IDs last and leaves originals and history intact', async () => {
  const f = warehouseService({ products: index([[1, 'FO-10'], [3, 'FO-2'], [4, 'FO-2']]) });
  const output = await f.read();
  assert.deepEqual(ids(output.lists[0]), ['T3', 'T4', 'T1', 'T2']);
  assert.deepEqual(ids(output.completedLists[0]), ['T4', 'T3', 'T2', 'T1']);
  assert.deepEqual(ids(f.list), f.oldOrder);
  assert.equal(output.lists[0].lines[2].loaded, 3);
  assert.equal(output.lists[0].lines[2].cbm, 0.0118);
  await f.read('SUPPORT');
  assert.equal(f.calls(), 1);
});

test('200 Desk lines follow the updated numeric snapshot without mutating their identities', async () => {
  const ranks = index(Array.from({ length: 200 }, (_, i) => [i + 1, 'FO-' + (200 - i)]));
  const f = warehouseService({ count: 200, products: ranks });
  assert.deepEqual(ids((await f.read()).lists[0]), f.oldOrder.slice().reverse());
  ranks.set('1', { sortId: 'FO-0' });
  assert.deepEqual(ids((await f.read()).lists[0]), ['T1', ...f.oldOrder.slice(1).reverse()]);
  assert.deepEqual(ids(f.list), f.oldOrder);
});

test('snapshot failure keeps an open task usable, and issued orders do not use the index', async () => {
  const failed = warehouseService({ fail: true });
  assert.deepEqual(ids((await failed.read()).lists[0]), failed.oldOrder);
  assert.equal(failed.warnings.length, 1);
  const locked = warehouseService({ invoice: true });
  assert.deepEqual(ids((await locked.read()).lists[0]), locked.oldOrder.slice().reverse());
  assert.equal(locked.calls(), 0);
});

test('existing schedule indexes an open order before stock arrives, snapshot-only reads never call Pointbase', async () => {
  const stock = [{ barcode: 'S', onHand: 5 }];
  const tasks = [
    { barcode: 'O', customerId: 'C' }, { barcode: 'X', customerId: 'C', archived: true },
    { barcode: 'P', customerId: 'C', procurementSource: true }, { barcode: 'Q', customerId: 'C', specialPurchase: true }
  ];
  let saved, captures = 0;
  const wixData = {
    async save(_collection, value) { saved = value; },
    query() { return { eq() { return this; }, limit() { return this; }, async find() { return { items: [saved] }; } }; }
  };
  const api = load('warehouseStockProductIndex.js', {
    wixData, Buffer, readFulfilmentContext: async company => ({ company, tasks, activity: [] }),
    PURCHASE_COLLECTIONS: {NCT:{activity:'NCTActivity'},GHR:{activity:'GHRActivity'}}, fulfilmentStore:{},
    incomingCbmBaseline: async (_company, orders) => {assert.equal(orders.length,0);return new Set();}, projectStockCard: () => ({ items: stock }),
    capturePointbaseCosts: async codes => {
      captures++;
      return Object.fromEntries(Array.from(codes, code => [code, {
        unitBarcode: code, source: { sheetName: 'FOOD' }, sortNo: 'FO-' + code
      }]));
    }
  }, ['refreshWarehouseProductIndex', 'readWarehouseProductIndex']);
  const result = await api.refreshWarehouseProductIndex();
  assert.equal(result.products, 2);
  assert.equal(captures, 1);
  const cached = await api.readWarehouseProductIndex(['S', 'O', 'P', 'new'], { snapshotOnly: true });
  assert.equal(cached.products.get('O').sortId, 'FO-O');
  assert.equal(cached.products.has('P'), false);
  assert.equal(cached.products.has('new'), false);
  assert.equal(captures, 1);
  assert.equal((await api.readWarehouseProductIndex(['new'])).products.get('new').sortId, 'FO-new');
  assert.equal(captures, 2);
});
