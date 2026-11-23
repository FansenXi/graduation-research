'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.MAILUO_PLAYWRIGHT_MODULE);
const base = process.env.MAILUO_BASE_URL;
const root = process.env.QA_RUN_DIR || __dirname;
const input = process.env.QA_INPUT || path.join(root,'input.mlproj');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
async function snapshot(page) {
  return page.evaluate(async () => {
    const key = 'workspace:' + new URL(location.href).searchParams.get('workspace');
    const h = await import('/src/workspace-history-cache.ts');
    const w = await import('/src/workspace.ts');
    const s = await h.readWorkspaceHistoryCache(key);
    return w.materializeWorkspace(w.workspaceFromLocalSession(s.workspace));
  });
}
(async () => {
  const browser = await chromium.launch({channel:'msedge', headless:true});
  const context = await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  await context.addInitScript(() => Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  const page = await context.newPage(); page.setDefaultTimeout(12000);
  try {
    await page.goto(new URL('?renderer=2d',base).href); await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'项目文件').click(); const chooser=page.waitForEvent('filechooser');
    await button(page,'打开项目').click(); const warning=page.getByRole('dialog',{name:'未保存的修改'});
    if(await warning.isVisible()) await button(warning,'切换并打开').click();
    await (await chooser).setFiles(input);
    await page.getByText('关系引用测试',{exact:true}).waitFor(); await button(page,'项目文件').click();
    const before=await snapshot(page);
    assert.equal(before.relations.length,1); assert.equal(before.views[0].authoredDisplay.relationDisplays.length,1);
    await button(page,'关系').click(); const form=page.getByRole('complementary',{name:'研究编辑器'});
    await form.getByLabel('新内容所属图层').selectOption('layer:people');
    await form.getByLabel('关系类型').selectOption('fixture.correspondence');
    await form.getByLabel('选择发件人记录').selectOption('person:a');
    await form.getByLabel('选择收件人记录').selectOption('person:b');
    await form.locator('#field-description').fill('独立验收草稿不能覆盖来源关系');
    await button(form,'建立关系').click(); const choice=page.getByRole('dialog',{name:'选择关系'}); await choice.waitFor();
    const text=await choice.innerText();
    for(const phrase of ['通信别名','发件人','收件人','第一封独立来源信','通信来源','通信']) assert.ok(text.includes(phrase),phrase);
    await page.screenshot({path:path.join(root,'independent-form-choice.png')});
    await button(choice,'引用已有关系').click(); await page.getByRole('status').filter({hasText:'已引用已有关系'}).waitFor();
    const after=await snapshot(page), view=after.views[0].authoredDisplay;
    assert.deepEqual(after.relations,before.relations); assert.deepEqual(after.sources,before.sources); assert.deepEqual(after.citations,before.citations);
    assert.equal(view.relationDisplays.length,2);
    const d=view.relationDisplays.find(x=>x.layerId==='layer:people');
    assert.equal(d.relationId,'relation:letter');
    assert.deepEqual(d.branches.map(x=>[x.role,x.participantId,x.nodeDisplayId]).sort(),[['recipient','person:b','node:b:people'],['sender','person:a','node:a:people']]);
    assert.deepEqual(view.nodeDisplays,before.views[0].authoredDisplay.nodeDisplays);
    fs.writeFileSync(path.join(root,'independent-form-before.json'),JSON.stringify(before,null,2));
    fs.writeFileSync(path.join(root,'independent-form-after.json'),JSON.stringify(after,null,2));
    console.log('PASS independent form reference preserves original relation, source, citation and positions; binds selected layer displays');
    if(process.env.QA_VALID_CITATION) {
      await form.getByLabel('现有关系',{exact:true}).selectOption('relation:letter');
      await form.locator('#field-description').fill('有效引文共享内容');
      await button(form,'保存关系').click();await page.getByRole('status').filter({hasText:'已保存关系'}).waitFor();
      let edited=await snapshot(page);assert.equal(edited.relations[0].fields.description,'有效引文共享内容');
      assert.deepEqual(edited.citations,before.citations);assert.deepEqual(edited.sourceVersions,before.sourceVersions);
      await form.getByLabel('现有关系',{exact:true}).selectOption('relation:letter');
      await form.locator('#field-description').fill('保留被阻止的草稿');
      await form.getByRole('button',{name:'移除收件人「乙」'}).click();
      await form.getByLabel('选择收件人记录').selectOption('person:c');await button(form,'保存关系').click();
      await page.getByRole('status').filter({hasText:'已有图层的关系显示仍使用该参与者'}).waitFor();
      assert.equal(await form.locator('#field-description').inputValue(),'保留被阻止的草稿');
      assert.deepEqual((await snapshot(page)).relations,edited.relations);
      await button(page,'关闭编辑面板').click();
      await button(page,'放弃并关闭').click();
      await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
      assert.equal((await snapshot(page)).relations[0].fields.description,'第一封独立来源信');
      await button(page,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
      edited=await snapshot(page);assert.equal(edited.relations[0].fields.description,'有效引文共享内容');
      assert.deepEqual(edited.citations,before.citations);assert.deepEqual(edited.sourceVersions,before.sourceVersions);
      console.log('PASS valid citation survives shared content edit and undo/redo; referenced participant removal blocked with draft');
    }
    if(!process.env.QA_VALID_CITATION) await button(page,'关闭编辑面板').click();
    if(process.env.QA_VALID_CITATION) {
      const layers=page.getByRole('group',{name:'当前视图图层'});
      await button(layers,'隐藏「通信」').click(); await button(layers,'显示「通信」').waitFor();
      await button(page,'总体').click();
      await page.getByText('查找可见关系',{exact:true}).click();
      await page.getByLabel('按名称查找可见关系').fill('通信别名 人物 发件人');
      await page.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();
      const evidence=page.getByRole('region',{name:'引用与版本证据'});
      await evidence.getByText('甲乙来信',{exact:false}).first().waitFor();
      await page.getByRole('region',{name:'选中关系'}).getByText('有效引文共享内容',{exact:true}).waitFor();
      assert.equal(await page.getByText('无法读取当前工作区的引文资源。原始资源仍在包内。').count(),0);
      await page.screenshot({path:path.join(root,'valid-citation-detail.png')});
      console.log('PASS valid citation visibly rendered on the referenced relation');
      await button(layers,'显示「通信」').click();await button(layers,'隐藏「通信」').waitFor();
      await button(layers,'隐藏「人物」').click();await button(layers,'显示「人物」').waitFor();
      await button(layers,'选择「通信」').click();await button(page,'总体').click();
      await page.getByLabel('按名称查找可见关系').fill('通信别名 通信 发件人');
      await page.getByRole('list',{name:'可见关系与分支'}).getByRole('button').first().click();
      await page.getByRole('region',{name:'选中关系'}).getByText('有效引文共享内容',{exact:true}).waitFor();
      await page.getByRole('region',{name:'引用与版本证据'}).getByText('甲乙来信',{exact:false}).first().waitFor();
      await page.screenshot({path:path.join(root,'valid-citation-original-layer.png')});
      console.log('PASS edited shared content and valid citation shown in original layer detail');
      const priorRemoval=await snapshot(page);
      await button(page,'编辑图层').click();const editor=page.getByRole('complementary',{name:'图层编辑器'});
      await editor.getByLabel('正在编辑的图层').selectOption('layer:people');
      await button(editor.getByRole('listitem').filter({hasText:'通信别名'}),'移除显示').click();
      await button(editor,'保存图层').click();await editor.waitFor({state:'hidden'});
      const removed=await snapshot(page);assert.equal(removed.views[0].authoredDisplay.relationDisplays.length,1);
      assert.deepEqual(removed.relations,priorRemoval.relations);assert.deepEqual(removed.citations,priorRemoval.citations);
      assert.deepEqual(removed.sourceVersions,priorRemoval.sourceVersions);assert.deepEqual(removed.sources,priorRemoval.sources);
      await button(page,'撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
      const restored=await snapshot(page);assert.deepEqual(restored.views,priorRemoval.views);assert.deepEqual(restored.citations,priorRemoval.citations);
      console.log('PASS removing one display preserves valid citation, source and entity; undo restores display');
    }
    const outputState=await snapshot(page);
    await button(page,'项目文件').click();
    const download=page.waitForEvent('download'); await button(page,'下载项目副本').click();
    const file=await download; await file.saveAs(path.join(root,'independent-output.mlproj'));
    const fresh=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await fresh.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    try {
      const reopened=await fresh.newPage(); reopened.setDefaultTimeout(12000);
      await reopened.goto(new URL('?renderer=2d',base).href); await reopened.getByRole('heading',{name:'空工作区'}).waitFor();
      await button(reopened,'项目文件').click(); const picker=reopened.waitForEvent('filechooser');
      await button(reopened,'打开项目').click(); const confirm=reopened.getByRole('dialog',{name:'未保存的修改'});
      if(await confirm.isVisible()) await button(confirm,'切换并打开').click();
      await (await picker).setFiles(path.join(root,'independent-output.mlproj')); await reopened.getByText('关系引用测试',{exact:true}).waitFor();
      const actual=await snapshot(reopened);
      assert.deepEqual(actual.relations,outputState.relations); assert.deepEqual(actual.views,outputState.views);
      assert.deepEqual(actual.sources,outputState.sources); assert.deepEqual(actual.citations,outputState.citations);
      await reopened.screenshot({path:path.join(root,'independent-reopen.png')});
      console.log('PASS independent downloaded copy reopened in a fresh browser context and retained relations, views, styles, sources and citations');
    } finally { await fresh.close(); }
  } catch(e) { await page.screenshot({path:path.join(root,'independent-form-failure.png')}); throw e; }
  finally { await context.close(); await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
