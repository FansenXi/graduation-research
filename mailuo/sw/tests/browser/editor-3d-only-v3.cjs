'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/',dir=process.env.MAILUO_BROWSER_EVIDENCE,mode=process.env.ENTRY_VARIANT||'none';
const button=(p,n)=>p.getByRole('button',{name:n,exact:true});
const hash=x=>createHash('sha256').update(x).digest('hex');
async function saved(page){return page.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache(key);
  return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace)),history:x.history};});}
async function capture(page,name){const state=await saved(page);if(dir)fs.writeFileSync(path.join(dir,`${name}.json`),JSON.stringify(state,null,2),{flag:'wx'});
  console.log(name+' workspace sha256='+hash(JSON.stringify(state.workspace)));return state;}
async function shot(page,name){if(dir)await page.screenshot({path:path.join(dir,`${name}.png`)});}
async function threeD(page,label){await page.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await page.waitForTimeout(450);
  assert.equal(await page.locator('canvas.atlas-canvas').count(),0,label+': no 2D canvas');assert.equal(await page.locator('.renderer-toggle').count(),0,label+': no renderer toggle');
  assert.equal(await page.getByText('三维画布暂不可用',{exact:true}).count(),0,label+': no 3D fault');}
async function waitName(page,name){await page.waitForFunction(async name=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),x=await h.readWorkspaceHistoryCache(key);
  return (await w.materializeWorkspace(w.workspaceFromLocalSession(x.workspace))).records.find(r=>r.id==='person:a').fields.name===name;},name);}
