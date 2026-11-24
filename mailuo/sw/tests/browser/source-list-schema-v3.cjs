'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/',dir=process.env.MAILUO_BROWSER_EVIDENCE;
if(!dir)throw Error('MAILUO_BROWSER_EVIDENCE is required');fs.mkdirSync(dir,{recursive:true});
const btn=(root,name)=>root.getByRole('button',{name,exact:true}),sha=data=>crypto.createHash('sha256').update(data).digest('hex');
const fixed=`自定义记录与关系类型显式声明不同名称的来源列表，普通 source_ids 和 evidence 数组不重映射。来源选择保留顺序与身份，每次明确选择一项历史，可撤销/恢复；导入批次来源分配新 ID 并改写显式单值和列表。取消预览不改变工作区及历史，保存副本重开完整内容相同。`;
fs.writeFileSync(path.join(dir,'PREEXPECT.md'),fixed,{flag:'wx'});
const workspace=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/source-reference-workspace.json'),'utf8'));
workspace.id='qa:source-list';
workspace.schema.recordTypes[0].fields.push({id:'witnesses',label:'手稿依据',dataType:'source-reference-list'},
  {id:'evidence',label:'普通资料',dataType:'array'});
workspace.schema.relationTypes[0].fields.push({id:'archiveSet',label:'关系依据',dataType:'source-reference-list'});
workspace.records[0].fields.witnesses=['s','t'];workspace.records[0].fields.evidence=['s'];
workspace.relations[0].fields.archiveSet=['t','s'];
workspace.sources.push({id:'t',title:'目标旧来源',uri:'https://example.invalid/second'},
  {id:'u',title:'第三份来源',uri:'https://example.invalid/third'});
