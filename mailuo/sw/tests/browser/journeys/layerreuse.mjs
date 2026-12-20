import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject,encodeProject} from '../../../dist/project-files/src/index.js';
import {config,download,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';

export async function startEmptyLayer(ctx){
  const {page,step,button}=ctx;
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const nodes=editor.getByRole('combobox',{name:'引用已有记录',exact:true});
  const relations=editor.getByRole('combobox',{name:'引用已有关系',exact:true});
  const status=editor.getByRole('status').filter({hasText:'调查线'});
  let initial;
  await step('从首页新建人物与事件图',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const outline=page.getByRole('dialog',{name:'添加大纲'});
    await outline.getByLabel('大纲内容').fill('雾港来信\n  林舟\n  顾寒');
    await button('添加',outline).click();await settle(page);
    initial=await download(ctx,'初始图');
  });
  await step('在原图中连接两个人物',async()=>{
    const scene=await inspectLayer(page,initial,config(initial).layers[0].name);
    const lin=scene.nodes.find(n=>n.name==='林舟'),gu=scene.nodes.find(n=>n.name==='顾寒');
    assert.ok(lin?.inside&&gu?.inside);
    await page.mouse.click(lin.x,lin.y);await button('连线').click();await page.mouse.click(gu.x,gu.y);
    const dialog=page.getByRole('dialog',{name:'命名连线'});await dialog.getByLabel('连线名称').fill('互不信任');
    await button('保存名称',dialog).click();await dialog.waitFor({state:'hidden'});await button('退出连线').click();
  });
  await step('创建空层，保留原图可见并显示当前层状态',async()=>{
    await button('新建图层').click();await editor.getByLabel('新图层名称').fill('调查线');
    await button('添加图层',editor).click();await status.getByText(/0 个节点 · 0 条关系 · 另有 1 层可见/).waitFor();
    assert.equal(await status.evaluate(e=>document.activeElement===e),true,'创建后焦点应到当前层状态');
    await button('隐藏「图层0」').waitFor();
    await button('选择「调查线」').getByText('空',{exact:true}).waitFor();
    await nodes.waitFor({state:'visible'});await relations.waitFor({state:'visible'});
  });
  return {editor,nodes,relations,status,initial};
}

