'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const renderer=process.env.MAILUO_RENDERER||'3d';
const input=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
const button=(root,name)=>root.getByRole('button',{name,exact:true});

async function run(){
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
    page.setDefaultTimeout(12000);
    await page.addInitScript(()=>{
      const original=CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText=function(...args){
        if(this.canvas.dataset.atlasCanvas&&String(args[0]).includes('通信')){
          const m=this.getTransform(),d=Math.min(2,devicePixelRatio||1);
          window.__searchDragCamera={x:m.e/d,y:m.f/d,scale:m.a/d};
        }
        return original.apply(this,args);
      };
    });
    await page.goto(new URL('?renderer=3d',base).href);
    const id=randomUUID(),key=`workspace:${id}`;
    const initial=await page.evaluate(async({raw,key})=>{
      const work=await import('/src/workspace.ts'),cache=await import('/src/app-project-cache.ts');
      raw.formatVersion='0.5.2';raw.exchange={format:'mailuo-exchange',version:1};
      const source=await work.parseWorkspace(JSON.stringify(raw));
      const copy=await work.createV3WorkspaceCopy(source,key);
      await cache.createWorkspaceCache(cache.captureWorkspaceCache(copy),key,{name:'search drag acceptance'});
      return work.materializeWorkspace(copy);
    },{raw:input,key});
    const read=()=>page.evaluate(async key=>{
      const history=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
      const saved=await history.readWorkspaceHistoryCache(key);
      return work.materializeWorkspace(work.workspaceFromLocalSession(saved.workspace));
    },key);
    const waitState=(name,position)=>page.waitForFunction(async({key,name,position})=>{
      const history=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
      const saved=await history.readWorkspaceHistoryCache(key);
      const data=await work.materializeWorkspace(work.workspaceFromLocalSession(saved.workspace));
      return data.records.find(r=>r.id==='person:a').fields.name===name&&
        JSON.stringify(data.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').position)===JSON.stringify(position);
    },{key,name,position});
    await page.goto(new URL(`?workspace=${id}&renderer=${renderer}`,base).href);
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill('甲');
    await button(page,'甲').click();
    await button(page.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
    await page.locator('#field-name').fill('甲修订');
    await button(page,'更新当前记录').click();
    await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    await button(page,'关闭编辑面板').click();
    const renderId=JSON.stringify(['node-display','view:layers','node:a:letters']);
    await page.waitForFunction(({renderer,renderId})=>renderer==='2d'?!!window.__searchDragCamera:
      window.__spatialDebug?.diagnose()?.nodes.find(node=>node.renderId===renderId)?.frame?.weight>.99,{renderer,renderId});
    await page.waitForTimeout(600);
    const canvas=page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first(),bounds=await canvas.boundingBox();
    const locate=()=>page.evaluate(({renderer,renderId})=>renderer==='2d'?
      {x:window.__searchDragCamera.x+10*window.__searchDragCamera.scale,y:window.__searchDragCamera.y+20*window.__searchDragCamera.scale}:
      window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===renderId).screen,{renderer,renderId});
    await button(page.getByRole('navigation',{name:'工作模式'}),'移动').click();
    const start=await locate();
    await page.mouse.move(bounds.x+start.x,bounds.y+start.y);
    await page.mouse.down();
    await page.mouse.move(bounds.x+start.x+75,bounds.y+start.y+45,{steps:8});
    await page.mouse.up();
    await page.waitForTimeout(1800);
    const after=await read(),statuses=await page.getByRole('status').allTextContents();
    const observation={renderer,start,bounds,statuses,name:after.records.find(r=>r.id==='person:a').fields.name,
      before:initial.views[0].authoredDisplay.nodeDisplays,after:after.views[0].authoredDisplay.nodeDisplays};
    console.log('OBSERVED '+JSON.stringify(observation));
    if(process.env.MAILUO_BROWSER_EVIDENCE){
      fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
      fs.writeFileSync(path.join(process.env.MAILUO_BROWSER_EVIDENCE,`${renderer}-observed.json`),JSON.stringify(observation,null,2));
      await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,`${renderer}-after-drag.png`)});
    }
    if(process.env.MAILUO_BASELINE)return;
    assert.ok(statuses.some(x=>x.includes('已移动 1 个节点显示')));
    assert.notDeepEqual(after.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').position,{x:10,y:20});
    assert.deepEqual(after.views[0].authoredDisplay.nodeDisplays.filter(n=>n.id!=='node:a:letters'),initial.views[0].authoredDisplay.nodeDisplays.filter(n=>n.id!=='node:a:letters'));
    const restoredView=structuredClone(after.views[0]);
    restoredView.authoredDisplay.nodeDisplays=structuredClone(initial.views[0].authoredDisplay.nodeDisplays);
    assert.deepEqual(restoredView,initial.views[0],'drag must not alter relations, styles or other view settings');
    assert.deepEqual(after.views[1],initial.views[1]);
    assert.deepEqual(after.relations,initial.relations);assert.deepEqual(after.sources,initial.sources);
    assert.deepEqual(after.records.filter(r=>r.id!=='person:a'),initial.records.filter(r=>r.id!=='person:a'));
    await button(page,'撤销').click();
    await waitState('甲修订',{x:10,y:20});
    const undoDrag=await read();
    assert.equal(undoDrag.records.find(r=>r.id==='person:a').fields.name,'甲修订');
    assert.deepEqual(undoDrag.views,initial.views);
    await button(page,'撤销').click();
    await waitState('甲',{x:10,y:20});
    const undoName=await read();
    assert.equal(undoName.records.find(r=>r.id==='person:a').fields.name,'甲');
    assert.deepEqual(undoName.views,initial.views);
    await button(page,'重做').click();
    await waitState('甲修订',{x:10,y:20});
    const redoName=await read();
    assert.equal(redoName.records.find(r=>r.id==='person:a').fields.name,'甲修订');
    assert.deepEqual(redoName.views,initial.views);
    await button(page,'重做').click();
    await waitState('甲修订',after.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').position);
    assert.deepEqual(await read(),after);
    await button(page,'撤销').click();
    await waitState('甲修订',{x:10,y:20});
    await button(page.getByRole('navigation',{name:'工作模式'}),'移动').click();
    const pointFor=(displayId,position)=>page.evaluate(({renderer,displayId,position})=>{
      if(renderer==='2d')return {x:window.__searchDragCamera.x+position.x*window.__searchDragCamera.scale,
        y:window.__searchDragCamera.y+position.y*window.__searchDragCamera.scale};
      return window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===JSON.stringify(['node-display','view:layers',displayId])).screen;
    },{renderer,displayId,position});
    const a=await pointFor('node:a:letters',{x:10,y:20});
    const b=await pointFor('node:b:letters',{x:110,y:20});
    await page.mouse.click(bounds.x+a.x,bounds.y+a.y);
    await page.keyboard.down('Control');
    await page.mouse.click(bounds.x+b.x,bounds.y+b.y);
    await page.keyboard.up('Control');
    await button(page.getByRole('navigation',{name:'工作模式'}),'移动').click();
    await page.mouse.move(bounds.x+a.x,bounds.y+a.y);
    await page.mouse.down();
    await page.mouse.move(bounds.x+a.x+45,bounds.y+a.y+30,{steps:8});
    await page.mouse.up();
    await page.getByRole('status').filter({hasText:'已移动 2 个节点显示'}).waitFor();
    const multi=await read();
    const displays=multi.views[0].authoredDisplay.nodeDisplays;
    for(const id of ['node:a:letters','node:b:letters'])
      assert.notDeepEqual(displays.find(n=>n.id===id).position,initial.views[0].authoredDisplay.nodeDisplays.find(n=>n.id===id).position);
    assert.deepEqual(displays.filter(n=>!['node:a:letters','node:b:letters'].includes(n.id)),
      initial.views[0].authoredDisplay.nodeDisplays.filter(n=>!['node:a:letters','node:b:letters'].includes(n.id)));
    const movedA=displays.find(n=>n.id==='node:a:letters').position;
    const movedPoint=await pointFor('node:a:letters',movedA);
    await page.mouse.move(bounds.x+movedPoint.x,bounds.y+movedPoint.y);
    await page.mouse.down();
    await page.mouse.move(bounds.x+movedPoint.x+30,bounds.y+movedPoint.y+20,{steps:5});
    await page.keyboard.press('Escape');await page.mouse.up();
    await page.waitForTimeout(500);
    assert.deepEqual(await read(),multi,'cancellation must not persist a move');
    if(process.env.MAILUO_BROWSER_EVIDENCE)await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,`${renderer}-multi-cancel.png`)});
    await button(page,'撤销').click();
    await waitState('甲修订',{x:10,y:20});
    assert.deepEqual((await read()).views,initial.views,'cancel must not create a history entry before the multi-drag');
    await button(page,'重做').click();
    await waitState('甲修订',movedA);
    assert.deepEqual(await read(),multi,'redo must restore the whole multi-drag');
    console.log(`PASS ${renderer}: multi-selection and cancellation`);
    console.log(`PASS ${renderer}: direct drag and ordered undo/redo`);
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
