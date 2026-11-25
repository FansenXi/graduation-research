'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const dir=process.env.MAILUO_BROWSER_EVIDENCE,base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
if(!dir)throw Error('MAILUO_BROWSER_EVIDENCE is required');
fs.mkdirSync(dir,{recursive:true});
const button=(p,name)=>p.getByRole('button',{name,exact:true}),sha=x=>crypto.createHash('sha256').update(x).digest('hex');
async function snapshot(p,name,key){
  const result=await p.evaluate(async supplied=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');
    const cacheKey=supplied||'workspace:'+new URL(location.href).searchParams.get('workspace'),pair=await h.readWorkspaceHistoryCache(cacheKey);
    return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(pair.workspace)),history:pair.history?JSON.parse(pair.history.serialized).state:null};},key);
  fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(result,null,2),{flag:'wx'});
  fs.writeFileSync(path.join(dir,name+'.txt'),await p.locator('body').innerText(),{flag:'wx'});
  await p.screenshot({path:path.join(dir,name+'.png')});return result;
}
async function ready(p){await p.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await p.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot()?.animating);}
async function waitState(p,predicate){for(let i=0;i<250;i++){const s=await p.evaluate(async()=>{const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');const x=await h.readWorkspaceHistoryCache('workspace:'+new URL(location.href).searchParams.get('workspace'));return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace)),history:x.history?JSON.parse(x.history.serialized).state:null};});if(predicate(s))return s;await p.waitForTimeout(100);}throw Error('workspace did not reach expected state');}
async function open(p,file,title='专题导航测试'){
  await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();await button(p,'项目文件').click();
  const picker=p.waitForEvent('filechooser');await button(p,'打开项目').click();const warning=p.getByRole('dialog',{name:'未保存的修改'});
  if(await warning.isVisible())await button(warning,'切换并打开').click();await(await picker).setFiles(file);
  await p.getByText(title,{exact:true}).waitFor();await button(p,'项目文件').click();await ready(p);
}
async function pick(p,id,view='view:layers'){
  const rid=JSON.stringify(['node-display',view,id]);
  await p.waitForFunction(value=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId===value&&node.screen.inFront&&node.frame?.weight>.99),rid);
  const pt=await p.evaluate(value=>window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===value).screen,rid),box=await p.locator('.spatial-canvas-host canvas').first().boundingBox();
  await p.mouse.click(box.x+pt.x,box.y+pt.y);await p.waitForTimeout(300);
}
async function makeInput(disabled=false,plain=false){
  const v=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  v.id='qa:context-navigation';v.formatVersion='0.5.3';v.exchange={format:'mailuo-exchange',version:1};
  v.schema.recordTypes[0].fields.push({id:'details',dataType:'string'});
  v.records[0].fields={name:'同名人物',details:'档案甲'};v.records[1].fields={name:'同名人物',details:'档案乙'};
  v.records.push({id:'person:c',typeId:v.records[0].typeId,schemaVersion:1,fields:{name:'隐藏成员',details:'档案丙'}});
  const view=v.views[0];delete view.semanticProjection;view.authoredDisplay.layers[1].visible=false;
  for(const node of view.authoredDisplay.nodeDisplays){if(node.id==='node:a:letters')node.position={x:0,y:0};if(node.id==='node:b:letters')node.position={x:60,y:0};}
  view.authoredDisplay.nodeDisplays.push({id:'node:a:duplicate',entityId:'person:a',layerId:'layer:letters',position:{x:-60,y:0}},
    {id:'node:b:duplicate',entityId:'person:b',layerId:'layer:letters',position:{x:120,y:0}},
    {id:'node:c:hidden',entityId:'person:c',layerId:'layer:people',position:{x:30,y:20}});
  if(disabled)view.contextProjection={levels:[{id:'closed',minScale:0,maxScale:100,contextVisible:false,sections:'none',memberships:'none',claims:false}]};
  v.views[1]={...structuredClone(view),id:'view:other',label:'另一视图'};
  if(plain)for(const item of v.views){delete item.authoredDisplay;delete item.authoredStyles;item.positions={'person:a':{x:0,y:0},'person:b':{x:60,y:0},'person:c':{x:120,y:0}};}
  const now='2026-01-01T00:00:00Z',id='context:one',section='section:members';
  const membership=(memberId,recordId,sectionId)=>({id:memberId,contextId:id,sectionId,subject:{kind:'record',id:recordId},role:'member',
    reason:'测试成员',order:0,status:'proposed',provenance:[{kind:'editorial',note:'合成数据'}],addedBy:'测试',addedAt:now});
  const one={format:'mailuo-research-context',formatVersion:'0.1',
    context:{id,typeId:'research.context',label:'专题一',focusRecordIds:[],activityRecordIds:[],claimIds:[],sourceIds:['source:letter'],
      sectionIds:[section,'section:empty','section:hidden','section:shared'],pathIds:[],anchorIds:[],viewIds:['context:view'],macroAnchorIds:['person:a','person:b'],
      status:'draft',author:'测试',version:1,createdAt:now,updatedAt:now,revisionHistory:[]},
    sections:[{id:section,contextId:id,label:'成员单元',description:'成员说明',order:0,membershipIds:['member:b','member:c']},
      {id:'section:empty',contextId:id,label:'空单元',description:'空单元自己的内容',order:1,membershipIds:[]},
      {id:'section:hidden',contextId:id,label:'筛除单元',order:2,membershipIds:[]},
      {id:'section:shared',contextId:id,label:'共享单元',order:3,membershipIds:['member:b-shared']}],
    memberships:[membership('member:b','person:b',section),membership('member:c','person:c',section),membership('member:b-shared','person:b','section:shared')],anchors:[],paths:[],
    views:[{id:'context:view',contextId:id,label:'仅乙视角',level:'activity_view',visibleSectionIds:[section],visibleMembershipIds:['member:b']}],claims:[]};
  one.context.claimIds=['claim:empty'];one.claims=[{id:'claim:empty',contextId:id,subjectIds:[],activityIds:[],statement:'空单元的研究主张',
    evidence:{sourceIds:['source:letter'],relationIds:[],note:'第 1 页'},reviewStatus:'catalogued',author:'测试',createdAt:now,provenance:[{kind:'source',id:'source:letter'}]}];
  one.episodes=[{id:'episode:empty',sectionId:'section:empty',label:'空单元问题',question:'为什么需要此单元？',membershipIds:[],claimIds:['claim:empty']}];
  const second=structuredClone(one);second.context.id='context:two';second.context.label='专题二';second.context.macroAnchorIds=['person:a'];
  second.context.sectionIds=[];second.context.viewIds=[];second.context.claimIds=[];second.sections=[];second.memberships=[];second.views=[];second.claims=[];delete second.episodes;
  const zero=structuredClone(second);zero.context.id='context:zero';zero.context.label='无关联专题';zero.context.macroAnchorIds=[];
  const anchored=structuredClone(zero);anchored.context.id='context:anchored';anchored.context.label='成员锚点专题';anchored.context.anchorIds=['anchor:member'];
  anchored.anchors=[{id:'anchor:member',contextId:'context:anchored',subject:{kind:'record',id:'person:b'},macroRecordId:'person:a',
    basis:'researcher_defined',reason:'作者明确关联',weight:1,status:'draft',provenance:[{kind:'editorial',note:'合成数据'}]}];
  v.contexts=[one,second,zero,anchored];v.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'档案证据'}]}];
  v.citations=[{id:'cite:relation',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'档案'},status:'verified'}];
  const raw=Buffer.from(JSON.stringify(v,null,2)),codec=await import('../../dist/project-files/src/index.js');
  const manifest={format:'mailuo-project',formatVersion:1,projectId:v.id,name:'专题导航测试',resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:sha(raw)}]};
  const bytes=Buffer.from(await codec.encodeProject({manifest,resources:new Map([['workspace.json',raw]])}));
  const kind=plain?'plain':disabled?'disabled':'ordinary',file=path.resolve(dir,kind+'.mlproj');fs.writeFileSync(file,bytes,{flag:'wx'});
  fs.writeFileSync(path.join(dir,kind+'.json'),raw,{flag:'wx'});
  console.log('INPUT',kind,sha(bytes),'workspace',sha(raw));return file;
}
async function ordinary(p,file,otherProject){
  await open(p,file);await p.getByLabel('搜索知识对象').fill('同名人物');
  const matches=p.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/档案甲/});
  await matches.first().waitFor();assert.equal(await matches.count(),3);
  assert.equal(await button(p,'进入专题：专题一').count(),0);
  await matches.filter({hasText:'通信 · 第 1 处（0, 0）'}).click();
  await button(p,'进入专题：专题一').waitFor();assert.equal(await button(p,'进入专题：专题一').isEnabled(),true);
  const before=await snapshot(p,'ordinary-before');
  const camera=await p.evaluate(()=>window.__spatialDebug.snapshot().camera);
  await button(p,'进入专题：专题一').waitFor();await button(p,'进入专题：专题二').waitFor();await button(p,'进入专题：成员锚点专题').waitFor();
  assert.equal(await button(p,'进入专题：无关联专题').count(),0);
  await button(p,'进入专题：成员锚点专题').click();await p.getByLabel('专题',{exact:true}).waitFor();await button(p,'返回进入专题前').click();await ready(p);
  assert.deepEqual(await snapshot(p,'ordinary-anchor-only-return'),before);
  await button(p,'进入专题：专题一').click();await button(p,'查看「空单元」').click();
  await p.getByText('空单元自己的内容',{exact:true}).waitFor();await p.getByText('空单元的研究主张',{exact:true}).waitFor();
  await p.getByText('证据定位：第 1 页',{exact:true}).waitFor();
  await button(p,'查看「空单元」').locator('..').getByText('通信来源',{exact:true}).waitFor();
  await p.getByRole('status').filter({hasText:'没有当前视图中可定位的成员'}).waitFor();
  assert.deepEqual(await snapshot(p,'ordinary-empty'),before);assert.deepEqual(await p.evaluate(()=>window.__spatialDebug.snapshot().camera),camera);
  await button(p,'查看「成员单元」').click();const section=button(p,'查看「成员单元」').locator('..');
  assert.equal(await p.evaluate(()=>window.__spatialDebug.snapshot().selectedId),'person:a');
  assert.deepEqual(await p.evaluate(()=>window.__spatialDebug.snapshot().camera),camera);
  assert.deepEqual(await snapshot(p,'ordinary-members-before-choice'),before);
  await section.getByText('当前视图没有可定位的显示').waitFor();const locations=section.getByRole('button',{name:/^定位：通信/});
  assert.equal(await locations.count(),2);await locations.last().click();await ready(p);
  const targetId=JSON.stringify(['node-display','view:layers','node:b:duplicate']);
  await p.waitForFunction(id=>{const scene=window.__spatialDebug?.diagnose(),camera=window.__spatialDebug?.snapshot()?.camera;
    const node=scene?.nodes.find(item=>item.renderId===id);return !!node&&!!camera&&node.projectionPosition.every((x,i)=>Math.abs(x-camera.target[i])<.02);},targetId);
  assert.equal(await p.evaluate(()=>window.__spatialDebug.snapshot().selectedId),'person:b');
  assert.deepEqual(await snapshot(p,'ordinary-located'),before);
  const memberCamera=await p.evaluate(()=>window.__spatialDebug.snapshot().camera);
  await button(p,'也见于「共享单元」').click();assert.equal(await button(p,'查看「共享单元」').getAttribute('aria-pressed'),'true');
  await button(p,'返回上一研究单元').click();await ready(p);
  assert.deepEqual(await p.evaluate(()=>window.__spatialDebug.snapshot().camera),memberCamera);
  assert.deepEqual(await snapshot(p,'ordinary-section-return'),before);
  await button(p,'取消').click();await p.getByLabel('研究视角').selectOption('context:view');assert.equal(await button(p,'查看「空单元」').count(),0);
  assert.equal(await button(p,'查看「筛除单元」').count(),0);assert.equal(await section.getByText('隐藏成员',{exact:true}).count(),0);
  await button(p,'编辑专题 JSON').click();const draft=p.getByLabel('专题资源');await draft.fill('{');
  await p.getByText('专题输入尚未生效',{exact:false}).waitFor();assert.deepEqual(await snapshot(p,'ordinary-invalid-draft'),before);
  await button(p,'返回进入专题前').click();const dialog=p.getByRole('dialog',{name:'未应用的编辑'});await dialog.waitFor();
  await button(dialog,'继续编辑').click();assert.equal(await draft.inputValue(),'{');assert.deepEqual(await snapshot(p,'ordinary-draft-continued'),before);
  await button(p,'返回进入专题前').click();await button(dialog,'放弃并关闭').click();await ready(p);assert.deepEqual(await snapshot(p,'ordinary-return'),before);
  assert.deepEqual(await p.evaluate(()=>window.__spatialDebug.snapshot().camera),camera);
  assert.equal(await p.evaluate(()=>window.__spatialDebug.snapshot().selectedId),'person:a');
  await button(p.getByRole('region',{name:'选中节点操作'}),'移动此节点显示').click();
  assert.equal(await p.getByLabel('横坐标',{exact:true}).inputValue(),'0');await button(p,'关闭编辑面板').click();
  await p.getByLabel('当前视图',{exact:true}).selectOption('view:other');await ready(p);
  assert.deepEqual(await snapshot(p,'ordinary-other-view'),before);assert.equal(await button(p,'返回进入专题前').count(),0);
  await pick(p,'node:a:letters','view:other');await button(p,'进入专题：专题一').click();
  await button(p,'查看「空单元」').click();await p.getByText('空单元自己的内容',{exact:true}).waitFor();
  await button(p,'返回进入专题前').click();await ready(p);assert.deepEqual(await snapshot(p,'ordinary-other-return'),before);
  await button(p,'项目文件').click();const picker=p.waitForEvent('filechooser');await button(p,'打开项目').click();
  const warning=p.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
  await(await picker).setFiles(otherProject);await waitState(p,s=>!!s.workspace.views[0].contextProjection);await ready(p);
  assert.equal(await button(p,'返回进入专题前').count(),0);await snapshot(p,'ordinary-other-project');
  console.log('PASS ordinary navigation, filtering, explicit displays and return');
}
async function closed(p,file){
  await open(p,file);await pick(p,'node:a:letters');const before=await snapshot(p,'closed-before');
  assert.equal(await button(p,'进入专题：专题一').count(),0);await button(p,'研究语境').click();await p.getByLabel('专题',{exact:true}).selectOption('context:one');
  assert.equal(await button(p,'查看「成员单元」').count(),0);assert.deepEqual(await snapshot(p,'closed-after'),before);
  console.log('PASS explicit closed projection');
}
async function plain(p,file){
  await open(p,file);await p.getByLabel('搜索知识对象').fill('同名人物');await p.getByRole('button',{name:/档案甲/}).click();
  await button(p,'进入专题：专题一').waitFor();const before=await snapshot(p,'plain-before');
  await button(p,'进入专题：专题一').click();await button(p,'查看「空单元」').click();
  await p.getByText('空单元自己的内容',{exact:true}).waitFor();await p.getByRole('status').filter({hasText:'没有可定位的成员'}).waitFor();
  await button(p,'查看「成员单元」').click();assert.equal(await p.evaluate(()=>window.__spatialDebug.snapshot().selectedId),'person:a');
  await button(p,'取消').click();const section=button(p,'查看「成员单元」').locator('..');
  await section.getByRole('button',{name:/档案乙/}).click();await p.waitForFunction(()=>window.__spatialDebug.snapshot().selectedId==='person:b');
  assert.deepEqual(await snapshot(p,'plain-located'),before);await button(p,'返回进入专题前').click();await ready(p);
  assert.equal(await p.evaluate(()=>window.__spatialDebug.snapshot().selectedId),'person:a');assert.deepEqual(await snapshot(p,'plain-return'),before);
  console.log('PASS ordinary non-authored view');
}
async function createOrdinary(p,file){
  await open(p,file);const before=await snapshot(p,'create-before');await button(p,'研究语境').click();await button(p,'新建专题').click();
  await p.getByLabel('专题名称').fill('新建导航专题');await button(p,'添加研究单元').click();
  await p.getByLabel('研究单元 1 的成员').selectOption('person:b');await p.getByLabel('关联对象（可选）').selectOption('person:a');
  await button(p,'保存专题').click();const created=await waitState(p,s=>s.workspace.contexts.some(c=>c.context.label==='新建导航专题'));
  assert.equal(created.history.past.length,before.history.past.length+1);await snapshot(p,'create-after');
  await button(p,'取消').click();await button(p,'关闭编辑面板').click();await pick(p,'node:a:letters');
  await button(p,'进入专题：新建导航专题').click();await button(p,'查看「新研究单元」').click();
  assert.equal(await button(p,'查看「新研究单元」').getAttribute('aria-pressed'),'true');
  assert.deepEqual(await snapshot(p,'create-navigation'),created);
  await button(p,'返回进入专题前').click();assert.deepEqual(await snapshot(p,'create-return'),created);
  await button(p,'撤销').click();const undone=await waitState(p,s=>JSON.stringify(s.workspace)===JSON.stringify(before.workspace));
  assert.deepEqual(undone.history.past,before.history.past);assert.equal(undone.history.future.length,1);await snapshot(p,'create-undo');
  await button(p,'重做').click();const redone=await waitState(p,s=>JSON.stringify(s.workspace)===JSON.stringify(created.workspace));
  assert.deepEqual(redone.history.past,created.history.past);assert.deepEqual(redone.history.future,created.history.future);await snapshot(p,'create-redo');
  console.log('PASS ordinary create, explicit anchor entry, history');
}
async function run(){
  const ordinaryFile=await makeInput(false),closedFile=await makeInput(true),plainFile=await makeInput(false,true);
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});console.log('EDGE',browser.version());let failures=0;
  try{for(const [name,fn] of [['ordinary',p=>ordinary(p,ordinaryFile,closedFile)],['create',p=>createOrdinary(p,ordinaryFile)],['closed',p=>closed(p,closedFile)],['plain',p=>plain(p,plainFile)]]){
    if(process.env.CONTEXT_CASE&&process.env.CONTEXT_CASE!==name)continue;
    const c=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:900},acceptDownloads:true,reducedMotion:'reduce'});await c.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    const p=await c.newPage();p.setDefaultTimeout(20000);try{await fn(p);console.log('PASS',name);}catch(e){failures++;console.error('FAIL',name,e.stack);await p.screenshot({path:path.join(dir,name+'-failure.png')}).catch(()=>{});fs.writeFileSync(path.join(dir,name+'-failure.txt'),await p.locator('body').innerText().catch(()=>''));}finally{await c.close();}
  }}finally{await browser.close();}if(failures)process.exitCode=1;
}
run().catch(e=>{console.error(e);process.exitCode=1;});
