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
const options={viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true};
async function capture(page){return page.evaluate(async()=>{
  const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');
  const pair=await h.readWorkspaceHistoryCache(key);
  return {key,pair,raw:await w.materializeWorkspace(w.workspaceFromLocalSession(pair.workspace))};
});}
async function screenshot(page,name){if(evidence){fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,name)});}}
async function open(page,file){
  await page.goto(new URL('?renderer=2d',base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
  await button(page,'项目文件').click();const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
  const dialog=page.getByRole('dialog',{name:'未保存的修改'});if(await dialog.isVisible())await button(dialog,'切换并打开').click();
  await (await chooser).setFiles(file);await page.getByText('修改副本测试',{exact:true}).waitFor();
}
async function rename(page,from,to){
  await page.getByLabel('搜索知识对象').fill(from);await button(page,from).click();
  await button(page,'记录').click();await button(page,'载入当前节点').click();
  await page.locator('#field-name').fill(to);await button(page,'更新当前记录').click();
  await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();await button(page,'关闭编辑面板').click();
}
async function downloaded(page,name){
  const pending=page.waitForEvent('download',{timeout:15000}).then(value=>({value}),()=>({timeout:true}));
  await button(page,name).click();
  const error=page.locator('.project-file-controls').getByRole('alert');
  const failure=error.waitFor({timeout:15000}).then(async()=>({error:await error.innerText()}),()=>({timeout:true}));
  const result=await Promise.race([pending,failure]);
  if(result.error)throw Error(`download rejected: ${result.error}`);
  if(!result.value)throw Error('download did not start');
  return fs.readFileSync(await result.value.path());
}
async function main(){
  const codec=await import('../../dist/project-files/src/index.js');
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.formatVersion='0.5.2';fixture.exchange={format:'mailuo-exchange',version:1};
  delete fixture.schema.relationTypes[0].roles.author;
  fixture.schema.relationTypes[0].roles.recipient={min:1,max:1};
  delete fixture.relations[0].roles.author;
  fixture.relations.push({...structuredClone(fixture.relations[0]),id:'relation:letter:people'});
  fixture.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  fixture.relations.push({id:'relation:other',typeId:'fixture.correspondence',schemaVersion:1,
    roles:{sender:['person:a'],recipient:['person:c']},fields:{alias:'保留关系',source_id:'source:letter'}});
  const config=fixture.views[0].authoredDisplay;
  for(const display of config.relationDisplays)display.branches=display.branches.filter(branch=>branch.role!=='author');
  config.relationDisplays.find(display=>display.layerId==='layer:people').relationId='relation:letter:people';
  config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:210,y:20}});
  config.relationDisplays.push({id:'display:other:letters',relationId:'relation:other',layerId:'layer:letters',branches:[
    {id:'other-sender',role:'sender',participantId:'person:a',nodeDisplayId:'node:a:letters'},
    {id:'other-recipient',role:'recipient',participantId:'person:c',nodeDisplayId:'node:c:letters'}]});
  fixture.citations=[{id:'cite:direct',target:{kind:'record',id:'person:b'},locator:{sourceId:'source:letter',page:'34'}},
    {id:'cite:retained',target:{kind:'relation',id:'relation:other'},locator:{sourceId:'source:letter',page:'12'}}];
  const workspaceInput=Buffer.from(JSON.stringify(fixture));
  const project=await codec.decodeProject(await codec.convertWorkspaceToCurrentProject(workspaceInput,{name:'修改副本测试',sourceName:'原始输入.json'}));
  const attachment=Buffer.from([0,255,8,42,128]),extension=Buffer.from('保留扩展\u0000');
  for(const [kind,resourcePath,bytes] of [['attachment','attachments/letter.bin',attachment],['vendor-resource','extensions/opaque.bin',extension]]){
    project.manifest.resources.push({kind,path:resourcePath,size:bytes.length,sha256:hash(bytes),extra:{keep:true}});
    project.resources.set(resourcePath,new Uint8Array(bytes));
  }
  const original=Buffer.from(await codec.encodeProject(project));
  const wrong=await codec.decodeProject(original),wrongBytes=Buffer.from('同项目但不同附件');
  const descriptor=wrong.manifest.resources.find(item=>item.path==='attachments/letter.bin');
  descriptor.size=wrongBytes.length;descriptor.sha256=hash(wrongBytes);wrong.resources.set(descriptor.path,new Uint8Array(wrongBytes));
  const otherProject=Buffer.from(await codec.encodeProject(wrong));assert.equal(wrong.manifest.projectId,project.manifest.projectId);
  if(evidence)fs.mkdirSync(evidence,{recursive:true});
  const dir=fs.mkdtempSync(path.join(evidence||os.tmpdir(),'edited-copy-source-'));
  const source=path.join(dir,'原项目.mlproj'),wrongFile=path.join(dir,'错误同ID.mlproj'),importFile=path.join(dir,'导入工作区.json');
  fs.writeFileSync(source,original,{flag:'wx'});fs.writeFileSync(wrongFile,otherProject,{flag:'wx'});
  const importBytes=Buffer.from(JSON.stringify(project.workspace));fs.writeFileSync(importFile,importBytes,{flag:'wx'});
  const originalHash=hash(original);console.log(`original project sha256=${originalHash}`);
  const checkOriginal=()=>assert.equal(hash(fs.readFileSync(source)),originalHash,'original project bytes must remain unchanged');
  function verifyResources(decoded){
    assert.deepEqual(decoded.manifest.resources.filter(item=>item.kind!=='workspace'),project.manifest.resources.filter(item=>item.kind!=='workspace'));
    for(const resource of project.manifest.resources.filter(item=>item.kind!=='workspace'))
      assert.deepEqual(Buffer.from(decoded.resources.get(resource.path)),Buffer.from(project.resources.get(resource.path)),resource.path);
  }
  function verifyDeleted(raw){
    assert.equal(raw.records.find(r=>r.id==='person:a').fields.name,'甲修订');
    assert.deepEqual(raw.records.map(r=>r.id),['person:a','person:c']);
    assert.deepEqual(raw.records.find(r=>r.id==='person:c'),project.workspace.records.find(r=>r.id==='person:c'));
    assert.deepEqual(raw.relations.map(r=>r.id),['relation:other']);
    assert.deepEqual(raw.relations[0],project.workspace.relations.find(r=>r.id==='relation:other'));
    assert.deepEqual(raw.citations,[project.workspace.citations.find(c=>c.id==='cite:retained')]);
    assert.deepEqual(raw.sources,project.workspace.sources);
    assert.deepEqual(raw.views[0].authoredDisplay.layers,project.workspace.views[0].authoredDisplay.layers);
    assert.equal(raw.views[0].authoredDisplay.nodeDisplays.some(n=>n.entityId==='person:b'),false);
    assert.deepEqual(raw.views[0].authoredDisplay.relationDisplays.map(d=>d.relationId),['relation:other']);
  }
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext(options);await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  const page=await context.newPage();page.setDefaultTimeout(12000);
  try{
    await open(page,source);await rename(page,'甲','甲修订');
    await button(page,'项目文件').click();
    const renamedBytes=await downloaded(page,'下载项目副本');
    const renamed=await codec.decodeProject(renamedBytes);assert.equal(renamed.workspace.records.find(r=>r.id==='person:a').fields.name,'甲修订');
    assert.deepEqual(renamed.workspace.relations.map(r=>r.id),['relation:letter','relation:letter:people','relation:other']);
    assert.deepEqual(renamed.workspace.views[0].authoredDisplay.relationDisplays.map(d=>[d.layerId,d.relationId]),[
      ['layer:letters','relation:letter'],['layer:people','relation:letter:people'],['layer:letters','relation:other']]);
    verifyResources(renamed);checkOriginal();console.log('PASS opened project: edited node and original resources downloaded');
    await button(page,'项目文件').click();
    await page.getByLabel('搜索知识对象').fill('乙');await button(page,'乙').click();
    const actions=page.getByRole('region',{name:'选中节点操作'});if(!await button(actions,'删除共享记录').isVisible())await page.getByRole('button',{name:/^共享记录 · \d+ 处$/}).click();await button(actions,'删除共享记录').click();
    await button(page.getByRole('region',{name:'删除确认'}),'确认删除').click();
    await page.getByRole('status').filter({hasText:'已删除「乙」'}).waitFor();
    await button(page,'项目文件').click();const removedBytes=await downloaded(page,'下载项目副本');
    const removed=await codec.decodeProject(removedBytes);verifyDeleted(removed.workspace);verifyResources(removed);checkOriginal();
    const newContext=await browser.newContext(options);await newContext.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    try{const reopened=await newContext.newPage();reopened.setDefaultTimeout(12000);await open(reopened,{name:'副本.mlproj',mimeType:'application/zip',buffer:removedBytes});
      const data=await capture(reopened);verifyDeleted(data.raw);await screenshot(reopened,'reopened-deletion.png');}finally{await newContext.close();}
    await button(page,'项目文件').click();await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    await button(page,'项目文件').click();const undo=await codec.decodeProject(await downloaded(page,'下载项目副本'));
    assert.deepEqual(undo.workspace.records.map(r=>r.id),['person:a','person:b','person:c']);
    assert.deepEqual(undo.workspace.relations.map(r=>r.id),['relation:letter','relation:letter:people','relation:other']);
    assert.deepEqual(undo.workspace.relations,project.workspace.relations);
    assert.deepEqual(undo.workspace.views,project.workspace.views);
    assert.deepEqual(undo.workspace.citations,project.workspace.citations);verifyResources(undo);
    await button(page,'项目文件').click();await button(page,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    await page.reload();await button(page,'项目文件').click();
    await button(page,'使用原项目恢复副本').waitFor();
    const beforeWrong=await capture(page);
    let unexpected=false;page.on('download',()=>{unexpected=true;});
    let chooser=page.waitForEvent('filechooser');await button(page,'使用原项目恢复副本').click();await (await chooser).setFiles(wrongFile);
    await page.getByRole('alert').filter({hasText:/摘要不匹配/}).waitFor();
    assert.equal(unexpected,false,'wrong project must not download');const beforeCorrect=await capture(page);assert.deepEqual(beforeCorrect,beforeWrong);
    chooser=page.waitForEvent('filechooser');await button(page,'使用原项目恢复副本').click();
    const recovery=page.waitForEvent('download');await (await chooser).setFiles(source);
    const restored=await codec.decodeProject(fs.readFileSync(await (await recovery).path()));
    verifyDeleted(restored.workspace);verifyResources(restored);assert.deepEqual((await capture(page)).raw,beforeCorrect.raw);checkOriginal();
    console.log('PASS deletion, undo/redo, new context, wrong same-ID source and refresh recovery');

    const imported=await context.newPage();imported.setDefaultTimeout(12000);await imported.goto(base);
    chooser=imported.waitForEvent('filechooser');await button(imported,'导入工作区').click();await (await chooser).setFiles(importFile);
    await button(imported.getByRole('dialog',{name:'导入工作区副本'}),'导入副本').click();
    await imported.waitForURL(url=>url.searchParams.has('workspace'));await imported.getByRole('group',{name:'当前视图图层'}).waitFor();
    const importedBefore=(await capture(imported)).raw;await rename(imported,'甲','导入后修改');await button(imported,'项目文件').click();
    const importedCopy=await codec.decodeProject(await downloaded(imported,'下载导入项目副本'));
    assert.equal(importedCopy.workspace.records.find(r=>r.id==='person:a').fields.name,'导入后修改');
    for(const key of ['relations','sources','views','citations'])assert.deepEqual(importedCopy.workspace[key],importedBefore[key]);
    assert.deepEqual(importedCopy.workspace.records.filter(r=>r.id!=='person:a'),importedBefore.records.filter(r=>r.id!=='person:a'));
    assert.deepEqual(Buffer.from(importedCopy.resources.get('original/input')),importBytes);assert.deepEqual(fs.readFileSync(importFile),importBytes);
    console.log('PASS imported workspace edit and original input preserved');

    const first=await context.newPage();first.setDefaultTimeout(12000);await open(first,source);
    const second=await context.newPage();second.setDefaultTimeout(12000);await second.goto(first.url());
    await second.getByRole('group',{name:'当前视图图层'}).waitFor();await rename(second,'甲','另页修改');
    const latest=await capture(second);
    if(!await button(first,'下载项目副本').isVisible())await button(first,'项目文件').click();
    let staleDownload=false;first.on('download',()=>{staleDownload=true;});await button(first,'下载项目副本').click();
    await first.getByRole('alert').filter({hasText:/变化|其他标签页|修改/}).waitFor();
    assert.equal(staleDownload,false);assert.deepEqual(await capture(second),latest);checkOriginal();
    console.log('PASS another tab change rejects stale download and preserves newer cache');

    const missingContext=await browser.newContext(options);await missingContext.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    try{const missing=await missingContext.newPage();missing.setDefaultTimeout(12000);await open(missing,source);await rename(missing,'甲','来源缺失修改');
      const saved=await capture(missing);
      await missing.evaluate(async key=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
        try{await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').delete('project-cache-source:v1:'+key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}},saved.key);
      let produced=false;missing.on('download',()=>{produced=true;});await button(missing,'项目文件').click();await button(missing,'下载项目副本').click();
      await missing.getByRole('alert').filter({hasText:/来源|缓存/}).waitFor();assert.equal(produced,false);
      assert.deepEqual((await capture(missing)).raw,saved.raw);checkOriginal();await screenshot(missing,'missing-source.png');
    }finally{await missingContext.close();}
    assert.equal(unexpected,true,'correct recovery must produce one download');
    console.log('PASS missing source rejects download without changing workspace or input');
  }catch(error){await screenshot(page,'failure.png');if(evidence)fs.writeFileSync(path.join(evidence,'failure.txt'),String(error)+'\n',{flag:'wx'});throw error;}
  finally{await context.close();await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
