const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),load=require('./load-master-module.cjs');
function fixture(){
 const product={company:'NCT',barcode:'SKU',packing:'72G x48',ea:48},context={company:'NCT',version:'snapshot1',loans:[],tasks:[{...product,id:'A',customerId:'CA',demand:250,batches:[{id:'A1',quantity:250}]},{...product,id:'B',customerId:'CB',demand:280,batches:[{id:'B1',quantity:280}]}],sources:[{...product,id:'SA',received:true,usableReceived:200,availablePhysical:200,targets:[{taskId:'A',quantity:200}]},{...product,id:'SB',received:true,usableReceived:280,availablePhysical:280,targets:[{taskId:'B',quantity:280}]},{...product,id:'FREE',received:true,usableReceived:20,availablePhysical:20,targets:[]}]};
 const window={customerAllocationPlan:load('customerAllocationPlan.js')},elements={'#borrowCustomer':{value:'B'},'#dialogError':{textContent:''}},dialogs=[],saves=[],statuses=[],workspace={allocationContext:context,tasks:[{id:'A',name:'Product',packing:'72G x48'}],customers:[{id:'CA',name:'Customer A'},{id:'CB',name:'Customer B'}]};let blocked=false;
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../purchase-live/customer-allocation.js'),'utf8'),{window,document:{querySelector:key=>elements[key]}});
 const ui=window.purchaseCustomerAllocation.create({workspace:()=>workspace,dialog:(...args)=>dialogs.push(args),esc:String,quantity:String,mutate:(...args)=>{saves.push(args);blocked=true;},status:(...args)=>statuses.push(args),blocked:()=>blocked});
 const control=(id='',dataset={})=>({id,dataset});return {ui,context,dialogs,saves,statuses,elements,control,workspace,block:()=>{blocked=true;}};
}
test('allocation entry shows actual covered200/free20/missing30, then explicit lender confirmation sends one original save',()=>{
 const f=fixture();assert.equal(f.ui.handle(f.control('',{customerAllocate:'A',allocationBatch:'A1'})),true);assert.match(f.dialogs[0][2],/Covered<\/span>/);assert.match(f.dialogs[0][2],/200 CTN/);assert.match(f.dialogs[0][2],/20 CTN/);assert.match(f.dialogs[0][2],/30 CTN/);assert.equal(f.saves.length,0);
 f.ui.handle(f.control('chooseCustomerBorrow'));assert.match(f.dialogs[1][2],/Customer B/);assert.equal(f.saves.length,0);f.ui.handle(f.control('confirmCustomerBorrow'));assert.equal(f.saves.length,1);assert.equal(f.saves[0][0],'PURCHASE_SAVE_REQUEST');assert.equal(f.saves[0][1].operation,'ALLOCATE');assert.equal(f.saves[0][1].input.donorTaskId,'B');assert.equal(f.saves[0][1].input.batchId,'A1');assert.equal(f.saves[0][1].input.version,'snapshot1');f.ui.handle(f.control('confirmCustomerBorrow'));assert.equal(f.saves.length,1);
});
test('declining borrowing submits only free-stock allocation; a held save cannot start another action',()=>{const f=fixture();f.ui.open('A','A1');f.ui.handle(f.control('confirmCustomerAllocation'));assert.equal(f.saves[0][1].input.borrow,false);assert.equal(f.saves[0][1].input.donorTaskId,undefined);f.ui.open('A','A1');assert.match(f.statuses.at(-1)[0],/current edit/);});
test('an unavailable donor produces an inline error without submitting free20 separately',()=>{const f=fixture();f.ui.open('A','A1',true);f.elements['#borrowCustomer'].value='FOREIGN';f.ui.handle(f.control('confirmCustomerBorrow'));assert.equal(f.saves.length,0);assert.match(f.elements['#dialogError'].textContent,/insufficient/);});

test('Borrow on a stopped remainder retains the Support revision and uses the original allocation request',()=>{
 const f=fixture();
 f.context.tasks[0].batches[0].id='WHOLE';
 f.workspace.tasks[0].customerShortfall={route:'SUPPORT_SPLIT',arranged:true,revision:'SUPPORT-V1',remainder:{missing:50}};
 f.ui.handle(f.control('',{customerBorrow:'A',shortfallRemainder:'OLD'}));
 assert.equal(f.dialogs.length,0);
 f.ui.handle(f.control('',{customerBorrow:'A',shortfallRemainder:'SUPPORT-V1'}));
 assert.equal(f.dialogs.at(-1)[0],'Borrow Stock');
 assert.equal(f.saves.length,0);
 f.ui.handle(f.control('confirmCustomerBorrow'));
 assert.equal(f.saves.length,1);
 assert.deepEqual(JSON.parse(JSON.stringify(f.saves[0][1].input)),{action:'ALLOCATE',planMode:'CUSTOMER',version:'snapshot1',taskId:'A',batchId:'WHOLE',fulfilNow:false,shortfallRemainderRevision:'SUPPORT-V1',borrow:true,donorTaskId:'B'});
});
