'use strict';

// Whole-page 3D sample using real authored displays. The field-only benchmark lives in
// authored-edge-field.cjs; this additionally includes nodes, hubs, labels and scene work.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=(process.env.MAILUO_BASE_URL||'http://127.0.0.1:5177').replace(/\/$/,'');
const root=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE||path.join(os.tmpdir(),'mailuo-f08-page-performance'));
fs.mkdirSync(root,{recursive:true});
const evidence=fs.mkdtempSync(path.join(root,'page-performance-'));
const original=JSON.parse(fs.readFileSync(path.resolve('tests/fixtures/authored-view-two-layers.json'),'utf8'));

function fixture(branchCount){
  const data=structuredClone(original),view=data.views[0],display=view.authoredDisplay,count=branchCount/2;
  data.records=[];data.relations=[];data.views=[view];
  display.layers=[display.layers[0]];display.nodeDisplays=[];display.relationDisplays=[];
  const overrides=[];
  for(let index=0;index<count;index++){
    const a=`person:a:${index}`,b=`person:b:${index}`,relationId=`relation:${index}`,displayId=`display:${index}`;
    const na=`node:a:${index}`,nb=`node:b:${index}`,x=(index%20)*125,y=Math.floor(index/20)*100;
    data.records.push({id:a,typeId:'fixture.person',schemaVersion:1,fields:{name:`甲${index}`}},
      {id:b,typeId:'fixture.person',schemaVersion:1,fields:{name:`乙${index}`}});
    data.relations.push({id:relationId,typeId:'fixture.correspondence',schemaVersion:1,
      roles:{sender:[a],recipient:[b],author:[a]},fields:{}});
    display.nodeDisplays.push({id:na,entityId:a,layerId:'layer:letters',position:{x,y},fixed:true},
      {id:nb,entityId:b,layerId:'layer:letters',position:{x:x+75,y},fixed:true});
    display.relationDisplays.push({id:displayId,relationId,layerId:'layer:letters',branches:[
      {id:'sender',role:'sender',participantId:a,nodeDisplayId:na},
      {id:'recipient',role:'recipient',participantId:b,nodeDisplayId:nb},
    ]});
    overrides.push({displayId,style:{widthPx:[1,2,4][index%3],line:['solid','dashed','dotted'][index%3],
      color:['#e85b50','#48cfe0','#ccaf56'][index%3],opacity:[1,.75,.5][index%3]}});
  }
  view.authoredStyles={format:'mailuo-authored-styles',version:1,edge:{defaults:{roleLabels:false},displays:overrides}};
  return data;
}
async function sampleFrames(page){
  return page.evaluate(()=>new Promise(resolve=>{
    const values=[],start=performance.now();let previous=start;
    const frame=now=>{
      values.push(now-previous);previous=now;
      if(now-start<4000){requestAnimationFrame(frame);return;}
      const sorted=[...values].sort((a,b)=>a-b),at=p=>sorted[Math.min(sorted.length-1,Math.ceil(sorted.length*p)-1)];
      resolve({frames:values.length,sampleMs:now-start,p50:at(.5),p95:at(.95),max:sorted.at(-1)});
    };
    requestAnimationFrame(frame);
  }));
}

async function run(){
  const browser=await chromium.launch({...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'}),
    headless:process.env.MAILUO_HEADED!=='1',args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const results=[];
  try{
    for(const branches of [100,500]){
      const data=fixture(branches),context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1,
        locale:'zh-CN',reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
      page.on('pageerror',error=>errors.push(String(error)));
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await page.goto(base+`/?workspace=f08-performance-${branches}&renderer=3d&quality=lite`);
      await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
      await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
      await page.waitForFunction(count=>window.__spatialDebug?.ready&&window.__spatialDebug.snapshot().metrics.edges===count,branches,{timeout:60000});
      await page.getByRole('button',{name:'总体',exact:true}).click();
      await page.waitForFunction(()=>!window.__spatialDebug.snapshot().animating);
      await page.waitForTimeout(2000);
      const frames=await sampleFrames(page),snapshot=await page.evaluate(()=>window.__spatialDebug.snapshot());
      await page.screenshot({path:path.join(evidence,`3d-${branches}.png`)});
      assert.equal(snapshot.metrics.edges,branches);assert.deepEqual(errors,[]);
      results.push({branches,records:data.records.length,relationDisplays:data.relations.length,frames,
        sceneMetrics:snapshot.metrics,sceneRollingStats:snapshot.stats});
      await context.close();
    }
    fs.writeFileSync(path.join(evidence,'results.json'),JSON.stringify({browser:browser.version(),
      headed:process.env.MAILUO_HEADED==='1',rendering:'Edge, SwiftShader, 1440×900, DPR 1',
      scenario:'fixed synthetic author displays; mixed widths, patterns, colours and opacity; role labels off',results},null,2));
    console.log('PASS real 3D page performance samples',JSON.stringify(results));
    console.log('EVIDENCE',evidence);
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
