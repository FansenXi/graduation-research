'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

async function run(){
  const {createServer}=await import('vite');
  const root=path.resolve(__dirname,'../..'),tempRoot=fs.realpathSync(os.tmpdir());
  const cacheDir=fs.mkdtempSync(path.join(tempRoot,'mailuo-copy-style-vite-'));
  const actualCache=fs.realpathSync(cacheDir);
  assert.equal(path.dirname(actualCache),tempRoot);assert.ok(path.basename(actualCache).startsWith('mailuo-copy-style-vite-'));
  const port=await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(error=>error?reject(error):resolve(port));});});
  const server=await createServer({configFile:false,root,cacheDir,server:{host:'127.0.0.1',port,strictPort:true}});
  let browser;
  try{
    await server.listen();browser=await chromium.launch({headless:true,
      ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
    const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'}),errors=[];
    page.setDefaultTimeout(5000);page.on('pageerror',error=>errors.push(String(error)));
    const url=`http://127.0.0.1:${port}/tests/browser/copy-existing-style-preview.html`;
    await page.goto(url);
    const panel=page.getByRole('complementary',{name:'复制节点到图层'});
    await panel.getByLabel('复制到').selectOption('layer:target');
    await panel.getByRole('button',{name:'预览复制'}).click();
    const preview=panel.getByRole('region',{name:'复制预览'});
    await preview.getByText('新显示继承目标图层样式和规则，并保留原显示及分支的单独样式。目标图层原有样式不变；复用已有显示时保留其样式。',{exact:true}).waitFor();
    assert.equal(await preview.getByRole('button',{name:'确认复制'}).isEnabled(),true);
    assert.equal((await preview.innerText()).includes('layer:target'),false,'internal IDs stay out of the preview');
    if(process.env.MAILUO_BROWSER_EVIDENCE){fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'copy-existing-style-preview.png')});}
    await preview.getByRole('button',{name:'确认复制'}).click();
    const effects=await page.evaluate(()=>window.copyPreviewTest.styleEffects);
    assert.equal(effects.existingTargetStyles,'unchanged');
    assert.equal(effects.targets[0].inheritance,'target-layer-and-rules');
    await page.goto(url+'?unknown');
    await panel.getByLabel('复制到').selectOption('layer:target');
    await panel.getByRole('button',{name:'预览复制'}).click();
    await panel.getByRole('alert').filter({hasText:'样式暂不能安全复制'}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'确认复制'}).isDisabled(),true);
    await page.goto(url+'?incomplete');
    await panel.getByLabel('复制到').selectOption('layer:target');
    await panel.getByRole('button',{name:'预览复制'}).click();
    await panel.getByRole('alert').filter({hasText:'「通信」尚待补全，暂不能复制。'}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'确认复制'}).isDisabled(),true);
    assert.deepEqual(errors,[]);
    console.log('PASS existing-layer style preview, unknown-style guard and incomplete V3 explanation');
  }finally{await browser?.close();await server.close();fs.rmSync(actualCache,{recursive:true,force:true});}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
