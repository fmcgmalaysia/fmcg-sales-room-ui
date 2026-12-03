const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { chromium } = require(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));

const html = readFileSync(join(__dirname, '../wix/master-quotations-20261126-account.inline.html'), 'utf8');
const parentUrl = 'https://www.ltpos.ai/quotation-test';
const childUrl = 'https://fixture.invalid/workroom';
const customer = { customerId: 'QA', name: 'Fixture', preferredCurrency: 'MYR', rateToMyr: 1 };
const staffId = 'editor';
const localKey = id => JSON.stringify([staffId, customer.customerId, id, 'first-selection']);

test('recover browser drafts by customer, confirm shared drafts, and keep prices with no receipt or conflicts', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const ids = ['first', 'retry', 'lost-ack', 'existing', 'conflict'];
  const rows = ids.map(id => ({ id, barcode: id, name: id, ea: 288, costMyr: 45, revision: 0, draftRevision: 0, selectionEpoch: 'first-selection' }));
  function store(row, input) {
    row.draft = { ...input, priceEa: input.value, priceCtn: Math.round(input.value * row.ea * 100) / 100, cartonCents: true };
    row.draftRevision++;
  }
  store(rows[3], { mode: 'EA', value: 0.25 });
  const writes = [];
  let failOnce = true;
  const handle = message => {
    if (message.action === 'customers') return { ok: true, result: { customers: [customer] } };
    if (message.action === 'quotes') return {
      ok: true, result: { customer, rows: structuredClone(rows), canEdit: true, canPublish: true }
    };
    if (message.action !== 'draft') return { ok: true, result: { customerId: customer.customerId, rows: [], items: [], counts: [] } };
    const { selectionId, revision, draftRevision, selectionEpoch, input } = message.input;
    const row = rows.find(item => item.id === selectionId);
    writes.push({ customerId: message.customerId, selectionId, input });
    assert.equal(revision, 0);
    assert.equal(draftRevision, 0);
    assert.equal(selectionEpoch, row.selectionEpoch);
    if (selectionId === 'retry' && failOnce) {
      failOnce = false;
      return { ok: false };
    }
    if (selectionId === 'conflict') {
      store(row, { mode: 'EA', value: 0.26 });
      return { ok: false };
    }
    store(row, input);
    return { ok: selectionId !== 'lost-ack', result: { revision: row.revision, draftRevision: row.draftRevision } };
  };
  async function open(staff, local = {}) {
    const page = await browser.newPage();
    await page.addInitScript(({ url, key, drafts }) => {
      if (location.href === url && !localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(drafts));
    }, { url: childUrl, key: `master-quotations-v1:drafts:${staff}`, drafts: local });
    await page.exposeFunction('fixtureQuotationAction', handle);
    const host = `<iframe src="${childUrl}" style="width:100%;height:90vh"></iframe><script>
      onmessage = async ({data:m,source,origin}) => {
        if (m.type !== 'MASTER_QUOTATION_REQUEST') return;
        const {ok,result} = await fixtureQuotationAction(m);
        source.postMessage({...m,type:'MASTER_QUOTATION_RESULT',ok,error:'Try again',result:{...result,staffId:${JSON.stringify(staff)}}},origin);
      };
    </script>`;
    await page.route('**/*', route => {
      const url = route.request().url();
      return [parentUrl, childUrl].includes(url) ? route.fulfill({contentType: 'text/html', body: url === childUrl ? html : host}) : route.abort();
    });
    await page.goto(parentUrl);
    return page.frameLocator('iframe');
  }
  try {
    const input = { mode: 'EA', value: 0.194 };
    const editor = await open(staffId, Object.fromEntries(ids.map(id => [localKey(id), input])));
    await editor.getByRole('button', { name: 'Save Local Drafts (4)', exact: true }).click();
    await editor.getByText('2 of 4 staff drafts confirmed. Unconfirmed prices are still on this device.', { exact: false }).waitFor();
    assert.equal(await editor.locator('[data-row="retry"] [data-mode="EA"]').inputValue(), '0.19');
    await editor.getByRole('button', { name: 'Save Local Drafts (1)', exact: true }).click();
    await editor.getByText('1 of 1 staff drafts confirmed.', { exact: false }).waitFor();
    assert.equal(await editor.locator('#quote-recover-drafts').isVisible(), false);
    const reader = await open('reader');
    assert.equal(await reader.locator('[data-row="first"] [data-carton]').innerText(), '55.87');
    for (const id of ['first', 'retry', 'lost-ack']) {
      const row = reader.locator(`[data-row="${id}"]`);
      assert.equal(await row.locator('[data-mode="EA"]').inputValue(), '0.19');
      assert.equal(await row.getByRole('switch').getAttribute('aria-checked'), 'false');
    }
    assert.equal(await reader.locator('[data-row="existing"] [data-mode="EA"]').inputValue(), '0.25');
    assert.equal(await reader.locator('[data-row="conflict"] [data-mode="EA"]').inputValue(), '0.26');
    assert.equal(await editor.locator('[data-row="conflict"] [data-mode="EA"]').inputValue(), '0.19');
    assert.deepEqual(writes.map(write => write.selectionId).sort(), ['conflict', 'first', 'lost-ack', 'retry', 'retry']);
    assert.ok(writes.every(write => write.customerId === 'QA' && write.input.value === 0.194));
  } finally {
    await browser.close();
  }
});
