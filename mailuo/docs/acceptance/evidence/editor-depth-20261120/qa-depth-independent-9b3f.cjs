'use strict';
const { chromium }=require('C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const base='http://127.0.0.1:19943/';
const evidence='D:/Grad/mailuo/_work/qa-depth-9b3f8f3/evidence';
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
fs.mkdirSync(evidence,{recursive:true});

async function read(page){return page.evaluate(async()=>{
  const id=new URL(location.href).searchParams.get('workspace');
  const cache=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
  const state=await cache.readWorkspaceHistoryCache('workspace:'+id);
  return work.materializeWorkspace(work.workspaceFromLocalSession(state.workspace));
});}
async function waitRecords(page,count){await page.waitForFunction(async count=>{
  const id=new URL(location.href).searchParams.get('workspace');
  const cache=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
  const state=await cache.readWorkspaceHistoryCache('workspace:'+id);
  return state?.workspace&&(await work.materializeWorkspace(work.workspaceFromLocalSession(state.workspace))).records.length===count;
},count);}
async function capture(page,name){await page.screenshot({path:path.join(evidence,name)});}
async function createNode(page,canvas,name,fx,fy){
  const bounds=await canvas.boundingBox();const point={x:bounds.width*fx,y:bounds.height*fy};
  await page.mouse.click(bounds.x+point.x,bounds.y+point.y);
  const field=page.getByRole('textbox',{name:'节点名称'});await field.waitFor();
  await field.fill(name);await field.press('Enter');await field.waitFor({state:'hidden'});
  await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();return point;
}
async function run(){
  const browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const options={viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true};
  const context=await browser.newContext(options);
  await context.addInitScript(()=>{Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});localStorage.setItem('mailuo.renderer.v1','3d');});
  const page=await context.newPage();page.setDefaultTimeout(18000);
  const errors=[];page.on('pageerror',e=>errors.push(String(e)));
  try{
    await page.goto(base);await button(page,'新建工作区').click();
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    const toolbar=page.getByRole('navigation',{name:'工作模式'});
    await button(toolbar,'画布建点').click();
    const canvas=page.locator('.spatial-canvas-host canvas').first();await canvas.waitFor();
    await createNode(page,canvas,'独立甲',.59,.41);await waitRecords(page,1);
    await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.some(x=>x.kind==='record'&&x.frame?.visible));
    await delay(1800);
    await createNode(page,canvas,'独立乙',.74,.60);await waitRecords(page,2);
    await button(toolbar,'画布建点').click();
    const firstRaw=await read(page),initialNames=Object.fromEntries(firstRaw.records.map(x=>[x.fields.name,x.id]));
    await page.waitForFunction(ids=>{const n=window.__spatialDebug?.diagnose()?.nodes||[];return Object.values(ids).every(id=>n.some(x=>x.entityId===id&&x.screen.inFront));},initialNames);
    async function pick(id){const node=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(x=>x.entityId===id),id),b=await canvas.boundingBox();await page.mouse.click(b.x+node.screen.x,b.y+node.screen.y);}
    await button(toolbar,'连线').click();await pick(initialNames['独立甲']);
    await page.getByRole('status').filter({hasText:'请选择同一图层中的终点'}).waitFor();
    await pick(initialNames['独立乙']);await page.getByRole('status').filter({hasText:'已建立关系'}).waitFor();
    await button(toolbar,'连线').click();
    await button(toolbar,'编辑图层').click();const editor=page.getByRole('complementary',{name:'图层编辑器'});
    await editor.getByRole('textbox',{name:'新图层名称'}).fill('独立第二层');
    await button(editor,'添加图层').click();await button(editor,'保存图层').click();await editor.waitFor({state:'hidden'});
    const list=page.getByRole('group',{name:'当前视图图层'});
    await button(list,'选择「独立第二层」').click();
    await page.waitForFunction(()=>Math.abs((window.__spatialDebug?.diagnose()?.cameraTarget?.[2]??Infinity)+5.5)<1e-6);
    const target=await page.evaluate(()=>window.__spatialDebug.diagnose().cameraTarget);
    await button(toolbar,'画布建点').click();const point=await createNode(page,canvas,'独立丙',.70,.64);await waitRecords(page,3);
    let saved=await read(page);const ids=Object.fromEntries(saved.records.map(x=>[x.fields.name,x.id]));
    const config=saved.views[0].authoredDisplay,first=config.layers.find(x=>x.name==='图层0'),second=config.layers.find(x=>x.name==='独立第二层');
    assert.deepEqual([first.mailuoLayerDepth.depth,second.mailuoLayerDepth.depth],[0,-5.5]);assert.equal(saved.relations.length,1);
    await page.waitForFunction(({ids,first,second})=>{
      const n=window.__spatialDebug?.diagnose()?.nodes||[];
      return [['独立甲',first,0],['独立乙',first,0],['独立丙',second,-5.5]].every(([name,layer,z])=>n.some(x=>x.entityId===ids[name]&&x.layerId===layer&&Math.abs(x.projectionPosition[2]-z)<1e-6));
    },{ids,first:first.id,second:second.id});
    await page.waitForFunction(({id,point})=>{const n=window.__spatialDebug?.diagnose()?.nodes.find(x=>x.entityId===id);return n?.frame?.visible&&Math.hypot(n.screen.x-point.x,n.screen.y-point.y)<=10;},{id:ids['独立丙'],point});
    const graph=await page.evaluate(()=>window.__spatialDebug.diagnose());
    const third=graph.nodes.find(x=>x.entityId===ids['独立丙']);
    const distance=Math.hypot(third.screen.x-point.x,third.screen.y-point.y);
    await capture(page,'02-second-layer-node.png');
    await button(toolbar,'画布建点').click();
    const b=await canvas.boundingBox(),beforePan=await page.evaluate(()=>window.__spatialDebug.diagnose().cameraTarget);
    await page.mouse.move(b.x+b.width*.45,b.y+b.height*.78);await page.mouse.down();
    await page.mouse.move(b.x+b.width*.45+90,b.y+b.height*.78-35,{steps:8});await page.mouse.up();
    await page.waitForFunction(before=>{const after=window.__spatialDebug?.diagnose()?.cameraTarget;return after&&Math.hypot(...after.map((x,i)=>x-before[i]))>.01;},beforePan);
    await delay(700);const panned=await page.evaluate(()=>window.__spatialDebug.diagnose().cameraTarget);
    await button(list,'选择「图层0」').click();await page.getByRole('status').filter({hasText:'当前编辑层：图层0'}).waitFor();
    await button(list,'选择「独立第二层」').click();await page.getByRole('status').filter({hasText:'当前编辑层：独立第二层'}).waitFor();
    await page.waitForFunction(expected=>{const now=window.__spatialDebug?.diagnose()?.cameraTarget;return now&&Math.hypot(...now.map((x,i)=>x-expected[i]))<.02;},panned);
    const restored=await page.evaluate(()=>window.__spatialDebug.diagnose().cameraTarget);
    saved=await read(page);assert.equal(saved.relations.length,1);
    await button(page,'项目文件').click();await button(page,'创建项目副本').click();await page.getByLabel('项目名称').fill('独立验收项目');
    const downloadPromise=page.waitForEvent('download');await button(page,'下载新项目副本').click();const download=await downloadPromise;
    const file=path.join(evidence,'independent-depth.mlproj');await download.saveAs(file);const hash=()=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');const beforeHash=hash();
    const context2=await browser.newContext(options);await context2.addInitScript(()=>{Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});localStorage.setItem('mailuo.renderer.v1','3d');});
    const reopenedPage=await context2.newPage();reopenedPage.setDefaultTimeout(18000);
    try{
      await reopenedPage.goto(base);await button(reopenedPage,'新建工作区').click();await reopenedPage.getByRole('heading',{name:'空工作区'}).waitFor();
      await button(reopenedPage,'项目文件').click();await button(reopenedPage,'打开项目').click();
      const chooserPromise=reopenedPage.waitForEvent('filechooser');const warning=reopenedPage.getByRole('dialog',{name:'未保存的修改'});
      if(await warning.isVisible())await button(warning,'切换并打开').click();
      const chooser=await chooserPromise;await chooser.setFiles(file);
      await reopenedPage.getByText('独立验收项目',{exact:true}).waitFor();await waitRecords(reopenedPage,3);
      const reopened=await read(reopenedPage);assert.deepEqual(reopened.records,saved.records);assert.deepEqual(reopened.relations,saved.relations);
      assert.deepEqual(reopened.views[0].authoredDisplay,saved.views[0].authoredDisplay);
      await reopenedPage.waitForFunction(({ids,first,second})=>{
        const n=window.__spatialDebug?.diagnose()?.nodes||[];
        return [['独立甲',first,0],['独立乙',first,0],['独立丙',second,-5.5]].every(([name,layer,z])=>n.some(x=>x.entityId===ids[name]&&x.layerId===layer&&Math.abs(x.projectionPosition[2]-z)<1e-6));
      },{ids,first:first.id,second:second.id});
      assert.equal(hash(),beforeHash);await capture(reopenedPage,'03-reopened-fresh-context.png');
      console.log(JSON.stringify({target,depths:[first.mailuoLayerDepth.depth,second.mailuoLayerDepth.depth],nodeZ:third.projectionPosition[2],click:point,nodeScreen:third.screen,clickDistance:distance,panned,restored,records:reopened.records.length,relations:reopened.relations.length,layers:config.layers.map(x=>x.name),sourceSha256:beforeHash,errors},null,2));
    }finally{await context2.close();}
    assert.deepEqual(errors,[]);console.log('PASS independent canvas creation, linked graph, layer focus, pan restore, downloaded project and fresh context reopen');
  }catch(error){await capture(page,'failure.png').catch(()=>{});console.error('Page errors',errors);throw error;}
  finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
