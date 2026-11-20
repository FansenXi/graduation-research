'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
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
          window.__undoOrderCamera={x:m.e/d,y:m.f/d,scale:m.a/d};
        }
        return original.apply(this,args);
      };
    });
    await page.goto(new URL('?renderer=2d',base).href);
    const id=randomUUID(),key=`workspace:${id}`;
    const migrated=await page.evaluate(async({raw,key})=>{
      const work=await import('/src/workspace.ts'),cache=await import('/src/app-project-cache.ts');
      raw.formatVersion='0.5.2';raw.exchange={format:'mailuo-exchange',version:1};
      const source=await work.parseWorkspace(JSON.stringify(raw));
      const copy=await work.createV3WorkspaceCopy(source,key);
      await cache.createWorkspaceCache(cache.captureWorkspaceCache(copy),key,{name:'undo acceptance'});
      return work.materializeWorkspace(copy);
    },{raw:input,key});
    await page.goto(new URL(`?workspace=${id}&renderer=3d`,base).href);
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill('甲');
    await button(page,'甲').click();
    await button(page.getByRole('region',{name:'选中节点操作'}),'编辑记录').click();
    await page.locator('#field-name').fill('甲修订');
    await button(page,'更新当前记录').click();
    await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
    await button(page,'关闭编辑面板').click();
    const renderId=JSON.stringify(['node-display','view:layers','node:a:letters']);
    await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.find(node=>node.renderId===id)?.frame?.weight>.99,renderId);
    await page.waitForTimeout(600); // Let the preceding selection focus finish before reading its position.
    const canvas=page.locator('.spatial-canvas-host canvas').first(),bounds=await canvas.boundingBox();
    const locate=()=>page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===id).screen,renderId);
    // Search initially identifies the shared record; choose its actual display before dragging.
    const selected=await locate();
    await page.mouse.click(bounds.x+selected.x,bounds.y+selected.y);
    await button(page.getByRole('navigation',{name:'工作模式'}),'移动').click();
    const start=await locate();
    await page.mouse.move(bounds.x+start.x,bounds.y+start.y);
    await page.mouse.down();
    await page.mouse.move(bounds.x+start.x+75,bounds.y+start.y+45,{steps:8});
    await page.mouse.up();
    try{await page.getByRole('status').filter({hasText:'已移动 1 个节点显示'}).waitFor();}
    catch(error){
      console.error('current statuses',await page.getByRole('status').allTextContents());
      console.error('canvas and pointer',{bounds,start});
      if(process.env.MAILUO_BROWSER_EVIDENCE){
        fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
        await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'undo-order-setup.png')});
      }
      throw error;
    }
    assert.equal(await button(page,'撤销').isEnabled(),true);
    await button(page,'撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const read=()=>page.evaluate(async key=>{
      const history=await import('/src/workspace-history-cache.ts'),work=await import('/src/workspace.ts');
      const saved=await history.readWorkspaceHistoryCache(key);
      return work.materializeWorkspace(work.workspaceFromLocalSession(saved.workspace));
    },key);
    const data=await read(),records=data.records,views=data.views;
    const actualName=records.find(record=>record.id==='person:a').fields.name;
    const actualPosition=views[0].authoredDisplay.nodeDisplays.find(node=>node.id==='node:a:letters').position;
    console.log(JSON.stringify({actualName,actualPosition,expectedName:'甲修订',expectedPosition:{x:10,y:20}}));
    assert.equal(actualName,'甲修订','undo of the later drag must preserve the preceding record edit');
    assert.deepEqual(actualPosition,{x:10,y:20},'undo must restore the most recent display position');
    assert.deepEqual(views[0].authoredDisplay.nodeDisplays.filter(node=>node.id!=='node:a:letters'),
      migrated.views[0].authoredDisplay.nodeDisplays.filter(node=>node.id!=='node:a:letters'));
    assert.deepEqual(data.relations,migrated.relations);
    assert.deepEqual(data.sources,migrated.sources);
    if(process.env.MAILUO_BROWSER_EVIDENCE){
      fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'ordered-undo-3d.png')});
    }
    assert.equal(await button(page,'重做').isEnabled(),true);
    await button(page,'重做').click();
    await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    const redo=await read();
    assert.notDeepEqual(redo.views[0].authoredDisplay.nodeDisplays.find(node=>node.id==='node:a:letters').position,{x:10,y:20});
    assert.equal(redo.records.find(record=>record.id==='person:a').fields.name,'甲修订');
    await page.reload();
    await page.getByRole('textbox',{name:'搜索知识对象'}).waitFor();
    await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(item=>item.textContent==='撤销'&&!item.disabled));
    assert.deepEqual(await read(),redo,'reopening must retain the committed workspace');
    console.log('PASS record edit, display drag, ordered undo/redo and reopen');
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
