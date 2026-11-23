'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const options={viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true};
const nodeKey=id=>JSON.stringify(['node-display','view:layers',id]);
async function snapshot(page){return page.evaluate(async()=>{
  const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const history=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
  const saved=await history.readWorkspaceHistoryCache(key);
  return work.materializeWorkspace(work.workspaceFromLocalSession(saved.workspace));
});}
async function waitRelation(page,id,field,value){await page.waitForFunction(async ({id,field,value})=>{
  const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),s=await h.readWorkspaceHistoryCache(key);
  const raw=await w.materializeWorkspace(w.workspaceFromLocalSession(s.workspace));return raw.relations.find(r=>r.id===id)?.fields[field]===value;
},{id,field,value});}
async function screenshot(page,name){if(evidence){fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,name)});}}
async function pick(page,id){
  const renderId=nodeKey(id);
  await page.waitForFunction(id=>window.__spatialDebug?.ready&&window.__spatialDebug.diagnose()?.nodes.some(n=>n.renderId===id&&n.screen.inFront&&n.frame?.weight>.99),renderId);
  const node=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===id),renderId);
  const box=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
  console.log(`pick ${id}: ${JSON.stringify(node.screen)} canvas ${JSON.stringify(box)}`);
  await page.mouse.click(box.x+node.screen.x,box.y+node.screen.y);
}
async function run2d(browser,original){
  const context=await browser.newContext(options);
  await context.addInitScript(()=>{
    Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});
    const proto=CanvasRenderingContext2D.prototype,paths=new WeakMap();
    const orig={clear:proto.clearRect,begin:proto.beginPath,move:proto.moveTo,line:proto.lineTo,stroke:proto.stroke,arc:proto.arc};
    const atlas=ctx=>!!ctx.canvas.dataset.atlasCanvas;
    const point=(ctx,x,y)=>{const m=ctx.getTransform(),dpr=Math.min(2,devicePixelRatio||1);return {x:(m.a*x+m.c*y+m.e)/dpr,y:(m.b*x+m.d*y+m.f)/dpr};};
    proto.clearRect=function(...args){if(atlas(this))window.__relationAtlas={nodes:[],lines:[]};return orig.clear.apply(this,args);};
    proto.beginPath=function(...args){if(atlas(this))paths.set(this,[]);return orig.begin.apply(this,args);};
    proto.moveTo=function(x,y){if(atlas(this))paths.get(this)?.push(point(this,x,y));return orig.move.call(this,x,y);};
    proto.lineTo=function(x,y){if(atlas(this))paths.get(this)?.push(point(this,x,y));return orig.line.call(this,x,y);};
    proto.arc=function(x,y,...rest){if(atlas(this))window.__relationAtlas.nodes.push(point(this,x,y));return orig.arc.call(this,x,y,...rest);};
    proto.stroke=function(...args){const points=paths.get(this);if(atlas(this)&&points?.length===2)window.__relationAtlas.lines.push({points,color:this.strokeStyle,alpha:this.globalAlpha});return orig.stroke.apply(this,args);};
  });
  const page=await context.newPage();page.setDefaultTimeout(12000);
  try{
    await page.goto(new URL('?renderer=2d',base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'项目文件').click();const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
    await(await chooser).setFiles({name:'2d-input.mlproj',mimeType:'application/zip',buffer:original});await page.getByText('关系引用测试',{exact:true}).waitFor();
    await button(page,'项目文件').click();const initial=await snapshot(page),layers=page.getByRole('group',{name:'当前视图图层'});
    assert.deepEqual(initial.views[0].authoredDisplay.relationDisplays.map(d=>[d.id,d.layerId,d.relationId]),[['display:letter:letters','layer:letters','relation:letter']]);
    assert.equal(initial.views[0].authoredStyles.edge.displays[0].style.color,'#aa3311');
    await button(layers,'隐藏「通信」').click();await button(layers,'显示「通信」').waitFor();await button(layers,'选择「人物」').click();
    await button(layers,'收起图层列表').click();await button(page,'总体').click();await page.waitForTimeout(800);
    await page.waitForFunction(()=>window.__relationAtlas?.nodes.length>=3);
    const pickNode=async index=>{
      const nodes=await page.evaluate(()=>{const unique=[];for(const p of window.__relationAtlas.nodes)if(!unique.some(n=>Math.hypot(n.x-p.x,n.y-p.y)<2))unique.push(p);return unique.sort((a,b)=>a.x-b.x);});
      assert.equal(nodes.length,3,'three fixed nodes are drawn on the target layer');const box=await page.locator('canvas.atlas-canvas').boundingBox();
      await page.mouse.click(box.x+nodes[index].x,box.y+nodes[index].y);
    };
    await button(page,'连线').click();await pickNode(0);await page.getByRole('status').filter({hasText:'请选择同一图层中的终点'}).waitFor();await pickNode(1);
    const choice=page.getByRole('dialog',{name:'选择关系'});await choice.waitFor();await choice.getByText('通信别名',{exact:false}).waitFor();await button(choice,'引用已有关系').click();
    await page.getByRole('status').filter({hasText:'已引用已有关系'}).waitFor();await button(page,'连线').click();
    const linked=await snapshot(page),displays=linked.views[0].authoredDisplay.relationDisplays,added=displays.find(d=>d.layerId==='layer:people');
    assert.equal(linked.relations.length,1);assert.equal(added.relationId,'relation:letter');
    assert.deepEqual(added.branches.map(b=>[b.role,b.participantId,b.nodeDisplayId]).sort(),[['recipient','person:b','node:b:people'],['sender','person:a','node:a:people']]);
    assert.deepEqual(displays.find(d=>d.id==='display:letter:letters'),initial.views[0].authoredDisplay.relationDisplays[0]);
    await page.getByText('查找可见关系',{exact:true}).click();await page.getByLabel('按名称查找可见关系').fill('通信别名 人物 发件人');
    await page.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();await button(page,'编辑线条样式').click();
    const panel=page.getByRole('complementary',{name:'关系线样式'});await panel.getByLabel('作用范围').selectOption('display');
    const set=async(name,value)=>{const row=panel.getByRole('group',{name:name+'属性'});await row.getByLabel(name+'值').fill(value);await button(row,'设置'+name).click();};
    await set('颜色','#147acd');await set('线宽','8');await set('不透明度','100');await button(panel,'保存样式').click();
    await panel.waitFor({state:'hidden'});await page.waitForFunction(()=>window.__relationAtlas?.lines.some(line=>line.color==='#147acd'&&line.alpha===1));
    async function assertDrawnColor(){
      const found=await page.evaluate(()=>{
        const line=window.__relationAtlas.lines.find(item=>item.color==='#147acd'&&item.alpha===1&&Math.hypot(item.points[1].x-item.points[0].x,item.points[1].y-item.points[0].y)>20);
        if(!line)return false;const canvas=document.querySelector('canvas.atlas-canvas'),ctx=canvas.getContext('2d'),dpr=Math.min(2,devicePixelRatio||1);
        const x=Math.round((line.points[0].x*.55+line.points[1].x*.45)*dpr),y=Math.round((line.points[0].y*.55+line.points[1].y*.45)*dpr);
        const pixel=ctx.getImageData(x,y,1,1).data;return pixel[0]===20&&pixel[1]===122&&pixel[2]===205;
      });assert.equal(found,true,'the actual 2D canvas line has the fixed #147acd color');
    }
    await assertDrawnColor();const styled=await snapshot(page),edge=styled.views[0].authoredStyles.edge;
    assert.equal(edge.displays.find(d=>d.displayId==='display:letter:letters').style.color,'#aa3311');
    assert.equal(edge.displays.find(d=>d.displayId===added.id).style.color,'#147acd');
    assert.deepEqual(styled.views[0].authoredDisplay.nodeDisplays,initial.views[0].authoredDisplay.nodeDisplays);
    assert.deepEqual(styled.sources,initial.sources);assert.deepEqual(styled.citations,initial.citations);
    await screenshot(page,'2d-colored-line.png');await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.equal((await snapshot(page)).views[0].authoredStyles.edge.displays.some(d=>d.displayId===added.id),false);
    await page.waitForFunction(()=>!window.__relationAtlas?.lines.some(line=>line.color==='#147acd'));
    await button(page,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    await page.waitForFunction(()=>window.__relationAtlas?.lines.some(line=>line.color==='#147acd'&&line.alpha===1));await assertDrawnColor();
    const redone=await snapshot(page);assert.equal(redone.views[0].authoredStyles.edge.displays.find(d=>d.displayId==='display:letter:letters').style.color,'#aa3311');
    assert.equal(redone.views[0].authoredStyles.edge.displays.find(d=>d.displayId===added.id).style.color,'#147acd');
    await screenshot(page,'2d-redone-line.png');console.log('PASS 2D canvas reference, actual #147acd pixel, independent first-layer style, undo/redo');
  }catch(error){await screenshot(page,'2d-failure.png');throw error;}finally{await context.close();}
}
async function run(){
  const codec=await import('../../dist/project-files/src/index.js');
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.formatVersion='0.5.2';fixture.exchange={format:'mailuo-exchange',version:1};
  fixture.schema.relationTypes[0].roles={sender:{min:1,max:1,label:'发件人'},recipient:{min:1,max:2,label:'收件人'}};
  fixture.schema.relationTypes[0].fields.push({id:'description',label:'说明',dataType:'string'});
  fixture.schema.relationTypes.push({id:'relation:default',version:1,label:'待分类关系',roles:{source:{min:1,max:1},target:{min:1,max:1}},fields:[{id:'description',label:'说明',dataType:'string'}]});
  fixture.relations[0].roles={sender:['person:a'],recipient:['person:b']};
  fixture.relations[0].fields.description='第一封独立来源信';
  fixture.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  fixture.views=fixture.views.slice(0,1);
  const config=fixture.views[0].authoredDisplay;
  config.relationDisplays=config.relationDisplays.filter(d=>d.id==='display:letter:letters');
  config.relationDisplays[0].branches=config.relationDisplays[0].branches.filter(b=>b.role!=='author');
  for(const node of config.nodeDisplays){node.position={x:node.entityId==='person:a'?50:400,y:100};node.fixed=true;}
  config.nodeDisplays.push({id:'node:c:people',entityId:'person:c',layerId:'layer:people',position:{x:700,y:100},fixed:true});
  fixture.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[{displayId:'display:letter:letters',style:{color:'#aa3311'}}]},extension:{keep:true}};
  fixture.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙来信'}]}];
  fixture.citations=[{id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:4},excerpt:'甲乙来信'},status:'unverified'}];
  const original=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(fixture)),{name:'关系引用测试',sourceName:'输入.json'}));
  if(evidence){fs.mkdirSync(evidence,{recursive:true});fs.writeFileSync(path.join(evidence,'input.mlproj'),original,{flag:'wx'});}
  console.log(`input sha256=${hash(original)}`);
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext(options);await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  const page=await context.newPage();page.setDefaultTimeout(12000);
  try{
    await page.goto(new URL('?renderer=3d',base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'项目文件').click();const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
    await(await chooser).setFiles({name:'input.mlproj',mimeType:'application/zip',buffer:original});await page.getByText('关系引用测试',{exact:true}).waitFor();
    await button(page,'项目文件').click();const before=await snapshot(page);
    assert.equal(before.relations.length,1);assert.deepEqual(before.views[0].authoredDisplay.relationDisplays.map(d=>[d.layerId,d.relationId]),[['layer:letters','relation:letter']]);
    assert.deepEqual(before.relations[0].roles,{sender:['person:a'],recipient:['person:b']});
    assert.equal(before.relations[0].typeId,'fixture.correspondence');assert.equal(before.relations[0].fields.alias,'通信别名');
    assert.equal(before.relations[0].fields.source_id,'source:letter');assert.equal(before.relations[0].fields.description,'第一封独立来源信');
    assert.deepEqual(before.sources,[{id:'source:letter',title:'通信来源'}]);
    assert.deepEqual(before.citations,[{id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:4},excerpt:'甲乙来信'},status:'unverified'}]);
    assert.deepEqual(before.views[0].authoredDisplay.nodeDisplays.map(n=>[n.id,n.entityId,n.layerId,n.position]),[
      ['node:a:letters','person:a','layer:letters',{x:50,y:100}],['node:b:letters','person:b','layer:letters',{x:400,y:100}],
      ['node:a:people','person:a','layer:people',{x:50,y:100}],['node:b:people','person:b','layer:people',{x:400,y:100}],
      ['node:c:people','person:c','layer:people',{x:700,y:100}]]);
    assert.equal(before.views[0].authoredStyles.edge.displays[0].style.color,'#aa3311');
    console.log('PASS fixture: original relation and citation; second layer has no automatic display');
    const layers=page.getByRole('group',{name:'当前视图图层'});
    await button(layers,'隐藏「通信」').click();await button(layers,'显示「通信」').waitFor();
    await button(layers,'选择「人物」').click();await button(page,'总体').click();
    await page.waitForFunction(()=>!window.__spatialDebug?.snapshot()?.animating);
    await button(layers,'收起图层列表').click();
    await page.waitForTimeout(1000);
    await button(page,'连线').click();await pick(page,'node:a:people');
    await page.getByRole('status').filter({hasText:'请选择同一图层中的终点'}).waitFor();await pick(page,'node:b:people');
    const choice=page.getByRole('dialog',{name:'选择关系'});
    try{await choice.waitFor({timeout:6000});}catch(error){
      const observed=await snapshot(page);
      if(observed.relations.length===2&&observed.views[0].authoredDisplay.relationDisplays.some(d=>d.layerId==='layer:people'&&d.relationId!=='relation:letter'))
        console.log('BASELINE RED: no choice; canvas created an independent relation in the second layer');
      throw error;
    }
    await choice.getByText('通信别名',{exact:false}).waitFor();await choice.getByText('发件人',{exact:false}).first().waitFor();
    await choice.getByText('收件人',{exact:false}).first().waitFor();
    await screenshot(page,'canvas-choice.png');
    const beforeCancel=await snapshot(page);await page.keyboard.press('Escape');
    assert.equal(await choice.isVisible(),false,'Esc closes canvas candidate choice');
    assert.equal(await button(page,'连线').getAttribute('aria-pressed'),'false','Esc exits canvas link tool');
    assert.deepEqual(await snapshot(page),beforeCancel,'Esc must not create a relation or display');
    await button(page,'连线').click();await pick(page,'node:a:people');
    await page.getByRole('status').filter({hasText:'请选择同一图层中的终点'}).waitFor();await pick(page,'node:b:people');await choice.waitFor();
    await button(choice,'取消').click();assert.equal(await choice.isVisible(),false);assert.equal(await button(page,'连线').getAttribute('aria-pressed'),'false');
    assert.deepEqual(await snapshot(page),beforeCancel,'cancel must not create a relation or display');
    await button(page,'连线').click();await pick(page,'node:a:people');await pick(page,'node:b:people');await choice.waitFor();
    await button(page,'移动').click();assert.equal(await choice.isVisible(),false,'switching tools discards the choice');
    assert.deepEqual(await snapshot(page),beforeCancel,'switching tools must not create a relation or display');await button(page,'移动').click();
    await button(page,'连线').click();await pick(page,'node:a:people');await pick(page,'node:b:people');await choice.waitFor();
    await button(layers,'展开图层列表，共 2 层').click();await button(layers,'选择「通信」').click();
    assert.equal(await choice.isVisible(),false,'switching layers discards the choice');
    assert.deepEqual(await snapshot(page),beforeCancel,'switching layers must not create a relation or display');
    await button(layers,'选择「人物」').click();await button(layers,'收起图层列表').click();await button(page,'总体').click();await page.waitForTimeout(700);
    await button(page,'连线').click();await pick(page,'node:a:people');await pick(page,'node:b:people');await choice.waitFor();
    console.log('PASS canvas Esc, cancel, tool switch and layer switch discard candidate without changes');
    await button(choice,'引用已有关系').click();
    await page.getByRole('status').filter({hasText:'已引用已有关系'}).waitFor();
    const linked=await snapshot(page),displays=linked.views[0].authoredDisplay.relationDisplays;
    assert.equal(linked.relations.length,1);assert.equal(displays.length,2);
    const added=displays.find(d=>d.layerId==='layer:people');assert.equal(added.relationId,'relation:letter');
    assert.deepEqual(added.branches.map(b=>[b.role,b.participantId,b.nodeDisplayId]).sort(),[['recipient','person:b','node:b:people'],['sender','person:a','node:a:people']]);
    assert.deepEqual(linked.citations,before.citations);assert.deepEqual(linked.sources,before.sources);
    console.log('PASS canvas reference reuses identity and creates only target display');

    await button(page,'总体').click();await page.waitForTimeout(700);
    await pick(page,'node:a:people');await page.getByRole('status').filter({hasText:'请选择同一图层中的终点'}).waitFor();await pick(page,'node:b:people');
    await choice.waitFor();await button(choice,'新建独立关系').click();await page.getByRole('status').filter({hasText:'已建立关系'}).waitFor();
    const independent=await snapshot(page);assert.equal(independent.relations.length,2);
    const other=independent.relations.find(r=>r.id!=='relation:letter');assert.ok(other);assert.notEqual(other.id,'relation:letter');
    assert.deepEqual(independent.relations.find(r=>r.id==='relation:letter'),before.relations[0]);
    await button(page,'总体').click();await page.waitForTimeout(700);
    await pick(page,'node:a:people');await page.getByRole('status').filter({hasText:'请选择同一图层中的终点'}).waitFor();await pick(page,'node:c:people');
    await page.waitForFunction(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');const s=await h.readWorkspaceHistoryCache(key);return (await w.materializeWorkspace(w.workspaceFromLocalSession(s.workspace))).relations.length===3;});
    assert.equal(await choice.isVisible(),false);await button(page,'连线').click();
    console.log('PASS explicit independent relation and direct creation without matches');

    await button(page,'关系').click();const form=page.getByRole('complementary',{name:'研究编辑器'});
    await form.getByLabel('现有关系',{exact:true}).selectOption(other.id);await form.locator('#field-description').fill('画布独立关系修改');
    await button(form,'保存关系').click();await page.getByRole('status').filter({hasText:'已保存关系'}).waitFor();
    await waitRelation(page,other.id,'description','画布独立关系修改');
    const otherEdited=(await snapshot(page)).relations.find(r=>r.id===other.id);
    assert.equal(otherEdited.fields.description,'画布独立关系修改');assert.deepEqual((await snapshot(page)).relations.find(r=>r.id==='relation:letter'),before.relations[0]);
    await form.getByLabel('现有关系',{exact:true}).selectOption('relation:letter');
    await form.locator('#field-description').fill('共享关系已修改');await button(form,'保存关系').click();
    await page.getByRole('status').filter({hasText:'已保存关系'}).waitFor();
    await waitRelation(page,'relation:letter','description','共享关系已修改');
    const edited=await snapshot(page);assert.equal(edited.relations.find(r=>r.id==='relation:letter').fields.description,'共享关系已修改');
    assert.deepEqual(edited.relations.find(r=>r.id===other.id),otherEdited);assert.deepEqual(edited.citations,before.citations);assert.deepEqual(edited.sources,before.sources);
    await button(page,'关闭编辑面板').click();await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.equal((await snapshot(page)).relations.find(r=>r.id==='relation:letter').fields.description,'第一封独立来源信');
    await button(page,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.equal((await snapshot(page)).relations.find(r=>r.id==='relation:letter').fields.description,'共享关系已修改');
    await button(page,'关系').click();await form.getByLabel('现有关系',{exact:true}).selectOption('relation:letter');
    await form.locator('#field-description').fill('不能提交的输入');
    await form.getByRole('button',{name:'移除收件人「乙」'}).click();await form.getByLabel('选择收件人记录').selectOption('person:c');
    await button(form,'保存关系').click();const participantReview=page.getByRole('dialog',{name:'关系参与者影响'});await participantReview.waitFor();
    await participantReview.getByText('通信',{exact:false}).first().waitFor();await button(participantReview,'取消').click();
    assert.equal(await form.locator('#field-description').inputValue(),'不能提交的输入');
    assert.deepEqual((await snapshot(page)).relations.find(r=>r.id==='relation:letter'),edited.relations.find(r=>r.id==='relation:letter'));
    assert.deepEqual((await snapshot(page)).views,edited.views);
    await screenshot(page,'participant-protection.png');console.log('PASS V3 relation edit undo/redo and cancelled participant impact review');
    await form.getByRole('button',{name:'移除收件人「丙」'}).click();
    await form.getByLabel('选择收件人记录').selectOption('person:b');await form.getByLabel('选择收件人记录').selectOption('person:c');
    await form.locator('#field-description').fill('共享关系已修改');await button(form,'保存关系').click();
    await page.getByRole('status').filter({hasText:'已保存关系'}).waitFor();const extended=await snapshot(page);
    assert.deepEqual(extended.relations.find(r=>r.id==='relation:letter').roles.recipient,['person:b','person:c']);
    assert.deepEqual(extended.views[0].authoredDisplay.relationDisplays,edited.views[0].authoredDisplay.relationDisplays);
    await button(page,'关闭编辑面板').click();await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.deepEqual((await snapshot(page)).relations.find(r=>r.id==='relation:letter').roles.recipient,['person:b']);
    console.log('PASS adding an undisplayed participant leaves all branches unchanged');

    await button(page,'关系').click();await form.getByLabel('关系类型').selectOption('fixture.correspondence');
    await form.getByLabel('选择发件人记录').selectOption('person:a');await form.getByLabel('选择收件人记录').selectOption('person:b');
    await form.locator('#field-description').fill('表单准备的描述');await button(form,'建立关系').click();await choice.waitFor();
    await choice.getByText('通信别名',{exact:false}).waitFor();await choice.getByText('待分类关系',{exact:false}).waitFor();
    assert.equal(await choice.getByRole('radio').count(),2);const beforeFormCancel=await snapshot(page);await page.keyboard.press('Escape');
    assert.equal(await choice.isVisible(),false,'Esc closes form candidate choice');
    assert.deepEqual(await snapshot(page),beforeFormCancel,'Esc must not create a relation or display');
    assert.equal(await form.locator('#field-description').inputValue(),'表单准备的描述');
    assert.equal(await form.getByLabel('关系类型').inputValue(),'fixture.correspondence');
    await form.locator('section[aria-label="发件人参与者"]').getByText('甲',{exact:true}).waitFor();
    await form.locator('section[aria-label="收件人参与者"]').getByText('乙',{exact:true}).waitFor();
    console.log('PASS form Esc closes only choice and keeps input');
    await button(form,'建立关系').click();await choice.waitFor();await form.getByLabel('新内容所属图层').selectOption('layer:letters');
    assert.equal(await choice.isVisible(),false,'switching the form target layer discards the choice');
    assert.deepEqual(await snapshot(page),beforeFormCancel,'switching the form target layer does not publish the old choice');
    assert.equal(await form.locator('#field-description').inputValue(),'表单准备的描述');
    await form.getByLabel('新内容所属图层').selectOption('layer:people');
    console.log('PASS switching form target layer discards candidate and retains input');
    await button(form,'建立关系').click();await choice.waitFor();await button(choice,'新建独立关系').click();
    await page.getByRole('status').filter({hasText:'已建立关系'}).waitFor();const formCreated=await snapshot(page);
    assert.equal(formCreated.relations.length,4);const fromForm=formCreated.relations.find(r=>!edited.relations.some(old=>old.id===r.id));
    assert.equal(fromForm.fields.description,'表单准备的描述');assert.deepEqual(formCreated.relations.find(r=>r.id==='relation:letter'),edited.relations.find(r=>r.id==='relation:letter'));
    await form.getByLabel('现有关系',{exact:true}).selectOption(fromForm.id);await form.locator('#field-description').fill('独立关系修改');
    await button(form,'保存关系').click();await page.getByRole('status').filter({hasText:'已保存关系'}).waitFor();
    await waitRelation(page,fromForm.id,'description','独立关系修改');
    const distinctEdited=await snapshot(page);assert.equal(distinctEdited.relations.find(r=>r.id===fromForm.id).fields.description,'独立关系修改');
    assert.deepEqual(distinctEdited.relations.find(r=>r.id==='relation:letter'),edited.relations.find(r=>r.id==='relation:letter'));
    console.log('PASS form lists distinct candidates, cancel preserves draft, independent creation preserves inputs');
    await button(page,'关闭编辑面板').click();
    await button(layers,'展开图层列表，共 2 层').click();await button(layers,'显示「通信」').click();
    await button(layers,'隐藏「通信」').waitFor();await button(layers,'隐藏「人物」').click();
    await button(layers,'显示「人物」').waitFor();await button(layers,'选择「通信」').click();await button(layers,'收起图层列表').click();
    await button(page,'总体').click();await page.waitForTimeout(700);
    await page.getByText('查找可见关系',{exact:true}).click();const firstSearch=page.getByLabel('按名称查找可见关系');await firstSearch.fill('通信别名 通信 发件人');
    await page.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();
    await page.getByRole('region',{name:'选中关系'}).getByText('共享关系已修改',{exact:true}).waitFor();
    await page.getByRole('region',{name:'选中关系'}).getByText('通信来源',{exact:true}).waitFor();
    await page.getByRole('region',{name:'引用与版本证据'}).getByText('甲乙来信',{exact:false}).first().waitFor();
    assert.equal(await page.getByText('无法读取当前工作区的引文资源。原始资源仍在包内。').count(),0);
    await button(page,'编辑线条样式').click();
    let stylePanel=page.getByRole('complementary',{name:'关系线样式'});await stylePanel.getByLabel('作用范围').selectOption('display');
    let colorRow=stylePanel.getByRole('group',{name:'颜色属性'});await colorRow.getByLabel('颜色值').fill('#d95015');await button(colorRow,'设置颜色').click();
    await button(stylePanel,'保存样式').click();await page.getByRole('status').filter({hasText:'已保存线条样式'}).waitFor();await stylePanel.waitFor({state:'hidden'});
    await button(layers,'展开图层列表，共 2 层').click();await button(layers,'显示「人物」').click();await button(layers,'隐藏「人物」').waitFor();
    await button(layers,'隐藏「通信」').click();await button(layers,'显示「通信」').waitFor();
    await button(layers,'选择「人物」').click();await button(layers,'收起图层列表').click();await button(page,'总体').click();await page.waitForTimeout(700);
    const finder=page.locator('details.visible-relation-finder');if(!await finder.evaluate(element=>element.open))await page.getByText('查找可见关系',{exact:true}).click();
    const search=page.getByLabel('按名称查找可见关系');
    await search.fill('通信别名 人物 发件人');
    await page.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();
    await button(page,'编辑线条样式').click();const styles=page.getByRole('complementary',{name:'关系线样式'});
    await styles.getByLabel('作用范围').selectOption('display');const color=styles.getByRole('group',{name:'颜色属性'});
    await color.getByLabel('颜色值').fill('#147acd');await button(color,'设置颜色').click();await button(styles,'保存样式').click();
    await page.getByRole('status').filter({hasText:'已保存线条样式'}).waitFor();await styles.waitFor({state:'hidden'});
    const styled=await snapshot(page),edge=styled.views[0].authoredStyles.edge;
    assert.equal(edge.displays.find(d=>d.displayId==='display:letter:letters').style.color,'#d95015');
    assert.equal(edge.displays.find(d=>d.displayId===added.id).style.color,'#147acd');
    assert.deepEqual(styled.views[0].authoredDisplay.nodeDisplays,before.views[0].authoredDisplay.nodeDisplays);
    await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.equal((await snapshot(page)).views[0].authoredStyles.edge.displays.some(d=>d.displayId===added.id),false);
    await button(page,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.equal((await snapshot(page)).views[0].authoredStyles.edge.displays.find(d=>d.displayId===added.id).style.color,'#147acd');
    await screenshot(page,'independent-styles.png');console.log('PASS local style scope and unified undo/redo');

    await button(page,'编辑图层').click();const editor=page.getByRole('complementary',{name:'图层编辑器'});
    await editor.getByLabel('正在编辑的图层').selectOption('layer:people');
    await button(editor.getByRole('listitem').filter({hasText:'通信别名'}),'移除显示').click();
    await button(editor,'保存图层').click();await editor.waitFor({state:'hidden'});
    const removed=await snapshot(page);assert.equal(removed.views[0].authoredDisplay.relationDisplays.some(d=>d.id===added.id),false);
    assert.equal(removed.views[0].authoredStyles.edge.displays.some(d=>d.displayId===added.id),false);
    assert.equal(removed.views[0].authoredStyles.edge.displays.find(d=>d.displayId==='display:letter:letters').style.color,'#d95015');
    assert.deepEqual(removed.relations,styled.relations);assert.deepEqual(removed.sources,before.sources);assert.deepEqual(removed.citations,before.citations);
    await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const restored=await snapshot(page);assert.deepEqual(restored.views[0].authoredDisplay.relationDisplays,styled.views[0].authoredDisplay.relationDisplays);
    assert.deepEqual(restored.views[0].authoredStyles,styled.views[0].authoredStyles);
    console.log('PASS removing one display removes only local style and undo restores both');

    await button(page,'项目文件').click();const download=page.waitForEvent('download');await button(page,'下载项目副本').click();
    const output=fs.readFileSync(await(await download).path()),decoded=await codec.decodeProject(output);
    assert.deepEqual(decoded.workspace.relations,restored.relations);assert.deepEqual(decoded.workspace.views,restored.views);
    assert.deepEqual(decoded.workspace.sources,before.sources);assert.deepEqual(decoded.workspace.citations,before.citations);
    const reopenContext=await browser.newContext(options);await reopenContext.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    try{const reopened=await reopenContext.newPage();reopened.setDefaultTimeout(12000);await reopened.goto(new URL('?renderer=3d',base).href);
      await reopened.getByRole('heading',{name:'空工作区'}).waitFor();await button(reopened,'项目文件').click();const input=reopened.waitForEvent('filechooser');
      await button(reopened,'打开项目').click();const confirm=reopened.getByRole('dialog',{name:'未保存的修改'});if(await confirm.isVisible())await button(confirm,'切换并打开').click();
      await(await input).setFiles({name:'输出副本.mlproj',mimeType:'application/zip',buffer:output});await reopened.getByText('关系引用测试',{exact:true}).waitFor();
      const read=await snapshot(reopened);assert.deepEqual(read.relations,restored.relations);assert.deepEqual(read.views,restored.views);
      assert.deepEqual(read.sources,before.sources);assert.deepEqual(read.citations,before.citations);await screenshot(reopened,'reopened-project.png');
    }finally{await reopenContext.close();}
    console.log('PASS downloaded project reopened in new browser context with relation identities and styles');
    await button(page,'项目文件').click();await button(page,'编辑图层').click();await editor.getByLabel('正在编辑的图层').selectOption('layer:people');
    await editor.getByLabel('引用已有对象').selectOption('person:a');await button(editor,'添加节点显示').click();await button(editor,'保存图层').click();await editor.waitFor({state:'hidden'});
    const duplicated=await snapshot(page),extra=duplicated.views[0].authoredDisplay.nodeDisplays.find(n=>n.entityId==='person:a'&&n.layerId==='layer:people'&&n.id!=='node:a:people');
    assert.ok(extra);await button(page,'关系').click();await form.getByLabel('关系类型').selectOption('fixture.correspondence');
    await form.getByLabel('选择发件人记录').selectOption('person:a');await form.getByLabel('选择收件人记录').selectOption('person:b');
    await form.locator('#field-description').fill('引用时不覆盖');await button(form,'建立关系').click();await choice.waitFor();
    await choice.getByText('通信别名',{exact:false}).first().click();await button(choice,'引用已有关系').click();
    await choice.getByRole('alert').filter({hasText:'请选择'}).waitFor();assert.equal((await snapshot(page)).relations.length,4);
    await choice.getByLabel('发件人「甲」的显示位置').selectOption(extra.id);await button(choice,'引用已有关系').click();
    await page.getByRole('status').filter({hasText:'已引用已有关系'}).waitFor();const chosen=await snapshot(page);
    const addedAgain=chosen.views[0].authoredDisplay.relationDisplays.find(d=>d.relationId==='relation:letter'&&d.id!==added.id&&d.id!=='display:letter:letters');
    assert.equal(addedAgain.branches.find(b=>b.role==='sender').nodeDisplayId,extra.id);
    assert.equal(chosen.relations.find(r=>r.id==='relation:letter').fields.description,'共享关系已修改');
    assert.deepEqual(chosen.sources,before.sources);assert.deepEqual(chosen.citations,before.citations);
    console.log('PASS form reference uses chosen duplicate display and retains relation content');

    await form.getByLabel('关系类型').selectOption('fixture.correspondence');await form.getByLabel('选择发件人记录').selectOption('person:a');
    await form.getByLabel('选择收件人记录').selectOption('person:b');await form.locator('#field-description').fill('过期选择时保留');
    await button(form,'建立关系').click();await choice.waitFor();await choice.getByText('通信别名',{exact:false}).first().click();
    await choice.getByLabel('发件人「甲」的显示位置').selectOption(extra.id);
    const otherPage=await context.newPage();otherPage.setDefaultTimeout(12000);await otherPage.goto(page.url());
    await otherPage.getByRole('group',{name:'当前视图图层'}).waitFor();await otherPage.getByLabel('搜索知识对象').fill('丙');await button(otherPage,'丙').click();
    await button(otherPage,'记录').click();await button(otherPage,'载入当前节点').click();await otherPage.locator('#field-name').fill('丙的另页修改');
    await button(otherPage,'更新当前记录').click();await otherPage.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    const concurrent=await snapshot(otherPage);await button(choice,'引用已有关系').click();
    await choice.getByRole('alert').filter({hasText:'工作区已变化'}).waitFor();assert.equal(await form.locator('#field-description').inputValue(),'过期选择时保留');
    assert.deepEqual(await snapshot(otherPage),concurrent);await screenshot(page,'stale-choice.png');await otherPage.close();
    console.log('PASS stale choice rejects concurrent change and preserves form input');
    console.log('SKIP former 2D-only scenario: editor now supports 3D only');
  }catch(error){await screenshot(page,'failure.png');if(evidence)fs.writeFileSync(path.join(evidence,'failure.txt'),String(error)+'\n',{flag:'wx'});throw error;}
  finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
