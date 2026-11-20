const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const input=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
const displayId='node:a:letters';
const renderId=JSON.stringify(['node-display','view:layers',displayId]);
const control=(page,name)=>page.getByRole('button',{name,exact:true});

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    for(const renderer of ['2d','3d']){
      const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
      await page.addInitScript(()=>{
        const fillText=CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText=function(...args){
          if(this.canvas.dataset.atlasCanvas&&args[0]==='甲 · 通信'){
            const matrix=this.getTransform(),dpr=Math.min(2,devicePixelRatio||1);
            window.__placementCamera={x:matrix.e/dpr,y:matrix.f/dpr,scale:matrix.a/dpr};
          }
          return fillText.apply(this,args);
        };
      });
      await page.goto(new URL(`?renderer=${renderer}`,base).href);
      await page.locator('input[accept=".json,.zip"]').setInputFiles({name:'position.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(input))});
      await page.getByRole('group',{name:'当前视图图层'}).waitFor();
      const canvas=page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();
      const startingPosition=input.views[0].authoredDisplay.nodeDisplays[0].position;
      const camera=()=>page.evaluate(()=>window.__placementCamera);
      const screen=()=>page.evaluate(id=>window.__spatialDebug?.diagnose()?.nodes.find(node=>node.renderId===id)?.screen,renderId);
      async function pixelAt(position){
        const offset=await canvas.boundingBox();
        if(renderer==='3d'){
          const point=await screen();
          return {x:offset.x+point.x,y:offset.y+point.y};
        }
        const matrix=await camera();
        return {x:offset.x+matrix.x+matrix.scale*position.x,y:offset.y+matrix.y+matrix.scale*position.y};
      }
      await page.waitForFunction(({renderer,renderId})=>renderer==='2d'?!!window.__placementCamera:
        window.__spatialDebug?.diagnose()?.nodes.find(node=>node.renderId===renderId)?.frame?.weight>.99,{renderer,renderId});
      const point=await pixelAt(startingPosition);
      await page.mouse.click(point.x,point.y);
      await control(page,'移动此节点显示').click();
      await control(page,'在画布点选新位置').click();
      await page.keyboard.press('Escape');
      await page.getByRole('status').filter({hasText:'已取消画布放置'}).waitFor();
      await control(page,'在画布点选新位置').click();
      const target={x:460,y:330};
      await page.mouse.click(target.x,target.y);
      await page.getByRole('status').filter({hasText:'已保存布局'}).waitFor();
      async function download(){
        const pending=page.waitForEvent('download');
        await control(page,'导出 ZIP').click();
        const files=decodeZip(fs.readFileSync(await(await pending).path()));
        assert.deepEqual(JSON.parse(files['records.json']),input.records);
        assert.deepEqual(JSON.parse(files['relations.json']),input.relations);
        assert.deepEqual(JSON.parse(files['sources.json']),input.sources);
        return JSON.parse(files['views.json']);
      }
      const updated=await download();
      const appearances=updated[0].authoredDisplay.nodeDisplays;
      const moved=appearances.find(item=>item.id===displayId);
      assert.ok(moved.fixed);
      assert.notDeepEqual(moved.position,startingPosition);
      assert.deepEqual(appearances.slice(1),input.views[0].authoredDisplay.nodeDisplays.slice(1));
      assert.deepEqual(updated[1],input.views[1]);
      await page.waitForFunction(({renderer,id,target,position})=>{
        const canvas=document.querySelector(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas');
        if(!canvas)return false;
        const offset=canvas.getBoundingClientRect();
        const matrix=window.__placementCamera;
        const pixel=renderer==='3d'?window.__spatialDebug?.diagnose()?.nodes.find(item=>item.renderId===id)?.screen:
          matrix&&{x:matrix.x+matrix.scale*position.x,y:matrix.y+matrix.scale*position.y};
        return !!pixel&&Math.hypot(offset.x+pixel.x-target.x,offset.y+pixel.y-target.y)<8;
      },{renderer,id:renderId,target,position:moved.position});
      if(process.env.MAILUO_BROWSER_EVIDENCE)await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,`placed-${renderer}.png`)});
      await page.reload();
      await page.getByRole('group',{name:'当前视图图层'}).waitFor();
      assert.deepEqual(await download(),updated);
      await page.close();
      console.log(`PASS ${renderer} exact display placement, cancel, unchanged shared graph and ZIP after reload`);
    }
  }finally{await browser.close();}
}

run().catch(error=>{console.error(error);process.exitCode=1;});
