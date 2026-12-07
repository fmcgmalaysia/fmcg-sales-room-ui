const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { createDraftFixture, draftConflictMessage } = require('./quotation-draft-fixture.cjs');
function load(file, name, deps) {
  const code = readFileSync(join(__dirname,'../backend',file+'.js'),'utf8')
    .replace(/^import .*?;\r?$/gm,'').replace(/^export /gm,'');
  return new Function(...Object.keys(deps), code + '\nreturn ' + name)(...Object.values(deps));
}
function fixture() {
  const tables = { MasterQuotationRevisions:new Map(), MasterQuotationNotes:new Map(), MasterQuotationProductHistory:new Map() };
  const writes = [];
  const db = {
    query(table) {
      let result = [...tables[table].values()], limit = 1000;
      return {
        eq(k,v){ result=result.filter(r=>r[k]===v); return this; },
        hasSome(k,vs){ result=result.filter(r=>vs.includes(r[k])); return this; },
        descending(k){result.sort((a,b)=>b[k]-a[k]);return this;},
        limit(n){limit=n;return this;},
        fields(){return this;},
        async find(){return {items:structuredClone(result.slice(0,limit)),hasNext:()=>false};}
      };
    },
    async insert(table, item, options) {
      if(tables[table].has(item._id)) throw Error('duplicate');
      return this.save(table,item,options);
    },
    async save(table,item,options) {
      assert.equal(options.suppressAuth,true);
      writes.push(table);
      tables[table].set(item._id,structuredClone(item));
      return item;
    }
  };
  const createMasterQuotationRevisionStore = load('masterQuotationRevisionStore','createMasterQuotationRevisionStore',{createHash});
  const createMasterQuotationWixStore = load('masterQuotationWixStore','createMasterQuotationWixStore',{createMasterQuotationRevisionStore,createHash});
  const store = createMasterQuotationWixStore(db,'MasterQuotationRevisions');
  const customer = {customerId:'QA-A',preferredCurrency:'MYR',rateToMyr:1};
  const rows = ['one','two','unpublished'].map(id=>({id,customerId:customer.customerId,selectionEpoch:'2026-11-29T10:00:00.000Z',ea:12,barcode:id}));
  const currentDrafts = createDraftFixture();
  const createMasterQuotationService = load('masterQuotationService','createMasterQuotationService',{createHash,draftConflictMessage,calculateGrossProfitMargin:()=>0.2});
  const service = () => createMasterQuotationService({revisions:store,currentDrafts:currentDrafts.store,readSelections:async()=>rows,
    readSelection:async(c,id)=>rows.find(r=>r.customerId===c && r.id===id)});
  const { createQuotationHistoryRowStore, idFor, prepareQuotationHistoryRow } = load('masterQuotationHistoryRow',
    '{ createQuotationHistoryRowStore, idFor, prepareQuotationHistoryRow }', {createHash});
  const createMasterQuotationHistoryWixStore = load('masterQuotationHistoryWixStore','createMasterQuotationHistoryWixStore',
    { createMasterQuotationWixStore, createMasterQuotationCurrentDraftStore: () => currentDrafts.store,
      createQuotationHistoryRowStore, idFor, prepareQuotationHistoryRow });
  const readBuyer = load('customerFulfilmentGateway','readPublishedNotes',{wixData:db,createMasterQuotationHistoryWixStore,
    auth:{elevate:operation=>operation},items:{patch(){throw Error('No write expected.');}}});
  const buyer = async(c=customer.customerId)=> (await readBuyer(c,rows.map(r=>({id:r.id,epoch:'2026-11-29T10:00:00.000Z',version:1})))).notes;
  return {store,service,buyer,rows,customer,writes,tables,currentDrafts};
}
test('fresh Buyer Room sees edits and clears, with zero new price revisions and old notes preserved',async()=>{
  const {store,service,buyer,rows,customer,writes,tables,currentDrafts}=fixture();
  const ctx={customer,staffId:'staffQA'};
  for (const row of rows) await store.append({customerId:customer.customerId,selectionId:row.id,expectedRevision:0,
    commandId:randomUUID(),fingerprint:row.id,snapshot:{staffNote:{text:'Legacy',selectionEpoch:'2026-11-29T10:00:00.000Z'},
      published:{enabled:row.id!=='unpublished',version:1,selectionEpoch:'2026-11-29T10:00:00.000Z'},costMyr:10}});
  const existing=[...tables.MasterQuotationRevisions.values()].map(r=>structuredClone(r));
  const before=writes.length;
  const bridgeCode=readFileSync(join(__dirname,'../wix/master-quotations-bridge.js'),'utf8').replace('export function','function');
  const connect=new Function(bridgeCode+'\nreturn connectMasterQuotationFrame')();
  async function save(id,previousText,text) {
    let dispatch,reply;
    connect({onMessage:fn=>{dispatch=fn;},postMessage:r=>{reply=r;}},(action,customerId,input)=>{
      assert.equal(action,'save-note'); assert.equal(customerId,customer.customerId);
      return service().saveNote(ctx,input);
    });
    await dispatch({data:{type:'MASTER_QUOTATION_REQUEST',action:'save-note',customerId:customer.customerId,requestId:randomUUID(),
      input:{selectionId:id,selectionEpoch:rows[0].selectionEpoch,requestId:randomUUID(),revision:1,text,previousText}}});
    if(!reply.ok)throw Error(reply.error);
    return reply.result;
  }
  assert.equal((await buyer()).length,2);
  await Promise.all([save('one','Legacy','MOQ 50\nPer shipment'),save('two','Legacy','Ready')]);
  assert.deepEqual(await buyer(),[{id:'one',text:'MOQ 50\nPer shipment'},{id:'two',text:'Ready'}]);
  await save('one','MOQ 50\nPer shipment','');
  await save('one','MOQ 50\nPer shipment','');
  assert.deepEqual(await buyer(),[{id:'two',text:'Ready'}]);
  assert.deepEqual(await buyer('QA-B'),[]);
  await assert.rejects(save('two','stale','wrong'),/could not be confirmed/);
  assert.deepEqual((await service().list(ctx)).map(r=>r.staffNote),['','Ready','Legacy']);
  assert.equal(tables.MasterQuotationNotes.size,2);
  assert.deepEqual(writes.slice(before),Array(3).fill('MasterQuotationNotes'));
  assert.deepEqual([...tables.MasterQuotationRevisions.values()],existing);
  for(const selectionId of ['one','unpublished']) await service().saveDraft(ctx,{selectionId,selectionEpoch:'2026-11-29T10:00:00.000Z',
    revision:1,draftRevision:0,requestId:randomUUID(),input:{mode:'EA',value:12}});
  assert.equal(currentDrafts.records.size,2);
  assert.deepEqual([...tables.MasterQuotationRevisions.values()],existing);
  assert.deepEqual((await service().list(ctx)).map(r=>r.staffNote),['','Ready','Legacy']);
});
