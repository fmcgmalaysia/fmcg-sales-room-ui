const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createRequire } = require('node:module');

const tests = __dirname;
const original = path.join(tests, 'desk-delivery.test.cjs');
const fixture = fs.readFileSync(original, 'utf8').split("test('only current")[0];
const setup = vm.runInNewContext(fixture+'; setup', { require:createRequire(original), __dirname:tests });
const load = require(path.join(tests, 'load-master-module.cjs'));
const { deskLineReadiness } = load('deskDelivery.js');

const decision = result => [result.state,result.remaining,result.ready];

test('full confirmed allocation is ready, smaller allocation never advertises the full batch as ready', async () => {
  const f = await setup();
  await f.send();
  const ctx = await f.packingContext('NCT'), list = ctx.lists[0], line = list.lines[0];
  assert.deepEqual(decision(deskLineReadiness(ctx,list,line)), ['READY',100,true]);
  assert.deepEqual(decision(deskLineReadiness(ctx,list,{...line,quantity:75})), ['AWAITING_ALLOCATION',100,false]);
  assert.deepEqual(decision(deskLineReadiness(ctx,{...list,awaitingDeskArchive:true},line)), ['CLOSED',100,false]);
  assert.equal((await f.stock()).onHand,150);
});

test('known receipt shortage, unknown quantity and pending procurement revocation remain distinct', async () => {
  const f = await setup();
  await f.send();
  const ctx = await f.packingContext('NCT'), list = ctx.lists[0], line = list.lines[0];
  assert.deepEqual(decision(deskLineReadiness(ctx,list,line,{readyToArrange:70,review:false})), ['WAITING_STOCK',100,false]);
  assert.deepEqual(decision(deskLineReadiness(ctx,list,line,{readyToArrange:0,review:true})), ['REVIEW',100,false]);
  ctx.physicalContext.pending = [{taskId:'A'}];
  assert.deepEqual(decision(deskLineReadiness(ctx,list,line)), ['REVIEW',100,false]);
  assert.equal((await f.stock()).onHand,150);
});

test('two batches share allocation backed by the same receipt without both claiming readiness', async () => {
  const f = await setup();
  const staff = {...f.staff,packingDepartment:'SUPPORT'};
  const state = await f.deskState();
  await f.deskSave({company:'NCT',staff,requestId:f.nextId(),input:{action:'DESK_SPLIT',customerId:'CUSTOMER-A',taskId:'A',desk:1,
    revision:state.revision,parts:[{desk:1,quantity:60},{desk:2,quantity:40}]}});
  for(const [desk,quantity] of [[1,60],[2,40]]) {
    const revision = (await f.deskState()).revision;
    await f.packingSave(await f.request({action:'DESK_SEND',customerId:'CUSTOMER-A',desk,deskRevision:revision,lines:[{taskId:'A',quantity}]}));
  }
  let ctx = await f.packingContext('NCT');
  assert.deepEqual(Array.from(ctx.lists, list=>deskLineReadiness(ctx,list,list.lines[0]).ready), [true,true]);
  f.tasks[0].warehouse.accepted = 20;
  ctx = await f.packingContext('NCT');
  const one = ctx.lists.find(list=>list.desk.number===1), two = ctx.lists.find(list=>list.desk.number===2);
  const decisions = [one,two].map(list=>deskLineReadiness(ctx,list,list.lines[0]));
  assert.deepEqual(decisions.map(result=>result.state), ['READY','WAITING_STOCK']);
  assert.deepEqual(decisions.map(result=>result.remaining), [60,40]);
  f.tasks[0].warehouse.accepted = 50;
  ctx = await f.packingContext('NCT');
  assert.deepEqual(Array.from(ctx.lists, list=>deskLineReadiness(ctx,list,list.lines[0]).ready), [true,true]);
});
