'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function screenshot(page,name){if(evidence){fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,name)});}}
async function cacheSnapshot(page){
  return page.evaluate(async()=>{
    const key='workspace:'+new URL(location.href).searchParams.get('workspace');
    const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('mailuo-v05-workspace',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
    try{return await new Promise((resolve,reject)=>{
      const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces'),keys=store.getAllKeys(),values=store.getAll();
      tx.oncomplete=()=>resolve({key,entries:keys.result.map((id,index)=>[id,JSON.stringify(values.result[index])])});
      tx.onabort=()=>reject(tx.error);
    });}finally{db.close();}
  });
}
async function main(){
  const codec=await import('../../dist/project-files/src/index.js');
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  const original=Buffer.from(JSON.stringify(fixture));
  const project=await codec.decodeProject(await codec.convertWorkspaceToCurrentProject(original,{name:'只读项目',sourceName:'source.json'}));
  assert.equal(project.workspace.formatVersion,'0.5.3');
  const namedSnapshot=fs.readFileSync(path.join(__dirname,'../runtime/fixtures/named-snapshot-gui.json'));
  project.manifest.resources.push({kind:'snapshot',path:'snapshots/named.json',size:namedSnapshot.length,sha256:hash(namedSnapshot)});
  project.resources.set('snapshots/named.json',new Uint8Array(namedSnapshot));
  const bytes=Buffer.from(await codec.encodeProject(project,{verifySnapshot:async value=>assert.deepEqual(Buffer.from(value),namedSnapshot)}));
  if(evidence)fs.mkdirSync(evidence,{recursive:true});
  const inputDir=fs.mkdtempSync(path.join(evidence||os.tmpdir(),'readonly-source-'));
  const input=path.join(inputDir,'只读项目.mlproj');fs.writeFileSync(input,bytes,{flag:'wx'});
  const inputHash=hash(bytes);
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
  await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  const page=await context.newPage();page.setDefaultTimeout(12000);
  const unchangedInput=()=>assert.equal(hash(fs.readFileSync(input)),inputHash,'the input project must remain unchanged');
  const checkDisabled=async()=>{
    for(const name of ['记录','关系','编辑图层','画布建点','导出 ZIP'])
      assert.equal(await button(page,name).isDisabled(),true,`${name} must be disabled`);
  };
  const attemptEdit=async()=>{
    const target=button(page,'记录'),box=await target.boundingBox();assert.ok(box);
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await page.waitForTimeout(800);
    assert.equal(await button(page,'记录').isDisabled(),true);
  };
  try{
    await page.goto(new URL('?renderer=2d',base).href);
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'项目文件').click();
    const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
    const dialog=page.getByRole('dialog',{name:'未保存的修改'});
    if(await dialog.isVisible())await button(dialog,'切换并打开').click();
    await (await chooser).setFiles(input);
    await page.getByText(/只读：项目中的命名快照尚未验证/).waitFor();
    await checkDisabled();
    await page.getByLabel('搜索知识对象').fill('甲');await button(page,'甲').click();
    assert.equal(await button(page,'编辑记录').count(),0);assert.equal(await button(page,'删除共享记录').count(),0);
    await screenshot(page,'readonly-open.png');
    const download=page.waitForEvent('download');await button(page,'下载项目副本').click();
    assert.deepEqual(fs.readFileSync(await (await download).path()),bytes,'read-only copy must be byte-identical');
    unchangedInput();console.log('PASS opened unverified snapshot project: editor disabled and download byte-identical');

    await page.reload();await page.getByText('只读项目：来源或命名快照尚未验证。',{exact:true}).waitFor();
    await checkDisabled();
    const before=await cacheSnapshot(page),workspaceEntry=before.entries.find(([key])=>key===before.key);
    assert.ok(workspaceEntry);const cached=JSON.parse(workspaceEntry[1]);
    assert.deepEqual(cached.localProjectCache,{format:'mailuo-project-cache',version:1,readOnly:true});
    assert.equal(cached.session.current.records.length,fixture.records.length);
    await attemptEdit();assert.deepEqual(await cacheSnapshot(page),before,'read-only editing must not change any cache');
    unchangedInput();await screenshot(page,'readonly-after-reload.png');
    console.log('PASS reload: project remains read-only and attempted editing leaves caches unchanged');

    const sourceKey='project-cache-source:v1:'+before.key;
    assert.ok(before.entries.some(([key])=>key===sourceKey),'temporary project source index must exist before removal');
    await page.evaluate(async sourceKey=>{
      const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('mailuo-v05-workspace',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
      try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').delete(sourceKey);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}
    },sourceKey);
    const withoutSource=await cacheSnapshot(page);
    assert.deepEqual(withoutSource.entries,before.entries.filter(([key])=>key!==sourceKey),'only the temporary source index may be removed');
    await page.reload();await page.getByText('只读项目：来源或命名快照尚未验证。',{exact:true}).waitFor();
    await checkDisabled();await attemptEdit();
    assert.deepEqual(await cacheSnapshot(page),withoutSource,'reloading or editing without the source must not change caches');
    unchangedInput();await screenshot(page,'readonly-source-missing.png');
    console.log(`PASS missing source index: project stays read-only, cache unchanged, original sha256=${inputHash}`);
  }finally{await context.close();await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
