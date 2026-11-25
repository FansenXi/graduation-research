'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE,renderer=process.env.MAILUO_RENDERER||'3d';
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const hash=data=>createHash('sha256').update(data).digest('hex');
const node=(state,id)=>state.views[0].authoredDisplay.nodeDisplays.find(item=>item.id===id);
const recordedHistory=new Map();
async function readPair(page){return page.evaluate(async()=>{
  const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),s=await h.readWorkspaceHistoryCache(key);
  return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(s.workspace)),history:s.history};
});}
async function snapshot(page){return (await readPair(page)).workspace;}
async function waitName(page,id,name){const end=Date.now()+15000;while(Date.now()<end){if((await snapshot(page)).records.find(record=>record.id===id)?.fields.name===name)return;await page.waitForTimeout(100);}throw Error(`record ${id} did not update to ${name}`);}
async function record(page,name){const {workspace:state,history}=await readPair(page);
  recordedHistory.set(name,history?JSON.parse(history.serialized).state:null);
  if(evidence){fs.writeFileSync(path.join(evidence,`${name}.json`),JSON.stringify(state,null,2),{flag:'wx'});
  fs.writeFileSync(path.join(evidence,`${name}-history.json`),JSON.stringify(history??null,null,2),{flag:'wx'});
}console.log('snapshot '+name+' sha256='+hash(JSON.stringify(state)));return state;}
async function open(page,bytes,name){
  await page.goto(new URL(`?resume=1&renderer=${renderer}`,base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
  await button(page,'项目文件').click();const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
  const warning=page.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
  await(await chooser).setFiles({name,mimeType:'application/zip',buffer:bytes});await page.getByText('复制拖动联合测试',{exact:true}).waitFor();
}
async function run(){
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.formatVersion='0.5.3';fixture.exchange={format:'mailuo-exchange',version:1};fixture.views=fixture.views.slice(0,1);
  fixture.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  const view=fixture.views[0],cfg=view.authoredDisplay;
  cfg.nodeDisplays=cfg.nodeDisplays.filter(n=>n.id!=='node:b:people');
  cfg.nodeDisplays.push({id:'node:c:people',entityId:'person:c',layerId:'layer:people',position:{x:250,y:120},fixed:true});
  delete cfg.nodeDisplays.find(n=>n.id==='node:a:letters').fixed;
  cfg.relationDisplays=cfg.relationDisplays.filter(d=>d.layerId==='layer:letters');
  view.authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{defaults:{fill:'#111111',stroke:'#222222'},layers:[{layerId:'layer:people',style:{fill:'#00aa00'}}],rules:[],
      displays:[{nodeDisplayId:'node:a:letters',style:{shape:'square',stroke:'#abcdef'}},{nodeDisplayId:'node:a:people',style:{shape:'diamond',fill:'#246810'}},{nodeDisplayId:'node:c:people',style:{shape:'circle'}}]},
    edge:{defaults:{color:'#111111',widthPx:1},layers:[{layerId:'layer:people',style:{widthPx:8}}],rules:[],
      displays:[{displayId:'display:letter:letters',style:{color:'#123456'},branches:[{branchId:'sender',style:{line:'dashed'}}]}]}};
  fixture.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙来信'}]}];
  fixture.citations=[{id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:4},excerpt:'甲乙来信'},status:'unverified'}];
  const codec=await import('../../dist/project-files/src/index.js');
  const bytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(fixture)),{name:'复制拖动联合测试',sourceName:'联合输入.json'}));
  if(evidence){fs.mkdirSync(evidence,{recursive:true});fs.writeFileSync(path.join(evidence,'input.mlproj'),bytes,{flag:'wx'});}
  console.log('renderer='+renderer+' input sha256='+hash(bytes));
  const browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
  await context.addInitScript(()=>{
    Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});
    const original=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText=function(...args){if(this.canvas.dataset.atlasCanvas&&String(args[0]).includes('通信')){
      const m=this.getTransform(),d=Math.min(2,devicePixelRatio||1);window.__integratedCamera={x:m.e/d,y:m.f/d,scale:m.a/d};}return original.apply(this,args);};
  });
  const page=await context.newPage();page.setDefaultTimeout(15000);
  page.on('pageerror',error=>console.log('PAGE_ERROR '+error));
  page.on('console',message=>{if(message.type()==='error')console.log('CONSOLE_ERROR '+message.text());});
  const requireRenderer=async(label)=>{const selector=renderer==='3d'?'.spatial-canvas-host canvas':'canvas.atlas-canvas';
    await page.locator(selector).first().waitFor({state:'visible'});
    if(renderer==='3d')await page.waitForFunction(()=>window.__spatialDebug?.ready===true);
    assert.equal(await page.locator(selector).first().isVisible(),true,`${label}: ${renderer} canvas must remain active`);};
  try{
    await open(page,bytes,'input.mlproj');await button(page,'项目文件').click();
    await requireRenderer('open');
    const initial=await record(page,'00-initial');assert.equal(Object.hasOwn(node(initial,'node:a:letters'),'fixed'),false);
    await page.getByLabel('搜索知识对象').fill('甲');await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/^甲 · 通信/}).click();
    await button(page.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();await page.locator('#field-name').fill('甲A1');
    await waitName(page,'person:a','甲A1');await button(page,'关闭编辑面板').click();
    const a1=await record(page,'01-a1');assert.equal(a1.records.find(r=>r.id==='person:a').fields.name,'甲A1');
    await requireRenderer('rename A1');
    const canvas=page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();
    const point=async(id,position)=>{
      const rid=JSON.stringify(['node-display','view:layers',id]);
      await page.waitForFunction(({renderer,rid})=>renderer==='2d'?!!window.__integratedCamera:
        window.__spatialDebug?.diagnose()?.nodes.find(n=>n.renderId===rid)?.frame?.weight>.99,{renderer,rid});
      return page.evaluate(({renderer,rid,position})=>renderer==='2d'?{x:window.__integratedCamera.x+position.x*window.__integratedCamera.scale,y:window.__integratedCamera.y+position.y*window.__integratedCamera.scale}:
        window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===rid).screen,{renderer,rid,position});
    };
    await page.waitForTimeout(700);await button(page.getByRole('navigation',{name:'工作模式'}),'移动').click();
    const box=await canvas.boundingBox(),start=await point('node:a:letters',node(a1,'node:a:letters').position);
    await page.mouse.move(box.x+start.x,box.y+start.y);await page.mouse.down();await page.mouse.move(box.x+start.x+75,box.y+start.y+45,{steps:8});await page.mouse.up();
    await page.getByRole('status').filter({hasText:'已移动 1 个节点显示'}).waitFor();const dragged=await record(page,'02-drag');
    await requireRenderer('drag');
    assert.notDeepEqual(node(dragged,'node:a:letters').position,node(a1,'node:a:letters').position);assert.equal(node(dragged,'node:a:letters').fixed,true);
    const restored=structuredClone(dragged);restored.views[0].authoredDisplay.nodeDisplays=structuredClone(a1.views[0].authoredDisplay.nodeDisplays);assert.deepEqual(restored,a1);
    if(evidence)await page.screenshot({path:path.join(evidence,'drag.png')});
    await button(page.getByRole('navigation',{name:'工作模式'}),'移动').click();if(renderer==='2d')await button(page,'总体').click();await page.waitForTimeout(1000);
    const pick=async(id,position,add)=>{const p=await point(id,position),b=await canvas.boundingBox();if(add)await page.keyboard.down('Control');await page.mouse.click(b.x+p.x,b.y+p.y);if(add)await page.keyboard.up('Control');};
    await pick('node:a:letters',node(dragged,'node:a:letters').position,false);await page.waitForTimeout(900);await pick('node:b:letters',node(dragged,'node:b:letters').position,true);
    const selection=page.getByRole('region',{name:'选中节点操作'});await selection.getByText('已选择 2 个节点',{exact:true}).waitFor();
    await requireRenderer('selection');
    const collapse=button(page,'收起图层列表');if(await collapse.isVisible())await collapse.click();await button(selection,'复制到图层').click();
    const panel=page.getByRole('complementary',{name:'复制节点到图层'});await panel.getByLabel('复制到').selectOption('layer:people');
    await button(panel,'预览复制').click();const choice=panel.getByLabel(/已有相同对象或同名对象/);await choice.waitFor();
    await requireRenderer('first preview');
    const reuse=choice.locator('option').filter({hasText:'使用已有：'}).first();await choice.selectOption(await reuse.getAttribute('value'));await button(panel,'预览复制').click();
    await requireRenderer('reuse preview');
    await button(panel,'确认复制').click();await panel.waitFor({state:'hidden'});const copied=await record(page,'03-copy');
    await requireRenderer('copy');
    const beforeView=dragged.views[0],afterView=copied.views[0],addedNodes=afterView.authoredDisplay.nodeDisplays.filter(n=>!beforeView.authoredDisplay.nodeDisplays.some(old=>old.id===n.id));
    assert.deepEqual(addedNodes.map(n=>n.entityId),['person:b']);assert.deepEqual(node(copied,'node:a:people'),node(dragged,'node:a:people'));
    for(const style of beforeView.authoredStyles.node.displays)assert.deepEqual(afterView.authoredStyles.node.displays.find(s=>s.nodeDisplayId===style.nodeDisplayId),style);
    for(const style of beforeView.authoredStyles.edge.displays)assert.deepEqual(afterView.authoredStyles.edge.displays.find(s=>s.displayId===style.displayId),style);
    assert.deepEqual(afterView.authoredStyles.node.layers,beforeView.authoredStyles.node.layers);assert.deepEqual(afterView.authoredStyles.edge.layers,beforeView.authoredStyles.edge.layers);
    assert.deepEqual(copied.records,dragged.records);assert.deepEqual(copied.sources,dragged.sources);assert.deepEqual(copied.sourceVersions,dragged.sourceVersions);
    for(const r of dragged.relations)assert.deepEqual(copied.relations.find(x=>x.id===r.id),r);
    for(const c of dragged.citations)assert.deepEqual(copied.citations.find(x=>x.id===c.id),c);
    const addedRelations=copied.relations.filter(r=>!dragged.relations.some(old=>old.id===r.id));assert.equal(addedRelations.length,1);
    const displays=afterView.authoredDisplay.relationDisplays.filter(d=>d.relationId===addedRelations[0].id);assert.equal(displays.length,1);assert.equal(displays[0].branches.length,3);
    for(const branch of displays[0].branches)assert.equal(branch.nodeDisplayId,branch.participantId==='person:a'?'node:a:people':addedNodes[0].id);
    const addedCitations=copied.citations.filter(c=>!dragged.citations.some(old=>old.id===c.id));assert.equal(addedCitations.length,1);
    assert.equal(addedCitations[0].target.id,addedRelations[0].id);assert.deepEqual(addedCitations[0].locator,dragged.citations[0].locator);
    if(evidence)await page.screenshot({path:path.join(evidence,'copy.png')});
    await page.getByLabel('搜索知识对象').fill('甲A1');await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/^甲A1 · 通信/}).click();await button(page,'记录').click();
    await page.locator('#field-name').fill('甲A2');await waitName(page,'person:a','甲A2');await button(page,'关闭编辑面板').click();
    const a2=await record(page,'04-a2');assert.equal(a2.records.find(r=>r.id==='person:a').fields.name,'甲A2');
    await requireRenderer('rename A2');
    const waitState=async expected=>{const end=Date.now()+15000;while(Date.now()<end){
      if(JSON.stringify(await snapshot(page))===JSON.stringify(expected))return;
      await page.waitForTimeout(50);
    }throw Error('workspace did not reach expected state');};
    const initialPast=recordedHistory.get('00-initial')?.past??[],finalPast=recordedHistory.get('04-a2').past;
    const normalize=entry=>{const copy=structuredClone(entry);delete copy.displacedFuture;return copy;};
    assert.equal(finalPast.length,initialPast.length+4);
    for(const [i,expected] of [copied,dragged,a1,initial].entries()){await button(page,'撤销').click();await waitState(expected);assert.deepEqual(await record(page,`undo-${i+1}`),expected);const h=recordedHistory.get(`undo-${i+1}`),count=finalPast.length-i-1;assert.deepEqual(h.past.map(normalize),finalPast.slice(0,count).map(normalize));assert.deepEqual(h.future.map(normalize),finalPast.slice(count).reverse().map(normalize));await requireRenderer(`undo ${i+1}`);}
    for(const [i,expected] of [a1,dragged,copied,a2].entries()){await button(page,'重做').click();await waitState(expected);assert.deepEqual(await record(page,`redo-${i+1}`),expected);const h=recordedHistory.get(`redo-${i+1}`),count=initialPast.length+i+1;assert.deepEqual(h.past.map(normalize),finalPast.slice(0,count).map(normalize));assert.deepEqual(h.future.map(normalize),finalPast.slice(count).reverse().map(normalize));await requireRenderer(`redo ${i+1}`);}
    console.log('PASS four ordered undo and redo snapshots');
    await button(page,'项目文件').click();const download=page.waitForEvent('download');await button(page,'下载项目副本').click();const saved=await fs.promises.readFile(await(await download).path());
    console.log('output sha256='+hash(saved));if(evidence)fs.writeFileSync(path.join(evidence,'output.mlproj'),saved,{flag:'wx'});
    const fresh=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    try{await fresh.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));const p=await fresh.newPage();p.setDefaultTimeout(15000);
      await open(p,saved,'output.mlproj');const reopened=await record(p,'05-reopened');assert.deepEqual(reopened,a2);if(evidence)await p.screenshot({path:path.join(evidence,'reopened.png')});
      console.log('PASS full project content after download and reopen via file chooser');
    }finally{await fresh.close();}
  }catch(error){
    if(evidence){
      await page.screenshot({path:path.join(evidence,'failure.png')});
      try{await record(page,'failure-state');}catch(snapshotError){console.log('FAILURE_STATE_UNAVAILABLE '+snapshotError);}
    }
    throw error;
  }finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
