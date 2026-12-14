'use strict';

// Standalone React host uses the production batch command and browser storage; App integration is separate.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=(process.env.MAILUO_BASE_URL||'http://127.0.0.1:5177').replace(/\/$/,'');
const root=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE||path.join(os.tmpdir(),'mailuo-f08-panel'));
fs.mkdirSync(root,{recursive:true});
const evidence=fs.mkdtempSync(path.join(root,'panel-'));
const moduleUrl='/@fs/'+path.resolve(__dirname,'fixtures/authored-edge-style-panel-harness.tsx').replace(/\\/g,'/');
const document=`<!doctype html><html><head><meta charset="utf-8"/></head><body><div id="root"></div><script type="module" src="${moduleUrl}"></script></body></html>`;

async function run(){
  const browser=await chromium.launch({...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'}),
    headless:process.env.MAILUO_HEADED!=='1'}),context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  await context.route('**/__edge_style_panel__*',route=>route.fulfill({contentType:'text/html',body:document}));
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(String(error)));
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  try{
    await page.goto(base+'/__edge_style_panel__');
    const panel=page.getByRole('complementary',{name:'关系线样式'});
    await panel.waitFor();
    const row=property=>panel.getByRole('group',{name:property+'属性',exact:true});
    const scope=panel.getByLabel('作用范围');
    const text=async property=>row(property).innerText();
    const original=await page.evaluate(()=>structuredClone(window.__edgePanelHarness.pack));
    assert.match(await panel.innerText(),/甲乙通信 · 通信 · 发件人：甲/);
    assert.doesNotMatch(await panel.innerText(),/private-rule|display:letter|person:a|layer:letters/);
    assert.match(await text('线宽'),/本范围：6 像素/);
    assert.match(await text('线宽'),/继承：5 像素 · 整条线（本次显示）/);
    assert.match(await text('线宽'),/当前分支：6 像素 · 选中分支/);
    await page.screenshot({path:path.join(evidence,'panel-initial.png')});

    await scope.selectOption('rule');
    const rule=panel.getByLabel('规则',{exact:true});
    await rule.waitFor();
    assert.equal(await rule.locator('option').count(),2,'only matching rules are shown');
    await rule.selectOption({label:'规则 2 · 通信 · 优先级 20'});
    assert.match(await text('线宽'),/本范围：4 像素/);
    assert.match(await text('线宽'),/继承：3 像素 · 规则 1/);
    assert.match(await text('线宽'),/当前分支：6 像素 · 选中分支/);
    await page.screenshot({path:path.join(evidence,'panel-rule-inheritance.png')});

    await scope.selectOption('display');
    await row('线宽').getByRole('button',{name:'清除线宽'}).click();
    assert.match(await text('线宽'),/继承：4 像素 · 规则 2/);
    assert.match(await text('线宽'),/当前分支：6 像素 · 选中分支/);
    await scope.selectOption('branch');
    await row('线宽').getByRole('button',{name:'清除线宽'}).click();
    assert.match(await text('线宽'),/当前分支：4 像素 · 规则 2/);
    assert.equal(await page.evaluate(()=>localStorage.getItem('authored-edge-style-panel-test')),null);

    await page.getByRole('button',{name:'模拟保存失败'}).click();
    await panel.getByRole('button',{name:'保存样式'}).click();
    await panel.getByRole('alert').filter({hasText:'模拟写入失败'}).waitFor();
    assert.equal(await page.evaluate(()=>localStorage.getItem('authored-edge-style-panel-test')),null);
    assert.match(await text('线宽'),/当前分支：4 像素/,'failed save retains draft');
    await page.getByRole('button',{name:'允许保存'}).click();
    await panel.getByRole('button',{name:'保存样式'}).click();
    await panel.waitFor({state:'detached'});
    let saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('authored-edge-style-panel-test')));
    assert.deepEqual(saved.records,original.records);assert.deepEqual(saved.relations,original.relations);
    assert.deepEqual(saved.views[1],original.views[1]);
    let entry=saved.views[0].authoredStyles.edge.displays.find(item=>item.displayId==='display:letter:letters');
    assert.equal(entry,undefined,'cleared display and branch overrides are removed');
    await page.reload();await panel.waitFor();
    assert.match(await text('线宽'),/当前分支：4 像素 · 规则 2/,'cleared inheritance survives reload');
    const beforeSecondSave=structuredClone(saved.views[0]);

    const set=async(property,value)=>{
      const group=row(property),input=group.getByLabel(property+'值');
      if(property==='线型'||property==='角色标签')await input.selectOption(value);
      else if(property==='颜色')await input.fill(value);
      else await input.fill(String(value));
      await group.getByRole('button',{name:'设置'+property}).click();
    };
    await scope.selectOption('view');await set('线宽','1.5');
    await scope.selectOption('layer');await set('线型','dashed');
    await scope.selectOption('rule');await rule.selectOption({label:'规则 1 · 通信 · 优先级 10'});
    await set('不透明度','20');
    await scope.selectOption('display');await set('颜色','#48cfe0');
    await scope.selectOption('branch');
    await row('线宽').getByLabel('线宽值').fill('0');
    await row('线宽').getByRole('button',{name:'设置线宽'}).click();
    await row('线宽').getByRole('alert').filter({hasText:'大于零'}).waitFor();
    await set('线宽','8');await set('线型','dotted');
    await set('明度','35');await set('不透明度','65');await set('名称','私人信函');await set('角色标签','true');
    assert.match(await text('颜色'),/明度调整后：#1a8a99/);
    const direction=row('方向');
    await direction.getByLabel('方向值').selectOption('arrow');
    await direction.getByLabel('起点角色').selectOption('sender');await direction.getByLabel('终点角色').selectOption('sender');
    await direction.getByRole('button',{name:'设置方向'}).click();
    await direction.getByRole('alert').filter({hasText:'两个不同'}).waitFor();
    await direction.getByLabel('终点角色').selectOption('recipient');
    await direction.getByRole('button',{name:'设置方向'}).click();
    assert.match(await direction.innerText(),/本范围：发件人 → 收件人/);
    assert.match(await direction.innerText(),/当前分支：发件人 → 收件人/);
    await direction.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(evidence,'panel-direction.png')});
    await panel.getByRole('button',{name:'保存样式'}).click();
    await panel.waitFor({state:'detached'});
    const batch=await page.evaluate(()=>window.__edgePanelLastBatch);
    const expected=await page.evaluate(()=>window.__edgePanelSaveContext);
    assert.deepEqual(expected.expectedView,beforeSecondSave);
    assert.equal(typeof expected.expectedGraphRevision,'number');
    assert.ok(batch.every(operation=>operation.type==='view.style.set'&&operation.viewId==='view:layers'));
    assert.deepEqual([...new Set(batch.map(operation=>operation.target.scope))].sort(),['branch','display','layer','rule','view']);
    saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('authored-edge-style-panel-test')));
    assert.deepEqual(saved.records,original.records);assert.deepEqual(saved.relations,original.relations);assert.deepEqual(saved.views[1],original.views[1]);
    const styles=saved.views[0].authoredStyles.edge;
    assert.equal(styles.defaults.widthPx,1.5);
    assert.equal(styles.layers.find(item=>item.layerId==='layer:letters').style.line,'dashed');
    assert.equal(styles.rules.find(item=>item.id==='private-rule-one').style.opacity,.2);
    entry=styles.displays.find(item=>item.displayId==='display:letter:letters');
    assert.equal(entry.style.color,'#48cfe0');
    assert.deepEqual(entry.branches.find(item=>item.branchId==='sender').style,
      {widthPx:8,line:'dotted',lightness:.35,opacity:.65,name:'私人信函',roleLabels:true,direction:{fromRole:'sender',toRole:'recipient'}});
    fs.writeFileSync(path.join(evidence,'saved-workspace.json'),JSON.stringify(saved,null,2));
    fs.writeFileSync(path.join(evidence,'batch.json'),JSON.stringify(batch,null,2));

    await page.reload();await panel.waitFor();
    assert.match(await text('线宽'),/当前分支：8 像素 · 选中分支/);
    await set('线宽','9');
    await page.getByRole('button',{name:'切换选中分支'}).click();
    await panel.getByRole('alert').filter({hasText:'视图、数据或选中关系已变化'}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'保存样式'}).isDisabled(),true);
    await panel.getByRole('button',{name:'放弃草稿并重新加载'}).click();
    assert.match(await panel.innerText(),/收件人：乙/);
    assert.equal(await panel.getByRole('button',{name:'保存样式'}).isDisabled(),true);
    assert.deepEqual(JSON.parse(await page.evaluate(()=>localStorage.getItem('authored-edge-style-panel-test'))),saved);
    await set('线型','dashed');
    await page.getByRole('button',{name:'模拟视图变化'}).click();
    await panel.getByRole('alert').filter({hasText:'视图、数据或选中关系已变化'}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'保存样式'}).isDisabled(),true);
    await panel.getByRole('button',{name:'放弃草稿并重新加载'}).click();
    assert.equal(await panel.getByRole('button',{name:'保存样式'}).isDisabled(),true);
    assert.deepEqual(JSON.parse(await page.evaluate(()=>localStorage.getItem('authored-edge-style-panel-test'))),saved);
    await row('线宽').getByLabel('线宽值').fill('12');
    await page.getByRole('button',{name:'模拟关系变化'}).click();
    await panel.getByRole('alert').filter({hasText:'视图、数据或选中关系已变化'}).waitFor();
    assert.equal(await row('线宽').getByLabel('线宽值').inputValue(),'12');
    assert.equal(await panel.getByRole('button',{name:'保存样式'}).isDisabled(),true);
    await panel.getByRole('button',{name:'放弃草稿并重新加载'}).click();
    assert.deepEqual(JSON.parse(await page.evaluate(()=>localStorage.getItem('authored-edge-style-panel-test'))),saved);
    assert.deepEqual(errors,[]);

    const occupiedContext=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await occupiedContext.route('**/__edge_style_panel__*',route=>route.fulfill({contentType:'text/html',body:document}));
    const occupied=await occupiedContext.newPage();
    await occupied.goto(base+'/__edge_style_panel__?occupied=1');
    await occupied.getByRole('alert').filter({hasText:'其他扩展占用'}).waitFor();
    assert.equal(await occupied.getByRole('button',{name:'保存样式'}).count(),0);
    assert.equal(await occupied.evaluate(()=>localStorage.getItem('authored-edge-style-panel-test')),null);
    await occupiedContext.close();

    const malformedContext=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await malformedContext.route('**/__edge_style_panel__*',route=>route.fulfill({contentType:'text/html',body:document}));
    const malformed=await malformedContext.newPage();await malformed.goto(base+'/__edge_style_panel__?malformed=1');
    await malformed.getByRole('alert').filter({hasText:'样式无法读取'}).waitFor();
    assert.equal(await malformed.getByRole('button',{name:'保存样式'}).count(),0);
    assert.equal(await malformed.evaluate(()=>localStorage.getItem('authored-edge-style-panel-test')),null);
    await malformedContext.close();

    const variants=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await variants.route('**/__edge_style_panel__*',route=>route.fulfill({contentType:'text/html',body:document}));
    const mapped=await variants.newPage();await mapped.goto(base+'/__edge_style_panel__?mapping=1');
    const mappedPanel=mapped.getByRole('complementary',{name:'关系线样式'}),mappedWidth=mappedPanel.getByRole('group',{name:'线宽属性',exact:true});
    assert.match(await mappedWidth.innerText(),/本范围：按权重映射/);
    assert.match(await mappedWidth.innerText(),/当前分支：2 像素 · 选中分支 · 权重（使用缺省值）/);
    assert.match(await mappedWidth.innerText(),/设置固定线宽会替换该映射/);
    const mappedLine=mappedPanel.getByRole('group',{name:'线型属性',exact:true});
    await mappedLine.getByLabel('线型值').selectOption('dotted');await mappedLine.getByRole('button',{name:'设置线型'}).click();
    await mappedPanel.getByRole('button',{name:'保存样式'}).click();await mappedPanel.waitFor({state:'detached'});
    const mappingSaved=await mapped.evaluate(()=>JSON.parse(localStorage.getItem('authored-edge-style-panel-test')));
    assert.deepEqual(mappingSaved.views[0].authoredStyles.edge.displays[0].branches[0].style.widthPx,
      {fieldId:'weight',domain:[0,10],rangePx:[1,5],fallback:2},'editing another property preserves the mapping');
    await variants.close();

    const invalid=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await invalid.route('**/__edge_style_panel__*',route=>route.fulfill({contentType:'text/html',body:document}));
    const unresolved=await invalid.newPage();await unresolved.goto(base+'/__edge_style_panel__?unresolved=1');
    const unresolvedDirection=unresolved.getByRole('group',{name:'方向属性',exact:true});
    assert.match(await unresolvedDirection.innerText(),/方向尚未生效/);
    assert.doesNotMatch(await unresolvedDirection.innerText(),/unbound-role/);
    await invalid.close();

    const displayContext=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await displayContext.route('**/__edge_style_panel__*',route=>route.fulfill({contentType:'text/html',body:document}));
    const displayPage=await displayContext.newPage();await displayPage.goto(base+'/__edge_style_panel__?display=1');
    const displayPanel=displayPage.getByRole('complementary',{name:'关系线样式'});
    assert.equal(await displayPanel.getByLabel('作用范围').inputValue(),'display');
    assert.equal(await displayPanel.getByLabel('作用范围').locator('option[value="branch"]').isDisabled(),true);
    assert.match(await displayPanel.getByRole('group',{name:'线宽属性',exact:true}).innerText(),/当前显示：5 像素 · 整条线（本次显示）/);
    await displayContext.close();
    fs.writeFileSync(path.join(evidence,'result.json'),JSON.stringify({browser:browser.version(),headed:process.env.MAILUO_HEADED==='1',
      tests:['scope and rule inheritance','all eight properties','atomic command save and reload','stale selection',
        'write failure','opaque or malformed styles','numeric width mapping','unresolved direction','display without branch']},null,2));
    console.log('PASS inheritance, eight properties, command save and reload, stale drafts, width mapping and unresolved directions');
    console.log('EVIDENCE',evidence);
  }finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
