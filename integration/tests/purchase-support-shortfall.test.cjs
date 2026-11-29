const test=require('node:test');
const assert=require('node:assert/strict');
const load=require('./load-master-module.cjs');
const {projectPurchaseWorkspace}=load('purchaseProjection.js');
const {createQuantityCaseOperations}=load('purchaseQuantityCases.js');
const {customerCaseFeedback}=load('purchaseQuantityCases.js');
const {createSupportDeskOperations,readSupportDesks}=load('supportDesk.js');
const {projectPurchaseQuantities}=load('purchaseQuantityProjection.js');
const {deskTaskPortions}=load('shortloadResolutionModel.js');
const {project}=require('../../support-room/workroom-model.js');
const at='2026-11-19T12:00:00Z';
const staff={staffId:'TEST',staffName:'Test',memberId:'MEMBER',canDecideQuantityCase:true,packingDepartment:'SUPPORT'};
const names={NCT:{activity:'NCT'}};
const uuid=n=>String(n).padStart(8,'0')+'-1111-4111-8111-111111111111';
function fixture({shortReceipt=true}={}){
  const order={title:'ORDER',sourceLineId:'LINE',submissionId:'SUB',customerId:'FAKE',customerCompanyName:'Fake',description:'FAKE-SKU',image:'Fake product',imageAltText:'280ML x 24',orderId:24,orderQtyInCtn:50,transactionCurrency:'USD',masterReceivedTime:at};
  const task={_id:'TASK',title:'TASK',description:'ORDER',imageAltText:'LINE',purchaseQtyInCtn:50,receivedQtyInCtn:0,supplierId:'SUPPLIER',ourPoNumber:'FAKE-PO',purchaseStage:'WAITING_FOR_GOODS',lpPc:1,lpCtn:24,disc1:0,disc2:0,disc3:0};
  const rows=new Map();
  const activity=()=>[...rows.values()];
  const insert=(_,row)=>{const id=row._id||row.title;if(rows.has(id))throw Error('duplicate');rows.set(id,structuredClone(row));return structuredClone(row);};
  const store={all:async()=>activity(),read:async(_,id)=>rows.get(id)||null,insert:async(...args)=>insert(...args),remove:async(_,id)=>rows.delete(id)};
  const inputs=()=>({company:'NCT',orders:[order],tasks:[task],activity:activity(),suppliers:[{title:'SUPPLIER',companyName:'Fake Supplier'}],staff});
  const workspace=()=>({ ...projectPurchaseWorkspace(inputs()),activity:activity() });
  insert('',{title:'INTAKE',description:'ORDER',action:'ORDER_RECEIVED',result:'ACCEPTED',activityTime:at,details:{submissionId:'SUB',taskIds:['TASK']}});
  insert('',{title:'PLAN',description:'ORDER',image:'LINE',imageAltText:'TASK',action:'PURCHASE_PLAN_SAVED',result:'SAVED',activityTime:at,details:{beforeRevision:'',totalCtn:55,expectedExtra:5,customerCtn:50,transportMode:'SUPPLIER_DELIVER',draftPlan:true}});
  const receive=(title,accepted,beforeAccepted=0,beforeRevision='',issue=false)=>insert('',{title,description:'FAKE-PO',action:'WAREHOUSE_RECEIPT_SAVED',result:'SAVED',activityTime:at,details:{beforeRevision,lines:[{taskId:'TASK',orderId:'ORDER',sourceLineId:'LINE',planned:55,beforeAccepted,beforeRejected:0,accepted,rejected:0,kind:issue?'SHORT':'PARTIAL',issue,reason:'Internal fake receipt'}]}});
  if(shortReceipt)receive('RECEIPT',30,0,'',true);
  const decide=createQuantityCaseOperations({store,names,readWorkspace:async()=>workspace()});
  const desk=createSupportDeskOperations({store,names,readContext:async()=>workspace()});
  const receipt=()=>workspace().tasks[0].quantityCases.find(row=>row.kind==='RECEIPT');
  const request=route=>({company:'NCT',staff,requestId:uuid(1),input:{action:'DECIDE',id:receipt().id,version:workspace().quantityCasesVersion,supplierDeliveryDecision:'STOP',supplierDecision:'CN_PROMISED',customerShortfallRoute:route,reason:'Internal fake supplier outcome'}});
  const split=(id,qty,revision)=>({company:'NCT',staff,requestId:uuid(id),input:{action:'DESK_SPLIT',customerId:'FAKE',taskId:'TASK',desk:1,revision:'',shortfallRevision:revision,parts:[{desk:1,quantity:qty},{desk:0,quantity:50-qty}]}});
  return {activity,inputs,workspace,receipt,request,decide,desk,split,receive,store};
}
test('Support-only sourcing records the reason without exposing it in customer fulfilment',async()=>{
 const f=fixture({shortReceipt:false});
 const {orders:[order],tasks:[task]}=f.inputs();
 order.orderQtyInCtn=task.purchaseQtyInCtn=200;
 Object.assign(f.activity().find(event=>event.title==='PLAN').details,{totalCtn:110,customerCtn:110,expectedExtra:0});
 const row=()=>f.workspace().tasks.find(line=>line.id==='TASK');
 const request={company:'NCT',staff,requestId:uuid(120),input:{action:'DECIDE',
  id:row().quantityCases.find(item=>item.kind==='UNPLACED').id,version:f.workspace().quantityCasesVersion,
  customerDecision:'STOP',customerShortfallRoute:'SUPPORT_SPLIT',sourcingReason:'OTHER'}};
 await assert.rejects(f.decide(request),/description for Other/);
 await assert.rejects(f.decide({...request,requestId:uuid(121),input:{...request.input,sourcingReason:'UNRECOGNIZED'}}),/valid sourcing reason/);
 const decision={...request,requestId:uuid(122),input:{...request.input,reason:'Test internal cost detail',customerMessage:'Test message that must never be stored',expectedDate:'2026-11-30'}};
 const saved=await f.decide(decision);
 assert.deepEqual(await f.decide(decision),saved);
 const taskRow=row(), recorded=taskRow.quantityCases.find(item=>item.kind==='UNPLACED').decision;
 assert.equal(recorded.reason,'Other: Test internal cost detail');
 assert.equal(recorded.customerMessage,'');
 assert.equal(recorded.expectedDate,null);
 assert.equal(taskRow.customerShortfall.splitQuantity,110);
 assert.equal(taskRow.customerShortfall.toArrange,90);
 assert.equal(customerCaseFeedback(taskRow.quantityCases).customerMessage,'');
 assert.ok(!JSON.stringify(taskRow.customerShortfall).includes('Test internal cost detail'));
 const {readPackingWorkroom}=load('packingListService.js',{
  'customerFulfilmentService.js':{fulfilmentStore:{},readFulfilmentContext:async()=>({physicalContext:f.workspace()})},
  'packingListContext.js':{projectPackingContext:context=>context},
  'packingListOperations.js':{createPackingListOperations:()=>null,projectPackingWorkroom:()=>({lists:[],tasks:[{taskId:'TASK',customerId:'FAKE'}]})},
  'purchaseDocumentClient.js':{},
  'shortloadResolution.js':{createShortloadResolutionOperations:()=>null,pendingShortloadResolutions:()=>[]}
 });
 const support=await readPackingWorkroom('NCT',staff);
 assert.equal(support.tasks[0].customerShortfall.purchaseSourcingReason,'Other: Test internal cost detail');
 const warehouse=await readPackingWorkroom('NCT',{...staff,packingDepartment:'WAREHOUSE'});
 assert.ok(!JSON.stringify(warehouse).includes('Test internal cost detail'));
});
test('stopping sourcing without the new route still requires a Support split of the 100 issued cartons', async () => {
 const f = fixture({shortReceipt:false});
 const {orders:[order],tasks:[task]} = f.inputs();
 order.orderQtyInCtn = 200;
 task.purchaseQtyInCtn = 200;
 const plan = f.activity().find(event=>event.title==='PLAN');
 Object.assign(plan.details,{totalCtn:100,customerCtn:100,expectedExtra:0});
 const row=()=>f.workspace().tasks.find(line=>line.id==='TASK');
 const item=row().quantityCases.find(item=>item.kind==='UNPLACED');
 assert.equal(item.quantity,100);
 const request={company:'NCT',staff,requestId:uuid(101),input:{action:'DECIDE',id:item.id,
  version:f.workspace().quantityCasesVersion,customerDecision:'STOP',
  customerMessage:'Part of the order needs another arrangement.',reason:'No supplier can fill the remaining 100 cartons.'}};
 const decision=await f.decide(request);
 assert.deepEqual(await f.decide(request),decision);
 const handoff=row().customerShortfall;
 assert.deepEqual([handoff.stage,handoff.splitRequired,handoff.demand,handoff.splitQuantity,handoff.received,handoff.toArrange],['SOURCING',true,200,100,0,100]);
 await assert.rejects(f.desk({company:'NCT',staff,requestId:uuid(102),input:{action:'DESK_ASSIGN',customerId:'FAKE',taskId:'TASK',desk:1,revision:''}}),/Confirm the Purchase handoff/);
 const split={company:'NCT',staff,requestId:uuid(103),input:{action:'DESK_SPLIT',customerId:'FAKE',taskId:'TASK',desk:1,
  revision:'',shortfallRevision:handoff.revision,parts:[{desk:1,quantity:100},{desk:0,quantity:100}]}};
 await assert.rejects(f.desk({...split,requestId:uuid(104),input:{...split.input,parts:[{desk:1,quantity:101},{desk:0,quantity:99}]}}),/changed/);
 const saved=await f.desk(split);
 assert.deepEqual(await f.desk(split),saved);
 const desk=readSupportDesks(f.activity(),'NCT')[0];
 const parts=()=>deskTaskPortions(f.activity(),desk,row()).map(part=>[part.desk,part.quantity,part.allocated,part.planned]);
 assert.deepEqual(JSON.parse(JSON.stringify(parts())),[[1,100,0,100],[0,100,0,0]]);
 assert.deepEqual(JSON.parse(JSON.stringify(row().customerShortfall.remainder)),{quantity:100,covered:0,missing:100});
 assert.equal(row().customerShortfall.splitRequired,false);
 assert.equal(row().po,'FAKE-PO');
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
 const asset=name=>fs.readFileSync(path.join(__dirname,'../../purchase-live',name),'utf8');
 const nodes=new Map(['#allocationRows','#allocationConfirmations','#allocationSummary'].map(id=>[id,{innerHTML:''}]));
 const document={querySelector:selector=>nodes.get(selector)||null,querySelectorAll:()=>[]};
 const window={};
 vm.runInNewContext(asset('supplier-allocation-20261125-sourcing-handoff.js'),{window,document});
 vm.runInNewContext(asset('task-grid.js'),{window});
 vm.runInNewContext(asset('customer-allocation.js'),{window});
 window.customerAllocationPlan=load('customerAllocationPlan.js');
 const uiWorkspace=f.workspace();
 const modal={open:true,classList:{add(){},contains(){return true;}},querySelector(){return null;}};
 const ui=window.purchaseSupplierAllocation.create({workspace:()=>uiWorkspace,esc:String,
   num:value=>Number.isFinite(value)?value.toFixed(2):'—',modal:()=>modal,dialog(){},cache(){},savePending:()=>null,handIcon:()=>''});
 const remainderHtml=()=>nodes.get('#allocationRows').innerHTML.match(/class="allocation-waiting"[^>]*>[\s\S]*?<\/tr>/)[0];
 const handoffState=uiWorkspace.tasks[0].customerShortfall;
 handoffState.arranged=false;
 ui.open('TASK');
 assert.match(remainderHtml(),/<select[^>]*data-allocation-field="supplierId"/);
 handoffState.arranged=true;
 ui.open('TASK');
 assert.match(remainderHtml(),/Sourcing stopped.*Unassigned.*>100</);
 assert.doesNotMatch(remainderHtml(),/<select|<input/);
 assert.match(nodes.get('#allocationRows').innerHTML,/>FAKE-PO<\/button>/);
 uiWorkspace.tasks[0].supplyAllocation.gap=1;
 ui.open('TASK');
 assert.match(remainderHtml(),/<select[^>]*data-allocation-field="supplierId"/);
 const shop=f.workspace();
 const product={company:'NCT',barcode:row().barcode,packing:row().packing,ea:row().ea};
 const target={...product,id:'TASK',customerId:'FAKE',demand:200,batches:[{id:'WHOLE',quantity:200,waiting:100}]};
 const lender={...product,id:'LENDER',customerId:'OTHER',demand:100,batches:[{id:'WHOLE',quantity:100}]};
 const stock=(id,quantity,targets=[],received=true)=>({...product,id,usableReceived:quantity,availablePhysical:quantity,targets,received});
 const renderRemainder=sources=>{
  const allocationContext={company:'NCT',version:'V',tasks:[target,lender],sources,loans:[]};
  const markup=window.purchaseTaskGrid.render({rows:shop.tasks,tasks:shop.tasks,customers:shop.customers,suppliers:shop.suppliers,allocations:shop.allocations,allocationContext,selected:new Set(),selectedSources:new Set(),expanded:new Set(),active:true,orders:[],age:()=>'',quantityCells:()=>'<td class="order-quantity"></td><td class="received-quantity"></td>',drafts:new Map(),riskDeal:()=>false});
  const remainder=markup.match(/class="source-row waiting-row"[^>]*>[\s\S]*?<\/tr>/)[0];
  assert.doesNotMatch(remainder,/supplier-head|data-plan-task|data-sources|>ALLOC</);
  return remainder;
 };
 const loanStock=quantity=>stock('BORROW',quantity,[{taskId:'LENDER',quantity}]);
 assert.doesNotMatch(renderRemainder([]),/<button/);
 assert.doesNotMatch(renderRemainder([stock('INCOMING',100,[],false)]),/<button/);
 assert.match(renderRemainder([stock('FREE',100)]),/data-customer-allocate="TASK"[^>]*>Use Stock</);
 assert.doesNotMatch(renderRemainder([stock('FREE',100)]),/>Borrow</);
 assert.match(renderRemainder([loanStock(100)]),/data-customer-borrow="TASK"[^>]*>Borrow</);
 assert.doesNotMatch(renderRemainder([loanStock(50)]),/<button/);
 assert.match(renderRemainder([stock('FREE',20),loanStock(80)]),/>Use Stock<[\s\S]*>Borrow</);
 const buyerLine=()=>projectPurchaseQuantities({...f.inputs(),customerId:'FAKE',requests:[{orderId:'ORDER',submissionId:'SUB'}],workspace:f.workspace()}).orders[0].lines[0];
 assert.deepEqual([buyerLine().orderedQtyCtn,buyerLine().receivedQtyCtn],[200,0]);
 assert.equal(f.activity().filter(event=>event.action==='WAREHOUSE_RECEIPT_SAVED').length,0);
 await f.store.insert('',{title:'QA-RECEIPT-100',description:'FAKE-PO',action:'WAREHOUSE_RECEIPT_SAVED',result:'SAVED',activityTime:at,
  details:{beforeRevision:'',lines:[{taskId:'TASK',orderId:'ORDER',sourceLineId:'LINE',planned:100,beforeAccepted:0,beforeRejected:0,accepted:100,rejected:0,kind:'COMPLETE',issue:false}]}});
 assert.deepEqual(JSON.parse(JSON.stringify(parts())),[[1,100,100,100],[0,100,0,0]]);
 assert.deepEqual([buyerLine().orderedQtyCtn,buyerLine().receivedQtyCtn],[200,100]);
});

