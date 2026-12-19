'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {chromium}=require('playwright-core');
(async()=>{
  const {createServer}=await import('vite');
  const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'citation-priority-'));
  const server=await createServer({configFile:false,root:path.resolve(__dirname,'../..'),cacheDir,server:{host:'127.0.0.1',port:0}});
  await server.listen();
  const browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE||'/usr/bin/chromium',args:['--no-sandbox']});
  try{
    const page=await browser.newPage(),errors=[];page.on('pageerror',error=>errors.push(String(error)));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/citation-source-priority.html`);
    const no=page.getByRole('region',{name:'无关联'}),related=page.getByRole('region',{name:'多条关联'}),empty=page.getByRole('region',{name:'仅有无正文关联'});
    assert.equal(await no.getByLabel('引文来源').inputValue(),'');
    assert.equal(await no.locator('.citation-page').count(),0);
    assert.equal(await related.getByLabel('引文来源').inputValue(),'linked-text');
    assert.equal(await related.locator('.citation-page').textContent(),'关联正文');
    assert.equal(await related.getByLabel('引文版本').inputValue(),'v1');
    assert.equal(await related.getByText('较新版本暂无正文，当前显示较早版本。').count(),1);
    assert.equal(await related.locator('optgroup[label="当前对象关联的来源"] option').count(),2);
    assert.equal(await related.locator('optgroup[label="其他来源"] option').count(),1);
    assert.equal(await related.getByLabel('引文页').inputValue(),'p');
    await related.getByLabel('引文版本').selectOption('v2');
    assert.equal(await related.locator('.citation-page').count(),0);
    assert.equal(await empty.getByLabel('引文来源').inputValue(),'linked-empty');
    assert.equal(await empty.locator('.citation-page').count(),0);
    await no.getByLabel('引文来源').selectOption('other');
    assert.equal(await no.locator('.citation-page').textContent(),'其他正文');
    assert.deepEqual(errors,[]);
    console.log('PASS no implicit unrelated selection, related text priority, no-text source, explicit choice');
  }finally{await browser.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
