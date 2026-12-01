const assert = require('node:assert/strict');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const { chromium } = require(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
const pageUrl = pathToFileURL(join(__dirname, '../../buyer-room-20261125-company-entry.html')).href;

for (const width of [1440, 390]) {
  test(`selection search jumps to existing rows and clears at ${width}px`, async () => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const page = await browser.newPage({ viewport: { width, height: 840 }, hasTouch: width === 390 });
      page.setDefaultTimeout(8000);
      await page.route('https://**/*', route => route.abort());
      await page.goto(pageUrl);
      await page.evaluate(width => {
        // The isolated file runs without the live Wix mobile embed wrapper.
        if (width === 390) {
          document.querySelector('.shell').style.display = 'block';
          document.querySelector('.mobile-note').style.display = 'none';
        }
        window.searchFixture = {
          customerId: 'QA', companyName: 'QA',
          myList: Array.from({ length: 70 }, (_, index) => ({
            id: 'item-' + index, itemName: [35, 57].includes(index) ? 'Magic product' : 'Item ' + index,
            barcode: '955123456' + String(index).padStart(2, '0'), category: index < 50 ? 'FOOD' : 'HOUSEHOLD',
            sortNo: String(index), ea: 24, vipPriceEa: 0.5, vipPriceCtn: 12, quoteActive: true,
            orderQtyCtn: index === 4 ? 3 : 0
          })),
          removed: [{ id: 'removed-1', itemName: 'Old item' }, { id: 'removed-2', itemName: 'Another item' }]
        };
        applyData(window.searchFixture);
        showView('my');
      }, width);
      const rows = page.locator('#myRows .selection-row');
      const search = page.locator('#mySearch');
      const match = page.locator('.selection-search-target');
      const status = page.locator('#mySearchStatus');
      const clear = page.getByRole('button', { name: 'Clear product search' });

      assert.equal(await rows.first().getAttribute('data-id'), 'item-4');
      await rows.first().evaluate(row => { row.dataset.identity = 'retained'; });
      await search.fill('mAgIc');
      assert.equal(await match.getAttribute('data-id'), 'item-35');
      assert.equal(await status.textContent(), 'Row 036');
      assert.equal(await rows.first().getAttribute('data-identity'), 'retained');
      assert.equal(await rows.count(), 70);
      assert.equal(await search.evaluate(input => input === document.activeElement), true);
      const position = await match.boundingBox();
      assert.ok(position.y > 0 && position.y + position.height <= 840);

      await search.fill('95512345657');
      assert.equal(await match.getAttribute('data-id'), 'item-57');
      await page.getByRole('tab', { name: /^Food/ }).click();
      assert.equal(await rows.count(), 50);
      assert.equal(await status.textContent(), 'No match');
      await page.getByRole('tab', { name: /^Non-food/ }).click();
      assert.equal(await rows.count(), 20);
      assert.equal(await match.getAttribute('data-id'), 'item-57');
      await clear.click();
      assert.equal(await match.count(), 0);
      assert.equal(await status.textContent(), '');
      assert.equal(await search.inputValue(), '');

      await page.getByRole('tab', { name: /^Removed/ }).click();
      await search.fill('another');
      assert.equal(await page.locator('#removedRows .row').count(), 1);
      assert.equal(await page.locator('#removedRows .row').getAttribute('data-id'), 'removed-2');
      await clear.click();
      assert.equal(await page.locator('#removedRows .row').count(), 2);
      await page.getByRole('tab', { name: /^All/ }).click();
      await search.fill('magic');
      await page.evaluate(() => applyData(window.searchFixture));
      assert.equal(await match.getAttribute('data-id'), 'item-35');
      assert.equal(await rows.count(), 70);
    } finally {
      await browser.close();
    }
  });
}
