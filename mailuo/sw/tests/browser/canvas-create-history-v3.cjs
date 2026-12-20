'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
async function run(){
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    for(const renderer of process.env.MAILUO_RENDERER?[process.env.MAILUO_RENDERER]:['3d']){
      const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
      page.setDefaultTimeout(7000);
      try{
        if(renderer==='2d')await page.addInitScript(()=>{
          const clear=CanvasRenderingContext2D.prototype.clearRect,arc=CanvasRenderingContext2D.prototype.arc;
          CanvasRenderingContext2D.prototype.clearRect=function(...args){if(this.canvas.dataset.atlasCanvas)window.__createdNodeArcs=[];return clear.apply(this,args);};
          CanvasRenderingContext2D.prototype.arc=function(x,y,...args){
            if(this.canvas.dataset.atlasCanvas){const matrix=this.getTransform(),ratio=Math.min(2,devicePixelRatio||1);
              window.__createdNodeArcs?.push({x:(matrix.a*x+matrix.c*y+matrix.e)/ratio,y:(matrix.b*x+matrix.d*y+matrix.f)/ratio});}
            return arc.call(this,x,y,...args);
          };
        });
        await page.goto(new URL(`?renderer=${renderer}`,base).href);
        const id=randomUUID(),key=`workspace:${id}`;
        await page.evaluate(async key=>{
          const work=await import('/src/workspace.ts'),cache=await import('/src/app-project-cache.ts');
          const workspace=await work.createEmptyV3Workspace(key);
          await cache.createWorkspaceCache(cache.captureWorkspaceCache(workspace),key,{name:'empty V3 acceptance'});
        },key);
        await page.goto(new URL(`?workspace=${id}&renderer=${renderer}`,base).href);
        await page.getByRole('heading',{name:'空工作区'}).waitFor();
        const toolbar=page.getByRole('navigation',{name:'工作模式'});
        const capture=async()=>page.evaluate(async key=>{
          const history=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
          const saved=await history.readWorkspaceHistoryCache(key);
          const raw=await work.materializeWorkspace(work.workspaceFromLocalSession(saved.workspace));
          return Object.fromEntries(['records','relations','sources','schema','views'].map(name=>[`${name}.json`,JSON.stringify(raw[name])]));
        },key);
        const empty=await capture();
        await toolbar.getByRole('button',{name:'画布建点',exact:true}).click();
        assert.equal(await toolbar.getByRole('button',{name:'画布建点',exact:true}).getAttribute('aria-pressed'),'true');
        await page.getByRole('button',{name:'退出建点',exact:true}).waitFor();
        const canvas=page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();
        await canvas.waitFor();
        const bounds=await canvas.boundingBox();
        await page.mouse.click(bounds.x+bounds.width*.60,bounds.y+bounds.height*.43);
        await page.getByRole('textbox',{name:'节点名称'}).fill('画布甲');
        await page.getByRole('textbox',{name:'节点名称'}).press('Enter');
        await page.getByRole('textbox',{name:'节点名称'}).waitFor({state:'hidden'});
        await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
        const first=await capture(),records=JSON.parse(first['records.json']);
        const config=JSON.parse(first['views.json'])[0].authoredDisplay;
        assert.equal(records.length,1);assert.equal(records[0].fields.name,'画布甲');
        assert.equal(JSON.parse(first['schema.json']).recordTypes.find(type=>type.id===records[0].typeId).label,'默认空类型');
        assert.equal(config.layers[0].name,'图层0');assert.equal(config.nodeDisplays.length,1);
        assert.equal(config.nodeDisplays[0].entityId,records[0].id);
        assert.equal(config.nodeDisplays[0].fixed,true);
        assert.ok(Number.isFinite(config.nodeDisplays[0].position.x)&&Number.isFinite(config.nodeDisplays[0].position.y));
        const selectionBounds=await page.getByRole('region',{name:'选中节点操作'}).boundingBox();
        const layerBounds=await page.getByRole('group',{name:'当前视图图层'}).boundingBox();
        assert.ok(selectionBounds.x+selectionBounds.width<=layerBounds.x||layerBounds.x+layerBounds.width<=selectionBounds.x||
          selectionBounds.y+selectionBounds.height<=layerBounds.y||layerBounds.y+layerBounds.height<=selectionBounds.y,
        'layer bookmark must not cover the selected node actions');
        const expected={x:bounds.width*.60,y:bounds.height*.43};
        if(renderer==='2d')await page.waitForFunction(point=>window.__createdNodeArcs?.some(arc=>Math.hypot(arc.x-point.x,arc.y-point.y)<10),expected);
        else await page.waitForFunction(({point,id})=>{
          const node=window.__spatialDebug?.diagnose()?.nodes.find(item=>item.entityId===id);
          return node?.frame?.visible&&Math.hypot(node.screen.x-point.x,node.screen.y-point.y)<10;
        },{point:expected,id:records[0].id});
        await page.mouse.click(bounds.x+expected.x,bounds.y+expected.y);
        assert.equal(await page.getByRole('textbox',{name:'节点名称'}).count(),0,'clicking a node must not create another node');
        if(process.env.MAILUO_BROWSER_EVIDENCE){
          fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
          await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,`canvas-create-${renderer}.png`)});
        }
        await toolbar.getByRole('button',{name:'撤销',exact:true}).click();
        await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
        const firstUndo=await capture();
        for(const file of ['records.json','relations.json','sources.json','schema.json','views.json'])
          assert.deepEqual(JSON.parse(firstUndo[file]),JSON.parse(empty[file]),`first undo must restore ${file}`);
        await page.reload();
        await page.getByRole('heading',{name:'空工作区'}).waitFor();
        const reloadedUndo=await capture();
        for(const file of ['records.json','relations.json','sources.json','schema.json','views.json'])
          assert.deepEqual(JSON.parse(reloadedUndo[file]),JSON.parse(empty[file]),`first undo after reload must restore ${file}`);
        await toolbar.getByRole('button',{name:'重做',exact:true}).click();
        await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
        const firstRedo=await capture();
        for(const file of ['records.json','relations.json','sources.json','schema.json','views.json'])
          assert.deepEqual(JSON.parse(firstRedo[file]),JSON.parse(first[file]),`redo must restore the original created ${file}`);
        await toolbar.getByRole('button',{name:'画布建点',exact:true}).click();
        await page.mouse.click(bounds.x+bounds.width*.65,bounds.y+bounds.height*.55);
        await page.getByRole('textbox',{name:'节点名称'}).fill('取消的节点');
        assert.equal(await toolbar.getByRole('button',{name:'记录',exact:true}).isDisabled(),true);
        assert.equal(await toolbar.getByRole('button',{name:'撤销',exact:true}).isDisabled(),true);
        await page.getByRole('textbox',{name:'节点名称'}).press('Escape');
        assert.equal(await page.getByRole('textbox',{name:'节点名称'}).count(),0);
        assert.deepEqual(JSON.parse((await capture())['records.json']),records);
        await toolbar.getByRole('button',{name:'编辑图层',exact:true}).click();
        const editor=page.getByRole('complementary',{name:'图层编辑器'});
        await editor.getByRole('button',{name:'新建图层',exact:true}).click();
        await editor.getByRole('textbox',{name:'新图层名称'}).fill('细节');
        await editor.getByRole('button',{name:'添加图层'}).click();
        await editor.getByRole('button',{name:'保存图层'}).click();
        await editor.waitFor({state:'hidden'});
        await page.getByRole('button',{name:'选择「细节」'}).click();
        await toolbar.getByRole('button',{name:'画布建点',exact:true}).click();
        await page.mouse.click(bounds.x+bounds.width*.70,bounds.y+bounds.height*.62);
        await page.getByRole('textbox',{name:'节点名称'}).fill('画布乙');
        await page.getByRole('textbox',{name:'节点名称'}).press('Enter');
        await page.getByRole('textbox',{name:'节点名称'}).waitFor({state:'hidden'});
        await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
        const second=await capture(),secondRecords=JSON.parse(second['records.json']);
        const secondConfig=JSON.parse(second['views.json'])[0].authoredDisplay;
        assert.deepEqual(secondRecords.map(record=>record.fields.name).sort(),['画布乙','画布甲']);
        const secondId=secondRecords.find(record=>record.fields.name==='画布乙').id;
        assert.equal(secondConfig.nodeDisplays.find(node=>node.entityId===secondId).layerId,secondConfig.layers.find(layer=>layer.name==='细节').id);
        await toolbar.getByRole('button',{name:'撤销',exact:true}).click();
        await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
        assert.deepEqual(JSON.parse((await capture())['records.json']),records);
        await toolbar.getByRole('button',{name:'重做',exact:true}).click();
        await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
        assert.deepEqual(JSON.parse((await capture())['records.json']),secondRecords);
        await page.reload();
        await page.getByRole('group',{name:'当前视图图层'}).waitFor();
        const reopened=await capture();
        assert.deepEqual(JSON.parse(reopened['records.json']),secondRecords);
        assert.deepEqual(JSON.parse(reopened['views.json'])[0].authoredDisplay,secondConfig);
        console.log(`PASS ${renderer}: create, layer target, cancel, undo, redo and reload`);
      }finally{await page.close();}
    }
    console.log(`PASS blank-project canvas creation in ${process.env.MAILUO_RENDERER||'3d'}`);
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
