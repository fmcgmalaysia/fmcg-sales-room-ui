const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const root=__dirname;
const manifest=require('./manifest.json');
const origin=new URL('https://fmcgmalaysia.github.io/fmcg-sales-room-ui/');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

async function readPublic(name) {
 const url=new URL(name,origin);
 url.searchParams.set('verify',manifest.version);
 for(const delay of [1000,3000,7000,0]){
  const response=await fetch(url,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)});
  if(response.ok)return Buffer.from(await response.arrayBuffer());
  assert.ok(delay&&[429,500,502,503,504].includes(response.status),`${name} HTTP ${response.status}`);
  await response.body?.cancel();
  await new Promise(resolve=>setTimeout(resolve,delay));
 }
}

async function batch(entries,callback) {
 for(let index=0;index<entries.length;index+=8){
  await Promise.all(entries.slice(index,index+8).map(callback));
 }
}

async function run(mode,output) {
 const {baseline,overlay,version}=manifest;
 const expected={...baseline,...overlay};
 if(mode==='verify-live'){
  await batch(Object.entries(expected),async([name,digest])=>{
   assert.equal(hash(await readPublic(name)),digest,`Public build mismatch for ${name}`);
  });
 }else{
  assert.ok(output,'Provide an output directory.');
  await batch(Object.entries(baseline),async([name,digest])=>{
   const bytes=mode==='stage-live'?await readPublic(name):fs.readFileSync(path.join(mode,name));
   assert.equal(hash(bytes),digest,`Previous production asset changed: ${name}`);
   if(name in overlay)return;
   const file=path.join(output,name);
   fs.mkdirSync(path.dirname(file),{recursive:true});
   fs.writeFileSync(file,bytes,{flag:'wx'});
  });
  await batch(Object.entries(overlay),([name,digest])=>{
   const pinnedFile=path.join(root,'files',name);
   const bytes=fs.existsSync(pinnedFile)
    ? fs.readFileSync(pinnedFile)
    : Buffer.from(fs.readFileSync(path.join(root,'../..',name),'utf8').replaceAll('\r\n','\n'));
   assert.equal(hash(bytes),digest,`Candidate asset changed: ${name}`);
   const file=path.join(output,name);
   fs.mkdirSync(path.dirname(file),{recursive:true});
   fs.writeFileSync(file,bytes,{flag:'wx'});
  });
 }
 console.log(`${version}: ${Object.keys(expected).length} scoped assets ${mode==='verify-live'?'verified':'staged'}`);
}
run(...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
