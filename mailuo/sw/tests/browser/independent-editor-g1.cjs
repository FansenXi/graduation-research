'use strict';

// Independent, synthetic browser acceptance. No product helper is used as an oracle.
// Each case has its own browser context and can run separately: node ... <case|all>.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {chromium} = require(process.env.MAILUO_PLAYWRIGHT_MODULE || 'playwright-core');
const input = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/authored-view-two-layers.json'), 'utf8'));
const url = process.env.MAILUO_BASE_URL || 'http://127.0.0.1:19270/';
const renderer=process.env.MAILUO_RENDERER || '2d';
if(!['2d','3d'].includes(renderer))throw Error(`unsupported renderer: ${renderer}`);
const evidence = process.env.MAILUO_BROWSER_EVIDENCE || path.join(__dirname, '../../../docs/acceptance/independent-editor-g1-evidence');
const sample = structuredClone(input);
sample.id = 'fixture:independent-editor-g1';
sample.formatVersion='0.5.2';
sample.exchange={format:'mailuo-exchange',version:1};
sample.records.push({id:'person:c', typeId:'fixture.person', schemaVersion:1, fields:{name:'丙'}});
sample.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'array'});
sample.sources.push({id:'source:review',title:'复核来源'},{id:'source:archive',title:'档案来源'},
  {id:'source:quotation',title:'引文来源'});
sample.sourceVersions=[{sourceId:'source:quotation',versionId:'version:1',label:'合成正文',
  pages:[{pageId:'page:1',text:'合成引文正文'}]}];
sample.citations=[{id:'citation:review',target:{kind:'relation',id:'relation:review'},
  locator:{sourceId:'source:quotation',versionId:'version:1',pageId:'page:1',range:{start:0,end:4},excerpt:'合成引文'},
  originalLocator:{sourceId:'source:quotation',versionId:'version:1',pageId:'page:1',range:{start:0,end:4},excerpt:'合成引文'},
  status:'unverified'}];
sample.relations.push({id:'relation:review', typeId:'fixture.correspondence', schemaVersion:1,
  roles:{sender:['person:a'],recipient:['person:b'],author:['person:b']},
  fields:{alias:'复核通信',source_id:'source:review',source_ids:['source:review','source:archive']}});
const display = sample.views[0].authoredDisplay;
display.layers.push({id:'layer:manuscript',name:'手稿',visible:true});
const positions = {
  'node:a:letters':{x:-240,y:-120}, 'node:b:letters':{x:0,y:-120},
  'node:a:people':{x:-240,y:300}, 'node:b:people':{x:0,y:300},
};
for (const node of display.nodeDisplays) { node.position=positions[node.id]; node.fixed=true; }
display.nodeDisplays.push(
  {id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:240,y:-120},fixed:true},
  {id:'node:a:letters:alternate',entityId:'person:a',layerId:'layer:letters',position:{x:-240,y:100},fixed:true},
);
display.relationDisplays.push({id:'display:review:letters',relationId:'relation:review',layerId:'layer:letters',branches:[
  {id:'review:sender',role:'sender',participantId:'person:a',nodeDisplayId:'node:a:letters'},
  {id:'review:recipient',role:'recipient',participantId:'person:b',nodeDisplayId:'node:b:letters'},
  {id:'review:author',role:'author',participantId:'person:b',nodeDisplayId:'node:b:letters'},
]});
display.transitions=[{id:'transition:b',upperNodeDisplayId:'node:b:letters',lowerNodeDisplayId:'node:b:people'}];
const expectedNodes = {
  'node:a:letters':{id:'node:a:letters',entityId:'person:a',layerId:'layer:letters',position:{x:-240,y:-120},fixed:true},
  'node:b:letters':{id:'node:b:letters',entityId:'person:b',layerId:'layer:letters',position:{x:0,y:-120},fixed:true},
  'node:a:people':{id:'node:a:people',entityId:'person:a',layerId:'layer:people',position:{x:-240,y:300},fixed:true},
  'node:b:people':{id:'node:b:people',entityId:'person:b',layerId:'layer:people',position:{x:0,y:300},fixed:true},
  'node:c:letters':{id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:240,y:-120},fixed:true},
  'node:a:letters:alternate':{id:'node:a:letters:alternate',entityId:'person:a',layerId:'layer:letters',position:{x:-240,y:100},fixed:true},
};
const results=[];
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const nodeMap=files=>Object.fromEntries(JSON.parse(files['views.json'])[0].authoredDisplay.nodeDisplays.map(node=>[node.id,node]));

