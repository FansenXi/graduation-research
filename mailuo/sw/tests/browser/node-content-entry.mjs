// Run after npm run build:web with MAILUO_CONTENT_PROJECT set to the bird-route project.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const source=process.env.MAILUO_CONTENT_PROJECT;
if(!source)throw Error('Set MAILUO_CONTENT_PROJECT to the bird-route project');
const root=await mkdtemp(join(tmpdir(),'mailuo-node-content-'));
const server=await createProjectServer({root,site:resolve('apps/web-react/dist'),token:randomUUID()});
await new Promise((ok,fail)=>server.on('error',fail).listen(0,'127.0.0.1',ok));
const browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_CHROMIUM??'/usr/bin/chromium',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-blink-features=FileSystemAccessLocal']});
try{
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  page.setDefaultTimeout(20000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'打开项目',exact:true}).click();await (await chooser).setFiles(source);
  await page.locator('.spatial-label:visible').first().waitFor();
  const badge=page.locator('.spatial-content-badge:visible').first();await badge.waitFor();
  const badgeName=await badge.getAttribute('aria-label');assert.match(badgeName,/正文、笔记或引文/);
  await badge.click();
  await page.locator('#properties-dock').waitFor({state:'visible'});
  // The first visible badge can belong to a description, note or citation.
  await page.locator('#properties-dock .record-reading').waitFor();
  const action=page.getByRole('button',{name:'读正文',exact:true});
  await action.waitFor({state:'hidden'});
  const preview=page.getByRole('button',{name:'预览',exact:true});
  assert.ok(await preview.isVisible(),'the project opens in editing mode');
  {
    await preview.click();
    const details=page.getByRole('button',{name:'详情',exact:true});await details.waitFor();
    if(await details.getAttribute('aria-expanded')==='true')await details.click();
    const readingBadge=page.locator('.spatial-content-badge:visible').first();await readingBadge.waitFor();await readingBadge.click();
    await page.waitForFunction(()=>document.querySelector('.reader-details')?.getAttribute('aria-expanded')==='true');
    await page.waitForTimeout(500);const cameraBefore=await page.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
    await page.mouse.move(1000,450,{steps:10});await page.waitForTimeout(400);
    const cameraAfter=await page.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
    assert.ok(Math.hypot(...cameraBefore.map((v,i)=>v-cameraAfter[i]))<0.001,'badge click left a camera drag active');
    await details.click();
    const plain=page.locator('.spatial-label[data-content="false"]:visible').first();await plain.waitFor();
    const box=await plain.boundingBox();assert.ok(box);
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await page.waitForFunction(()=>document.querySelector('.reader-details')?.getAttribute('aria-expanded')==='false');
    const detailsAction=page.getByRole('button',{name:'查看详情',exact:true});
    await detailsAction.waitFor();await detailsAction.click();
    await page.waitForFunction(()=>document.querySelector('.reader-details')?.getAttribute('aria-expanded')==='true');
    console.log('PASS preview: badge and selected-node action reopen details');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS visible content badge opens record; selected-node action opens details:',badgeName);
}finally{await browser.close();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
