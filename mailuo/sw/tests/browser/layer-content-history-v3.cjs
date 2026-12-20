const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const button=(root,name)=>root.getByRole('button',{name,exact:true});

async function run(){
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  page.setDefaultTimeout(12000);
  try{
    await page.goto(new URL('?renderer=3d',base).href);
    const id=randomUUID(),key=`workspace:${id}`;
    await page.evaluate(async key=>{
      const work=await import('/src/workspace.ts'),cache=await import('/src/app-project-cache.ts');
      const workspace=await work.createEmptyV3Workspace(key);
      await cache.createWorkspaceCache(cache.captureWorkspaceCache(workspace),key,{name:'layer content V3'});
    },key);
    await page.goto(new URL(`?workspace=${id}&renderer=3d`,base).href);
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'记录').click();
    await page.getByPlaceholder('未命名节点').fill('验收甲');
    await button(page,'创建节点').click();
    await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
    await page.locator('#field-name').fill('验收乙');
    await button(page,'创建新记录').click();
    await page.waitForFunction(async key=>{
      const history=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
      const saved=await history.readWorkspaceHistoryCache(key);
      return (await work.materializeWorkspace(work.workspaceFromLocalSession(saved.workspace))).records.length===2;
    },key);
    await button(page,'关闭编辑面板').click();
    await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.filter(node=>node.kind==='record'&&node.screen.inFront).length===2);
    const canvas=page.locator('.spatial-canvas-host canvas').first();
    const pick=async index=>{
      const nodes=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.filter(node=>node.kind==='record'&&node.screen.inFront));
      const bounds=await canvas.boundingBox(),node=nodes[index];
      await page.mouse.click(bounds.x+node.screen.x,bounds.y+node.screen.y);
    };
    await button(page,'连线').click();
    await pick(0);
    await page.getByRole('status').filter({hasText:'请选择同一图层中的终点'}).waitFor();
    await pick(1);
    await page.getByRole('status').filter({hasText:'已建立关系'}).waitFor();
    await button(page,'连线').click();
    const read=()=>page.evaluate(async key=>{
      const history=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
      const saved=await history.readWorkspaceHistoryCache(key);
      return work.materializeWorkspace(work.workspaceFromLocalSession(saved.workspace));
    },key);
    const linked=await read();assert.equal(linked.relations.length,1);
    await button(page,'撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.equal((await read()).relations.length,0,'undo of a line must keep both nodes');
    assert.equal((await read()).records.length,2);
    await button(page,'重做').click();
    await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.deepEqual((await read()).relations,linked.relations);
    await button(page,'来源').click();
    await page.getByLabel('来源标题').fill('验收文献');
    await page.getByLabel('链接或档案定位').fill('https://example.org/source');
    await button(page,'保存来源').click();
    await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    await button(page,'关闭编辑面板').click();
    await page.waitForFunction(async key=>{
      const history=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
      const saved=await history.readWorkspaceHistoryCache(key);
      return (await work.materializeWorkspace(work.workspaceFromLocalSession(saved.workspace))).sources.length===1;
    },key);
    await button(page,'撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const withoutSource=await read();assert.equal(withoutSource.sources.length,0);
    assert.deepEqual(withoutSource.records,linked.records);assert.deepEqual(withoutSource.relations,linked.relations);
    await button(page,'重做').click();
    await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.equal((await read()).sources[0].title,'验收文献');
    await button(page,'编辑图层').click();
    const editor=page.getByRole('complementary',{name:'图层编辑器'});
    await editor.getByRole('button',{name:'新建图层',exact:true}).click();
    await editor.getByRole('textbox',{name:'新图层名称'}).fill('图层2');
    await button(editor,'添加图层').click();
    await button(editor,'保存图层').click();
    await editor.waitFor({state:'hidden'});
    const layers=page.getByRole('group',{name:'当前视图图层'});
    await button(layers,'选择「图层0」').waitFor();
    await button(layers,'选择「图层2」').waitFor();
    await button(page,'保存到本地缓存').click();
    await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
    const data=await read(),records=data.records,relations=data.relations;
    const view=data.views[0],config=view.authoredDisplay;
    assert.deepEqual(records.map(item=>item.fields.name).sort(),['验收乙','验收甲']);
    assert.equal(relations.length,1);
    const first=config.layers.find(layer=>layer.name==='图层0');
    assert.equal(config.nodeDisplays.filter(node=>node.layerId===first.id).length,2);
    const line=config.relationDisplays.find(display=>display.layerId===first.id);
    assert.ok(line);assert.equal(line.branches.length,2);assert.equal(line.relationId,relations[0].id);
    const hub=JSON.stringify(['relation-display',view.id,line.id]);
    await button(layers,'隐藏「图层0」').click();
    await page.getByRole('status').filter({hasText:'已隐藏「图层0」'}).waitFor();
    await button(layers,'显示「图层0」').click();
    await page.getByRole('status').filter({hasText:'已显示「图层0」'}).waitFor();
    await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.filter(node=>node.kind==='record').length===2&&
      window.__spatialDebug.diagnose().nodes.some(node=>node.renderId===id),hub);
    await page.reload();
    await button(layers,'选择「图层0」').waitFor();
    await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.filter(node=>node.kind==='record').length===2&&
      window.__spatialDebug.diagnose().nodes.some(node=>node.renderId===id),hub);
    const reopened=await read();
    assert.deepEqual(reopened.records,records);
    assert.deepEqual(reopened.relations,relations);
    assert.deepEqual(reopened.views[0].authoredDisplay,config);
    if(process.env.MAILUO_BROWSER_EVIDENCE){
      fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'blank-project-two-layers.png')});
    }
    console.log('PASS blank V3 workspace, graphical connection, source editing, ordered undo/redo, layer visibility and cache reload');
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
