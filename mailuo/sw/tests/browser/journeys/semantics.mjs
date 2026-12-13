import assert from 'node:assert/strict';
import {join} from 'node:path';

export async function run({page,step,button,openProject,dir,width}) {
  const badge=count=>page.getByRole('button',{name:new RegExp('查看 '+count+' 条语义')});
  const panel=page.getByRole('region',{name:'关系详情'});
  const meaning=name=>panel.locator('details').filter({has:page.locator('summary',{hasText:name})});
  const teaching=meaning('师生');
  const dialog=name=>page.getByRole('dialog',{name,exact:true});
  const edit=dialog('编辑语义');
  const revised='共同研读天文书信';
  const copy=join(dir,'语义编辑副本-'+width+'.mlproj');
  async function expand(item) {
    if(!await button('编辑语义',item).isVisible())await item.locator('summary').click();
    await button('编辑语义',item).waitFor();
  }
  async function checkTeaching(alias,teacher,student) {
    await expand(teaching);
    const text=await teaching.innerText();
    for(const label of [alias,'来往书信汇编'])assert.ok(text.includes(label),label+' 没有显示');
    assert.match(text,new RegExp('老师\\s*'+teacher));
    assert.match(text,new RegExp('学生\\s*'+student));
  }
  await openProject('demo');
  await step('悬停画布上的语义数量，核对三种关系',async()=>{
    await badge(3).hover();
    await page.getByRole('tooltip').filter({hasText:/通信.*师生.*共同研究/}).waitFor();
  });
  await step('点击数量并展开师生，查看角色及来源',async()=>{
    await badge(3).click();
    await checkTeaching('讲授天文学','陈冬','叶宁');
  });
  await step('关闭详情，用鼠标点选数量左边的线段',async()=>{
    await button('关闭关系详情',panel).click();
    await panel.waitFor({state:'hidden'});
    // The demo places both endpoints on the same horizontal line.
    const box=await badge(3).boundingBox();
    assert.ok(box,'当前层的语义数量未显示');
    await page.mouse.click(box.x-17,box.y+box.height/2);
    await panel.waitFor();
    await teaching.locator('summary').waitFor();
    assert.equal(await panel.locator('summary').filter({hasText:'师生'}).count(),1);
  });
  await step('尝试编辑并取消，检查放弃提示',async()=>{
    await expand(teaching);
    await button('编辑语义',teaching).click();
    await edit.getByLabel('简述').fill('待放弃的草稿');
    await button('取消',edit).click();
    await button('放弃更改',edit).waitFor();
  });
  await step('放弃草稿，确认旧内容和角色仍在',async()=>{
    await button('放弃更改',edit).click();
    await edit.waitFor({state:'hidden'});
    await checkTeaching('讲授天文学','陈冬','叶宁');
    assert.ok(!(await panel.innerText()).includes('待放弃的草稿'));
  });
  await step('交换老师和学生，修改师生简述',async()=>{
    await button('编辑语义',teaching).click();
    await edit.getByLabel('角色分配').selectOption({label:'老师 · 叶宁　/　学生 · 陈冬'});
    await edit.getByLabel('简述').fill(revised);
  });
  await step('保存并核对新角色、简述、来源及语义数量',async()=>{
    await button('保存语义',edit).click();
    await edit.waitFor({state:'hidden'});
    await checkTeaching(revised,'叶宁','陈冬');
    await badge(3).waitFor();
  });
  await step('打开移除确认，核对影响范围',async()=>{
    await button('移除语义',teaching).click();
    await dialog('移除语义').getByText(/所有引用这条关系的图层/).waitFor();
  });
  await step('仅移除师生，保留通信和共同研究',async()=>{
    await button('确认移除',dialog('移除语义')).click();
    await badge(2).waitFor();
    await teaching.waitFor({state:'hidden'});
    await meaning('通信').locator('summary').waitFor();
    await meaning('共同研究').locator('summary').waitFor();
  });
  await step('一次撤销移除，核对交换后的角色',async()=>{
    await button('撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    await badge(3).waitFor();
    await checkTeaching(revised,'叶宁','陈冬');
  });
  await step('通过项目文件菜单下载修改后的项目副本',async()=>{
    await button('项目文件').click();
    const downloading=page.waitForEvent('download');
    await button('下载项目副本').click();
    await (await downloading).saveAs(copy);
  });
  await step('选择打开项目，核对未保存的修改提示',async()=>{
    await button('打开项目').click();
    await dialog('未保存的修改').waitFor();
  });
  await step('切换并通过文件选择器打开刚下载的项目',async()=>{
    const picking=page.waitForEvent('filechooser');
    await button('切换并打开',dialog('未保存的修改')).click();
    await (await picking).setFiles(copy);
    await dialog('未保存的修改').waitFor({state:'hidden'});
    await badge(3).waitFor();
    if(await button('关闭项目文件').isVisible())await button('关闭项目文件').click();
  });
  await step('重开后重新选择关系，核对角色、简述和来源',async()=>{
    assert.equal(await page.getByRole('status').filter({hasText:'已撤销'}).isVisible(),false,'上一个项目的成功提示仍在显示');
    assert.equal(await panel.isVisible(),false,'重开后仍显示上个项目的选中关系');
    await badge(3).click();
    await checkTeaching(revised,'叶宁','陈冬');
  });
  await step('移除最早的通信语义，核对剩余两种语义',async()=>{
    const communication=meaning('通信');
    await expand(communication);
    await button('移除语义',communication).click();
    await button('确认移除',dialog('移除语义')).click();
    await badge(2).waitFor();
    await communication.waitFor({state:'hidden'});
    await checkTeaching(revised,'叶宁','陈冬');
  });
  await step('隐藏选中关系所在图层，检查详情是否仍指向已隐藏分支',async()=>{
    await button('隐藏「通信」').click();
    await button('显示「通信」').waitFor();
    await panel.waitFor({state:'hidden',timeout:3000});
  });
  await step('切换人物图层，再次查看相同关系与角色',async()=>{
    await button('选择「人物」').click();
    await badge(2).click();
    await checkTeaching(revised,'叶宁','陈冬');
  });
}
