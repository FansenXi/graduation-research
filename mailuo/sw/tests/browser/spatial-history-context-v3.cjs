'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/',dir=process.env.MAILUO_BROWSER_EVIDENCE,mode=process.env.SPATIAL_SCENARIO||'history';
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
const hash=x=>createHash('sha256').update(x).digest('hex');
const display=(w,id='node:a:letters')=>w.views[0].authoredDisplay.nodeDisplays.find(n=>n.id===id);
async function saved(page){return page.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache(key);
  return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace)),history:x.history};});}
async function capture(page,name){const x=await saved(page);if(dir)fs.writeFileSync(path.join(dir,`${name}.json`),JSON.stringify(x,null,2),{flag:'wx'});console.log(name+' workspace sha256='+hash(JSON.stringify(x.workspace)));return x;}
async function shot(page,name){if(dir)await page.screenshot({path:path.join(dir,`${name}.png`)});}
async function require3d(page,label){await page.waitForTimeout(600);assert.equal(await page.locator('.spatial-canvas-host canvas').first().isVisible(),true,label+': expected active 3D');
  assert.equal(await page.locator('canvas.atlas-canvas').count(),0,label+': unexpected 2D');assert.equal(await page.getByText('三维画布暂不可用',{exact:true}).count(),0,label+': unexpected fault');}
async function waitWorkspace(page,expected){await page.waitForFunction(async expected=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache(key);
  return JSON.stringify(await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace)))===JSON.stringify(expected);},expected,{timeout:20000});}
