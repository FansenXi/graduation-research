'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
let dir=process.env.MAILUO_BROWSER_EVIDENCE,input=process.env.MAILUO_STYLE_INPUT;
if(!dir)dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'mailuo-style-move-'));
const fixture={"format":"mailuo-workspace","formatVersion":"0.5.3","id":"qa:atomic-style-move","exchange":{"format":"mailuo-exchange","version":1},"schema":{"recordTypes":[{"id":"qa.person","version":1,"label":"人物","fields":[{"id":"name","label":"名称","dataType":"string","required":true}]}],"relationTypes":[{"id":"qa.letter","version":1,"label":"通信","roles":{"sender":{"min":1,"max":1},"recipient":{"min":1,"max":1},"author":{"min":1,"max":1}},"fields":[{"id":"alias","label":"别名","dataType":"string"},{"id":"description","label":"描述","dataType":"string"}]}]},"records":[{"id":"person:a","typeId":"qa.person","schemaVersion":1,"fields":{"name":"甲"}},{"id":"person:b","typeId":"qa.person","schemaVersion":1,"fields":{"name":"乙"}},{"id":"person:c","typeId":"qa.person","schemaVersion":1,"fields":{"name":"丙"}}],"relations":[{"id":"relation:letter","typeId":"qa.letter","schemaVersion":1,"roles":{"sender":["person:a"],"recipient":["person:b"],"author":["person:a"]},"fields":{"alias":"合成通信","description":"最初描述"}}],"sources":[{"id":"source:letter","title":"合成手稿"}],"sourceVersions":[{"sourceId":"source:letter","versionId":"version:one","label":"校订版","pages":[{"pageId":"page:7","text":"甲乙来信记载于此"}]}],"citations":[{"id":"citation:letter","target":{"kind":"relation","id":"relation:letter"},"locator":{"sourceId":"source:letter","versionId":"version:one","pageId":"page:7","range":{"start":0,"end":4},"excerpt":"甲乙来信"},"status":"verified"}],"views":[{"id":"view:layers","label":"合成视图","positions":{},"authoredDisplay":{"format":"mailuo-authored-display","version":1,"layers":[{"id":"layer:first","name":"第一层","visible":true,"mailuoLayerDepth":{"format":"mailuo-authored-layer-depth","version":1,"depth":0}},{"id":"layer:second","name":"第二层","visible":true,"mailuoLayerDepth":{"format":"mailuo-authored-layer-depth","version":1,"depth":-8}}],"nodeDisplays":[{"id":"node:a:first","entityId":"person:a","layerId":"layer:first","position":{"x":0,"y":0}},{"id":"node:b:first","entityId":"person:b","layerId":"layer:first","position":{"x":240,"y":0},"fixed":true},{"id":"node:a:second","entityId":"person:a","layerId":"layer:second","position":{"x":0,"y":160},"fixed":true},{"id":"node:c:second","entityId":"person:c","layerId":"layer:second","position":{"x":480,"y":160},"fixed":true},{"id":"node:b:second","entityId":"person:b","layerId":"layer:second","position":{"x":240,"y":160},"fixed":true}],"relationDisplays":[{"id":"display:letter:first","relationId":"relation:letter","layerId":"layer:first","branches":[{"id":"sender","role":"sender","participantId":"person:a","nodeDisplayId":"node:a:first"},{"id":"recipient","role":"recipient","participantId":"person:b","nodeDisplayId":"node:b:first"},{"id":"author","role":"author","participantId":"person:a","nodeDisplayId":"node:a:first"}]}],"transitions":[{"id":"transition:a","upperNodeDisplayId":"node:a:first","lowerNodeDisplayId":"node:a:second"}]},"authoredStyles":{"format":"mailuo-authored-styles","version":1,"node":{"defaults":{"fill":"#111111"},"layers":[{"layerId":"layer:second","style":{"fill":"#00aa00"}}],"rules":[],"displays":[{"nodeDisplayId":"node:a:first","style":{"shape":"square","stroke":"#abcdef"}},{"nodeDisplayId":"node:a:second","style":{"shape":"diamond","fill":"#246810"}},{"nodeDisplayId":"node:c:second","style":{"shape":"circle"}}]},"edge":{"defaults":{"color":"#111111","widthPx":1},"layers":[{"layerId":"layer:second","style":{"widthPx":8}}],"rules":[],"displays":[{"displayId":"display:letter:first","style":{"color":"#123456"},"branches":[{"branchId":"sender","style":{"line":"dashed"}}]}]}}}]};
async function prepareInput(){if(input)return;const codec=await import('../../dist/project-files/src/index.js'),raw=Buffer.from(JSON.stringify(fixture,null,2)),sha=x=>crypto.createHash('sha256').update(x).digest('hex');const manifest={format:'mailuo-project',formatVersion:1,projectId:fixture.id,name:'样式移层历史测试',resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:sha(raw)}]};const bytes=Buffer.from(await codec.encodeProject({manifest,resources:new Map([['workspace.json',raw]])}));assert.deepEqual((await codec.decodeProject(bytes)).workspace,fixture);input=path.join(dir,'input.mlproj');fs.writeFileSync(input,bytes,{flag:'wx'});fs.writeFileSync(path.join(dir,'input-workspace.json'),raw,{flag:'wx'});console.log('input sha256',sha(bytes),'workspace sha256',sha(raw));}
const baseline=process.env.STYLE_BASELINE==='1',btn=(p,n)=>p.getByRole('button',{name:n,exact:true});
async function capture(p,n){const v=await p.evaluate(async()=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache('workspace:'+new URL(location.href).searchParams.get('workspace'));return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace)),history:x.history??null};});fs.writeFileSync(path.join(dir,n+'.json'),JSON.stringify(v,null,2),{flag:'wx'});await p.screenshot({path:path.join(dir,n+'.png')});console.log('CAPTURE',n,crypto.createHash('sha256').update(JSON.stringify(v.workspace)).digest('hex'));return v;}
async function ready(p){await p.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await p.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot()?.animating);}
async function open(p){await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();await btn(p,'项目文件').click();const c=p.waitForEvent('filechooser');await btn(p,'打开项目').click();const warn=p.getByRole('dialog',{name:'未保存的修改'});if(await warn.isVisible())await btn(warn,'切换并打开').click();await(await c).setFiles(input);await p.getByText('样式移层历史测试',{exact:true}).waitFor();await btn(p,'项目文件').click();await ready(p);const l=p.getByRole('group',{name:'当前视图图层'});await btn(l,'隐藏「第二层」').click();await btn(l,'选择「第一层」').click();await btn(p,'总体').click();await ready(p);}
async function pick(p,id,control=false){const rid=JSON.stringify(['node-display','view:layers',id]);await p.waitForFunction(r=>window.__spatialDebug?.diagnose()?.nodes.some(n=>n.renderId===r&&n.screen.inFront&&n.frame?.weight>.99),rid);const pt=await p.evaluate(r=>window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===r).screen,rid),box=await p.locator('.spatial-canvas-host canvas').first().boundingBox();if(control)await p.keyboard.down('Control');await p.mouse.click(box.x+pt.x,box.y+pt.y);if(control)await p.keyboard.up('Control');}
async function rename(p,from,to){await p.getByLabel('搜索知识对象').fill(from);await btn(p,from).click();await btn(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();await p.locator('#field-name').fill(to);await btn(p,'更新当前记录').click();
  await p.waitForFunction(async name=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache('workspace:'+new URL(location.href).searchParams.get('workspace'));return (await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace))).records.some(record=>record.id==='person:a'&&record.fields.name===name);},to);
  await btn(p,'关闭编辑面板').click();await p.getByRole('complementary',{name:'研究编辑器'}).waitFor({state:'hidden'});await ready(p);}
