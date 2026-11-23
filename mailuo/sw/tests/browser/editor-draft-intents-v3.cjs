'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
let dir=process.env.MAILUO_BROWSER_EVIDENCE,input=process.env.MAILUO_STYLE_INPUT;
if(!dir)dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'mailuo-style-move-'));
const fixture={"format":"mailuo-workspace","formatVersion":"0.5.3","id":"qa:interaction-ownership","exchange":{"format":"mailuo-exchange","version":1},"schema":{"recordTypes":[{"id":"qa.person","version":1,"label":"人物","fields":[{"id":"name","label":"名称","dataType":"string","required":true}]}],"relationTypes":[{"id":"qa.letter","version":1,"label":"通信","roles":{"sender":{"min":1,"max":1},"recipient":{"min":1,"max":1},"author":{"min":1,"max":1}},"fields":[{"id":"alias","label":"别名","dataType":"string"},{"id":"description","label":"描述","dataType":"string"}]}]},"records":[{"id":"person:a","typeId":"qa.person","schemaVersion":1,"fields":{"name":"甲"}},{"id":"person:b","typeId":"qa.person","schemaVersion":1,"fields":{"name":"乙"}},{"id":"person:c","typeId":"qa.person","schemaVersion":1,"fields":{"name":"丙"}}],"relations":[{"id":"relation:letter","typeId":"qa.letter","schemaVersion":1,"roles":{"sender":["person:a"],"recipient":["person:b"],"author":["person:a"]},"fields":{"alias":"合成通信","description":"最初描述"}}],"sources":[{"id":"source:letter","title":"合成手稿"}],"sourceVersions":[{"sourceId":"source:letter","versionId":"version:one","label":"校订版","pages":[{"pageId":"page:7","text":"甲乙来信记载于此"}]}],"citations":[{"id":"citation:letter","target":{"kind":"relation","id":"relation:letter"},"locator":{"sourceId":"source:letter","versionId":"version:one","pageId":"page:7","range":{"start":0,"end":4},"excerpt":"甲乙来信"},"status":"verified"}],"views":[{"id":"view:layers","label":"合成视图","positions":{},"authoredDisplay":{"format":"mailuo-authored-display","version":1,"layers":[{"id":"layer:first","name":"第一层","visible":true,"mailuoLayerDepth":{"format":"mailuo-authored-layer-depth","version":1,"depth":0}},{"id":"layer:second","name":"第二层","visible":true,"mailuoLayerDepth":{"format":"mailuo-authored-layer-depth","version":1,"depth":-8}}],"nodeDisplays":[{"id":"node:a:first","entityId":"person:a","layerId":"layer:first","position":{"x":0,"y":0}},{"id":"node:b:first","entityId":"person:b","layerId":"layer:first","position":{"x":240,"y":0},"fixed":true},{"id":"node:a:second","entityId":"person:a","layerId":"layer:second","position":{"x":0,"y":160},"fixed":true},{"id":"node:c:second","entityId":"person:c","layerId":"layer:second","position":{"x":480,"y":160},"fixed":true},{"id":"node:b:second","entityId":"person:b","layerId":"layer:second","position":{"x":240,"y":160},"fixed":true}],"relationDisplays":[{"id":"display:letter:first","relationId":"relation:letter","layerId":"layer:first","branches":[{"id":"sender","role":"sender","participantId":"person:a","nodeDisplayId":"node:a:first"},{"id":"recipient","role":"recipient","participantId":"person:b","nodeDisplayId":"node:b:first"},{"id":"author","role":"author","participantId":"person:a","nodeDisplayId":"node:a:first"}]}],"transitions":[{"id":"transition:a","upperNodeDisplayId":"node:a:first","lowerNodeDisplayId":"node:a:second"}]},"authoredStyles":{"format":"mailuo-authored-styles","version":1,"node":{"defaults":{"fill":"#111111"},"layers":[{"layerId":"layer:second","style":{"fill":"#00aa00"}}],"rules":[],"displays":[{"nodeDisplayId":"node:a:first","style":{"shape":"square","stroke":"#abcdef"}},{"nodeDisplayId":"node:a:second","style":{"shape":"diamond","fill":"#246810"}},{"nodeDisplayId":"node:c:second","style":{"shape":"circle"}}]},"edge":{"defaults":{"color":"#111111","widthPx":1},"layers":[{"layerId":"layer:second","style":{"widthPx":8}}],"rules":[],"displays":[{"displayId":"display:letter:first","style":{"color":"#123456"},"branches":[{"branchId":"sender","style":{"line":"dashed"}}]}]}}}]};
fixture.views.push({...structuredClone(fixture.views[0]),id:'view:other',label:'另一视图'});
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
function lengths(v){const h=JSON.parse(v.history.serialized).state;return {past:h.past.length,future:h.future.length};}
async function runRecord(p){
  await open(p);await p.getByLabel('搜索知识对象').fill('甲');await btn(p,'甲').click();
  await btn(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
  const before=await capture(p,'record-before');await p.locator('#field-name').fill('甲的未保存草稿');
  await p.getByLabel('搜索知识对象').fill('乙');await btn(p,'乙').click();
  await p.getByText('正在编辑：甲',{exact:true}).waitFor();await p.screenshot({path:path.join(dir,'record-after-selection.png')});
  await btn(p,'更新当前记录').click();await p.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
  const after=await capture(p,'record-after-update');
  const a=after.workspace.records.find(r=>r.id==='person:a'),b=after.workspace.records.find(r=>r.id==='person:b');
  console.log('RECORD_RESULT',JSON.stringify({a:a.fields,b:b.fields,notice:await p.locator('body').innerText()}));
  assert.equal(a.fields.name,'甲的未保存草稿');assert.deepEqual(b,before.workspace.records.find(r=>r.id==='person:b'));assert.deepEqual(after.workspace.relations,before.workspace.relations);assert.deepEqual(after.workspace.citations,before.workspace.citations);
}
async function runPosition(p){
  await open(p);await pick(p,'node:a:first');await btn(p,'移动此节点显示').click();const before=await capture(p,'position-before');
  await p.getByLabel('横坐标',{exact:true}).fill('1234');await p.getByLabel('纵坐标',{exact:true}).fill('5678');
  await pick(p,'node:b:first');await p.screenshot({path:path.join(dir,'position-after-selection.png')});
  const result={dialog:await p.getByRole('dialog',{name:'未应用的编辑'}).isVisible(),panel:await p.getByLabel('横坐标',{exact:true}).count()};
  console.log('POSITION_RESULT',JSON.stringify(result));await capture(p,'position-after-selection');
  assert.ok(result.dialog,'改选节点前必须保护位置草稿');
  await btn(p,'继续编辑').click();assert.equal(await p.getByLabel('横坐标',{exact:true}).inputValue(),'1234');assert.deepEqual((await capture(p,'position-continued')),before);
}
async function runContext(p){
  await open(p);await btn(p,'研究语境').click();await btn(p,'新建专题').click();await p.getByLabel('专题名称').fill('尚未保存的专题');
  const before=await capture(p,'context-before-new');await btn(p,'新建专题').click();await p.screenshot({path:path.join(dir,'context-after-new.png')});
  const dialog=await p.getByRole('dialog',{name:'未应用的编辑'}).isVisible(),name=await p.getByLabel('专题名称').inputValue();
  console.log('CONTEXT_RESULT',JSON.stringify({dialog,name}));assert.ok(dialog||name==='尚未保存的专题','新建专题不得静默覆盖草稿');
  if(dialog)await btn(p,'继续编辑').click();assert.equal(await p.getByLabel('专题名称').inputValue(),'尚未保存的专题');
  await btn(p,'编辑高级引用').click();const json=p.getByLabel('专题资源');await json.fill('');assert.equal(await json.count(),1,'清空 JSON 后编辑器仍存在');
  assert.deepEqual((await capture(p,'context-after')),before);
}async function runRecordReload(p){
  await open(p);await p.getByLabel('搜索知识对象').fill('甲');await btn(p,'甲').click();await btn(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
  await p.locator('#field-name').fill('保留甲输入');await p.getByLabel('搜索知识对象').fill('乙');await btn(p,'乙').click();
  await p.getByText('正在编辑：甲',{exact:true}).waitFor();const before=await capture(p,'record-reload-before');await btn(p,'载入当前节点').click();
  await p.getByRole('dialog',{name:'未应用的编辑'}).waitFor();await btn(p,'继续编辑').click();assert.equal(await p.locator('#field-name').inputValue(),'保留甲输入');
  assert.deepEqual(await capture(p,'record-reload-continued'),before);await btn(p,'载入当前节点').click();await btn(p,'放弃并切换').click();
  assert.equal(await p.locator('#field-name').inputValue(),'乙');await p.getByText('正在编辑：乙',{exact:true}).waitFor();await p.locator('#field-name').fill('乙已更新');
  await btn(p,'更新当前记录').click();await p.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();const after=await capture(p,'record-reload-saved');
  assert.equal(after.workspace.records.find(r=>r.id==='person:a').fields.name,'甲');assert.equal(after.workspace.records.find(r=>r.id==='person:b').fields.name,'乙已更新');assert.deepEqual(lengths(after),{past:lengths(before).past+1,future:0});
  await btn(p,'关闭编辑面板').click();await btn(p,'撤销').click();await waitState(p,before.workspace);const undone=await capture(p,'record-reload-undo');assert.deepEqual(lengths(undone),{past:lengths(before).past,future:1});
  await btn(p,'重做').click();await waitState(p,after.workspace);const redone=await capture(p,'record-reload-redo');assert.deepEqual(lengths(redone),lengths(after));
}
async function runPositionView(p){
  await open(p);await pick(p,'node:a:first');await btn(p,'移动此节点显示').click();const before=await capture(p,'position-view-before');
  await p.getByLabel('横坐标',{exact:true}).fill('321');await p.getByLabel('纵坐标',{exact:true}).fill('654');
  await p.getByLabel('当前视图',{exact:true}).selectOption('view:other');await p.getByRole('dialog',{name:'未应用的编辑'}).waitFor();
  assert.equal(await p.getByLabel('当前视图',{exact:true}).inputValue(),'view:layers');await btn(p,'继续编辑').click();assert.equal(await p.getByLabel('横坐标',{exact:true}).inputValue(),'321');
  await btn(p,'关闭编辑面板').click();await p.getByRole('dialog',{name:'未应用的编辑'}).waitFor();await btn(p,'继续编辑').click();assert.equal(await p.getByLabel('纵坐标',{exact:true}).inputValue(),'654');
  assert.deepEqual(await capture(p,'position-view-continued'),before);await p.getByLabel('当前视图',{exact:true}).selectOption('view:other');await btn(p,'放弃并切换').click();
  assert.equal(await p.getByLabel('当前视图',{exact:true}).inputValue(),'view:other');await p.getByRole('complementary',{name:'研究编辑器'}).waitFor({state:'hidden'});assert.deepEqual(await capture(p,'position-view-discarded'),before);
}
async function runPositionCommit(p){
  await open(p);await pick(p,'node:a:first');await btn(p,'移动此节点显示').click();const before=await capture(p,'position-save-before');
  await p.getByLabel('横坐标',{exact:true}).fill('321');await p.getByLabel('纵坐标',{exact:true}).fill('654');await btn(p,'固定位置').click();
  await p.waitForFunction(async()=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),v=await h.readWorkspaceHistoryCache('workspace:'+new URL(location.href).searchParams.get('workspace'));return (await w.materializeWorkspace(w.workspaceFromLocalSession(v.workspace))).views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:first').position.x===321;});
  const after=await capture(p,'position-save-after');assert.deepEqual(after.workspace.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:first').position,{x:321,y:654});assert.deepEqual(lengths(after),{past:lengths(before).past+1,future:0});
  await btn(p,'关闭编辑面板').click();await btn(p,'撤销').click();await waitState(p,before.workspace);const undone=await capture(p,'position-save-undo');assert.deepEqual(lengths(undone),{past:lengths(before).past,future:1});await btn(p,'重做').click();await waitState(p,after.workspace);const redone=await capture(p,'position-save-redo');assert.deepEqual(lengths(redone),lengths(after));
}
async function runContextMatrix(p){
  await open(p);await btn(p,'研究语境').click();await btn(p,'新建专题').click();await p.getByLabel('专题名称').fill('专题原稿');await btn(p,'编辑高级引用').click();
  const initial=JSON.parse(await p.getByLabel('专题资源').inputValue());initial.context.macroAnchorIds=['person:a','person:b'];await p.getByLabel('专题资源').fill(JSON.stringify(initial,null,2));
  await btn(p,'保存专题').click();await btn(p,'编辑专题 JSON').waitFor();const before=await capture(p,'context-matrix-before');
  const contextSelect=p.getByLabel('专题',{exact:true}),originalContext=await contextSelect.inputValue();await btn(p,'编辑专题').click();await p.getByLabel('专题名称').fill('专题切换草稿');
  await contextSelect.selectOption('');await p.getByRole('dialog',{name:'未应用的编辑'}).waitFor();await btn(p,'继续编辑').click();assert.equal(await contextSelect.inputValue(),originalContext);assert.equal(await p.getByLabel('专题名称').inputValue(),'专题切换草稿');
  await contextSelect.selectOption('');await btn(p,'放弃并切换').click();assert.equal(await contextSelect.inputValue(),'');await contextSelect.selectOption(originalContext);await btn(p,'编辑专题 JSON').waitFor();
  for(const mode of ['表单','JSON'])for(const target of ['新建专题','编辑专题','编辑专题 JSON']){
    await btn(p,mode==='表单'?'编辑专题':'编辑专题 JSON').click();let value;
    if(mode==='表单'){await p.getByLabel('专题名称').fill('保留表单输入');value='保留表单输入';}
    else{const text=JSON.parse(await p.getByLabel('专题资源').inputValue());text.context.label='保留JSON输入';value=JSON.stringify(text,null,2);await p.getByLabel('专题资源').fill(value);}
    await btn(p,target).click();await p.getByRole('dialog',{name:'未应用的编辑'}).waitFor();await btn(p,'继续编辑').click();
    assert.equal(await (mode==='表单'?p.getByLabel('专题名称'):p.getByLabel('专题资源')).inputValue(),value);
    await btn(p,target).click();await btn(p,'放弃并切换').click();await btn(p,'取消').click();assert.deepEqual(await capture(p,'context-'+mode+'-'+target),before);
  }
  assert.deepEqual(await capture(p,'context-matrix-cancelled'),before);await btn(p,'编辑专题 JSON').click();const textarea=p.getByLabel('专题资源');await textarea.fill('');
  assert.equal(await textarea.count(),1);await btn(p,'关闭编辑面板').click();await p.getByRole('dialog',{name:'未应用的编辑'}).waitFor();await btn(p,'继续编辑').click();assert.equal(await textarea.inputValue(),'');await btn(p,'新建专题').click();await p.getByRole('dialog',{name:'未应用的编辑'}).waitFor();await btn(p,'继续编辑').click();assert.equal(await textarea.inputValue(),'');
  await btn(p,'保存专题').click();await p.getByRole('alert').waitFor();assert.equal(await textarea.inputValue(),'');await btn(p,'取消').click();assert.deepEqual(await capture(p,'context-empty-failed'),before);
  await btn(p,'编辑专题').click();await p.getByLabel('专题名称').fill('专题已保存');await btn(p,'保存专题').click();await p.waitForFunction(async()=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),v=await h.readWorkspaceHistoryCache('workspace:'+new URL(location.href).searchParams.get('workspace'));return (await w.materializeWorkspace(w.workspaceFromLocalSession(v.workspace))).contexts?.some(c=>c.context.label==='专题已保存');});const after=await capture(p,'context-saved');assert.deepEqual(lengths(after),{past:lengths(before).past+1,future:0});
  await btn(p,'关闭编辑面板').click();await btn(p,'撤销').click();await waitState(p,before.workspace);const undone=await capture(p,'context-undo');assert.deepEqual(lengths(undone),{past:lengths(before).past,future:1});await btn(p,'重做').click();await waitState(p,after.workspace);const redone=await capture(p,'context-redo');assert.deepEqual(lengths(redone),lengths(after));
}async function runRecordStale(p){
  await open(p);await p.getByLabel('搜索知识对象').fill('甲');await btn(p,'甲').click();await btn(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
  await p.locator('#field-name').fill('本页未提交');const q=await p.context().newPage();q.setDefaultTimeout(15000);
  try{await q.goto(p.url());await ready(q);await rename(q,'甲','另一页更新');const newer=await capture(q,'record-stale-other');await btn(p,'更新当前记录').click();
    await p.getByRole('status').filter({hasText:'当前输入仍保留'}).waitFor();assert.equal(await p.locator('#field-name').inputValue(),'本页未提交');
    assert.deepEqual(await capture(p,'record-stale-after'),newer);
  }finally{await q.close();}
}async function runPositionDiscard(p){
  await open(p);await pick(p,'node:a:first');await btn(p,'移动此节点显示').click();const before=await capture(p,'position-discard-before');
  await p.getByLabel('横坐标',{exact:true}).fill('321');await pick(p,'node:b:first');await p.getByRole('dialog',{name:'未应用的编辑'}).waitFor();await btn(p,'放弃并切换').click();
  await p.getByRole('complementary',{name:'研究编辑器'}).waitFor({state:'hidden'});assert.deepEqual(await capture(p,'position-discard-after'),before);
  await pick(p,'node:a:first');await btn(p,'移动此节点显示').click();await p.getByLabel('横坐标',{exact:true}).fill('321');await btn(p,'关闭编辑面板').click();
  await p.getByRole('dialog',{name:'未应用的编辑'}).waitFor();await btn(p,'继续编辑').click();assert.equal(await p.getByLabel('横坐标',{exact:true}).inputValue(),'321');
  await btn(p,'关闭编辑面板').click();await btn(p,'放弃并关闭').click();await p.getByRole('complementary',{name:'研究编辑器'}).waitFor({state:'hidden'});assert.deepEqual(await capture(p,'position-close-discard'),before);
}
async function runProjectDraft(p){
  await open(p);await p.getByLabel('搜索知识对象').fill('甲');await btn(p,'甲').click();await btn(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();await p.locator('#field-name').fill('项目切换草稿');
  const before=await capture(p,'project-draft-before');await btn(p,'项目文件').click();await btn(p,'打开项目').click();const dialog=p.getByRole('dialog',{name:'未保存的修改'});await dialog.waitFor();
  await btn(dialog,'取消').click();assert.equal(await p.locator('#field-name').inputValue(),'项目切换草稿');assert.deepEqual(await capture(p,'project-draft-cancel'),before);
  await btn(p,'打开项目').click();const previous=new URL(p.url()).searchParams.get('workspace'),stale=p.waitForEvent('filechooser');await btn(dialog,'放弃草稿并打开').click();const pending=await stale;
  await p.locator('#field-name').fill('选择文件后的新草稿');await pending.setFiles(input);await p.getByRole('alert').filter({hasText:'选择文件时发生变化'}).waitFor();assert.equal(await p.locator('#field-name').inputValue(),'选择文件后的新草稿');assert.deepEqual(await capture(p,'project-draft-picker-stale'),before);
  await btn(p,'打开项目').click();const chooser=p.waitForEvent('filechooser');await btn(dialog,'放弃草稿并打开').click();await(await chooser).setFiles(input);
  await p.waitForFunction(value=>new URL(location.href).searchParams.get('workspace')!==value,previous);await p.getByText('样式移层历史测试',{exact:true}).waitFor();await p.getByRole('complementary',{name:'研究编辑器'}).waitFor({state:'hidden'});const after=await capture(p,'project-draft-opened');assert.deepEqual(after.workspace,fixture);
}async function runUnchanged(p){
  await open(p);const before=await capture(p,'unchanged-before');await p.getByLabel('搜索知识对象').fill('甲');await btn(p,'甲').click();await btn(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
  await p.locator('#field-name').fill('甲');await btn(p,'关闭编辑面板').click();await p.getByRole('complementary',{name:'研究编辑器'}).waitFor({state:'hidden'});assert.equal(await p.getByRole('dialog',{name:'未应用的编辑'}).count(),0);
  await pick(p,'node:a:first');await btn(p,'移动此节点显示').click();const x=p.getByLabel('横坐标',{exact:true}),initial=await x.inputValue();await x.fill('123');await x.fill(initial);await btn(p,'关闭编辑面板').click();await p.getByRole('complementary',{name:'研究编辑器'}).waitFor({state:'hidden'});assert.equal(await p.getByRole('dialog',{name:'未应用的编辑'}).count(),0);
  await btn(p,'研究语境').click();await btn(p,'新建专题').click();const label=p.getByLabel('专题名称'),original=await label.inputValue();await label.fill('临时');await label.fill(original);await btn(p,'新建专题').click();assert.equal(await p.getByRole('dialog',{name:'未应用的编辑'}).count(),0);assert.deepEqual(await capture(p,'unchanged-after'),before);
}async function runInlinePosition(p){
  await open(p);await p.getByLabel('搜索知识对象').fill('甲');await btn(p,'甲').click();await btn(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();const before=await capture(p,'inline-position-before');
  await p.getByLabel('横坐标',{exact:true}).fill('23');await p.getByLabel('搜索知识对象').fill('乙');await btn(p,'乙').click();await p.getByRole('dialog',{name:'未应用的编辑'}).waitFor();await btn(p,'继续编辑').click();
  assert.equal(await p.getByLabel('横坐标',{exact:true}).inputValue(),'23');await p.getByText('正在编辑：甲',{exact:true}).waitFor();assert.deepEqual(await capture(p,'inline-position-continued'),before);
  await p.getByLabel('搜索知识对象').fill('乙');await btn(p,'乙').click();await btn(p,'放弃并切换').click();await p.getByText('正在编辑：甲',{exact:true}).waitFor();assert.deepEqual(await capture(p,'inline-position-discarded'),before);
}
async function runFreeRecord(p){
  await open(p);const before=await capture(p,'free-record-before');await btn(p,'记录').click();await p.locator('#field-name').fill('独立新记录');await btn(p,'创建新记录').click();
  await p.getByRole('status').filter({hasText:'已创建节点'}).waitFor();const after=await capture(p,'free-record-after');assert.equal(after.workspace.records.filter(r=>r.fields.name==='独立新记录').length,1);assert.deepEqual(lengths(after),{past:lengths(before).past+1,future:0});
  await btn(p,'关闭编辑面板').click();await btn(p,'撤销').click();await waitState(p,before.workspace);await capture(p,'free-record-undo');await btn(p,'重做').click();await waitState(p,after.workspace);await capture(p,'free-record-redo');
}async function runPickerPosition(p){
  await open(p);await pick(p,'node:a:first');await btn(p,'移动此节点显示').click();const before=await capture(p,'picker-position-before');const field=p.getByLabel('横坐标',{exact:true});await field.fill('123');
  await btn(p,'项目文件').click();await btn(p,'打开项目').click();const chooser=p.waitForEvent('filechooser');await btn(p.getByRole('dialog',{name:'未保存的修改'}),'放弃草稿并打开').click();const picked=await chooser;
  await field.fill('456');await picked.setFiles(input);await p.getByRole('alert').filter({hasText:'选择文件时发生变化'}).waitFor();assert.equal(await field.inputValue(),'456');assert.deepEqual(await capture(p,'picker-position-stale'),before);
}
async function runPickerContext(p){
  await open(p);await btn(p,'研究语境').click();await btn(p,'新建专题').click();const before=await capture(p,'picker-context-before');const field=p.getByLabel('专题名称');await field.fill('第一稿');
  await btn(p,'项目文件').click();await btn(p,'打开项目').click();const chooser=p.waitForEvent('filechooser');await btn(p.getByRole('dialog',{name:'未保存的修改'}),'放弃草稿并打开').click();const picked=await chooser;
  await field.fill('第二稿');await picked.setFiles(input);await p.getByRole('alert').filter({hasText:'选择文件时发生变化'}).waitFor();assert.equal(await field.inputValue(),'第二稿');assert.deepEqual(await capture(p,'picker-context-stale'),before);
}(async()=>{fs.mkdirSync(dir,{recursive:true});await prepareInput();const b=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});let failures=0;for(const [name,fn] of [['record',runRecord],['position',runPosition],['context',runContext],['record-reload',runRecordReload],['record-stale',runRecordStale],['position-view',runPositionView],['position-commit',runPositionCommit],['position-discard',runPositionDiscard],['project-draft',runProjectDraft],['unchanged',runUnchanged],['inline-position',runInlinePosition],['free-record',runFreeRecord],['picker-position',runPickerPosition],['picker-context',runPickerContext],['context-matrix',runContextMatrix]]){const c=await b.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});await c.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const p=await c.newPage();p.setDefaultTimeout(15000);try{await fn(p);console.log('PASS',name)}catch(e){failures++;console.log('FAIL',name,e.stack);await p.screenshot({path:path.join(dir,name+'-failure.png')});}finally{await c.close();}}await b.close();if(failures)process.exitCode=1;})().catch(e=>{console.error(e);process.exitCode=1});
