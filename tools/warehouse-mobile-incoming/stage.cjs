const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const baseline = {
  ...require('../purchase-dialogs-pages-base.json'),
  ...require('../purchase-dialogs-release-files.json'),
  ...require('../purchase-receipt-feedback-release-files.json'),
};
const overlay = require('./overlay.json');
const publicBase = new URL('https://fmcgmalaysia.github.io/fmcg-sales-room-ui/');
const version = '20261129-warehouse-mobile-incoming-v1';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function readPublic(name) {
  const url = new URL(name, publicBase);
  url.searchParams.set('verify', version);
  const response = await fetch(url, {redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)});
  assert.ok(response.ok, `${name} HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function batches(entries, processEntry) {
  for (let start=0;start<entries.length;start+=8) {
    await Promise.all(entries.slice(start,start+8).map(processEntry));
  }
}

async function run(mode, output) {
  assert.equal(Object.keys(baseline).length,177);
  assert.deepEqual(Object.keys(overlay).sort(),[
    'warehouse-room/app.js','warehouse-room/index.html','warehouse-room/mobile-incoming.css','warehouse-room/workroom.js',
  ]);
  const expected={...baseline,...overlay};
  const verified=mode==='verify-live';
  if (verified) {
    await batches(Object.entries(expected),async ([name,digest])=>{
      assert.equal(hash(await readPublic(name)),digest,`Public Pages asset: ${name}`);
    });
  } else {
    assert.ok(output,'Provide the destination directory');
    await batches(Object.entries(baseline),async ([name,digest])=>{
      const bytes=mode==='stage-live'?await readPublic(name):fs.readFileSync(path.join(mode,name));
      assert.equal(hash(bytes),digest,`Prior deployment asset: ${name}`);
      const file=path.join(output,name);
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,bytes,{flag:'wx'});
    });
    const work=fs.mkdtempSync(path.join(os.tmpdir(),'warehouse-mobile-release-'));
    execFileSync(process.execPath,[path.join(__dirname,'apply-incoming-layout.cjs'),path.join(output,'warehouse-room'),work],{stdio:'inherit'});
    for(const [name,digest] of Object.entries(overlay)){
      const bytes=fs.readFileSync(path.join(work,path.basename(name)));
      assert.equal(hash(bytes),digest,`Warehouse release asset: ${name}`);
      fs.writeFileSync(path.join(output,name),bytes);
    }
  }
  console.log(`${version} · ${Object.keys(expected).length} files ${verified?'verified':'staged'} · 174 previous files preserved`);
}

run(...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
