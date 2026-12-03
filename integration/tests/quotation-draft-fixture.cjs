const assert = require('node:assert/strict');
const load = require('./load-master-module.cjs');

const { createMasterQuotationCurrentDraftStore, draftConflictMessage } = load('masterQuotationCurrentDraftStore.js');

function createDraftFixture() {
  const records = new Map();
  let loseReceipt = false;
  const data = {
    query(collection) {
      assert.equal(collection, 'MasterQuotationCurrentDrafts');
      let rows = [...records.values()];
      return {
        eq(key, value) { rows = rows.filter(row => row[key] === value); return this; },
        hasSome(key, values) { rows = rows.filter(row => values.includes(row[key])); return this; },
        limit(count) { rows = rows.slice(0, count); return this; },
        async find(options) {
          assert.equal(options.consistentRead, true);
          assert.equal(options.suppressAuth, true);
          return { items: structuredClone(rows) };
        }
      };
    },
    async insert(collection, row, options) {
      assert.equal(collection, 'MasterQuotationCurrentDrafts');
      assert.equal(options.suppressAuth, true);
      if (records.has(row._id)) throw Error('Duplicate draft key');
      records.set(row._id, structuredClone(row));
      return row;
    }
  };
  const store = createMasterQuotationCurrentDraftStore(data, async (collection, id, modifications, options) => {
    assert.equal(collection, 'MasterQuotationCurrentDrafts');
    const current = records.get(id);
    assert.ok(Number.isSafeInteger(options.condition.revision.$eq));
    if (current.revision !== options.condition.revision.$eq) throw Error('Condition failed');
    const fields = Object.fromEntries(modifications.map(item => {
      assert.equal(item.action, 'SET_FIELD');
      return [item.fieldPath, item.value];
    }));
    const next = { ...current, ...fields };
    records.set(id, structuredClone(next));
    if (loseReceipt) { loseReceipt = false; throw Error('Response lost'); }
    return next;
  });
  return { store, records, loseNextReceipt() { loseReceipt = true; } };
}

module.exports = { createDraftFixture, draftConflictMessage };