test('shortfall handoff and split preserve order, original PO and the four views after another 10 cartons',async()=>{
 const f=fixture(),row=()=>f.workspace().tasks[0];
 assert.equal(row().procurement.totalCtn,55);
 assert.equal(row().procurement.customerCtn,50);
 assert.equal(f.receipt().quantity,25);
 assert.equal(row().customerShortfall.received,30);
 assert.equal(row().customerShortfall.splitRequired,false);
 const request=f.request('SUPPORT_SPLIT');
 const accepted=await f.decide(request);
 assert.deepEqual(await f.decide(request),accepted);
 const handoff=row().customerShortfall;
 assert.equal(handoff.splitRequired,true);
 assert.equal(handoff.remainder,null);
 const split=f.split(2,30,handoff.revision);
 const saved=await f.desk(split);
 assert.deepEqual(await f.desk(split),saved);
 assert.deepEqual(JSON.parse(JSON.stringify(row().customerShortfall.remainder)),{quantity:20,covered:0,missing:20});
 f.receive('RECEIPT-2',40,30,'RECEIPT');
 const after=row(), activity=f.activity(), desk=readSupportDesks(activity,'NCT')[0];
 assert.equal(after.customerShortfall.splitRequired,false);
 assert.deepEqual(JSON.parse(JSON.stringify(after.customerShortfall.remainder)),{quantity:20,covered:10,missing:10});
 const fsView=require('node:fs'),vmView=require('node:vm'),pathView=require('node:path'),window={};
 const code=fsView.readFileSync(pathView.join(__dirname,'../../purchase-live/task-grid.js'),'utf8');
 vmView.runInNewContext(code,{window});
 const shop=f.workspace();
 const markup=window.purchaseTaskGrid.render({rows:shop.tasks,tasks:shop.tasks,customers:shop.customers,suppliers:shop.suppliers,allocations:shop.allocations,selected:new Set(),selectedSources:new Set(),expanded:new Set(),active:true,orders:[],age:()=>'',quantityCells:line=>'<td class="order-quantity">'+line.ord+' | '+line.sourcing.orderedCtn+'</td><td class="received-quantity">'+line.sourcing.receivedCtn+'</td>',drafts:new Map(),riskDeal:()=>false});
 assert.match(markup,/50 \| 55/);assert.match(markup,/FAKE-PO/);
 assert.equal((markup.match(/data-waiting-for="TASK"/g)||[]).length,1);
 assert.match(markup,/Covered 10 · To arrange 10/);
 const parts=deskTaskPortions(activity,desk,after).map(part=>({...part,taskId:'TASK'}));
 const support=project({company:'NCT',customers:[{id:'FAKE',name:'Fake'}],lines:[{taskId:'TASK',customerId:'FAKE',orderId:'ORDER',requested:50,allocated:40,plannedAllocated:50}]},{company:'NCT',tasks:[{taskId:'TASK',customerShortfall:after.customerShortfall}],portions:parts},{company:'NCT',desks:[desk]});
 assert.deepEqual(JSON.parse(JSON.stringify(support.orders[0].lines[0].deskPortions.map(part=>[part.desk,part.quantity,part.allocated]))),[[1,30,30],[0,20,10]]);
 const reply=projectPurchaseQuantities({...f.inputs(),customerId:'FAKE',requests:[{orderId:'ORDER',submissionId:'SUB'}],workspace:f.workspace()});
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
 const script=fs.readFileSync(path.join(__dirname,'../../backend/masterQuantityProjection.js'),'utf8').replace('export function','function');
 const apply=vm.runInNewContext(script+';applyMasterQuantities');
 const original={orderId:'ORDER',masterReceipt:{submissionId:'SUB'},lines:[{lineId:'LINE',barcode:'FAKE-SKU',quantityCtn:50,lockedPriceCtn:25.20}]};
 const line=reply.orders[0].lines[0];
 for(const view of ['Sales Room','Buyer Room']){
   const [order]=apply('FAKE',[original],reply);
   const item=order.lines[0];
   assert.deepEqual([item.quantityCtn,item.committedQtyCtn,item.receivedQtyCtn,item.lockedPriceCtn],[50,0,40,25.20],view);
   assert.doesNotMatch(JSON.stringify(order),/Internal fake|SUPPORT_SPLIT|FAKE-PO|CN_PROMISED|shortfallRevision/);
 }
 assert.deepEqual([line.orderedQtyCtn,line.committedQtyCtn,line.receivedQtyCtn],[50,0,40]);
 assert.doesNotMatch(JSON.stringify(reply),/Internal fake|SUPPORT_SPLIT|FAKE-PO|CN_PROMISED|shortfallRevision/);
 assert.equal(activity.filter(row=>row.action==='PURCHASE_QUANTITY_CASE_DECIDED').length,1);
 assert.equal(activity.filter(row=>row.action==='SUPPORT_DESK_SAVED').length,1);
});
test('the allocation route leaves Support out, and stale split quantities require fresh review',async()=>{
 const allocate=fixture();await allocate.decide(allocate.request('ALLOCATE'));
 assert.equal(allocate.workspace().tasks[0].customerShortfall.splitRequired,false);
 const f=fixture();await f.decide(f.request('SUPPORT_SPLIT'));const revision=f.workspace().tasks[0].customerShortfall.revision;
 f.receive('RECEIPT-2',40,30,'RECEIPT');await assert.rejects(f.desk(f.split(2,30,revision)),/changed/);
 const current=await f.desk(f.split(3,40,revision));assert.ok(current.ok);
});

