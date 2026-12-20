import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chooseCommand} from '../authoring/menus.mjs';
import {config,download,settle} from '../authoring/files.mjs';
import {startEmptyLayer} from './layerreuse.mjs';

// Start with a pair in chapter one. The author reuses one person in two
// places in chapter two, and reverses the roles for the second judgment.
export async function run(ctx){
  const {page,button,step,dir}=ctx;
  const {editor,nodes,relations,status}=await startEmptyLayer(ctx);
  const form=page.getByRole('complementary',{name:'研究编辑器'});
  const picker=page.getByRole('dialog',{name:'选择关系'});
  const add=page.getByRole('dialog',{name:'再加一种关系'});
  const close=async()=>{await button('关闭编辑面板').click();await editor.waitFor({state:'hidden'});};
  const location=form.getByRole('combobox',{name:'终点「林舟」的显示位置'});
  const from=form.getByLabel('选择起点记录',{exact:true}),to=form.getByLabel('选择终点记录',{exact:true});
  const first=add.getByRole('checkbox',{name:/图层0/});
  const scope=add.getByRole('radiogroup',{name:'「调查线」的新连线'});
  let baseline,lin,gu,chosen,firstBox;
  await step('从记录菜单引用，焦点直接落在当前层的记录选择框',async()=>{
    await close();await chooseCommand(button,'记录','引用已有记录');await nodes.waitFor();
    assert.equal(await nodes.evaluate(e=>document.activeElement===e),true);
    assert.equal(await editor.getByLabel('正在编辑的图层').locator('option:checked').innerText(),'调查线');
  });
  await step('在调查线引用林舟两次，顾寒一次',async()=>{
    for(const [i,name] of ['林舟','林舟','顾寒'].entries()){
      await nodes.selectOption({label:name});
      await button(i===1?'本层已有 1 处 · 再显示一处':'添加节点',editor).click();
      await status.getByText(new RegExp((i+1)+' 个节点')).waitFor();
    }
    await close();await chooseCommand(button,'关系','引用已有关系');
    await relations.waitFor();assert.equal(await relations.evaluate(e=>document.activeElement===e),true);
  });
  await step('核对原图连线，回到调查线的关系表单',async()=>{
    await close();await button('隐藏「图层0」').click();await button('选择「调查线」').click();
    await button('适配视图').click();await settle(page);
    baseline=await download(ctx,'选择前');
    lin=baseline.records.find(r=>r.fields.name==='林舟').id;gu=baseline.records.find(r=>r.fields.name==='顾寒').id;
    assert.equal(baseline.relations.length,1);
    assert.equal(config(baseline).relationDisplays.length,1);
    await chooseCommand(button,'关系','新建关系');
    await form.getByRole('combobox',{name:'关系类型',exact:true}).selectOption({label:'待分类关系'});
    await settle(page);firstBox=await to.boundingBox();
  });
  await step('选起点，终点框仍在原处。改选、移除都不挪动另一个角色',async()=>{
    const positions=[firstBox];
    await from.selectOption({label:'林舟'});await settle(page);
    positions.push(await to.boundingBox());
    await from.selectOption({label:'顾寒'});await settle(page);
    positions.push(await to.boundingBox());
    await button('移除起点「顾寒」',form).click();await settle(page);
    positions.push(await to.boundingBox());
    await from.selectOption({label:'顾寒'});await settle(page);
    positions.push(await to.boundingBox());
    await writeFile(join(dir,'endpoint.json'),JSON.stringify(positions,null,2));
    assert.deepEqual(positions,Array(positions.length).fill(firstBox));
    assert.equal(await from.locator('option:checked').innerText(),'顾寒');
  });
  await step('用原来的坐标点击终点，选择林舟并指定第二处显示',async()=>{
    await page.mouse.click(firstBox.x+firstBox.width/2,firstBox.y+firstBox.height/2);
    await page.keyboard.press('Escape');
    assert.equal(await to.evaluate(e=>document.activeElement===e),true);
    await to.selectOption({label:'林舟'});
    await location.selectOption({index:2});chosen=await location.inputValue();
    const c=config(baseline),layer=c.layers.find(l=>l.name==='调查线');
    assert.equal(chosen,c.nodeDisplays.filter(n=>n.layerId===layer.id&&n.entityId===lin)[1].id);
  });
  await step('已有关系的起点是林舟，核对表单指定的位置跟着人走',async()=>{
    await button('建立关系',form).click();await picker.waitFor();
    const resolved=picker.getByRole('combobox',{name:/起点.*林舟.*显示位置/});
    assert.equal(await resolved.inputValue(),chosen);
    assert.ok(await button('引用已有关系',picker).isEnabled());
  });
  await step('只让本章出现新判断，不改变原图连线的文字',async()=>{
    await button('再加一种关系',picker).click();await add.waitFor();
    assert.ok(await scope.getByRole('radio',{name:'不添加'}).isChecked());
    assert.ok(await first.isChecked());await first.uncheck();
    await scope.getByRole('radio',{name:'仅本次判断'}).check();
    await button('自定义名称',add).click();await add.getByLabel('类型名称').fill('递交证据');
  });
  await step('确认后核对新连线两端、角色、可见判断和撤销范围',async()=>{
    await button('确认添加',add).click();await add.waitFor({state:'hidden'});await settle(page);
    const saved=await download(ctx,'从表单引用到第二处');
    const [r]=saved.relations;assert.equal(saved.relations.length,1);
    const [oldValue,newValue]=r.mailuoSemantics.items;
    assert.deepEqual(newValue.roles,{source:[gu],target:[lin]});
    assert.equal(config(saved).relationDisplays.length,2);
    const [a,b]=config(saved).relationDisplays;
    assert.deepEqual(a.mailuoVisibleSemanticIds,[oldValue.id]);
    assert.deepEqual(b.mailuoVisibleSemanticIds,[newValue.id]);
    assert.equal(a.id,config(baseline).relationDisplays[0].id);
    const endpoints=b.branches.filter(branch=>branch.participantId===lin);
    assert.equal(endpoints.length,2);assert.ok(endpoints.every(branch=>branch.nodeDisplayId===chosen));
    await button('撤销').click();await settle(page);
    const restored=await download(ctx,'整步撤销');
    assert.deepEqual(config(restored),config(baseline));assert.deepEqual(restored.relations,baseline.relations);
  });
}
