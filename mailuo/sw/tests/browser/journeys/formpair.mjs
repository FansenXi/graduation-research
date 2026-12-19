import assert from 'node:assert/strict';
import {chooseCommand} from '../authoring/menus.mjs';
import {download,settle} from '../authoring/files.mjs';

// A second meaning may reverse existing roles. Neither the chosen pair nor
// the drawing determines those roles once the author has filled out the form.
export async function run(ctx){
  const {page,step,button,openProject}=ctx;
  await openProject('demo');
  const form=page.getByRole('complementary',{name:'研究编辑器'});
  const add=page.getByRole('dialog',{name:'再加一种关系'});
  const choice=page.getByRole('dialog',{name:'选择关系'});
  const text='把校样交还给老师';
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  const alias=form.getByLabel('简述',{exact:true});
  let baseline;
  await step('从关系菜单新建通信，把上次的发信人和收信人对调',async()=>{
    baseline=await save('添加前');
    await chooseCommand(button,'关系','新建关系');
    await form.getByLabel('选择发信人记录').selectOption({label:'陈冬'});
    await form.getByLabel('选择收信人记录').selectOption({label:'叶宁'});
    await alias.fill(text);
  });
  const submit=async()=>{
    await button('建立关系',form).click();
    await choice.or(add).waitFor();
    assert.equal(await choice.count(),0,'当前图层已引用这条线，不能重复引用');
    await add.waitFor();
    assert.match(await add.innerText(),/共同研究/);
    assert.equal(await add.getByLabel('简述',{exact:true}).inputValue(),text);
    assert.match(await add.getByLabel('角色分配').locator('option:checked').innerText(),/发信人 · 陈冬.*收信人 · 叶宁/);
  };
  await step('直接核对原来的三条关系和刚填写的内容',submit);
  await step('取消后原表单和已填内容仍在',async()=>{
    await button('取消',add).click();await add.waitFor({state:'hidden'});
    await button('移除收信人「叶宁」',form).waitFor();
    assert.equal(await alias.inputValue(),text);
  });
  await step('确认一次后同一条连线保留四条判断，两个图层沿用各自位置',async()=>{
    await submit();await button('确认添加',add).click();await add.waitFor({state:'hidden'});
    await page.getByRole('region',{name:'关系详情'}).waitFor();await settle(page);
    const result=await save('添加后');
    assert.equal(result.relations.length,baseline.relations.length);
    const old=baseline.relations[0],current=result.relations[0];
    assert.equal(current.id,old.id);
    const all=current.mailuoSemantics.items;
    assert.equal(all.length,4);
    for(const item of old.mailuoSemantics.items)assert.deepEqual(all.find(r=>r.id===item.id),item);
    const added=all.find(r=>r.fields.alias===text);assert.ok(added);
    assert.deepEqual(added.roles,{sender:old.roles.recipient,recipient:old.roles.sender});
    const stripped=structuredClone(result.views);
    const config=stripped[0].authoredDisplay;
    assert.equal(config.relationDisplays.length,2);
    for(const display of config.relationDisplays){
      const extra=display.branches.filter(b=>b.semanticId===added.id);
      assert.equal(extra.length,2);
      assert.deepEqual(extra.map(b=>b.role).sort(),['recipient','sender']);
      for(const branch of extra){
        const node=config.nodeDisplays.find(n=>n.id===branch.nodeDisplayId);
        assert.equal(node.layerId,display.layerId);
        assert.deepEqual(added.roles[branch.role],[node.entityId]);
        assert.equal(node.entityId,branch.participantId);
      }
      display.branches=display.branches.filter(b=>b.semanticId!==added.id);
    }
    assert.deepEqual(stripped,baseline.views);
  });
  await step('撤销一次恢复原关系与显示',async()=>{
    await button('撤销').click();await settle(page);
    const after=await save('撤销后');
    assert.deepEqual(after.relations,baseline.relations);
    assert.deepEqual(after.views,baseline.views);
  });
}
