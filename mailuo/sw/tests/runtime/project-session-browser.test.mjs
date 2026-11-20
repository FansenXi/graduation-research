import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const fixture=JSON.parse(await readFile(join(root,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
const raw={...fixture,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},unknown:{keep:'证据'}};
const tempBase=await realpath(tmpdir()),profile=await mkdtemp(join(tempBase,'mailuo-project-browser-'));
const actualProfile=await realpath(profile);assert.equal(dirname(actualProfile),tempBase);assert.ok(basename(actualProfile).startsWith('mailuo-project-browser-'));
const port=process.env.MAILUO_PROJECT_TEST_PORT||'19794',origin='http://127.0.0.1:'+port;
const server=spawn(process.execPath,[join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',port,'--strictPort'],
  {cwd:join(root,'apps/web-react'),stdio:'ignore',windowsHide:true});
const modulePath=path=>'/@fs/'+join(root,path).replaceAll('\\','/');
let context;
async function start(){
  context=await chromium.launchPersistentContext(actualProfile,{headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const page=context.pages()[0]??await context.newPage();
  await page.route('**/__project-draft-contract__',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html>'}));
  await page.goto(origin+'/__project-draft-contract__');return page;
}
try{
  let ready=false;
  for(let i=0;i<100;i++){
    if(server.exitCode!==null)throw Error('Vite exited before the browser test');
    if(await fetch(origin).then(r=>r.ok).catch(()=>false)){ready=true;break;}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(!ready)throw Error('Vite did not start');
  const paths={project:modulePath('packages/project-files/src/index.ts'),pack:modulePath('packages/package-io/src/index.ts')};
  const first=await start();
  const result=await first.evaluate(async({paths,raw})=>{
    const project=await import(paths.project),pack=await import(paths.pack);
    const validate=async bytes=>{await pack.decodePackArchiveV2(bytes);};
    const initial=await pack.encodePackArchiveV2(raw),changed=structuredClone(raw);
    changed.records[0].fields.name='浏览器缓存修改';
    const edited=await pack.encodePackArchiveV2(changed),session=await project.openProjectSession(initial,{validate});
    await session.setDraft(edited,0);
    const db=await project.openProjectDraftDatabase('mailuo-project-test'),other=await project.openProjectDraftDatabase('mailuo-project-test');
    try{
      const created=await project.saveProjectDraft(db,'session:1',session,null);
      const both=await Promise.allSettled([
        project.saveProjectDraft(db,'session:1',session,created.cacheRevision),
        project.saveProjectDraft(other,'session:1',session,created.cacheRevision),
      ]);
      const rejected=both.filter(item=>item.status==='rejected');
      const current=await project.loadProjectDraft(db,'session:1',{validate});
      const corrupt=await session.exportDraft();corrupt.draftSha256='0'.repeat(64);
      await new Promise((resolve,reject)=>{
        const tx=db.transaction('drafts','readwrite');tx.objectStore('drafts').put({format:'mailuo-project-draft-cache',version:1,cacheRevision:0,record:corrupt},'corrupt');
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
      });
      let corruption='';try{await project.loadProjectDraft(db,'corrupt',{validate});}catch(error){corruption=error.message;}
      return {created,both:both.map(item=>item.status),rejection:rejected[0]?.reason?.message,
        revision:current.cacheRevision,dirty:current.session.read().dirty,corruption};
    }finally{db.close();other.close();}
  },{paths,raw});
  assert.deepEqual(result.created,{cacheRevision:0,draftRevision:1});
  assert.deepEqual(result.both.sort(),['fulfilled','rejected']);assert.match(result.rejection,/draft cache changed/);
  assert.equal(result.revision,1);assert.equal(result.dirty,true);assert.match(result.corruption,/draft checksum mismatch/);
  await context.close();context=undefined;
  // Start a new browser process on the same isolated profile: IndexedDB must
  // persist the draft without silently treating it as a saved project file.
  const reopened=await start();
  const restored=await reopened.evaluate(async paths=>{
    const project=await import(paths.project),pack=await import(paths.pack);
    const db=await project.openProjectDraftDatabase('mailuo-project-test');
    try{
      const loaded=await project.loadProjectDraft(db,'session:1',{validate:async bytes=>{await pack.decodePackArchiveV2(bytes);}});
      const saved=(await pack.decodePackArchiveV2(loaded.session.read().bytes)).raw;
      return {cacheRevision:loaded.cacheRevision,dirty:loaded.session.read().dirty,
        source:await loaded.session.checkSource(),name:saved.records[0].fields.name,views:saved.views,unknown:saved.unknown};
    }finally{db.close();}
  },paths);
  assert.equal(restored.cacheRevision,1);assert.equal(restored.dirty,true);assert.deepEqual(restored.source,{status:'unbound'});
  assert.equal(restored.name,'浏览器缓存修改');assert.deepEqual(restored.views,raw.views);assert.deepEqual(restored.unknown,raw.unknown);
  console.log('PASS browser draft persistence after restart, concurrent cache revisions and checksum rejection');
}finally{
  await context?.close();
  if(server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}
  await rm(actualProfile,{recursive:true,force:true});
}