async function run(){
  fs.mkdirSync(evidence,{recursive:true});
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  fs.writeFileSync(path.join(evidence,'fixture.json'),JSON.stringify(sample,null,2));
  fs.writeFileSync(path.join(evidence,'run-info.json'),JSON.stringify({
    productCommit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),node:process.version,
    browser:browser.version(),renderer,baseUrl:url,
    fixtureSha256:crypto.createHash('sha256').update(JSON.stringify(sample)).digest('hex'),
  },null,2));
  async function archive(page){
    const pending=page.waitForEvent('download');
    await button(page,'导出 ZIP').click();
    const files=decodeZip(fs.readFileSync(await (await pending).path()));
    // Both archive versions are supported; this only decodes the observed output.
    if(files['workspace.json']){
      const raw=JSON.parse(files['workspace.json']);
      for(const name of ['records','relations','sources','views','sourceVersions','citations'])files[name+'.json']=JSON.stringify(raw[name]);
    }
    return files;
  }
  async function setup(){
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
    const page=await context.newPage();
    page.setDefaultTimeout(7000);
    await page.addInitScript(()=>{
      const original=CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText=function(...args){
        if(this.canvas.dataset.atlasCanvas){
          const m=this.getTransform(),ratio=Math.min(2,devicePixelRatio||1);
          window.__qaMatrix={x:m.e/ratio,y:m.f/ratio,scale:m.a/ratio};
        }
        return original.apply(this,args);
      };
    });
    await page.goto(new URL(`?renderer=${renderer}`,url).href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({
      name:'independent-synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(sample)),
    });
    await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    if(renderer==='2d')await page.waitForFunction(()=>!!window.__qaMatrix);
    else await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.entityId==='person:c'&&node.frame?.weight>.99));
    const before=await archive(page);
    assert.deepEqual(nodeMap(before),expectedNodes,'the imported sample must match the independent ID list');
    for(const name of ['records','relations','sources','sourceVersions','citations'])
      assert.deepEqual(JSON.parse(before[name+'.json']),sample[name],`import must retain the independently specified ${name}`);
    assert.deepEqual(JSON.parse(before['views.json']),sample.views,'import must retain both independent views');
    return {context,page,before};
  }
  async function point(page,id){
    if(renderer==='3d'){
      const renderId=JSON.stringify(['node-display','view:layers',id]);
      const screen=await page.waitForFunction(target=>{
        const node=window.__spatialDebug?.diagnose()?.nodes.find(item=>item.renderId===target);
        return node?.frame?.weight>.99&&node.screen.inFront?node.screen:null;
      },renderId).then(handle=>handle.jsonValue());
      const box=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
      return {x:box.x+screen.x,y:box.y+screen.y};
    }
    const matrix=await page.evaluate(()=>window.__qaMatrix);
    const box=await page.locator('canvas.atlas-canvas').boundingBox();
    const p=expectedNodes[id].position;
    return {x:box.x+matrix.x+matrix.scale*p.x,y:box.y+matrix.y+matrix.scale*p.y};
  }
  async function select(page,id,additive=false){
    const p=await point(page,id);
    if(additive)await page.keyboard.down('Control');
    await page.mouse.click(p.x,p.y);
    if(additive)await page.keyboard.up('Control');
  }
  function assertShared(before,after){
    for(const name of ['records.json','relations.json','sources.json','sourceVersions.json','citations.json'])
      assert.deepEqual(JSON.parse(after[name]),JSON.parse(before[name]),`${name} must remain unchanged`);
    const prior=JSON.parse(before['views.json']),next=JSON.parse(after['views.json']);
    assert.deepEqual(next[0].authoredDisplay.relationDisplays,prior[0].authoredDisplay.relationDisplays,'all relationship branches and role IDs must remain');
    assert.deepEqual(next[0].authoredDisplay.transitions,prior[0].authoredDisplay.transitions,'explicit navigation must remain');
    const expected=structuredClone(prior[0]);
    expected.authoredDisplay.nodeDisplays=next[0].authoredDisplay.nodeDisplays;
    assert.deepEqual(next[0],expected,'all view fields other than the independently checked displays must remain');
    assert.deepEqual(next[1],prior[1],'the other view must remain unchanged');
  }
  async function multi(page,before,{same=false,drag=false}){
    if(renderer==='3d'){
      // Keep the leftmost test display clear of the layer-control overlay.
      await page.mouse.move(420,500);await page.mouse.down();
      await page.mouse.move(640,500,{steps:8});await page.mouse.up();
      await page.waitForTimeout(450);
    }
    const ids=same?['node:a:letters','node:a:letters:alternate']:['node:a:letters','node:b:letters'];
    await select(page,ids[0]);await select(page,ids[1],true);
    const selection=page.getByRole('region',{name:'选中节点操作'});
    await selection.getByText('已选择 2 个节点',{exact:true}).waitFor();
    if(drag){
      await button(page,'移动').click();
      const p=await point(page,ids[1]);
      await page.mouse.move(p.x,p.y);await page.mouse.down();
      await page.mouse.move(p.x+70,p.y+42,{steps:7});await page.mouse.up();
      await page.waitForTimeout(800);
    }else{
      await button(page,'移动选中节点').click();
      await page.getByLabel('水平位移').fill('40');await page.getByLabel('垂直位移').fill('30');
      await button(page,'应用位移').click();
      await page.waitForTimeout(800);
    }
    await page.screenshot({path:path.join(evidence,`${same?'same':'different'}-${drag?'drag':'offset'}.png`)});
    const notices=await page.getByRole('status').allTextContents();
    const after=await archive(page),actual=nodeMap(after);
    fs.writeFileSync(path.join(evidence,`${same?'same':'different'}-${drag?'drag':'offset'}.json`),JSON.stringify({ids,notices,nodes:actual},null,2));
    assertShared(before,after);
    for(const id of Object.keys(expectedNodes).filter(id=>!ids.includes(id)))assert.deepEqual(actual[id],expectedNodes[id],`${id} must not move`);
    if(drag){
      const a=actual[ids[0]].position,b=actual[ids[1]].position,pa=expectedNodes[ids[0]].position,pb=expectedNodes[ids[1]].position;
      assert.ok(Math.hypot(a.x-pa.x,a.y-pa.y)>1,'drag must move both selected displays');
      assert.ok(Math.abs((a.x-pa.x)-(b.x-pb.x))<0.01&&Math.abs((a.y-pa.y)-(b.y-pb.y))<0.01,'selected displays must have equal deltas');
    }else for(const id of ids)assert.deepEqual(actual[id],{...expectedNodes[id],position:{x:expectedNodes[id].position.x+40,y:expectedNodes[id].position.y+30}},`${id} must move by (40,30)`);
    await selection.getByRole('button',{name:'撤销视图修改',exact:true}).click();
    const restored=await archive(page);
    assert.deepEqual(JSON.parse(restored['views.json']),JSON.parse(before['views.json']),'one undo restores the entire view');
    assertShared(before,restored);
  }
  async function wheel(page,tool){
    const noRoute=tool==='no-route';
    await select(page,noRoute?'node:c:letters':'node:b:letters');
    const selection=page.getByRole('region',{name:'选中节点操作'});
    await selection.getByText('通信',{exact:true}).waitFor();
    const navigation=page.getByRole('group',{name:'图层导航'});
    const supportsPreview=await button(page,'预览').count()>0;
    if(supportsPreview&&(tool==='explore'||noRoute)){
      await button(page,'预览').click();
      assert.equal(await button(page,'返回编辑').getAttribute('aria-pressed'),'true');
      assert.equal(await button(page,'移动').isDisabled(),true);
      assert.equal(await button(page,'连线').isDisabled(),true);
    }
    if(noRoute)assert.equal(await navigation.count(),0,'the selected display has no explicit route');
    else if(tool==='explore'||!supportsPreview)await navigation.getByRole('button',{name:'进入 人物 · 乙',exact:true}).waitFor();
    else assert.equal(await navigation.count(),0,'editing has no layer-navigation controls');
    if(tool==='move'||tool==='link')await button(page,tool==='move'?'移动':'连线').click();
    if(tool==='move'||tool==='link')assert.equal(await button(page,tool==='move'?'移动':'连线').getAttribute('aria-pressed'),'true');
    const canvas=await page.locator(renderer==='3d'?'.spatial-canvas-host canvas':'canvas.atlas-canvas').first().boundingBox();
    await page.mouse.move(canvas.x+canvas.width*.53,canvas.y+canvas.height*.49);
    const beforeScale=await page.evaluate(renderer=>renderer==='3d'?window.__spatialDebug.snapshot().zoom:window.__qaMatrix.scale,renderer);
    await page.mouse.wheel(0,-260);await page.mouse.wheel(0,-260);
    await page.waitForTimeout(1200);
    const afterScale=await page.evaluate(renderer=>renderer==='3d'?window.__spatialDebug.snapshot().zoom:window.__qaMatrix.scale,renderer);
    const selectionText=await selection.innerText();
    const navText=await navigation.count()?await navigation.innerText():'';
    await page.screenshot({path:path.join(evidence,`wheel-${tool}.png`)});
    fs.writeFileSync(path.join(evidence,`wheel-${tool}.json`),JSON.stringify({beforeScale,afterScale,selectionText,navText},null,2));
    assert.ok(afterScale>beforeScale,'wheel must actually zoom');
    assert.match(selectionText,tool==='explore'?/人物/:/通信/,tool==='explore'?'explicit route must work in preview':'editing wheel must retain the selected layer');
    if(supportsPreview&&(tool==='explore'||noRoute)){
      await button(page,'返回编辑').click();
      assert.equal(await button(page,'预览').getAttribute('aria-pressed'),'false');
      assert.equal(await button(page,'移动').isEnabled(),true);
      assert.equal(await navigation.count(),0,'navigation controls close when returning to editing');
    }
  }
  async function visibility(page,before){
    const group=page.getByRole('group',{name:'当前视图图层'});
    const layer=group.getByRole('button',{name:'通信',exact:true});
    assert.equal(await layer.getAttribute('aria-pressed'),'true');
    await layer.click();
    await page.getByRole('status').filter({hasText:'已隐藏「通信」'}).waitFor();
    assert.equal(await layer.getAttribute('aria-pressed'),'false');
    const hidden=await archive(page),prior=JSON.parse(before['views.json']),actual=JSON.parse(hidden['views.json']);
    const expected=structuredClone(prior);
    expected[0].authoredDisplay.layers.find(item=>item.id==='layer:letters').visible=false;
    assert.deepEqual(actual,expected,'the visibility control only changes the target layer flag');
    for(const name of ['records.json','relations.json','sources.json','sourceVersions.json','citations.json'])
      assert.deepEqual(JSON.parse(hidden[name]),JSON.parse(before[name]));
    await page.screenshot({path:path.join(evidence,'visibility-hidden.png')});
    await layer.click();
    await page.getByRole('status').filter({hasText:'已显示「通信」'}).waitFor();
    assert.equal(await layer.getAttribute('aria-pressed'),'true');
    const restored=await archive(page);
    assert.deepEqual(JSON.parse(restored['views.json']),prior);
  }
  async function moveDisplay(page,before){
    await button(page,'编辑图层').click();
    const panel=page.getByRole('complementary',{name:'图层编辑器'});
    await panel.getByLabel('正在编辑的图层').selectOption('layer:letters');
    await panel.getByLabel('当前节点显示').selectOption('node:b:letters');
    await panel.getByLabel('目标图层').selectOption('layer:manuscript');
    await panel.getByLabel('目标横坐标').fill('240');await panel.getByLabel('目标纵坐标').fill('80');
    await button(page,'预览移动').click();
    const preview=panel.getByRole('region',{name:'移动影响预览'});
    await preview.waitFor();
    const previewText=await preview.innerText();
    await preview.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(evidence,'move-preview.png')});
    fs.writeFileSync(path.join(evidence,'move-preview.txt'),previewText);
    const expectedPreview=[['关系和角色 1',/通信别名.*收件人/],['关系和角色 2',/复核通信.*收件人.*作者/],['导航',/导航对应/]];
    const missing=expectedPreview.filter(([,pattern])=>!pattern.test(previewText)).map(([name])=>name);
    const first=previewText.indexOf('通信别名'),second=previewText.indexOf('复核通信');
    const segments=first<second?{letter:previewText.slice(first,second),review:previewText.slice(second)}:
      {letter:previewText.slice(first),review:previewText.slice(second,first)};
    for(const [segment,title] of [['letter','通信来源'],['review','复核来源'],['review','档案来源'],['review','引文来源']])
      if(!segments[segment].includes(title))missing.push(`${segment} 的 ${title}`);
    await preview.getByRole('button',{name:'确认移动'}).click();
    await panel.waitFor({state:'hidden'});
    const after=await archive(page),nodes=nodeMap(after);
    assert.deepEqual(nodes['node:b:letters'],{id:'node:b:letters',entityId:'person:b',layerId:'layer:manuscript',position:{x:240,y:80},fixed:true});
    for(const id of Object.keys(expectedNodes).filter(id=>id!=='node:b:letters'))assert.deepEqual(nodes[id],expectedNodes[id],`${id} must remain unchanged`);
    assertShared(before,after);
    await button(page,'编辑图层').click();
    await page.getByRole('complementary',{name:'图层编辑器'}).getByRole('button',{name:'撤销视图修改'}).click();
    await page.getByRole('complementary',{name:'图层编辑器'}).waitFor({state:'hidden'});
    const restored=await archive(page);
    assert.deepEqual(JSON.parse(restored['views.json']),JSON.parse(before['views.json']),'one undo must restore the view');
    assertShared(before,restored);
    fs.writeFileSync(path.join(evidence,'move-data.json'),JSON.stringify({moved:nodes['node:b:letters'],unchanged:nodes['node:b:people'],missingPreview:missing,undo:'restored'},null,2));
    assert.deepEqual(missing,[],'the preview must identify each affected relation, role, source and navigation');
  }
  const cases={
    'different-offset':({page,before})=>multi(page,before,{}),
    'different-drag':({page,before})=>multi(page,before,{drag:true}),
    'same-offset':({page,before})=>multi(page,before,{same:true}),
    'wheel-move':({page})=>wheel(page,'move'),
    'wheel-link':({page})=>wheel(page,'link'),
    'wheel-edit':({page})=>wheel(page,'edit'),
    'wheel-explore':({page})=>wheel(page,'explore'),
    'wheel-no-route':({page})=>wheel(page,'no-route'),
    'visibility':({page,before})=>visibility(page,before),
    'display-move':({page,before})=>moveDisplay(page,before),
  };
  const requested=process.argv[2]||'all';
  if(requested!=='all'&&!cases[requested])throw Error(`unknown case: ${requested}`);
  try{
    for(const [name,test] of Object.entries(cases)){
      if(requested!=='all'&&name!==requested)continue;
      let state;
      try{state=await setup();await test(state);results.push({name,result:'PASS'});console.log(`PASS ${name}`);}
      catch(error){
        if(state?.page)await state.page.screenshot({path:path.join(evidence,`${name}-failure.png`)}).catch(()=>{});
        results.push({name,result:'FAIL',error:String(error.stack||error)});console.error(`FAIL ${name}: ${String(error)}`);
      }finally{await state?.context.close();}
    }
    fs.writeFileSync(path.join(evidence,`results-${requested}.json`),JSON.stringify(results,null,2));
    if(results.some(item=>item.result==='FAIL'))process.exitCode=1;
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
