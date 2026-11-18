'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.MAILUO_PLAYWRIGHT_MODULE || 'playwright-core');
const baseUrl = (process.env.MAILUO_BASE_URL || 'http://127.0.0.1:5173').replace(/\/$/,'');
const evidenceDir = process.env.MAILUO_BROWSER_EVIDENCE;

async function newInstrumentedPage(browser,hasTouch=false){
  const context = await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',hasTouch});
  return {page:await context.newPage()};
}

async function screenshot(page,name){
  if(!evidenceDir)return;
  fs.mkdirSync(evidenceDir,{recursive:true});
  await page.screenshot({path:path.join(evidenceDir,name+'.png')});
}

async function verifyCreation(browser){
  const {page}=await newInstrumentedPage(browser);
  await page.goto(baseUrl+'/?pack=history-seed&renderer=2d');
  await page.getByRole('button',{name:'研究语境',exact:true}).click();
  await page.getByRole('button',{name:'新建专题',exact:true}).click();
  await page.getByLabel('专题名称').fill('乌得勒支塔钟改装研究');
  await page.getByLabel('专题范围').fill('核查科斯特承接改装的合同条款。');
  await page.getByLabel(/宏观锚点/).selectOption(['pendulum','craft']);
  await page.getByLabel(/专题来源/).selectOption('source:utrecht-clock-contract');
  await page.getByRole('button',{name:'添加研究单元'}).click();
  await page.getByRole('textbox',{name:'研究单元 1',exact:true}).fill('制造与合同');
  await page.getByLabel('研究单元 1 的成员').selectOption('utrecht-clock-contracting');
  await page.getByLabel('研究单元 1 的返回区域').selectOption('craft');
  await page.getByRole('button',{name:'添加阅读路径'}).click();
  await page.getByLabel('路径名称').fill('从制造到证据');
  await page.getByLabel('添加阅读单元').selectOption({label:'制造与合同'});
  await page.getByRole('button',{name:'保存专题'}).click();
  await page.getByText('版本 1 · 本地研究者',{exact:true}).waitFor({timeout:5000});
  const id=await page.getByLabel('专题',{exact:true}).inputValue();
  assert.match(id,/^context:/);
  await page.reload();
  await page.getByRole('button',{name:'研究语境',exact:true}).click();
  await page.getByLabel('专题',{exact:true}).selectOption(id);
  await page.getByRole('button',{name:'编辑专题',exact:true}).click();
  assert.equal(await page.getByLabel('专题名称').inputValue(),'乌得勒支塔钟改装研究');
  assert.deepEqual(await page.getByLabel(/宏观锚点/).locator('option:checked').evaluateAll(options=>options.map(option=>option.value).sort()),['craft','pendulum']);
  assert.equal(await page.getByLabel(/专题来源/).inputValue(),'source:utrecht-clock-contract');
  await page.getByText('科斯特承接塔钟改装 · 专题成员',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('路径名称').inputValue(),'从制造到证据');
  console.log('PASS create research context, source, anchors, membership, reading path and reload');
  assert.equal(await page.getByLabel('研究单元 1 的返回区域').inputValue(),'craft');
  await page.getByRole('button',{name:'取消',exact:true}).click();
  const scale=page.getByRole('slider',{name:'缩放比例'});
  await scale.focus();
  await scale.press('End');
  await page.getByRole('button',{name:'科斯特承接塔钟改装',exact:true}).click();
  await scale.focus();
  await scale.press('Home');
  await page.getByText(/科斯特承接塔钟改装 → /).waitFor({timeout:5000});
  const trace=await page.getByLabel('跨尺度导航路径').innerText();
  assert.equal(trace,'科斯特承接塔钟改装 → 工匠制造');
  console.log('PASS newly authored section remaps to its saved craft anchor',trace);
  await screenshot(page,'g1-create');
}

