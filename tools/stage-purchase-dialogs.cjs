const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const baseline = {...require('./purchase-dialogs-pages-base.json'), ...require('./purchase-dialogs-release-files.json')};
const overlay = require('./purchase-receipt-feedback-release-files.json');
const publicBase = new URL('https://fmcgmalaysia.github.io/fmcg-sales-room-ui/');
const build = '20261129-purchase-english-dialogs-v2';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const root = path.join(__dirname, '..');

function readOverlay(name, expected) {
  const pinnedFile = path.join(__dirname, 'purchase-dialogs-release', name);
  const input = fs.existsSync(pinnedFile) ? pinnedFile : path.join(root, name);
  const bytes = Buffer.from(fs.readFileSync(input, 'utf8').replaceAll('\r\n', '\n'));
  assert.equal(hash(bytes), expected, `Purchase release asset changed: ${name}`);
  if (name.endsWith('.js')) new vm.Script(bytes.toString(), {filename: name});
  return bytes;
}

async function readPublic(name) {
  const url = new URL(name, publicBase);
  url.searchParams.set('verify', build);
  const response = await fetch(url, {redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(25000)});
  assert.ok(response.ok, `${name} HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function run(mode, output) {
  assert.ok(mode, 'Provide a local baseline, stage-live, or verify-live.');
  assert.equal(Object.keys(baseline).length, 177);
  assert.equal(Object.keys(overlay).length, 2);
  assert.ok(Object.keys(overlay).every(name => name.startsWith('purchase-live/')));
  const expected = {...baseline, ...overlay};
  const files = Object.entries(expected);
  assert.equal(files.length, 177);
  const verify = mode === 'verify-live';
  assert.ok(verify || output, 'Provide a new output directory.');
  for (let start = 0; start < files.length; start += 8) {
    await Promise.all(files.slice(start, start + 8).map(async ([name, digest]) => {
      if (verify) {
        assert.equal(hash(await readPublic(name)), digest, `Public Pages asset: ${name}`);
        return;
      }
      let bytes;
      if (name in baseline) {
        bytes = mode === 'stage-live' ? await readPublic(name) : fs.readFileSync(path.join(mode, name));
        assert.equal(hash(bytes), baseline[name], `Previous public Pages asset: ${name}`);
      }
      if (name in overlay) bytes = readOverlay(name, digest);
      const target = path.join(output, name);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, bytes, {flag: 'wx'});
    }));
  }
  console.log(`${build} · ${files.length} assets ${verify ? 'verified' : 'staged'} · 175 previous assets preserved`);
}

run(...process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
