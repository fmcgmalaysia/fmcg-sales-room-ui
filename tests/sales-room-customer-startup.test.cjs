const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const bridge = fs.readFileSync('sales-room/wix/sales-room-page.js', 'utf8')
  .replace(/^import .*$/gm, '');
const customer = { customerId: 'CUS-PREVIEW', companyName: 'Preview Company' };

function salesRoom({ authorized = true, getDirectory, getOperational } = {}) {
  const messages = [];
  const calls = [];
  let onMessage, onSignal;
  const iframe = {
    postMessage: message => messages.push(message),
    onMessage: callback => { onMessage = callback; }
  };
  const select = () => iframe;
  select.onReady = callback => callback();
  vm.runInNewContext(bridge, {
    $w: select,
    getCurrentStaffContext: async () => ({ authorized }),
    authentication: { loggedIn: () => true },
    connectAccountSession: () => ({}),
    wixRealtimeFrontend: { subscribe: async (_, callback) => { onSignal = callback; } },
    recordSalesRoomActivity: async () => {},
    getAssignableSalesStaff: async () => ({ ok: true }),
    getSalesRoomCustomers: async () => {
      calls.push('directory');
      return getDirectory ? getDirectory() : { ok: true, customers: [customer] };
    },
    getSalesRoomCustomersOperational: async () => {
      calls.push('operational');
      return getOperational ? getOperational() : { ok: true, customers: [{ ...customer, quotedItemCount: 7 }] };
    },
    getSalesRoomConfirmedOrders: async () => {
      calls.push('orders');
      return { ok: true, orders: [] };
    },
    console: { warn() {} }
  });
  return {
    calls,
    customerMessages: () => messages.filter(message => message.type === 'SALES_ROOM_CUSTOMERS'),
    send: type => onMessage({ data: { type } }),
    signal: () => onSignal()
  };
}

test('authorized customer names are posted while the operational read is still pending', async () => {
  let finishOperational;
  const operational = new Promise(resolve => { finishOperational = resolve; });
  const app = salesRoom({ getOperational: () => operational });
  const ready = app.send('SALES_ROOM_READY');
  await new Promise(setImmediate);
  assert.deepEqual(app.calls, ['directory', 'operational']);
  assert.deepEqual(app.customerMessages().map(message => message.operationalPending), [true]);
  assert.deepEqual(app.customerMessages()[0].customers, [customer]);

  const refresh = app.send('SALES_ROOM_CUSTOMERS_REQUEST');
  const signal = app.signal();
  finishOperational({ ok: true, customers: [{ ...customer, quotedItemCount: 7 }] });
  await Promise.all([ready, refresh, signal]);
  assert.deepEqual(app.calls, ['directory', 'operational']);
  assert.equal(app.customerMessages().length, 2);
  assert.equal(app.customerMessages()[1].customers[0].quotedItemCount, 7);

  await app.send('SALES_ROOM_CUSTOMERS_REQUEST');
  await app.send('SALES_ROOM_CONFIRMED_ORDERS_REQUEST');
  assert.deepEqual(app.calls, ['directory', 'operational', 'operational', 'orders']);
});

test('a failed directory request still uses the normal authorized read', async () => {
  const app = salesRoom({ getDirectory: async () => { throw new Error('Unavailable'); } });
  await app.send('SALES_ROOM_READY');
  assert.deepEqual(app.calls, ['directory', 'operational']);
  assert.equal(app.customerMessages().length, 1);
  assert.equal(app.customerMessages()[0].customers[0].quotedItemCount, 7);
});

test('an operational read failure can be retried without sending another partial snapshot', async () => {
  let firstRead = true;
  const app = salesRoom({
    getOperational: async () => {
      if (firstRead) {
        firstRead = false;
        throw new Error('Statistics unavailable');
      }
      return { ok: true, customers: [customer] };
    }
  });
  await app.send('SALES_ROOM_READY');
  assert.equal(app.customerMessages()[0].operationalPending, true);
  assert.equal(app.customerMessages()[1].error, 'Statistics unavailable');
  await app.send('SALES_ROOM_CUSTOMERS_REQUEST');
  assert.deepEqual(app.calls, ['directory', 'operational', 'operational']);
  assert.equal(app.customerMessages()[2].ok, true);
});

test('unauthorized staff cannot request either customer snapshot', async () => {
  const app = salesRoom({ authorized: false });
  await Promise.all([app.send('SALES_ROOM_READY'), app.send('SALES_ROOM_CUSTOMERS_REQUEST'), app.signal()]);
  assert.deepEqual(app.calls, []);
  assert.ok(app.customerMessages().every(message => message.ok === false));
});
