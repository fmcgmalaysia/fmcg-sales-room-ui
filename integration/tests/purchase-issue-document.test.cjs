'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const { createHash, randomUUID }=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const pdfLib=require('pdf-lib');
const { PDFDocument }=pdfLib;
const { compileFunction }=require('node:vm');
const load=require('./load-master-module.cjs');
const { createPurchaseOrderOperations }=load('purchaseOrderWorkflow.js');
// pdf-lib checks PDFPage options against its own JavaScript realm.
const documentSource=fs.readFileSync(path.join(__dirname,'../backend/purchaseIssueDocument.js'),'utf8')
  .replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const { buildPurchaseIssue, purchaseIssueSupplier, renderPurchaseIssue }=compileFunction(
  documentSource+'\nreturn {buildPurchaseIssue,purchaseIssueSupplier,renderPurchaseIssue};',
  ['PDFDocument','PageSizes','StandardFonts','rgb','Buffer','PO_LOGOS']
)(pdfLib.PDFDocument,pdfLib.PageSizes,pdfLib.StandardFonts,pdfLib.rgb,Buffer,load('purchaseIssueLogos.js').PO_LOGOS);

const staff={staffId:'QA-STAFF',staffName:'QA Purchaser',memberId:'QA-MEMBER'};
function fixture(company,{long=false,reset=false,existing=false,locked=false}={}){
  const rows=new Map(), files=new Map();
  let sequence=0, calls=0;
  const supplier={companyName:'QA FOOD SUPPLIER SDN. BHD.',address:'1 QA Office, Johor',warehouseAddress:'2 QA Depot, Johor'};
  const tasks=Array.from({length:long?34:2},(_,i)=>({
    id:'QA-LINE-'+i, po:company+'-PO-QA-CHECK', supplierId:'QA-SUPPLIER',customerId:'QA-CUSTOMER',
    barcode:'9000000000'+String(i).padStart(3,'0'),
    name:i===0?'QA ORANGE FRUIT DRINK':'QA WAFER STOCK FOR SUPPLIER PURCHASE ORDER TEST '+i,
    packing:'250ML x 24', lpCtn:30, disc1:.10,disc2:0,disc3:2,editVersion:'ED-'+i,
    procurement:{totalCtn:i===0?5:4,transportMode:company==='GHR'?'SELF_COLLECT':'SUPPLIER_DELIVER',costing:{
      mode:'FOC',moneySource:'PRICES',paidCtn:4,freeCtn:i===0?1:0,amountCents:10000,averageCostCtn:i===0?20:25,
      prices:{lpCtn:30,disc1:.10,disc2:0,disc3:2}
    }},
    history:[{id:'QA-ASSIGN',action:'PURCHASE_PO_ASSIGNED',result:'SAVED',time:'2026-12-07T18:10:00Z',actor:'QA Purchaser'}]
  }));
  const workspace={company,tasks,suppliers:[{id:'QA-SUPPLIER',name:'QA Supplier',shortName:'QA'}],customers:[{id:'QA-CUSTOMER',name:'QA only'}]};
  if(existing||locked) rows.set('PurchaseOrders/TEST-PO',{
    _id:'TEST-PO',company,details:{taskIds:tasks.map(row=>row.id),documents:existing?[{type:'PO',fileId:'LEGACY-FILE',number:tasks[0].po,linked:true,uploadedAt:'2026-12-08T02:00:00Z'}]:[],
      ...(locked?{finance:{payments:[{id:'QA-PAYMENT',confirmed:true,direction:'PAYMENT',cents:10000}]}}:{})}
  });
  const store={
    all:async collection=>Array.from(rows.entries()).filter(([key])=>key.startsWith(collection+'/')).map(([,value])=>structuredClone(value)),
    read:async(collection,id)=>structuredClone(rows.get(collection+'/'+id)||null),
    insert:async(collection,row)=>{const key=collection+'/'+row._id;if(rows.has(key))throw Error('duplicate');rows.set(key,structuredClone(row));return row;},
    update:async(collection,row)=>{rows.set(collection+'/'+row._id,structuredClone(row));return row;},
    remove:async(collection,id)=>rows.delete(collection+'/'+id)
  };
  const operations=createPurchaseOrderOperations({
    store,readWorkspace:async()=>workspace,names:{[company]:{activity:company+'Activity'}},now:()=>new Date('2026-12-09T09:00:00Z'),
    issueDocument:{build:buildPurchaseIssue,render:renderPurchaseIssue,readSupplier:async()=>purchaseIssueSupplier(supplier)},
    documentService:async request=>{
      if(request.action==='ALLOCATE')return {fileId:company+'-QA-FILE-'+(++sequence)};
      const bytes=Buffer.from(request.base64,'base64');
      assert.equal(createHash('sha256').update(bytes).digest('hex'),request.sha256);
      if(files.has(request.fileId))assert.deepEqual(files.get(request.fileId),bytes);
      files.set(request.fileId,bytes);
      if(++calls===1&&reset)throw Error('QA upload response lost');
      return {...request,ok:true};
    }
  });
  const preview=()=>operations.previewIssue(company,staff,tasks[0].id,true);
  const save=(p,requestId=randomUUID())=>operations.save({company,staff,requestId,input:{action:'ISSUE_PO',id:p.id,version:p.version,previewKey:p.previewKey}});
  return { operations,preview,save,workspace,files,rows,supplier,allocations:()=>sequence,uploads:()=>calls };
}

