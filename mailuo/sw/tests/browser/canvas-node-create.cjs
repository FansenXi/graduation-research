'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const net=require('node:net');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

async function freePort(){
  const probe=net.createServer();
  await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});
  const port=probe.address().port;
  await new Promise((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));
  return port;
}
async function run(){
  const {createServer}=await import('vite');
  const root=path.resolve(__dirname,'../..');
  const tempRoot=fs.realpathSync(os.tmpdir());
  const cacheDir=fs.mkdtempSync(path.join(tempRoot,'mailuo-canvas-create-vite-'));
  const server=await createServer({configFile:false,root,cacheDir,server:{host:'127.0.0.1',port:0,strictPort:true}});
  let browser,page;
  const errors=[];
  try{
    await server.listen(await freePort());
    const url=`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/canvas-node-create.html`;
    browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
    page=await browser.newPage({viewport:{width:1100,height:700},locale:'zh-CN'});
    page.setDefaultTimeout(6000);
    page.on('pageerror',error=>errors.push(String(error)));
    const read=()=>page.evaluate(()=>window.canvasNodeTest.read());
    const screenshot=async name=>{
      if(!process.env.MAILUO_BROWSER_EVIDENCE)return;
      fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,name)});
    };
    await page.goto(url);
    const canvas=page.getByLabel('测试画布'),before=await read();
    await canvas.click({position:{x:120,y:110}});
    const name=page.getByRole('textbox',{name:'节点名称'});
    assert.equal(await name.evaluate(element=>element===document.activeElement),true);
    await name.fill('牛顿');
    await screenshot('canvas-node-naming.png');
    await name.press('Escape');
    assert.equal(await name.count(),0);
    assert.deepEqual(await read(),before,'cancellation creates no record, relation, layer, type or history');

    await canvas.click({position:{x:120,y:110}});
    await name.fill('牛顿');
    await page.evaluate(()=>window.canvasNodeTest.failNext());
    await name.press('Enter');
    await page.getByRole('alert').filter({hasText:'模拟保存失败'}).waitFor();
    assert.deepEqual(await read(),before,'a failed save does not install the staged transaction');
    assert.equal(await name.inputValue(),'牛顿','failure preserves the draft');
    assert.equal(await name.evaluate(element=>element===document.activeElement),true,'failure returns focus to the draft');
    await name.press('Enter');
    await page.getByRole('status',{name:'画布节点：牛顿'}).waitFor();
    const first=await read();
    assert.equal(first.records.length,1);assert.equal(first.records[0].fields.name,'牛顿');
    assert.equal(first.relations.length,0);assert.equal(first.graphPast,1);assert.equal(first.viewPast,1);assert.equal(first.history,1);
    assert.deepEqual(first.view.authoredDisplay.layers.map(layer=>[layer.name,layer.visible]),[['图层0',true]]);
    assert.deepEqual(first.view.authoredDisplay.nodeDisplays.map(display=>[display.entityId,display.layerId,display.position,display.fixed]),
      [[first.records[0].id,first.view.authoredDisplay.layers[0].id,{x:120,y:110},true]]);

    await canvas.click({position:{x:320,y:210}});
    await name.press('Enter');
    await page.getByRole('status',{name:'画布节点：未命名节点'}).waitFor();
    const second=await read();
    assert.deepEqual(second.records.map(record=>record.fields.name),['牛顿','未命名节点']);
    assert.equal(second.schema.recordTypes.length,1);
    assert.deepEqual(second.view.authoredDisplay.nodeDisplays[1].position,{x:320,y:210});
    assert.equal(second.records[1].typeId,first.records[0].typeId);
    assert.doesNotMatch(await page.locator('body').innerText(),/record:|node-display:|layer:/);
    await screenshot('canvas-node-created.png');
    await page.getByRole('button',{name:'撤销'}).click();
    assert.deepEqual((await read()).records.map(record=>record.fields.name),['牛顿']);
    await page.getByRole('button',{name:'撤销'}).click();
    assert.deepEqual((await read()).records,[]);
    assert.deepEqual((await read()).view,before.view);
    assert.deepEqual((await read()).schema,before.schema);
    await canvas.click({position:{x:220,y:160}});
    await name.fill('失效的草稿');
    await page.evaluate(()=>window.canvasNodeTest.alterView());
    const changed=await read();
    await name.press('Enter');
    await page.getByRole('alert').filter({hasText:'画布或当前图层已变化'}).waitFor();
    assert.deepEqual(await read(),changed,'a stale draft must not install a transaction');
    assert.equal(await name.inputValue(),'失效的草稿');
    await name.press('Escape');
    await canvas.click({position:{x:220,y:160}});
    await name.fill('等待中的草稿');
    await page.evaluate(()=>window.canvasNodeTest.holdNext());
    await name.press('Enter');
    assert.equal(await name.isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'取消'}).isDisabled(),true);
    assert.deepEqual(await read(),changed,'a pending save has not installed any staged changes');
    await page.evaluate(()=>window.canvasNodeTest.alterView());
    const duringSave=await read();
    await page.evaluate(()=>window.canvasNodeTest.release());
    await page.getByRole('alert').filter({hasText:'画布或当前图层已变化'}).waitFor();
    assert.deepEqual(await read(),duringSave,'a concurrent view change is not overwritten');
    assert.equal(await name.inputValue(),'等待中的草稿');
    await name.press('Escape');
    assert.deepEqual(errors,[]);
    console.log('PASS Edge canvas click, in-place naming, cancel, failed save, stale draft, repeated create and single-step undo');
  }catch(error){console.error('Browser errors:',errors);throw error;}
  finally{
    if(page)await page.close();if(browser)await browser.close();await server.close();
    const resolved=path.resolve(cacheDir);
    if(path.dirname(resolved)!==path.resolve(tempRoot)||!path.basename(resolved).startsWith('mailuo-canvas-create-vite-'))throw Error('Unexpected cache path');
    fs.rmSync(resolved,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