workspace.sourceVersions=[{sourceId:'s',versionId:'v1',pages:[{pageId:'p1',text:'甲乙通信记录'}]}];
workspace.citations=[{id:'citation:base',target:{kind:'relation',id:'rel:base'},
  locator:{sourceId:'s',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified'}];
const instances=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/source-reference-instances.json'),'utf8'));
instances.records[0].fields.witnesses=['s'];instances.records[0].fields.evidence=['s'];instances.relations[0].fields.archiveSet=['s'];
let input;const builtinInputs=new Map();
async function prepare(){
  const codec=await import('../../dist/project-files/src/index.js'),raw=Buffer.from(JSON.stringify(workspace,null,2));
  const manifest={format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'多来源回归',resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:sha(raw)}]};
  const bytes=Buffer.from(await codec.encodeProject({manifest,resources:new Map([['workspace.json',raw]])}));
  assert.deepEqual((await codec.decodeProject(bytes)).workspace,workspace);input=path.join(dir,'input.mlproj');
  fs.writeFileSync(input,bytes,{flag:'wx'});fs.writeFileSync(path.join(dir,'input.json'),raw,{flag:'wx'});
  fs.writeFileSync(path.join(dir,'instances.json'),JSON.stringify(instances,null,2),{flag:'wx'});
  console.log('INPUT',sha(bytes),'WORKSPACE',sha(raw),'INSTANCES',sha(Buffer.from(JSON.stringify(instances))));
  for(const pack of process.env.SOURCE_LIST_CASE&&!process.env.SOURCE_LIST_CASE.startsWith('builtin-')?[]:['history-of-science','history-seed']){
    const root=path.join(__dirname,`../../domain-packs/${pack}`),bundle=JSON.parse(fs.readFileSync(path.join(root,'manifest.json')));
    const rows=kind=>bundle.files.filter(item=>item.kind===kind).flatMap(item=>fs.readFileSync(path.join(root,item.path),'utf8').split('\n').filter(Boolean).map(JSON.parse));
    const graph={records:rows('record').filter(item=>['m:auzout','m:l1665'].includes(item.id)),
      relations:rows('relation').filter(item=>item.id==='c068'),sources:rows('source').filter(item=>item.id==='rs-a5')};
    assert.equal(graph.records.length,2);assert.equal(graph.relations.length,1);assert.deepEqual(graph.relations[0].fields.source_ids,['rs-a5']);
    const view=structuredClone(workspace.views[0]);view.authoredDisplay.nodeDisplays=[
      {id:'builtin:a:first',entityId:'m:auzout',layerId:'layer:first',position:{x:0,y:0},fixed:true},
      {id:'builtin:b:first',entityId:'m:l1665',layerId:'layer:first',position:{x:10,y:0},fixed:true},
      {id:'builtin:a:second',entityId:'m:auzout',layerId:'layer:second',position:{x:0,y:10},fixed:true}];
    view.authoredDisplay.relationDisplays=[{id:'builtin:display',relationId:'c068',layerId:'layer:first',branches:[
      {id:'source',role:'source',participantId:'m:auzout',nodeDisplayId:'builtin:a:first'},
      {id:'target',role:'target',participantId:'m:l1665',nodeDisplayId:'builtin:b:first'}]}];
    delete view.authoredStyles;
    const sample={format:'mailuo-workspace',formatVersion:'0.5.3',id:`qa:${pack}`,exchange:{format:'mailuo-exchange',version:1},
      schema:JSON.parse(fs.readFileSync(path.join(root,bundle.schemas[0]))),...graph,views:[view],
      sourceVersions:[{sourceId:'rs-a5',versionId:'test-version',pages:[{pageId:'p1',text:'测试摘录'}]}],
      citations:[{id:'builtin:citation',target:{kind:'relation',id:'c068'},locator:{sourceId:'rs-a5',versionId:'test-version',pageId:'p1',range:{start:0,end:2},excerpt:'测试'},status:'verified'}]};
    const content=Buffer.from(JSON.stringify(sample,null,2)),name=`内置样本 ${pack}`,descriptor={format:'mailuo-project',formatVersion:1,projectId:sample.id,name,
      resources:[{kind:'workspace',path:'workspace.json',size:content.length,sha256:sha(content)}]};
    const project=Buffer.from(await codec.encodeProject({manifest:descriptor,resources:new Map([['workspace.json',content]])}));
    assert.deepEqual((await codec.decodeProject(project)).workspace,sample);
    const file=path.join(dir,pack+'.mlproj'),batch=path.join(dir,pack+'-instances.json');fs.writeFileSync(file,project,{flag:'wx'});
    fs.writeFileSync(batch,JSON.stringify(graph,null,2),{flag:'wx'});builtinInputs.set(pack,{file,batch,name,sample});
    console.log('BUILTIN INPUT',pack,sha(project),'INSTANCES',sha(Buffer.from(JSON.stringify(graph,null,2))));
  }
}
async function state(p){return p.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),pair=await h.readWorkspaceHistoryCache(key);
  return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(pair.workspace)),history:JSON.parse(pair.history.serialized).state};});}
async function capture(p,name){const value=await state(p);fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(value,null,2),{flag:'wx'});
  await p.screenshot({path:path.join(dir,name+'.png')});return value;}
async function wait(p,predicate){const end=Date.now()+20000;while(Date.now()<end){const value=await state(p);if(predicate(value))return value;await p.waitForTimeout(100);}throw Error('workspace did not reach the fixed expectation');}
async function ready(p){await p.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await p.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot()?.animating);}
async function open(p,file=input,name='多来源回归'){await p.goto(new URL('?resume=1',base).href);await p.getByRole('heading',{name:'空工作区'}).waitFor();
  await btn(p,'项目文件').click();const chooser=p.waitForEvent('filechooser');await btn(p,'打开项目').click();
  const warning=p.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await btn(warning,'切换并打开').click();
  await(await chooser).setFiles(file);await p.getByText(name,{exact:true}).waitFor();await btn(p,'项目文件').click();await ready(p);}
