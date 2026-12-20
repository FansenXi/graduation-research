// A relation caption is a single object-switch command from record editing.
import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';

export async function run({page,step,button,openProject}){
  await openProject('demo');
  const selected=page.getByRole('region',{name:'选中节点操作'});
  const details=page.getByRole('region',{name:'关系详情'});
  const captions=page.locator('button[data-relation-caption]:visible');
  const labels=page.locator('main .spatial-label[data-kind="record"]:visible');
  const form=page.getByRole('complementary',{name:'研究编辑器'});
  const warning=page.getByRole('dialog',{name:'未应用的编辑'});
  const draft='尚未添加的文献标题';
  const input=page.getByRole('textbox',{name:/^为.*新建文献标题$/});
  let recordName,relationName;
  async function editFirstRecord(){
    const box=await labels.first().boundingBox();assert.ok(box,'案例需要可见记录');
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await button('编辑记录',selected).click();
    await button('关闭编辑面板').waitFor();
  }
  await step('选择案例中的记录并进入编辑',async()=>{
    await settle(page);
    await editFirstRecord();
    recordName=await form.locator('#field-name').inputValue();
    await captions.first().waitFor();
  });
  await step('直接点击关系名称，一次打开对应详情',async()=>{
    const caption=captions.first();const name=(await caption.innerText()).trim();
    assert.ok(name,'案例需要有可见的关系名称');relationName=name;
    await caption.click();await details.waitFor();
    const body=await details.innerText();
    for(const judgment of name.split(" · "))assert.ok(body.includes(judgment),`详情应属于「${name}」`);
    assert.equal(await button('关闭编辑面板').isVisible(),false);
  });
  await step('重新编辑原记录，输入尚未添加的文献标题',async()=>{
    await button('关闭关系详情').click();await editFirstRecord();
    assert.equal(await form.locator('#field-name').inputValue(),recordName);
    await button('关联文献',form).first().click();
    await input.fill(draft);
    assert.equal(await input.inputValue(),draft);
  });
  await step('点击关系并取消切换，保留原记录和草稿',async()=>{
    await captions.first().click();await warning.waitFor();
    await button('继续编辑',warning).click();await warning.waitFor({state:'hidden'});
    assert.equal(await details.isVisible(),false);
    assert.equal(await form.locator('#field-name').inputValue(),recordName);
    assert.equal(await input.inputValue(),draft);
  });
  await step('再次点击关系并确认放弃，一次进入对应详情',async()=>{
    await captions.first().click();await warning.waitFor();
    assert.equal(await input.inputValue(),draft);
    await button('放弃并切换',warning).click();await details.waitFor();
    const body=await details.innerText();
    for(const judgment of relationName.split(' · '))assert.ok(body.includes(judgment),`详情应属于「${relationName}」`);
    assert.equal(await form.isVisible(),false);
  });
}
