'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const port=process.env.MAILUO_PROJECT_MAIN_PORT||'19799';
const base=process.env.MAILUO_BASE_URL||`http://127.0.0.1:${port}/`;

async function run(){
  const codec=await import('../../dist/project-files/src/index.js');
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.unknownRoot={note:'需要保留的扩展'};
  const original=Buffer.from(JSON.stringify(fixture));
  const document=await codec.decodeProject(await codec.convertWorkspaceToCurrentProject(original,{name:'两层项目',sourceName:'source.json'}));
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const attachment=Buffer.from([0,255,128,13,10,42]),unknown=Buffer.from('未知资源\u0000');
  for(const [kind,name,value] of [['attachment','attachments/original.bin',attachment],['vendor-data','extension/opaque.bin',unknown]]){
    document.manifest.resources.push({kind,path:name,size:value.length,sha256:hash(value),keep:{extra:true}});
    document.resources.set(name,new Uint8Array(value));
  }
  const project=Buffer.from(await codec.encodeProject(document));
  const v3Workspace=structuredClone(document.workspace);
  const v3Project=Buffer.from(await codec.convertWorkspaceToProject(Buffer.from(JSON.stringify(v3Workspace)),{name:'V3 项目',sourceName:'v3.json'}));
  const pendingSource=structuredClone(document.workspace);pendingSource.schema.relationTypes[0].roles.recipient={min:1,max:1};
  const v3WithRequiredRole=pendingSource;
  const {prepareAnyWorkspaceBatch}=await import('../../tools/workspace-batch.mjs');
  const pendingV3=(await prepareAnyWorkspaceBatch(v3WithRequiredRole,[{type:'record.delete-linked',id:'person:b',expectedRevision:0}])).workspace;
  const snapshot=fs.readFileSync(path.join(__dirname,'../runtime/fixtures/named-snapshot-gui.json'));
  const readOnlyDocument=await codec.decodeProject(project);
  readOnlyDocument.manifest.resources.push({kind:'snapshot',path:'snapshots/named.json',size:snapshot.length,sha256:hash(snapshot)});
  readOnlyDocument.resources.set('snapshots/named.json',new Uint8Array(snapshot));
  const readOnlyProject=Buffer.from(await codec.encodeProject(readOnlyDocument,{verifySnapshot:async value=>assert.deepEqual(Buffer.from(value),snapshot)}));
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',acceptDownloads:true,reducedMotion:'reduce'});
  try{
    await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    const page=await context.newPage();page.setDefaultTimeout(7000);
    await page.goto(new URL('?renderer=2d',base).href);
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await page.getByRole('button',{name:'记录',exact:true}).click();
    await page.getByPlaceholder('未命名节点').fill('原工作区节点');
    await page.getByRole('button',{name:'创建新记录',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
    await page.getByRole('button',{name:'关闭编辑面板'}).click();
    await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
    await page.getByRole('button',{name:'版本快照',exact:true}).click();
    await page.getByLabel('快照名称').fill('旧工作区快照');
    await page.getByRole('button',{name:'保存命名快照'}).click();
    await page.getByRole('status').filter({hasText:'已保存「旧工作区快照」'}).waitFor();
    await page.getByRole('button',{name:'版本快照',exact:true}).click();
    const oldWorkspaceUrl=page.url();
    await page.getByRole('button',{name:'项目文件',exact:true}).click();
    await page.getByRole('button',{name:'创建项目副本',exact:true}).click();
    await page.getByLabel('项目名称').fill('原工作区副本');
    const newDownload=page.waitForEvent('download');
    await page.getByRole('button',{name:'下载新项目副本',exact:true}).click();
    const newFile=await codec.decodeProject(fs.readFileSync(await(await newDownload).path()));
    assert.equal(newFile.workspace.records.find(record=>record.fields.name==='原工作区节点').fields.name,'原工作区节点');
    await page.getByText(/当前工作区仍未绑定可写项目文件，修改仍未保存/).waitFor();
    await page.reload();
    await page.getByRole('button',{name:'项目文件',exact:true}).click();
    await page.getByRole('button',{name:'创建项目副本',exact:true}).click();
    await page.getByLabel('项目名称').fill('刷新后副本');
    const newAfterReload=page.waitForEvent('download');
    await page.getByRole('button',{name:'下载新项目副本',exact:true}).click();
    const reopenedNew=await codec.decodeProject(fs.readFileSync(await(await newAfterReload).path()));
    assert.equal(reopenedNew.workspace.records.find(record=>record.fields.name==='原工作区节点').fields.name,'原工作区节点');
    async function open(target,bytes){
      if(!await target.getByRole('button',{name:'打开项目',exact:true}).isVisible())await target.getByRole('button',{name:'项目文件',exact:true}).click();
      await target.getByRole('button',{name:'打开项目',exact:true}).waitFor();
      await target.getByRole('button',{name:'打开项目',exact:true}).click();
      const dialog=target.getByRole('dialog',{name:'未保存的修改'});
      const chooser=target.waitForEvent('filechooser');
      if(await dialog.isVisible())await dialog.getByRole('button',{name:'切换并打开'}).click();
      await(await chooser).setFiles({name:'两层项目.mlproj',mimeType:'application/zip',buffer:bytes});
      await target.getByText('两层项目',{exact:true}).waitFor();
    }
    await open(page,project);
    assert.notEqual(page.url(),oldWorkspaceUrl,'opening a project must use a separate workspace cache');
    if(process.env.MAILUO_PROJECT_MAIN_EVIDENCE){
      fs.mkdirSync(process.env.MAILUO_PROJECT_MAIN_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_PROJECT_MAIN_EVIDENCE,'project-open.png')});
    }
    await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已保存到本地缓存；项目文件请在“项目文件”面板保存或下载副本。'}).waitFor();
    if(process.env.MAILUO_PROJECT_MAIN_EVIDENCE)await page.screenshot({path:path.join(process.env.MAILUO_PROJECT_MAIN_EVIDENCE,'cache-save.png')});
    const previous=await context.newPage();previous.setDefaultTimeout(7000);
    await previous.goto(oldWorkspaceUrl);
    await previous.getByLabel('搜索知识对象').fill('原工作区节点');
    await previous.getByRole('button',{name:'原工作区节点',exact:true}).waitFor();
    await previous.getByRole('button',{name:'版本快照',exact:true}).click();
    await previous.getByRole('button',{name:'预览恢复 旧工作区快照'}).waitFor();
    await previous.close();
    await page.getByRole('group',{name:'当前视图图层'}).waitFor();
    await page.getByRole('button',{name:'版本快照',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'预览恢复 旧工作区快照'}).count(),0);
    await page.getByLabel('快照名称').fill('项目快照');
    await page.getByRole('button',{name:'保存命名快照'}).click();
    await page.getByRole('status').filter({hasText:'已保存「项目快照」'}).waitFor();
    await page.getByRole('button',{name:'版本快照',exact:true}).click();
    await page.getByLabel('搜索知识对象').fill('甲');
    await page.getByRole('button',{name:'甲',exact:true}).click();
    await page.getByRole('button',{name:'记录',exact:true}).click();
    await page.getByRole('button',{name:'载入当前节点',exact:true}).click();
    await page.locator('#field-name').fill('尚未应用的输入');
    await page.getByRole('button',{name:'关闭编辑面板'}).click();
    await page.getByRole('dialog',{name:'未应用的编辑'}).waitFor();
    if(process.env.MAILUO_PROJECT_MAIN_EVIDENCE){
      fs.mkdirSync(process.env.MAILUO_PROJECT_MAIN_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_PROJECT_MAIN_EVIDENCE,'editor-draft.png')});
      await page.setViewportSize({width:390,height:844});
      await page.screenshot({path:path.join(process.env.MAILUO_PROJECT_MAIN_EVIDENCE,'editor-draft-mobile.png')});
      await page.setViewportSize({width:1440,height:900});
    }
    await page.getByRole('dialog',{name:'未应用的编辑'}).getByRole('button',{name:'继续编辑'}).click();
    assert.equal(await page.locator('#field-name').inputValue(),'尚未应用的输入');
    const draftBeforeUnload=await page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;});
    assert.equal(draftBeforeUnload,true);
    await page.getByRole('button',{name:'新建工作区',exact:true}).click();
    await page.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await page.locator('#field-name').inputValue(),'尚未应用的输入');
    await page.getByRole('button',{name:'关闭编辑面板'}).click();
    await page.getByRole('dialog',{name:'未应用的编辑'}).getByRole('button',{name:'放弃并关闭'}).click();
    await page.getByRole('button',{name:'记录',exact:true}).click();
    await page.getByRole('button',{name:'载入当前节点',exact:true}).click();
    await page.locator('#field-name').fill('甲修订');
    await page.getByRole('button',{name:'更新当前记录',exact:true}).click();
    await page.getByText('项目修改尚未保存',{exact:true}).waitFor();
    await page.getByRole('button',{name:'关闭编辑面板'}).click();
    await page.getByRole('button',{name:'项目文件',exact:true}).click();
    await page.getByText('有未保存修改',{exact:true}).waitFor();
    await page.getByRole('button',{name:'项目文件',exact:true}).click();
    await page.getByText('项目修改尚未保存',{exact:true}).waitFor();
    await page.getByRole('button',{name:'项目文件',exact:true}).click();
    await page.getByText('有未保存修改',{exact:true}).waitFor();
    const eventPrevented=await page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;});
    assert.equal(eventPrevented,true);
    await page.getByRole('button',{name:'打开项目',exact:true}).click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});await warning.waitFor();
    await warning.getByText(/工作区会保留在本地缓存，项目文件尚未写回/).waitFor();
    await warning.getByRole('button',{name:'取消',exact:true}).click();
    const pending=page.waitForEvent('download');
    await page.getByRole('button',{name:'下载项目副本',exact:true}).click();
    const bytes=fs.readFileSync(await(await pending).path()),decoded=await codec.decodeProject(bytes);
    assert.equal(decoded.workspace.records.find(record=>record.id==='person:a').fields.name,'甲修订');
    assert.deepEqual(decoded.workspace.relations,fixture.relations);
    assert.deepEqual(decoded.workspace.sources,fixture.sources);
    assert.deepEqual(decoded.workspace.views,fixture.views);
    assert.deepEqual(decoded.workspace.unknownRoot,fixture.unknownRoot);
    assert.deepEqual(Buffer.from(decoded.resources.get('original/input')),original);
    assert.deepEqual(Buffer.from(decoded.resources.get('attachments/original.bin')),attachment);
    assert.deepEqual(Buffer.from(decoded.resources.get('extension/opaque.bin')),unknown);
    await page.getByText('有未保存修改',{exact:true}).waitFor();
    if(process.env.MAILUO_PROJECT_MAIN_EVIDENCE){
      await page.getByText('已请求下载副本；当前项目的保存状态不变。',{exact:true}).waitFor();
      await page.screenshot({path:path.join(process.env.MAILUO_PROJECT_MAIN_EVIDENCE,'project-download.png')});
    }
    if(process.env.MAILUO_PROJECT_MAIN_EVIDENCE_ONLY)return;
    const fresh=await context.newPage();fresh.setDefaultTimeout(7000);
    await fresh.goto(new URL('?renderer=2d',base).href);await open(fresh,bytes);
    await fresh.getByLabel('搜索知识对象').fill('甲修订');
    await fresh.getByRole('button',{name:'甲修订',exact:true}).waitFor();
    await fresh.close();
    await page.reload();
    await page.getByRole('button',{name:'项目文件',exact:true}).click();
    await page.getByRole('button',{name:'使用原项目恢复副本',exact:true}).waitFor();
    await page.getByLabel('搜索知识对象').fill('甲修订');
    await page.getByRole('button',{name:'甲修订',exact:true}).waitFor();
    const recoveryChooser=page.waitForEvent('filechooser');
    await page.getByRole('button',{name:'使用原项目恢复副本',exact:true}).click();
    const recoveredDownload=page.waitForEvent('download');
    await(await recoveryChooser).setFiles({name:'两层项目.mlproj',mimeType:'application/zip',buffer:project});
    const recovered=await codec.decodeProject(fs.readFileSync(await(await recoveredDownload).path()));
    assert.equal(recovered.workspace.records.find(record=>record.id==='person:a').fields.name,'甲修订');
    assert.deepEqual(Buffer.from(recovered.resources.get('attachments/original.bin')),attachment);
    assert.deepEqual(Buffer.from(recovered.resources.get('extension/opaque.bin')),unknown);
    await page.getByRole('button',{name:'返回工作区首页'}).click();
    const leaving=page.getByRole('dialog',{name:'未保存的修改'});await leaving.waitFor();
    await leaving.getByRole('button',{name:'取消',exact:true}).click();
    await page.getByRole('button',{name:'甲修订',exact:true}).waitFor();
    await page.getByRole('button',{name:'新建工作区',exact:true}).click();
    await page.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'取消',exact:true}).click();
    const previousProjectUrl=page.url();
    await page.getByRole('button',{name:'导入到新工作区',exact:true}).click();
    const importDialog=page.getByRole('dialog',{name:'未保存的修改'});await importDialog.waitFor();
    await importDialog.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(page.url(),previousProjectUrl);
    await page.getByRole('button',{name:'导入到新工作区',exact:true}).click();
    const importChooser=page.waitForEvent('filechooser');
    await page.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'保留草稿并继续'}).click();
    await(await importChooser).setFiles({name:'来源.json',mimeType:'application/json',buffer:original});
    await page.getByRole('dialog',{name:'导入工作区副本'}).getByRole('button',{name:'导入副本'}).click();
    await page.waitForURL(url=>url.href!==previousProjectUrl);
    await page.getByLabel('搜索知识对象').fill('甲');
    await page.getByRole('button',{name:'甲',exact:true}).waitFor();
    await page.getByRole('button',{name:'项目文件',exact:true}).click();
    const importedDownload=page.waitForEvent('download');
    await page.getByRole('button',{name:'下载导入项目副本',exact:true}).click();
    const importedCopy=await codec.decodeProject(fs.readFileSync(await(await importedDownload).path()));
    assert.equal(importedCopy.workspace.formatVersion,'0.5.3');
    assert.deepEqual(Buffer.from(importedCopy.resources.get('original/input')),original);
    const preservedProject=await context.newPage();preservedProject.setDefaultTimeout(7000);
    await preservedProject.goto(previousProjectUrl);
    await preservedProject.getByLabel('搜索知识对象').fill('甲修订');
    await preservedProject.getByRole('button',{name:'甲修订',exact:true}).waitFor();
    await preservedProject.getByRole('button',{name:'项目文件',exact:true}).click();
    await preservedProject.getByRole('button',{name:'使用原项目恢复副本',exact:true}).waitFor();
    await preservedProject.close();

    const readonly=await context.newPage();readonly.setDefaultTimeout(7000);
    await readonly.goto(new URL('?renderer=2d',base).href);await open(readonly,readOnlyProject);
    await readonly.getByText(/只读：项目中的命名快照尚未验证/).waitFor();
    assert.equal(await readonly.getByRole('button',{name:'记录',exact:true}).isDisabled(),true);
    assert.equal(await readonly.getByRole('button',{name:'关系',exact:true}).isDisabled(),true);
    assert.equal(await readonly.getByRole('button',{name:'编辑图层',exact:true}).isDisabled(),true);
    assert.equal(await readonly.getByRole('button',{name:'画布建点',exact:true}).isDisabled(),true);
    assert.equal(await readonly.getByRole('button',{name:'导出 ZIP',exact:true}).isDisabled(),true);
    await readonly.getByLabel('搜索知识对象').fill('甲');await readonly.getByRole('button',{name:'甲',exact:true}).click();
    assert.equal(await readonly.getByRole('button',{name:'编辑记录',exact:true}).count(),0);
    assert.equal(await readonly.getByRole('button',{name:'删除共享记录',exact:true}).count(),0);
    const snapshotDownload=readonly.waitForEvent('download');
    await readonly.getByRole('button',{name:'下载项目副本',exact:true}).click();
    assert.deepEqual(fs.readFileSync(await(await snapshotDownload).path()),readOnlyProject);
    await readonly.reload();
    await readonly.getByText('只读项目：来源或命名快照尚未验证。',{exact:true}).waitFor();
    if(process.env.MAILUO_PROJECT_MAIN_EVIDENCE)await readonly.screenshot({path:path.join(process.env.MAILUO_PROJECT_MAIN_EVIDENCE,'readonly-after-reload.png')});
    assert.equal(await readonly.getByRole('button',{name:'记录',exact:true}).isDisabled(),true);
    assert.equal(await readonly.getByRole('button',{name:'编辑图层',exact:true}).isDisabled(),true);
    assert.equal(await readonly.getByRole('button',{name:'画布建点',exact:true}).isDisabled(),true);
    const readonlyCache=await readonly.evaluate(async()=>{
      const key='workspace:'+new URL(location.href).searchParams.get('workspace');
      const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('mailuo-v05-workspace',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
      try{return await new Promise((resolve,reject)=>{const req=db.transaction('workspaces').objectStore('workspaces').get(key);req.onsuccess=()=>resolve(JSON.stringify(req.result));req.onerror=()=>reject(req.error);});}finally{db.close();}
    });
    await readonly.getByRole('button',{name:'记录',exact:true}).evaluate(button=>button.click());
    await readonly.waitForTimeout(800);
    const readonlyCacheAfter=await readonly.evaluate(async()=>{
      const key='workspace:'+new URL(location.href).searchParams.get('workspace');
      const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('mailuo-v05-workspace',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
      try{return await new Promise((resolve,reject)=>{const req=db.transaction('workspaces').objectStore('workspaces').get(key);req.onsuccess=()=>resolve(JSON.stringify(req.result));req.onerror=()=>reject(req.error);});}finally{db.close();}
    });
    assert.equal(readonlyCacheAfter,readonlyCache,'read-only reload and attempted edit must not alter the cache');
    assert.equal(JSON.parse(readonlyCacheAfter).session.current.records.length,fixture.records.length);
    await readonly.evaluate(async()=>{
      const key='workspace:'+new URL(location.href).searchParams.get('workspace');
      const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('mailuo-v05-workspace',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
      try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').delete('project-cache-source:v1:'+key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}
    });
    await readonly.reload();
    await readonly.getByText('只读项目：来源或命名快照尚未验证。',{exact:true}).waitFor();
    assert.equal(await readonly.getByRole('button',{name:'记录',exact:true}).isDisabled(),true);
    assert.equal(await readonly.getByRole('button',{name:'导出 ZIP',exact:true}).isDisabled(),true);
    await readonly.close();

    const conflictUrl=new URL('?workspace=project-conflict-test&renderer=2d',base).href;
    const seed=await context.newPage();seed.setDefaultTimeout(7000);
    await seed.goto(conflictUrl);await seed.getByRole('heading',{name:'空工作区'}).waitFor();
    await seed.getByRole('button',{name:'记录',exact:true}).click();
    await seed.getByPlaceholder('未命名节点').fill('并发原节点');
    await seed.getByRole('button',{name:'创建新记录',exact:true}).click();
    await seed.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
    await seed.getByRole('button',{name:'关闭编辑面板'}).click();
    await seed.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await seed.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();await seed.close();
    const firstTab=await context.newPage(),secondTab=await context.newPage();
    firstTab.setDefaultTimeout(7000);secondTab.setDefaultTimeout(7000);
    await firstTab.goto(conflictUrl);await firstTab.getByLabel('搜索知识对象').waitFor();
    await secondTab.goto(conflictUrl);await secondTab.getByLabel('搜索知识对象').waitFor();
    async function renameNode(target,name){
      await target.getByLabel('搜索知识对象').fill('并发原节点');
      await target.getByRole('button',{name:'并发原节点',exact:true}).click();
      await target.getByRole('button',{name:'记录',exact:true}).click();
      await target.getByRole('button',{name:'载入当前节点',exact:true}).click();
      await target.locator('#field-name').fill(name);
      await target.getByRole('button',{name:'更新当前记录',exact:true}).click();
      await target.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
      await target.getByRole('button',{name:'关闭编辑面板'}).click();
    }
    await renameNode(firstTab,'第一标签修改');
    await firstTab.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await firstTab.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
    await renameNode(secondTab,'第二标签修改');
    await secondTab.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await secondTab.getByRole('status').filter({hasText:'本地工作区已被其他标签页修改'}).waitFor();
    await secondTab.getByRole('button',{name:'项目文件',exact:true}).click();
    await secondTab.getByRole('button',{name:'创建项目副本',exact:true}).click();
    await secondTab.getByLabel('项目名称').fill('冲突中的副本');
    const conflictDownload=secondTab.waitForEvent('download');
    await secondTab.getByRole('button',{name:'下载新项目副本',exact:true}).click();
    const secondCopy=await codec.decodeProject(fs.readFileSync(await(await conflictDownload).path()));
    assert.ok(secondCopy.workspace.records.some(record=>record.fields.name==='第二标签修改'));
    assert.ok(!secondCopy.workspace.records.some(record=>record.fields.name==='第一标签修改'));
    await secondTab.getByRole('button',{name:'打开项目',exact:true}).click();
    const conflictChooser=secondTab.waitForEvent('filechooser');
    await secondTab.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'切换并打开'}).click();
    await(await conflictChooser).setFiles({name:'source.mlproj',mimeType:'application/zip',buffer:project});
    await secondTab.getByRole('alert').filter({hasText:'准备项目缓存'}).waitFor();
    assert.equal(secondTab.url(),conflictUrl);
    await secondTab.getByLabel('搜索知识对象').fill('第二标签修改');
    await secondTab.getByRole('button',{name:'第二标签修改',exact:true}).waitFor();
    const checkTab=await context.newPage();checkTab.setDefaultTimeout(7000);
    await checkTab.goto(conflictUrl);await checkTab.getByLabel('搜索知识对象').fill('第一标签修改');
    await checkTab.getByRole('button',{name:'第一标签修改',exact:true}).waitFor();
    assert.equal(await checkTab.getByRole('button',{name:'第二标签修改',exact:true}).count(),0);
    await checkTab.close();await firstTab.close();await secondTab.close();

    const preparing=await context.newPage(),blocker=await context.newPage();
    preparing.setDefaultTimeout(7000);blocker.setDefaultTimeout(7000);
    const prepareUrl=new URL('?workspace=project-prepare-race&renderer=2d',base).href;
    await preparing.goto(prepareUrl);await preparing.getByRole('heading',{name:'空工作区'}).waitFor();
    await preparing.getByRole('button',{name:'记录',exact:true}).click();
    await preparing.getByPlaceholder('未命名节点').fill('准备期间的节点');
    await preparing.getByRole('button',{name:'创建新记录',exact:true}).click();
    await preparing.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
    await preparing.getByRole('button',{name:'关闭编辑面板'}).click();
    await preparing.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await preparing.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
    await blocker.goto(prepareUrl);await blocker.getByLabel('搜索知识对象').waitFor();
    await blocker.evaluate(async()=>{
      const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('mailuo-v05-workspace',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
      const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces'),key='workspace:project-prepare-race';
      window.releaseWorkspaceLock=()=>{window.shouldReleaseWorkspaceLock=true;};
      await new Promise((resolve,reject)=>{
        let announced=false;
        const next=()=>{const request=store.get(key);request.onerror=()=>reject(request.error);request.onsuccess=()=>{
          if(!announced){announced=true;resolve();}
          if(window.shouldReleaseWorkspaceLock){const data=request.result;data.externalEvidence='other-tab';store.put(data,key);}
          else next();
        };};next();
      });
      tx.oncomplete=()=>db.close();
    });
    await preparing.getByRole('button',{name:'项目文件',exact:true}).click();
    await preparing.getByRole('button',{name:'打开项目',exact:true}).click();
    const prepareChooser=preparing.waitForEvent('filechooser');
    await preparing.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'切换并打开'}).click();
    await(await prepareChooser).setFiles({name:'source.mlproj',mimeType:'application/zip',buffer:project});
    await preparing.waitForFunction(()=>document.querySelector('main.canvas-frame')?.inert===true);
    assert.equal(await preparing.getByRole('button',{name:'记录',exact:true}).isDisabled(),true);
    await blocker.evaluate(()=>window.releaseWorkspaceLock());
    await preparing.getByRole('alert').filter({hasText:'准备项目缓存'}).waitFor();
    assert.equal(preparing.url(),prepareUrl);
    await preparing.getByLabel('搜索知识对象').fill('准备期间的节点');
    await preparing.getByRole('button',{name:'准备期间的节点',exact:true}).waitFor();
    const external=await blocker.evaluate(async()=>{
      const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('mailuo-v05-workspace',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
      try{return await new Promise((resolve,reject)=>{const req=db.transaction('workspaces').objectStore('workspaces').get('workspace:project-prepare-race');req.onsuccess=()=>resolve(req.result.externalEvidence);req.onerror=()=>reject(req.error);});}finally{db.close();}
    });
    assert.equal(external,'other-tab');
    await preparing.close();await blocker.close();
    const v3Page=await context.newPage();v3Page.setDefaultTimeout(7000);
    const v3Url=new URL('?workspace=v3-rejection-test&renderer=2d',base).href;
    await v3Page.goto(v3Url);await v3Page.getByRole('heading',{name:'空工作区'}).waitFor();
    await v3Page.getByRole('button',{name:'项目文件',exact:true}).click();
    await v3Page.getByRole('button',{name:'打开项目',exact:true}).click();
    const v3Chooser=v3Page.waitForEvent('filechooser');
    await v3Page.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'切换并打开'}).click();
    await(await v3Chooser).setFiles({name:'v3.mlproj',mimeType:'application/zip',buffer:v3Project});
    await v3Page.getByText('V3 项目',{exact:true}).waitFor();
    assert.notEqual(v3Page.url(),v3Url);assert.equal(await v3Page.getByRole('button',{name:'记录',exact:true}).isDisabled(),false);
    await v3Page.close();

    const v3Current=await context.newPage();v3Current.setDefaultTimeout(7000);
    await v3Current.goto(new URL('?workspace=v3-source-test&renderer=2d',base).href);
    await v3Current.getByRole('heading',{name:'空工作区'}).waitFor();
    const v3Start=v3Current.url();
    await v3Current.getByRole('button',{name:'导入类型或工作区'}).click();
    const v3Import=v3Current.waitForEvent('filechooser');
    await v3Current.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'保留草稿并继续'}).click();
    await(await v3Import).setFiles({name:'pending-v3.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(pendingV3))});
    await v3Current.getByRole('dialog',{name:'导入工作区副本'}).getByRole('button',{name:'导入副本'}).click();
    await v3Current.waitForURL(url=>url.href!==v3Start);
    await v3Current.getByLabel('搜索知识对象').waitFor();
    const preservedV3Url=v3Current.url();
    async function readV3Cache(){
      return v3Current.evaluate(async()=>{
        const key='workspace:'+new URL(location.href).searchParams.get('workspace');
        const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('mailuo-v05-workspace',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
        try{return await new Promise((resolve,reject)=>{const req=db.transaction('workspaces').objectStore('workspaces').get(key);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}finally{db.close();}
      });
    }
    const v3Before=await readV3Cache();
    assert.equal(v3Before.exchangeState.raw.formatVersion,'0.5.3');
    assert.deepEqual(v3Before.session.current.relations[0].mailuoRelationCompletion,pendingV3.relations[0].mailuoRelationCompletion);
    await open(v3Current,project);
    const preservedV3=await context.newPage();preservedV3.setDefaultTimeout(7000);
    await preservedV3.goto(preservedV3Url);await preservedV3.getByLabel('搜索知识对象').waitFor();
    const v3After=await preservedV3.evaluate(async()=>{
      const key='workspace:'+new URL(location.href).searchParams.get('workspace');
      const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('mailuo-v05-workspace',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
      try{return await new Promise((resolve,reject)=>{const req=db.transaction('workspaces').objectStore('workspaces').get(key);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}finally{db.close();}
    });
    assert.equal(v3After.exchangeState.raw.formatVersion,'0.5.3');
    assert.deepEqual(v3After.session.current.relations[0].mailuoRelationCompletion,pendingV3.relations[0].mailuoRelationCompletion);
    assert.deepEqual(v3After.exchangeState.raw.views,pendingV3.views);
    assert.deepEqual(v3After.exchangeState.raw.unknownRoot,pendingV3.unknownRoot);
    await v3Current.close();await preservedV3.close();
    console.log('PASS main app: isolated caches, snapshots, navigation guards, downloads, refresh, read-only and cross-tab conflict');
  }finally{await context.close();await browser.close();}
}
async function main(){
  const root=path.resolve(__dirname,'../..');
  const server=process.env.MAILUO_BASE_URL?undefined:spawn(process.execPath,
    [path.join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',port,'--strictPort'],
    {cwd:path.join(root,'apps/web-react'),stdio:'ignore',windowsHide:true});
  try{
    if(server){
      let ready=false;for(let i=0;i<100;i++){
        if(server.exitCode!==null)throw Error('Vite exited');
        if(await fetch(base).then(response=>response.ok).catch(()=>false)){ready=true;break;}
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      if(!ready)throw Error('Vite did not start');
    }
    await run();
  }finally{
    if(server&&server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
