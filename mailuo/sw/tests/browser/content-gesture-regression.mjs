// Run after npm run build:web with MAILUO_NEWTON_PROJECT set to the Newton project.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const source=process.env.MAILUO_NEWTON_PROJECT;
if(!source)throw Error('Set MAILUO_NEWTON_PROJECT to the Newton project');
const root=await mkdtemp(join(tmpdir(),'mailuo-content-gesture-'));
const server=await createProjectServer({root,site:resolve('apps/web-react/dist'),token:randomUUID()});
await new Promise((ok,fail)=>server.on('error',fail).listen(0,'127.0.0.1',ok));
const browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_CHROMIUM??'/usr/bin/chromium',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-blink-features=FileSystemAccessLocal']});
try{
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});page.setDefaultTimeout(20000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'打开项目',exact:true}).click();await (await chooser).setFiles(source);
  const label=page.locator('.spatial-label:visible').filter({hasText:'预言彗星再次回归'}).first();await label.waitFor();const box=await label.boundingBox();assert.ok(box);
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  const action=page.getByRole('button',{name:'读正文',exact:true}),details=page.getByRole('button',{name:'详情',exact:true});
  await action.waitFor();await action.click();await page.waitForFunction(()=>document.querySelector('.reader-details')?.getAttribute('aria-expanded')==='true');
  await action.waitFor({state:'hidden'});
  const camera=()=>page.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
  const assertStill=async()=>{await page.waitForTimeout(500);const before=await camera();await page.mouse.move(1000,400,{steps:12});await page.waitForTimeout(400);const after=await camera();assert.ok(Math.hypot(...before.map((x,i)=>x-after[i]))<0.001,`camera moved without a pressed button: ${before} -> ${after}`);};
  await assertStill();
  // Follow the book from the details panel, then open its text from the canvas.
  const dock=page.locator('#properties-dock');await dock.getByText('《彗星概要》1705',{exact:false}).first().click();
  await dock.getByText('《彗星概要》1705',{exact:false}).first().waitFor();
  await details.click();await action.waitFor();await action.click();await action.waitFor({state:'hidden'});await assertStill();
  // A real drag remains supported. Releasing outside the canvas ends it.
  const before=await camera();await page.mouse.move(300,700);await page.mouse.down();await page.mouse.move(360,720,{steps:4});await page.mouse.up();await page.waitForTimeout(500);const after=await camera();
  assert.ok(Math.hypot(...before.map((x,i)=>x-after[i]))>0.01,'canvas drag did not pan');
  await page.mouse.move(350,700);await page.mouse.down();await page.mouse.move(1200,700,{steps:4});await page.mouse.up();await assertStill();
  // Simulate a mouse release lost to the browser, and an interrupted window.
  for(const interruption of ['lost-release','blur']){
    const stable=await camera();
    await page.evaluate(kind=>{
      const canvas=document.querySelector('.spatial-canvas-host canvas');
      canvas.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:91,pointerType:'mouse',button:0,buttons:1,clientX:300,clientY:700}));
      if(kind==='blur')window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerId:91,pointerType:'mouse',buttons:kind==='blur'?1:0,clientX:800,clientY:400}));
    },interruption);
    await page.waitForTimeout(400);const afterInterrupted=await camera();
    assert.ok(Math.hypot(...stable.map((x,i)=>x-afterInterrupted[i]))<0.001,`${interruption} left a drag active`);
  }
  assert.deepEqual(errors,[]);console.log('PASS content buttons, idle movement, canvas drag, release outside canvas and interruptions');
}finally{await browser.close();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