async function verifyArchiveVersions(browser){
  const {page}=await newInstrumentedPage(browser);
  await page.goto(baseUrl+'/?pack=history-seed&renderer=2d');
  await page.getByRole('button',{name:'研究语境',exact:true}).click();
  await page.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
  await page.getByRole('button',{name:'编辑专题',exact:true}).click();
  await page.getByLabel('专题名称').fill('摆钟与精密计时验收');
  await page.getByRole('button',{name:'添加研究单元'}).click();
  await page.getByRole('textbox',{name:'研究单元 4',exact:true}).fill('传播候选研究单元');
  await page.getByLabel('研究单元 4 的成员').selectOption('utrecht-clock-contracting');
  await page.getByLabel('添加阅读单元').selectOption({label:'传播候选研究单元'});
  await page.getByRole('button',{name:'上移阅读步骤 4',exact:true}).click();
  await page.getByRole('button',{name:'保存专题'}).click();
  await page.getByText('版本 3 · 脉络项目').waitFor({timeout:2000});
  await page.reload();
  await page.getByRole('button',{name:'研究语境',exact:true}).click();
  await page.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
  await page.getByRole('button',{name:'编辑专题',exact:true}).click();
  assert.equal(await page.getByLabel('专题名称').inputValue(),'摆钟与精密计时验收');
  assert.equal(await page.getByRole('textbox',{name:'研究单元 4',exact:true}).inputValue(),'传播候选研究单元');
  await page.getByText('科斯特承接塔钟改装 · 专题成员',{exact:true}).waitFor();
  console.log('PASS timekeeping form edit, cited record reference and reload');
  const downloaded=page.waitForEvent('download');
  await page.getByRole('button',{name:'导出 ZIP'}).click();
  const zip=await downloaded;
  const {page:restored}=await newInstrumentedPage(browser);
  await restored.goto(baseUrl+'/?renderer=2d');
  await restored.getByRole('button',{name:'研究语境',exact:true}).click();
  await restored.locator('input[type=file]').setInputFiles({name:zip.suggestedFilename(),mimeType:'application/zip',buffer:require('node:fs').readFileSync(await zip.path())});
  await restored.getByRole('button',{name:'研究语境',exact:true}).click();
  await restored.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
  await restored.getByRole('button',{name:'编辑专题',exact:true}).click();
  assert.equal(await restored.getByLabel('专题名称').inputValue(),'摆钟与精密计时验收');
  assert.equal(await restored.getByRole('textbox',{name:'研究单元 4',exact:true}).inputValue(),'传播候选研究单元');
  await restored.getByText('科斯特承接塔钟改装 · 专题成员',{exact:true}).waitFor();
  assert.match(await restored.locator('fieldset fieldset ol li').nth(2).innerText(),/传播候选研究单元/);
  console.log('PASS ZIP export and import in independent browser context, including reading order');
  await restored.getByRole('button',{name:'取消',exact:true}).click();
  await restored.getByText('专题版本',{exact:true}).click();
  await restored.getByRole('button',{name:'恢复版本 2 为新版本',exact:true}).click();
  await restored.getByText('版本 4 · 脉络项目',{exact:true}).waitFor();
  await restored.getByRole('button',{name:'恢复版本 3 为新版本',exact:true}).click();
  await restored.getByText('版本 5 · 脉络项目',{exact:true}).waitFor();
  await restored.getByRole('button',{name:'编辑专题',exact:true}).click();
  assert.equal(await restored.getByLabel('专题名称').inputValue(),'摆钟与精密计时验收');
  assert.match(await restored.locator('fieldset fieldset ol li').nth(2).innerText(),/传播候选研究单元/);
  console.log('PASS archived version 2 restored as 4, then version 3 as 5');
  await screenshot(restored,'g1-restored');
}

