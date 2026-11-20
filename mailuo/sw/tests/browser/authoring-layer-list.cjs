'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

async function run(){
  const {createServer}=await import('vite');
  const root=path.resolve(__dirname,'../..');
  const tempRoot=fs.realpathSync(os.tmpdir());
  const cacheDir=fs.mkdtempSync(path.join(tempRoot,'mailuo-layer-list-vite-'));
  const freePort=await new Promise((resolve,reject)=>{
    const probe=net.createServer();probe.once('error',reject);
    probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(error=>error?reject(error):resolve(port));});
  });
  const server=await createServer({configFile:false,root,cacheDir,server:{host:'127.0.0.1',port:freePort,strictPort:true}});
  await server.listen();
  const port=server.httpServer.address().port;
  const url=`http://127.0.0.1:${port}/tests/browser/authoring-layer-list.html`;
  const browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const errors=[];
  const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'});
  page.setDefaultTimeout(6000);
  page.on('pageerror',error=>errors.push(String(error)));
  const read=()=>page.evaluate(()=>window.layerListTest.read());
  try{
    await page.goto(url);
    const bookmark=page.getByRole('button',{name:'展开图层列表，共 1 层'});
    assert.equal(await bookmark.getAttribute('aria-expanded'),'false');
    await page.keyboard.press('Tab');
    assert.equal(await bookmark.evaluate(element=>element===document.activeElement),true);
    await page.keyboard.press('Enter');
    assert.equal(await page.getByRole('button',{name:'选择「图层0」'}).getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:'收起图层列表'}).press('Enter');
    assert.equal(await bookmark.evaluate(element=>element===document.activeElement),true,'collapse retains keyboard focus on the bookmark');

    const layers=[{id:'internal:layer:a',name:'图层0',visible:true},
      {id:'internal:layer:b',name:'人物',visible:true},
      {id:'internal:layer:c',name:'人物',visible:false}];
    await page.evaluate(items=>window.layerListTest.setLayers(items.slice(0,2)),layers);
    await page.getByRole('button',{name:'收起图层列表'}).waitFor();
    await page.getByRole('button',{name:'收起图层列表'}).click();
    await page.evaluate(items=>window.layerListTest.setLayers(items.slice(0,1)),layers);
    await page.evaluate(items=>window.layerListTest.setLayers(items),layers);
    await page.getByRole('button',{name:'展开图层列表，共 3 层'}).waitFor();
    await page.getByRole('button',{name:'展开图层列表，共 3 层'}).click();

    const second=page.getByRole('button',{name:'选择「人物 · 同名第 1 个」'});
    const third=page.getByRole('button',{name:'选择「人物 · 同名第 2 个」'});
    await third.focus();await page.keyboard.press('Enter');
    assert.equal(await third.getAttribute('aria-pressed'),'true');
    assert.equal(await page.getByRole('button',{name:'选择「图层0」'}).getAttribute('aria-pressed'),'false');
    await page.getByRole('button',{name:'显示「人物 · 同名第 2 个」'}).press('Space');
    assert.equal((await read()).currentLayerId,'internal:layer:c','visibility does not change selection');
    assert.equal((await read()).layers[2].visible,true);
    await page.getByRole('button',{name:'隐藏「人物 · 同名第 2 个」'}).click();
    assert.equal((await read()).currentLayerId,'internal:layer:c','a hidden current layer remains the editing target');
    assert.equal(await third.getAttribute('aria-pressed'),'true');
    assert.equal((await read()).layers[2].visible,false);
    await second.click({modifiers:['Control']});
    assert.ok((await read()).events.some(event=>event.action==='select'&&event.id==='internal:layer:b'&&event.additive===true));
    await page.evaluate(()=>window.layerListTest.setSelectionCounts([['internal:layer:a',2],['internal:layer:c',1]]));
    await page.getByText('已选 2 个节点',{exact:true}).waitFor();
    await page.getByText('已选 1 个节点',{exact:true}).waitFor();
    await page.getByRole('button',{name:'编辑「人物 · 同名第 1 个」的名称和定义'}).click();
    const selectionsBeforeDoubleClick=(await read()).events.filter(event=>event.action==='select'&&event.id==='internal:layer:b').length;
    await second.dblclick();
    assert.equal((await read()).events.filter(event=>event.action==='select'&&event.id==='internal:layer:b').length,selectionsBeforeDoubleClick+1);
    assert.equal(await page.getByRole('button',{name:'上移「图层0」'}).isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'下移「人物 · 同名第 2 个」'}).isDisabled(),true);
    await page.getByRole('button',{name:'下移「图层0」'}).press('Enter');
    const result=await read();
    assert.deepEqual(result.layers.map(layer=>layer.id),['internal:layer:b','internal:layer:a','internal:layer:c']);
    assert.ok(result.events.some(event=>event.action==='select'&&event.id==='internal:layer:c'));
    assert.ok(result.events.some(event=>event.action==='visibility'&&event.id==='internal:layer:c'&&event.visible===true));
    assert.ok(result.events.some(event=>event.action==='visibility'&&event.id==='internal:layer:c'&&event.visible===false));
    assert.ok(result.events.filter(event=>event.action==='edit'&&event.id==='internal:layer:b').length>=2);
    assert.ok(result.events.some(event=>event.action==='reorder'&&event.id==='internal:layer:a'&&event.index===1));
    assert.doesNotMatch(await page.locator('body').innerText(),/internal:layer/);
    const accessibleLabels=await page.locator('button').evaluateAll(buttons=>buttons.map(button=>
      [button.textContent,button.getAttribute('aria-label'),button.getAttribute('title')].join(' ')).join('\n'));
    assert.doesNotMatch(accessibleLabels,/internal:layer/,'names and accessible actions must not expose layer IDs');
    assert.equal(await page.locator('input,textarea').count(),0);
    const longName='这是一条用于检查图层名称过长时仍能辨认不同项目的研究材料记录';
    await page.evaluate(name=>window.layerListTest.setLayers([
      {id:'long:one',name,visible:true},{id:'long:two',name,visible:true},
    ]),longName);
    const firstLong=page.getByRole('button',{name:`选择「${longName} · 同名第 1 个」`});
    const secondLong=page.getByRole('button',{name:`选择「${longName} · 同名第 2 个」`});
    for(const [row,ordinal] of [[firstLong,'同名第 1 个'],[secondLong,'同名第 2 个']]){
      const badge=row.locator('.authoring-layer-list__ordinal');
      assert.equal(await badge.innerText(),ordinal);
      const [parentBox,badgeBox]=await Promise.all([row.boundingBox(),badge.boundingBox()]);
      assert.ok(badgeBox.x>=parentBox.x&&badgeBox.x+badgeBox.width<=parentBox.x+parentBox.width,'duplicate ordinal must remain visible');
    }
    await secondLong.focus();await page.keyboard.press('Enter');
    assert.equal(await secondLong.getAttribute('aria-pressed'),'true');
    if(process.env.MAILUO_BROWSER_EVIDENCE){
      fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'authoring-layer-list-expanded.png')});
      await page.getByRole('button',{name:'收起图层列表'}).click();
      await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'authoring-layer-list-bookmark.png')});
    }
    await page.goto(`${url}?two&readonly`);
    await page.getByRole('button',{name:'收起图层列表'}).waitFor();
    await page.getByRole('button',{name:'选择「人物」'}).click();
    await page.getByRole('button',{name:'隐藏「人物」'}).click();
    await page.getByRole('button',{name:'下移「图层0」'}).click();
    assert.equal(await page.getByRole('button',{name:'选择「图层0」'}).getAttribute('aria-pressed'),'true');
    assert.equal((await read()).layers[1].visible,true,'the component waits for new props');
    assert.deepEqual((await read()).layers.map(layer=>layer.id),['internal:layer:a','internal:layer:b']);
    assert.deepEqual(errors,[]);
    console.log('PASS real Edge layer selection, visibility, ordering, editing, keyboard, first expansion and controlled props');
  }catch(error){console.error('Browser errors:',errors);throw error;}
  finally{
    await page.close();await browser.close();await server.close();
    const resolved=path.resolve(cacheDir);
    if(path.dirname(resolved)!==path.resolve(tempRoot)||!path.basename(resolved).startsWith('mailuo-layer-list-vite-'))throw Error('Unexpected cache path');
    fs.rmSync(resolved,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
