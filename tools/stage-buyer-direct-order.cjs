const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync, readdirSync } = require('node:fs');
const { join, resolve } = require('node:path');

const site = resolve(process.argv[2]);
const source = resolve(__dirname, '..');
const original = new Map([
  ['buyer-room-20261125-company-entry.html', 'd5ff57b843be4b3f2dc3b0eb6800e704cff4b15b4717803589706ff9e04c3625']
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
  if (name.endsWith('.html')) assert.match(content, /content="20261130-selection-quantity-first-v1"/);
  writeFileSync(file, content);
  expected.set(file, digest(content));
}
assert.deepEqual(inventory(), expected);
console.log('Verified the Buyer Room page and all 183 unchanged assets.');