async function waitState(p,v){await p.waitForFunction(async expected=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache('workspace:'+new URL(location.href).searchParams.get('workspace'));return JSON.stringify(await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace)))===JSON.stringify(expected);},v,{timeout:20000});}
// Fixed expectation: ordinary cache APIs must reject a content change before any history exists.
async function firstCacheGateCase(p){
  await p.goto(new URL('?resume=1',base).href); await p.getByRole('heading',{name:'空工作区'}).waitFor();
  await btn(p,'项目文件').click();const chooser=p.waitForEvent('filechooser');await btn(p,'打开项目').click();
  const warning=p.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await btn(warning,'切换并打开').click();
  await(await chooser).setFiles(input);await p.getByText('样式移层历史测试',{exact:true}).waitFor();await btn(p,'项目文件').click();await ready(p);
  const result=await p.evaluate(async()=>{
    const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),c=await import('/src/app-project-cache.ts'),a=await import('/src/project-file-adapter.ts');
    const activeKey='workspace:'+new URL(location.href).searchParams.get('workspace'),active=await h.readWorkspaceHistoryCache(activeKey);
    const key='workspace:synthetic-prehistory-test',db=await w.openLocalWorkspaceDb();
    await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').add(active.workspace,key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});db.close();
    const before=await h.readWorkspaceHistoryCache(key),copy=w.workspaceFromLocalSession(before.workspace),record=copy.editor.snapshot.records.get('person:a');
    const unchanged=w.workspaceFromLocalSession(before.workspace);if(before.workspace.localSnapshotSession!==1)delete unchanged.localSnapshotSession;
    let noopError;try{await w.saveLocal(unchanged,key,'合成元数据名称');}catch(e){noopError=String(e);}
    const metadataDb=await w.openLocalWorkspaceDb(),metadata=await new Promise((resolve,reject)=>{const tx=metadataDb.transaction('workspaces','readonly'),r=tx.objectStore('workspaces').get(w.localWorkspaceMetadataPrefix+key);tx.oncomplete=()=>resolve(r.result);tx.onabort=()=>reject(tx.error);});metadataDb.close();
    let cacheNoopError;try{await c.saveWorkspaceCache(before.workspace,key,before.workspace);}catch(e){cacheNoopError=String(e);}
    copy.editor.transact([{type:'record.upsert',value:{...record,fields:{...record.fields,name:'伪造缓存修改'}}}]);
    const changed=a.markProjectWorkspaceCache(c.captureWorkspaceCache(copy),false);let error;
    try{await c.saveWorkspaceCache(changed,key,before.workspace);}catch(e){error=String(e);}
    const after=await h.readWorkspaceHistoryCache(key);let localError;
    try{await w.saveLocal(copy,key);}catch(e){localError=String(e);}
    const afterLocal=await h.readWorkspaceHistoryCache(key);
    return {before,after,afterLocal,metadata,error:error??null,localError:localError??null,noopError:noopError??null,cacheNoopError:cacheNoopError??null};
  });
  fs.writeFileSync(path.join(dir,'first-cache-attempt.json'),JSON.stringify(result,null,2),{flag:'wx'});
  assert.equal(result.before.history,undefined,'test requires an empty history');
  assert.equal(result.noopError,null,'legacy saveLocal must permit an unchanged synchronization');
  assert.equal(result.metadata.name,'合成元数据名称','legitimate metadata maintenance remains available');
  assert.equal(result.cacheNoopError,null,'ordinary cache must permit an unchanged synchronization');
  assert.ok(result.error,'ordinary cache must reject a content change before the first history exists');
  assert.deepEqual(result.after,result.before,'a rejected bypass must leave workspace and history untouched');
  assert.ok(result.localError,'legacy saveLocal must reject a content change before the first history exists');
  assert.deepEqual(result.afterLocal,result.before,'legacy save must leave workspace and history untouched');
}
async function openRaw(p,file=input,title='样式移层历史测试'){
  await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();
  await btn(p,'项目文件').click();const chooser=p.waitForEvent('filechooser');await btn(p,'打开项目').click();
  const warning=p.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await btn(warning,'切换并打开').click();
  await(await chooser).setFiles(file);await p.getByText(title,{exact:true}).waitFor();await btn(p,'项目文件').click();await ready(p);
}
function historyLengths(value){const state=JSON.parse(value.history.serialized).state;return {past:state.past.length,future:state.future.length};}
// The first record and source-version edits must each create exactly one history entry.
async function firstRecordCase(p){
  await openRaw(p);const before=await capture(p,'first-record-before');assert.deepEqual(historyLengths(before),{past:0,future:0});
  await rename(p,'甲','甲首次');const after=await capture(p,'first-record-after');assert.deepEqual(historyLengths(after),{past:1,future:0});
  await btn(p,'撤销').click();await waitState(p,before.workspace);const undo=await capture(p,'first-record-undo');assert.deepEqual(undo.workspace,before.workspace);assert.deepEqual(historyLengths(undo),{past:0,future:1});
  await btn(p,'重做').click();await waitState(p,after.workspace);assert.deepEqual((await capture(p,'first-record-redo')).workspace,after.workspace);
}
async function inconsistentHistoryCase(p){
  await openRaw(p);await rename(p,'甲','甲已保存');const before=await capture(p,'inconsistent-before');
  const changed=await p.evaluate(async()=>{const h=await import('/src/workspace-history-cache.ts'),key='workspace:'+new URL(location.href).searchParams.get('workspace');
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite'),s=tx.objectStore('workspaces'),record=s.get('workspace-history:v1:'+key);
      record.onsuccess=()=>s.put({...record.result,revision:record.result.revision+1},'workspace-history:v1:'+key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});db.close();return h.readWorkspaceHistoryCache(key);});
  fs.writeFileSync(path.join(dir,'inconsistent-pair.json'),JSON.stringify(changed,null,2),{flag:'wx'});await p.reload();
  await p.getByRole('alert').filter({hasText:'无法准备操作历史'}).waitFor();assert.notEqual(await p.locator('.workspace').getAttribute('inert'),null);
  const after=await p.evaluate(async()=>{const h=await import('/src/workspace-history-cache.ts');return h.readWorkspaceHistoryCache('workspace:'+new URL(location.href).searchParams.get('workspace'));});
  assert.deepEqual(after,changed);assert.deepEqual(after.workspace,changed.workspace);assert.equal(changed.history.revision,before.history.revision+1);
}
async function newWorkspaceCase(p){
  await p.goto(base);await btn(p,'新建工作区').click();await p.getByRole('heading',{name:'空工作区'}).waitFor();
  await p.waitForFunction(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace'),h=await import('/src/workspace-history-cache.ts');return !!(await h.readWorkspaceHistoryCache(key)).history;});
  const before=await capture(p,'new-workspace-before');assert.deepEqual(historyLengths(before),{past:0,future:0});
  await btn(p,'新建节点').click();await p.getByPlaceholder('未命名节点').fill('新工作区首项');await btn(p,'创建新记录').click();
  await p.getByRole('status').filter({hasText:'已创建节点'}).waitFor();await btn(p,'关闭编辑面板').click();await ready(p);
  const after=await capture(p,'new-workspace-after');assert.equal(after.workspace.records[0].fields.name,'新工作区首项');assert.deepEqual(historyLengths(after),{past:1,future:0});
  await btn(p,'撤销').click();await waitState(p,before.workspace);await btn(p,'重做').click();await waitState(p,after.workspace);
}
async function firstTypeCase(p){
  await openRaw(p);const before=await capture(p,'first-type-before');assert.deepEqual(historyLengths(before),{past:0,future:0});
  await btn(p,'类型').click();await p.getByLabel('类型名称',{exact:true}).fill('合成研究类型');await btn(p,'创建记录类型').click();
  await p.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();await btn(p,'关闭编辑面板').click();
  const after=await capture(p,'first-type-after');assert.deepEqual(historyLengths(after),{past:1,future:0});
  assert.ok(after.workspace.schema.recordTypes.some(type=>type.label==='合成研究类型'));
  await btn(p,'撤销').click();await waitState(p,before.workspace);assert.deepEqual((await capture(p,'first-type-undo')).workspace,before.workspace);
  await btn(p,'重做').click();await waitState(p,after.workspace);assert.deepEqual((await capture(p,'first-type-redo')).workspace,after.workspace);
}
async function importedTypeCase(p){
  await openRaw(p);const before=await capture(p,'import-type-before');await btn(p,'类型').click();
  const schema=Buffer.from(JSON.stringify({type:'object',title:'导入合成类型',properties:{topic:{type:'string',title:'主题'}}}));
  fs.writeFileSync(path.join(dir,'schema-input.json'),schema,{flag:'wx'});console.log('schema input sha256',crypto.createHash('sha256').update(schema).digest('hex'));
  await p.getByLabel('选择 JSON Schema 文件').setInputFiles({name:'schema.json',mimeType:'application/json',buffer:schema});
  await btn(p,'发布导入类型').click();await p.getByRole('status').filter({hasText:'已导入记录类型'}).waitFor();await btn(p,'关闭编辑面板').click();
  const after=await capture(p,'import-type-after');assert.deepEqual(historyLengths(after),{past:1,future:0});assert.ok(after.workspace.schema.recordTypes.some(type=>type.label==='导入合成类型'));
  await btn(p,'撤销').click();await waitState(p,before.workspace);await btn(p,'重做').click();await waitState(p,after.workspace);
}
async function relationTypeCase(p){
  await openRaw(p);const before=await capture(p,'relation-type-before');await btn(p,'类型').click();await p.getByText('自定义关系类型',{exact:true}).click();
  await p.getByLabel('关系类型名称').fill('合成关系类型');await btn(p,'发布关系类型').click();
  await p.getByRole('status').filter({hasText:'已发布关系类型'}).waitFor();await btn(p,'关闭编辑面板').click();
  const after=await capture(p,'relation-type-after');assert.deepEqual(historyLengths(after),{past:1,future:0});assert.ok(after.workspace.schema.relationTypes.some(type=>type.label==='合成关系类型'));
  await btn(p,'撤销').click();await waitState(p,before.workspace);await btn(p,'重做').click();await waitState(p,after.workspace);
}
async function noAuthoredCase(p){
  const codec=await import('../../dist/project-files/src/index.js'),hash=x=>crypto.createHash('sha256').update(x).digest('hex'),plain=structuredClone(fixture);
  delete plain.views[0].authoredDisplay;delete plain.views[0].authoredStyles;
  const raw=Buffer.from(JSON.stringify(plain,null,2)),manifest={format:'mailuo-project',formatVersion:1,projectId:plain.id,name:'无图层配置测试',resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:hash(raw)}]};
  const data=Buffer.from(await codec.encodeProject({manifest,resources:new Map([['workspace.json',raw]])})),file=path.join(dir,'no-authored-input.mlproj');
  fs.writeFileSync(file,data,{flag:'wx'});console.log('no-authored input sha256',hash(data));await openRaw(p,file,'无图层配置测试');
  const before=await capture(p,'no-authored-before');await btn(p,'记录').click();await p.locator('#field-name').fill('新建丙');await btn(p,'创建新记录').click();
  await p.getByRole('status').filter({hasText:'已创建节点'}).waitFor();await btn(p,'关闭编辑面板').click();const created=await capture(p,'no-authored-record');
  assert.equal(created.workspace.records.length,before.workspace.records.length+1);assert.deepEqual(historyLengths(created),{past:1,future:0});
  await btn(p,'撤销').click();await waitState(p,before.workspace);await btn(p,'重做').click();await waitState(p,created.workspace);
  await btn(p,'关系').click();await p.locator('label.field').filter({hasText:'关系类型'}).locator('select').selectOption('qa.letter');
  await p.getByLabel('选择发件人记录').selectOption('person:a');await p.getByLabel('选择收件人记录').selectOption('person:b');await p.getByLabel('选择作者记录').selectOption('person:a');
  await p.locator('#field-alias').fill('独立无来源');await btn(p,'建立关系').click();await p.getByRole('status').filter({hasText:'已建立关系'}).waitFor();
  await btn(p,'关闭编辑面板').click();const related=await capture(p,'no-authored-relation');assert.equal(related.workspace.relations.length,created.workspace.relations.length+1);
  assert.deepEqual(related.workspace.citations,before.workspace.citations);assert.deepEqual(historyLengths(related),{past:2,future:0});
  await btn(p,'撤销').click();await waitState(p,created.workspace);await btn(p,'重做').click();await waitState(p,related.workspace);
  await p.getByText('查找可见关系',{exact:true}).click();await p.getByLabel('按名称查找可见关系').fill('独立无来源');
  await p.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();await btn(p,'删除共享关系').click();await btn(p,'确认删除').click();
  await p.getByRole('status').filter({hasText:'已删除'}).waitFor();const deleted=await capture(p,'no-authored-deleted');
  assert.equal(deleted.workspace.relations.length,created.workspace.relations.length);assert.deepEqual(deleted.workspace.citations,before.workspace.citations);
  await btn(p,'撤销').click();await waitState(p,related.workspace);await btn(p,'重做').click();await waitState(p,deleted.workspace);
}
async function viewSelectionCase(p){
  const codec=await import('../../dist/project-files/src/index.js'),hash=x=>crypto.createHash('sha256').update(x).digest('hex'),sample=structuredClone(fixture);
  sample.views.push({id:'view:second',label:'第二视图',positions:{}});
  const raw=Buffer.from(JSON.stringify(sample,null,2)),manifest={format:'mailuo-project',formatVersion:1,projectId:sample.id,name:'多视图测试',resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:hash(raw)}]};
  const file=path.join(dir,'multi-view-input.mlproj');fs.writeFileSync(file,Buffer.from(await codec.encodeProject({manifest,resources:new Map([['workspace.json',raw]])})),{flag:'wx'});
  await openRaw(p,file,'多视图测试');const before=await capture(p,'view-selection-before');await p.getByLabel('当前视图',{exact:true}).selectOption('view:second');
  await ready(p);await p.waitForTimeout(700);assert.equal(await p.getByLabel('当前视图',{exact:true}).inputValue(),'view:second');assert.deepEqual(await capture(p,'view-selection-after'),before);
  await rename(p,'甲','甲第二视图');assert.equal(await p.getByLabel('当前视图',{exact:true}).inputValue(),'view:second');const edited=await capture(p,'view-selection-edited');
  assert.deepEqual(historyLengths(edited),{past:1,future:0});assert.deepEqual(edited.workspace.citations,before.workspace.citations);
  await btn(p,'项目文件').click();const event=p.waitForEvent('download');await btn(p,'下载项目副本').click();const output=fs.readFileSync(await(await event).path());
  const decoded=await codec.decodeProject(output);assert.equal(decoded.workspace.records.find(record=>record.id==='person:a').fields.name,'甲第二视图');
  assert.deepEqual(decoded.workspace.citations,fixture.citations);fs.writeFileSync(path.join(dir,'multi-view-output.mlproj'),output,{flag:'wx'});
}
async function applyNodeStyle(p,name='甲'){
  const collapse=p.getByRole('button',{name:'收起图层列表'});if(await collapse.isVisible())await collapse.click();
  await p.getByLabel('搜索知识对象').fill(name);await btn(p,name).click();await ready(p);
  await pick(p,'node:a:first');await btn(p,'编辑节点样式').click();const panel=p.getByRole('complementary',{name:'节点样式'});
  await panel.getByLabel('节点样式作用范围').selectOption('node-display');const shape=panel.getByRole('group',{name:'形状属性'});
  await shape.getByLabel('形状值').selectOption('triangle');await btn(shape,'设置形状').click();await btn(panel,'保存节点样式').click();await panel.waitFor({state:'hidden'});
}
async function firstStyleCase(p){
  await openRaw(p);const before=await capture(p,'first-style-before');assert.deepEqual(historyLengths(before),{past:0,future:0});
  await applyNodeStyle(p);const after=await capture(p,'first-style-after');assert.deepEqual(historyLengths(after),{past:1,future:0});
  assert.equal(after.workspace.views[0].authoredStyles.node.displays.find(item=>item.nodeDisplayId==='node:a:first').style.shape,'triangle');
  await btn(p,'撤销').click();await waitState(p,before.workspace);assert.deepEqual((await capture(p,'first-style-undo')).workspace,before.workspace);
  await btn(p,'重做').click();await waitState(p,after.workspace);assert.deepEqual((await capture(p,'first-style-redo')).workspace,after.workspace);
}
async function firstSourceCase(p){
  await openRaw(p);const before=await capture(p,'first-source-before');assert.deepEqual(historyLengths(before),{past:0,future:0});
  await btn(p,'来源').click();await p.getByText('合成手稿',{exact:true}).click();const editor=p.getByRole('region',{name:'来源正文版本'});
  await btn(editor,'添加正文版本').click();await editor.getByLabel('版本名称').fill('固定新版本');await editor.getByLabel('页面名称').first().fill('第七页');
  await btn(editor,'保存正文版本').click();await p.getByRole('status').filter({hasText:'已保存正文版本'}).waitFor();await btn(p,'关闭编辑面板').click();
  const after=await capture(p,'first-source-after');assert.deepEqual(historyLengths(after),{past:1,future:0});assert.equal(after.workspace.sourceVersions.length,before.workspace.sourceVersions.length+1);
  assert.deepEqual(after.workspace.citations,before.workspace.citations);
  await btn(p,'撤销').click();await waitState(p,before.workspace);const undo=await capture(p,'first-source-undo');assert.deepEqual(undo.workspace,before.workspace);assert.deepEqual(historyLengths(undo),{past:0,future:1});
  await btn(p,'重做').click();await waitState(p,after.workspace);assert.deepEqual((await capture(p,'first-source-redo')).workspace,after.workspace);
}
async function firstCitationCase(p){
  await openRaw(p);const before=await capture(p,'first-citation-before');assert.deepEqual(historyLengths(before),{past:0,future:0});
  await p.getByText('查找可见关系',{exact:true}).click();await p.getByLabel('按名称查找可见关系').fill('合成通信');
  await p.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();
  const evidence=p.getByRole('region',{name:'引用与版本证据'});await evidence.getByText('登记引文',{exact:true}).click();
  await evidence.getByLabel('引文摘录').fill('来信');await evidence.getByRole('button',{name:'引用此处 · 候选 1'}).click();
  await p.getByRole('status').filter({hasText:'已保存引文'}).waitFor();const after=await capture(p,'first-citation-after');
  assert.deepEqual(historyLengths(after),{past:1,future:0});assert.equal(after.workspace.citations.length,before.workspace.citations.length+1);
  assert.deepEqual(after.workspace.citations.find(item=>item.id==='citation:letter'),before.workspace.citations[0]);
  const added=after.workspace.citations.find(item=>item.id!=='citation:letter');assert.equal(added.locator.excerpt,'来信');assert.deepEqual(added.locator.range,{start:2,end:4});
  await btn(p,'撤销').click();await waitState(p,before.workspace);await btn(p,'重做').click();await waitState(p,after.workspace);
}
async function firstContextCase(p){
  await openRaw(p);const before=await capture(p,'first-context-before');assert.deepEqual(historyLengths(before),{past:0,future:0});
  await btn(p,'研究语境').click();await btn(p,'新建专题').click();await p.getByLabel('专题名称').fill('合成研究专题');
  await btn(p,'编辑高级引用').click();const input=p.getByLabel('专题资源'),draft=JSON.parse(await input.inputValue());
  draft.context.macroAnchorIds=['person:a','person:b'];await input.fill(JSON.stringify(draft,null,2));
  await btn(p,'保存专题').click();await input.waitFor({state:'hidden'});
  const after=await capture(p,'first-context-after');assert.deepEqual(historyLengths(after),{past:1,future:0});assert.equal(after.workspace.contexts[0].context.label,'合成研究专题');
  const panel=p.getByRole('complementary',{name:'研究编辑器'});await btn(panel,'撤销上一步').click();await waitState(p,before.workspace);
  assert.deepEqual((await capture(p,'first-context-undo')).workspace,before.workspace);
  await btn(panel,'重做上一步').click();await waitState(p,after.workspace);assert.deepEqual((await capture(p,'first-context-redo')).workspace,after.workspace);
  await btn(panel,'编辑专题').click();await p.getByLabel('专题名称').fill('合成研究专题二');await btn(panel,'保存专题').click();
  await p.getByLabel('专题名称').waitFor({state:'hidden'});const edited=await capture(p,'context-version-two');
  assert.equal(edited.workspace.contexts[0].context.label,'合成研究专题二');assert.deepEqual(historyLengths(edited),{past:2,future:0});
  await panel.getByText('专题版本',{exact:true}).click();await btn(panel,'恢复版本 1 为新版本').click();
  await p.waitForFunction(async()=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache('workspace:'+new URL(location.href).searchParams.get('workspace'));const raw=await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace));return raw.contexts?.[0]?.context.version===3;});
  const restored=await capture(p,'context-version-restored');assert.equal(restored.workspace.contexts[0].context.label,'合成研究专题');assert.deepEqual(historyLengths(restored),{past:3,future:0});
  await btn(panel,'撤销上一步').click();await waitState(p,edited.workspace);await btn(panel,'重做上一步').click();await waitState(p,restored.workspace);
}
async function interleavedCase(p){
  await openRaw(p);const states=[await capture(p,'chain-0')];await rename(p,'甲','甲交错');states.push(await capture(p,'chain-1'));
  await btn(p,'来源').click();await p.getByText('合成手稿',{exact:true}).click();const source=p.getByRole('region',{name:'来源正文版本'});
  await btn(source,'添加正文版本').click();await source.getByLabel('版本名称').fill('交错版本');await source.getByLabel('页面名称').first().fill('第七页');
  await btn(source,'保存正文版本').click();await p.getByRole('status').filter({hasText:'已保存正文版本'}).waitFor();await btn(p,'关闭编辑面板').click();states.push(await capture(p,'chain-2'));
  await applyNodeStyle(p,'甲交错');states.push(await capture(p,'chain-3'));
  await btn(p,'研究语境').click();await btn(p,'新建专题').click();await p.getByLabel('专题名称').fill('交错专题');await btn(p,'编辑高级引用').click();
  const resource=p.getByLabel('专题资源'),draft=JSON.parse(await resource.inputValue());draft.context.macroAnchorIds=['person:a','person:b'];await resource.fill(JSON.stringify(draft,null,2));
  await btn(p,'保存专题').click();await resource.waitFor({state:'hidden'});await btn(p,'关闭编辑面板').click();states.push(await capture(p,'chain-4'));
  assert.equal(states[4].workspace.contexts[0].context.label,'交错专题');assert.deepEqual(states[4].workspace.citations,states[0].workspace.citations);
  assert.equal(states[4].workspace.sourceVersions.length,states[0].workspace.sourceVersions.length+1);assert.deepEqual(historyLengths(states[4]),{past:4,future:0});
  for(let i=3;i>=0;i--){await btn(p,'撤销').click();await waitState(p,states[i].workspace);assert.deepEqual((await capture(p,'chain-undo-'+(4-i))).workspace,states[i].workspace);}
  for(let i=1;i<=4;i++){await btn(p,'重做').click();await waitState(p,states[i].workspace);assert.deepEqual((await capture(p,'chain-redo-'+i)).workspace,states[i].workspace);}
}
// Fixed resources and expectations are independent of the resulting download.
async function projectServiceCase(p){
  const codec=await import('../../dist/project-files/src/index.js'),hash=x=>crypto.createHash('sha256').update(x).digest('hex');
  const raw=Buffer.from(JSON.stringify(fixture,null,2)),attachment=Buffer.from([0,255,8,42,128]),extension=Buffer.from('固定合成附件');
  const entries=[['workspace','workspace.json',raw],['attachment','attachments/synthetic.bin',attachment],['vendor-resource','extensions/opaque.bin',extension]];
  const manifest={format:'mailuo-project',formatVersion:1,projectId:fixture.id,name:'服务资源测试',resources:entries.map(([kind,resourcePath,bytes])=>({kind,path:resourcePath,size:bytes.length,sha256:hash(bytes)}))};
  const original=Buffer.from(await codec.encodeProject({manifest,resources:new Map(entries.map(([,resourcePath,bytes])=>[resourcePath,bytes]))}));
  const attached=path.join(dir,'attached-input.mlproj');fs.writeFileSync(attached,original,{flag:'wx'});console.log('attached input sha256',hash(original),'attachment',hash(attachment),'extension',hash(extension));
  await openRaw(p,attached,'服务资源测试');const before=await capture(p,'service-before');await rename(p,'甲','甲服务');const renamed=await capture(p,'service-renamed');
  await btn(p,'来源').click();await p.getByText('合成手稿',{exact:true}).click();const source=p.getByRole('region',{name:'来源正文版本'});
  await btn(source,'添加正文版本').click();await source.getByLabel('版本名称').fill('服务版本');await source.getByLabel('页面名称').first().fill('第七页');
  await btn(source,'保存正文版本').click();await p.getByRole('status').filter({hasText:'已保存正文版本'}).waitFor();await btn(p,'关闭编辑面板').click();
  const edited=await capture(p,'service-edited');assert.deepEqual(historyLengths(edited),{past:2,future:0});assert.deepEqual(edited.workspace.citations,before.workspace.citations);
  await btn(p,'撤销').click();await waitState(p,renamed.workspace);await btn(p,'撤销').click();await waitState(p,before.workspace);
  await btn(p,'重做').click();await waitState(p,renamed.workspace);await btn(p,'重做').click();await waitState(p,edited.workspace);
  const priorDownload=await capture(p,'service-before-download');await btn(p,'项目文件').click();const pending=p.waitForEvent('download');await btn(p,'下载项目副本').click();
  const output=fs.readFileSync(await(await pending).path()),outPath=path.join(dir,'attached-output.mlproj');fs.writeFileSync(outPath,output,{flag:'wx'});console.log('attached output sha256',hash(output));
  const afterDownload=await capture(p,'service-after-download');assert.deepEqual(afterDownload,priorDownload,'download must not change workspace or either history stack');
  const decoded=await codec.decodeProject(output);assert.deepEqual(Buffer.from(decoded.resources.get('attachments/synthetic.bin')),attachment);
  assert.deepEqual(Buffer.from(decoded.resources.get('extensions/opaque.bin')),extension);assert.deepEqual(decoded.workspace.citations,fixture.citations);
  const browser=p.context().browser(),fresh=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  await fresh.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const page=await fresh.newPage();page.setDefaultTimeout(15000);
  try{await openRaw(page,outPath,'服务资源测试');assert.deepEqual((await capture(page,'service-reopened')).workspace,edited.workspace);}finally{await fresh.close();}
}
// Saving the current revision preserves both history stacks and all resources.
async function saveNormalCase(p){
  const bytes=Array.from(fs.readFileSync(path.join(dir,'attached-input.mlproj')));
  await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();
  await p.evaluate(async bytes=>{
    const handle=await(await navigator.storage.getDirectory()).getFileHandle('service-normal-save.mlproj',{create:true});
    const writer=await handle.createWritable();await writer.write(Uint8Array.from(bytes));await writer.close();
    window.__serviceNormalSave=handle;
    Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>[handle]});
  },bytes);
  await btn(p,'项目文件').click();await btn(p,'打开项目').click();const warning=p.getByRole('dialog',{name:'未保存的修改'});
  if(await warning.isVisible())await btn(warning,'切换并打开').click();await p.getByText('服务资源测试',{exact:true}).waitFor();await btn(p,'项目文件').click();await ready(p);
  await rename(p,'甲','甲保存');const before=await capture(p,'save-normal-before');
  await btn(p,'项目文件').click();await btn(p,'保存项目').click();await p.getByRole('status').filter({hasText:'已保存项目'}).waitFor();
  assert.deepEqual(await capture(p,'save-normal-after'),before);
  const output=Buffer.from(await p.evaluate(async()=>Array.from(new Uint8Array(await window.__serviceNormalSave.getFile().then(file=>file.arrayBuffer())))));
  const codec=await import('../../dist/project-files/src/index.js'),decoded=await codec.decodeProject(output);
  assert.deepEqual(decoded.workspace,before.workspace);assert.deepEqual(decoded.workspace.citations,fixture.citations);
  assert.deepEqual(Buffer.from(decoded.resources.get('attachments/synthetic.bin')),Buffer.from([0,255,8,42,128]));
  assert.deepEqual(Buffer.from(decoded.resources.get('extensions/opaque.bin')),Buffer.from('固定合成附件'));
  fs.writeFileSync(path.join(dir,'save-normal-output.mlproj'),output,{flag:'wx'});
}
async function saveRaceCase(p){
  const bytes=Array.from(fs.readFileSync(input));await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();
  await p.evaluate(async bytes=>{
    const handle=await(await navigator.storage.getDirectory()).getFileHandle('service-save-race.mlproj',{create:true});
    const writer=await handle.createWritable();await writer.write(Uint8Array.from(bytes));await writer.close();
    window.__serviceSaveRace={entered:false,release:undefined,handle};
    Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>[{
      getFile:()=>handle.getFile(),requestPermission:async()=> 'granted',
      createWritable:async options=>{window.__serviceSaveRace.entered=true;await new Promise(resolve=>{window.__serviceSaveRace.release=resolve;});return handle.createWritable(options);},
    }]});
  },bytes);
  await btn(p,'项目文件').click();await btn(p,'打开项目').click();const warning=p.getByRole('dialog',{name:'未保存的修改'});
  if(await warning.isVisible())await btn(warning,'切换并打开').click();await p.getByText('样式移层历史测试',{exact:true}).waitFor();await btn(p,'项目文件').click();await ready(p);
  await rename(p,'甲','甲保存中');await btn(p,'项目文件').click();await btn(p,'保存项目').click();
  await p.waitForFunction(()=>window.__serviceSaveRace?.entered===true);
  const other=await p.context().newPage();other.setDefaultTimeout(15000);
  try{
    await other.goto(p.url());await ready(other);await rename(other,'甲保存中','甲并发更新');const concurrent=await capture(other,'save-race-concurrent');
    await p.evaluate(()=>window.__serviceSaveRace.release());
    await p.getByRole('status').filter({hasText:'已写入先前版本'}).waitFor();
    assert.equal(await p.getByRole('status').filter({hasText:'已保存项目'}).count(),0);
    assert.deepEqual((await capture(p,'save-race-after')).workspace,concurrent.workspace);
    const saved=await p.evaluate(async()=>Array.from(new Uint8Array(await window.__serviceSaveRace.handle.getFile().then(file=>file.arrayBuffer()))));
    const codec=await import('../../dist/project-files/src/index.js'),decoded=await codec.decodeProject(Uint8Array.from(saved));
    assert.equal(decoded.workspace.records.find(record=>record.id==='person:a').fields.name,'甲保存中');
    assert.equal(concurrent.workspace.records.find(record=>record.id==='person:a').fields.name,'甲并发更新');
    fs.writeFileSync(path.join(dir,'save-race-output.mlproj'),Buffer.from(saved),{flag:'wx'});
  }finally{await other.close();}
}
async function checkpointCase(p){
  const attached=path.join(dir,'attached-input.mlproj');await openRaw(p,attached,'服务资源测试');await rename(p,'甲','甲快照');
  const snapshot=await capture(p,'checkpoint-before');await btn(p,'版本快照').click();const menu=p.getByRole('region',{name:'版本快照'});
  await menu.getByLabel('快照名称').fill('服务快照');await btn(menu,'保存命名快照').click();await menu.getByRole('status').filter({hasText:'已保存'}).waitFor();
  await btn(p,'版本快照').click();await rename(p,'甲快照','甲之后');await btn(p,'版本快照').click();await btn(menu,'预览恢复 服务快照').click();
  await btn(menu,'恢复到新工作区').click();const link=menu.getByRole('link',{name:'打开恢复的工作区（新标签页）'});await link.waitFor();
  const restored=await p.context().newPage();restored.setDefaultTimeout(15000);
  try{
    await restored.goto(new URL(await link.getAttribute('href'),base).href);await ready(restored);const state=await capture(restored,'checkpoint-restored');assert.deepEqual(state.workspace,snapshot.workspace);
    await btn(restored,'项目文件').click();await restored.screenshot({path:path.join(dir,'checkpoint-restored-project.png')});
    fs.writeFileSync(path.join(dir,'checkpoint-restored-project-body.txt'),await restored.locator('body').innerText(),{flag:'wx'});
    await btn(restored,'使用原项目恢复副本').waitFor();const chooser=restored.waitForEvent('filechooser');await btn(restored,'使用原项目恢复副本').click();
    const download=restored.waitForEvent('download');await(await chooser).setFiles(attached);const output=fs.readFileSync(await(await download).path());
    const codec=await import('../../dist/project-files/src/index.js'),decoded=await codec.decodeProject(output);
    assert.equal(decoded.workspace.records.find(record=>record.id==='person:a').fields.name,'甲快照');
    assert.deepEqual(Buffer.from(decoded.resources.get('attachments/synthetic.bin')),Buffer.from([0,255,8,42,128]));
    assert.deepEqual(decoded.workspace.citations,fixture.citations);fs.writeFileSync(path.join(dir,'checkpoint-recovered.mlproj'),output,{flag:'wx'});
  }finally{await restored.close();}
}
async function checkpointStaleCase(p){
  const attached=path.join(dir,'attached-input.mlproj');await openRaw(p,attached,'服务资源测试');await rename(p,'甲','甲快照');
  await btn(p,'版本快照').click();const menu=p.getByRole('region',{name:'版本快照'});await menu.getByLabel('快照名称').fill('过期来源');
  await btn(menu,'保存命名快照').click();await menu.getByRole('status').filter({hasText:'已保存'}).waitFor();await btn(menu,'预览恢复 过期来源').click();
  await btn(menu,'恢复到新工作区').waitFor();const before=await capture(p,'checkpoint-stale-before');
  await p.evaluate(async()=>{const slot='workspace:'+new URL(location.href).searchParams.get('workspace'),db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces'),key='project-cache-source:v1:'+slot,r=store.get(key);
      r.onsuccess=()=>store.put({...r.result,originalSha256:'a'.repeat(64)},key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});db.close();});
  await btn(menu,'恢复到新工作区').click();await menu.getByRole('alert').filter({hasText:'工作区在预览后发生了变化'}).waitFor();
  assert.equal(await menu.getByRole('link',{name:'打开恢复的工作区（新标签页）'}).count(),0);assert.deepEqual(await capture(p,'checkpoint-stale-after'),before);
}
// The UI projection may be inspected but must not expose mutators for an active editor.
async function readProjectionCase(p){
  await open(p);
  const actual=await p.evaluate(async()=>{
    const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');
    const key='workspace:'+new URL(location.href).searchParams.get('workspace'),before=await h.readWorkspaceHistoryCache(key);
    const authoritative=w.workspaceFromLocalSession(before.workspace),projection=w.readWorkspaceProjection(authoritative);
    let graphError,viewError;
    try{projection.editor.transact([{type:'record.delete',id:'person:a'}]);}catch(e){graphError=String(e);}
    try{projection.viewEditor.undo();}catch(e){viewError=String(e);}
    return {graphError:graphError??null,viewError:viewError??null,before,after:await h.readWorkspaceHistoryCache(key),
      authoritative:await w.materializeWorkspace(authoritative),projected:await w.materializeWorkspace(projection)};
  });
  fs.writeFileSync(path.join(dir,'read-projection.json'),JSON.stringify(actual,null,2),{flag:'wx'});
  assert.ok(actual.graphError);assert.ok(actual.viewError);assert.deepEqual(actual.after,actual.before);
  assert.deepEqual(actual.projected,actual.authoritative);
}
async function activeCacheGateCase(p){
  await openRaw(p);await rename(p,'甲','甲当前');const before=await capture(p,'active-cache-before');
  const result=await p.evaluate(async()=>{
    const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),c=await import('/src/app-project-cache.ts'),a=await import('/src/project-file-adapter.ts');
    const key='workspace:'+new URL(location.href).searchParams.get('workspace'),pair=await h.readWorkspaceHistoryCache(key),copy=w.workspaceFromLocalSession(pair.workspace),record=copy.editor.snapshot.records.get('person:a');
    copy.editor.transact([{type:'record.upsert',value:{...record,fields:{...record.fields,name:'伪造激活后修改'}}}]);
    const changed=a.markProjectWorkspaceCache(c.captureWorkspaceCache(copy),false);let cacheError,localError;
    try{await c.saveWorkspaceCache(changed,key,pair.workspace);}catch(e){cacheError=String(e);}
    try{await w.saveLocal(copy,key);}catch(e){localError=String(e);}
    return {cacheError:cacheError??null,localError:localError??null,pair:await h.readWorkspaceHistoryCache(key)};
  });
  fs.writeFileSync(path.join(dir,'active-cache-attempt.json'),JSON.stringify(result,null,2),{flag:'wx'});assert.ok(result.cacheError);assert.ok(result.localError);
  assert.deepEqual((await capture(p,'active-cache-after')),before);
}
async function serviceBoundaryCase(p){
  await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();
  const actual=await p.evaluate(async()=>{
    const {ProjectService}=await import('/src/project-service.ts');
    const service=new ProjectService(()=>({workspace:null,revision:0,draftRevision:0,cacheKey:'unbound',pendingDraft:false,readOnly:false,
      expectedWorkspace:()=>undefined,stillCurrent:()=>true,stillRevision:()=>true,published:()=>{},
      prepareOpen:async()=>{},prepareWrite:async()=>{},adoptOpen:()=>{}}));
    let editError,saveError;
    try{await service.edit({kind:'edit',operations:[]});}catch(e){editError=String(e);}
    try{await service.save(service.choice(),Promise.resolve(true));}catch(e){saveError=String(e);}
    return {file:service.file??null,history:service.history??null,stage:typeof service.stage,keys:Object.keys(service),editError:editError??null,saveError:saveError??null};
  });
  fs.writeFileSync(path.join(dir,'service-boundary.json'),JSON.stringify(actual,null,2),{flag:'wx'});
  assert.equal(actual.file,null);assert.equal(actual.history,null);assert.equal(actual.stage,'undefined');assert.deepEqual(actual.keys,[]);
  assert.ok(actual.editError);assert.ok(actual.saveError);
}
// Fixed expectation: changing either move coordinate without choosing a target is an unsaved draft.
// Both history buttons must remain disabled, and returning the original value restores availability.
async function moveDraftCase(p){
  await open(p); await rename(p,'甲','甲一'); await btn(p,'编辑图层').click();
  const panel=p.getByRole('complementary',{name:'图层编辑器'});
  await panel.getByLabel('正在编辑的图层').selectOption('layer:first');
  await panel.getByLabel('当前节点显示').selectOption('node:a:first');
  const before=await capture(p,'move-draft-before');
  const x=panel.getByLabel('目标横坐标'); const initial=await x.inputValue(); await x.fill('120');
  const actual={initial,input:await x.inputValue(),panelUndo:await btn(panel,'撤销上一步').isEnabled(),topUndo:await btn(p,'撤销').isEnabled()};
  fs.writeFileSync(path.join(dir,'move-draft-actual.json'),JSON.stringify(actual,null,2),{flag:'wx'});
  await capture(p,'move-draft-entered');
  assert.equal(actual.panelUndo,false,'unsaved target coordinate must block panel undo');
  assert.equal(actual.topUndo,false,'unsaved target coordinate must block top undo');
  await x.fill(initial); const y=panel.getByLabel('目标纵坐标'),initialY=await y.inputValue();await y.fill('180');
  assert.equal(await btn(panel,'撤销上一步').isEnabled(),false);assert.equal(await btn(p,'撤销').isEnabled(),false);
  await y.fill(initialY); assert.equal(await btn(panel,'撤销上一步').isEnabled(),true);
  assert.deepEqual(await capture(p,'move-draft-restored'),before);
  await btn(panel,'撤销上一步').click();await panel.waitFor({state:'hidden'});await btn(p,'编辑图层').click();
  const again=p.getByRole('complementary',{name:'图层编辑器'});await again.getByLabel('正在编辑的图层').selectOption('layer:first');await again.getByLabel('当前节点显示').selectOption('node:a:first');
  assert.equal(await btn(again,'重做上一步').isEnabled(),true);const redoX=again.getByLabel('目标横坐标'),redoInitial=await redoX.inputValue();await redoX.fill('120');
  assert.equal(await btn(again,'重做上一步').isEnabled(),false);assert.equal(await btn(p,'重做').isEnabled(),false);await redoX.fill(redoInitial);assert.equal(await btn(again,'重做上一步').isEnabled(),true);
}
// Fixed expectation: merely selecting an existing transition does not create an input draft.
async function transitionCase(p){
  await open(p); await rename(p,'甲','甲一'); await btn(p,'编辑图层').click();
  const panel=p.getByRole('complementary',{name:'图层编辑器'}); const before=await capture(p,'transition-before');
  await panel.getByLabel('现有层间对应').selectOption('transition:a');
  const actual={panelUndo:await btn(panel,'撤销上一步').isEnabled(),topUndo:await btn(p,'撤销').isEnabled()};
  fs.writeFileSync(path.join(dir,'transition-actual.json'),JSON.stringify(actual,null,2),{flag:'wx'}); await capture(p,'transition-selected');
  assert.equal(actual.panelUndo,true,'viewing a transition must not block panel undo');
  assert.equal(actual.topUndo,true,'viewing a transition must not block top undo');
  assert.deepEqual((await capture(p,'transition-unchanged')).workspace,before.workspace);
  const lower=panel.getByLabel('下层目标');await lower.selectOption('');assert.equal(await btn(panel,'撤销上一步').isEnabled(),false);
  await lower.selectOption('node:a:second');assert.equal(await btn(panel,'撤销上一步').isEnabled(),true);
  await panel.getByLabel('现有层间对应').selectOption('');await panel.getByLabel('上层',{exact:true}).selectOption('layer:first');assert.equal(await btn(panel,'撤销上一步').isEnabled(),false);
  await panel.getByLabel('上层',{exact:true}).selectOption('');assert.equal(await btn(panel,'撤销上一步').isEnabled(),true);
}
(async()=>{fs.mkdirSync(dir,{recursive:true});await prepareInput();const b=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});let failures=0;try{for(const [name,fn] of [['first-cache-gate',firstCacheGateCase],['active-cache-gate',activeCacheGateCase],['read-projection',readProjectionCase],['service-boundary',serviceBoundaryCase],['new-workspace',newWorkspaceCase],['first-record',firstRecordCase],['inconsistent-history',inconsistentHistoryCase],['first-type',firstTypeCase],['import-type',importedTypeCase],['relation-type',relationTypeCase],['no-authored',noAuthoredCase],['view-selection',viewSelectionCase],['first-style',firstStyleCase],['first-source',firstSourceCase],['first-citation',firstCitationCase],['first-context',firstContextCase],['interleaved',interleavedCase],['project-service',projectServiceCase],['save-normal',saveNormalCase],['checkpoint',checkpointCase],['checkpoint-stale',checkpointStaleCase],['save-race',saveRaceCase],['move-draft',moveDraftCase],['transition',transitionCase]].filter(([name])=>!process.env.MAILUO_GATE_CASE||process.env.MAILUO_GATE_CASE===name)){const c=await b.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});await c.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const p=await c.newPage();p.setDefaultTimeout(15000);p.on('pageerror',e=>console.log('PAGE_ERROR',e.stack));try{await fn(p);console.log('PASS',name)}catch(e){failures++;console.log('FAIL',name,e.stack);try{await p.screenshot({path:path.join(dir,name+'-failure.png')});fs.writeFileSync(path.join(dir,name+'-failure-body.txt'),await p.locator('body').innerText(),{flag:'wx'});}catch(x){console.log('capture failure',x.stack);}}finally{await c.close();}}}finally{await b.close();}if(failures)process.exitCode=1;})().catch(e=>{console.error(e);process.exitCode=1});
