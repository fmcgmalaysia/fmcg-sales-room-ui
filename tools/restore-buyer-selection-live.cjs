const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdir, readdir, writeFile } = require('node:fs/promises');
const { dirname, resolve, join } = require('node:path');
const manifest = require('./buyer-selection-live-pages.sha256.json');

const origin = 'https://fmcgmalaysia.github.io/fmcg-sales-room-ui/';
const site = resolve(process.argv[2]);
const entries = Object.entries(manifest);

async function restore() {
  assert.equal(entries.length, 184);
  await mkdir(site, { recursive: true });
  assert.deepEqual(await readdir(site), [], 'The Pages staging folder must be empty');
  let cursor = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (cursor < entries.length) {
      const [file, expected] = entries[cursor++];
      const parts = file.split('/');
      assert.ok(parts.every(part => /^[a-z0-9._-]+$/i.test(part) && part !== '..' && part !== '.'));
      const url = new URL(parts.map(encodeURIComponent).join('/'), origin);
      const response = await fetch(url, {
        headers: { 'Cache-Control': 'no-cache' }, redirect: 'error', signal: AbortSignal.timeout(30000)
      });
      assert.ok(response.ok, `${file} returned HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, file);
      const destination = join(site, ...parts);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, bytes, { flag: 'wx' });
    }
  }));
  console.log(`Verified and restored ${entries.length} files from the current live Pages site.`);
}

restore().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
