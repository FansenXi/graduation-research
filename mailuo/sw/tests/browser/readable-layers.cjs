'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const evidenceDir=process.env.MAILUO_BROWSER_EVIDENCE;
const cases=[
  {
    name:'quadrature',file:process.env.MAILUO_QUADRATURE_WORKSPACE,entry:'阿基米德求积',
    topic:'阿基米德《抛物线求积》试读',section:'从力学论证到切线三角形换算',
    focus:/^命题 17 ·/,endpoints:['qp:p17','qp:p16'],relation:'qp:rel:p17-p16',
    source:/T\. L\. Heath/,locator:/246/,
  },
  {
    name:'clock',file:process.env.MAILUO_TIMEKEEPING_WORKSPACE,entry:'摆钟与精密计时',
    topic:'摆研究、钟表制造与航海计时',section:'作坊协作与技术传播',
    focus:/^科斯特与弗罗曼蒂尔订立作坊合同$/,endpoints:['fromanteel-workshop-contracting','coster-fromanteel-contract'],
    relation:'seed:mb04:12',source:/科斯特与约翰·弗罗曼蒂尔的合同抄录/,locator:/21–22/,
  },
];

async function capture(page,name){
  if(!evidenceDir)return;
  fs.mkdirSync(evidenceDir,{recursive:true});
  await page.screenshot({path:path.join(evidenceDir,name+'.png')});
}

async function verify(browser,scenario){
  assert.ok(scenario.file,'Set both case workspace environment variables.');
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  try{
    await page.goto(new URL('?renderer=3d',base).href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(scenario.file);
    await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill(scenario.entry);
    await page.getByRole('button',{name:scenario.entry,exact:true}).click();
    await page.getByRole('button',{name:'进入专题：'+scenario.topic,exact:true}).click();
    await page.getByRole('button',{name:'查看「'+scenario.section+'」',exact:true}).click();
    const canvas=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
    await page.mouse.move(canvas.x+canvas.width*.32,canvas.y+canvas.height*.52);
    await page.mouse.wheel(0,-320);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.zoom>1.65);
    await page.mouse.wheel(0,-320);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.zoom>=2.1);
    const context=page.getByRole('complementary',{name:'研究编辑器'});
    await context.getByRole('button',{name:scenario.focus}).first().click();
    await page.waitForFunction(([id])=>{
      const state=window.__spatialDebug?.snapshot();
      return state?.selectedId===id&&!state.animating&&window.__spatialDebug?.diagnose()?.level==='research';
    },scenario.endpoints);
    await page.getByRole('button',{name:'关闭编辑面板',exact:true}).click();
    await page.getByLabel('当前图层',{exact:true}).filter({hasText:/细节|研究|微观/}).waitFor();
    const currentZoom=await page.evaluate(()=>window.__spatialDebug.snapshot().zoom);
    if(currentZoom<2.1){
      await page.mouse.move(canvas.x+canvas.width*.5,canvas.y+canvas.height*.5);
      await page.mouse.wheel(0,-320);
    }
    await page.waitForFunction(ids=>!window.__spatialDebug?.snapshot()?.animating&&ids.every(id=>window.__spatialDebug?.diagnose()?.nodes
      .some(node=>node.renderId==='record:'+id&&node.frame?.weight>.995)),scenario.endpoints,{timeout:6500});
    await page.mouse.move(canvas.x+20,canvas.y+250);
    const diagnostics=()=>page.evaluate(()=>window.__spatialDebug.diagnose());
    const ready=await diagnostics();
    const endpoints=scenario.endpoints.map(id=>ready.nodes.find(node=>node.renderId==='record:'+id));
    assert.ok(endpoints.every(node=>node?.frame?.visible&&node.screen.inFront),
      JSON.stringify(endpoints));
    await capture(page,scenario.name+'-active-layer');
    const panel=page.getByRole('region',{name:'选中关系'});
    const workspace=JSON.parse(fs.readFileSync(scenario.file,'utf8'));
    const labels=scenario.endpoints.map(id=>workspace.records.find(record=>record.id===id).fields.name);
    const bothEndpoints=()=>Promise.all(labels.map(name=>panel.getByRole('button',{name,exact:true}).count()))
      .then(counts=>counts.every(count=>count===1));
    const [a,b]=endpoints.map(node=>node.screen);
    const length=Math.hypot(b.x-a.x,b.y-a.y);
    assert.ok(length>0);
    // The drawn edge can curve away from the straight chord between node centres.
    const offsets=[0,-8,8,-16,16,-24,24,-36,36];
    let selected=false;
    for(const fraction of [.5,.4,.6,.3,.7,.2,.8]){
      for(const offset of offsets){
        const x=a.x+(b.x-a.x)*fraction-(b.y-a.y)/length*offset;
        const y=a.y+(b.y-a.y)*fraction+(b.x-a.x)/length*offset;
        await page.mouse.click(canvas.x+x,canvas.y+y);
        if(await bothEndpoints()){selected=true;break;}
      }
      if(selected)break;
    }
    assert.ok(await bothEndpoints(),JSON.stringify({endpoints,actual:await panel.allTextContents()}));
    await panel.getByRole('link',{name:scenario.source}).waitFor({timeout:2500});
    assert.match(await panel.innerText(),scenario.locator);
    await page.waitForFunction(ids=>ids.every(id=>window.__spatialDebug?.diagnose()?.nodes
      .some(node=>node.renderId==='record:'+id&&node.frame?.relationEndpoint)),scenario.endpoints,{timeout:3500});
    const after=await diagnostics();
    assert.deepEqual(after.cameraTarget,ready.cameraTarget);
    await capture(page,scenario.name+'-selected-relation');
    await panel.getByRole('button',{name:'编辑该关系',exact:true}).click();
    assert.equal(await page.getByRole('combobox',{name:/^现有关系/}).inputValue(),scenario.relation);
    console.log('PASS',scenario.name,'research layer, relation, endpoints, source, locator and edit handoff');
  }finally{
    await page.close();
  }
}

async function run(){
  const browser=await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    for(const scenario of cases)await verify(browser,scenario);
  }finally{
    await browser.close();
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