test('allocating 20 borrowed cartons uses a single stock movement and keeps the original receipt at 30',async()=>{
 const f=fixture();
 await f.decide(f.request('ALLOCATE'));
 const task=f.workspace().tasks[0];
 const donor={...task,id:'DONOR',customerId:'OTHER',orderId:'OTHER-ORDER',sourceLineId:'OTHER-LINE',ord:40,requested:40,inc:40,po:'DONOR-PO',procurement:{totalCtn:40,customerCtn:40,expectedExtra:0},warehouse:{hasPhysicalReceipt:true,accepted:40},supplyAllocation:{received:40,waiting:0},quantityCases:[]};
 const {createPlannerAllocationOperations,allocationVersion,allocatedTo}=load('plannerAllocation.js');
 const {readAllocationLoans}=load('customerAllocationContext.js');
 const workspace={company:'NCT',tasks:[task,donor]};
 const save=createPlannerAllocationOperations({store:f.store,names,readWorkspace:async()=>workspace});
 const request={company:'NCT',staff,requestId:uuid(4),input:{action:'ALLOCATE',planMode:'CUSTOMER',version:allocationVersion(workspace,f.activity()),taskId:'TASK',batchId:'WHOLE',fulfilNow:true,borrow:true,donorTaskId:'DONOR'}};
 const receipt=await save(request);
 assert.deepEqual(await save(request),receipt);
 assert.equal(allocatedTo('TASK',f.activity()).quantity,50);
 assert.equal(allocatedTo('DONOR',f.activity()).quantity,20);
 assert.equal(readAllocationLoans(f.activity())[0].outstanding,20);
 assert.equal(f.receipt().accepted,30);
 assert.equal(f.activity().filter(row=>row.action==='PLANNER_ALLOCATION_SAVED').length,1);
 assert.equal(f.activity().filter(row=>row.action==='SUPPORT_DESK_SAVED').length,0);
});

