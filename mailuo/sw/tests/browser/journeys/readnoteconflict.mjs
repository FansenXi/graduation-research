import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,openProject}=ctx;
  const title='1758 年末再次观测到彗星',mine='我的笔记：核对观测日期。',other='其他会话的新笔记。';
  const reader=page.getByRole('region',{name:'记录内容'}),writing=page.getByRole('dialog',{name:'主题写作'});
  const body=writing.getByLabel('主题笔记',{exact:true}),receipts=[];
  await openProject('newton',{read:true});
  await step('从阅读打开没有原笔记的记录',async()=>{
    await button('层级').click();await page.getByLabel('搜索知识对象').fill(title);
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:new RegExp('^'+title)}).first().click();
    await reader.getByRole('heading',{level:2,name:title}).waitFor();
    await button('写笔记',reader).click();assert.equal(await body.inputValue(),'');await body.fill(mine);
  });
  await step('其他写入抢先提交，原草稿不能覆盖',async()=>{
    await page.route('**/commit',async route=>{
      const first=await route.fetch();receipts.push((await first.json()).receipt);
      const action=route.request().postDataJSON();action.requestId=randomUUID();action.expectedRevision=receipts[0].committedRevision;
      const op=action.action.operations[0];op.expectedRevision++;op.value.revision++;op.value.mailuoNote=other;
      const second=await route.fetch({postData:action});assert.equal(second.ok(),true);
      await route.abort('failed');
    },{times:1});
    await button('保存笔记',writing).click();await button('重试并核对保存',writing).waitFor();
    assert.equal(await body.inputValue(),mine);assert.equal(await body.isEditable(),false);
    await button('重试并核对保存',writing).click();
    await button('重试并核对保存',writing).waitFor({state:'hidden'});
    await writing.getByRole('alert').filter({hasText:'项目已变化'}).waitFor();
    assert.equal(await body.inputValue(),mine);assert.equal(await button('保存笔记',writing).isDisabled(),true);
  });
  await step('放弃旧草稿，核对其他会话的新笔记',async()=>{
    await button('关闭',writing).click();await button('放弃修改',writing).click();
    const saved=await download(ctx,'冲突后');
    assert.equal(saved.records.find(item=>item.fields.name===title).mailuoNote,other);
  });
}
