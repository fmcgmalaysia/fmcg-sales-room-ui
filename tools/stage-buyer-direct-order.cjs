const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync, readdirSync } = require('node:fs');
const { join, resolve } = require('node:path');

const site = resolve(process.argv[2]);
const source = resolve(__dirname, '..');
const original = new Map([
  ['buyer-room-20261125-company-entry.html', '044adaaaab2966aa4276f2306c6e3821da14c380808645e826c9df2f70c40a62'],
  ['customer-history/history.js', 'ffaa6e9c7a4ab2dc91323595338b182834160eec2884840b41b1f7fa1fd4edae']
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
  if (name.endsWith('.html')) assert.match(content, /content="20261130-buyer-direct-order-v1"/);
  writeFileSync(file, content);
  expected.set(file, digest(content));
}
assert.deepEqual(inventory(), expected);
console.log('Verified both Buyer Room assets and all 182 unchanged assets.');
