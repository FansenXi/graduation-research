'use strict';

// Whole-page measurement with author-styled nodes in the real 3D renderer.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=(process.env.MAILUO_BASE_URL||'http://127.0.0.1:4179').replace(/\/$/,'');
const parent=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE||path.join(os.tmpdir(),'mailuo-f09-performance'));
fs.mkdirSync(parent,{recursive:true});
const evidence=fs.mkdtempSync(path.join(parent,'node-performance-'));
const original=JSON.parse(fs.readFileSync(path.resolve('tests/fixtures/authored-view-two-layers.json'),'utf8'));

function fixture(count){
  const data=structuredClone(original),view=data.views[0],display=view.authoredDisplay;
  data.records=[];data.relations=[];data.views=[view];
  display.layers=[display.layers[0]];display.nodeDisplays=[];display.relationDisplays=[];
  const overrides=[];
  for(let index=0;index<count;index++){
    const id=`record:${index}`,nodeDisplayId=`node:${index}`;
    data.records.push({id,typeId:'fixture.person',schemaVersion:1,fields:{name:`材料 ${index}`}});
    display.nodeDisplays.push({id:nodeDisplayId,entityId:id,layerId:'layer:letters',
      position:{x:(index%25)*36,y:Math.floor(index/25)*36},fixed:true});
    overrides.push({nodeDisplayId,style:{shape:['circle','square','diamond','triangle'][index%4],
      fill:['#70c060','#e85b50','#48cfe0','#e8bb55'][index%4]}});
  }
  view.authoredStyles={format:'mailuo-authored-styles',version:1,node:{
    defaults:{stroke:'#ffffff',labels:{overview:{fields:[{fieldId:'name'}]}}},displays:overrides,
  }};
  return data;
}
async function sampleFrames(page){
  return page.evaluate(()=>new Promise(resolve=>{
    const samples=[],start=performance.now();let previous=start;
    const frame=now=>{
      samples.push(now-previous);previous=now;
      if(now-start<4000){requestAnimationFrame(frame);return;}
      samples.sort((a,b)=>a-b);const at=p=>samples[Math.min(samples.length-1,Math.ceil(samples.length*p)-1)];
      resolve({frames:samples.length,sampleMs:now-start,p50:at(.5),p95:at(.95),max:samples.at(-1)});
    };
    requestAnimationFrame(frame);
  }));
}
async function run(){
  const browser=await chromium.launch({...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'}),
    headless:process.env.MAILUO_HEADED!=='1',args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const results=[];
  try{
    for(const count of [100,500]){
      const data=fixture(count),context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1,
        locale:'zh-CN',reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
      page.on('pageerror',error=>errors.push(String(error)));
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await page.goto(base+`/?workspace=f09-performance-${count}&renderer=3d&quality=lite`);
      await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'nodes.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
      await page.getByRole('status').filter({hasText:`已导入 ${count} 条对象记录`}).waitFor();
      await page.waitForFunction(count=>window.__spatialDebug?.ready&&window.__spatialDebug.snapshot().metrics.nodes===count,count,{timeout:60000});
      await page.getByRole('button',{name:'总体',exact:true}).click();
      await page.waitForFunction(()=>!window.__spatialDebug.snapshot().animating);
      await page.waitForTimeout(1500);
      const frames=await sampleFrames(page),snapshot=await page.evaluate(()=>window.__spatialDebug.snapshot());
      await page.screenshot({path:path.join(evidence,`3d-${count}.png`)});
      assert.equal(snapshot.metrics.nodes,count);assert.deepEqual(errors,[]);
      results.push({nodes:count,frames,sceneMetrics:snapshot.metrics,sceneRollingStats:snapshot.stats});
      await context.close();
    }
    fs.writeFileSync(path.join(evidence,'results.json'),JSON.stringify({browser:browser.version(),
      headed:process.env.MAILUO_HEADED==='1',rendering:'Edge, SwiftShader, 1440×900, DPR 1',
      scenario:'fixed synthetic displays; mixed shapes and colors with white outlines; full page including labels',results},null,2));
    console.log('PASS real 3D page node performance samples',JSON.stringify(results));
    console.log('EVIDENCE',evidence);
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
