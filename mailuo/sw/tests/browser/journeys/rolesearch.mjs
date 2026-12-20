import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';

export async function run({page,button,step,openProject}){
  await openProject('newton');
  const form=page.getByRole('complementary',{name:'研究编辑器'});
  const author=form.getByRole('region',{name:'作者参与者'});
  await step('在牛顿项目打开关系表单，选择《原理》的三个角色',async()=>{
    await chooseCommand(button,'关系','新建关系');
    await form.getByRole('combobox',{name:'关系类型',exact:true}).selectOption({label:'《原理》的写作与付印'});
    await author.waitFor();
    assert.equal(await form.locator('.relation-role').count(),3);
  });
  await step('搜索唯一命中的作者，按回车选取',async()=>{
    const search=author.getByRole('searchbox',{name:'搜索选择作者记录'});
    await search.fill('艾萨克·牛顿');
    await search.press('Enter');
    await button('移除作者「艾萨克·牛顿」',author).waitFor();
    assert.equal(await author.getByRole('status').innerText(),'已选 1 / 1');
    assert.equal(await author.getByRole('combobox').locator('option:checked').innerText(),'艾萨克·牛顿');
    assert.equal(await search.inputValue(),'');
    assert.ok(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  });
}
