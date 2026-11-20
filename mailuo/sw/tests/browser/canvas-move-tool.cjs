'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const input=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
const nodeDisplayId='node:a:letters';
const renderId=JSON.stringify(['node-display','view:layers',nodeDisplayId]);
const button=(root,name)=>root.getByRole('button',{name,exact:true});

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    for(const renderer of process.env.MAILUO_RENDERER?[process.env.MAILUO_RENDERER]:['2d','3d']){
      const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
      page.setDefaultTimeout(12000);
      try{
        await page.addInitScript(()=>{
          const fillText=CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText=function(...args){
            if(this.canvas.dataset.atlasCanvas&&args[0]==='甲 · 通信'){
              const matrix=this.getTransform(),ratio=Math.min(2,devicePixelRatio||1);
              window.__moveToolCamera={x:matrix.e/ratio,y:matrix.f/ratio,scale:matrix.a/ratio};
            }
            return fillText.apply(this,args);
          };
        });
        await page.goto(new URL(`?renderer=${renderer}`,base).href);
        await page.locator('input[accept=".json,.zip"]').setInputFiles({name:'move-tool.json',
          mimeType:'application/json',buffer:Buffer.from(JSON.stringify(input))});
        await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
        const canvas=page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();
        await canvas.waitFor();
        await page.waitForFunction(({renderer,renderId})=>renderer==='2d'?!!window.__moveToolCamera:
          window.__spatialDebug?.diagnose()?.nodes.find(node=>node.renderId===renderId)?.frame?.weight>.99,{renderer,renderId});
        await button(page.getByRole('navigation',{name:'工作模式'}),'移动').click();
        assert.equal(await button(page.getByRole('navigation',{name:'工作模式'}),'移动').getAttribute('aria-pressed'),'true');
        const original=input.views[0].authoredDisplay.nodeDisplays.find(node=>node.id===nodeDisplayId).position;
        const locate=async(position)=>{
          const bounds=await canvas.boundingBox();
          const point=renderer==='3d'?await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===id).screen,renderId):
            await page.evaluate(position=>({x:window.__moveToolCamera.x+position.x*window.__moveToolCamera.scale,
              y:window.__moveToolCamera.y+position.y*window.__moveToolCamera.scale}),position);
          return {x:bounds.x+point.x,y:bounds.y+point.y};
        };
        async function download(){
          const pending=page.waitForEvent('download');
          await button(page,'导出 ZIP').click();
          const files=decodeZip(fs.readFileSync(await(await pending).path()));
          assert.deepEqual(JSON.parse(files['records.json']),input.records,'shared records must not change');
          assert.deepEqual(JSON.parse(files['relations.json']),input.relations,'relations must not change');
          assert.deepEqual(JSON.parse(files['sources.json']),input.sources,'sources must not change');
          return JSON.parse(files['views.json']);
        }
        const start=await locate(original);
        const beforeCamera=renderer==='3d'?await page.evaluate(()=>window.__spatialDebug.snapshot().camera.target):
          await page.evaluate(()=>window.__moveToolCamera);
        await page.mouse.move(start.x,start.y);
        await page.mouse.down();
        await page.mouse.move(start.x+75,start.y+45,{steps:8});
        await page.mouse.up();
        await page.getByRole('status').filter({hasText:'已移动 1 个节点显示'}).waitFor();
        const afterCamera=renderer==='3d'?await page.evaluate(()=>window.__spatialDebug.snapshot().camera.target):
          await page.evaluate(()=>window.__moveToolCamera);
        const drift=renderer==='3d'?Math.hypot(...afterCamera.map((value,index)=>value-beforeCamera[index])):
          Math.hypot(afterCamera.x-beforeCamera.x,afterCamera.y-beforeCamera.y);
        assert.ok(drift<1,`dragging a node should not pan the camera; drift=${drift}`);
        const changed=await download();
        const moved=changed[0].authoredDisplay.nodeDisplays.find(node=>node.id===nodeDisplayId);
        assert.notDeepEqual(moved.position,original,'the exported position must change with the drag');
        if(renderer==='2d'){
          const expected={x:original.x+75/beforeCamera.scale,y:original.y+45/beforeCamera.scale};
          assert.ok(Math.hypot(moved.position.x-expected.x,moved.position.y-expected.y)<.01,
            `the selected display must follow the pointer; expected ${JSON.stringify(expected)}, received ${JSON.stringify(moved.position)}`);
        }else{
          await page.waitForFunction(({id,x,y,position})=>{
            const node=window.__spatialDebug?.diagnose()?.nodes.find(item=>item.renderId===id),point=node?.screen,world=node?.projectionPosition;
            return point&&world&&Math.hypot(point.x-x,point.y-y)<8&&
              Math.hypot(world[0]-position.x*.01,world[1]+position.y*.01)<.0001;
          },{id:renderId,x:start.x+75-(await canvas.boundingBox()).x,y:start.y+45-(await canvas.boundingBox()).y,position:moved.position});
        }
        assert.equal(moved.fixed,true);
        assert.deepEqual(changed[0].authoredDisplay.nodeDisplays.filter(node=>node.id!==nodeDisplayId),
          input.views[0].authoredDisplay.nodeDisplays.filter(node=>node.id!==nodeDisplayId),'other displays must remain unchanged');
        assert.deepEqual(changed[0].authoredDisplay.relationDisplays,input.views[0].authoredDisplay.relationDisplays);
        assert.deepEqual(changed[1],input.views[1]);

        const current=await locate(moved.position);
        await page.mouse.move(current.x,current.y);
        await page.mouse.down();
        await page.mouse.move(current.x+40,current.y+25,{steps:5});
        await page.keyboard.press('Escape');
        await page.mouse.up();
        assert.deepEqual(await download(),changed,'cancelling a drag must not persist a partial move');

        if(process.env.MAILUO_BROWSER_EVIDENCE){
          fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
          await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,`move-undo-${renderer}.png`)});
        }
        assert.equal(await button(page,'撤销').isEnabled(),true,'the main undo action must target the latest node drag');
        await button(page,'撤销').click();
        const undone=await download();
        assert.deepEqual(undone,input.views,'one undo must restore all views');
        await button(page,'重做').click();
        assert.deepEqual(await download(),changed,'redo must restore the same selected display only');
        await page.reload();
        await page.getByRole('group',{name:'当前视图图层'}).waitFor();
        assert.deepEqual(await download(),changed,'the selected display must survive reload');
        console.log(`PASS ${renderer}: drag selected instance, stable camera, cancel, undo/redo, reload and unchanged other instance`);
      }finally{await page.close();}
    }
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
