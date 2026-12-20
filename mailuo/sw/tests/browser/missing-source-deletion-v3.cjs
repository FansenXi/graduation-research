'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const dir=process.env.MAILUO_BROWSER_EVIDENCE,base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';if(!dir)throw Error('MAILUO_BROWSER_EVIDENCE is required');fs.mkdirSync(dir,{recursive:true});
const button=(p,name)=>p.getByRole('button',{name,exact:true}),sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
fixture.formatVersion='0.5.3';fixture.exchange={format:'mailuo-exchange',version:1};fixture.views.pop();
fixture.schema.relationTypes.push({id:'fixture.binary',version:1,label:'二元关系',roles:{source:{min:1,max:1},target:{min:1,max:1}},fields:[{id:'alias',dataType:'string'}]});
fixture.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
fixture.relations[0].roles.recipient=['person:c'];fixture.relations[0].fields.alias='多角色通信';
fixture.relations.push({id:'relation:binary',typeId:'fixture.binary',schemaVersion:1,roles:{source:['person:a'],target:['person:b']},fields:{alias:'甲乙二元关系'}});
const view=fixture.views[0],config=view.authoredDisplay;config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:240,y:20}},{id:'node:c:people',entityId:'person:c',layerId:'layer:people',position:{x:240,y:120}});
for(const display of config.relationDisplays){const role=display.branches.find(branch=>branch.role==='recipient');role.participantId='person:c';role.nodeDisplayId=display.layerId==='layer:letters'?'node:c:letters':'node:c:people';}
for(const layer of ['letters','people'])config.relationDisplays.push({id:`display:binary:${layer}`,relationId:'relation:binary',layerId:`layer:${layer}`,branches:[{id:'source',role:'source',participantId:'person:a',nodeDisplayId:`node:a:${layer}`},{id:'target',role:'target',participantId:'person:b',nodeDisplayId:`node:b:${layer}`} ]});
config.relationDisplays.push({id:'display:partial',relationId:'relation:letter',layerId:'layer:letters',branches:[{id:'sender',role:'sender',participantId:'person:a',nodeDisplayId:'node:a:letters'}]});
config.transitions=[{id:'route:a',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},{id:'route:b',upperNodeDisplayId:'node:b:letters',lowerNodeDisplayId:'node:b:people'}];
view.authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#112233'}},{nodeDisplayId:'node:b:people',style:{fill:'#445566'}},{nodeDisplayId:'node:a:people',style:{fill:'#778899'}}]},edge:{displays:[{displayId:'display:letter:letters',branches:[{branchId:'sender',style:{color:'#aa0000'}},{branchId:'recipient',style:{color:'#00aa00'}}]},{displayId:'display:letter:people',branches:[{branchId:'sender',style:{color:'#0000aa'}}]},{displayId:'display:binary:people',branches:[{branchId:'target',style:{color:'#aaaa00'}}]},{displayId:'display:partial',style:{color:'#cc22aa'}}]}};
fixture.sourceVersions=[{sourceId:'source:letter',versionId:'version:one',label:'校订版',pages:[{pageId:'page:1',text:'甲乙通信记录'}]}];
fixture.citations=[{id:'citation:binary',target:{kind:'relation',id:'relation:binary'},locator:{sourceId:'source:letter',versionId:'version:one',pageId:'page:1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified'},{id:'citation:multi',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'version:one',pageId:'page:1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified'},{id:'citation:record',target:{kind:'record',id:'person:a'},locator:{sourceId:'source:letter',versionId:'version:one',pageId:'page:1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified'}];
async function prepare(){const codec=await import('../../dist/project-files/src/index.js'),bytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(fixture)),{name:'多选删除专项',sourceName:'fixture.json'}));fs.writeFileSync(path.join(dir,'input.mlproj'),bytes,{flag:'wx'});fs.writeFileSync(path.join(dir,'expected-input.json'),JSON.stringify(fixture,null,2),{flag:'wx'});console.log('INPUT SHA256',sha(bytes));return bytes;}
async function state(p){return p.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace'),h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache(key);return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace)),history:JSON.parse(x.history.serialized).state};});}
async function capture(p,name){const value=await state(p);fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(value,null,2),{flag:'wx'});await p.screenshot({path:path.join(dir,name+'.png')});return value;}
async function waitFor(p,predicate,message){const end=Date.now()+20000;while(Date.now()<end){const v=await state(p);if(predicate(v))return v;await p.waitForTimeout(100);}throw Error(message);}
async function ready(p){await p.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await p.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot()?.animating);}
async function open(p,input){await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();await button(p,'项目文件').click();const chosen=p.waitForEvent('filechooser');await button(p,'打开项目').click();const warn=p.getByRole('dialog',{name:'未保存的修改'});if(await warn.isVisible())await button(warn,'切换并打开').click();await(await chosen).setFiles({name:'input.mlproj',mimeType:'application/zip',buffer:input});await p.getByText('多选删除专项',{exact:true}).waitFor();await button(p,'项目文件').click();await ready(p);}
async function pick(p,id,add=false){const rid=JSON.stringify(['node-display','view:layers',id]);await p.waitForFunction(value=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId===value&&node.screen.inFront&&node.frame?.weight>.99),rid);const pt=await p.evaluate(value=>window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===value).screen,rid),box=await p.locator('.spatial-canvas-host canvas').first().boundingBox();if(add)await p.keyboard.down('Control');await p.mouse.click(box.x+pt.x,box.y+pt.y);if(add)await p.keyboard.up('Control');await p.waitForTimeout(300);}
async function select(p,ids){for(const [index,id] of ids.entries())await pick(p,id,index>0);const group=p.getByRole('region',{name:'选中节点操作'});await group.getByText(`${ids.length} 处显示`,{exact:false}).waitFor();return group;}
async function undoRedo(p,before,after,prefix){
  await button(p,'撤销').click();await waitFor(p,s=>JSON.stringify(s.workspace)===JSON.stringify(before.workspace),'undo mismatch');
  const undo=await capture(p,prefix+'-undo');assert.deepEqual(undo.history.past,before.history.past);
  assert.equal(undo.history.future.length,before.history.future.length+1);
  await button(p,'重做').click();await waitFor(p,s=>JSON.stringify(s.workspace)===JSON.stringify(after.workspace),'redo mismatch');
  const redo=await capture(p,prefix+'-redo');assert.deepEqual(redo.history.past,after.history.past);assert.deepEqual(redo.history.future,after.history.future);
}
fixture.schema.recordTypes[0].fields.push({id:'evidence',dataType:'array'});
fixture.records[0].fields.evidence=['source:not-declared'];
for(const id of ['citation:record','citation:binary','citation:multi']){
  const citation=fixture.citations.find(item=>item.id===id);citation.status='unverified';
  fixture.citations.push({...structuredClone(citation),id:'valid:'+id});
  citation.originalLocator={...citation.locator,sourceId:'source:missing-original',versionId:'old-version',pageId:'old-page',excerpt:'旧证'};
  citation.history=[{...citation.locator,sourceId:'source:missing-history',versionId:'past-version',pageId:'past-page',excerpt:'旧文'}];
  citation.locator={...citation.locator,sourceId:'source:missing-current',versionId:'current-version',pageId:'current-page'};
}
async function checkPreview(p,review,before,name){
  await review.getByText(/找不到来源：source:missing-original/).first().waitFor();
  const text=await review.innerText();fs.writeFileSync(path.join(dir,name+'-preview.txt'),text);
  assert.match(text,/保留来源：[^\n]*通信来源/);assert.match(text,/找不到来源：[^\n]*source:missing-original/);
  assert.match(text,/source:missing-current/);assert.match(text,/source:missing-history/);assert.match(text,/原始定位/);assert.match(text,/历史定位 1/);
  assert.match(text,/old-page/);assert.match(text,/past-page/);assert.doesNotMatch(text,/保留来源：[^\n]*source:missing/);
  assert.doesNotMatch(text,/source:not-declared/);assert.deepEqual(await capture(p,name+'-preview'),before);
}
async function single(p,input){
  await open(p,input);await p.getByLabel('搜索知识对象').fill('甲');await button(p,'甲').click();
  const before=await capture(p,'single-before'),region=p.getByRole('region',{name:'选中节点操作'});
  if(!await button(region,'删除共享记录').isVisible())await p.getByRole('button',{name:/^共享记录 · \d+ 处$/}).click();await button(region,'删除共享记录').click();const review=p.getByRole('region',{name:'删除确认'});
  await button(review,'确认删除').waitFor();await checkPreview(p,review,before,'single');await button(review,'取消').click();assert.deepEqual(await state(p),before);
  if(!await button(region,'删除共享记录').isVisible())await p.getByRole('button',{name:/^共享记录 · \d+ 处$/}).click();await button(region,'删除共享记录').click();await button(review,'确认删除').click();
  const after=await waitFor(p,s=>!s.workspace.records.some(r=>r.id==='person:a'),'record not deleted');
  assert.equal(after.history.past.length,before.history.past.length+1);assert.deepEqual(after.workspace.sources,before.workspace.sources);
  assert.deepEqual(after.workspace.sourceVersions,before.workspace.sourceVersions);await capture(p,'single-after');await undoRedo(p,before,after,'single');
}
async function batch(p,input){
  await open(p,input);const before=await capture(p,'batch-before'),selection=await select(p,['node:a:letters','node:b:people']);
  await button(selection,'删除共享节点').click();const review=p.getByRole('dialog',{name:'选区删除预览'});
  await button(review,'确认删除节点').waitFor();await checkPreview(p,review,before,'batch');await button(review,'取消').click();assert.deepEqual(await state(p),before);
  await button(selection,'删除共享节点').click();await button(review,'确认删除节点').click();
  const after=await waitFor(p,s=>!s.workspace.records.some(r=>r.id==='person:a'||r.id==='person:b'),'batch not deleted');
  assert.equal(after.history.past.length,before.history.past.length+1);assert.deepEqual(after.workspace.sources,before.workspace.sources);
  assert.deepEqual(after.workspace.sourceVersions,before.workspace.sourceVersions);await capture(p,'batch-after');await undoRedo(p,before,after,'batch');
}
async function relation(p,input){
  await open(p,input);await p.getByText('查找可见关系',{exact:true}).click();await p.getByLabel('按名称查找可见关系').fill('多角色通信');
  await p.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();await p.getByRole('region',{name:'关系详情'}).waitFor();
  const before=await capture(p,'relation-before');await button(p,'删除共享关系').click();const review=p.getByRole('region',{name:'删除确认'});
  await button(review,'确认删除').waitFor();await checkPreview(p,review,before,'relation');await button(review,'取消').click();assert.deepEqual(await state(p),before);
  await button(p,'删除共享关系').click();await button(review,'确认删除').click();
  const after=await waitFor(p,s=>!s.workspace.relations.some(r=>r.id==='relation:letter'),'relation not deleted');
  assert.equal(after.history.past.length,before.history.past.length+1);assert.deepEqual(after.workspace.records,before.workspace.records);
  assert.deepEqual(after.workspace.sources,before.workspace.sources);assert.deepEqual(after.workspace.sourceVersions,before.workspace.sourceVersions);
  await capture(p,'relation-after');await undoRedo(p,before,after,'relation');
}
async function relationOnly(p,missing){
  const variant=structuredClone(fixture);
  delete variant.relations[0].fields.source_id;
  variant.citations=variant.citations.filter(c=>c.target.id!=='relation:letter'||c.id==='citation:multi');
  const citation=variant.citations.find(c=>c.id==='citation:multi');
  delete citation.originalLocator;delete citation.history;
  citation.locator.sourceId=missing?'source:only-missing':'source:letter';
  const codec=await import('../../dist/project-files/src/index.js');
  const input=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(variant)),{name:'多选删除专项',sourceName:'variant.json'}));
  const name=missing?'relation-only-missing':'relation-only-present';
  fs.writeFileSync(path.join(dir,name+'.mlproj'),input,{flag:'wx'});console.log('INPUT',name,sha(input));
  await open(p,input);await p.getByText('查找可见关系',{exact:true}).click();
  await p.getByLabel('按名称查找可见关系').fill('多角色通信');
  await p.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();
  await p.getByRole('region',{name:'关系详情'}).waitFor();
  const before=await capture(p,name+'-before');await button(p,'删除共享关系').click();
  const review=p.getByRole('region',{name:'删除确认'});await button(review,'确认删除').waitFor();
  const text=await review.innerText();fs.writeFileSync(path.join(dir,name+'-preview.txt'),text);
  if(missing){assert.match(text,/找不到来源：source:only-missing/);assert.doesNotMatch(text,/保留来源：/);}
  else{assert.match(text,/保留来源：[^\n]*通信来源/);assert.doesNotMatch(text,/找不到来源：/);}
  assert.deepEqual(await capture(p,name+'-preview'),before);await button(review,'取消').click();assert.deepEqual(await state(p),before);
  await button(p,'删除共享关系').click();await button(review,'确认删除').click();
  const after=await waitFor(p,s=>!s.workspace.relations.some(r=>r.id==='relation:letter'),'relation not deleted');
  assert.equal(after.history.past.length,before.history.past.length+1);assert.deepEqual(after.workspace.sources,before.workspace.sources);
  await capture(p,name+'-after');await undoRedo(p,before,after,name);
}
async function run(){
  const input=await prepare(),browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});let failures=0;
  try{for(const [name,fn] of [['single',single],['batch',batch],['relation',relation],['relation-only-missing',p=>relationOnly(p,true)],['relation-only-present',p=>relationOnly(p,false)]]){
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
    await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    const p=await context.newPage();p.setDefaultTimeout(15000);
    try{await fn(p,input);console.log('PASS',name);}catch(error){failures++;console.error('FAIL',name,error.stack);await p.screenshot({path:path.join(dir,name+'-failure.png')});fs.writeFileSync(path.join(dir,name+'-body.txt'),await p.locator('body').innerText(),{flag:'wx'});}finally{await context.close();}
  }}finally{await browser.close();}if(failures)process.exitCode=1;
}
run().catch(error=>{console.error(error);process.exitCode=1;});
