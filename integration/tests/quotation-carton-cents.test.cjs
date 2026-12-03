const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { createDraftFixture, draftConflictMessage } = require('./quotation-draft-fixture.cjs');

const source = file => readFileSync(join(__dirname, '../..', file), 'utf8');
function load(file, names, dependencies = {}) {
  const code = source(file).replace(/^import .*?;\r?$/gm, '').replace(/^export /gm, '');
  return new Function(...Object.keys(dependencies), code + '\nreturn {' + names + '}')(...Object.values(dependencies));
}

test('new EA quote locks a two-decimal carton, while an existing draft and carton remain compatible', async () => {
  const { createMasterQuoteProjection, matchesPublishedCartonPrice, presentMasterQuote } = load(
    'backend/masterQuoteProjection.js', 'createMasterQuoteProjection, matchesPublishedCartonPrice, presentMasterQuote',
    { createHash, isWebQuotationReady: () => true }
  );
  const { createMasterQuotationService } = load('integration/backend/masterQuotationService.js',
    'createMasterQuotationService', { createHash, draftConflictMessage, calculateGrossProfitMargin: () => 0.2 });
  const customer = { customerId: 'buyer', preferredCurrency: 'USD', rateToMyr: 1 };
  const row = { id: 'item', customerId: customer.customerId, barcode: '9556001234567', ea: 288 };
  const journal = [{ revision: 1, snapshot: { costMyr: 45, draft: { mode: 'EA', value: 0.194, priceEa: 0.194, priceCtn: 55.872 } } }];
  const received = new Map();
  const deliver = createMasterQuoteProjection({
    readContext: async () => ({ customer, selection: row }),
    latest: async () => [...received.values()].at(-1),
    read: async id => received.get(id),
    insert: async quote => { received.set(quote._id, quote); return quote; }
  });
  const service = createMasterQuotationService({
    readSelection: async () => row, deliver,
    currentDrafts: createDraftFixture().store,
    revisions: {
      at: async (_, __, revision) => journal[revision - 1],
      latest: async () => journal.at(-1),
      append: async record => {
        assert.equal(record.expectedRevision, journal.length);
        const result = { ...record, revision: journal.length + 1 };
        journal.push(result);
        return result;
      }
    }
  });
  const ctx = { staffId: 'employee', customer };
  const command = revision => ({ selectionId: row.id, revision, draftRevision: 0, requestId: randomUUID() });
  await service.publish(ctx, { ...command(1), enabled: true });
  assert.equal(journal.at(-1).snapshot.published.priceCtn, 55.872);
  assert.equal('publishedByName' in journal.at(-1).snapshot.published, false);
  const changed = await service.saveDraft(ctx, { ...command(3), input: { mode: 'EA', value: 0.194 } });
  await service.publish({ ...ctx, staffName: ' KAVI ' }, { ...command(changed.revision), enabled: true, draftRevision: changed.draftRevision });
  assert.equal(journal.at(-1).snapshot.published.publishedByName, 'KAVI');
  const latest = [...received.values()].at(-1);
  assert.equal('publishedByName' in latest, false);
  assert.equal(latest.priceEa, 0.194);
  assert.equal(latest.priceCtn, 55.87);
  const buyer = presentMasterQuote(row, latest);
  assert.equal('publishedByName' in buyer, false);
  assert.equal(buyer.vipPriceCtn, 55.87);
  assert.equal((buyer.vipPriceCtn * 100).toFixed(2), '5587.00');
  assert.equal(matchesPublishedCartonPrice({ priceEa: 0.195, priceCtn: 0.59 }, 3), true);
  assert.equal(matchesPublishedCartonPrice({ ...latest, priceCtn: 55.88 }, 288), false);
});

test('MASTER keeps the authenticated publication actor through a missing buyer receipt', async () => {
  const { createMasterQuotationActions } = load('integration/backend/masterQuotationAccess.js',
    'createMasterQuotationActions', { canEnterQuotations: () => true, canQuoteManagedCustomer: () => true,
      normalizeStaffAccess: () => ({ quotationAccess: 'EDIT' }) });
  const { createMasterQuotationService } = load('integration/backend/masterQuotationService.js',
    'createMasterQuotationService', { createHash, draftConflictMessage, calculateGrossProfitMargin: () => 0.2 });
  const customer = { customerId: 'buyer', quotationMode: 'WEB', webQuotationStatus: 'READY', preferredCurrency: 'USD', rateToMyr: 1 };
  const row = { id: 'item', customerId: 'buyer', barcode: '9556001234567', ea: 288 };
  const journal = [{ revision: 1, snapshot: { costMyr: 45, draft: { mode: 'EA', value: 0.194 } } }];
  const projections = [];
  const quotation = createMasterQuotationService({
    currentDrafts: createDraftFixture().store,
    readSelection: async () => row,
    readSelections: async () => [row],
    async deliver(payload) {
      projections.push(payload);
      if (projections.length === 1) throw Error('Receipt unavailable');
      return { ...payload, ok: true, publishedAt: '2026-12-01T13:02:00.000Z' };
    },
    revisions: {
      at: async (_, __, revision) => journal[revision - 1],
      latest: async () => journal.at(-1),
      notesFor: async () => new Map(),
      append: async record => {
        assert.equal(record.expectedRevision, journal.length);
        const saved = { ...record, revision: journal.length + 1 };
        journal.push(saved);
        return saved;
      }
    }
  });
  let staffName = 'KAVI';
  const run = createMasterQuotationActions({ quotation, readCustomer: async () => customer,
    readIdentity: async () => ({ record: { title: 'authenticated-employee', staffName } }) });
  const command = { selectionId: row.id, revision: 1, draftRevision: 0, requestId: randomUUID(), enabled: true, staffName: 'From browser' };
  assert.equal((await run('publish', 'buyer', command)).pending, true);
  assert.equal(journal.length, 2);
  const pending = (await run('quotes', 'buyer')).rows[0];
  assert.equal(pending.pending, true);
  assert.equal('publishedByName' in pending, false);
  staffName = 'Renamed employee';
  assert.deepEqual(await run('publish', 'buyer', command), { revision: 3 });
  assert.deepEqual(projections[0], projections[1]);
  assert.equal('publishedByName' in projections[1], false);
  assert.equal((await run('quotes', 'buyer')).rows[0].published.publishedByName, 'KAVI');
  assert.deepEqual(await run('publish', 'buyer', command), { revision: 3 });
  assert.equal(projections.length, 2);
  assert.equal(journal.length, 3);
});

test('My Selection export keeps the stored carton and derives EA with a three-place display', () => {
  const { buildBuyerSelectionExcel } = load('backend/buyerSelectionExcel.js', 'buildBuyerSelectionExcel');
  const workbook = Buffer.from(buildBuyerSelectionExcel({
    buyerRoomUrl: 'https://example.test/buyer-room', currency: 'USD',
    rows: [{ ea: 288, cartonPrice: 55.87, imageUrl: 'https://example.test/photo.jpg' }]
  })).toString('utf8');
  assert.match(workbook, /A1:H3/);
  assert.match(workbook, /<c r="F3" s="8"><f>.*G3\/E3\)<\/f>/);
  assert.match(workbook, /<c r="G3" s="5"><v>55\.87<\/v>/);
  assert.match(workbook, /numFmtId="166" formatCode="0\.000"/);
  assert.match(workbook, /<hyperlink ref="A3"/);
  assert.doesNotMatch(workbook, /ORDER QTY/);
});
