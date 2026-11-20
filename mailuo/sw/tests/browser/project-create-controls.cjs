'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const root=path.resolve(__dirname,'../..'),port=process.env.MAILUO_PROJECT_CREATE_TEST_PORT||'19797',origin='http://127.0.0.1:'+port;
const entry='/@fs/'+path.join(root,'tests/browser/project-create-harness.tsx').replaceAll('\\','/');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

async function main(){
  const codec=await import('../../dist/project-files/src/index.js');
  const fixture=JSON.parse(await fs.readFile(path.join(root,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
  const original=Buffer.from([0,255,128,13,10,42]);
  fixture.formatVersion='0.5.2';
  fixture.exchange={format:'mailuo-exchange',version:1,origin:{kind:'archive',name:'原始材料.zip',size:original.length,sha256:hash(original),base64:original.toString('base64')}};
  fixture.unknownRoot={metadata:'保持原样',empty:[],value:null};
  fixture.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'合成正文'}]}];
  fixture.citations=[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1'},status:'unverified'}];
  const originalFixture=structuredClone(fixture);
  const project=await codec.decodeProject(await codec.convertWorkspaceToProject(Buffer.from(JSON.stringify(fixture)),{name:'待恢复项目',sourceName:'workspace.json'}));
  const attachment=Buffer.from([22,0,255,5,200,13]),extension=Buffer.from('opaque\u0000扩展');
  for(const [kind,resourcePath,bytes] of [['attachment','attachments/letter.bin',attachment],['vendor-resource','extensions/vendor.bin',extension]]){
    project.manifest.resources.push({kind,path:resourcePath,size:bytes.length,sha256:hash(bytes),extra:{keep:true}});
    project.resources.set(resourcePath,new Uint8Array(bytes));
  }
  const originalProject=Buffer.from(await codec.encodeProject(project));
  const differentResource=await codec.decodeProject(originalProject),changedAttachment=Buffer.from([9,8,7]);
  const changedDescriptor=differentResource.manifest.resources.find(item=>item.path==='attachments/letter.bin');
  changedDescriptor.size=changedAttachment.length;changedDescriptor.sha256=hash(changedAttachment);
  differentResource.resources.set('attachments/letter.bin',new Uint8Array(changedAttachment));
  const wrongProject=Buffer.from(await codec.encodeProject(differentResource));
  const server=spawn(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',port,'--strictPort'],
    {cwd:path.join(root,'apps/web-react'),stdio:'ignore',windowsHide:true});
  let browser;
  async function pageForTest(){
    const context=await browser.newContext({acceptDownloads:true}),page=await context.newPage();
    page.on('pageerror',error=>console.error('Browser error:',error.message));
    await page.addInitScript(value=>{window.retainedFixture=value;Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});},fixture);
    await page.route('**/__project-create__*',route=>route.fulfill({status:200,contentType:'text/html',body:`<!doctype html><div id="root"></div><script type="module" src="${entry}"></script>`}));
    await page.goto(origin+'/__project-create__?workspace=project-copy-test');
    await page.getByLabel('工作区身份').filter({hasText:'workspace:project-copy-test'}).waitFor();
    return {context,page};
  }
  async function downloadCopy(page,name){
    await page.getByRole('button',{name:'创建项目副本',exact:true}).click();
    await page.getByLabel('项目名称').fill(name);
    if(process.env.MAILUO_PROJECT_CREATE_EVIDENCE&&name==='新建研究'){
      await fs.mkdir(process.env.MAILUO_PROJECT_CREATE_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_PROJECT_CREATE_EVIDENCE,'new-project.png')});
    }
    const downloading=page.waitForEvent('download',{timeout:10000});
    await page.getByRole('button',{name:'下载新项目副本',exact:true}).click();
    const download=await downloading;
    return {filename:download.suggestedFilename(),bytes:await fs.readFile(await download.path())};
  }
  try{
    let ready=false;for(let i=0;i<100;i++){
      if(server.exitCode!==null)throw Error('Vite exited');
      if(await fetch(origin).then(r=>r.ok).catch(()=>false)){ready=true;break;}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    if(!ready)throw Error('Vite did not start');
    browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});

    const first=await pageForTest(),page=first.page;
    await page.getByRole('button',{name:'建立节点与图层'}).click();
    await page.getByLabel('节点数量').filter({hasText:'2'}).waitFor();
    await page.getByRole('button',{name:'缓存新工作区'}).click();
    await page.locator('body[data-cached=yes]').waitFor();
    const cachedBefore=await page.evaluate(async module=>{
      const m=await import(module),db=await m.openLocalWorkspaceDb();
      try{return await new Promise((resolve,reject)=>{const r=db.transaction('workspaces').objectStore('workspaces').get(m.localWorkspaceKey);r.onsuccess=()=>resolve(JSON.stringify(r.result));r.onerror=()=>reject(r.error);});}finally{db.close();}
    },'/@fs/'+path.join(root,'apps/web-react/src/workspace.ts').replaceAll('\\','/'));
    const created=await downloadCopy(page,'新建研究');
    assert.equal(created.filename,'新建研究.mlproj');
    const decoded=await codec.decodeProject(created.bytes),w=decoded.workspace;
    assert.equal(decoded.manifest.name,'新建研究');assert.equal(decoded.manifest.projectId,'workspace:project-copy-test');
    assert.equal(w.id,'workspace:project-copy-test');assert.equal(w.formatVersion,'0.5.2');
    assert.deepEqual(w.records.map(item=>({id:item.id,fields:item.fields,legacy:item.legacy})),[
      {id:'record:a',fields:{name:'甲'},legacy:undefined},{id:'record:b',fields:{name:'乙'},legacy:{note:'保留'}}]);
    assert.deepEqual(w.relations.map(item=>({id:item.id,roles:item.roles,fields:item.fields})),[
      {id:'relation:a-b',roles:{source:['record:a'],target:['record:b']},fields:{}}]);
    assert.deepEqual(w.sources,[{id:'source:letter',title:'原始记录',uri:'archive:letter',metadata:{archiveId:'A-1',tags:['原件']}}]);
    const display=w.views[0].authoredDisplay;
    assert.deepEqual(display.layers,[{id:'layer:one',name:'研究层',visible:true}]);
    assert.deepEqual(display.nodeDisplays,[{id:'display:a',entityId:'record:a',layerId:'layer:one',position:{x:10,y:20}},
      {id:'display:b',entityId:'record:b',layerId:'layer:one',position:{x:50,y:60}}]);
    assert.deepEqual(display.relationDisplays,[{id:'display:relation',relationId:'relation:a-b',layerId:'layer:one',branches:[
      {id:'branch:source',role:'source',participantId:'record:a',nodeDisplayId:'display:a'},
      {id:'branch:target',role:'target',participantId:'record:b',nodeDisplayId:'display:b'}]}]);
    assert.deepEqual(display.extension,{keep:['用户图层扩展']});
    assert.equal(decoded.resources.has('original/input'),false);
    assert.equal(await page.evaluate(()=>window.projectDirty),true);
    assert.equal(await page.getByLabel('项目绑定').textContent(),'未绑定可写文件');
    assert.equal(await page.getByRole('button',{name:'保存项目',exact:true}).isDisabled(),true);
    assert.equal(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;}),true);
    const cachedAfter=await page.evaluate(async module=>{
      const m=await import(module),db=await m.openLocalWorkspaceDb();
      try{return await new Promise((resolve,reject)=>{const r=db.transaction('workspaces').objectStore('workspaces').get(m.localWorkspaceKey);r.onsuccess=()=>resolve(JSON.stringify(r.result));r.onerror=()=>reject(r.error);});}finally{db.close();}
    },'/@fs/'+path.join(root,'apps/web-react/src/workspace.ts').replaceAll('\\','/'));
    assert.equal(cachedAfter,cachedBefore);
    await page.getByRole('button',{name:'打开项目',exact:true}).click();
    await page.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'切换并打开'}).click();
    await page.locator('input[type=file]:not([data-project-recovery-input])').setInputFiles({name:created.filename,mimeType:'application/zip',buffer:created.bytes});
    await page.getByText('新建研究',{exact:true}).waitFor();
    assert.equal(await page.getByLabel('项目绑定').textContent(),'未绑定可写文件');
    const reopened=await page.evaluate(()=>window.exportWorkspace());
    assert.deepEqual(reopened.records,w.records);assert.deepEqual(reopened.relations,w.relations);
    assert.deepEqual(reopened.sources,w.sources);assert.deepEqual(reopened.views,w.views);
    await first.context.close();

    const retained=await pageForTest(),retainedPage=retained.page;
    await retainedPage.getByRole('button',{name:'打开合成来源工作区'}).click();
    await retainedPage.getByLabel('工作区身份').filter({hasText:'fixture:authored-layers'}).waitFor();
    const retainedCopy=await downloadCopy(retainedPage,'来源研究'),retainedProject=await codec.decodeProject(retainedCopy.bytes);
    assert.equal(retainedProject.manifest.defaultViewId,'view:legacy');
    for(const key of ['id','schema','records','relations','sources','views','extension','unknownRoot','sourceVersions','citations','exchange'])
      assert.deepEqual(retainedProject.workspace[key],fixture[key],`retained ${key}`);
    assert.deepEqual(Buffer.from(retainedProject.workspace.exchange.origin.base64,'base64'),original);
    assert.deepEqual(fixture,originalFixture);
    await retainedPage.getByRole('button',{name:'模拟缓存基线不符'}).click();
    await retainedPage.getByRole('button',{name:'创建项目副本',exact:true}).click();
    let unexpected=false;retainedPage.on('download',()=>{unexpected=true;});
    await retainedPage.getByRole('button',{name:'下载新项目副本',exact:true}).click();
    await retainedPage.getByRole('alert').filter({hasText:'基线与原始工作区不匹配'}).waitFor();
    assert.equal(unexpected,false);
    await retainedPage.getByRole('button',{name:'打开合成来源工作区'}).click();
    await retainedPage.getByRole('button',{name:'模拟新版本关系状态'}).click();
    await retainedPage.getByRole('button',{name:'创建项目副本',exact:true}).click();
    await retainedPage.getByRole('button',{name:'下载新项目副本',exact:true}).click();
    await retainedPage.getByRole('alert').filter({hasText:'新版本关系状态'}).waitFor();
    assert.equal(unexpected,false);
    await retainedPage.getByRole('button',{name:'模拟 V3 工作区'}).click();
    await retainedPage.getByRole('button',{name:'创建项目副本',exact:true}).click();
    await retainedPage.getByRole('button',{name:'下载新项目副本',exact:true}).click();
    await retainedPage.getByRole('alert').filter({hasText:'工作区版本'}).waitFor();
    assert.equal(unexpected,false);assert.equal(await retainedPage.evaluate(()=>window.projectDirty),true);
    await retained.context.close();

    const unknown=await pageForTest(),unknownPage=unknown.page;
    await unknownPage.getByRole('button',{name:'模拟未知来源'}).click();
    await unknownPage.getByRole('button',{name:'创建项目副本',exact:true}).click();
    let unknownDownload=false;unknownPage.on('download',()=>{unknownDownload=true;});
    await unknownPage.getByRole('button',{name:'下载新项目副本',exact:true}).click();
    await unknownPage.getByRole('alert').filter({hasText:'确认工作区来源及版本'}).waitFor();
    assert.equal(unknownDownload,false);assert.equal(await unknownPage.evaluate(()=>window.projectDirty),true);
    await unknown.context.close();

    const missing=await pageForTest(),missingPage=missing.page;
    await missingPage.getByRole('button',{name:'建立节点与图层'}).click();
    await missingPage.getByRole('button',{name:'缓存新工作区'}).click();
    await missingPage.locator('body[data-cached=yes]').waitFor();
    await missingPage.reload();
    await missingPage.getByLabel('节点数量').filter({hasText:'2'}).waitFor();
    await missingPage.getByRole('button',{name:'创建项目副本',exact:true}).click();
    await missingPage.getByRole('button',{name:'下载新项目副本',exact:true}).click();
    await missingPage.getByRole('alert').filter({hasText:'确认工作区来源及版本'}).waitFor();
    assert.equal((await missingPage.evaluate(()=>window.exportWorkspace())).records[0].fields.name,'甲');
    assert.equal(await missingPage.evaluate(()=>window.projectDirty),true);
    await missing.context.close();

    const racing=await pageForTest(),racingPage=racing.page;
    await racingPage.getByRole('button',{name:'建立节点与图层'}).click();
    await racingPage.evaluate(()=>{
      const original=crypto.subtle.digest.bind(crypto.subtle);
      Object.defineProperty(crypto.subtle,'digest',{configurable:true,value:async (...args)=>{
        window.projectDigestStarted=true;await new Promise(resolve=>{window.releaseProjectDigest=resolve;});
        Object.defineProperty(crypto.subtle,'digest',{configurable:true,value:original});return original(...args);
      }});
    });
    await racingPage.getByRole('button',{name:'创建项目副本',exact:true}).click();
    let racingDownload=false;racingPage.on('download',()=>{racingDownload=true;});
    await racingPage.getByRole('button',{name:'下载新项目副本',exact:true}).click();
    await racingPage.waitForFunction(()=>window.projectDigestStarted===true);
    await racingPage.getByRole('button',{name:'修改缓存对象'}).click();
    await racingPage.evaluate(()=>window.releaseProjectDigest());
    await racingPage.getByRole('alert').filter({hasText:'工作区在准备文件时发生变化'}).waitFor();
    assert.equal(racingDownload,false);assert.equal(await racingPage.evaluate(()=>window.projectDirty),true);
    assert.equal((await racingPage.evaluate(()=>window.exportWorkspace())).records[0].fields.name,'刷新前修改');
    await racing.context.close();

    const switching=await pageForTest(),switchingPage=switching.page;
    await switchingPage.getByRole('button',{name:'建立节点与图层'}).click();
    await switchingPage.getByRole('button',{name:'缓存新工作区'}).click();
    await switchingPage.locator('body[data-cached=yes]').waitFor();
    async function readPriorCache(){
      return switchingPage.evaluate(async module=>{
        const m=await import(module),db=await m.openLocalWorkspaceDb();
        try{return await new Promise((resolve,reject)=>{const r=db.transaction('workspaces').objectStore('workspaces').get('workspace:project-copy-test');r.onsuccess=()=>resolve(JSON.stringify(r.result));r.onerror=()=>reject(r.error);});}finally{db.close();}
      },'/@fs/'+path.join(root,'apps/web-react/src/workspace.ts').replaceAll('\\','/'));
    }
    const priorCache=await readPriorCache();
    await switchingPage.evaluate(()=>{window.prepareMode='fail';});
    await switchingPage.getByRole('button',{name:'打开项目',exact:true}).click();
    await switchingPage.getByRole('button',{name:'切换并打开'}).click();
    await switchingPage.locator('input[type=file]:not([data-project-recovery-input])').setInputFiles({name:'source.mlproj',mimeType:'application/zip',buffer:originalProject});
    await switchingPage.getByRole('alert').filter({hasText:'准备项目缓存'}).waitFor();
    assert.equal(await switchingPage.getByLabel('工作区身份').textContent(),'workspace:project-copy-test');
    assert.equal(await switchingPage.getByLabel('缓存位置').textContent(),'workspace:project-copy-test');
    assert.equal((await switchingPage.evaluate(()=>window.exportWorkspace())).records[0].fields.name,'甲');
    assert.equal(await readPriorCache(),priorCache);
    await switchingPage.evaluate(()=>{window.prepareMode='block';});
    await switchingPage.getByRole('button',{name:'打开项目',exact:true}).click();
    await switchingPage.getByRole('button',{name:'切换并打开'}).click();
    await switchingPage.locator('input[type=file]:not([data-project-recovery-input])').setInputFiles({name:'source.mlproj',mimeType:'application/zip',buffer:originalProject});
    await switchingPage.waitForFunction(()=>window.prepareStarted===true);
    await switchingPage.getByRole('button',{name:'修改缓存对象'}).click();
    await switchingPage.evaluate(()=>window.releasePrepare());
    await switchingPage.getByRole('alert').filter({hasText:'选择文件时发生变化'}).waitFor();
    assert.equal(await switchingPage.getByLabel('工作区身份').textContent(),'workspace:project-copy-test');
    assert.equal(await switchingPage.getByLabel('缓存位置').textContent(),'workspace:project-copy-test');
    assert.equal((await switchingPage.evaluate(()=>window.exportWorkspace())).records[0].fields.name,'刷新前修改');
    assert.equal(await readPriorCache(),priorCache);
    const preparedCache=await switchingPage.evaluate(async module=>{
      const adapter=await import(module),key=window.nextProjectCacheKey;
      return {key,source:await adapter.loadProjectRecoverySource(key)};
    },'/@fs/'+path.join(root,'apps/web-react/src/project-file-adapter.ts').replaceAll('\\','/'));
    assert.notEqual(preparedCache.key,'workspace:project-copy-test');
    assert.deepEqual(preparedCache.source,{projectId:fixture.id,originalSha256:hash(originalProject),readOnly:false});
    const collisionRejected=await switchingPage.evaluate(async module=>{
      const adapter=await import(module);
      try{await adapter.prepareProjectOpenCache({...window.lastPreparation,currentWorkspace:null,currentWorkspaceCacheKey:undefined});return false;}catch{return true;}
    },'/@fs/'+path.join(root,'apps/web-react/src/project-file-adapter.ts').replaceAll('\\','/'));
    assert.equal(collisionRejected,true);
    const sourceAfterCollision=await switchingPage.evaluate(async module=>{
      const adapter=await import(module);return adapter.loadProjectRecoverySource(window.nextProjectCacheKey);
    },'/@fs/'+path.join(root,'apps/web-react/src/project-file-adapter.ts').replaceAll('\\','/'));
    assert.deepEqual(sourceAfterCollision,preparedCache.source);
    await switching.context.close();

    const removed=await pageForTest(),removedPage=removed.page;
    await removedPage.evaluate(()=>{window.prepareMode='block';});
    await removedPage.getByRole('button',{name:'打开项目',exact:true}).click();
    await removedPage.getByRole('button',{name:'切换并打开'}).click();
    await removedPage.locator('input[type=file]:not([data-project-recovery-input])').setInputFiles({name:'source.mlproj',mimeType:'application/zip',buffer:originalProject});
    await removedPage.waitForFunction(()=>window.prepareStarted===true);
    await removedPage.getByRole('button',{name:'卸载项目控件'}).click();
    await removedPage.evaluate(()=>window.releasePrepare());
    await removedPage.waitForFunction(()=>window.prepareReturned===true);
    await removedPage.waitForTimeout(100);
    assert.equal(await removedPage.getByLabel('工作区身份').textContent(),'workspace:project-copy-test');
    assert.equal(await removedPage.getByLabel('缓存位置').textContent(),'workspace:project-copy-test');
    await removed.context.close();

    const recovery=await pageForTest(),recoveryPage=recovery.page;
    await recoveryPage.getByRole('button',{name:'打开项目',exact:true}).click();
    await recoveryPage.getByRole('button',{name:'切换并打开'}).click();
    await recoveryPage.locator('input[type=file]:not([data-project-recovery-input])').setInputFiles({name:'source.mlproj',mimeType:'application/zip',buffer:originalProject});
    await recoveryPage.getByText('待恢复项目',{exact:true}).waitFor();
    const cachePair=await recoveryPage.evaluate(async modules=>{
      const workspace=await import(modules.workspace),adapter=await import(modules.adapter),db=await workspace.openLocalWorkspaceDb();
      const key=window.nextProjectCacheKey;
      try{
        const values=await new Promise((resolve,reject)=>{
          const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces');
          const previous=store.get('workspace:project-copy-test'),project=store.get(key);
          tx.oncomplete=()=>resolve({previous:previous.result,project:project.result});tx.onerror=()=>reject(tx.error);
        });
        return {key,source:await adapter.loadProjectRecoverySource(key),previousId:values.previous.id,projectId:values.project.id};
      }finally{db.close();}
    },{workspace:'/@fs/'+path.join(root,'apps/web-react/src/workspace.ts').replaceAll('\\','/'),adapter:'/@fs/'+path.join(root,'apps/web-react/src/project-file-adapter.ts').replaceAll('\\','/')});
    assert.notEqual(cachePair.key,'workspace:project-copy-test');
    assert.deepEqual(cachePair.source,{projectId:fixture.id,originalSha256:hash(originalProject),readOnly:false});
    assert.equal(cachePair.previousId,'workspace:project-copy-test');assert.equal(cachePair.projectId,fixture.id);
    await recoveryPage.getByRole('button',{name:'修改缓存对象'}).click();
    await recoveryPage.getByRole('button',{name:'缓存工作区和来源摘要'}).click();
    await recoveryPage.locator('body[data-cached=yes]').waitFor();
    await recoveryPage.reload();
    await recoveryPage.getByLabel('工作区身份').filter({hasText:'fixture:authored-layers'}).waitFor();
    if(process.env.MAILUO_PROJECT_CREATE_EVIDENCE)await recoveryPage.screenshot({path:path.join(process.env.MAILUO_PROJECT_CREATE_EVIDENCE,'recovery.png')});
    assert.equal(await recoveryPage.getByLabel('项目绑定').textContent(),'未绑定可写文件');
    assert.equal(await recoveryPage.evaluate(()=>window.projectDirty),true);
    await recoveryPage.getByRole('button',{name:'使用原项目恢复副本',exact:true}).click();
    await recoveryPage.locator('[data-project-recovery-input]').setInputFiles({name:'wrong.mlproj',mimeType:'application/zip',buffer:wrongProject});
    await recoveryPage.getByRole('alert').filter({hasText:'原项目摘要不匹配'}).waitFor();
    await recoveryPage.getByRole('button',{name:'使用原项目恢复副本',exact:true}).click();
    const restoring=recoveryPage.waitForEvent('download',{timeout:10000});
    await recoveryPage.locator('[data-project-recovery-input]').setInputFiles({name:'source.mlproj',mimeType:'application/zip',buffer:originalProject});
    const restored=await codec.decodeProject(await fs.readFile(await (await restoring).path()));
    assert.equal(restored.workspace.records[0].fields.name,'刷新前修改');
    assert.deepEqual(restored.workspace.relations,fixture.relations);assert.deepEqual(restored.workspace.views,fixture.views);
    assert.deepEqual(restored.workspace.sourceVersions,fixture.sourceVersions);assert.deepEqual(restored.workspace.citations,fixture.citations);
    assert.deepEqual(restored.workspace.unknownRoot,fixture.unknownRoot);assert.deepEqual(restored.workspace.exchange,fixture.exchange);
    assert.deepEqual(Buffer.from(restored.resources.get('attachments/letter.bin')),attachment);
    assert.deepEqual(Buffer.from(restored.resources.get('extensions/vendor.bin')),extension);
    assert.deepEqual(Buffer.from(restored.resources.get('original/input')),Buffer.from(JSON.stringify(fixture)));
    assert.deepEqual(restored.manifest.resources.filter(item=>item.kind!=='workspace'),project.manifest.resources.filter(item=>item.kind!=='workspace'));
    assert.equal(await recoveryPage.getByLabel('项目绑定').textContent(),'未绑定可写文件');
    assert.equal(await recoveryPage.evaluate(()=>window.projectDirty),true);
    await recoveryPage.getByRole('button',{name:'模拟缓存基线不符'}).click();
    await recoveryPage.getByRole('button',{name:'使用原项目恢复副本',exact:true}).click();
    let incorrectDownload=false;recoveryPage.on('download',()=>{incorrectDownload=true;});
    await recoveryPage.locator('[data-project-recovery-input]').setInputFiles({name:'source.mlproj',mimeType:'application/zip',buffer:originalProject});
    await recoveryPage.getByRole('alert').filter({hasText:'基线与原始工作区不匹配'}).waitFor();
    assert.equal(incorrectDownload,false);
    await recoveryPage.reload();
    await recoveryPage.getByLabel('工作区身份').filter({hasText:'fixture:authored-layers'}).waitFor();
    await recoveryPage.getByRole('button',{name:'模拟缓存原工作区不符'}).click();
    await recoveryPage.getByRole('button',{name:'使用原项目恢复副本',exact:true}).click();
    await recoveryPage.locator('[data-project-recovery-input]').setInputFiles({name:'source.mlproj',mimeType:'application/zip',buffer:originalProject});
    await recoveryPage.getByRole('alert').filter({hasText:'缓存工作区与原项目不匹配'}).waitFor();
    assert.equal(incorrectDownload,false);
    await recovery.context.close();
    console.log('PASS project creation: new download/reopen, exact retained origin, V3 rejection, cache preservation and refresh recovery with opaque resources');
  }finally{
    await browser?.close();if(server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
