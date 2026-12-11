const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const load = require('./load-master-module.cjs');

const { readPrivatePurchasePdf } = load('privatePurchasePdf.js');
const { canEnterDepartment } = load('staffManagementPolicy.js');
const { projectAccountSettlement, createAccountSettlementOperations } = load('accountSettlement.js');
const { createPurchaseOrderOperations } = load('purchaseOrderWorkflow.js');
const { receiptDocumentSnapshot } = load('purchaseDocsWorkflow.js');
const { transitionProcurementHandoff } = load('paymentHandoff.js');

const at = '2026-12-11T02:00:00.000Z';
const employee = { at, by: 'Finance QA', byStaffId: 'QA' };
const poId = 'a'.repeat(32);
const fileId = 'qa-file-12345';
const paymentId = 'qa-payment';
const bytes = Buffer.from('%PDF-1.4\nisolated receipt');
const base64 = bytes.toString('base64');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const proof = { fileId, type: 'PAYMENT', linked: true, name: 'QA Pay Slip.pdf', sha256 };

function privateFixture(company = 'NCT') {
  const roots = { NCT: '1grq9bx7TcVhI3baSzpkLG0zglCuBorjA', GHR: '1hZ4qVKtNP2oc4Fj5NXbEamdIWU0RR30o' };
  const secret = 'qa-only-not-a-real-secret-of-any-kind';
  const record = { staffStatus: 'ACTIVE', role: 'EMPLOYEE', staffAccess: { companyIds: [company], departmentAccess: { PURCHASE: 'VIEW', ACCOUNT: 'EDIT' } } };
  const payment = { id: paymentId, confirmed: true, proof: { ...proof } };
  const order = { company, details: { taskIds: ['line'], finance: { payments: [payment] } } };
  const file = { id: fileId, name: proof.name, mimeType: 'application/pdf', size: bytes.length, parents: [roots[company]], appProperties: { company, poId, sha256, type: 'PAYMENT' } };
  let bytesRead = 0;
  const permissions = [{ type: 'user', role: 'owner' }];
  const context = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => secret }) },
    ContentService: { MimeType: { JSON: '' }, createTextOutput: value => ({ setMimeType: () => JSON.parse(value) }) },
    console: { error() {} },
    Drive: { Files: { get: id => { assert.equal(id,fileId); return file; } }, Permissions: { list: () => ({ permissions }) } },
    DriveApp: { getFileById: () => { bytesRead++; return { getBlob: () => ({ getBytes: () => [...bytes] }) }; } },
    Utilities: { DigestAlgorithm: { SHA_256: '' }, computeDigest: (_, contents) => [...createHash('sha256').update(Buffer.from(contents)).digest()],
      base64Encode: value => Buffer.from(value).toString('base64') }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../apps-script/purchase-documents/Code.gs'), 'utf8'),context);
  const drive = input => context.doPost({ postData: { contents: JSON.stringify({ token: secret, ...input }) } });
  const read = overrides => readPrivatePurchasePdf({ company, department: 'PURCHASE', poId, fileId, paymentId, readStaff:async()=>({record}),
    canEnter:canEnterDepartment, readOrder:async id=>id===poId?order:null, requestPdf:async input=>drive(input), ...overrides });
  return { read, record, file, payment, order, permissions, bytesRead: () => bytesRead, drive };
}

test('both companies return the same private PDF to separately scoped Purchase and Finance staff',async()=>{
  for(const company of ['NCT','GHR']){
    const f=privateFixture(company);
    for (const department of ['PURCHASE','ACCOUNT']) {
      const record={staffStatus:'ACTIVE',role:'EMPLOYEE',staffAccess:{companyIds:[company],departmentAccess:{[department]:'VIEW'}}};
      const actual=await f.read({department,readStaff:async()=>({record})});
      assert.equal(actual.base64,base64);
      assert.equal(actual.name,proof.name);
      assert.equal(actual.url,undefined);
    }
    assert.equal(f.bytesRead(),2);
  }
});

