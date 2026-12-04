const assert = require('node:assert/strict');
const test = require('node:test');
const load = require('./load-master-module.cjs');

const {createSupportDeskOperations, readSupportDesks, SUPPORT_DESK_ASSIGN_LIMIT} = load('supportDesk.js');
const company = 'NCT', customerId = 'TEST-COVO';
const staff = {packingDepartment:'SUPPORT',memberId:'member',staffId:'employee',staffName:'Support'};
const id = number => 'abcdefaa-1111-4111-8111-'+String(number).padStart(12,'0');
const clone = value => structuredClone(value);

function fixture(count=91) {
  const events = new Map();
  const tasks = Array.from({length:count},(_,i)=>({
    id:'TASK-'+i,customerId,orderId:'TEST-ORDER',requested:20,ord:20,inc:0,transactionCurrency:'USD'
  }));
  tasks.push({...tasks[0],id:'FOREIGN-TASK',customerId:'OTHER'});
  const counters = {contextReads:0,receipts:0};
  let failResult = false;
  const store = {
    read:async (_collection,key)=>clone(events.get(key)||null),
    insert:async (_collection,row)=>{
      if (row.action==='PURCHASE_OPERATION_RESULT') {
        if (failResult) {
          failResult=false;
          throw Error('Simulated result write interruption');
        }
        counters.receipts++;
      }
      if (events.has(row._id)) throw Error('Duplicate record');
      events.set(row._id,clone(row));
      return clone(row);
    },
    remove:async (_collection,key)=>events.delete(key)
  };
  const readContext = async company=>{
    counters.contextReads++;
    return {company,tasks:clone(tasks),activity:clone([...events.values()])};
  };
  const save = createSupportDeskOperations({store,names:{NCT:{activity:'fixture'}},readContext});
  return {
    save,tasks,counters,events,
    state:()=>readSupportDesks([...events.values()],company)[0],
    loseResult:()=>{failResult=true}
  };
}

function request(requestId,revision,changes) {
  const input={customerId,revision,action:changes.length===1?'DESK_ASSIGN':'DESK_ASSIGN_BATCH'};
  return {company,staff,requestId,input:changes.length===1?{...input,...changes[0]}:{...input,changes}};
}

const entry = (i,desk=1) => ({taskId:'TASK-'+i,desk});

test('91 dropdown selections use nine saved revisions and 18 full context reads',async()=>{
  const f=fixture();
  const selections=Array.from({length:91},(_,i)=>entry(i,i%3+1));
  let revision=(await f.save(request(id(0),'',selections.slice(0,1)))).deskState.revision;
  for(let i=1;i<selections.length;i+=SUPPORT_DESK_ASSIGN_LIMIT){
    const chunk=selections.slice(i,i+SUPPORT_DESK_ASSIGN_LIMIT);
    revision=(await f.save(request(id(i),revision,chunk))).deskState.revision;
  }
  const persisted=f.state();
  assert.equal(persisted.revision,revision);
  assert.deepEqual(Object.fromEntries(persisted.assignments.map(row=>[row.taskId,row.desk])),
    Object.fromEntries(selections.map(row=>[row.taskId,row.desk])));
  assert.deepEqual(f.counters,{contextReads:18,receipts:9});
  assert.equal([...f.events.values()].filter(e=>e.action==='SUPPORT_DESK_SAVED').length,9);
});

test('lost result is recovered under the same request and cannot apply the group twice',async()=>{
  const f=fixture();
  const change=request(id(1),'',[entry(0),entry(1,2)]);
  f.loseResult();
  await assert.rejects(f.save(change),/result write interruption/);
  assert.equal(f.state().assignments.length,2);
  const original=await f.save(change);
  assert.equal(original.deskState.revision,f.state().revision);
  assert.equal(JSON.stringify(await f.save(change)),JSON.stringify(original));
  await assert.rejects(f.save({...change,input:{...change.input,changes:[entry(0),entry(1,3)]}}),/different changes/);
  assert.equal([...f.events.values()].filter(e=>e.action==='SUPPORT_DESK_SAVED').length,1);
  assert.equal(f.counters.receipts,1);
});

test('one invalid row rejects the group and identifies the precise row',async()=>{
  const f=fixture();
  f.tasks[1].archived=true;
  await assert.rejects(f.save(request(id(1),'',[entry(0),entry(1)])),
    error=>error.failedDeskTaskId==='TASK-1'&&/active customer task/.test(error.message));
  assert.equal(f.state(),undefined);
  await assert.rejects(f.save(request(id(2),'',[entry(0),{taskId:'FOREIGN-TASK',desk:1}])),
    error=>error.failedDeskTaskId==='FOREIGN-TASK');
  assert.equal(f.state(),undefined);
  await assert.rejects(f.save(request(id(3),'',[entry(0),entry(0,2)])),/distinct/);
});

test('competing revisions cannot overwrite the first confirmation',async()=>{
  const f=fixture();
  const first=request(id(1),'',[entry(0),entry(1)]);
  const second={...request(id(2),'',[entry(0,2),entry(1,2)]),staff:{...staff,memberId:'member-2'}};
  const requests=[first,second],outcomes=await Promise.allSettled(requests.map(r=>f.save(r)));
  assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1);
  const expected=f.state().assignments[0].desk;
  await assert.rejects(f.save(requests[outcomes.findIndex(o=>o.status==='rejected')]),/Desk details changed/);
  assert.equal(f.state().assignments[0].desk,expected);
});

test('existing split and pending procurement protections still prevent whole-row moves',async()=>{
  const f=fixture();
  const split=await f.save({company,staff,requestId:id(1),input:{
    action:'DESK_SPLIT',customerId,revision:'',taskId:'TASK-1',desk:1,
    parts:[{desk:1,quantity:10},{desk:2,quantity:10}]
  }});
  const revision=split.deskState.revision;
  await assert.rejects(f.save(request(id(2),revision,[entry(0),entry(1,3)])),
    error=>error.failedDeskTaskId==='TASK-1'&&/split form/.test(error.message));
  assert.equal(f.state().revision,revision);
  f.tasks[2].procurementSavePending=true;
  await assert.rejects(f.save(request(id(3),revision,[entry(0),entry(2)])),/procurement|purchase save/i);
  assert.equal(f.state().assignments.length,1);
});
