const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./load-master-module.cjs');
const {purchaseDeskDates} = load('purchaseDeskDates.js');
const {operationId} = load('purchaseOperationJournal.js');
const task = (id,customerId) => ({id,customerId,ord:10,inc:0,estimatedShipmentDate:'2099-12-31'});
function event(company,customerId,assignments,shipments,beforeRevision='') {
  const description=operationId(company,customerId,'SUPPORT_DESK');
  const id=operationId(description,beforeRevision,'NEXT');
  return {_id:id,title:id,description,action:'SUPPORT_DESK_SAVED',result:'SAVED',
    initiatedByStaffId:'test',initiatedByStaffName:'Test',activityTime:'2026-12-01T01:00:00Z',
    details:{beforeRevision,requestId:id,memberId:'test',state:{company,customerId,assignments,shipments}}};
}
const shipment = (desk,date) => ({desk,transport:'LAND',date,arrival:''});
test('current Support desk, split, missing date, reassignment and customer boundary',()=>{
  const tasks=[task('T','C'),task('U','C'),task('V','D'),task('W','C')];
  const workspace={company:'NCT',tasks};
  const start=event('NCT','C',[{taskId:'T',desk:2},{taskId:'W',desk:1}],[shipment(2,'2027-01-05')]);
  const other=event('NCT','D',[{taskId:'V',desk:2}],[shipment(2,'2027-04-10')]);
  const get=(rows,id)=>JSON.parse(JSON.stringify(purchaseDeskDates(workspace,rows).get(id)));
  assert.deepEqual(get([start,other],'T'),[{desk:2,date:'2027-01-05'}]);
  assert.deepEqual(get([start,other],'W'),[{desk:1,date:null}]);
  assert.deepEqual(get([start,other],'U'),[]);
  assert.deepEqual(get([start,other],'V'),[{desk:2,date:'2027-04-10'}]);
  const split=event('NCT','C',[{taskId:'T',desk:1,parts:[{desk:1,quantity:4},{desk:2,quantity:6}]}],[shipment(1,'2027-01-11'),shipment(2,'2027-02-08')],start._id);
  assert.deepEqual(get([split,start,other],'T'),[{desk:1,date:'2027-01-11'},{desk:2,date:'2027-02-08'}]);
  const move=event('NCT','C',[{taskId:'T',desk:1}],[shipment(1,'2027-03-02')],split._id);
  assert.deepEqual(get([move,start,split],'T'),[{desk:1,date:'2027-03-02'}]);
  assert.equal(purchaseDeskDates(workspace,[]).size,0);
});
