const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { chromium } = require(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));

const html = readFileSync(join(__dirname, '../wix/master-quotations-20261126-account.inline.html'), 'utf8');
const parentUrl = 'https://www.ltpos.ai/quotation-test';
const frameUrl = 'https://fixture.invalid/quotation-workroom';
const customers = ['2M', 'JOLLYS', 'COVO'].map(name => ({ customerId: name, name, preferredCurrency: 'USD', rateToMyr: 3.95 }));

test('refresh restores each tab’s authorized customer without loading the default first', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext();
    async function open() {
      const page = await context.newPage();
      const account = { staffId: 'staff-1', allowed: customers };
      const reads = [];
      await page.exposeFunction('quotationFixture', ({ action, customerId }) => {
        const { staffId, allowed } = account;
        if (action === 'customers') return { staffId, customers: allowed };
        if (action === 'quotes') {
          reads.push(customerId);
          const customer = allowed.find(entry => entry.customerId === customerId);
          if (!customer) throw Error('Customer is unauthorized');
          return { staffId, customer, rows: [], canEdit: true };
        }
        return { staffId, counts: [] };
      });
      const parent = `<iframe src="${frameUrl}" style="width:100%;height:90vh"></iframe><script>
        onmessage = async ({data, source, origin}) => {
          if (data.type !== 'MASTER_QUOTATION_REQUEST') return;
          const result = await quotationFixture(data);
          source.postMessage({...data, type:'MASTER_QUOTATION_RESULT', ok:true, result}, origin);
        };
      </script>`;
      await page.route('**/*', route => {
        const url = route.request().url();
        return [parentUrl, frameUrl].includes(url)
          ? route.fulfill({ contentType: 'text/html', body: url === frameUrl ? html : parent })
          : route.abort();
      });
      await page.goto(parentUrl);
      const frame = page.frameLocator('iframe');
      const select = frame.getByRole('combobox', { name: 'Customer' });
      const loaded = name => frame.getByRole('heading', { name, exact: true }).waitFor({ timeout: 5000 });
      await loaded('2M');
      return { page, select, loaded, account, reads };
    }

    const first = await open();
    const second = await open();
    await first.select.selectOption('JOLLYS');
    await first.loaded('JOLLYS');
    await second.select.selectOption('COVO');
    await second.loaded('COVO');
    for (const [tab, selected] of [[first, 'JOLLYS'], [second, 'COVO']]) {
      tab.reads.length = 0;
      await tab.page.reload();
      await tab.loaded(selected);
      assert.deepEqual(tab.reads, [selected]);
    }

    first.account.staffId = 'staff-2';
    await first.page.reload();
    await first.loaded('2M');

    second.account.allowed = customers.filter(customer => customer.customerId !== 'COVO');
    second.reads.length = 0;
    await second.page.reload();
    await second.loaded('2M');
    assert.deepEqual(second.reads, ['2M']);
    assert.equal(await second.select.getByRole('option', { name: 'COVO' }).count(), 0);
  } finally {
    await browser.close();
  }
});
