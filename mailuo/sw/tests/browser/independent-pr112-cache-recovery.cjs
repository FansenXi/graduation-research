'use strict';

// Independent browser acceptance of the standalone project controls and cache adapter.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const product=path.resolve(process.env.MAILUO_PRODUCT_SW||'../../../_qa_pr112_3aca/mailuo/sw');
const out=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE||'../../../mailuo/docs/acceptance/independent-pr112-3aca59c');
const port=process.env.MAILUO_TEST_PORT||'19285',origin=`http://127.0.0.1:${port}`;
const entry='/@fs/'+path.join(product,'tests/browser/project-create-harness.tsx').replaceAll('\\','/');
const adapter='/@fs/'+path.join(product,'apps/web-react/src/project-file-adapter.ts').replaceAll('\\','/');
const template=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../../docs/acceptance/independent-layer-integration-593c299/fixture.json'),'utf8'));
const fixture=structuredClone(template);fixture.id='qa:project112';fixture.formatVersion='0.5.2';
fixture.exchange={format:'mailuo-exchange',version:1};fixture.unknownRoot={keep:['custom',null]};
fixture.records[0].vendor={keep:['record-extension',null]};fixture.relations[0].vendor={keep:'relation-extension'};
fixture.sourceVersions=[{sourceId:'qa:source:letters',versionId:'v1',pages:[{pageId:'p1',text:'原文证据'}]}];
fixture.citations=[{id:'qa:citation',target:{kind:'relation',id:'qa:relation:letters'},
  locator:{sourceId:'qa:source:letters',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'原文'},
  originalLocator:{sourceId:'qa:source:letters',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'原文'},status:'unverified'}];
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const results=[];

