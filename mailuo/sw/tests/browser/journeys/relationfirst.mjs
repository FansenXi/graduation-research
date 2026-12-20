import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {startEmptyLayer} from './layerreuse.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const {editor,relations,status,nodes,initial}=await startEmptyLayer(ctx);
  const chooseRelation=async()=>{
    const option=relations.locator('option').filter({hasText:'互不信任'}).first();
    await relations.selectOption(await option.getAttribute('value'));
  };
  const role=name=>editor.getByRole('group',{name:new RegExp(' · '+name+'$')});
  const show=name=>button('引用到本层',role(name));
  const skip=name=>button('暂不显示',role(name));
  const assigned=name=>editor.getByRole('combobox',{name:new RegExp(' · '+name+'$')});
  const add=button('添加关系显示',editor);
  await step('在空层先选关系，两个缺席的角色都能直接引用，尚未创建任何显示',async()=>{
    await chooseRelation();await settle(page);
    assert.equal(await editor.getByRole('button',{name:'引用到本层',exact:true}).count(),2);
    assert.ok(await show('林舟').isEnabled()&&await show('顾寒').isEnabled());
    assert.ok(await add.isDisabled());await status.getByText(/0 个节点 · 0 条关系/).waitFor();
  });
  await step('明确略过两人时不能提交空关系，先引用一人会保留另一人的决定',async()=>{
    await skip('林舟').click();await skip('顾寒').click();
    await skip('顾寒').press('Space');assert.equal(await skip('顾寒').getAttribute('aria-pressed'),'false');
    await skip('顾寒').press('Space');
    assert.ok(await add.isDisabled());assert.match(await editor.innerText(),/至少选择一个角色/);
    await show('林舟').press('Enter');await status.getByText(/1 个节点 · 0 条关系/).waitFor();
    assert.match(await assigned('林舟').locator('option:checked').innerText(),/林舟/);
    assert.equal(await assigned('林舟').evaluate(el=>el===document.activeElement),true,'键盘焦点应跟随该角色');
    assert.equal(await skip('顾寒').getAttribute('aria-pressed'),'true');
    assert.ok(await add.isEnabled());
  });
  await step('改为引用另一人，保留单独挑选的对象，提交共享关系',async()=>{
    await nodes.selectOption({label:'雾港来信'});
    await show('顾寒').click();await status.getByText(/2 个节点 · 0 条关系/).waitFor();
    assert.match(await assigned('顾寒').locator('option:checked').innerText(),/顾寒/);
    assert.equal(await nodes.locator('option:checked').innerText(),'雾港来信');
    await nodes.selectOption('');
    assert.ok(await add.isEnabled());await add.click();await status.getByText(/2 个节点 · 1 条关系/).waitFor();
    await button('关闭编辑面板').click();await editor.waitFor({state:'hidden'});await settle(page);
  });
  const person=name=>initial.records.find(r=>r.fields.name===name).id;
  const check=(doc,count,branchNames)=>{
    const c=config(doc),layer=c.layers.find(l=>l.name==='调查线');
    const displays=c.nodeDisplays.filter(d=>d.layerId===layer.id);
    const refs=c.relationDisplays.filter(d=>d.layerId===layer.id);
    assert.deepEqual(doc.records,initial.records);assert.equal(doc.relations.length,1);
    assert.equal(displays.length,count);assert.equal(refs.length,branchNames?1:0);
    if(!branchNames)return;
    const original=c.relationDisplays.find(d=>d.layerId!==layer.id);
    assert.equal(refs[0].relationId,original.relationId);
    assert.deepEqual(refs[0].branches.map(b=>b.participantId).sort(),branchNames.map(person).sort());
    for(const b of refs[0].branches){
      assert.equal(displays.find(d=>d.id===b.nodeDisplayId).entityId,b.participantId);
      assert.equal(b.role,original.branches.find(item=>item.participantId===b.participantId).role);
    }
  };
  let both;
  await step('下载核对同一条关系、角色和本层绑定',async()=>{
    both=await download(ctx,'两人都引用');check(both,2,['林舟','顾寒']);
  });
  await step('撤销关系显示和最后一次引用，各还原一步',async()=>{
    await button('撤销').click();await settle(page);check(await download(ctx,'只留两人'),2);
    await button('撤销').click();await settle(page);check(await download(ctx,'只留林舟'),1);
  });
  await step('只显示林舟，保存并确认没有改变原关系或自动带入顾寒',async()=>{
    await button('编辑图层').click();await status.getByText(/1 个节点 · 0 条关系/).waitFor();
    await chooseRelation();assert.ok(await add.isDisabled());await skip('顾寒').click();await add.click();
    await status.getByText(/1 个节点 · 1 条关系/).waitFor();await button('关闭编辑面板').click();
    const one=await download(ctx,'只显示林舟的关系');check(one,1,['林舟']);assert.deepEqual(one.relations,both.relations);
  });
}
