'use strict';

// Independent App-level browser acceptance. Each renderer gets a fresh context.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:19280/';
const out=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE||'../../../mailuo/docs/acceptance/independent-canvas-ed317f6');
const template=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../../docs/acceptance/independent-layer-integration-593c299/fixture.json'),'utf8'));
const rich=structuredClone(template);rich.id='qa:canvas-existing';rich.formatVersion='0.5.2';rich.exchange={format:'mailuo-exchange',version:1};
rich.sourceVersions=[{sourceId:'qa:source:letters',versionId:'v1',pages:[{pageId:'p1',text:'已有证据'}]}];
rich.citations=[{id:'qa:citation',target:{kind:'relation',id:'qa:relation:letters'},
  locator:{sourceId:'qa:source:letters',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'已有'},
  originalLocator:{sourceId:'qa:source:letters',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'已有'},status:'unverified'}];
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const canvas=(page,renderer)=>page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();
const results=[];

async function main(){
  fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'rich-fixture.json'),JSON.stringify(rich,null,2));
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  async function archive(page){
    const pending=page.waitForEvent('download');await button(page,'导出 ZIP').click();
    const files=decodeZip(fs.readFileSync(await(await pending).path()));
    if(files['workspace.json']){const raw=JSON.parse(files['workspace.json']);
      for(const key of ['records','relations','sources','views','schema','sourceVersions','citations'])files[key+'.json']=JSON.stringify(raw[key]);}
    return Object.fromEntries(['records','relations','sources','views','schema','sourceVersions','citations'].map(key=>[key,files[key+'.json']?JSON.parse(files[key+'.json']):undefined]));
  }
  async function setup(renderer){
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
    const page=await context.newPage();page.setDefaultTimeout(7000);
    const errors=[];page.on('pageerror',error=>errors.push(String(error)));
    await page.addInitScript(()=>{
      const clear=CanvasRenderingContext2D.prototype.clearRect,arc=CanvasRenderingContext2D.prototype.arc;
      CanvasRenderingContext2D.prototype.clearRect=function(...args){if(this.canvas.dataset.atlasCanvas)window.__qaArcs=[];return clear.apply(this,args);};
      CanvasRenderingContext2D.prototype.arc=function(x,y,...args){if(this.canvas.dataset.atlasCanvas){const m=this.getTransform(),r=Math.min(2,devicePixelRatio||1);
        window.__qaArcs?.push({x:(m.a*x+m.c*y+m.e)/r,y:(m.b*x+m.d*y+m.f)/r});}return arc.call(this,x,y,...args);};
    });
    await page.goto(new URL(`?renderer=${renderer}`,base).href);return {context,page,errors};
  }
  async function screenshot(page,name){await page.screenshot({path:path.join(out,name+'.png')});}
  async function clickBlank(page,renderer,fx,fy){
    const b=await canvas(page,renderer).boundingBox(),p={x:b.x+b.width*fx,y:b.y+b.height*fy};
    const target=await page.evaluate(({x,y})=>{const e=document.elementFromPoint(x,y);return {tag:e?.tagName,html:e?.outerHTML.slice(0,180)};},p);
    assert.equal(target.tag,'CANVAS',`pointer at ${JSON.stringify(p)} is obstructed by ${JSON.stringify(target)}`);
    await page.mouse.click(p.x,p.y);const editor=page.getByRole('textbox',{name:'节点名称'});await editor.waitFor();
    assert.equal(await editor.evaluate(e=>e===document.activeElement),true,'naming field receives focus');
    return {client:p,relative:{x:b.width*fx,y:b.height*fy},target};
  }
  async function place(page,renderer,fx,fy,name){
    const click=await clickBlank(page,renderer,fx,fy),input=page.getByRole('textbox',{name:'节点名称'});
    await input.fill(name);await screenshot(page,`${renderer}-${name}-naming`);await input.press('Enter');
    await input.waitFor({state:'hidden'});await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
    return click;
  }
  async function observePoint(page,renderer,click,id){
    if(renderer==='3d'){
      const node=await page.waitForFunction(({id,p})=>{const n=window.__spatialDebug?.diagnose()?.nodes.find(x=>x.entityId===id);
        return n?.frame?.visible&&Math.hypot(n.screen.x-p.x,n.screen.y-p.y)<10?n:null;},{id,p:click.relative}).then(x=>x.jsonValue());
      return {screen:node.screen,diagnostic:node};
    }
    const arc=await page.waitForFunction(p=>window.__qaArcs?.find(a=>Math.hypot(a.x-p.x,a.y-p.y)<10),click.relative).then(x=>x.jsonValue());
    return {screen:arc};
  }
  async function run(name,renderer,fn){
    if(process.env.MAILUO_CASE&&process.env.MAILUO_CASE!==name)return;
    const item=await setup(renderer),entry={case:name,renderer};
    try{entry.details=await fn(item.page);assert.deepEqual(item.errors,[],'uncaught browser errors');entry.status='PASS';}
    catch(e){entry.status='FAIL';entry.error=String(e.stack||e);entry.pageErrors=item.errors;}
    await screenshot(item.page,`${name}-${renderer}-${entry.status}`).catch(()=>{});await item.context.close();results.push(entry);
    fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({browser:browser.version(),base,results},null,2));
    console.log(`${entry.status} ${name} ${renderer}`,entry.status==='PASS'?JSON.stringify(entry.details):entry.error.split('\n')[0]);
  }
  for(const renderer of ['2d','3d']){
    await run('blank-workspace',renderer,async page=>{
      await button(page,'新建工作区').click();await page.getByRole('heading',{name:'空工作区'}).waitFor();
      const toolbar=page.getByRole('navigation',{name:'工作模式'}),before=await archive(page);
      assert.equal(before.records.length,0);assert.equal(before.relations.length,0);assert.equal(before.sources.length,0);
      await button(toolbar,'画布建点').click();assert.equal(await button(toolbar,'画布建点').getAttribute('aria-pressed'),'true');
      await page.getByText('点击图层空白处建点 · Esc 退出').waitFor();await screenshot(page,`${renderer}-tool-active`);
      const click1=await place(page,renderer,.60,.43,'独立甲'),first=await archive(page),r1=first.records.find(r=>r.fields.name==='独立甲');
      assert.equal(first.records.length,1);assert.ok(r1);assert.deepEqual(first.relations,before.relations);assert.deepEqual(first.sources,before.sources);
      const config1=first.views[0].authoredDisplay,layer0=config1.layers[0],d1=config1.nodeDisplays.find(n=>n.entityId===r1.id);
      assert.equal(layer0.name,'图层0');assert.equal(config1.layers.length,1);assert.equal(d1.layerId,layer0.id);assert.equal(d1.fixed,true);
      assert.ok(Number.isFinite(d1.position.x)&&Number.isFinite(d1.position.y));
      const type=first.schema.recordTypes.find(t=>t.id===r1.typeId);assert.equal(type.label,'默认空类型');
      const observed1=await observePoint(page,renderer,click1,r1.id);
      const b=await canvas(page,renderer).boundingBox(),p={x:b.x+observed1.screen.x,y:b.y+observed1.screen.y};
      const hit=await page.evaluate(({x,y})=>({tag:document.elementFromPoint(x,y)?.tagName,html:document.elementFromPoint(x,y)?.outerHTML.slice(0,180)}),p);
      assert.equal(hit.tag,'CANVAS',`created node is obstructed: ${JSON.stringify(hit)}`);
      await page.mouse.click(p.x,p.y);await page.waitForTimeout(350);assert.equal(await page.getByRole('textbox',{name:'节点名称'}).count(),0);
      assert.deepEqual(await archive(page),first,'clicking an existing node creates nothing');
      const cancelClick=await clickBlank(page,renderer,.68,.55);await page.getByRole('textbox',{name:'节点名称'}).fill('将取消');
      assert.equal(await button(toolbar,'撤销').isDisabled(),true);await page.getByRole('textbox',{name:'节点名称'}).press('Escape');
      assert.deepEqual(await archive(page),first,'cancelled draft creates nothing');
      await button(toolbar,'编辑图层').click();const editor=page.getByRole('complementary',{name:'图层编辑器'});
      await editor.getByRole('textbox',{name:'新图层名称'}).fill('第二层');await button(editor,'添加图层').click();await button(editor,'保存图层').click();
      await editor.waitFor({state:'hidden'});const list=page.getByRole('complementary',{name:'图层列表'});
      await button(list,'选择「第二层」').click();const preSecond=await archive(page);await button(toolbar,'画布建点').click();
      const click2=await place(page,renderer,.70,.62,'独立乙'),second=await archive(page),r2=second.records.find(r=>r.fields.name==='独立乙');
      assert.equal(second.records.length,2);assert.equal(r2.typeId,r1.typeId);assert.deepEqual(second.records.find(r=>r.id===r1.id),r1);
      const config2=second.views[0].authoredDisplay,layer2=config2.layers.find(l=>l.name==='第二层'),d2=config2.nodeDisplays.find(n=>n.entityId===r2.id);
      assert.equal(d2.layerId,layer2.id);assert.equal(d2.fixed,true);assert.deepEqual(config2.nodeDisplays.find(n=>n.id===d1.id),d1);
      assert.deepEqual(second.relations,before.relations);assert.deepEqual(second.sources,before.sources);
      const observed2=await observePoint(page,renderer,click2,r2.id);
      await button(toolbar,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
      assert.deepEqual(await archive(page),preSecond,'one undo restores pre-creation data and second layer');
      await button(toolbar,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
      assert.deepEqual(await archive(page),second,'one redo restores the same record and display IDs');
      await page.reload();await page.getByRole('group',{name:'当前视图图层'}).waitFor();assert.deepEqual(await archive(page),second,'reload preserves exported state');
      const liveList=page.getByRole('complementary',{name:'图层列表'});await button(liveList,'选择「第二层」').click();await button(liveList,'隐藏「第二层」').click();
      await page.getByRole('status').filter({hasText:'已隐藏「第二层」'}).waitFor();await button(toolbar,'画布建点').click();
      await page.getByRole('status').filter({hasText:'目标图层已隐藏，请先显示图层'}).waitFor();
      assert.equal(await button(toolbar,'画布建点').getAttribute('aria-pressed'),'false');
      const hidden=await archive(page);assert.deepEqual(hidden.records,second.records);assert.deepEqual(hidden.relations,second.relations);assert.deepEqual(hidden.sources,second.sources);
      fs.writeFileSync(path.join(out,`${renderer}-blank-state.json`),JSON.stringify({before,first,preSecond,second,hidden},null,2));
      return {toolHint:'点击图层空白处建点 · Esc 退出',first:{recordId:r1.id,display:d1,click:click1,screen:observed1.screen},
        cancel:cancelClick,second:{recordId:r2.id,display:d2,click:click2,screen:observed2.screen},
        currentHiddenLayer:'rejected with feedback',undoRedoAndReload:'same IDs and complete export'};
    });
    await run('existing-evidence',renderer,async page=>{
      await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'canvas-independent.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(rich))});
      await page.getByRole('status').filter({hasText:'已导入'}).waitFor();const before=await archive(page);
      for(const key of ['records','relations','sources','sourceVersions','citations'])assert.deepEqual(before[key],rich[key],`baseline ${key}`);
      assert.deepEqual(before.views[0].authoredDisplay,rich.views[0].authoredDisplay);
      const list=page.getByRole('complementary',{name:'图层列表'});await button(list,'选择「人物」').click();await page.waitForTimeout(700);
      await button(page,'画布建点').click();const click=await place(page,renderer,.61,.35,'证据旁节点');
      const after=await archive(page),newRecord=after.records.find(r=>r.fields.name==='证据旁节点');assert.ok(newRecord);
      assert.equal(after.records.length,before.records.length+1);
      for(const record of before.records)assert.deepEqual(after.records.find(r=>r.id===record.id),record);
      for(const key of ['relations','sources','sourceVersions','citations'])assert.deepEqual(after[key],before[key],key);
      for(const display of before.views[0].authoredDisplay.nodeDisplays)assert.deepEqual(after.views[0].authoredDisplay.nodeDisplays.find(n=>n.id===display.id),display);
      assert.deepEqual(after.views[0].authoredDisplay.relationDisplays,before.views[0].authoredDisplay.relationDisplays);
      assert.deepEqual(after.views[0].authoredDisplay.transitions,before.views[0].authoredDisplay.transitions);
      const display=after.views[0].authoredDisplay.nodeDisplays.find(n=>n.entityId===newRecord.id);assert.equal(display.layerId,'layer:people');
      const observed=await observePoint(page,renderer,click,newRecord.id);
      fs.writeFileSync(path.join(out,`${renderer}-existing-state.json`),JSON.stringify({before,after},null,2));
      return {recordId:newRecord.id,display,click,screen:observed.screen,unchanged:['existing record IDs','relation IDs and roles','sources','source versions','citations','display IDs','transitions']};
    });
    await run('first-create-undo',renderer,async page=>{
      await button(page,'新建工作区').click();await page.getByRole('heading',{name:'空工作区'}).waitFor();
      const before=await archive(page),toolbar=page.getByRole('navigation',{name:'工作模式'});
      await button(toolbar,'画布建点').click();const click=await place(page,renderer,.60,.43,'原子首点');const created=await archive(page);
      const record=created.records.find(r=>r.fields.name==='原子首点'),display=created.views[0].authoredDisplay.nodeDisplays.find(n=>n.entityId===record.id);
      assert.equal(created.schema.recordTypes.find(t=>t.id===record.typeId).label,'默认空类型');
      assert.equal(created.views[0].authoredDisplay.layers[0].name,'图层0');
      await observePoint(page,renderer,click,record.id);
      await button(toolbar,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();const undone=await archive(page);
      await button(toolbar,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();const redone=await archive(page);
      fs.writeFileSync(path.join(out,`${renderer}-first-undo.json`),JSON.stringify({before,created,undone,redone},null,2));
      assert.deepEqual(redone,created,'redo of the first point must restore the same IDs and layer');
      assert.deepEqual(undone,before,'undo of the first point must also restore initial schema and view');
      return {recordId:record.id,displayId:display.id,typeId:record.typeId,layerId:display.layerId,undo:'exact initial export',redo:'exact first-created export'};
    });
    await run('first-undo-reload',renderer,async page=>{
      await button(page,'新建工作区').click();await page.getByRole('heading',{name:'空工作区'}).waitFor();
      const before=await archive(page),toolbar=page.getByRole('navigation',{name:'工作模式'});
      await button(toolbar,'画布建点').click();await place(page,renderer,.60,.43,'撤销后刷新');
      await button(toolbar,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();const undone=await archive(page);
      await page.reload();await page.getByRole('heading',{name:'空工作区'}).waitFor();const reopened=await archive(page);
      fs.writeFileSync(path.join(out,`${renderer}-first-undo-reload.json`),JSON.stringify({before,undone,reopened},null,2));
      assert.deepEqual(reopened,undone,'reload must preserve the undo result');
      assert.deepEqual(reopened,before,'after undo and reload the exported workspace must equal the initial workspace');
      return {views:reopened.views};
    });
  }
  await browser.close();if(results.some(r=>r.status==='FAIL'))process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
