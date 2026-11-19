'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const fixture=path.resolve(__dirname,'../fixtures/authored-view-two-layers.json');
const input=JSON.parse(fs.readFileSync(fixture,'utf8'));
const view=input.views[0];
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const identity=(kind,id)=>JSON.stringify([kind,view.id,id]);
const nodeA=identity('node-display','node:a:letters');
const nodeB=identity('node-display','node:b:people');
const letterHub=identity('relation-display','display:letter:letters');
const peopleHub=identity('relation-display','display:letter:people');

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    await page.goto(new URL('?renderer=3d',base).href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(fixture);
    await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    const layers=page.getByRole('group',{name:'当前视图图层'});
    await layers.getByRole('button',{name:'通信',exact:true}).waitFor();
    const canvas=page.locator('.spatial-canvas-host canvas').first();
    await canvas.waitFor();
    const diagnostics=()=>page.evaluate(()=>window.__spatialDebug.diagnose());
    const plottedIds=[nodeA,nodeB,letterHub,peopleHub];
    await page.waitForFunction(ids=>ids.every(id=>window.__spatialDebug?.diagnose()?.nodes
      .some(node=>node.renderId===id&&node.frame?.weight>.99&&node.screen.inFront)),plottedIds);
    const initial=await diagnostics();
    assert.equal(initial.nodes.filter(node=>node.entityId==='person:a').length,2);
    assert.notDeepEqual(initial.nodes.find(node=>node.renderId===nodeA).projectionPosition,
      initial.nodes.find(node=>node.entityId==='person:a'&&node.renderId!==nodeA).projectionPosition);
    const clickBranch=async(from,to)=>{
      const ready=await diagnostics();
      const [a,b]=[from,to].map(id=>ready.nodes.find(node=>node.renderId===id).screen);
      assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>36,'branch must have a selectable segment');
      const bounds=await canvas.boundingBox();
      await page.mouse.click(bounds.x+(a.x+b.x)/2,bounds.y+(a.y+b.y)/2);
    };
    await clickBranch(letterHub,nodeA);
    const choices=page.getByRole('region',{name:'选择关系线'});
    await choices.getByRole('button',{name:'通信别名 · 通信 · author',exact:true}).waitFor();
    await choices.getByRole('button',{name:'通信别名 · 通信 · sender',exact:true}).click();
    const scope=page.getByLabel('当前关系线',{exact:true});
    await scope.getByText('display:letter:letters',{exact:true}).waitFor();
    await scope.getByText('sender',{exact:true}).first().waitFor();
    await scope.getByText('relation:letter',{exact:true}).waitFor();
    await page.getByRole('region',{name:'选中关系'}).getByText('通信来源',{exact:true}).waitFor();
    if(evidence){
      fs.mkdirSync(evidence,{recursive:true});
      await page.screenshot({path:path.join(evidence,'authored-layer-branch.png')});
    }
    await page.getByRole('button',{name:'关闭关系详情'}).click();
    await clickBranch(peopleHub,nodeB);
    await scope.getByText('display:letter:people',{exact:true}).waitFor();
    await scope.getByText('recipient',{exact:true}).first().waitFor();
    await scope.getByText('relation:letter',{exact:true}).waitFor();
    await page.getByRole('button',{name:'关闭关系详情'}).click();

    await layers.getByRole('button',{name:'通信',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已隐藏「通信」'}).waitFor();
    await page.waitForFunction(id=>!window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId===id),letterHub);
    const filtered=await diagnostics();
    assert.deepEqual(filtered.nodes.find(node=>node.renderId===nodeB).projectionPosition,
      initial.nodes.find(node=>node.renderId===nodeB).projectionPosition);
    assert.equal(await canvas.evaluate(element=>element.isConnected),true);
    const pending=page.waitForEvent('download');
    await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
    const download=await pending;
    const files=decodeZip(fs.readFileSync(await download.path()));
    const views=JSON.parse(files['views.json']);
    assert.deepEqual(views[1],input.views[1]);
    assert.deepEqual(views[0].positions,view.positions);
    assert.deepEqual(views[0].authoredDisplay.layers,[{...view.authoredDisplay.layers[0],visible:false},view.authoredDisplay.layers[1]]);
    assert.deepEqual(views[0].authoredDisplay.nodeDisplays,view.authoredDisplay.nodeDisplays);
    assert.deepEqual(JSON.parse(files['relations.json']),input.relations);
    assert.deepEqual(JSON.parse(files['sources.json']),input.sources);

    await page.reload();
    await layers.getByRole('button',{name:'通信',exact:true}).waitFor();
    assert.equal(await layers.getByRole('button',{name:'通信',exact:true}).getAttribute('aria-pressed'),'false');
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'三维',exact:true}).click();
    const fallback=page.locator('canvas.atlas-canvas');
    await fallback.waitFor();
    const bounds=await fallback.boundingBox();
    const people=views[0].authoredDisplay.nodeDisplays.filter(node=>node.layerId==='layer:people');
    const separation=people[1].position.x-people[0].position.x;
    const scale=Number(await page.getByRole('slider',{name:'缩放比例'}).inputValue());
    await page.mouse.click(bounds.x+bounds.width/2+separation*scale/4,bounds.y+bounds.height/2);
    await scope.getByText('display:letter:people',{exact:true}).waitFor();
    await scope.getByText('recipient',{exact:true}).first().waitFor();
    console.log('PASS two authored layers, overlapped role branches, source identity, stable visibility, reload and 2D picking');
  }finally{
    await browser.close();
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