test('no Drive read for Warehouse, Support, Sales, customer, unassigned admin, disabled employee or another company',async()=>{
  for(const department of ['WAREHOUSE','SUPPORT','SALES','CUSTOMER','PURCHASE','ACCOUNT']){
    const f=privateFixture();
    const record={staffStatus:'ACTIVE',role:'EMPLOYEE',staffAccess:{companyIds:['NCT'],departmentAccess:{WAREHOUSE:'EDIT'}}};
    await assert.rejects(()=>f.read({department,readStaff:async()=>({record})}));
    assert.equal(f.bytesRead(),0);
  }
  const f=privateFixture();
  await assert.rejects(()=>f.read({company:'GHR',readStaff:async()=>({record:{...f.record,role:'SUPER ADMIN'}})}));
  await assert.rejects(()=>f.read({readStaff:async()=>({record:{...f.record,staffStatus:'INACTIVE'}})}));
  await assert.rejects(()=>f.read({readStaff:async()=>{throw Error('Anonymous');}}));
  assert.equal(f.bytesRead(),0);
});

test('wrong P.O., unrelated file, removed proof and unsigned payment fail closed',async()=>{
  const f=privateFixture();
  await assert.rejects(()=>f.read({poId:'b'.repeat(32)}));
  await assert.rejects(()=>f.read({fileId:'other-file-id-54321'}));
  await assert.rejects(()=>f.read({paymentId:null}));
  f.payment.deletedProofs=[{fileId}];
  await assert.rejects(()=>f.read({}));
  f.payment.deletedProofs=[];
  f.payment.confirmed=false;
  await assert.rejects(()=>f.read({}));
  assert.equal(f.bytesRead(),0);
});

test('Drive itself rejects incorrect receipt identity, insecure sharing, untrusted hash and bad credentials',async()=>{
  const f=privateFixture();
  const input={action:'READ_PRIVATE_PO_PDF',company:'NCT',poId,fileId,sha256,name:proof.name,type:'PAYMENT'};
  assert.equal(f.drive({...input,token:'bad'}).error,'NOT_AUTHORIZED');
  assert.equal(f.drive({...input,poId:'b'.repeat(32)}).error,'FILE_IDENTITY_CONFLICT');
  f.permissions.push({type:'anyone',role:'reader'});
  await assert.rejects(()=>f.read({}));
  assert.equal(f.bytesRead(),0);
  f.permissions.pop();
  await assert.rejects(()=>f.read({requestPdf:async()=>({...f.drive(input),base64:Buffer.from('%PDF-1.4\nother').toString('base64')})}));
});

test('new request uses current SO; legacy gate and ownership are still applied',()=>{
  const row={company:'NCT',id:poId,version:'v1',supplierId:'supplier',number:'NCT-PO-2612301',amount:10000,taskIds:['line'],
    contentVersion:'c1',paymentRequestRevision:'request',termDays:0,finance:{paidCents:0},
    documents:[{type:'SO',fileId:'SO-1',sha256:'so',linked:true,cents:1000000,declaredCents:1000000}]};
  const req={action:'REQUEST_PAYMENT',purpose:'FULL',termDays:0,basisFileId:'SO-1',requestedCents:1000000,reason:'Supplier Sales Order'};
  assert.throws(()=>transitionProcurementHandoff(row,{},req,employee,'PURCHASE'),/Our PO/);
  row.documentWorkflowV2=true;
  assert.throws(()=>transitionProcurementHandoff(row,{},req,employee,'ACCOUNT'),/not authorized/);
  const submission=transitionProcurementHandoff(row,{},req,employee,'PURCHASE');
  assert.equal(submission.submission.paymentRequest.requestedCents,1000000);
  assert.equal(submission.submission.paymentRequest.documentWorkflowV2,true);
});

test('actual GRN and checked PI disagree until quantities and approved amounts match; credit retained once',()=>{
  const row={company:'NCT',id:poId,contentVersion:'v',documentWorkflowV2:true,documents:[],warehouse:{complete:true,issues:false},
    receiptLines:[{taskId:'test-line',hasReceipt:true,accepted:90}]};
  function doc(type,id,fields={}){row.documents.push({type,fileId:id,sha256:id,linked:true,...fields});}
  doc('GRN','GRN1',{declaredCents:900000,receiptQuantity:90,receiptVersion:receiptDocumentSnapshot(row).version});
  doc('INV','INV1');
  doc('CN','CN1');
  const p={...employee,id:paymentId,confirmed:true,direction:'PAYMENT',cents:1000000,proof};
  const details={finance:{payments:[p],amounts:[{fileId:'INV1',sha256:'INV1',cents:900000,quantity:89},{fileId:'CN1',sha256:'CN1',cents:100000,treatment:'ALREADY_INCLUDED'}]}};
  let state=projectAccountSettlement(row,details);
  assert.equal(state.docsWorkflow.discrepancy,true);
  assert.match(state.checkBlocker,/GRN and Purchase Invoice differ/);
  details.finance.amounts[0].quantity=90;
  state=projectAccountSettlement(row,details);
  assert.equal(state.docsWorkflow.overpaymentCents,100000);
  assert.equal(state.finance.payableCents,900000);
  assert.equal(state.finance.supplierCreditCents,0);
  details.finance.creditRecognition={...employee,reviewVersion:state.finance.reviewVersion,cents:100000};
  state=projectAccountSettlement(row,details);
  assert.equal(state.canCheck,true);
  assert.equal(state.finance.supplierCreditCents,100000);
  assert.equal(state.finance.paidCents,1000000);
  assert.equal(state.finance.payableCents,900000);
  row.receiptLines[0].accepted=89;
  state=projectAccountSettlement(row,details);
  assert.equal(state.docsWorkflow.current,false);
  assert.equal(state.finance.supplierCreditCents,0);
});

