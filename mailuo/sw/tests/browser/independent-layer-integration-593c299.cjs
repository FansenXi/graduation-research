'use strict';

// Independent acceptance of the integrated app, using a synthetic fixture.
// Run against the exact candidate Vite server through MAILUO_BASE_URL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.MAILUO_PLAYWRIGHT_MODULE || 'playwright-core');
const template = require('../fixtures/authored-view-two-layers.json');
const base = process.env.MAILUO_BASE_URL || 'http://127.0.0.1:19278/';
const out = process.env.MAILUO_BROWSER_EVIDENCE || path.resolve(__dirname,'../../../docs/acceptance/independent-layer-integration-593c299');
const sample = structuredClone(template);
sample.id = 'fixture:independent-integration-593';
sample.records = ['甲','乙','丙','丁'].map((name,index)=>({id:`qa:${'abcd'[index]}`,typeId:'fixture.person',schemaVersion:1,fields:{name}}));
sample.relations = [
  {id:'qa:relation:letters',typeId:'fixture.correspondence',schemaVersion:1,roles:{sender:['qa:a'],recipient:['qa:b'],author:['qa:a']},fields:{alias:'甲乙通信',source_id:'qa:source:letters'}},
  {id:'qa:relation:people',typeId:'fixture.correspondence',schemaVersion:1,roles:{sender:['qa:c'],recipient:['qa:d'],author:['qa:c']},fields:{alias:'丙丁通信',source_id:'qa:source:people'}},
];
sample.sources = [{id:'qa:source:letters',title:'甲乙来源'},{id:'qa:source:people',title:'丙丁来源'}];
sample.views = [{id:'view:layers',label:'独立两层',positions:{},authoredDisplay:{
  format:'mailuo-authored-display',version:1,
  layers:[{id:'layer:letters',name:'通信',visible:true},{id:'layer:people',name:'人物',visible:true}],
  nodeDisplays:[
    {id:'node:a:letters',entityId:'qa:a',layerId:'layer:letters',position:{x:-240,y:-120},fixed:true},
    {id:'node:b:letters',entityId:'qa:b',layerId:'layer:letters',position:{x:0,y:-120},fixed:true},
    {id:'node:c:people',entityId:'qa:c',layerId:'layer:people',position:{x:-240,y:120},fixed:true},
    {id:'node:d:people',entityId:'qa:d',layerId:'layer:people',position:{x:0,y:120},fixed:true},
  ],
  relationDisplays:[
    {id:'display:letters',relationId:'qa:relation:letters',layerId:'layer:letters',branches:[
      {id:'letters:sender',role:'sender',participantId:'qa:a',nodeDisplayId:'node:a:letters'},
      {id:'letters:recipient',role:'recipient',participantId:'qa:b',nodeDisplayId:'node:b:letters'},
      {id:'letters:author',role:'author',participantId:'qa:a',nodeDisplayId:'node:a:letters'}]},
    {id:'display:people',relationId:'qa:relation:people',layerId:'layer:people',branches:[
      {id:'people:sender',role:'sender',participantId:'qa:c',nodeDisplayId:'node:c:people'},
      {id:'people:recipient',role:'recipient',participantId:'qa:d',nodeDisplayId:'node:d:people'},
      {id:'people:author',role:'author',participantId:'qa:c',nodeDisplayId:'node:c:people'}]},
  ],
  transitions:[{id:'qa:route:a-to-c',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:c:people'}],
}}];
const expected = sample.views[0].authoredDisplay;
const results = [];
const button = (root,name)=>root.getByRole('button',{name,exact:true});
const canvasOf = (page,renderer)=>page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();
const renderId = id=>JSON.stringify(['node-display','view:layers',id]);

async function main(){
  fs.mkdirSync(out,{recursive:true});
  fs.writeFileSync(path.join(out,'fixture.json'),JSON.stringify(sample,null,2));
  const {decodeZip} = await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  async function archive(page){
    const pending=page.waitForEvent('download');
    await button(page,'导出 ZIP').click();
    const files=decodeZip(fs.readFileSync(await(await pending).path()));
    if(files['workspace.json']){
      const raw=JSON.parse(files['workspace.json']);
      for(const name of ['records','relations','sources','views'])files[name+'.json']=JSON.stringify(raw[name]);
    }
    return Object.fromEntries(['records','relations','sources','views'].map(name=>[name,JSON.parse(files[name+'.json'])]));
  }
  async function setup(renderer){
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
    const page=await context.newPage();page.setDefaultTimeout(6000);
    await page.addInitScript(()=>{
      const clear=CanvasRenderingContext2D.prototype.clearRect,fill=CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.clearRect=function(...args){if(this.canvas.dataset.atlasCanvas)window.__qaLabels=[];return clear.apply(this,args);};
      CanvasRenderingContext2D.prototype.fillText=function(...args){
        if(this.canvas.dataset.atlasCanvas){const m=this.getTransform(),r=Math.min(2,devicePixelRatio||1);
          window.__qaMatrix={x:m.e/r,y:m.f/r,scale:m.a/r};window.__qaLabels?.push(String(args[0]));}
        return fill.apply(this,args);
      };
    });
    await page.goto(new URL(`?renderer=${renderer}`,base).href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'independent-layer-integration.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(sample))});
    await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    await button(page.getByRole('complementary',{name:'图层列表'}),'选择「通信」').waitFor();
    if(renderer==='2d')await page.waitForFunction(()=>window.__qaMatrix);
    else await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.some(n=>n.renderId==='["node-display","view:layers","node:a:letters"]'&&n.frame?.weight>.99));
    const before=await archive(page);
    assert.deepEqual(before.records,sample.records,'imported records');assert.deepEqual(before.relations,sample.relations,'imported relations');
    assert.deepEqual(before.sources,sample.sources,'imported sources');assert.deepEqual(before.views[0].authoredDisplay,expected,'all display IDs and branches');
    return {context,page,before};
  }
  async function point(page,renderer,id){
    let p;
    if(renderer==='2d'){
      const m=await page.evaluate(()=>window.__qaMatrix),pos=expected.nodeDisplays.find(n=>n.id===id).position;
      p={x:m.x+m.scale*pos.x,y:m.y+m.scale*pos.y};
    }else{
      p=await page.waitForFunction(target=>{const n=window.__spatialDebug?.diagnose()?.nodes.find(x=>x.renderId===target);return n?.frame?.weight>.99&&n.screen.inFront?n.screen:null;},renderId(id)).then(x=>x.jsonValue());
    }
    const box=await canvasOf(page,renderer).boundingBox();
    return {x:box.x+p.x,y:box.y+p.y};
  }
  async function hit(page,renderer,id,modifier){
    await page.waitForTimeout(650);
    let p=await point(page,renderer,id);
    const element=async pt=>await page.evaluate(({x,y})=>{const el=document.elementFromPoint(x,y);return {tag:el?.tagName,cls:String(el?.className||''),html:el?.outerHTML.slice(0,250)};},pt);
    let target=await element(p),obstruction;
    if(target.tag!=='CANVAS'&&renderer==='3d'){
      obstruction={p,target};await page.screenshot({path:path.join(out,`occlusion-${id.replaceAll(':','-')}-3d.png`)});
      const b=await canvasOf(page,renderer).boundingBox();
      await page.mouse.move(b.x+b.width*.52,b.y+b.height*.45);await page.mouse.down();
      await page.mouse.move(b.x+b.width*.52+300,b.y+b.height*.45+180,{steps:8});await page.mouse.up();
      await page.waitForTimeout(650);p=await point(page,renderer,id);target=await element(p);
    }
    if(target.tag!=='CANVAS')throw Error(`display ${id} is not clickable at ${JSON.stringify(p)}: ${JSON.stringify(target)}`);
    if(modifier)await page.keyboard.down(modifier);
    await page.mouse.click(p.x,p.y);
    if(modifier)await page.keyboard.up(modifier);
    return {id,p,target,...(obstruction?{obstruction,workaround:'pan canvas by +300,+180'}:{})};
  }
  async function runCase(name,renderer,fn){
    if(process.env.MAILUO_CASE&&process.env.MAILUO_CASE!==name)return;
    let item;const entry={case:name,renderer};
    try{
      item=await setup(renderer);
      entry.details=await fn(item.page,item.before);
      entry.status='PASS';
    }catch(error){entry.status='FAIL';entry.error=String(error.stack||error);}
    if(item){
      await item.page.screenshot({path:path.join(out,`${name}-${renderer}-${entry.status}.png`)}).catch(()=>{});
      await item.context.close();
    }
    results.push(entry);fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({browser:browser.version(),base,results},null,2));
    console.log(`${entry.status} ${name} ${renderer}`,entry.status==='FAIL'?entry.error.split('\n')[0]:JSON.stringify(entry.details));
  }
  for(const renderer of ['2d','3d']){
    await runCase('reorder-undo',renderer,async(page,before)=>{
      const list=page.getByRole('complementary',{name:'图层列表'});
      await button(list,'上移「人物」').click();
      await page.getByRole('status').filter({hasText:'已调整「人物」的顺序'}).waitFor();
      const sorted=await archive(page),expectedView=structuredClone(before.views[0]);
      expectedView.authoredDisplay.layers=[expectedView.authoredDisplay.layers[1],expectedView.authoredDisplay.layers[0]];
      assert.deepEqual(sorted.views,[expectedView],'only layer order changes');
      assert.deepEqual(sorted.records,before.records);assert.deepEqual(sorted.relations,before.relations);assert.deepEqual(sorted.sources,before.sources);
      fs.writeFileSync(path.join(out,`reorder-after-${renderer}.json`),JSON.stringify(sorted,null,2));
      await page.screenshot({path:path.join(out,`reorder-after-${renderer}.png`)});
      await button(page,'编辑图层').click();const editor=page.getByRole('complementary',{name:'图层编辑器'});
      await button(editor,'撤销视图修改').click();await editor.waitFor({state:'hidden'});
      const undone=await archive(page);
      assert.deepEqual(undone,before,'one view undo restores the complete pre-sort export');
      fs.writeFileSync(path.join(out,`undo-after-${renderer}.json`),JSON.stringify(undone,null,2));
      return {before:before.views[0].authoredDisplay.layers.map(x=>x.id),
        sorted:sorted.views[0].authoredDisplay.layers.map(x=>x.id),undone:undone.views[0].authoredDisplay.layers.map(x=>x.id),
        unchanged:['node display IDs','positions','relation displays and branches','records','relations','sources','transitions']};
    });
    await runCase('contents-visibility',renderer,async(page,before)=>{
      const list=page.getByRole('complementary',{name:'图层列表'});
      for(const [name,names] of [['通信',['甲','乙','甲乙通信']],['人物',['丙','丁','丙丁通信']]]){
        await button(list,`查看「${name}」的节点和关系`).click();
        const region=list.getByRole('region',{name:`「${name}」的节点和关系`});
        for(const text of names)await region.getByText(text,{exact:true}).waitFor();
      }
      await button(list,'选择「人物」').click();
      assert.equal(await button(list,'选择「人物」').getAttribute('aria-pressed'),'true');
      assert.equal(await button(list,'隐藏「通信」').getAttribute('aria-pressed'),'true');
      assert.deepEqual((await archive(page)).views,before.views,'select must not change visibility or data');
      await button(list,'隐藏「人物」').click();
      await page.getByRole('status').filter({hasText:'已隐藏「人物」'}).waitFor();
      await page.waitForTimeout(800);
      const visible=renderer==='3d'?await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.map(n=>n.renderId)):
        await page.evaluate(()=>window.__qaLabels);
      if(renderer==='3d'){
        for(const id of ['node:c:people','node:d:people'])assert.ok(!visible.includes(renderId(id)),`hidden ${id} must disappear`);
        for(const id of ['node:a:letters','node:b:letters'])assert.ok(visible.includes(renderId(id)),`other layer ${id} remains`);
      }else{
        assert.ok(!visible.some(x=>x.includes('丙')||x.includes('丁')),`hidden labels must disappear: ${JSON.stringify(visible)}`);
        assert.ok(visible.some(x=>x.includes('甲'))&&visible.some(x=>x.includes('乙')),`other labels must remain: ${JSON.stringify(visible)}`);
      }
      const after=await archive(page),config=structuredClone(expected);config.layers[1].visible=false;
      assert.deepEqual(after.views[0].authoredDisplay,config,'visibility is the only changed property');
      assert.deepEqual(after.records,before.records);assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.sources,before.sources);
      return {hiddenLayer:'layer:people',visible};
    });
    await runCase('cross-layer-selection',renderer,async page=>{
      const list=page.getByRole('complementary',{name:'图层列表'}),modifier=renderer==='2d'?'Control':'Meta';
      const first=await hit(page,renderer,'node:a:letters');
      await page.keyboard.down(modifier);await button(list,'选择「人物」').click();await page.keyboard.up(modifier);
      const second=await hit(page,renderer,'node:c:people',modifier);
      await page.getByRole('region',{name:'选中节点操作'}).getByText('已选择 2 个节点',{exact:true}).waitFor();
      const letters=await button(list,'选择「通信」').innerText(),people=await button(list,'选择「人物」').innerText();
      assert.match(letters,/已选 1 个节点/);assert.match(people,/已选 1 个节点/);
      return {modifier,first,second,letters,people};
    });
    await runCase('camera-cache',renderer,async page=>{
      const list=page.getByRole('complementary',{name:'图层列表'}),canvas=canvasOf(page,renderer),b=await canvas.boundingBox();
      const snapshot=async()=>renderer==='2d'?await page.evaluate(()=>window.__qaMatrix):await page.evaluate(()=>window.__spatialDebug.snapshot().camera);
      const drag=async(dx,dy)=>{await page.mouse.move(b.x+b.width*.52,b.y+b.height*.45);await page.mouse.down();await page.mouse.move(b.x+b.width*.52+dx,b.y+b.height*.45+dy,{steps:8});await page.mouse.up();await page.waitForTimeout(500);};
      const wheel=async amount=>{await page.mouse.move(b.x+b.width*.52,b.y+b.height*.45);await page.mouse.wheel(0,amount);await page.waitForTimeout(700);};
      await drag(100,40);await wheel(-120);const letters=await snapshot();
      await button(list,'选择「人物」').click();await page.waitForTimeout(800);await drag(-75,60);await wheel(180);const people=await snapshot();
      await button(list,'选择「通信」').click();await page.waitForTimeout(1000);const restoredLetters=await snapshot();
      await button(list,'选择「人物」').click();await page.waitForTimeout(1000);const restoredPeople=await snapshot();
      const close=(a,b)=>typeof a==='number'?typeof b==='number'&&Math.abs(a-b)<.03:
        a&&typeof a==='object'?b&&typeof b==='object'&&Object.keys(a).every(k=>close(a[k],b[k])):a===b;
      assert.ok(!close(letters,people),`camera test needs distinct views: ${JSON.stringify({letters,people})}`);
      assert.ok(close(letters,restoredLetters),`letters restore ${JSON.stringify({letters,restoredLetters})}`);
      assert.ok(close(people,restoredPeople),`people restore ${JSON.stringify({people,restoredPeople})}`);
      return {letters,people,restoredLetters,restoredPeople};
    });
    await runCase('preview-route',renderer,async page=>{
      await button(page,'预览').click();
      const first=await hit(page,renderer,'node:a:letters');
      const selection=page.getByRole('region',{name:'选中节点操作'}),nav=page.getByRole('group',{name:'图层导航'});
      await selection.getByText('甲',{exact:true}).waitFor();
      await button(nav,'进入 人物 · 丙').click();
      await selection.getByText('丙',{exact:true}).waitFor();await selection.getByText('人物',{exact:true}).waitFor();
      const second=await hit(page,renderer,'node:d:people');
      await selection.getByText('丁',{exact:true}).waitFor();
      await button(nav,'返回上一步').click();
      await selection.getByText('甲',{exact:true}).waitFor();await selection.getByText('通信',{exact:true}).waitFor();
      await button(page,'返回编辑').click();
      return {first,second,route:'node:a:letters -> node:c:people',withinLayer:'node:d:people',returned:'node:a:letters'};
    });
  }
  await runCase('reorder-only','2d',async(page,before)=>{
    const list=page.getByRole('complementary',{name:'图层列表'});
    await button(list,'上移「人物」').click();await page.waitForTimeout(700);
    const status=await page.getByRole('status').allTextContents(),data=await archive(page);
    fs.writeFileSync(path.join(out,'reorder-only-observed.json'),JSON.stringify({status,data},null,2));
    assert.deepEqual(data.views[0].authoredDisplay.layers.map(l=>l.id),['layer:people','layer:letters'],`status: ${JSON.stringify(status)}`);
    assert.deepEqual(data.relations,before.relations);return {status};
  });
  await runCase('create-rename','2d',async(page,before)=>{
    const list=page.getByRole('complementary',{name:'图层列表'});
    await button(list,'选择「人物」').click();await button(page,'记录').click();
    assert.equal(await page.getByLabel('新内容所属图层').locator('option:checked').textContent(),'人物');
    await page.locator('#field-name').fill('戊');await button(page,'创建新记录').click();
    await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();await button(page,'关闭编辑面板').click();
    let data=await archive(page),record=data.records.find(r=>r.fields.name==='戊');
    fs.writeFileSync(path.join(out,'after-create-observed.json'),JSON.stringify(data,null,2));
    assert.ok(record);const created=data.views[0].authoredDisplay.nodeDisplays.filter(n=>n.entityId===record.id);
    assert.equal(created.length,1);assert.equal(created[0].layerId,'layer:people');
    for(const node of expected.nodeDisplays)assert.deepEqual(data.views[0].authoredDisplay.nodeDisplays.find(n=>n.id===node.id),node);
    assert.deepEqual(data.relations,before.relations);assert.deepEqual(data.sources,before.sources);
    await button(list,'编辑「人物」的名称和定义').click();
    const editor=page.getByRole('complementary',{name:'图层编辑器'});await editor.getByLabel('图层名称',{exact:true}).fill('人物修订');
    await button(editor,'保存图层').click();await editor.waitFor({state:'hidden'});
    data=await archive(page);
    fs.writeFileSync(path.join(out,'after-rename-observed.json'),JSON.stringify(data,null,2));
    assert.deepEqual(data.views[0].authoredDisplay.layers.map(l=>[l.id,l.name,l.visible]),[['layer:letters','通信',true],['layer:people','人物修订',true]]);
    for(const node of [...expected.nodeDisplays,created[0]])assert.deepEqual(data.views[0].authoredDisplay.nodeDisplays.find(n=>n.id===node.id),node);
    assert.deepEqual(data.views[0].authoredDisplay.relationDisplays,expected.relationDisplays);assert.deepEqual(data.relations,before.relations);assert.deepEqual(data.sources,before.sources);
    return {method:'record form',recordId:record.id,display:created[0],layerOrder:data.views[0].authoredDisplay.layers};
  });
  await browser.close();
  if(results.some(r=>r.status==='FAIL'))process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