for(const company of ['NCT','GHR'])test(company+' issues one exact PDF and reopens it from the current P.O. file',async()=>{
  const f=fixture(company,{long:true,reset:company==='GHR'}), p=await f.preview();
  assert.equal(f.rows.size,0,'preview is read-only');
  const [order]=await f.operations.list(company,staff);
  const model=buildPurchaseIssue({company,order,workspace:f.workspace,supplier:purchaseIssueSupplier(f.supplier),staff});
  const [paid,free]=model.groups[0];
  assert.equal(paid.unitPrice,'25.00');assert.equal(paid.amount,10000);assert.equal(paid.quantity,4);
  assert.equal(free.unitPrice,'0.00');assert.equal(free.amount,0);assert.equal(free.quantity,1);
  assert.equal(model.total,340000);
  assert.equal(model.transport,company==='NCT'?'Deliver to':'Self Collection');
  assert.equal(model.shippingAddress.includes('QA Depot'),company==='GHR');
  assert.equal('termDays' in model,false);
  const request=randomUUID();
  if(company==='GHR')await assert.rejects(f.save(p,request),/QA upload response lost/);
  if(company==='GHR')assert.equal((await f.operations.list(company,staff))[0].documentStates.PO.state,'MISSING');
  const result=await f.save(p,request);
  assert.deepEqual(await f.save(p,request),result);
  const updated=(await f.operations.list(company,staff))[0];
  assert.equal(updated.documentStates.PO.state,'AVAILABLE');
  assert.equal(updated.documents.length,1);
  assert.equal(updated.documents[0].systemIssued,true);
  assert.equal(updated.documents[0].fileId,(await f.preview()).fileId);
  await assert.rejects(f.save(p),/Purchase order changed|already stored/);
  const latest={...p,version:updated.version};
  await assert.rejects(f.save(latest),/already stored/);
  assert.equal(f.allocations(),1);
  assert.equal(f.uploads(),company==='GHR'?2:1);
  const issued=f.files.get(updated.documents[0].fileId);
  assert.deepEqual(issued,Buffer.from(p.base64,'base64'));
  assert.ok((await PDFDocument.load(issued)).getPageCount()>1);
  if(process.env.PURCHASE_ISSUE_QA_ARTIFACTS)fs.writeFileSync(path.join(process.env.PURCHASE_ISSUE_QA_ARTIFACTS,company+'-QA.pdf'),issued);
});
test('supplier edit after preview blocks issue until a new preview',async()=>{
  const f=fixture('GHR'),p=await f.preview();
  f.supplier.warehouseAddress='3 QA DEPOT';
  await assert.rejects(f.save(p),/preview changed/);
  assert.equal(f.allocations(),0);
  await f.save(await f.preview());
  assert.equal(f.allocations(),1);
});
test('existing uploaded PO and Finance lock never allocate a new file',async()=>{
  const archived=fixture('NCT',{existing:true});
  const {fileId}=await archived.preview();
  assert.equal(fileId,'LEGACY-FILE');
  const [row]=await archived.operations.list('NCT',staff);
  await assert.rejects(archived.save({id:row.id,version:row.version,previewKey:'a'.repeat(32)}),/already stored/);
  const locked=fixture('GHR',{locked:true});
  assert.match((await locked.preview()).blocker,/locked/);
  assert.equal(archived.allocations()+locked.allocations(),0);
});
test('simultaneous issue requests do not create two files',async()=>{
  const f=fixture('NCT'),p=await f.preview();
  const results=await Promise.allSettled([f.save(p),f.save(p)]);
  assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
  assert.equal(f.allocations(),1);
  assert.equal(f.files.size,1);
});

test('FOC-only product stays on the paid P.O. at zero cost and keeps its carton quantity',async()=>{
  const f=fixture('NCT'), [a,b]=f.workspace.tasks;
  const {calculatePlanCosting}=load('purchasePlan.js');
  const prices={lpPc:1.25,lpCtn:30,disc1:.1,disc2:0,disc3:2};
  for(const line of [a,b]){
    line.procurement.totalCtn=50;
    line.procurement.costing=calculatePlanCosting({schema:1,mode:'NORMAL',moneySource:'PRICES',paidCtn:50,freeCtn:0,prices},50,24);
  }
  const zero={lpPc:0,lpCtn:0,disc1:0,disc2:0,disc3:0};
  const costing=calculatePlanCosting({schema:1,mode:'FOC',moneySource:'PRICES',paidCtn:0,freeCtn:10,prices:zero,amountCents:0},10,24);
  const c={...b,id:'QA-LINE-2',barcode:'9000000000002',name:'QA THIRD PRODUCT',costCurrency:'MYR',ea:24,
    procurement:{...b.procurement,totalCtn:10,costing},warehouse:{accepted:5}};
  f.workspace.tasks.push(c);
  const preview=await f.preview();
  assert.deepEqual(preview.model.groups.flat().map(line=>[line.quantity,line.amount,line.free]),[[50,125000,false],[50,125000,false],[10,0,true]]);
  assert.equal(preview.model.totalCents||preview.model.total,250000);
  const stockCost=load('stockValuationService.js').sourceCost(c);
  assert.equal(stockCost.status,'CONFIRMED');
  assert.equal(stockCost.unit,0);
  await f.save(preview);
  assert.equal(f.files.size,1);
  for(const line of [a,b])line.procurement={...line.procurement,totalCtn:10,costing};
  await assert.rejects(f.preview(),/Include a paid product/);
});