test('NCT and GHR purchase and finance writers process a prepayment, GRN, invoice and one credit end to end',async()=>{
  for(const company of ['NCT','GHR']){
    const records=new Map(),uploads=new Map(),clone=value=>structuredClone(value);
    const store={
      all:async collection=>[...records].filter(([key])=>key.startsWith(collection+'/')).map(([,row])=>clone(row)),
      read:async (collection,id)=>clone(records.get(collection+'/'+id)||null),
      insert:async (collection,row)=>{
        const key=collection+'/'+row._id;
        assert.equal(records.has(key),false);
        records.set(key,clone(row));
        return clone(row);
      },
      update:async (collection,row)=>{records.set(collection+'/'+row._id,clone(row));return clone(row);},
      remove:async (collection,id)=>records.delete(collection+'/'+id)
    };
    const task={id:'T',po:company+'-PO-QA',barcode:'2991128073800',supplierId:'S',customerId:'C',packing:'24',lpCtn:100,
      disc1:0,disc2:0,disc3:0,editVersion:'V1',procurement:{totalCtn:100},history:[]};
    const workspace={company,tasks:[task],suppliers:[{id:'S',name:'QA Supplier',shortName:'QA'}],customers:[{id:'C',name:'QA Customer'}]};
    let sequence=0;
    const documentService=async input=>{
      if(input.action==='ALLOCATE')return {fileId:'qa-doc-'+String(++sequence).padStart(5,'0')};
      assert.equal(input.action,'UPLOAD');
      uploads.set(input.fileId,input);
      return {...input,base64:undefined,ok:true};
    };
    const names={[company]:{activity:company+'Activity'}};
    const now=()=>new Date(at);
    const purchase=createPurchaseOrderOperations({store,names,documentService,now,readWorkspace:async()=>clone(workspace)});
    const finance=createAccountSettlementOperations({store,names,documentService,now,listOrders:purchase.list});
    const purchaser={memberId:'P',staffId:'P',staffName:'Purchase QA'}, accountant={memberId:'F',staffId:'F',staffName:'Finance QA'};
    const read=async ()=>(await purchase.list(company,purchaser))[0];
    async function submit(api,staff,action,fields={}){
      const row=await read();
      const request={company,staff,requestId:randomUUID(),input:{id:row.id,version:row.version,action,reason:'QA verification',...fields}};
      assert.equal((await api.save(request)).ok,true);
      return request;
    }
    const doc=(type,number,declaredCents)=>({type,number,date:'2026-12-11',declaredCents,base64:Buffer.from('%PDF-1.4\nQA '+number).toString('base64')});
    await submit(purchase,purchaser,'DOCUMENT',doc('SO','QA SO',1000000));
    const so=(await read()).documents[0];
    await submit(purchase,purchaser,'REQUEST_PAYMENT',{purpose:'FULL',basisFileId:so.fileId,termDays:0,requestedCents:1000000});
    await submit(finance,accountant,'TAKE_OWNERSHIP');
    await submit(finance,accountant,'PAYMENT_REVIEW',{stage:'REVIEWING',paperReceived:true,requestedCents:1000000});
    await submit(finance,accountant,'PAYMENT_PROCESSING',{bankClear:true});
    const payment=await submit(finance,accountant,'DOCUMENT_UPLOAD',{...doc('PAYMENT','QA Bank',1000000),cents:1000000,recipientChoice:'OTHER',paymentSource:'CASH'});
    assert.equal((await finance.save(payment)).ok,true);
    let row=await read();
    assert.equal(row.finance.payments.length,1);
    assert.equal(row.documents.some(d=>d.type==='PO'),false);
    await submit(finance,accountant,'PAYMENT_RESOLVED',{bankClear:true,outcome:'RECORDED',paymentId:row.finance.payments[0].id});

    const decision={supplierDecision:'CREDIT',customerDecision:'STOP',financeRequired:true};
    task.warehouse={accepted:90,issue:true,hasPhysicalReceipt:true};
    task.shortage=decision;
    task.quantityCases=[{id:'shortage',kind:'RECEIPT',signature:'current',quantity:10,decision}];
    const receipt=(await read()).docsWorkflow.receipt;
    await submit(purchase,purchaser,'DOCUMENT',{...doc('GRN','QA GRN',900000),receiptVersion:receipt.version,receiptQuantity:90});
    await submit(purchase,purchaser,'DOCUMENT',doc('INV','QA INV',900000));
    await submit(finance,accountant,'DOCUMENT_UPLOAD',{...doc('CN','QA CN',100000),cents:100000});
    row=await read();
    const invoice=row.documents.find(d=>d.type==='INV'),cn=row.documents.find(d=>d.type==='CN');
    const amounts=[{fileId:invoice.fileId,cents:900000,quantity:90},{fileId:cn.fileId,cents:100000,treatment:'ALREADY_INCLUDED'}];
    await submit(finance,accountant,'AMOUNTS',{amounts});
    row=await read();
    const beforeUnchanged=[...records.entries()];
    const unchanged=await finance.save({company,staff:accountant,requestId:randomUUID(),input:{
      id:row.id,version:row.version,action:'AMOUNTS',reason:'QA recheck',amounts
    }});
    assert.equal(unchanged.noChange,true);
    assert.deepEqual([...records.entries()],beforeUnchanged);
    const revised=[{...amounts[0],quantity:89},amounts[1]];
    await submit(finance,accountant,'AMOUNTS',{amounts:revised});
    row=await read();
    assert.equal(row.docsWorkflow.pi.quantity,89);
    assert.equal(row.docsWorkflow.discrepancy,true);
    await submit(finance,accountant,'AMOUNTS',{amounts});
    await submit(finance,accountant,'SHORTAGE_CLAIM',{caseId:'shortage',signature:'current',quantity:10,outcome:'CREDIT',cents:100000,cnAllocations:[{fileId:cn.fileId,cents:100000}]});
    await submit(finance,accountant,'RECOGNIZE_CREDIT',{cents:100000});
    await submit(finance,accountant,'CHECK',{enabled:true});
    row=await read();
    assert.equal(row.finance.paidCents,1000000);
    assert.equal(row.finance.payableCents,900000);
    assert.equal(row.finance.supplierCreditCents,100000);
    assert.equal(row.docsWorkflow.reconciled,true);
    assert.equal(uploads.size,5);
    assert.equal([...records.values()].some(record=>JSON.stringify(record).includes(base64)),false);
  }
});

