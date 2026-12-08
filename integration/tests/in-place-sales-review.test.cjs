'use strict';
(function tests() {
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm'), path=require('node:path');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'../..');
const from=(file,names,dependencies)=>vm.runInNewContext(
 fs.readFileSync(path.join(root,file),'utf8').replace(/^import .+;\r?$/gm,'').replace(/^export /gm,'')+
 '\n({'+names+'})',{Error,Date,JSON,Array,Set,Map,Object,Number,String,Math,Promise,URL,createHash,...dependencies});
const shared={};
shared.buildNctSubmission=from('backend/nctSubmissionPayload.js','buildNctSubmission',{}).buildNctSubmission;
shared.createNctSubmissionDelivery=from('backend/nctSubmissionDelivery.js','createNctSubmissionDelivery',shared).createNctSubmissionDelivery;
const {createNctIntake,createNctReceiptReader}=from('integration/backend/nctIntake.js',
 'createNctIntake,createNctReceiptReader',{});
function fixture(){
 const orderId='SALES-QA-001',customerId='CUS-QA-001',staff={staffId:'QA-STAFF',staffName:'QA Operator',loginEmail:'sales@example.test'};
 const order={customerId,orderId,isComplete:true,status:'CONFIRMED',currency:'MYR',companyName:'Synthetic',customerPoNumber:'QA-ONLY'};
 const line=(lineId,quantityCtn,barcode)=>({lineId,itemId:'SEL-'+lineId,customerId,orderId,barcode,itemName:'Test '+lineId,
  currency:'MYR',packingSize:'100G × 12',eaPerCtn:12,lockedUnitPriceEa:10/12,lockedUnitPrice:10,quantityCtn,lineAmount:10*quantityCtn,cbmPerCtn:.1});
 const lines=[line('L001',3,'880000000001'),line('L002',4,'880000000002'),line('L003',5,'880000000003'),line('L004',2,'880000000004')];
 const tables=new Map(), table=name=>{if(!tables.has(name))tables.set(name,new Map());return tables.get(name);};
 const pack=(id,title,data)=>({_id:id,title,customerId:data.customerId,orderId:data.orderId,payload:JSON.stringify(data)});
 table('WixBuyerOrders').set(orderId,pack(orderId,orderId,order));
 for(const item of lines){
  table('WixBuyerOrderLines').set(item.lineId,pack(item.lineId,item.lineId,item));
  table('WixBuyerListItems').set(item.itemId,pack(item.itemId,item.itemId,{customerId,productId:'PROD-'+item.lineId,
   barcode:item.barcode,packingSize:item.packingSize,ea:12,quoteStatus:'VIEW QUOTE',vipCurrency:'MYR',vipPriceCtn:12.55,
   draft:{priceCtn:9876}}));
  table('FMCGMALAYSIA').set('PROD-'+item.lineId,{_id:'PROD-'+item.lineId,ea:12,description:item.packingSize,pointBaseStatus:'ACTIVE'});
 }
 table('WixFxRates').set('MYR',{currency:'MYR',active:true,rateToMyr:1});
 const read=(name,id)=>table(name).get(id)||null;
 const clone=value=>value&&JSON.parse(JSON.stringify(value));
 const wixData={
  query(name){
   let predicates=[], limit=1000;
   const api={eq(key,value){predicates.push(item=>item[key]===value);return api;},
    hasSome(key,values){predicates.push(item=>values.includes(item[key]));return api;},
    limit(value){limit=value;return api;},
    async find(){return {items:[...table(name).values()].filter(item=>predicates.every(fn=>fn(item))).slice(0,limit).map(clone),hasNext:()=>false};}};
   return api;
  },
  async insert(name,row){if(read(name,row._id))throw Error('Duplicate');table(name).set(row._id,clone(row));return clone(row);},
  async update(name,row){if(!read(name,row._id))throw Error('Missing');table(name).set(row._id,clone(row));return clone(row);},
  async remove(name,id){table(name).delete(id);}
 };
 const items={bulkRemove:async(name,ids,{condition})=>{for(const id of ids)if(read(name,id)?.payload===condition.payload.$eq)table(name).delete(id);return {removed:1};}};
 const master=new Map();
 const store={read:async(coll,id)=>clone(master.get(coll+'/'+id)),insert:async(coll,row)=>{
  const key=coll+'/'+row._id;if(master.has(key))throw Error('Duplicate Master record');master.set(key,clone(row));return clone(row);
 }};
 const intake=createNctIntake({store,captureCosts:async barcodes=>Object.fromEntries(barcodes.map((barcode,index)=>[barcode,{
  unitBarcode:barcode,costCurrency:'MYR',capturedAt:'2026-12-08T01:00:00.000Z',costStatus:'CAPTURED',costIssues:[],
  eaPerCtn:12,lpPc:.8,lpCtn:9.6,disc1:0,disc2:0,disc3:0,netCostCtn:9.6,cbmPerCtn:.1,
  sortNo:barcode.endsWith('2')?'10':'20'
 }]))});
 const lookup=createNctReceiptReader({store});
 let lose=false, deliveries=0;
 const deps={auth:{elevate:fn=>fn},items,wixData,getSecret:async()=> 'test',...shared,
  fetch:async(_url,req)=>{
   const body=JSON.parse(req.body);
   if(body.action==='READ_RECEIPT')return {ok:true,json:()=>lookup(body.submission)};
   deliveries++;const response=await intake(body);
   if(lose){lose=false;throw Error('Synthetic lost acknowledgement');}
   return {ok:true,json:async()=>response};
  }};
 const helper=from('backend/nctSalesIntake.js','submitNctSalesOrder,readAcceptedSalesBatches',deps);
 const review=from('backend/sourceSalesOrderReview.js','runSalesReviewAction,readSalesReviewState',
  {...deps,...helper,createFmcgSalesOrderReceiver:fn=>fn});
 const run=(action,fields={})=>review.runSalesReviewAction({orderId,customerId,staff,action,...fields});
 return {lines,run,table,master,orderId,customerId,loseNext:()=>{lose=true;},deliveries:()=>deliveries};
}
test('original Sales Room action sends exactly two receipts after a lost first response and an explicit replay',async()=>{
 const qa=fixture();
 assert.equal((await qa.run('read')).lines.length,4);
 const batch1={requestId:'qa-batch-first-test-001',selection:[{lineId:'L001',qtyCtn:3,priceCents:1000},{lineId:'L002',qtyCtn:4,priceCents:1000}]};
 qa.loseNext();
 await assert.rejects(qa.run('submit',{destination:'NCT',batchRequest:batch1}),/receipt is not confirmed/i);
 assert.equal((await qa.run('read')).pendingBatch.requestId,batch1.requestId);
 const first=await qa.run('reconcile',{destination:'NCT',batchRequest:batch1});
 assert.equal(first.receipt.submissionId,'NCT-'+qa.orderId+'-1');
 assert.deepEqual(Array.from(first.lines,row=>row.state),['submitted','submitted','pending','pending']);
 const replay=await qa.run('submit',{destination:'NCT',batchRequest:batch1});
 assert.equal(replay.receipt.receiptId,first.receipt.receiptId);
 assert.equal(qa.deliveries(),1);
 const refresh={lineId:'L003',requestId:'qa-refresh-test-003',previousQty:5,previousCents:1000,priceCents:999999};
 const refreshed=await qa.run('refresh-price',refresh);
 assert.equal(refreshed.lines[2].priceCents,1255);
 assert.deepEqual(Array.from(refreshed.lines,row=>row.priceCents),[1000,1000,1255,1000]);
 await assert.rejects(qa.run('refresh-price',{...refresh,lineId:'L001'}),/already locked/i);
 await qa.run('remove-item',{lineId:'L004',requestId:'qa-remove-test-004',previousQty:2,previousCents:1000});
 const batch2={requestId:'qa-batch-second-test-002',selection:[{lineId:'L003',qtyCtn:5,priceCents:1255}]};
 await assert.rejects(qa.run('submit',{destination:'GHR',batchRequest:batch2}),/different receiving company/i);
 const second=await qa.run('submit',{destination:'NCT',batchRequest:batch2});
 assert.equal(second.receipt.submissionId,'NCT-'+qa.orderId+'-2');
 assert.deepEqual(Array.from(second.lines,row=>row.state),['submitted','submitted','submitted','cancelled']);
 assert.equal(qa.deliveries(),2);
 const receipts=[...qa.master.values()].filter(row=>row.action==='ORDER_RECEIVED');
 assert.equal(receipts.length,2);
 assert.equal(new Set([...first.receipt.taskIds,...second.receipt.taskIds]).size,3);
 const ids=[...qa.master.values()].filter(row=>row.sourceLineId).map(row=>row.sourceLineId).sort();
 assert.deepEqual(ids,['L001','L002','L003']);
});
test('refresh rejects a changed carton packing, a private price and a selection belonging to another customer',async()=>{
 const qa=fixture(), table=qa.table('WixBuyerListItems'), id='SEL-L001', original=table.get(id);
 const input={lineId:'L001',requestId:'qa-refresh-unavailable',previousQty:3,previousCents:1000};
 for(const change of [{quoteStatus:'RFQ'}, {customerId:'CUS-ELSEWHERE'}, {vipCurrency:'USD'}]){
  table.set(id,{...original,payload:JSON.stringify({...JSON.parse(original.payload),...change})});
  await assert.rejects(qa.run('refresh-price',input),/no published box price/);
 }
 table.set(id,original);
 qa.table('FMCGMALAYSIA').get('PROD-L001').description='100G × 24';
 await assert.rejects(qa.run('refresh-price',input),/no published box price/);
 assert.equal((await qa.run('read')).lines[0].priceCents,1000);
});
})();
