const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./load-master-module.cjs');
const {incomingCbmBaseline, incomingCbmView, recordIncomingCbm} = load('warehouseIncomingCbm.js');
const {warehouseCbm} = load('warehouseCbm.js');
const {projectWarehouseOrders, createWarehouseOperations} = load('warehouseReceiving.js');
const {projectWarehouseReceivingOrder} = load('warehouseDeliveryView.js');
function setup(){
 const data = new Map();
 const store = {read:async(c,id)=>data.get(c+'/'+id), insert:async(c,row)=>{
   if(data.has(c+'/'+row._id))throw Error('duplicate');
   data.set(c+'/'+row._id,row);return row;
 },all:async c=>[...data].filter(([key])=>key.startsWith(c+'/')).map(([,v])=>v),remove:async(c,id)=>data.delete(c+'/'+id)};
 const tasks = ['A','B'].map((id,i)=>({id,orderId:'O',sourceLineId:id,customerId:'C',barcode:'00'+id,
   name:id,packing:'12 x 1',ord:10,procurement:{totalCtn:10},cbmPerCtn:i?null:0.01}));
 const po = {id:'P',version:'V',number:'QA',company:'NCT',taskIds:['A','B'],customerId:'C',documents:[]};
 const readOrders=async()=>projectWarehouseOrders({company:'NCT',purchaseOrders:[po],tasks,activity:await store.all('activity')});
 const operations=createWarehouseOperations({store,names:{NCT:{activity:'activity'}},readOrders});
 const request={company:'NCT',staff:{memberId:'M',staffId:'S',staffName:'QA'},requestId:'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'};
 const point={unitBarcode:'00B',packingSize:'12 \u00d7 1',cbmPerCtn:0.0246,capturedAt:new Date().toISOString(),source:{sheetName:'FOOD'},costIssues:[],lpCtn:55};
 return {store,data,tasks,readOrders,operations,request,point};
}
test('two physical receipts, one missing carton volume, late confirmation and retries create no duplicate stock',async()=>{
 const f=setup(), closed={id:'OLD',workroomStatus:'COMPLETE'}, raw=await f.readOrders();
 const baseline=await incomingCbmBaseline('NCT',[closed,...raw],[],'activity',f.store,true);
 const input={id:'P',version:raw[0].version,action:'RECEIVE',lines:f.tasks.map(task=>({taskId:task.id,accepted:10,rejected:0,kind:'DELIVERY',reason:''}))};
 const receipt=await f.operations.save({...f.request,input});assert.equal(receipt.ok,true);
 const view=async()=>incomingCbmView('NCT',[closed,...await f.readOrders()],f.tasks,await f.store.all('activity'),baseline);
 const first=await view();assert.equal(first.orders[0],closed);assert.equal(first.orders[1].status,'COMPLETE');assert.equal(first.orders[1].workroomStatus,'CBM_PENDING');
 assert.equal(first.orders[1].lines[1].accepted,10);assert.equal(first.orders[1].lines[1].cbmPending,true);
 assert.equal(first.missing.size,1);
 for(const bad of [{unitBarcode:'OTHER'},{cbmPerCtn:0},{packingSize:'8x1'},{costIssues:['DUPLICATE_BARCODE']},{costIssues:['POINTBASE_READ_FAILED']},{source:null}]){
  assert.equal(await recordIncomingCbm('NCT',first.missing,{'00B':{...f.point,...bad}},'activity',f.store,async()=>first.missing),0);
 }
 assert.equal(await recordIncomingCbm('NCT',first.missing,{'00B':f.point},'activity',f.store,async()=>new Map()),0);
 const changed=new Map([['B',{...f.tasks[1],packing:'6 x 1'}]]);
 assert.equal(await recordIncomingCbm('NCT',first.missing,{'00B':f.point},'activity',f.store,async()=>changed),0);
 const writes=await Promise.all([1,2].map(()=>recordIncomingCbm('NCT',first.missing,{'00B':f.point},'activity',f.store,async()=>first.missing)));
 assert.equal(writes[0]+writes[1],1);
 const final=await view();assert.equal(final.missing.size,0);assert.equal(final.orders[1].workroomStatus,'COMPLETE');
 assert.equal(final.orders[1].lines[1].cbmPerCtn,warehouseCbm('NCT',f.tasks[1],await f.store.all('activity')));
 assert.equal(final.orders[1].lines[1].cbmPerCtn,0.0246);
 const publicOrder=projectWarehouseReceivingOrder(final.orders[1]);assert.equal(publicOrder.lines[1].cbmPerCtn,0.0246);assert.ok(!JSON.stringify(publicOrder).includes('lpCtn'));
 await f.operations.save({...f.request,input});
 assert.equal((await f.store.all('activity')).filter(row=>row.action==='WAREHOUSE_RECEIPT_SAVED').length,1);
 assert.equal(final.orders[1].lines.reduce((s,line)=>s+line.accepted,0),20);
});
test('split uses validated customer line, no-carton stop is exempt, unknown parent remains held',async()=>{
 const f=setup(),[order]=await f.readOrders(),[a,b]=order.lines;
 const root=f.tasks[1],child={...root,id:'SUPPLY',procurementSource:true,customerDemandTaskId:root.id};
 const lines=[{...a,accepted:0,receivingStoppedWaiting:true},{...b,accepted:10,taskId:child.id}];
 const run=()=>incomingCbmView('NCT',[{...order,workroomStatus:'COMPLETE',lines}],[...f.tasks,child],[],new Set());
 assert.deepEqual([...run().missing.keys()],[root.id]);assert.equal(run().orders[0].lines[0].cbmPending,undefined);
 child.sourceLineId='other';assert.equal(run().missing.size,0);assert.equal(run().orders[0].cbmHold,true);
});
test('ordinary reads perform no writes, company baselines are isolated, saved historical list is stable', async()=>{
 const {store,data}=setup(),old={id:'OLD',workroomStatus:'COMPLETE'};
 await incomingCbmBaseline('NCT',[old],[],'activity',store);assert.equal(data.size,0);
 const outcomes=await Promise.all([1,2].map(()=>incomingCbmBaseline('NCT',[old],[],'activity',store,true)));
 assert.ok(outcomes.every(v=>v.has('OLD')));assert.equal(data.size,1);
 const active=await incomingCbmBaseline('NCT',[old,{id:'NEW',workroomStatus:'COMPLETE'}],await store.all('activity'),'activity',store);assert.ok(!active.has('NEW'));
 assert.ok(!(await incomingCbmBaseline('GHR',[],[],'ghr',store,true)).has('OLD'));
});