test('the Finance page keeps the original stock adjustment preview switch',async()=>{
  const page=fs.readFileSync(path.resolve(__dirname,'../wix/account-department-page.js'),'utf8');
  const start=page.indexOf('const openingKind = ');
  const end=page.indexOf("if(message.type==='FINANCE_INVENTORY_OUTLOOK_REQUEST')",start);
  assert(start>=0&&end>start);
  const previews=[],responses=[];
  const handle=vm.runInNewContext('(async message=>{'+page.slice(start,end)+'})',{
    previewOpeningStock:async(...args)=>{previews.push(args);return {ok:true};},
    room:{postMessage:message=>responses.push(message)}
  });
  for(const [company,stockAdjustment] of [['NCT',true],['GHR',undefined]]){
    await handle({type:'FINANCE_OPENING_STOCK_PREVIEW_REQUEST',company,requestId:randomUUID(),input:{barcode:'QA SKU',stockAdjustment}});
  }
  assert.deepEqual(previews,[['NCT','QA SKU',true],['GHR','QA SKU',false]]);
  assert.deepEqual(responses.map(reply=>reply.type),[
    'FINANCE_OPENING_STOCK_PREVIEW_RESULT','FINANCE_OPENING_STOCK_PREVIEW_RESULT'
  ]);
});
