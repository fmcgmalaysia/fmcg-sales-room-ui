const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { test } = require('node:test');
const { chromium } = require(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));

const source = readFileSync(join(__dirname, '../wix/master-quotations-20261126-account.inline.html'), 'utf8');
const parentUrl = 'https://www.ltpos.ai/quotation-test';
const frameUrl = 'https://fixture.invalid/quotation-workroom';

test('price commits save in the background, serialize by row, recover a missing receipt, and keep publication explicit', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const customer = { customerId: 'QA', name: 'Fixture', preferredCurrency: 'MYR', rateToMyr: 1 };
  const rows = ['first', 'second', 'visible'].map(id => ({ id, name: id, barcode: id, revision: 0, draftRevision: 0, ea: 288, costMyr: 45, selectionEpoch: 'epoch' }));
  rows[2].revision = 3;
  rows[2].draft = { mode: 'EA', value: 0.22, priceCtn: 63.36, cartonCents: true };
  rows[2].published = { enabled: true, priceEa: 0.22, priceCtn: 63.36 };
  const priceRequests = [];
  const publications = [];
  const completed = new Map();
  function response(message) {
    if (message.action === 'customers') return { customers: [customer] };
    if (message.action === 'quotes') return { customer, rows: structuredClone(rows), canEdit: true, canPublish: true };
    if (message.action === 'draft') return new Promise(resolve => priceRequests.push({ packet: message.input, resolve }));
    if (message.action === 'publish') {
      const { selectionId, enabled, revision } = message.input;
      const row = rows.find(item => item.id === selectionId);
      assert.equal(revision, row.revision);
      publications.push({ selectionId, enabled });
      row.published = { ...row.published, enabled };
      return { revision: ++row.revision };
    }
    return { rows: [], items: [], counts: [] };
  }
  function acknowledge(request, { missing = false } = {}) {
    const { packet } = request;
    const row = rows.find(item => item.id === packet.selectionId);
    if (!completed.has(packet.requestId)) {
      assert.equal(packet.revision, row.revision);
      assert.equal(packet.draftRevision, row.draftRevision);
      row.draft = { ...packet.input, cartonCents: true };
      completed.set(packet.requestId, ++row.draftRevision);
    }
    request.resolve(missing ? { failed: true } : { revision: row.revision, draftRevision: completed.get(packet.requestId) });
  }
  async function requested(index) {
    for (let i = 0; i < 100 && !priceRequests[index]; i++) await sleep(20);
    assert.ok(priceRequests[index], `Missing price request ${index + 1}`);
    return priceRequests[index];
  }
  async function open(staffId, localDrafts) {
    const page = await browser.newPage();
    if (localDrafts) await page.addInitScript(({ frameUrl, staffId, localDrafts }) => {
      if (location.href === frameUrl) localStorage.setItem('master-quotations-v1:drafts:' + staffId, JSON.stringify(localDrafts));
    }, { frameUrl, staffId, localDrafts });
    await page.exposeFunction('quoteFixtureResponse', response);
    const parent = `<iframe src="${frameUrl}" style="width:100%;height:90vh"></iframe><script>
      onmessage = async ({data:m,source,origin}) => {
        if (m.type !== 'MASTER_QUOTATION_REQUEST') return;
        const result = await quoteFixtureResponse(m);
        source.postMessage({...m,type:'MASTER_QUOTATION_RESULT',ok:!result.failed,
          error:result.message || 'The price save could not be confirmed.',result:{...result,staffId:${JSON.stringify(staffId)}}},origin);
      };
    </script>`;
    await page.route('**/*', route => {
      const url = route.request().url();
      return [parentUrl, frameUrl].includes(url) ? route.fulfill({ contentType: 'text/html', body: url === frameUrl ? source : parent }) : route.abort();
    });
    await page.goto(parentUrl);
    return { page, row: id => page.frameLocator('iframe').locator(`tr[data-row="${id}"]`) };
  }
  const price = row => row.locator('[data-mode="EA"]');
  const status = row => row.locator('[data-price-save-status]');
  try {
    const { page, row } = await open('staff-1');
    await price(row('first')).fill('0.194');
    assert.equal(priceRequests.length, 0);
    await price(row('first')).press('Enter');
    assert.equal((await requested(0)).packet.input.value, 0.194);
    await row('first').getByText('Saving…', { exact: true }).waitFor();
    await price(row('first')).fill('0.205');
    await price(row('first')).press('Enter');
    await price(row('second')).fill('0.234');
    await price(row('second')).press('Tab');
    assert.equal((await requested(1)).packet.selectionId, 'second');
    assert.equal(priceRequests.length, 2);
    assert.equal(await price(row('second')).isEnabled(), true);
    acknowledge(priceRequests[0]);
    assert.deepEqual((await requested(2)).packet.input, { mode: 'EA', value: 0.205 });
    assert.equal(priceRequests[2].packet.revision, 0);
    assert.equal(priceRequests[2].packet.draftRevision, 1);
    acknowledge(priceRequests[2]);
    await row('first').getByText('Saved', { exact: true }).waitFor();
    acknowledge(priceRequests[1], { missing: true });
    await row('second').getByRole('button', { name: 'Retry saving price for second' }).waitFor();
    await page.reload();
    await row('second').getByRole('button', { name: 'Retry saving price for second' }).click();
    assert.deepEqual((await requested(3)).packet, priceRequests[1].packet);
    acknowledge(priceRequests[3]);
    assert.equal(rows[1].draftRevision, 1);
    assert.equal(rows[1].revision, 0);
    await row('second').getByText('Saved', { exact: true }).waitFor();
    assert.equal(publications.length, 0);

    const reader = await open('staff-2', {
      [JSON.stringify(['staff-2', 'QA', 'first', 'epoch'])]: { mode: 'EA', value: null },
      [JSON.stringify(['staff-2', 'QA', 'second', 'epoch'])]: { mode: 'EA', value: 0 }
    });
    assert.equal(await reader.row('first').locator('[data-carton]').innerText(), '59.04');
    assert.equal(await reader.row('second').locator('[data-carton]').innerText(), '67.39');
    assert.equal(await reader.row('second').getByRole('switch').getAttribute('aria-checked'), 'false');
    assert.equal(await status(reader.row('second')).isVisible(), false);

    await row('visible').getByRole('button', { name: 'Unlock unit price' }).click();
    await price(row('visible')).fill('0.25');
    await price(row('visible')).press('Enter');
    const changed = await requested(4);
    assert.deepEqual(publications, [{ selectionId: 'visible', enabled: false }]);
    assert.equal(changed.packet.revision, 4);
    assert.equal(changed.packet.input.value, 0.25);
    acknowledge(changed);
    await row('visible').getByText('Saved', { exact: true }).waitFor();
    assert.equal(await row('visible').getByRole('switch').getAttribute('aria-checked'), 'false');

    rows[0].draft = { mode: 'EA', value: 0.215, priceCtn: 61.92, cartonCents: true };
    rows[0].draftSavedBy = 'Another editor';
    rows[0].draftRevision++;
    await price(row('first')).fill('0.23');
    await price(row('first')).press('Enter');
    const conflict = await requested(5);
    assert.equal(conflict.packet.draftRevision, 2);
    conflict.resolve({ failed: true, message: 'This quotation changed. Review the current staff draft.' });
    const notice = page.frameLocator('iframe').locator('#notice-text');
    await notice.getByText('Current draft: MYR 61.92 per carton, saved by Another editor.', { exact: false }).waitFor();
    assert.equal(await price(row('first')).inputValue(), '0.23');
    await price(row('first')).fill('0.24');
    await price(row('first')).press('Enter');
    const reviewed = await requested(6);
    assert.equal(reviewed.packet.draftRevision, 3);
    assert.equal(reviewed.packet.input.value, 0.24);
    acknowledge(reviewed);
    await row('first').getByText('Saved', { exact: true }).waitFor();
    assert.deepEqual(publications, [{ selectionId: 'visible', enabled: false }]);
  } finally {
    await browser.close();
  }
});
