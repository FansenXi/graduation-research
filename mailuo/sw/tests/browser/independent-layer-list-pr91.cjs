'use strict';

// Exercise only the isolated controlled component fixture, never the application.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const origin=process.env.MAILUO_BASE_URL||'http://127.0.0.1:19273/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE||path.join(__dirname,'../../../docs/acceptance/independent-pr91');
const url=new URL('/tests/browser/authoring-layer-list.html',origin).href;
const candidate=process.env.MAILUO_CANDIDATE_COMMIT||'8b9167fd54b7d71fac9b757f3fe6a5dd14f90cbf';
const layers=[{id:'internal:layer:a',name:'图层0',visible:true},
  {id:'internal:layer:b',name:'人物',visible:true},
  {id:'internal:layer:c',name:'人物',visible:false}];
const controls=(page,name)=>page.getByRole('button',{name,exact:true});

async function run(){
  fs.mkdirSync(evidence,{recursive:true});
  const browser=await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'});
  page.setDefaultTimeout(7000);
  const errors=[];page.on('pageerror',error=>errors.push(String(error)));
  const snapshots=[];
  const read=()=>page.evaluate(()=>window.layerListTest.read());
  async function capture(stage){snapshots.push({stage,...await read(),visible:await page.locator('aside').innerText()});}
  try{
    await page.goto(url);
    const closed=controls(page,'展开图层列表，共 1 层');
    assert.equal(await closed.getAttribute('aria-expanded'),'false');
    await page.keyboard.press('Tab');
    assert.equal(await closed.evaluate(element=>element===document.activeElement),true,'bookmark must be keyboard reachable');
    await page.keyboard.press('Enter');
    assert.equal(await controls(page,'选择「图层0」').getAttribute('aria-pressed'),'true');
    await controls(page,'收起图层列表').press('Enter');
    assert.equal(await closed.evaluate(element=>element===document.activeElement),true,'collapse retains focus');
    await page.screenshot({path:path.join(evidence,'one-layer-collapsed.png')});

    await page.evaluate(items=>window.layerListTest.setLayers(items.slice(0,2)),layers);
    await controls(page,'收起图层列表').waitFor();
    await capture('auto-open-on-second-layer');
    await page.screenshot({path:path.join(evidence,'auto-expanded.png')});
    await controls(page,'收起图层列表').click();
    await page.evaluate(items=>window.layerListTest.setLayers(items.slice(0,1)),layers);
    await controls(page,'展开图层列表，共 1 层').waitFor();
    await page.evaluate(items=>window.layerListTest.setLayers(items),layers);
    await controls(page,'展开图层列表，共 3 层').waitFor();
    assert.equal(await controls(page,'选择「图层0」').isVisible(),false,'manual collapse survives subsequent layer changes');
    await capture('remains-collapsed-after-growth');
    await controls(page,'展开图层列表，共 3 层').click();
    const a=controls(page,'选择「图层0」');
    const b=controls(page,'选择「人物 · 同名第 1 个」');
    const c=controls(page,'选择「人物 · 同名第 2 个」');
    assert.equal(await a.getAttribute('aria-pressed'),'true');
    assert.equal(await b.getAttribute('aria-pressed'),'false');
    assert.equal(await c.getAttribute('aria-pressed'),'false');
    await c.focus();await page.keyboard.press('Enter');
    await page.waitForFunction(()=>window.layerListTest.read().currentLayerId==='internal:layer:c');
    assert.equal(await c.getAttribute('aria-pressed'),'true');
    assert.equal((await read()).layers[2].visible,false,'selecting a hidden layer does not reveal it');
    assert.deepEqual((await read()).events.at(-1),{action:'select',id:'internal:layer:c'});
    await controls(page,'显示「人物 · 同名第 2 个」').press('Space');
    await page.waitForFunction(()=>window.layerListTest.read().layers[2].visible===true);
    assert.equal((await read()).currentLayerId,'internal:layer:c');
    assert.deepEqual((await read()).events.at(-1),{action:'visibility',id:'internal:layer:c',visible:true});
    await controls(page,'隐藏「人物 · 同名第 2 个」').click();
    assert.equal((await read()).currentLayerId,'internal:layer:c');
    assert.equal((await read()).layers[2].visible,false);
    assert.equal(await c.getAttribute('aria-pressed'),'true');
    await capture('hidden-selected-layer');
    await page.screenshot({path:path.join(evidence,'selection-and-visibility.png')});

    await b.focus();await page.keyboard.press('Space');
    await page.waitForFunction(()=>window.layerListTest.read().currentLayerId==='internal:layer:b');
    assert.equal(await controls(page,'上移「图层0」').isDisabled(),true);
    assert.equal(await controls(page,'下移「人物 · 同名第 2 个」').isDisabled(),true);
    await controls(page,'上移「人物 · 同名第 1 个」').press('Enter');
    await page.waitForFunction(()=>window.layerListTest.read().layers[0].id==='internal:layer:b');
    let state=await read();
    assert.deepEqual(state.layers.map(item=>item.id),['internal:layer:b','internal:layer:a','internal:layer:c']);
    assert.equal(state.currentLayerId,'internal:layer:b');
    assert.deepEqual(state.events.at(-1),{action:'reorder',id:'internal:layer:b',index:0});
    assert.equal(await controls(page,'选择「人物 · 同名第 1 个」').getAttribute('aria-pressed'),'true');
    await controls(page,'编辑「人物 · 同名第 2 个」的名称和定义').click();
    state=await read();assert.deepEqual(state.events.at(-1),{action:'edit',id:'internal:layer:c'});
    const bSelections=state.events.filter(item=>item.action==='select'&&item.id==='internal:layer:b').length;
    await controls(page,'选择「人物 · 同名第 1 个」').dblclick();
    state=await read();
    assert.deepEqual(state.events.slice(-2),[{action:'select',id:'internal:layer:b'},{action:'edit',id:'internal:layer:b'}]);
    assert.equal(state.events.filter(item=>item.action==='select'&&item.id==='internal:layer:b').length,bSelections+1);
    assert.doesNotMatch(await page.locator('body').innerText(),/internal:layer/);
    const buttonLabels=await page.locator('button').evaluateAll(items=>items.map(item=>[item.textContent,item.getAttribute('aria-label'),item.title].join(' ')).join('\n'));
    assert.doesNotMatch(buttonLabels,/internal:layer/);
    await capture('ordered-and-edited');
    await page.screenshot({path:path.join(evidence,'after-reorder.png')});

    // Controlled inputs must not change until the parent supplies new props.
    await page.goto(`${url}?two&readonly`);
    await controls(page,'收起图层列表').waitFor();
    await controls(page,'选择「人物」').press('Enter');
    await controls(page,'隐藏「人物」').press('Space');
    await controls(page,'下移「图层0」').press('Enter');
    state=await read();
    assert.equal(state.currentLayerId,'internal:layer:a');
    assert.deepEqual(state.layers.map(item=>[item.id,item.visible]),[['internal:layer:a',true],['internal:layer:b',true]]);
    assert.deepEqual(state.events,[{action:'select',id:'internal:layer:b'},
      {action:'visibility',id:'internal:layer:b',visible:false},{action:'reorder',id:'internal:layer:a',index:1}]);
    assert.equal(await controls(page,'选择「图层0」').getAttribute('aria-pressed'),'true');
    assert.deepEqual(errors,[]);
    await capture('controlled-parent-does-not-update');
    fs.writeFileSync(path.join(evidence,'results.json'),JSON.stringify({candidate,browser:browser.version(),
      scenario:'isolated controlled component fixture',snapshots,errors},null,2));
    console.log('PASS independent component: keyboard, one-time expansion, selection, visibility, duplicate names, reorder, edit and controlled props');
  }catch(error){
    await page.screenshot({path:path.join(evidence,'failure.png')}).catch(()=>{});
    fs.writeFileSync(path.join(evidence,'failure.json'),JSON.stringify({candidate,error:String(error.stack||error),snapshots,errors},null,2));
    throw error;
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