async function pinch(page,canvas,start,end){
  const box=await canvas.boundingBox();
  assert.ok(box);
  const cx=box.x+box.width*.48,cy=box.y+box.height*.56;
  const cdp=await page.context().newCDPSession(page);
  const touch=(type,r)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:r===0?[]:[
    {x:cx-r,y:cy,id:1},{x:cx+r,y:cy,id:2},
  ]});
  try{
    await touch('touchStart',start);
    for(let step=1;step<=16;step++)await touch('touchMove',start+(end-start)*step/16);
    await touch('touchEnd',0);
  }finally{
    await cdp.detach();
  }
}
async function verifyAtlasNavigation(browser,hasTouch=false){
  const {page}=await newInstrumentedPage(browser,hasTouch);
  await page.goto(baseUrl+'/?pack=history-seed&renderer=2d');
  await page.getByRole('textbox',{name:'搜索知识对象'}).fill('摆钟与精密计时');
  await page.getByRole('button',{name:'摆钟与精密计时',exact:true}).click();
  await page.getByRole('button',{name:'进入专题：摆研究、钟表制造与航海计时',exact:true}).click();
  await page.getByRole('heading',{name:'摆钟与制造实践',exact:true}).waitFor();
  const scale=page.getByRole('slider',{name:'缩放比例'});
  await scale.focus();
  await scale.press('End');
  await page.getByRole('link',{name:/乌得勒支/}).first().waitFor({timeout:6000});
  await page.getByRole('button',{name:'航海计时与船体摇摆',exact:true}).click();
  if(hasTouch){
    await pinch(page,page.locator('.atlas-canvas'),180,20);
  }else{
    await scale.focus();
    await scale.press('Home');
  }
  await page.locator('.status-bar').getByLabel('跨尺度导航路径').waitFor({timeout:5000});
  const trace=await page.getByLabel('跨尺度导航路径').innerText();
  if (!/航海计时与船体摇摆 → .+/.test(trace)||trace.endsWith('摆钟与精密计时')) throw Error(trace);
  await page.getByRole('button',{name:'返回专题入口',exact:true}).click();
  await page.locator('.status-bar').getByText('摆钟与精密计时',{exact:true}).waitFor();
  console.log(hasTouch?'PASS simulated touch cross-anchor exit and explicit return:':'PASS 2D cross-anchor exit and explicit return:',trace);
  await screenshot(page,hasTouch?'g1-remap-2d-touch':'g1-remap-2d');
}

async function verifySpatialNavigation(browser,hasTouch=false){
  const {page}=await newInstrumentedPage(browser,hasTouch);
  await page.goto(baseUrl+'/?pack=history-seed&renderer=3d');
  await page.getByRole('textbox',{name:'搜索知识对象'}).fill('摆钟与精密计时');
  await page.getByRole('button',{name:'摆钟与精密计时',exact:true}).click();
  await page.getByRole('button',{name:'进入专题：摆研究、钟表制造与航海计时',exact:true}).click();
  await page.getByRole('heading',{name:'摆钟与制造实践',exact:true}).waitFor();
  const canvas=page.locator('.spatial-canvas-host canvas').first();
  const box=await canvas.boundingBox();
  const wheel=async(delta)=>{await page.mouse.move(box.x+box.width*.32,box.y+box.height*.52);await page.mouse.wheel(0,delta);};
  if(hasTouch)await pinch(page,canvas,20,180);
  else await wheel(-1400);
  await page.getByRole('link',{name:/乌得勒支/}).first().waitFor({timeout:8000});
  await page.getByRole('button',{name:'航海计时与船体摇摆',exact:true}).click();
  await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.selectedId==='sea-trial');
  if(hasTouch)await pinch(page,canvas,180,20);
  else await wheel(1800);

  await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.navigation?.lastMacroTarget==='navigation',null,{timeout:8000});
  console.log(hasTouch?'PASS 3D simulated pinch, source, focus and macro remap':'PASS 3D wheel, source, focus and macro remap');
  await screenshot(page,hasTouch?'g1-remap-3d-touch':'g1-remap-3d');
}

(async()=>{
  const browser = await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    await verifyCreation(browser);
    await verifyArchiveVersions(browser);
    await verifyAtlasNavigation(browser);
    await verifyAtlasNavigation(browser,true);
    await verifySpatialNavigation(browser);
    await verifySpatialNavigation(browser,true);
  }finally{
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
