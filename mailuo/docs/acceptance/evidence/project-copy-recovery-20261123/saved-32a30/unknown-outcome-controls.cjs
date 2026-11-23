'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const root=path.resolve(__dirname,'../mailuo/sw'),port=process.env.MAILUO_PROJECT_UI_TEST_PORT||'19796',origin='http://127.0.0.1:'+port;
const entry='/@fs/'+path.join(root,'tests/browser/project-file-controls-harness.tsx').replaceAll('\\','/');
async function main(){
  const codec=await import('../mailuo/sw/dist/project-files/src/index.js');
  const fixture=JSON.parse(await fs.readFile(path.join(root,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.unknownRoot={metadata:'保持原样'};
  fixture.contexts=[{format:'mailuo-research-context',formatVersion:'0.1',
    context:{id:'context:test',typeId:'research.context',label:'合成语境',focusRecordIds:['person:a'],activityRecordIds:[],claimIds:['claim:1'],
      sourceIds:['source:letter'],sectionIds:[],pathIds:[],anchorIds:[],viewIds:[],macroAnchorIds:['person:a','person:b'],
      status:'draft',author:'测试',version:1,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',revisionHistory:[]},
    sections:[],memberships:[],anchors:[],paths:[],views:[],
    claims:[{id:'claim:1',contextId:'context:test',subjectIds:['person:a'],activityIds:[],statement:'合成陈述',
      evidence:{sourceIds:['source:letter'],relationIds:['relation:letter']},reviewStatus:'inference',author:'测试',createdAt:'2026-01-01T00:00:00Z'}]}];
  fixture.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'合成正文'}]}];
  fixture.citations=[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1'},status:'unverified'}];
  const source=Buffer.from(JSON.stringify(fixture));
  const converted=await codec.decodeProject(await codec.convertWorkspaceToCurrentProject(source,{name:'合成研究',sourceName:'legacy.json'}));
  converted.manifest.defaultViewId='view:legacy';
  const project=Buffer.from(await codec.encodeProject(converted));
  const zip=await import('../mailuo/sw/dist/archive-engine/src/index.js'),entries=zip.decodeZipBytes(project);
  const v3Manifest=JSON.parse(new TextDecoder().decode(entries.get('manifest.json'))),v3Workspace=JSON.parse(new TextDecoder().decode(entries.get('workspace.json')));
  v3Workspace.formatVersion='0.5.4';
  const v3Bytes=new TextEncoder().encode(JSON.stringify(v3Workspace)),descriptor=v3Manifest.resources.find(item=>item.kind==='workspace');
  descriptor.size=v3Bytes.length;descriptor.sha256=createHash('sha256').update(v3Bytes).digest('hex');
  const v3Entries=new Map(entries);v3Entries.set('workspace.json',v3Bytes);v3Entries.set('manifest.json',new TextEncoder().encode(JSON.stringify(v3Manifest)));
  const v3=Buffer.from(zip.encodeZipBytes(v3Entries));
  const snapshot=await fs.readFile(path.join(root,'tests/runtime/fixtures/named-snapshot-gui.json'));
  const withSnapshot=await codec.decodeProject(project),snapshotManifest=structuredClone(withSnapshot.manifest),snapshotResources=new Map(withSnapshot.resources);
  snapshotManifest.resources.push({kind:'snapshot',path:'snapshots/named.json',size:snapshot.length,sha256:createHash('sha256').update(snapshot).digest('hex')});
  snapshotResources.set('snapshots/named.json',new Uint8Array(snapshot));
  const snapshotProject=Buffer.from(await codec.encodeProject({manifest:snapshotManifest,resources:snapshotResources},{verifySnapshot:async bytes=>assert.deepEqual(Buffer.from(bytes),snapshot)}));
  const server=spawn(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',port,'--strictPort'],
    {cwd:path.join(root,'apps/web-react'),stdio:'ignore',windowsHide:true});
  let browser;
  async function pageWithPicker(enabled){
    const context=await browser.newContext({acceptDownloads:true}),page=await context.newPage();
    page.on('pageerror',error=>console.error('Browser error:',error.message));
    await page.addInitScript(({enabled,bytes})=>{
      Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:enabled?async()=>[window.testProjectHandle]:undefined});
      window.prepareHandle=async()=>{
        const root=await navigator.storage.getDirectory();window.testProjectHandle=await root.getFileHandle('project-controls.mlproj',{create:true});
        const stream=await window.testProjectHandle.createWritable();await stream.write(Uint8Array.from(bytes));await stream.close();
      };
    },{enabled,bytes:Array.from(project)});
    await page.route('**/__project-controls__',route=>route.fulfill({status:200,contentType:'text/html',body:`<!doctype html><div id="root"></div><script type="module" src="${entry}"></script>`}));
    await page.goto(origin+'/__project-controls__');
    await page.getByRole('button',{name:'打开项目',exact:true}).waitFor();
    return {context,page};
  }
  try{
    let ready=false;for(let i=0;i<100;i++){
      if(server.exitCode!==null)throw Error('Vite exited');
      if(await fetch(origin).then(r=>r.ok).catch(()=>false)){ready=true;break;}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    if(!ready)throw Error('Vite did not start');
    browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
    const fallback=await pageWithPicker(false),page=fallback.page;
    await page.getByRole('button',{name:'打开项目',exact:true}).click();
    await page.locator('input[type=file]').setInputFiles({name:'合成.mlproj',mimeType:'application/zip',buffer:project});
    await page.getByText('合成研究',{exact:true}).waitFor();
    assert.equal(await page.getByLabel('当前对象').textContent(),'甲');
    assert.equal(await page.getByLabel('当前视图').textContent(),'view:legacy');
    assert.equal(await page.getByRole('button',{name:'保存项目',exact:true}).isDisabled(),true);
    await page.getByText(/无法直接写回原文件/).waitFor();
    await page.getByRole('button',{name:'修改对象名称'}).click();
    await page.getByText('有未保存修改',{exact:true}).waitFor();
    if(process.env.MAILUO_PROJECT_UI_EVIDENCE){
      await fs.mkdir(process.env.MAILUO_PROJECT_UI_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_PROJECT_UI_EVIDENCE,'fallback-dirty.png')});
      await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(process.env.MAILUO_PROJECT_UI_EVIDENCE,'fallback-mobile.png')});
      await page.setViewportSize({width:1280,height:720});
    }
    assert.equal(await page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;}),true);
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name:'下载项目副本',exact:true}).click();
    const file=await download,downloaded=await fs.readFile(await file.path());
    const decoded=await codec.decodeProject(downloaded);
    assert.equal(decoded.workspace.records[0].fields.name,'页面修改');
    assert.deepEqual(decoded.workspace.relations,fixture.relations);assert.deepEqual(decoded.workspace.unknownRoot,fixture.unknownRoot);
    assert.deepEqual(decoded.workspace.contexts,fixture.contexts);assert.deepEqual(decoded.workspace.sourceVersions,fixture.sourceVersions);
    assert.deepEqual(decoded.workspace.citations,fixture.citations);
    assert.deepEqual(Buffer.from(decoded.resources.get('original/input')),source);
    await page.getByText('有未保存修改',{exact:true}).waitFor();
    await page.getByRole('button',{name:'打开项目',exact:true}).click();
    await page.getByText(/当前项目有未保存修改/).waitFor();
    assert.equal(await page.getByRole('button',{name:'取消',exact:true}).evaluate(element=>document.activeElement===element),true);
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog',{name:'未保存的修改'}).count(),0);
    assert.equal(await page.getByLabel('当前对象').textContent(),'页面修改');
    await page.getByRole('button',{name:'打开项目',exact:true}).click();
    await page.getByRole('button',{name:'切换并打开',exact:true}).click();
    await page.locator('input[type=file]').setInputFiles({name:'future.mlproj',mimeType:'application/zip',buffer:v3});
    await page.getByRole('alert').filter({hasText:'无法打开项目'}).waitFor();
    assert.equal(await page.getByLabel('当前对象').textContent(),'页面修改');
    await page.getByText('有未保存修改',{exact:true}).waitFor();
    await fallback.context.close();

    const readonly=await pageWithPicker(false),view=readonly.page;
    await view.getByRole('button',{name:'打开项目',exact:true}).click();
    await view.locator('input[type=file]').setInputFiles({name:'snapshot.mlproj',mimeType:'application/zip',buffer:snapshotProject});
    await view.getByText(/只读：项目中的命名快照尚未验证/).waitFor();
    assert.equal(await view.getByRole('button',{name:'修改对象名称'}).isDisabled(),true);
    assert.equal(await view.getByRole('button',{name:'保存项目',exact:true}).isDisabled(),true);
    const originalDownload=view.waitForEvent('download');await view.getByRole('button',{name:'下载项目副本',exact:true}).click();
    assert.deepEqual(await fs.readFile(await (await originalDownload).path()),snapshotProject);
    await readonly.context.close();

    const denied=await pageWithPicker(true),deniedPage=denied.page;
    await deniedPage.evaluate(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>{throw new DOMException('denied','NotAllowedError');}}));
    await deniedPage.getByRole('button',{name:'打开项目',exact:true}).click();
    await deniedPage.getByRole('alert').filter({hasText:'无法使用系统文件选择器'}).waitFor();
    await deniedPage.getByRole('button',{name:'选择项目文件',exact:true}).click();
    await deniedPage.locator('input[type=file]').setInputFiles({name:'fallback.mlproj',mimeType:'application/zip',buffer:project});
    await deniedPage.getByText('合成研究',{exact:true}).waitFor();
    assert.equal(await deniedPage.getByRole('button',{name:'保存项目',exact:true}).isDisabled(),true);
    await denied.context.close();

    const picked=await pageWithPicker(true),active=picked.page;
    await active.evaluate(()=>window.prepareHandle());
    await active.getByRole('button',{name:'打开项目',exact:true}).click();
    await active.getByText('合成研究',{exact:true}).waitFor();
    await active.getByText(/最后一次检查后仍可能覆盖这些修改/).waitFor();
    assert.equal(await active.getByRole('button',{name:'保存项目',exact:true}).isEnabled(),true);
    await active.getByRole('button',{name:'修改对象名称'}).click();
    await active.getByText('有未保存修改',{exact:true}).waitFor();
    await active.getByRole('button',{name:'保存项目',exact:true}).click();
    await active.getByText(/已保存项目/).waitFor();
    assert.equal(await active.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;}),false);
    const fileBytes=Buffer.from(await active.evaluate(async()=>Array.from(new Uint8Array(await (await window.testProjectHandle.getFile()).arrayBuffer()))));
    assert.equal((await codec.decodeProject(fileBytes)).workspace.records[0].fields.name,'页面修改');
    const backupDownload=active.waitForEvent('download');
    await active.getByRole('button',{name:'下载最近保留的备份',exact:true}).click();
    assert.deepEqual(await fs.readFile(await (await backupDownload).path()),project);
    await active.getByRole('button',{name:'修改对象名称'}).click();
    await active.getByText('有未保存修改',{exact:true}).waitFor();
    await active.evaluate(async bytes=>{const stream=await window.testProjectHandle.createWritable();await stream.write(Uint8Array.from(bytes));await stream.close();},Array.from(project));
    await active.getByRole('button',{name:'保存项目',exact:true}).click();
    await active.getByText(/源文件已被其他程序修改/).waitFor();
    if(process.env.MAILUO_PROJECT_UI_EVIDENCE)await active.screenshot({path:path.join(process.env.MAILUO_PROJECT_UI_EVIDENCE,'save-conflict.png')});
    assert.equal(await active.getByLabel('当前对象').textContent(),'再次修改');
    assert.deepEqual(Buffer.from(await active.evaluate(async()=>Array.from(new Uint8Array(await (await window.testProjectHandle.getFile()).arrayBuffer())))),project);
    const recovered=await active.evaluate(async module=>{
      const p=await import(module),db=await p.openProjectDraftDatabase();
      try{
        const saved=await p.loadProjectDraft(db,window.projectSessionId,{validate:async bytes=>{await p.decodeProject(bytes);}});
        return {dirty:saved.session.read().dirty,name:(await p.decodeProject(saved.session.read().bytes)).workspace.records[0].fields.name};
      }finally{db.close();}
    },'/@fs/'+path.join(root,'packages/project-files/src/index.ts').replaceAll('\\','/'));
    assert.deepEqual(recovered,{dirty:true,name:'再次修改'});
    assert.equal(await active.getByRole('button',{name:'下载最近保留的备份',exact:true}).isVisible(),true);
    await picked.context.close();
    const uncertain=await pageWithPicker(true),uncertainPage=uncertain.page;
    await uncertainPage.evaluate(async()=>{
      await window.prepareHandle();const original=window.testProjectHandle;
      const wrapped={getFile:()=>original.getFile(),createWritable:async options=>{
        const writer=await original.createWritable(options);
        return {write:bytes=>writer.write(bytes),close:async()=>{await writer.close();throw Error('确认结果丢失');},abort:()=>writer.abort()};
      }};
      Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>[wrapped]});
    });
    await uncertainPage.getByRole('button',{name:'打开项目',exact:true}).click();
    await uncertainPage.getByText('合成研究',{exact:true}).waitFor();
    await uncertainPage.getByRole('button',{name:'修改对象名称'}).click();
    await uncertainPage.getByRole('button',{name:'保存项目',exact:true}).click();
    await uncertainPage.getByRole('alert').filter({hasText:'保存结果尚不确定'}).waitFor();
    await uncertainPage.getByText('有未保存修改',{exact:true}).waitFor();
    const uncertainFile=Buffer.from(await uncertainPage.evaluate(async()=>Array.from(new Uint8Array(await (await window.testProjectHandle.getFile()).arrayBuffer()))));
    assert.equal((await codec.decodeProject(uncertainFile)).workspace.records[0].fields.name,'页面修改');
    const digest=createHash('sha256').update(uncertainFile).digest('hex');
    const records=await uncertainPage.evaluate(async()=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});try{return await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readonly'),s=tx.objectStore('workspaces'),k=s.getAllKeys(),v=s.getAll();tx.oncomplete=()=>resolve(k.result.map((key,i)=>[key,v.result[i]]));tx.onabort=()=>reject(tx.error)})}finally{db.close()}});
    const matches=records.filter(([key])=>typeof key==='string'&&key.startsWith('project-prepared-output:v1:')&&key.endsWith(':'+digest));assert.equal(matches.length,1);assert.equal(matches[0][1].outputSha256,digest);
    assert.equal(await uncertainPage.getByRole('status').filter({hasText:'已保存项目'}).count(),0);console.log('PASS unknown outcome retains dirty state and reports uncertainty despite prepared record; output sha256='+digest);

    const uncertainBackup=uncertainPage.waitForEvent('download');
    await uncertainPage.getByRole('button',{name:'下载最近保留的备份',exact:true}).click();
    assert.deepEqual(await fs.readFile(await (await uncertainBackup).path()),project);
    await uncertain.context.close();
    const changing=await pageWithPicker(true),changingPage=changing.page;
    await changingPage.evaluate(()=>window.prepareHandle());
    await changingPage.getByRole('button',{name:'打开项目',exact:true}).click();
    await changingPage.getByText('合成研究',{exact:true}).waitFor();
    await changingPage.evaluate(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:()=>new Promise(resolve=>{
      window.finishPicker=()=>resolve([window.testProjectHandle]);
    })}));
    await changingPage.getByRole('button',{name:'打开项目',exact:true}).click();
    await changingPage.waitForFunction(()=>typeof window.finishPicker==='function');
    await changingPage.getByRole('button',{name:'修改对象名称'}).click();
    await changingPage.evaluate(()=>window.finishPicker());
    await changingPage.getByRole('alert').filter({hasText:'选择文件时发生变化'}).waitFor({timeout:5000});
    assert.equal(await changingPage.getByLabel('当前对象').textContent(),'页面修改');
    await changingPage.getByText('有未保存修改',{exact:true}).waitFor();
    await changing.context.close();
    const changingFallback=await pageWithPicker(false),fallbackPage=changingFallback.page;
    await fallbackPage.getByRole('button',{name:'打开项目',exact:true}).click();
    await fallbackPage.locator('input[type=file]').setInputFiles({name:'one.mlproj',mimeType:'application/zip',buffer:project});
    await fallbackPage.getByText('合成研究',{exact:true}).waitFor();
    await fallbackPage.getByRole('button',{name:'打开项目',exact:true}).click();
    await fallbackPage.getByRole('button',{name:'修改对象名称'}).click();
    await fallbackPage.locator('input[type=file]').setInputFiles({name:'two.mlproj',mimeType:'application/zip',buffer:project});
    await fallbackPage.getByRole('alert').filter({hasText:'选择文件时发生变化'}).waitFor();
    assert.equal(await fallbackPage.getByLabel('当前对象').textContent(),'页面修改');
    await changingFallback.context.close();
    const concurrent=await pageWithPicker(true),slow=concurrent.page;
    await slow.evaluate(async()=>{
      await window.prepareHandle();const original=window.testProjectHandle;
      const wrapped={getFile:()=>original.getFile(),createWritable:async options=>{
        const writer=await original.createWritable(options);
        return {write:async bytes=>{await writer.write(bytes);window.writeStarted=true;await new Promise(resolve=>{window.releaseWrite=resolve;});},
          close:()=>writer.close(),abort:()=>writer.abort()};
      }};
      Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>[wrapped]});
    });
    await slow.getByRole('button',{name:'打开项目',exact:true}).click();
    await slow.getByText('合成研究',{exact:true}).waitFor();
    await slow.getByRole('button',{name:'修改对象名称'}).click();
    await slow.getByRole('button',{name:'保存项目',exact:true}).click();
    await slow.waitForFunction(()=>window.writeStarted===true);
    await slow.getByRole('button',{name:'修改对象名称'}).click();
    await slow.evaluate(()=>window.releaseWrite());
    await slow.getByText('已保存先前版本，当前修改尚未保存。',{exact:true}).waitFor();
    assert.equal(await slow.getByLabel('当前对象').textContent(),'再次修改');
    assert.equal(await slow.evaluate(()=>window.projectDirty),true);
    const savedEarlier=Buffer.from(await slow.evaluate(async()=>Array.from(new Uint8Array(await (await window.testProjectHandle.getFile()).arrayBuffer()))));
    assert.equal((await codec.decodeProject(savedEarlier)).workspace.records[0].fields.name,'页面修改');
    await concurrent.context.close();
    console.log('PASS project controls: fallback, unsupported version, snapshots, downloads, OPFS save, conflict, draft and selection/save races');
  }finally{
    await browser?.close();if(server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