async function run(){
  if(mode==='atomic'){
    const result=require('node:child_process').spawnSync(process.execPath,[path.join(__dirname,'integrated-copy-drag-history-v3.cjs')],
      {env:{...process.env,MAILUO_RENDERER:'3d'},stdio:'inherit'});
    if(result.error)throw result.error;assert.equal(result.status,0,'3D atomic copy and drag scenario');return;
  }
  const f=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  f.formatVersion='0.5.2';f.exchange={format:'mailuo-exchange',version:1};f.views=f.views.slice(0,1);
  f.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  const v=f.views[0],cfg=v.authoredDisplay;cfg.nodeDisplays=cfg.nodeDisplays.filter(n=>n.id!=='node:b:people');
  cfg.nodeDisplays.push({id:'node:c:people',entityId:'person:c',layerId:'layer:people',position:{x:250,y:120},fixed:true});
  cfg.relationDisplays=cfg.relationDisplays.filter(d=>d.layerId==='layer:letters');
  v.authoredStyles={format:'mailuo-authored-styles',version:1,node:{defaults:{fill:'#111111'},layers:[{layerId:'layer:people',style:{fill:'#00aa00'}}],rules:[],
    displays:[{nodeDisplayId:'node:a:people',style:{shape:'diamond',fill:'#246810'}},{nodeDisplayId:'node:c:people',style:{shape:'circle'}}]},
    edge:{defaults:{color:'#111111',widthPx:1},layers:[],rules:[],displays:[]}};
  f.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙来信'}]}];
  f.citations=[{id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:4},excerpt:'甲乙来信'},status:'unverified'}];
  const codec=await import('../../dist/project-files/src/index.js');const bytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(f)),{name:'三维唯一入口测试',sourceName:'输入.json'}));
  const expected=(await codec.decodeProject(bytes)).workspace;console.log('variant='+mode+' input sha256='+hash(bytes));
  if(dir){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'input.mlproj'),bytes,{flag:'wx'});fs.writeFileSync(path.join(dir,'input-workspace.json'),JSON.stringify(expected,null,2),{flag:'wx'});}
  const browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});console.log('browser='+browser.version());
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
  await context.addInitScript(({mode})=>{
    Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});
    if(['pref','both','nogl'].includes(mode))localStorage.setItem('mailuo.renderer.v1','2d');
    if(mode==='nogl'||mode==='preview-nogl'){const get=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...args){return String(type).startsWith('webgl')?null:get.call(this,type,...args);};}
    if(mode==='slow'){const raf=window.requestAnimationFrame.bind(window);window.requestAnimationFrame=callback=>raf(time=>{const until=performance.now()+45;while(performance.now()<until){}callback(time);});}
  },{mode});
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',e=>console.log('PAGE_ERROR '+e));
  try{
    if(mode==='preview-nogl'){
      await page.goto(new URL('spatial.html?pack=history-seed',base).href);await page.getByText('三维画布暂不可用',{exact:true}).waitFor();
      assert.equal(await page.locator('canvas.atlas-canvas').count(),0);assert.equal(await page.getByText(/退回二维|切换到二维/).count(),0);
      await button(page,'重试').click();await page.getByText('三维画布暂不可用',{exact:true}).waitFor();await shot(page,'preview-fault');
      console.log('PASS standalone 3D preview fault and retry');return;
    }
    const query=['query','both','nogl'].includes(mode)?'?renderer=2d':'?resume=1';await page.goto(new URL(query,base).href);
    await page.getByRole('heading',{name:'空工作区'}).waitFor();await button(page,'项目文件').click();const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
    const warn=page.getByRole('dialog',{name:'未保存的修改'});if(await warn.isVisible())await button(warn,'切换并打开').click();
    await(await chooser).setFiles({name:'input.mlproj',mimeType:'application/zip',buffer:bytes});await page.getByText('三维唯一入口测试',{exact:true}).waitFor();await button(page,'项目文件').click();
    const initial=await capture(page,'after-open');assert.deepEqual(initial.workspace,expected,'opening preserves complete project workspace');
    if(dir)assert.equal(hash(fs.readFileSync(path.join(dir,'input.mlproj'))),hash(bytes),'source project remains unchanged');
    if(mode==='nogl'){
      await page.getByText('三维画布暂不可用',{exact:true}).waitFor();assert.equal(await page.locator('canvas.atlas-canvas').count(),0);assert.equal(await page.locator('.renderer-toggle').count(),0);
      assert.equal(await page.evaluate(()=>localStorage.getItem('mailuo.renderer.v1')),'2d','old preference is not overwritten');
      assert.ok(!(await page.getByRole('status').allTextContents()).some(s=>s.includes('已进入三维')));await shot(page,'unavailable');
      await button(page,'重试').click();await page.getByText('三维画布暂不可用',{exact:true}).waitFor();assert.deepEqual(await capture(page,'after-failed-retry'),initial);
      assert.equal(await page.locator('canvas.atlas-canvas').count(),0);console.log('PASS legacy preference and URL cannot select 2D without WebGL');return;
    }
    await threeD(page,'open');
    if(mode==='slow'){
      await page.waitForTimeout(16000);await threeD(page,'slow frames');const stats=await page.evaluate(()=>window.__spatialDebug?.snapshot()?.stats);
      console.log('slow frame stats='+JSON.stringify(stats));assert.ok(stats&&stats.p95>=34);assert.deepEqual(await capture(page,'after-slow'),initial);
      await shot(page,'slow');console.log('PASS sustained slow frames retain 3D');return;
    }
    if(mode==='switch'){
      await page.getByLabel('搜索知识对象').fill('甲');await button(page,'甲').click();
      const bounds=await page.locator('.spatial-canvas-host canvas').first().boundingBox();await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
      await page.mouse.wheel(0,-650);await page.waitForTimeout(900);const oldCamera=await page.evaluate(()=>window.__spatialDebug.snapshot().camera);
      const second=structuredClone(f);second.id='fixture:second-3d-only';second.records[0].fields.name='新项目甲';
      const nextBytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(second)),{name:'第二三维项目',sourceName:'第二输入.json'}));
      if(dir)fs.writeFileSync(path.join(dir,'second-input.mlproj'),nextBytes,{flag:'wx'});
      await button(page,'项目文件').click();const chooseNext=page.waitForEvent('filechooser');await button(page,'打开项目').click();
      const warning=page.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
      await(await chooseNext).setFiles({name:'second.mlproj',mimeType:'application/zip',buffer:nextBytes});await page.getByText('第二三维项目',{exact:true}).waitFor();
      await threeD(page,'second workspace');const after=await capture(page,'second-workspace');assert.deepEqual(after.workspace,(await codec.decodeProject(nextBytes)).workspace);
      assert.equal(await page.getByRole('region',{name:'选中节点操作'}).count(),0,'old selection is cleared');
      const newCamera=await page.evaluate(()=>window.__spatialDebug.snapshot().camera);assert.notDeepEqual(newCamera,oldCamera,'old camera is not reused');
      if(dir)fs.writeFileSync(path.join(dir,'cameras.json'),JSON.stringify({oldCamera,newCamera},null,2),{flag:'wx'});
      await page.getByLabel('搜索知识对象').fill('新项目甲');await button(page,'新项目甲').waitFor();await shot(page,'second-workspace');
      console.log('PASS workspace switch uses new project, selection and camera');return;
    }
    await page.getByLabel('搜索知识对象').fill('甲');await button(page,'甲').click();
    await button(page.getByRole('region',{name:'选中节点操作'}),'编辑记录').waitFor();assert.deepEqual(await saved(page),initial,'selection does not edit project');
    await page.evaluate(()=>{window.__spatialDebug.actions.setRenderer('2d');window.__spatialDebug.actions.setQuality('2d');});
    await threeD(page,'legacy diagnostic request');assert.deepEqual(await saved(page),initial,'diagnostic request does not edit project');
    const debug=button(page,'调试');if(await debug.isVisible()){await debug.click();const panel=page.getByRole('complementary',{name:'三维调试面板'});await panel.waitFor();
      assert.equal(await panel.getByText('二维降级',{exact:true}).count(),0);await button(panel,'关闭').click();}
    await shot(page,'opened');const url=new URL(page.url());url.searchParams.set('renderer','2d');await page.goto(url.href);
    await page.getByLabel('搜索知识对象').waitFor();await threeD(page,'old link reopen');assert.deepEqual(await capture(page,'legacy-link-reopen'),initial);
    await page.reload();await page.getByLabel('搜索知识对象').waitFor();await threeD(page,'refresh');assert.deepEqual(await capture(page,'refreshed'),initial);
    if(mode!=='active'){await shot(page,'refreshed');console.log('PASS old entry, preference, diagnostic requests and reload retain 3D');return;}
    const rename=async(from,to)=>{await page.getByLabel('搜索知识对象').fill(from);await button(page,from).click();await button(page.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
      await page.locator('#field-name').fill(to);await button(page,'更新当前记录').click();await waitName(page,to);await button(page,'关闭编辑面板').click();};
    await rename('甲','甲一');await rename('甲一','甲二');await button(page,'撤销').click();await waitName(page,'甲一');await threeD(page,'pre-fault');
    const before=await capture(page,'pre-fault'),stacks=JSON.parse(before.history.serialized).state;assert.ok(stacks.past.length&&stacks.future.length);
    await page.evaluate(()=>{const canvas=document.querySelector('.spatial-canvas-host canvas');canvas.addEventListener('webglcontextlost',()=>{
      window.__activeLoss={connected:canvas.isConnected,active:canvas===document.querySelector('.spatial-canvas-host canvas')};},{once:true});window.__spatialDebug.actions.simulateContextLoss();});
    await page.getByText('三维画布暂不可用',{exact:true}).waitFor();const event=await page.evaluate(()=>window.__activeLoss);assert.deepEqual(event,{connected:true,active:true});
    assert.equal(await page.locator('canvas.atlas-canvas').count(),0);assert.deepEqual(await capture(page,'after-fault'),before);await shot(page,'fault');
    await button(page,'重试').click();await threeD(page,'retry');assert.deepEqual(await capture(page,'after-retry'),before);await button(page,'重做').click();await waitName(page,'甲二');
    await threeD(page,'redo');await button(page,'撤销').click();await waitName(page,'甲一');await threeD(page,'undo');await shot(page,'recovered');
    console.log('PASS active 3D loss and retry preserve both history stacks');
  }catch(error){await shot(page,'failure');throw error;}finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
