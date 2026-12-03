const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { chromium } = require(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
const html = readFileSync(join(__dirname, '../wix/master-quotations-20261126-account.inline.html'), 'utf8');
const parentUrl = 'https://www.ltpos.ai/quotation-test';
const childUrl = 'https://fixture.invalid/workroom';

test('a sales user can save two rows before either receipt, edit again, and retry one failed row', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    const host = `<iframe src="${childUrl}" style="width:100%;height:90vh"></iframe><script>
    const customer = { customerId: 'QA', name: 'Fixture', preferredCurrency: 'MYR', rateToMyr: 1 };
    const rows = ['one','two'].map(id => ({ id, name: id, barcode: id, staffNote: '', ea: 288, costMyr: 45, revision: 2 }));
    window.pending = [];
    window.actions = [];
    onmessage = ({data:m,source,origin}) => {
      if (m.type !== 'MASTER_QUOTATION_REQUEST') return;
      const send = (result,ok=true) => source.postMessage({ ...m, type:'MASTER_QUOTATION_RESULT', ok, error:'Try again', result:{staffId:'QA',...result}},origin);
      if (m.action === 'customers') return send({customers:[customer]});
      if (m.action === 'quotes') return send({customer,rows,canEdit:true,canEditNotes:true,canPublish:true});
      if (m.action === 'draft') {
        window.priceDraft = m.input;
        return send({revision:2,draftRevision:1});
      }
      if (m.action === 'save-note') {
        actions.push(m.input);
        pending.push(ok => { if(ok) rows.find(r=>r.id===m.input.selectionId).staffNote=m.input.text; send({text:m.input.text,revision:2},ok); });
      } else send({counts:[],items:[]});
    };
    </script>`;
    await page.route('**/*', route => {
      const url = route.request().url();
      return [parentUrl, childUrl].includes(url) ? route.fulfill({contentType:'text/html',body:url===childUrl?html:host}) : route.abort();
    });
    await page.goto(parentUrl);
    const frame = page.frameLocator('iframe');
    const first = frame.locator('[data-row="one"]'), second = frame.locator('[data-row="two"]');
    const note = row => row.locator('textarea[data-quote-note]');
    const save = row => row.locator('[data-action="save-note"]');
    await note(first).fill('MOQ 50');
    await note(first).press('Alt+Enter');
    await note(first).pressSequentially('Per shipment');
    assert.equal(await note(first).inputValue(),'MOQ 50\nPer shipment');
    await save(first).click();
    assert.equal(await note(first).evaluate(e => e.matches(':focus')), true);
    await page.keyboard.press('ArrowDown');
    assert.equal(await note(second).evaluate(e => e.matches(':focus')), true);
    await page.keyboard.type('New item');
    await save(second).click();
    await page.keyboard.press('ArrowDown');
    assert.equal(await note(second).evaluate(e => e.matches(':focus')), true);
    await page.keyboard.press('ArrowUp');
    assert.equal(await note(first).evaluate(e => e.matches(':focus')), true);
    await page.waitForFunction(() => actions.length === 2);
    assert.deepEqual(await page.evaluate(() => actions.map(({selectionId,text})=>[selectionId,text])),
      [['one','MOQ 50\nPer shipment'],['two','New item']]);
    assert.equal(await frame.locator('#customer').isEnabled(), true);
    assert.equal(await note(second).evaluate(e => Boolean(e.closest('[inert]'))), false);
    await note(first).fill('Updated');
    await save(first).click();
    await note(first).fill('Still typing');
    await page.evaluate(() => pending[1](false));
    await second.getByText('Retry', { exact:true }).waitFor();
    assert.equal(await note(second).inputValue(), 'New item');
    await save(second).click();
    await page.waitForFunction(() => actions.length === 3);
    await page.evaluate(() => pending[2](true));
    await second.getByText('Saved', {exact:true}).waitFor();
    assert.equal(await page.evaluate(() => rows[0].staffNote), '');
    await page.evaluate(() => pending[0](true));
    await page.waitForFunction(() => actions.length === 4);
    assert.equal(await page.evaluate(() => actions[3].previousText), 'MOQ 50\nPer shipment');
    await page.evaluate(() => pending[3](true));
    await first.getByText('Save', { exact:true }).waitFor();
    assert.equal(await note(first).inputValue(), 'Still typing');
    assert.deepEqual(await page.evaluate(() => rows.map(r=>[r.id,r.staffNote])), [['one','Updated'],['two','New item']]);
    const price = second.locator('[data-mode="EA"]');
    await price.fill('0.194');
    await price.press('Enter');
    assert.equal(await price.inputValue(), '0.19');
    assert.equal(await second.locator('[data-carton]').textContent(), '55.87');
    await price.press('Tab');
    await price.click();
    assert.equal(await price.inputValue(), '0.194');
    await second.getByRole('switch').click();
    await page.waitForFunction(() => window.priceDraft?.input.value === 0.194);
  } finally { await browser.close(); }
});