export async function run(ctx){
  const {page,step,button}=ctx;
  const {editor,nodes,relations,status}=await startEmptyLayer(ctx);
  let final;
  await step('新建表单只操作新图层，取消后保留原层',async()=>{
    await button('新建图层',editor).click();
    const input=editor.getByLabel('新图层名称');await input.fill('后续草稿');
    assert.equal(await nodes.count(),0);assert.equal(await relations.count(),0);
    assert.equal(await editor.getByLabel('图层名称',{exact:true}).count(),0);
    assert.equal(await button('撤销上一步',editor).isDisabled(),true,'未完成输入期间不得撤销');
    await button('取消',editor).click();
    await status.getByText(/0 个节点 · 0 条关系/).waitFor();
    await nodes.focus();assert.equal(await nodes.evaluate(e=>document.activeElement===e),true);
    await relations.focus();assert.equal(await relations.evaluate(e=>document.activeElement===e),true);
  });
  await step('编辑图层时切换可见性，保留引用选择',async()=>{
    await nodes.selectOption({label:'林舟'});
    const record=await nodes.inputValue();assert.ok(record);
    assert.equal(await button('新建图层',editor).isDisabled(),true);
    assert.equal(await button('选择「图层0」').isDisabled(),true);
    assert.equal(await button('隐藏「图层0」').isEnabled(),true);
    await button('隐藏「图层0」').click();await button('显示「图层0」').waitFor();
    await status.getByText(/0 个节点 · 0 条关系$/).waitFor();
    assert.equal(await nodes.inputValue(),record);
    await button('显示「图层0」').click();await status.getByText(/另有 1 层可见/).waitFor();
    assert.equal(await nodes.inputValue(),record);
  });
  for(const [index,name] of ['林舟','顾寒'].entries())await step('引用人物 '+name,async()=>{
    await nodes.selectOption({label:name});await button('添加节点',editor).click();
    await status.getByText(new RegExp(`${index+1} 个节点 · 0 条关系 · 另有 1 层可见`)).waitFor();
  });
  await step('连续引用后高亮调查线中刚引用的人物，而非原图的同名显示',async()=>{
    await settle(page);
    const workspace=await download(ctx,'两名人物已引用'),c=config(workspace);
    const last=c.nodeDisplays.find(n=>n.layerId===c.layers.find(l=>l.name==='调查线').id&&
      n.entityId===workspace.records.find(r=>r.fields.name==='顾寒').id);
    const selected=page.getByRole('main').locator('.spatial-label[data-selected=true][data-visible=true]');
    assert.equal(await selected.count(),1);
    assert.ok((await selected.innerText()).includes('顾寒'));
    assert.equal(JSON.parse(await selected.getAttribute('data-render-id'))[2],last.id);
  });
  await step('引用已有关系并撤销、重做',async()=>{
    const option=relations.locator('option').filter({hasText:'互不信任'}).first();
    await relations.selectOption(await option.getAttribute('value'));
    await button('添加连线',editor).click();await status.getByText(/2 个节点 · 1 条关系/).waitFor();
    await button('撤销上一步',editor).click();await status.getByText(/2 个节点 · 0 条关系/).waitFor();
    await button('重做上一步',editor).click();await status.getByText(/2 个节点 · 1 条关系/).waitFor();
    await button('隐藏「图层0」').waitFor();
  });
  await step('不退出图层编辑就能隐藏当前层，再撤销且保留两个引用和关系',async()=>{
    await button('隐藏「调查线」').click();await button('显示「调查线」').waitFor();
    await status.getByText(/已隐藏 · 2 个节点 · 1 条关系/).waitFor();
    await button('撤销上一步',editor).click();await button('隐藏「调查线」').waitFor();
    await status.getByText(/2 个节点 · 1 条关系/).waitFor();
    assert.doesNotMatch(await status.innerText(),/已隐藏/);
    await page.getByText('已撤销隐藏「调查线」',{exact:true}).waitFor();
  });
  await step('从工具栏重做隐藏，再用键盘撤销，反馈精确到图层',async()=>{
    await button('重做').click();await button('显示「调查线」').waitFor();
    await page.getByText('已重做隐藏「调查线」',{exact:true}).waitFor();
    await page.keyboard.press('Control+z');await button('隐藏「调查线」').waitFor();
    await page.getByText('已撤销隐藏「调查线」',{exact:true}).waitFor();
  });
  await step('下载并核对共享关系和图层显隐',async()=>{
    await button('关闭编辑面板').click();final=await download(ctx,'复用后');
    const c=config(final),original=c.layers.find(l=>l.name==='图层0'),layer=c.layers.find(l=>l.name==='调查线');
    assert.ok(original.visible&&layer.visible);
    const a=c.relationDisplays.find(d=>d.layerId===original.id),b=c.relationDisplays.find(d=>d.layerId===layer.id);
    assert.ok(a&&b);assert.equal(a.relationId,b.relationId);
    assert.deepEqual(c.nodeDisplays.filter(n=>n.layerId===layer.id).map(n=>n.entityId).sort(),
      final.records.filter(r=>['林舟','顾寒'].includes(r.fields.name)).map(r=>r.id).sort());
  });
  await step('隐藏原层后，新层单独显示引用内容',async()=>{
    await button('隐藏「图层0」').click();await button('选择「调查线」').click();
    await button('适配视图').click();await page.getByText('2 个可见节点',{exact:true}).waitFor();
  });
  let selectedLin;
  const duplicateStatus=editor.getByRole('status').filter({hasText:'歧义层'});
  await step('再次选中同一人物，提交前就能看到本层已有一处',async()=>{
    await button('新建图层').click();await editor.getByLabel('新图层名称').fill('歧义层');await button('添加图层',editor).click();
    await nodes.selectOption({label:'林舟'});await button('添加节点',editor).click();
    await duplicateStatus.getByText(/1 个节点/).waitFor();
    await nodes.selectOption({label:'林舟'});
    await button('本层已有 1 处 · 再显示一处',editor).waitFor();
    assert.equal(await button('添加节点',editor).count(),0);
  });
  await step('明确选择重复显示后，引用关系时由作者指定人物位置',async()=>{
    await button('本层已有 1 处 · 再显示一处',editor).click();
    await duplicateStatus.getByText(/2 个节点/).waitFor();
    await nodes.selectOption({label:'顾寒'});await button('添加节点',editor).click();
    await duplicateStatus.getByText(/3 个节点/).waitFor();
    const option=relations.locator('option').filter({hasText:'互不信任'}).first();
    await relations.selectOption(await option.getAttribute('value'));
    const lin=editor.getByRole('combobox',{name:/ · 林舟/});
    const gu=editor.getByRole('combobox',{name:/ · 顾寒/});
    await lin.waitFor();assert.ok(await button('添加连线',editor).isDisabled());
    assert.match(await lin.locator('option:checked').innerText(),/请选择/);
    assert.match(await gu.locator('option:checked').innerText(),/顾寒/);
    const choices=lin.locator('option:enabled');assert.equal(await choices.count(),3);
    selectedLin=await choices.nth(2).getAttribute('value');
  });
  await step('选定其中一处，添加连线',async()=>{
    const lin=editor.getByRole('combobox',{name:/ · 林舟/});await lin.selectOption(selectedLin);
    assert.ok(await button('添加连线',editor).isEnabled());await button('添加连线',editor).click();
    await editor.getByRole('status').filter({hasText:'歧义层'}).getByText(/3 个节点 · 1 条关系/).waitFor();
  });
  await step('核对歧义层关系绑定选择的显示',async()=>{
    await button('关闭编辑面板').click();const saved=await download(ctx,'歧义绑定');
    const c=config(saved),layer=c.layers.find(l=>l.name==='歧义层'),display=c.relationDisplays.find(d=>d.layerId===layer.id);
    const lin=saved.records.find(r=>r.fields.name==='林舟');
    assert.equal(display.branches.find(b=>b.participantId===lin.id).nodeDisplayId,selectedLin);
    assert.equal(display.relationId,c.relationDisplays.find(d=>d.layerId!==layer.id).relationId);
  });
  await step('撤销当前编辑层的创建，关闭已失效的编辑对象，保留其余图层',async()=>{
    const before=await download(ctx,'新增前');
    await button('新建图层').click();await editor.getByLabel('新图层名称').fill('草图');
    await button('添加图层',editor).click();await button('隐藏「草图」').waitFor();
    await button('撤销上一步',editor).click();await editor.waitFor({state:'hidden'});
    await button('隐藏「草图」').waitFor({state:'hidden'});
    assert.deepEqual(await download(ctx,'取消草图后'),before);
    await button('重做').click();await button('隐藏「草图」').waitFor();
    await button('选择「草图」').click();await button('编辑图层').click();await editor.waitFor();
    await button('撤销').click();
    await button('隐藏「草图」').waitFor({state:'hidden'});await editor.waitFor({state:'hidden',timeout:2500});
    assert.deepEqual(await download(ctx,'工具栏撤销草图后'),before);
  });
  await step('只读项目中引用入口不能修改',async()=>{
    const doc=await decodeProject(await readFile(join(ctx.dir,'复用后.mlproj'))),bytes=Buffer.from('{}');
    doc.manifest.resources.push({kind:'snapshot',path:'snapshots/unverified.json',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
    doc.resources.set('snapshots/unverified.json',bytes);
    const path=join(ctx.dir,'只读副本.mlproj');await writeFile(path,await encodeProject(doc,{verifySnapshot:async()=>{}}));
    await button('返回工作区首页').click();await button('返回首页').click();await button('新建项目').waitFor();
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button('打开项目').click()]);await chooser.setFiles(path);
    await page.getByText('只读项目：来源或命名快照尚未验证。').waitFor();
    assert.equal(await button('新建图层').isDisabled(),true);
    assert.equal(await button('编辑图层').isDisabled(),true);
    assert.equal(await editor.count(),0);
  });
}
