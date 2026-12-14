import assert from 'node:assert/strict';
import {download} from '../authoring/files.mjs';
import {holdEdit} from './holdedit.mjs';
import {semanticInspector} from './semantic-inspector.mjs';

export async function run(ctx){
  const {page,step,button,openProject}=ctx;
  const {badge,meaning,dialog,expand}=semanticInspector(page,button);
  const edit=dialog('编辑语义'),research=meaning('共同研究'),field=edit.getByLabel('说明');
  const commit=button('保存语义',edit);
  const save=async name=>{const value=await download(ctx,name);await button('关闭项目文件').click();return value;};
  await openProject('demo');
  let before,original,bounds;
  await step('打开两层共享的关系，修改一条语义的说明',async()=>{
    before=await save('语义原稿');await badge(3).click();await expand(research);await button('编辑语义',research).click();
    original=await field.inputValue();await field.click();await page.keyboard.press('End');await page.keyboard.press('A');
    assert.equal(await field.inputValue(),original+'A');
  });
  const action=async()=>{bounds=await commit.boundingBox();await commit.click();};
  const repeat=async()=>{
    assert.deepEqual(await commit.boundingBox(),bounds);
    assert.ok(await commit.evaluate(el=>el===document.activeElement));
    assert.ok(await field.isDisabled()&&await button('取消',edit).isDisabled());
    await page.keyboard.press('Enter');await page.keyboard.press('Space');await page.keyboard.press('Escape');
    assert.ok(await edit.isVisible());assert.equal(await field.inputValue(),original+'A');
  };
  const hold={endpoint:'commit',control:commit,action,repeat};
  const declined=await holdEdit(ctx,{...hold,stepName:'暂扣语义保存，连续回车和退出不能重复提交或丢失内容',fail:'语义未保存，请重试'});
  await step('服务拒绝后保留原草稿和可用的保存按钮',async()=>{
    await edit.getByRole('alert').waitFor();
    assert.equal(await field.inputValue(),original+'A');assert.ok(await field.isEnabled()&&await commit.isEnabled());
  });
  const saved=await holdEdit(ctx,{...hold,stepName:'重试语义编辑，等待真实服务写入'});
  assert.equal(declined.expectedRevision,saved.expectedRevision);assert.notEqual(declined.requestId,saved.requestId);
  await step('下载确认一份更新，撤销后恢复原始项目',async()=>{
    await edit.waitFor({state:'hidden'});await expand(research);await research.getByText(original+'A',{exact:true}).waitFor();
    const after=await save('语义重试后');
    const expected=structuredClone(before);
    const item=expected.relations[0].mailuoSemantics.items.find(i=>i.fields.description===original);
    item.fields.description=original+'A';
    if(after.relations[0].revision!==undefined)expected.relations[0].revision=after.relations[0].revision;
    assert.deepEqual(after,expected);
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.deepEqual(await save('撤销语义重试'),before);
  });
}
