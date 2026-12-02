const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync, readdirSync } = require('node:fs');
const { join, resolve } = require('node:path');

const site = resolve(process.argv[2]);
const source = resolve(__dirname, '..');
const original = new Map([
  ['sales-room-20261125-company-consent.html', '0030d5e0157c63d40f805627b0c1e20390c148e084ff84909607e1c59ed6c5cb']
]);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function inventory() {
  return new Map(readdirSync(site, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => {
      const file = join(entry.parentPath, entry.name);
      return [file, digest(readFileSync(file))];
    }));
}
const expected = inventory();
assert.equal(expected.size, 184);
for (const [name, hash] of original) assert.equal(expected.get(join(site, name)), hash, name);
for (const name of original.keys()) {
  const file = join(site, name);
  const content = readFileSync(join(source, name), 'utf8').replace(/\r\n/g, '\n');
  assert.match(content, /content="20261202-sales-customer-directory-v1"/);
  assert.match(content, /content="20261202-sales-customer-scroll-v1"/);
  assert.match(content, /content="20261202-sales-mobile-alignment-v1"/);
  assert.match(content, /content="20261130-buyer-activity-evidence-v1"/);
  assert.match(content, /content="20261126-fmcg-sales-account-v1"/);
  writeFileSync(file, content);
  expected.set(file, digest(content));
}
assert.deepEqual(inventory(), expected);
console.log('Verified the Sales Room page and all 183 unchanged assets.');
