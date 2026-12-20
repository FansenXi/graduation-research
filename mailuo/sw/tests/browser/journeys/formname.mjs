import assert from 'node:assert/strict';
import {chooseCommand} from '../authoring/menus.mjs';
import {download,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,step}=ctx;
  const form=page.getByRole('complementary',{name:'研究编辑器'});
  const type=form.getByRole('combobox',{name:'关系类型',exact:true});
  const name=page.getByRole('dialog',{name:'命名连线'});
  const caption=page.locator('[data-relation-caption]:visible');
  const create=async(a,b)=>{
    await form.getByLabel('选择起点记录',{exact:true}).selectOption({label:a});
    await form.getByLabel('选择终点记录',{exact:true}).selectOption({label:b});
    await button('建立关系',form).click();
  };
  await step('从空白图开始，写下三位人物',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const outline=page.getByRole('dialog',{name:'添加大纲'});
    await outline.getByLabel('大纲内容').fill('审稿人\n  译者\n  编辑');
    await button('添加',outline).click();await settle(page);
    await chooseCommand(button,'关系','新建关系');
    await type.waitFor();
  });
  await step('表单直接建立待分类关系，可以马上命名',async()=>{
    await create('编辑','译者');await name.waitFor();
    assert.equal(await name.getByLabel('连线名称').evaluate(e=>document.activeElement===e),true);
    await name.getByLabel('连线名称').fill('委托翻译');
  });
  const label=(ws,r)=>ws.schema.relationTypes.find(t=>t.id===(r.mailuoSemantics?.items[0]?.relationTypeId??r.typeId))?.label;
  let initial;
  await step('保存名称，确认角色方向、图中标题和关系数量',async()=>{
    await button('保存名称',name).click();await name.waitFor({state:'hidden'});await settle(page);
    await caption.filter({hasText:'委托翻译'}).first().waitFor();
    initial=await download(ctx,'命名之后');assert.equal(initial.relations.length,1);
    const [r]=initial.relations;
    assert.equal(label(initial,r),'委托翻译');
    const roles=r.mailuoSemantics?.items[0]?.roles??r.roles;
    const who=id=>initial.records.find(record=>record.id===id).fields.name;
    assert.equal(who(roles.source[0]),'编辑');assert.equal(who(roles.target[0]),'译者');
  });
  await step('再建一条线，暂不命名，保留待分类关系',async()=>{
    await create('译者','审稿人');await name.waitFor();
    await button('暂不命名',name).click();await name.waitFor({state:'hidden'});await settle(page);
    const next=await download(ctx,'暂不命名');assert.equal(next.relations.length,2);
    assert.equal(label(next,next.relations.find(r=>r.id!==initial.relations[0].id)),'待分类关系');
  });
  await step('明确选择委托翻译类型后直接创建，无须重复命名',async()=>{
    await type.selectOption({label:'委托翻译'});await create('编辑','审稿人');
    await page.getByRole('status').filter({hasText:'已建立关系'}).waitFor();
    await settle(page);assert.equal(await name.count(),0);
    const last=await download(ctx,'使用已有名称');
    assert.equal(last.relations.length,3);
    assert.equal(last.relations.filter(r=>label(last,r)==='委托翻译').length,2);
    assert.equal(last.schema.relationTypes.filter(t=>t.label==='委托翻译').length,1);
  });
}
