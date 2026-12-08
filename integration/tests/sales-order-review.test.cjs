const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const load = require('./load-master-module.cjs');

const { createMasterSalesOrderReview } = load('masterSalesOrderReview.js');
const order = { orderId: 'ORDER-TEST', customerId: 'CUSTOMER-TEST', currency: 'MYR', companyName: 'TEST CUSTOMER',
  editable: true, lines: [{ lineId: 'A', selectionId: 'SEL', barcode: '12345678', name: 'PRODUCT',
    packing: '100G × 16', ea: 16, qtyCtn: 60, priceCents: 1000, state: 'pending' }] };
const customer = { customerId: order.customerId, assignedStaffId: 'SALES' };
const admin = { title: 'ADMIN', staffName: 'Operator', role: 'SUPER ADMIN', staffStatus: 'ACTIVE' };
const build = (overrides = {}) => {
  const calls = [];
  let current = order;
  const operate = createMasterSalesOrderReview({
    readIdentity: async () => ({ member: { loginEmail: 'staff@example.test' }, record: admin }),
    readCustomer: async () => customer,
    request: async envelope => {
      calls.push(envelope);
      if (envelope.action === 'refresh-price') current = { ...current, lines: [{ ...current.lines[0], priceCents: envelope.priceCents }] };
      if (envelope.action === 'remove-item') current = { ...current, lines: [{ ...current.lines[0], state: 'cancelled', qtyCtn: 0 }] };
      return current;
    },
    readQuotes: async () => [{ id: 'SEL', barcode: '12345678', ea: 16, packing: '100G × 16',
      draft: { currency: 'MYR', priceCtn: 10.45 } }],
    readCosts: async () => ({ '12345678': { unitBarcode: '12345678', costStatus: 'CAPTURED',
      costCurrency: 'MYR', eaPerCtn: 16, lpCtn: 9.57, disc1: 0, disc2: 0, disc3: 0 } }),
    readRate: async () => 1,
    ...overrides
  });
  return { run: (action, input = {}) => operate(action, order.customerId, { ...input, orderId: order.orderId }), calls };
};

test('internal review shows 4.3 percent and refreshes only the exact match to Healthy', async () => {
  const fixture = build();
  const before = await fixture.run('read');
  assert.equal(before.lines[0].marginPercent, 4.3);
  assert.equal(before.lines[0].status, 'low');
  const after = await fixture.run('refresh-price', { lineId: 'A', requestId: 'REFRESH-TEST', previousQty: 60, previousCents: 1000 });
  assert.equal(after.lines[0].priceCents, 1045);
  assert.equal(after.lines[0].status, 'healthy');
  assert.equal(after.lines[0].state, 'pending');
  assert.deepEqual(fixture.calls.map(call => call.action), ['read', 'read', 'refresh-price']);
  assert.doesNotMatch(JSON.stringify(fixture.calls), /margin|cost|profit|9\.57/i);
});

test('unauthorized staff cannot read order or send action and mismatched packing cannot refresh', async () => {
  let reads = 0;
  const restricted = build({ readIdentity: async () => ({ record: { ...admin, staffStatus: 'INACTIVE' } }),
    readCustomer: async () => { ++reads; return customer; } });
  assert.equal((await restricted.run('read')).accessDenied, true);
  assert.equal(reads, 0);
  assert.equal(restricted.calls.length, 0);
  const mismatch = build({ readQuotes: async () => [{ id: 'SEL', barcode: '12345678', ea: 24,
    packing: '100G × 24', draft: { currency: 'MYR', priceCtn: 10.45 } }] });
  await assert.rejects(mismatch.run('refresh-price', { lineId: 'A' }), /matching the packed item/);
  assert.deepEqual(mismatch.calls.map(call => call.action), ['read']);
});

test('Buyer Room projection updates only lines covered by their own batch receipts', async () => {
  const p = path.join(__dirname, '../../backend/masterQuantityClient.js');
  const source = fs.readFileSync(p, 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const { applyMasterQuantities } = await import('../../backend/masterQuantityProjection.js');
  const readFx = { orderId: order.orderId, customerId: customer.customerId };
  const accepted = [
    { submissionId: 'BATCH-A', receipt: { submissionId: 'BATCH-A', destination: 'NCT' }, submittedAt: '2026-12-08T01:00:00Z', lineIds: ['A'] },
    { submissionId: 'BATCH-C', receipt: { submissionId: 'BATCH-C', destination: 'NCT' }, submittedAt: '2026-12-08T01:15:00Z', lineIds: ['C'] }
  ];
  const requests = [];
  const run = vm.runInNewContext(source + '\nwithMasterQuantities;', {
    applyMasterQuantities, Error, Map, getSecret: async () => 'TEST',
    readAcceptedSalesBatchIndex: async () => new Map([[order.orderId, accepted]]),
    fetch: async (_url, request) => {
      requests.push(JSON.parse(request.body));
      return { ok: true, json: async () => ({ ok: true, customerId: customer.customerId,
        orders: [{ ...readFx, submissionId: 'BATCH-C', lines: [{ lineId: 'C', barcode: 'CC', committedQtyCtn: 0 }] },
          { ...readFx, submissionId: 'BATCH-A', lines: [{ lineId: 'A', barcode: 'AA', committedQtyCtn: 3 }] }] }) };
    }
  });
  const pending = { lineId: 'B', barcode: 'BB', quantityCtn: 9 };
  const cancelled = { lineId: 'D', barcode: 'DD', quantityCtn: 7, effectiveRequestedQtyCtn: 0, salesCancelledAt: '2026-12-08T02:00:00Z' };
  const [visible] = await run(customer.customerId, [{ ...readFx, lines: [
    { lineId: 'A', barcode: 'AA', quantityCtn: 10 }, pending, { lineId: 'C', barcode: 'CC', quantityCtn: 5 }, cancelled
  ] }]);
  assert.equal(visible.lines[0].committedQtyCtn, 3);
  assert.equal(visible.lines[2].masterSubmittedAt, '2026-12-08T01:15:00Z');
  assert.equal(visible.lines[1], pending);
  assert.equal(visible.lines[3], cancelled);
  assert.equal(visible.masterReceipt, undefined);
  assert.deepEqual(requests[0].orders.map(row => row.submissionId), ['BATCH-A', 'BATCH-C']);
});