async function main(){
  fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'fixture.json'),JSON.stringify(fixture,null,2));
  const codec=await import(pathToFileURL(path.join(product,'dist/project-files/src/index.js')).href);
  const zip=await import(pathToFileURL(path.join(product,'dist/archive-engine/src/index.js')).href);
  const originalInput=Buffer.from(JSON.stringify(fixture));
  const project=await codec.decodeProject(await codec.convertWorkspaceToProject(originalInput,{name:'独立项目',sourceName:'source.json'}));
  const attachment=Buffer.from([0,255,4,128,15,7]),vendor=Buffer.from('独立未知资源\0','utf8');
  project.manifest.vendor={keep:['manifest',null]};
  for(const [kind,p,bytes] of [['attachment','attachments/a.bin',attachment],['vendor-data','vendor/a.bin',vendor]]){
    project.manifest.resources.push({kind,path:p,size:bytes.length,sha256:digest(bytes),required:false,extra:{keep:true}});
    project.resources.set(p,bytes);
  }
  const original=Buffer.from(await codec.encodeProject(project)),originalSha=digest(original),sourceFile=path.join(out,'source.mlproj');
  fs.writeFileSync(sourceFile,original);
  const wrong=await codec.decodeProject(original),wrongAttachment=Buffer.from([1,2,3]);
  const wrongDescriptor=wrong.manifest.resources.find(r=>r.path==='attachments/a.bin');wrongDescriptor.size=wrongAttachment.length;wrongDescriptor.sha256=digest(wrongAttachment);
  wrong.resources.set('attachments/a.bin',wrongAttachment);const wrongFile=path.join(out,'wrong.mlproj');fs.writeFileSync(wrongFile,await codec.encodeProject(wrong));
  const snapshotBytes=fs.readFileSync(path.join(product,'tests/runtime/fixtures/named-snapshot-gui.json'));
  const snapshotProject=await codec.decodeProject(original);
  snapshotProject.manifest.resources.push({kind:'snapshot',path:'snapshots/named.json',size:snapshotBytes.length,sha256:digest(snapshotBytes),required:false});
  snapshotProject.resources.set('snapshots/named.json',snapshotBytes);
  const snapshotFile=path.join(out,'with-snapshot.mlproj');
  fs.writeFileSync(snapshotFile,await codec.encodeProject(snapshotProject,{verifySnapshot:async bytes=>assert.deepEqual(Buffer.from(bytes),snapshotBytes)}));
  const snapshotSha=digest(fs.readFileSync(snapshotFile));
  const server=spawn(process.execPath,[path.join(product,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',port,'--strictPort'],
    {cwd:path.join(product,'apps/web-react'),stdio:'ignore',windowsHide:true});
  let browser;
  try{
    let ready=false;for(let i=0;i<100;i++){
      if(server.exitCode!==null)throw Error('Vite exited');
      if(await fetch(origin).then(r=>r.ok).catch(()=>false)){ready=true;break;}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    if(!ready)throw Error('Vite did not start');
    browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
    async function setup(){
      const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN',acceptDownloads:true}),page=await context.newPage();
      page.setDefaultTimeout(7000);const errors=[];page.on('pageerror',e=>errors.push(String(e)));
      await page.addInitScript(value=>{window.retainedFixture=value;Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});},fixture);
      await page.route('**/__independent-pr112*',route=>route.fulfill({status:200,contentType:'text/html',body:`<!doctype html><div id="root"></div><script type="module" src="${entry}"></script>`}));
      await page.goto(origin+'/__independent-pr112?workspace=project-copy-test');
      await page.getByLabel('工作区身份').filter({hasText:'workspace:project-copy-test'}).waitFor();return {context,page,errors};
    }
    async function cacheGet(page,keys){return page.evaluate(async keys=>{
      const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('mailuo-v05-workspace',1);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
      const result=await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readonly'),s=tx.objectStore('workspaces'),queries=keys.map(k=>s.get(k));
        tx.oncomplete=()=>resolve(queries.map(q=>q.result));tx.onerror=()=>reject(tx.error);});db.close();return result;
    },keys);}
    async function cachePut(page,key,value){await page.evaluate(async({key,value})=>{
      const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('mailuo-v05-workspace',1);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
      await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').put(value,key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
    },{key,value});}
    async function cacheDelete(page,key){await page.evaluate(async key=>{
      const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('mailuo-v05-workspace',1);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
      await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').delete(key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
    },key);}
    async function oldWorkspace(page){
      await button(page,'建立节点与图层').click();await page.getByLabel('节点数量').filter({hasText:'2'}).waitFor();
      await button(page,'缓存新工作区').click();await page.locator('body[data-cached=yes]').waitFor();
      const oldKey=await page.getByLabel('缓存位置').textContent(),oldValue=(await cacheGet(page,[oldKey]))[0];
      assert.equal(oldKey,'workspace:project-copy-test');assert.ok(oldValue);return {oldKey,oldValue};
    }
    async function pick(page,file=sourceFile){
      await button(page,'打开项目').click();await button(page.getByRole('dialog',{name:'未保存的修改'}),'放弃并打开').click();
      await page.locator('input[type=file]:not([data-project-recovery-input])').setInputFiles(file);
    }
    async function run(name,fn){
      const item=await setup(),r={case:name};
      try{r.details=await fn(item.page);assert.deepEqual(item.errors,[]);r.status='PASS';}
      catch(error){r.status='FAIL';r.error=String(error.stack||error);r.pageErrors=item.errors;}
      await item.page.screenshot({path:path.join(out,`${name}-${r.status}.png`)}).catch(()=>{});
      await item.context.close();results.push(r);
      fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({browser:browser.version(),origin,originalSha,results},null,2));
      console.log(`${r.status} ${name}`,r.status==='FAIL'?r.error.split('\n')[0]:JSON.stringify(r.details));
    }
    await run('recovery-and-cache',async page=>{
      const {oldKey,oldValue}=await oldWorkspace(page);await pick(page);await page.getByText('独立项目',{exact:true}).waitFor();
      const newKey=await page.getByLabel('缓存位置').textContent();assert.notEqual(newKey,oldKey);
      const [oldAfter,newCache,source]=await cacheGet(page,[oldKey,newKey,'project-cache-source:v1:'+newKey]);
      assert.deepEqual(oldAfter,oldValue);assert.equal(newCache.id,fixture.id);
      assert.deepEqual(source,{format:'mailuo-project-cache-source',version:1,projectId:fixture.id,originalSha256:originalSha});
      await button(page,'修改缓存对象').click();await button(page,'缓存工作区和来源摘要').click();
      await page.waitForFunction(()=>window.exportWorkspace?.().records[0].fields.name==='刷新前修改');
      await page.reload();await page.getByLabel('工作区身份').filter({hasText:fixture.id}).waitFor();
      assert.equal(await page.getByLabel('项目绑定').textContent(),'未绑定可写文件');assert.equal(await page.evaluate(()=>window.projectDirty),true);
      let downloads=0;page.on('download',()=>downloads++);
      await button(page,'使用原项目恢复副本').click();await page.locator('[data-project-recovery-input]').setInputFiles(wrongFile);
      await page.getByRole('alert').filter({hasText:'原项目摘要不匹配'}).waitFor();assert.equal(downloads,0);
      await button(page,'使用原项目恢复副本').click();const incoming=page.waitForEvent('download');
      await page.locator('[data-project-recovery-input]').setInputFiles(sourceFile);
      const download=await incoming,downloadPath=path.join(out,'recovered.mlproj');await download.saveAs(downloadPath);
      const entries=zip.decodeZipBytes(fs.readFileSync(downloadPath));
      const manifest=JSON.parse(Buffer.from(entries.get('manifest.json')).toString('utf8'));
      const workspace=JSON.parse(Buffer.from(entries.get('workspace.json')).toString('utf8'));
      assert.deepEqual(workspace.records[0],{...fixture.records[0],fields:{...fixture.records[0].fields,name:'刷新前修改'},revision:1});
      for(const record of fixture.records.slice(1))assert.deepEqual(workspace.records.find(r=>r.id===record.id),record);
      for(const key of ['relations','sources','sourceVersions','citations','views','unknownRoot','exchange'])assert.deepEqual(workspace[key],fixture[key],key);
      assert.deepEqual(Buffer.from(entries.get('attachments/a.bin')),attachment);assert.deepEqual(Buffer.from(entries.get('vendor/a.bin')),vendor);
      assert.deepEqual(Buffer.from(entries.get('original/input')),originalInput);assert.deepEqual(manifest.vendor,project.manifest.vendor);
      assert.deepEqual(manifest.resources.filter(r=>r.kind!=='workspace'),project.manifest.resources.filter(r=>r.kind!=='workspace'));
      assert.equal(digest(fs.readFileSync(sourceFile)),originalSha);assert.equal(await page.evaluate(()=>window.projectDirty),true);
      assert.equal(await page.getByLabel('项目绑定').textContent(),'未绑定可写文件');
      fs.writeFileSync(path.join(out,'recovery-observed.json'),JSON.stringify({oldKey,newKey,oldValue,oldAfter,newCache,source,manifest,workspace},null,2));
      return {oldKey,newKey,originalSha,recoveredSha:digest(fs.readFileSync(downloadPath)),wrongSourceRejected:true,attachmentSha:digest(attachment),vendorSha:digest(vendor)};
    });
    await run('workspace-key-collision',async page=>{
      const {oldKey,oldValue}=await oldWorkspace(page),fixed='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',key='workspace:'+fixed,sentinel={id:'qa:sentinel',data:['do not replace']};
      await cachePut(page,key,sentinel);await page.evaluate(id=>Object.defineProperty(crypto,'randomUUID',{configurable:true,value:()=>id}),fixed);
      await pick(page);await page.getByRole('alert').filter({hasText:'准备项目缓存'}).waitFor();
      assert.equal(await page.getByLabel('工作区身份').textContent(),'workspace:project-copy-test');assert.equal(await page.getByLabel('缓存位置').textContent(),oldKey);
      const [originalAfter,sentinelAfter,sourceAfter]=await cacheGet(page,[oldKey,key,'project-cache-source:v1:'+key]);
      assert.deepEqual(originalAfter,oldValue);assert.deepEqual(sentinelAfter,sentinel);assert.equal(sourceAfter,undefined);
      return {oldKey,collidingKey:key,priorAndSentinelUnchanged:true,noSourceMetadata:true};
    });
    await run('metadata-source-collision',async page=>{
      await oldWorkspace(page);await pick(page);await page.getByText('独立项目',{exact:true}).waitFor();
      const checks=[];
      for(const [kind,id,prefix] of [['metadata','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','metadata:workspace:'],
        ['source','cccccccc-cccc-4ccc-8ccc-cccccccccccc','project-cache-source:v1:']]){
        const key='workspace:'+id,sentinel={marker:`preserve-${kind}`};await cachePut(page,prefix+key,sentinel);
        const error=await page.evaluate(async({module,key})=>{
          const a=await import(module),p=window.lastPreparation;
          try{await a.prepareProjectOpenCache({...p,currentWorkspace:null,currentWorkspaceCacheKey:undefined,details:{...p.details,workspaceCacheKey:key}});return null;}
          catch(e){return String(e);}
        },{module:adapter,key});
        assert.ok(error,`${kind} collision must reject`);
        const [workspace,metadata,source]=await cacheGet(page,[key,'metadata:workspace:'+key,'project-cache-source:v1:'+key]);
        assert.equal(workspace,undefined,`${kind} collision must roll back the new workspace`);
        assert.deepEqual(kind==='metadata'?metadata:source,sentinel);assert.equal(kind==='metadata'?source:metadata,undefined);
        checks.push({kind,key,error,workspaceNotCreated:true,sentinelUnchanged:true});
      }
      return checks;
    });
    await run('prepare-race',async page=>{
      const {oldKey,oldValue}=await oldWorkspace(page);await page.evaluate(()=>{window.prepareMode='block';});await pick(page);
      await page.waitForFunction(()=>window.prepareStarted===true);await button(page,'修改缓存对象').click();await page.evaluate(()=>window.releasePrepare());
      await page.getByRole('alert').filter({hasText:'选择文件时发生变化'}).waitFor();
      assert.equal(await page.getByLabel('工作区身份').textContent(),'workspace:project-copy-test');
      assert.equal((await page.evaluate(()=>window.exportWorkspace())).records[0].fields.name,'刷新前修改');
      assert.deepEqual((await cacheGet(page,[oldKey]))[0],oldValue);
      const newKey=await page.evaluate(()=>window.nextProjectCacheKey);assert.notEqual(newKey,oldKey);
      return {oldKey,unadoptedKey:newKey,liveEdit:'刷新前修改',previousCacheIntact:true};
    });
    await run('unmount-during-prepare',async page=>{
      const {oldKey,oldValue}=await oldWorkspace(page);await page.evaluate(()=>{window.prepareMode='block';});await pick(page);
      await page.waitForFunction(()=>window.prepareStarted===true);await button(page,'卸载项目控件').click();await page.evaluate(()=>window.releasePrepare());
      await page.waitForFunction(()=>window.prepareReturned===true);await page.waitForTimeout(200);
      assert.equal(await page.getByLabel('工作区身份').textContent(),'workspace:project-copy-test');assert.equal(await page.getByLabel('缓存位置').textContent(),oldKey);
      assert.deepEqual((await cacheGet(page,[oldKey]))[0],oldValue);return {oldKey,workspaceNotAdopted:true,previousCacheIntact:true};
    });
    await run('missing-recovery-source',async page=>{
      await oldWorkspace(page);await pick(page);await page.getByText('独立项目',{exact:true}).waitFor();const key=await page.getByLabel('缓存位置').textContent();
      await button(page,'修改缓存对象').click();await button(page,'缓存工作区和来源摘要').click();
      await page.waitForFunction(()=>window.exportWorkspace?.().records[0].fields.name==='刷新前修改');
      await cacheDelete(page,'project-cache-source:v1:'+key);await page.reload();await page.getByLabel('工作区身份').filter({hasText:fixture.id}).waitFor();
      let downloads=0;page.on('download',()=>downloads++);await button(page,'创建项目副本').click();await button(page,'下载新项目副本').click();
      await page.getByRole('alert').filter({hasText:'确认工作区来源及版本'}).waitFor();assert.equal(downloads,0);
      assert.equal((await page.evaluate(()=>window.exportWorkspace())).records[0].fields.name,'刷新前修改');assert.equal(await page.evaluate(()=>window.projectDirty),true);
      return {key,simulatedMissingSourceDeclaration:true,downloads,liveEditPreserved:true};
    });
    await run('snapshot-readonly-after-reload',async page=>{
      await oldWorkspace(page);await pick(page,snapshotFile);await page.getByText('独立项目',{exact:true}).waitFor();
      await page.getByText('只读：项目中的命名快照尚未验证。').waitFor();
      const editable=button(page,'建立节点与图层'),beforeDisabled=await editable.isDisabled(),key=await page.getByLabel('缓存位置').textContent();
      assert.equal(beforeDisabled,true,'host must disable editing for the opened unverified snapshot');
      await page.screenshot({path:path.join(out,'snapshot-before-refresh.png')});
      const source=(await cacheGet(page,['project-cache-source:v1:'+key]))[0];
      await page.reload();await page.getByLabel('工作区身份').filter({hasText:fixture.id}).waitFor();
      const afterDisabled=await editable.isDisabled(),beforeCount=Number(await page.getByLabel('节点数量').textContent());
      let afterCount=beforeCount;
      if(!afterDisabled){await editable.click();await page.getByLabel('节点数量').filter({hasText:'6'}).waitFor();afterCount=Number(await page.getByLabel('节点数量').textContent());}
      await page.screenshot({path:path.join(out,'snapshot-after-refresh.png')});
      await button(page,'缓存工作区和来源摘要').click();await page.waitForFunction(count=>window.exportWorkspace?.().records.length===count,afterCount);
      let downloads=0;page.on('download',()=>downloads++);await button(page,'使用原项目恢复副本').click();
      await page.locator('[data-project-recovery-input]').setInputFiles(snapshotFile);
      await page.getByRole('alert').filter({hasText:'命名快照尚未验证'}).waitFor();assert.equal(downloads,0);
      assert.equal(digest(fs.readFileSync(snapshotFile)),snapshotSha);
      const observed={key,snapshotSha,source,beforeDisabled,afterDisabled,beforeCount,afterCount,recoveryExportRejected:true,originalUnchanged:true};
      fs.writeFileSync(path.join(out,'snapshot-readonly-observed.json'),JSON.stringify(observed,null,2));
      assert.equal(afterDisabled,true,'unverified snapshot project must remain read-only after refresh');
      return observed;
    });
    assert.equal(digest(fs.readFileSync(sourceFile)),originalSha,'source project must remain byte-identical after all cases');
    if(results.some(r=>r.status==='FAIL'))process.exitCode=1;
  }finally{
    await browser?.close();if(server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
