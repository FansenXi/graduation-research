'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../../../docs/acceptance/independent-editor-g1-evidence/b0035fd-v2/fixture.json'),'utf8'));
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:19274/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE||path.join(__dirname,'../../../docs/acceptance/independent-editor-g1-evidence/d48e975-reversal');

async function run(){
  fs.mkdirSync(evidence,{recursive:true});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  page.setDefaultTimeout(8000);
  const log=[],errors=[];page.on('pageerror',error=>errors.push(String(error)));
  const selection=page.getByRole('region',{name:'选中节点操作'});
  async function capture(stage){
    const status=await page.evaluate(()=>{
      const snap=window.__spatialDebug?.snapshot?.();
      return {selection:document.querySelector('[aria-label="选中节点操作"]')?.innerText,
        navigation:document.querySelector('[aria-label="图层导航"]')?.innerText,
        zoom:snap?.zoom,distance:snap?.camera?.distance,animating:snap?.animating,selectedId:snap?.selectedId};
    });
    log.push({stage,...status});
  }
  async function wheel(delta,stage){
    const box=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
    await page.mouse.move(box.x+box.width*.53,box.y+box.height*.49);
    await page.mouse.wheel(0,delta);await page.waitForTimeout(250);await capture(stage);
  }
  try{
    await page.goto(new URL('?renderer=3d',base).href);
    await page.locator('input[accept=".json,.zip"]').setInputFiles({name:'qa-zoom.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});
    await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    const renderId=JSON.stringify(['node-display','view:layers','node:b:letters']);
    const point=await page.waitForFunction(id=>{
      const node=window.__spatialDebug?.diagnose()?.nodes.find(item=>item.renderId===id);
      return node?.frame?.weight>.99&&node.screen.inFront?node.screen:null;
    },renderId).then(handle=>handle.jsonValue());
    const box=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
    await page.mouse.click(box.x+point.x,box.y+point.y);
    await selection.getByText('通信',{exact:true}).waitFor();
    await page.getByRole('button',{name:'预览',exact:true}).click();
    await page.getByRole('group',{name:'图层导航'}).getByRole('button',{name:'进入 人物 · 乙',exact:true}).waitFor();
    await capture('initial-letters');
    await wheel(-120,'letters-in');
    await wheel(120,'letters-reverse');
    await wheel(-120,'letters-in-again');
    assert.equal(await selection.getByText('通信',{exact:true}).isVisible(),true,'opposite input must cancel accumulated intent');
    await wheel(-120,'letters-cross-threshold');
    await selection.getByText('人物',{exact:true}).waitFor();
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    await capture('entered-people');
    await page.screenshot({path:path.join(evidence,'entered-people.png')});
    await wheel(120,'people-out');
    await wheel(-120,'people-reverse');
    await wheel(120,'people-out-again');
    assert.equal(await selection.getByText('人物',{exact:true}).isVisible(),true,'reverse input must also cancel exit intent');
    await wheel(120,'people-cross-threshold');
    await selection.getByText('通信',{exact:true}).waitFor();
    await capture('returned-letters');
    await page.screenshot({path:path.join(evidence,'returned-letters.png')});
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(evidence,'results.json'),JSON.stringify({browser:browser.version(),log,errors},null,2));
    console.log('PASS three-dimensional layer zoom reversals cancel before the threshold in both directions');
  }catch(error){
    await capture('failure').catch(()=>{});
    await page.screenshot({path:path.join(evidence,'failure.png')}).catch(()=>{});
    fs.writeFileSync(path.join(evidence,'failure.json'),JSON.stringify({error:String(error.stack||error),log,errors},null,2));
    throw error;
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
