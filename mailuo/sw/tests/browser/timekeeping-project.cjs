'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

async function run(){
  const input=process.env.MAILUO_TIMEKEEPING_WORKSPACE;
  if(!input)throw Error('Set MAILUO_TIMEKEEPING_WORKSPACE to the generated clock workspace.');
  const workspace=JSON.parse(fs.readFileSync(input,'utf8'));
  assert.deepEqual(workspace.contexts.map(document=>document.context.id),['context:timekeeping']);
  const screenshots=process.env.MAILUO_BROWSER_EVIDENCE;
  const browser=await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    const capture=async name=>{
      if(!screenshots)return;
      fs.mkdirSync(screenshots,{recursive:true});
      await page.screenshot({path:path.join(screenshots,name+'.png')});
    };
    await page.goto(process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/');
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(input);
    await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill('摆钟与精密计时');
    await page.getByRole('button',{name:'摆钟与精密计时',exact:true}).click();
    await page.getByRole('button',{name:'进入专题：摆研究、钟表制造与航海计时'}).click();
    await page.getByRole('button',{name:'查看「摆钟与制造实践」'}).click();
    const box=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
    async function wheel(delta){
      await page.mouse.move(box.x+box.width*.32,box.y+box.height*.52);
      await page.mouse.wheel(0,delta);
    }
    await wheel(-320);
    const coster=page.locator('section')
      .filter({has:page.getByRole('heading',{name:'摆钟与制造实践',exact:true})})
      .getByRole('button',{name:'萨洛蒙·科斯特',exact:true});
    await coster.click();
    await page.getByRole('button',{name:'也见于「作坊协作与技术传播」'}).click();
    const citation=page.getByRole('link',{name:'科斯特与约翰·弗罗曼蒂尔的合同抄录',exact:true});
    await citation.scrollIntoViewIfNeeded();
    assert.match(await citation.getAttribute('href'),/huyg003oeuv17_01_0004/);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    await capture('clock-workshop-evidence');
    await page.getByRole('button',{name:'查看「航海应用与使用限制」'}).click();
    await page.getByRole('button',{name:'航海计时与船体摇摆',exact:true}).click();
    await wheel(320);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.zoom<1.9);
    await wheel(320);
    await page.waitForFunction(()=>{
      const snapshot=window.__spatialDebug?.snapshot();
      return snapshot?.navigation?.lastMacroTarget==='navigation'&&!snapshot.animating;
    });
    await capture('clock-return-navigation');
    console.log('PASS isolated clock workspace, manufacturing to workshop evidence, and maritime return');
  }finally{
    await browser.close();
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
