import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const output=resolve(process.argv[2]);await mkdir(output,{recursive:true});
const root=await mkdtemp(join(tmpdir(),'mailuo-empty-'));
const server=await createProjectServer({root,site:process.env.MAILUO_SERVICE_SITE||resolve('apps/web-react/dist'),token:randomUUID()});
await new Promise((ok,fail)=>server.on('error',fail).listen(0,'127.0.0.1',ok));
const browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE||'/usr/bin/chromium',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-blink-features=FileSystemAccessLocal']});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});page.setDefaultTimeout(20000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+server.address().port);
 const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'打开项目',exact:true}).click();
 await (await chooser).setFiles(resolve('../案例项目/克虏伯与满德商行_书页案例.mlproj'));
 const label=page.locator('.spatial-label:visible').filter({hasText:'克虏伯公司'}).first();await label.waitFor();
 const box=await label.boundingBox();await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
 await page.waitForTimeout(700);await page.screenshot({path:join(output,'selected.png')});
 const action=page.getByRole('button',{name:process.env.EXPECT_BODY==='1'?'查看详情':'读正文',exact:true});
 await action.waitFor();await action.click();await page.waitForTimeout(400);await page.screenshot({path:join(output,'opened.png')});
 assert.match(await page.locator('#properties-dock').innerText(),/克虏伯公司/);
 assert.deepEqual(errors,[]);console.log('PASS empty record action and details');
}finally{await browser.close();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
