'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const button=(root,name)=>root.getByRole('button',{name,exact:true});
async function run(){
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
  await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  const page=await context.newPage();page.setDefaultTimeout(15000);
  const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
  const screenshot=async name=>{if(evidence){fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,name)});}};
  const read=()=>page.evaluate(async()=>{
    const key='workspace:'+new URL(location.href).searchParams.get('workspace');
    const history=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
    const saved=await history.readWorkspaceHistoryCache(key);
    return work.materializeWorkspace(work.workspaceFromLocalSession(saved.workspace));
  });
  try{
    await page.goto(base);
    await button(page,'新建工作区').click();
    await page.waitForURL(url=>url.searchParams.has('workspace'));
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'记录').click();
    await page.getByPlaceholder('未命名节点').fill('深度甲');
    await button(page,'创建节点').click();
    await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
    await page.locator('#field-name').fill('深度乙');
    await button(page,'创建新记录').click();
    await page.waitForFunction(async()=>{
      const key='workspace:'+new URL(location.href).searchParams.get('workspace');
      const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');
      const s=await h.readWorkspaceHistoryCache(key);
      return s.workspace&&(await w.materializeWorkspace(w.workspaceFromLocalSession(s.workspace))).records.length===2;
    });
    await button(page,'关闭编辑面板').click();
    await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.filter(n=>n.kind==='record'&&n.screen.inFront).length===2);
    const canvas=page.locator('.spatial-canvas-host canvas').first();
    async function pick(index){
      const nodes=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.filter(n=>n.kind==='record'&&n.screen.inFront));
      const bounds=await canvas.boundingBox();await page.mouse.click(bounds.x+nodes[index].screen.x,bounds.y+nodes[index].screen.y);
    }
    await button(page,'连线').click();await pick(0);
    await page.getByRole('status').filter({hasText:'请选择同一图层中的终点'}).waitFor();
    await pick(1);await page.getByRole('status').filter({hasText:'已建立关系'}).waitFor();
    await button(page,'连线').click();
    await button(page,'编辑图层').click();
    const editor=page.getByRole('complementary',{name:'图层编辑器'});
    await editor.getByRole('button',{name:'新建图层',exact:true}).click();
    await editor.getByRole('textbox',{name:'新图层名称'}).fill('第二层');
    await button(editor,'添加图层').click();await button(editor,'保存图层').click();
    await editor.waitFor({state:'hidden'});
    const layers=page.getByRole('group',{name:'当前视图图层'});
    await button(layers,'选择「第二层」').click();
    await page.getByRole('status').filter({hasText:'当前编辑层：第二层'}).waitFor();
    await page.waitForFunction(()=>Math.abs((window.__spatialDebug?.diagnose()?.cameraTarget?.[2]??Infinity)+5.5)<1e-6);
    await screenshot('layer-depth-selected.png');
    const target=await page.evaluate(()=>window.__spatialDebug.diagnose().cameraTarget);
    assert.ok(Math.abs(target[2]-(-5.5))<1e-6,`second-layer camera target Z: ${target[2]}`);
    await button(page,'画布建点').click();
    const bounds=await canvas.boundingBox(),point={x:bounds.width*.70,y:bounds.height*.62};
    await page.mouse.click(bounds.x+point.x,bounds.y+point.y);
    await page.getByRole('textbox',{name:'节点名称'}).fill('深度丙');
    await page.getByRole('textbox',{name:'节点名称'}).press('Enter');
    await page.getByRole('textbox',{name:'节点名称'}).waitFor({state:'hidden'});
    await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
    const saved=await read(),config=saved.views[0].authoredDisplay;
    assert.equal(saved.formatVersion,'0.5.3');
    assert.deepEqual(saved.records.map(r=>r.fields.name).sort(),['深度丙','深度乙','深度甲']);
    assert.equal(saved.relations.length,1);
    const first=config.layers.find(l=>l.name==='图层0'),second=config.layers.find(l=>l.name==='第二层');
    assert.deepEqual([first.mailuoLayerDepth.depth,second.mailuoLayerDepth.depth],[0,-5.5]);
    const ids=Object.fromEntries(saved.records.map(r=>[r.fields.name,r.id]));
    assert.equal(config.nodeDisplays.find(n=>n.entityId===ids['深度丙']).layerId,second.id);
    assert.ok(config.relationDisplays.some(d=>d.layerId===first.id&&d.relationId===saved.relations[0].id));
    async function checkProjection(){
      await page.waitForFunction(({ids,first,second})=>{
        const nodes=window.__spatialDebug?.diagnose()?.nodes||[];
        return [['深度甲',first,0],['深度乙',first,0],['深度丙',second,-5.5]].every(([name,layer,z])=>
          nodes.some(n=>n.entityId===ids[name]&&n.layerId===layer&&Math.abs(n.projectionPosition[2]-z)<1e-6));
      },{ids,first:first.id,second:second.id});
    }
    await checkProjection();
    await page.waitForFunction(({id,point})=>{
      const node=window.__spatialDebug?.diagnose()?.nodes.find(n=>n.entityId===id);
      return node?.frame?.visible&&Math.hypot(node.screen.x-point.x,node.screen.y-point.y)<=10;
    },{id:ids['深度丙'],point});
    const node=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.entityId===id),ids['深度丙']);
    console.log(`camera target Z=${target[2]}; layer depths=0,-5.5; new node Z=${node.projectionPosition[2]}; click distance=${Math.hypot(node.screen.x-point.x,node.screen.y-point.y).toFixed(2)} CSS px`);
    await screenshot('layer-depth-created.png');
    await button(layers,'选择「图层0」').click();
    await page.getByRole('status').filter({hasText:'当前编辑层：图层0'}).waitFor();await checkProjection();
    await button(layers,'选择「第二层」').click();
    await page.getByRole('status').filter({hasText:'当前编辑层：第二层'}).waitFor();await checkProjection();
    assert.deepEqual((await read()).relations,saved.relations);
    await button(page,'项目文件').click();await button(page,'创建项目副本').click();
    await page.getByLabel('项目名称').fill('层深操作链');
    const download=page.waitForEvent('download');await button(page,'下载新项目副本').click();
    const file=await download;assert.match(file.suggestedFilename(),/\.mlproj$/i);
    const bytes=fs.readFileSync(await file.path());
    await button(page,'打开项目').click();
    const chooser=page.waitForEvent('filechooser'),dialog=page.getByRole('dialog',{name:'未保存的修改'});
    if(await dialog.isVisible())await button(dialog,'切换并打开').click();
    await (await chooser).setFiles({name:'层深操作链.mlproj',mimeType:'application/zip',buffer:bytes});
    await page.getByText('层深操作链',{exact:true}).waitFor();
    await button(layers,'选择「第二层」').waitFor();
    const reopened=await read();
    assert.deepEqual(reopened.records,saved.records);assert.deepEqual(reopened.relations,saved.relations);
    assert.deepEqual(reopened.views[0].authoredDisplay,config);await checkProjection();
    await screenshot('layer-depth-reopened.png');
    console.log('PASS V3: nodes, relation, layer depth, camera, placement, switching and .mlproj reopen');
  }finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
