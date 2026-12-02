const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const intake = import('../backend/nctIntake.js');
const copy = value => structuredClone(value);

function source(file) {
  return fs.readFileSync(path.join(__dirname, '../backend', file), 'utf8')
    .replace(/^import[^\n]+\r?\n/gm, '').replace(/^export /gm, '');
}

test('new orders are sorted once, appended by submission, and isolated from legacy rows and receipts', async () => {
  const { createNctIntake, createNctReceiptReader } = await intake;
  const collections = new Map();
  const table = name => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  };
  let failTasks = false, lookups = 0;
  const store = {
    async read(collection, id) { return copy(table(collection).get(id) || null); },
    async insert(collection, row) {
      if (failTasks && collection === 'NCTTasks') throw Error('Interrupted intake');
      assert.ok(!table(collection).has(row._id));
      table(collection).set(row._id, copy(row));
      return copy(row);
    }
  };
  const sortIds = { a: 'FO-10', b: 'FO-2', c: '', d: 'NF-3', e: 'FO-8', f: '' };
  const captureCosts = async barcodes => {
    lookups++;
    return Object.fromEntries(barcodes.map(unitBarcode => [unitBarcode, {
      unitBarcode, capturedAt: '2026-12-02T09:00:00Z', costCurrency: 'MYR', costStatus: 'CAPTURED',
      costIssues: [], sortNo: sortIds[unitBarcode], cbmPerCtn: 0.012
    }]));
  };
  const receive = createNctIntake({ store, captureCosts });
  const makeOrder = (id, time, codes) => ({
    sourceSiteId: '5292b63a-30e5-4c0e-8762-a1b127bbc651', destination: 'NCT',
    orderId: id, customerId: 'C', customerCompanyName: 'Customer', submissionId: id,
    submittedByStaffId: 'S', submittedByStaffName: 'Sales', submittedAt: time, transactionCurrency: 'MYR', fxRate: 1,
    lines: codes.map((code, index) => ({
      sourceLineId: 'L00' + (index + 1), unitBarcode: code, itemName: code,
      packingSize: '12 EA', qtyCtn: 2, eaPerCtn: 12, sellingPricePc: 2
    }))
  });
  const legacy = makeOrder('LEGACY', '2026-12-02T07:00:00Z', ['a', 'b']);
  const legacyReceipt = await receive(legacy);
  for (const row of table('NCTActivity').values()) {
    if (row.description === legacy.orderId) delete row.details.purchaseIntakeOrder;
  }
  const legacyBefore = copy([...table('NCTActivity').values()]);
  assert.deepEqual(await receive(legacy), legacyReceipt);
  assert.deepEqual([...table('NCTActivity').values()], legacyBefore);

  const first = makeOrder('ORDER-Z', '2026-12-02T08:00:00Z', ['a', 'c', 'b', 'f']);
  const second = makeOrder('ORDER-A', '2026-12-02T08:30:00Z', ['d', 'e']);
  failTasks = true;
  await assert.rejects(receive(first), /Interrupted intake/);
  assert.equal([...table('NCTActivity').values()].filter(row => row.description === first.orderId && row.action === 'ORDER_RECEIVED').length, 0);
  sortIds.b = 'FO-999';
  sortIds.a = 'FO-1';
  failTasks = false;
  const secondReceipt = await receive(second);
  const firstReceipt = await receive(first);
  assert.equal(lookups, 3);
  assert.deepEqual(await receive(first), firstReceipt);
  assert.deepEqual(await createNctReceiptReader({ store })(first), firstReceipt);
  assert.equal(lookups, 3);
  const events = [...table('NCTActivity').values()];
  const rows = [...table('NCTTasks').values()].map(row => ({
    id: row.title, orderId: row.description, customerId: 'C', ord: row.purchaseQtyInCtn, rowPosition: row.rowPosition
  }));
  rows.sort((a, b) => a.rowPosition - b.rowPosition || a.orderId.localeCompare(b.orderId));
  const preserved = rows.filter(row => row.orderId === 'LEGACY').map(row => row.id);
  assert.deepEqual(preserved, legacyReceipt.taskIds);
  const operationId = (id, ...rest) => JSON.stringify([id, ...rest]);
  const context = { operationId, webMethod: (_permission, handler) => handler, Permissions: { SiteMember: true } };
  const apply = vm.runInNewContext(source('purchaseDisplayOrder.js') + '\n' +
    source('purchaseWorkspace.web.js') +
    '\napplyInitialPurchaseOrder', context);
  const workspace = { company: 'NCT', tasks: rows, shipmentPlans: [] };
  const result = apply(workspace, events);
  const firstSorted = [firstReceipt.taskIds[2], firstReceipt.taskIds[0], firstReceipt.taskIds[1], firstReceipt.taskIds[3]];
  const secondSorted = [secondReceipt.taskIds[1], secondReceipt.taskIds[0]];
  const ids = [...preserved, ...firstSorted, ...secondSorted];
  assert.deepEqual(Array.from(result.tasks, row => row.id), ids);
  assert.deepEqual(Array.from(result.purchaseDisplayOrder.C.rows, key => JSON.parse(key)[0]), ids);
  assert.deepEqual(Array.from(apply(workspace, events).tasks, row => row.id), ids);
  const manual = [...preserved].reverse();
  events.push(
    { action: 'PURCHASE_OPERATION_PREPARED', title: 'manual', details: { requestId: 'r', plan: { displayOrder: {
      customerId: 'C', beforeRevision: '', rows: manual.map(id => JSON.stringify([id, '']))
    } } } },
    { action: 'PURCHASE_OPERATION_RESULT', result: 'SAVED', title: operationId('manual', 'RESULT'),
      details: { outcome: { ok: true, company: 'NCT', requestId: 'r' } } }
  );
  assert.deepEqual(Array.from(apply(workspace, events).purchaseDisplayOrder.C.rows, key => JSON.parse(key)[0]),
    [...manual, ...firstSorted, ...secondSorted]);
});
