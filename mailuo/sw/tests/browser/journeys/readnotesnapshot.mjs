import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  await openProject('newton');
  const menu=page.getByRole('region',{name:'版本快照'});
  await step('创建并预览命名快照',async()=>{
    await chooseCommand(button,'项目文件','版本快照');
    await menu.getByLabel('快照名称').fill('阅读前');
    await button('保存命名快照',menu).click();
    await menu.getByText('已保存「阅读前」到本次会话').waitFor();
    await menu.getByRole('button',{name:/^预览快照 阅读前/}).click();
    await menu.getByRole('heading',{name:'快照预览（只读）'}).waitFor();
    const snapshot=menu.getByRole('region',{name:'快照内容'});
    assert.equal(await button('写笔记',snapshot).count(),0);
    assert.equal(await button('继续写作',snapshot).count(),0);
  });
}