async function editRecord(p){await p.getByLabel('搜索知识对象').fill('原甲');await btn(p,'原甲').click();await btn(p.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();}

async function recordAndRelation(p){
  await open(p);const before=await capture(p,'record-before');await editRecord(p);
  const list=p.getByRole('group',{name:'手稿依据'});assert.deepEqual(await list.locator('li').allTextContents(),['目标旧来源 · https://example.invalid/old 移除','目标旧来源 · https://example.invalid/second 移除']);
  await p.getByLabel('添加手稿依据').selectOption('u');
  const added=await wait(p,s=>JSON.stringify(s.workspace.records.find(r=>r.id==='a').fields.witnesses)===JSON.stringify(['s','t','u']));
  assert.equal(added.history.past.length,before.history.past.length+1);assert.deepEqual(added.workspace.records.find(r=>r.id==='a').fields.evidence,['s']);
  await p.getByRole('button',{name:'移除手稿依据第 2 个来源'}).click();
  const removed=await wait(p,s=>JSON.stringify(s.workspace.records.find(r=>r.id==='a').fields.witnesses)===JSON.stringify(['s','u']));
  assert.equal(removed.history.past.length,before.history.past.length+2);await capture(p,'record-edited');
  await btn(p,'撤销').click();await wait(p,s=>JSON.stringify(s.workspace)===JSON.stringify(added.workspace));
  await btn(p,'重做').click();await wait(p,s=>JSON.stringify(s.workspace)===JSON.stringify(removed.workspace));
  await btn(p,'关闭编辑面板').click();await p.getByText('查找可见关系',{exact:true}).click();
  await p.getByLabel('按名称查找可见关系').fill('原有协作');await p.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();
  const details=p.getByRole('region',{name:'选中关系'});await details.waitFor();assert.match(await details.innerText(),/目标旧来源/);
  await btn(details,'编辑该关系').click();await p.getByLabel('添加关系依据').selectOption('u');
  const relation=await wait(p,s=>JSON.stringify(s.workspace.relations.find(r=>r.id==='rel:base').fields.archiveSet)===JSON.stringify(['t','s','u']));
  assert.deepEqual(relation.workspace.relations[0].fields.source_ids,['s']);assert.deepEqual(relation.workspace.sources,before.workspace.sources);
  assert.deepEqual(relation.workspace.citations,before.workspace.citations);assert.deepEqual(relation.workspace.sourceVersions,before.workspace.sourceVersions);
  await btn(p,'撤销').click();await wait(p,s=>JSON.stringify(s.workspace)===JSON.stringify(removed.workspace));
  await btn(p,'重做').click();await wait(p,s=>JSON.stringify(s.workspace)===JSON.stringify(relation.workspace));
  await btn(p,'关闭编辑面板').click();const saved=await capture(p,'saved');await btn(p,'项目文件').click();
  const download=p.waitForEvent('download');await btn(p,'下载项目副本').click();const file=await download,dest=path.join(dir,'output.mlproj');await file.saveAs(dest);console.log('OUTPUT',sha(fs.readFileSync(dest)));
  const c=await p.context().browser().newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  try{await c.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const q=await c.newPage();q.setDefaultTimeout(15000);await open(q,dest);
    assert.deepEqual((await capture(q,'reopened')).workspace,saved.workspace);
  }finally{await c.close();}
}

async function imported(p){
  await open(p);const before=await capture(p,'import-before');await btn(p,'记录').click();await p.getByText('导入实例 JSON',{exact:true}).click();
  await p.getByLabel('实例 JSON 文件',{exact:true}).setInputFiles(path.join(dir,'instances.json'));await btn(p,'确认导入实例').waitFor();
  assert.deepEqual(await capture(p,'import-preview'),before);await btn(p,'取消导入实例').click();assert.deepEqual(await state(p),before);
  await p.getByLabel('实例 JSON 文件',{exact:true}).setInputFiles(path.join(dir,'instances.json'));await btn(p,'确认导入实例').click();
  const after=await wait(p,s=>s.workspace.records.some(r=>r.fields.name==='导入甲'));
  const a=after.workspace.records.find(r=>r.fields.name==='导入甲'),r=after.workspace.relations.find(r=>r.fields.alias==='导入协作'),s=after.workspace.sources.find(x=>x.title==='批次新来源');
  assert.ok(a&&r&&s);assert.notEqual(s.id,'s');assert.deepEqual(a.fields.witnesses,[s.id]);assert.deepEqual(a.fields.evidence,['s']);
  assert.deepEqual(r.fields.archiveSet,[s.id]);assert.deepEqual(r.fields.source_ids,['s']);assert.equal(r.fields.source_id,s.id);
  assert.deepEqual(after.workspace.sources.find(x=>x.id==='s'),before.workspace.sources.find(x=>x.id==='s'));
  await capture(p,'import-after');await btn(p,'关闭编辑面板').click();await btn(p,'撤销').click();await wait(p,s=>JSON.stringify(s.workspace)===JSON.stringify(before.workspace));
  await btn(p,'重做').click();await wait(p,s=>JSON.stringify(s.workspace)===JSON.stringify(after.workspace));
}
async function missingSource(p){
  const codec=await import('../../dist/project-files/src/index.js'),broken=structuredClone(workspace);
  broken.records[0].fields.witnesses=['missing-source'];const raw=Buffer.from(JSON.stringify(broken,null,2));
  const manifest={format:'mailuo-project',formatVersion:1,projectId:broken.id,name:'多来源回归',resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:sha(raw)}]};
  const bytes=Buffer.from(await codec.encodeProject({manifest,resources:new Map([['workspace.json',raw]])}));
  const file=path.join(dir,'missing.mlproj');fs.writeFileSync(file,bytes,{flag:'wx'});console.log('MISSING INPUT',sha(bytes));
  await open(p,file);await editRecord(p);await p.getByRole('group',{name:'手稿依据'}).locator('li').filter({hasText:'找不到来源：missing-source'}).waitFor();
  await p.getByLabel('名称 *',{exact:true}).fill('无关修改');
  const changed=await wait(p,s=>s.workspace.records.find(r=>r.id==='a').fields.name==='无关修改');
  assert.deepEqual(changed.workspace.records.find(r=>r.id==='a').fields.witnesses,['missing-source']);
  await p.getByLabel('添加手稿依据').selectOption('u');await p.getByRole('status').filter({hasText:'输入尚未生效'}).waitFor();
  assert.deepEqual(await capture(p,'missing-rejected'),changed);
  await p.getByRole('button',{name:'移除手稿依据第 1 个来源'}).click();
  const repaired=await wait(p,s=>JSON.stringify(s.workspace.records.find(r=>r.id==='a').fields.witnesses)===JSON.stringify(['u']));
  assert.equal(repaired.history.past.length,changed.history.past.length+1);await capture(p,'missing-repaired');
}
async function importConflict(p){
  await open(p);await btn(p,'记录').click();await p.getByText('导入实例 JSON',{exact:true}).click();
  await p.getByLabel('实例 JSON 文件',{exact:true}).setInputFiles(path.join(dir,'instances.json'));await btn(p,'确认导入实例').waitFor();
  const other=await p.context().newPage();other.setDefaultTimeout(15000);
  try{await other.goto(p.url());await ready(other);await other.getByLabel('搜索知识对象').fill('无关丙');await btn(other,'无关丙').click();
    await btn(other.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();await other.getByLabel('名称 *',{exact:true}).fill('其他页修改');
    const changed=await wait(other,s=>s.workspace.records.find(r=>r.id==='c').fields.name==='其他页修改');
    await btn(p,'确认导入实例').click();await p.getByRole('alert').filter({hasText:'变化'}).waitFor();
    assert.deepEqual(await capture(p,'import-conflict'),changed);
  }finally{await other.close();}
}

async function typeEditors(p){
  await open(p);await btn(p,'类型').click();await p.getByLabel('类型名称',{exact:true}).fill('新记录类型');
  await btn(p,'添加记录字段').click();await p.getByLabel('字段 2 名称',{exact:true}).fill('自定义来源');
  await p.getByLabel('字段 2 类型').selectOption('source-reference-list');await btn(p,'创建记录类型').click();
  const created=await wait(p,s=>s.workspace.schema.recordTypes.some(t=>t.label==='新记录类型'));
  const type=created.workspace.schema.recordTypes.find(t=>t.label==='新记录类型'),field=type.fields.find(f=>f.label==='自定义来源');
  assert.equal(field.dataType,'source-reference-list');assert.ok(!type.id.startsWith('history.'));assert.ok(field.id!=='source_ids');
  await p.getByLabel('名称 *',{exact:true}).fill('新节点');await p.getByLabel('添加自定义来源').selectOption('t');await btn(p,'创建新记录').click();
  const withRecord=await wait(p,s=>s.workspace.records.some(r=>r.typeId===type.id&&r.fields.name==='新节点'));
  assert.deepEqual(withRecord.workspace.records.find(r=>r.typeId===type.id).fields[field.id],['t']);await capture(p,'created-type');
  await btn(p,'关闭编辑面板').click();await btn(p,'类型').click();await p.getByText('自定义关系类型',{exact:true}).click();
  const panel=p.locator('details').filter({has:p.getByText('自定义关系类型',{exact:true})});
  await panel.getByLabel('关系类型名称').fill('新关系类型');await btn(panel,'添加关系字段').click();
  await panel.getByLabel('字段 1 名称').fill('多个原始来源');await panel.getByLabel('字段 1 类型').selectOption('source-reference-list');
  await btn(panel,'发布关系类型').click();const withRelationType=await wait(p,s=>s.workspace.schema.relationTypes.some(t=>t.label==='新关系类型'));
  const relationType=withRelationType.workspace.schema.relationTypes.find(t=>t.label==='新关系类型');assert.equal(relationType.fields[0].dataType,'source-reference-list');
  assert.ok(!relationType.id.startsWith('history.'));await capture(p,'created-relation-type');
}
async function builtin(p,pack){
  await p.goto(new URL(`?pack=${pack}`,base).href);await ready(p);
  await p.getByLabel('搜索知识对象').fill('阿德里安·奥祖');await btn(p,'阿德里安·奥祖').click();
  await p.getByText('查找可见关系',{exact:true}).click();await p.getByLabel('按名称查找可见关系').fill('奥祖');
  await btn(p.getByRole('list',{name:'可见关系与分支'}),'未命名关系 · 阿德里安·奥祖 · 1665年6月奥祖来信').click();
  const detail=p.getByRole('region',{name:'选中关系'});await detail.waitFor();
  assert.match(await detail.innerText(),/奥祖致奥尔登堡：评胡克磨镜机械/);assert.match(await detail.innerText(),/EL\/A\/5/);
  await p.screenshot({path:path.join(dir,pack+'-source.png')});
}
async function builtinActions(p,pack){
  const input=builtinInputs.get(pack);await open(p,input.file,input.name);const before=await capture(p,pack+'-before');
  const canvas=p.locator('.spatial-canvas-host canvas').first();
  async function pick(id,add){const rid=JSON.stringify(['node-display','view:qa',id]);
    await p.waitForFunction(value=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId===value&&node.screen.inFront&&node.frame?.weight>.99),rid);
    const point=await p.evaluate(value=>window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===value).screen,rid),box=await canvas.boundingBox();
    console.log('PICK',pack,id,JSON.stringify(point));
    if(add)await p.keyboard.down('Control');await p.mouse.click(box.x+point.x,box.y+point.y);if(add)await p.keyboard.up('Control');await p.waitForTimeout(300);}
  const collapse=btn(p,'收起图层列表');if(await collapse.isVisible())await collapse.click();await btn(p,'总体').click();await ready(p);
  await pick('builtin:a:first',false);await pick('builtin:b:first',true);
  const selection=p.getByRole('region',{name:'选中节点操作'});await selection.getByText('已选择 2 个节点',{exact:true}).waitFor();
  await btn(selection,'复制到图层').click();
  const panel=p.getByRole('complementary',{name:'复制节点到图层'});await panel.getByLabel('复制到').selectOption('layer:second');
  await btn(panel,'预览复制').click();const choice=panel.getByLabel(/已有相同对象或同名对象/);await choice.waitFor();
  const reuse=choice.locator('option').filter({hasText:'使用已有：'}).first();await choice.selectOption(await reuse.getAttribute('value'));
  await btn(panel,'预览复制').click();await btn(panel,'确认复制').click();await panel.waitFor({state:'hidden'});
  const copied=await wait(p,s=>s.workspace.relations.length===before.workspace.relations.length+1);
  const relation=copied.workspace.relations.find(row=>row.id!=='c068');assert.deepEqual(relation.fields.source_ids,['rs-a5']);
  assert.deepEqual(copied.workspace.sources,before.workspace.sources);assert.deepEqual(copied.workspace.sourceVersions,before.workspace.sourceVersions);
  const citation=copied.workspace.citations.find(row=>row.target.id===relation.id);assert.deepEqual(citation.locator,before.workspace.citations[0].locator);
  await capture(p,pack+'-copied');await btn(p,'撤销').click();await wait(p,s=>JSON.stringify(s.workspace)===JSON.stringify(before.workspace));
  await btn(p,'重做').click();await wait(p,s=>JSON.stringify(s.workspace)===JSON.stringify(copied.workspace));
  await btn(p,'记录').click();await p.getByText('导入实例 JSON',{exact:true}).click();
  await p.getByLabel('实例 JSON 文件',{exact:true}).setInputFiles(input.batch);await btn(p,'确认导入实例').waitFor();await btn(p,'确认导入实例').click();
  const after=await wait(p,s=>s.workspace.sources.some(source=>source.id!=='rs-a5'));
  const source=after.workspace.sources.find(item=>item.id!=='rs-a5'),importedRelation=after.workspace.relations.find(item=>item.id!=='c068'&&item.id!==relation.id);
  assert.ok(source&&importedRelation);assert.deepEqual(importedRelation.fields.source_ids,[source.id]);
  assert.deepEqual(after.workspace.sources.find(item=>item.id==='rs-a5'),before.workspace.sources[0]);
  assert.deepEqual(after.workspace.sourceVersions,before.workspace.sourceVersions);await capture(p,pack+'-imported');
  await btn(p,'关闭编辑面板').click();await btn(p,'撤销').click();await wait(p,s=>JSON.stringify(s.workspace)===JSON.stringify(copied.workspace));
  await btn(p,'重做').click();await wait(p,s=>JSON.stringify(s.workspace)===JSON.stringify(after.workspace));
}

(async()=>{await prepare();const b=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  console.log('BROWSER',b.version(),'headless SwiftShader, project filechooser');let failures=0;
  try{for(const [name,fn] of [['record-relation',recordAndRelation],['import',imported],['missing',missingSource],['import-conflict',importConflict],['type-editors',typeEditors],
    ['builtin-science',p=>builtin(p,'history-of-science')],['builtin-seed',p=>builtin(p,'history-seed')],
    ['builtin-actions-science',p=>builtinActions(p,'history-of-science')],['builtin-actions-seed',p=>builtinActions(p,'history-seed')]]){
    if(process.env.SOURCE_LIST_CASE&&process.env.SOURCE_LIST_CASE!==name)continue;
    const c=await b.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
    await c.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const p=await c.newPage();p.setDefaultTimeout(15000);
    try{await fn(p);console.log('PASS',name);}catch(error){failures++;console.error('FAIL',name,error.stack);
      try{await p.screenshot({path:path.join(dir,name+'-failure.png')});fs.writeFileSync(path.join(dir,name+'-body.txt'),await p.locator('body').innerText(),{flag:'wx'});}catch(e){console.error('CAPTURE',e.stack);}}
    finally{await c.close();}}
  }finally{await b.close();}if(failures)process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1;});
