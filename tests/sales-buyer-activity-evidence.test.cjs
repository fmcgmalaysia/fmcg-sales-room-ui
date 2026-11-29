const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const backend = fs.readFileSync('sales-room/wix/onboarding.web.js', 'utf8');
const html = fs.readFileSync('sales-room-20261125-company-consent.html', 'utf8');
const functions = backend.slice(backend.indexOf('async function readSalesMemberLogins'), backend.indexOf('async function loadSalesRoomCustomers')) + backend.slice(backend.indexOf('function buyerSelectionDays('), backend.indexOf('export const getSalesRoomCustomersOperational'));
const browserEvents = html.slice(html.indexOf('function buyerActivityEvents('), html.indexOf('function renderBuyerActivityTrail'));

test('only identified buyers in the staff scope count, by Malaysian day', () => {
  const now = Date.parse('2026-11-30T04:00:00Z');
  const data = {customerId:'A', selectedByType:'CUSTOMER_USER', selectedById:'buyer', selectedAt:'2026-11-29T16:01:00Z'};
  const entries = [{}, {selectedAt:'2026-11-29T15:59:00Z'}, {}, {selectedByType:'STAFF'}, {selectedByType:'ADMIN'}, {customerId:'B'}, {selectedById:''}, {selectedAt:'2026-10-01'}, {selectedAt:'invalid'}];
  const rows = entries.map(entry => ({data:{...data,...entry}}));
  const days = vm.runInNewContext(functions+';buyerSelectionDays([{customerId:"A"}],rows,now)', {rows,now});
  assert.equal(days.size, 1);
  assert.equal(days.get('A').get('2026-11-29').count, 1);
  assert.equal(days.get('A').get('2026-11-30').count, 2);
});

test('member lookup uses the supported page size and reads the next page', async () => {
  const first = {items:[1], hasNext:()=>true, next:async()=>({items:[2],hasNext:()=>false})};
  const query = {
    limit(n) {
      assert.equal(n, 100);
      return {find:async()=>first};
    }
  };
  const wixData = {query(name){assert.equal(name, 'Members/FullData');return query;}};
  const result = await vm.runInNewContext(functions+';readSalesMemberLogins()', {wixData});
  assert.deepEqual(Array.from(result.items), [1,2]);
});

test('order events use the customer ID even if two companies share a name', () => {
  const latest = Date.now()-60000;
  const customer = {customerId:'A',companyName:'Same',lastLoginAt:latest-2000,buyerSelectionDays:[{latest,count:4}]};
  const confirmedOrders = ['A','B',''].map(customerId=>({customerId,companyName:'Same',confirmedAt:latest-1000,orderId:customerId}));
  const events = vm.runInNewContext(browserEvents+';buyerActivityEvents(customer)', {customer,confirmedOrders});
  assert.deepEqual(Array.from(events,e=>e.kind), ['selection','order','login']);
  assert.equal(events[0].detail,'4 product selections');
  assert.equal(events[1].title,'Confirmed Order A');
});
