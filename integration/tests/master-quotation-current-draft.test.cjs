const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const load = require('./load-master-module.cjs');
const { createDraftFixture } = require('./quotation-draft-fixture.cjs');

const { createMasterQuotationService } = load('masterQuotationService.js');
const { createMasterQuotationRevisionStore } = load('masterQuotationRevisionStore.js');
const customer = { customerId: 'QA', preferredCurrency: 'USD', rateToMyr: 4 };
const editors = ['KAVI', 'Other staff'].map(staffName => ({ customer, staffId: staffName, staffName }));
const selection = { id: 'sku-one', customerId: 'QA', barcode: '9556001234567', ea: 288 };

function fixture() {
  const drafts = createDraftFixture();
  const history = new Map();
  const webQuotes = [];
  const revisions = createMasterQuotationRevisionStore({
    latest: async () => [...history.values()].at(-1) ?? null,
    read: async id => history.get(id) ?? null,
    async insert(row) {
      if (history.has(row._id)) throw Error('Duplicate history key');
      history.set(row._id, structuredClone(row));
      return row;
    }
  });
  const service = createMasterQuotationService({
    currentDrafts: drafts.store,
    revisions: { ...revisions, notesFor: async () => new Map() },
    readSelections: async () => [selection],
    readSelection: async () => selection,
    readCurrentCosts: async () => ({ [selection.barcode]: { costStatus: 'CAPTURED', unitBarcode: selection.barcode,
      costCurrency: 'MYR', capturedAt: '2026-12-03T02:00:00.000Z', lpPc: 0.4, lpCtn: 115.2, eaPerCtn: 288,
      disc1: 0, disc2: 0, disc3: 0 } }),
    async deliver(command) {
      webQuotes.push(command);
      return { ...command, ok: true, publishedAt: '2026-12-03T02:05:00.000Z' };
    }
  });
  return { service, drafts, history, webQuotes, revisions };
}

const command = (draftRevision, extra = {}) => ({ selectionId: selection.id, revision: 0, draftRevision, requestId: randomUUID(), ...extra });
const edit = (draftRevision, value, extra = {}) => command(draftRevision, { input: { mode: 'EA', value }, ...extra });

test('competing staff share one current draft through multiple edits and a missing receipt', async () => {
  const { service, drafts, history, webQuotes } = fixture();
  const initial = await Promise.allSettled(editors.map((staff, i) => service.saveDraft(staff, edit(0, 0.19 + i * 0.01))));
  assert.deepEqual(initial.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  assert.match(initial.find(result => result.status === 'rejected').reason.message, /This quotation changed/);
  const winner = [...drafts.records.values()][0];
  assert.ok(editors.some(({ staffName }) => winner.staffName === staffName));
  const updates = await Promise.allSettled(editors.map((staff, i) => service.saveDraft(staff, edit(1, 0.21 + i * 0.01))));
  assert.deepEqual(updates.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  drafts.loseNextReceipt();
  const finalEdit = edit(2, 0.194);
  const lastSave = await service.saveDraft(editors[1], finalEdit);
  assert.equal(lastSave.draftRevision, 3);
  assert.equal((await service.saveDraft(editors[1], finalEdit)).draftRevision, 3);
  assert.equal((await service.saveDraft(editors[0], edit(3, 0.194))).draftRevision, 3);
  assert.equal(drafts.records.size, 1);
  assert.equal(history.size, 0);
  assert.equal(webQuotes.length, 0);
  const [row] = await service.list(editors[0]);
  assert.equal(row.draft.priceCtn, 55.87);
  assert.equal(row.draftSavedBy, 'Other staff');
  assert.equal(row.draftRevision, 3);
  assert.equal(row.revision, 0);
  await assert.rejects(service.publish(editors[0], command(2, { enabled: true })), /This quotation changed/);
  const publication = await service.publish(editors[0], command(3, { enabled: true }));
  assert.equal(history.size, 2);
  assert.equal(webQuotes.length, 1);
  assert.equal(webQuotes[0].priceCtn, 55.87);
  assert.equal(webQuotes[0].enabled, true);
  for (const field of ['cost', 'staffName', 'draft', 'draftRevision']) assert.equal(Object.hasOwn(webQuotes[0], field), false);
  await service.publish(editors[0], command(3, { revision: publication.revision, enabled: false }));
  assert.equal(history.size, 4);
  assert.equal(webQuotes.length, 2);
  assert.equal(webQuotes[1].enabled, false);
  assert.equal(drafts.records.size, 1);
});

test('older stored drafts remain visible and an old tab cannot save without the current-draft version', async () => {
  const { service, drafts, history, revisions } = fixture();
  const legacy = await revisions.append({ customerId: customer.customerId, selectionId: selection.id, expectedRevision: 0,
    commandId: randomUUID(), fingerprint: 'legacy', snapshot: { costMyr: 44,
      draft: { mode: 'EA', value: 0.19, priceEa: 0.19, priceCtn: 54.72 }, pending: null } });
  const [old] = await service.list(editors[1]);
  assert.equal(old.draft.priceCtn, 54.72);
  assert.equal(old.draftRevision, 0);
  await assert.rejects(service.saveDraft(editors[0], edit(undefined, 0.2, { revision: 1 })), /Reload Quotations/);
  assert.equal(drafts.records.size, 0);
  await service.saveDraft(editors[0], edit(0, 0.2, { revision: 1 }));
  const [latest] = await service.list(editors[1]);
  assert.equal(latest.draft.priceCtn, 57.6);
  assert.equal(latest.draftRevision, 1);
  assert.equal(history.size, 1);
  assert.equal((await revisions.at(customer.customerId, selection.id, legacy.revision)).snapshot.draft.priceCtn, 54.72);
});

test('the production bridge forwards both versions without exposing arbitrary backend errors', async () => {
  const code = readFileSync(join(__dirname, '../wix/master-quotations-bridge.js'), 'utf8').replace('export function', 'function');
  const connect = new Function(code + '\nreturn connectMasterQuotationFrame')();
  let receive;
  let reply;
  let input;
  connect({ onMessage(handler) { receive = handler; }, postMessage(value) { reply = value; } }, async (action, id, value) => {
    input = value;
    throw Error(value.draftRevision === 2 ? 'This quotation changed. Review the current staff draft.' : 'private backend error');
  });
  const send = () => receive({ data: { type: 'MASTER_QUOTATION_REQUEST', action: 'draft', customerId: customer.customerId,
    requestId: randomUUID(), input: edit(2, 0.194) } });
  await send();
  assert.equal(input.revision, 0);
  assert.equal(input.draftRevision, 2);
  assert.match(reply.error, /Review the current staff draft/);
  await receive({data:{type:'MASTER_QUOTATION_REQUEST',action:'draft',customerId:customer.customerId,
    requestId:randomUUID(),input:edit(1,0.194)}});
  assert.equal(reply.error, 'The quotation action could not be confirmed.');
});
