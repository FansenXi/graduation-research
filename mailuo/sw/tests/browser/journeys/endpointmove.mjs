// Check a blocked single endpoint via the canvas shortcut and the layer editor.
import assert from 'node:assert/strict';
export async function run({page,button,openProject,step}){
  await openProject('demo');
  const paste=page.getByRole('complementary',{name:'剪切并粘贴节点'});
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const reason=/其他端点和连线仍在「通信」层/;
  await step('点通信层叶宁，按 Ctrl+X，再按 Ctrl+V',async()=>{
    const box=await page.locator('.spatial-label:visible').filter({hasText:'叶宁'}).first().boundingBox();
    const count=await page.getByRole('button',{name:/查看 3 条语义/}).boundingBox();
    await page.mouse.click(box.x+box.width/2,count.y+count.height/2);
    await button('剪切此显示').waitFor();
    await page.keyboard.press('Control+x');
    await button('粘贴已剪切节点').waitFor();
    await page.keyboard.press('Control+v');
    await paste.waitFor();
  });
  await step('预览单个端点移动，核对连线所属层',async()=>{
    await paste.getByLabel('目标图层').selectOption({label:'人物'});
    await button('预览粘贴',paste).click();
    await paste.getByRole('alert').filter({hasText:reason}).waitFor();
    assert.ok(await button('确认粘贴',paste).isDisabled());
  });
  await step('取消剪切，从图层编辑器打开同一节点',async()=>{
    await button('取消',paste).click();
    await button('取消剪切').click();
    await button('编辑图层').click();
    await editor.getByLabel('当前节点显示').selectOption({label:'叶宁'});
    await editor.getByLabel('目标图层').selectOption({label:'人物'});
  });
  await step('在图层编辑器预览同一操作，核对冲突原因一致',async()=>{
    await button('预览移动',editor).click();
    const alert=editor.getByRole('alert').filter({hasText:reason});
    await alert.hover();
    assert.ok(await button('确认移动',editor).isDisabled());
    const text=await editor.getByRole('region',{name:'移动影响预览'}).innerText();
    assert.doesNotMatch(text,/跨层关系会保留|pupil|起点/);
    for(const role of ['发信人','学生','提议人'])assert.ok(text.includes(role),'漏掉了叶宁的角色 '+role);
  });
}
