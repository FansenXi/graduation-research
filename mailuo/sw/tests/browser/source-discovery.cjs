'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
(async()=>{
  const {createServer}=await import('vite');
  const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'source-discovery-'));
  const server=await createServer({configFile:false,root:path.resolve(__dirname,'../..'),cacheDir,server:{host:'127.0.0.1',port:0}});
  await server.listen();
  const browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE||'/usr/bin/chromium',args:['--no-sandbox']});
  try{
    const page=await browser.newPage();page.setDefaultTimeout(5000);const errors=[];page.on('pageerror',error=>{errors.push(String(error));console.error(error);});
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/source-discovery.html`);
    const mentions=page.getByRole('region',{name:'其他主题中的提及'});
    assert.match(await mentions.innerText(),/引文归属：湿地公园 · 观鸟手记/);
    assert.match(await mentions.innerText(),/桥西有白鹭三只/);
    await mentions.getByText('记录引文 · 1').click();
    assert.match(await mentions.innerText(),/上午六点，桥西有白鹭三只/);
    await page.getByLabel('搜索原文和引文').fill('白鹭');
    assert.match(await page.getByRole('status').innerText(),/找到 1 页原文、1 条引文/);
    const search=page.getByRole('region',{name:'搜索已有资料'});
    await search.getByText('原文 · 观鸟手记 · 手记 · 第一页').click();
    await search.getByText('查看整页').click();
    assert.match(await search.innerText(),/上午六点，桥西有白鹭三只/);
    assert.match(await search.innerText(),/引文归属：湿地公园 · 观鸟手记/);
    assert.deepEqual(errors,[]);
    console.log('PASS related quotation ownership, full page, project text and citation search');
  }finally{await browser.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