test('an existing 50-carton authorization is excluded from Buyer commitment until Support confirms 30 + 20',async()=>{
 const f=fixture({shortReceipt:false});
 const {createPackingListOperations,packingVersion}=load('packingListOperations.js');
 const {projectPackingContext}=load('packingListContext.js');
 const assigned=await f.desk({company:'NCT',staff,requestId:uuid(11),input:{action:'DESK_ASSIGN',customerId:'FAKE',taskId:'TASK',desk:1,revision:''}});
 const readContext=async()=>projectPackingContext(f.workspace());
 const packing=createPackingListOperations({store:f.store,names,readContext,now:()=>new Date(at)});
 const sent=await packing({company:'NCT',staff,requestId:uuid(12),input:{action:'DESK_SEND',customerId:'FAKE',desk:1,deskRevision:assigned.deskState.revision,version:packingVersion(await readContext()),lines:[{taskId:'TASK',quantity:50}]}});
 assert.equal(sent.list.lines[0].quantity,50);
 f.receive('RECEIPT',30,0,'',true);
 const decision=f.request('SUPPORT_SPLIT');
 const receipt=await f.decide(decision);
 assert.deepEqual(await f.decide(decision),receipt);
 await assert.rejects(f.decide({...f.request('ALLOCATE'),requestId:uuid(13)}),/already sent to Support/);
 const query=()=>projectPurchaseQuantities({...f.inputs(),customerId:'FAKE',requests:[{orderId:'ORDER',submissionId:'SUB'}],workspace:f.workspace()});
 const before=query().orders[0].lines[0],asData=value=>JSON.parse(JSON.stringify(value));
 assert.equal(before.committedQtyCtn,50,'Existing operational authorization stays available to staff during review');
 assert.deepEqual(asData(before.customerShipment),{currentQtyCtn:30,confirmedQtyCtn:0,pendingQtyCtn:20});
 const handoff=f.workspace().tasks[0].customerShortfall;
 const edit=f.split(14,30,handoff.revision);edit.input.revision=sent.deskState.revision;
 const confirmed=await f.desk(edit);
 assert.deepEqual(await f.desk(edit),confirmed);
 const allocation=confirmed.deskState.assignments.find(row=>row.taskId==='TASK');
 assert.deepEqual(asData(allocation.parts),[{desk:0,quantity:20},{desk:1,quantity:30}]);
 assert.equal(allocation.shortfallSplitOrigin.desk,1);
 assert.ok(Number.isFinite(Date.parse(allocation.shortfallSplitOrigin.at)));
 const after=query().orders[0].lines[0];
 assert.equal(after.committedQtyCtn,30);
 assert.deepEqual(asData(after.customerShipment),{currentQtyCtn:30,confirmedQtyCtn:30,pendingQtyCtn:20});
 const facts=f.activity().filter(row=>row.action==='SUPPORT_PACKING_LIST_CURRENT');
 assert.equal(facts.length,1);
 assert.equal(facts[0].details.list.lines[0].quantity,50,'Prior authorization remains in history');
 const livePacking=await readContext();
 assert.equal(livePacking.lists[0].lines[0].quantity,30,'Warehouse uses the confirmed 30');
 for(const mode of ['before','after']){
   const result=mode==='before'?before:after;
   const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
   const adapter=fs.readFileSync(path.join(__dirname,'../../backend/masterQuantityProjection.js'),'utf8').replace('export function','function');
   const apply=vm.runInNewContext(adapter+';applyMasterQuantities');
   const response=query();response.orders[0].lines[0]=result;
   const [out]=apply('FAKE',[{orderId:'ORDER',masterReceipt:{submissionId:'SUB'},lines:[{lineId:'LINE',barcode:'FAKE-SKU',quantityCtn:50,lockedPriceCtn:25.2}]}],response);
   const projected=out.lines[0];
   assert.equal(projected.quantityCtn,50);
   const buyer=fs.readFileSync(path.join(__dirname,'../../buyer-room.html'),'utf8');
   const summary=buyer.slice(buyer.indexOf('function shortfallShipmentHtml('),buyer.indexOf('function customerFulfilmentHtml('));
   const committed=buyer.match(/function trackingCommittedQty\(entry\)\{[^\n]+/)[0];
   const view=vm.runInNewContext(summary+'\n'+committed+';({shortfallShipmentHtml,trackingCommittedQty})',{completedLineQty:()=>0});
   assert.match(view.shortfallShipmentHtml(projected),mode==='before'?/30 CTN · Awaiting confirmation/:/30 CTN · Confirmed/);
   assert.match(view.shortfallShipmentHtml(projected),/20 CTN awaiting arrangement/);
   assert.equal(view.trackingCommittedQty({line:projected}),mode==='before'?0:30);
   assert.doesNotMatch(view.shortfallShipmentHtml(projected),/Desk|Purchase|CN|borrow/i);
 }
});

test('old Purchase actions cannot allocate against a handed-off line or the original line after splitting',async()=>{
 const f=fixture();
 await f.decide(f.request('SUPPORT_SPLIT'));
 const {createPlannerAllocationOperations,allocationVersion}=load('plannerAllocation.js');
 const save=createPlannerAllocationOperations({store:f.store,names,readWorkspace:async()=>f.workspace()});
 const request=id=>({company:'NCT',staff,requestId:uuid(id),input:{action:'ALLOCATE',planMode:'CUSTOMER',taskId:'TASK',batchId:'WHOLE',version:allocationVersion(f.workspace(),f.activity())}});
 await assert.rejects(save(request(16)),/sent to Support/);
 const state=f.workspace().tasks[0].customerShortfall;
 await f.desk(f.split(17,30,state.revision));
 await assert.rejects(save(request(18)),/current remainder row/);
 const forged=request(19);forged.input.shortfallRemainderRevision='stale';
 await assert.rejects(save(forged),/current remainder row/);
 const remainder=request(20);remainder.input.shortfallRemainderRevision=state.revision;
 await save(remainder); // Existing own stock can be made explicit without assigning new cartons.
 assert.equal(f.workspace().tasks[0].supplyAllocation.received,30);
});