async function run(){
  const f=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  f.formatVersion='0.5.2';f.exchange={format:'mailuo-exchange',version:1};f.views=f.views.slice(0,1);delete f.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').fixed;
  const codec=await import('../../dist/project-files/src/index.js');const bytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(f)),{name:'三维历史测试',sourceName:'输入.json'}));
  console.log('scenario='+mode+' input sha256='+hash(bytes));if(dir){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'input.mlproj'),bytes,{flag:'wx'});}
  const browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  console.log('browser='+browser.version());const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
  await context.addInitScript(({mode})=>{
    Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});
    if(mode==='no-webgl'){const get=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...args){return String(type).startsWith('webgl')?null:get.call(this,type,...args);};}
    if(mode==='slow'){const raf=window.requestAnimationFrame.bind(window);window.requestAnimationFrame=callback=>raf(time=>{const until=performance.now()+45;while(performance.now()<until){}callback(time);});}
    const original=CanvasRenderingContext2D.prototype.fillText;CanvasRenderingContext2D.prototype.fillText=function(...args){if(this.canvas.dataset.atlasCanvas&&String(args[0]).includes('通信')){
      const m=this.getTransform(),d=Math.min(2,devicePixelRatio||1);window.__testCamera={x:m.e/d,y:m.f/d,scale:m.a/d};}return original.apply(this,args);};
  },{mode});
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',e=>console.log('PAGE_ERROR '+e));
  try{
    const query=mode==='2d'?'?renderer=2d':mode==='no-webgl'?'?resume=1':'?renderer=3d';
    await page.goto(new URL(query||'/',base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();await button(page,'项目文件').click();
    const choose=page.waitForEvent('filechooser');await button(page,'打开项目').click();const warning=page.getByRole('dialog',{name:'未保存的修改'});
    if(await warning.isVisible())await button(warning,'切换并打开').click();await(await choose).setFiles({name:'input.mlproj',mimeType:'application/zip',buffer:bytes});
    await page.getByText('三维历史测试',{exact:true}).waitFor();await button(page,'项目文件').click();
    const initial=await capture(page,'initial');
    if(mode==='no-webgl'){
      await page.getByText('三维画布暂不可用',{exact:true}).waitFor();assert.equal(await page.locator('canvas.atlas-canvas').count(),0);
      const pref=await page.evaluate(()=>localStorage.getItem('mailuo.renderer.v1'));assert.notEqual(pref,'2d');await shot(page,'no-webgl');
      await button(page,'重试').click();await page.getByText('三维画布暂不可用',{exact:true}).waitFor();assert.deepEqual(await capture(page,'unavailable-after-retry'),initial);
      console.log('PASS unavailable WebGL retains workspace/history and preference on retry');return;
    }
    if(mode==='2d'){
      await page.locator('canvas.atlas-canvas').waitFor();await page.getByLabel('搜索知识对象').fill('甲');await button(page,'甲').click();
      await button(page.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();await page.locator('#field-name').fill('甲二维');await button(page,'更新当前记录').click();
      await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();assert.equal((await saved(page)).workspace.records.find(r=>r.id==='person:a').fields.name,'甲二维');
      await shot(page,'2d');console.log('PASS explicit 2D and editing');return;
    }
    await page.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await require3d(page,'open');
    await page.evaluate(()=>{window.__projectionGuards=[];new MutationObserver(()=>{
      const main=document.querySelector('main.canvas-frame'),root=document.querySelector('.workspace');
      if(main?.getAttribute('data-projection-pending')==='true')window.__projectionGuards.push({rootInert:root?.inert,mainInert:main.inert,
        overlay:!!main.querySelector(':scope > .spatial-loading')});
    }).observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-projection-pending']});});
    if(mode==='switch'){
      await page.getByLabel('搜索知识对象').fill('甲');await button(page,'甲').click();
      const box=await page.locator('.spatial-canvas-host canvas').first().boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
      await page.mouse.wheel(0,-650);await page.waitForTimeout(900);const oldCamera=await page.evaluate(()=>window.__spatialDebug.snapshot().camera);
      const second=structuredClone(f);second.id='fixture:second-workspace';second.records[0].fields.name='第二项目甲';
      const secondBytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(second)),{name:'第二工作区',sourceName:'第二输入.json'}));
      if(dir)fs.writeFileSync(path.join(dir,'second-input.mlproj'),secondBytes,{flag:'wx'});
      await button(page,'项目文件').click();const chooseSecond=page.waitForEvent('filechooser');await button(page,'打开项目').click();
      const confirm=page.getByRole('dialog',{name:'未保存的修改'});if(await confirm.isVisible())await button(confirm,'切换并打开').click();
      await(await chooseSecond).setFiles({name:'second.mlproj',mimeType:'application/zip',buffer:secondBytes});await page.getByText('第二工作区',{exact:true}).waitFor();
      await page.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await require3d(page,'workspace switch');
      const after=await capture(page,'second-workspace');assert.equal(after.workspace.id,'fixture:second-workspace');
      assert.equal(after.workspace.records.find(r=>r.id==='person:a').fields.name,'第二项目甲');
      assert.equal(await page.getByRole('region',{name:'选中节点操作'}).count(),0,'previous selection is cleared');
      const newCamera=await page.evaluate(()=>window.__spatialDebug.snapshot().camera);assert.notDeepEqual(newCamera,oldCamera,'new workspace must not reuse old camera');
      if(dir)fs.writeFileSync(path.join(dir,'cameras.json'),JSON.stringify({oldCamera,newCamera},null,2),{flag:'wx'});
      await page.getByLabel('搜索知识对象').fill('第二项目甲');await button(page,'第二项目甲').waitFor();await shot(page,'switched');console.log('PASS workspace switch uses new data and selection');return;
    }
    if(mode==='slow'){
      await page.waitForTimeout(16000);await require3d(page,'slow frames');const stats=await page.evaluate(()=>window.__spatialDebug?.snapshot()?.stats);console.log('slow frame stats='+JSON.stringify(stats));
      assert.ok(stats&&stats.p95>=34,'controlled frames must reach slow-frame condition');await shot(page,'slow');console.log('PASS slow frames retain 3D');return;
    }
    await page.getByLabel('搜索知识对象').fill('甲');await button(page,'甲').click();await button(page.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
    await page.locator('#field-name').fill('甲修订');await button(page,'更新当前记录').click();await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();await button(page,'关闭编辑面板').click();
    const renamed=await capture(page,'renamed');await require3d(page,'rename');
    assert.equal(renamed.workspace.records.find(r=>r.id==='person:a').fields.name,'甲修订');
    for(const key of ['views','relations','sources'])assert.deepEqual(renamed.workspace[key],initial.workspace[key],`rename preserves ${key}`);
    const rid=JSON.stringify(['node-display','view:layers','node:a:letters']);await page.waitForFunction(id=>window.__spatialDebug?.diagnose?.()?.nodes.find(n=>n.renderId===id)?.frame?.weight>.99,rid);
    await button(page.getByRole('navigation',{name:'工作模式'}),'移动').click();const canvas=page.locator('.spatial-canvas-host canvas').first(),box=await canvas.boundingBox();
    const point=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===id).screen,rid);
    await page.mouse.move(box.x+point.x,box.y+point.y);await page.mouse.down();await page.mouse.move(box.x+point.x+75,box.y+point.y+45,{steps:8});await page.mouse.up();
    await page.getByRole('status').filter({hasText:'已移动 1 个节点显示'}).waitFor();const moved=await capture(page,'moved');await require3d(page,'move');
    assert.equal(Object.hasOwn(display(renamed.workspace),'fixed'),false);assert.equal(display(moved.workspace).fixed,true);assert.notDeepEqual(display(moved.workspace).position,display(renamed.workspace).position);
    const onlyMove=structuredClone(moved.workspace),nodes=onlyMove.views[0].authoredDisplay.nodeDisplays;
    nodes.splice(nodes.findIndex(n=>n.id==='node:a:letters'),1,structuredClone(display(renamed.workspace)));
    assert.deepEqual(onlyMove,renamed.workspace,'drag leaves all other workspace content unchanged');
    if(mode==='lost'){
      await button(page,'撤销').click();await waitWorkspace(page,renamed.workspace);await require3d(page,'undo before fault');
      const suspended=await capture(page,'pre-fault-undone'),stacks=JSON.parse(suspended.history.serialized).state;
      assert.ok(stacks.past.length>0&&stacks.future.length>0,'fault must preserve both nonempty history stacks');
      const pref=await page.evaluate(()=>localStorage.getItem('mailuo.renderer.v1'));await page.evaluate(()=>{
        const canvas=document.querySelector('.spatial-canvas-host canvas');canvas.addEventListener('webglcontextlost',()=>{
          window.__testLossEvent={connected:canvas.isConnected,active:canvas===document.querySelector('.spatial-canvas-host canvas'),time:Date.now()};},{once:true});
        window.__spatialDebug.actions.simulateContextLoss();});
      await page.getByText('三维画布暂不可用',{exact:true}).waitFor();assert.equal(await page.locator('canvas.atlas-canvas').count(),0);assert.equal(await page.evaluate(()=>localStorage.getItem('mailuo.renderer.v1')),pref);
      const event=await page.evaluate(()=>window.__testLossEvent);assert.equal(event?.connected,true);assert.equal(event?.active,true);console.log('active loss event='+JSON.stringify(event));
      assert.deepEqual(await capture(page,'after-fault'),suspended);await shot(page,'lost');await button(page,'重试').click();await page.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});
      await require3d(page,'retry');assert.deepEqual(await capture(page,'after-retry'),suspended);await button(page,'重做').click();await waitWorkspace(page,moved.workspace);await require3d(page,'redo after retry');
      await button(page,'撤销').click();await waitWorkspace(page,renamed.workspace);await require3d(page,'undo after retry');await shot(page,'retried');console.log('PASS active context loss, retry and both history stacks');return;
    }
    for(const [label,expected] of [['undo-move',renamed],['undo-name',initial],['redo-name',renamed],['redo-move',moved]]){
      await button(page,label.startsWith('undo')?'撤销':'重做').click();await waitWorkspace(page,expected.workspace);assert.deepEqual((await capture(page,label)).workspace,expected.workspace);await require3d(page,label);
    }
    const guards=await page.evaluate(()=>window.__projectionGuards);assert.ok(guards.length>0,'observe pending projection');
    assert.ok(guards.every(g=>g.rootInert&&g.mainInert&&g.overlay),'pending projection must be covered and noninteractive');
    if(dir)fs.writeFileSync(path.join(dir,'projection-guards.json'),JSON.stringify(guards,null,2),{flag:'wx'});
    await shot(page,'history');console.log('PASS real project 3D history and fixed state');
  }catch(error){await shot(page,'failure');throw error;}finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
