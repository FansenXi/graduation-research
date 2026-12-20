// Selecting two distinct records should feed the existing comparison command.
import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  const names=['《原理》付印手稿','《原理》1687 初版'];
  const reader=page.getByRole('region',{name:'记录内容'});
  const compare=page.getByRole('region',{name:'关联比较'});
  await openProject('newton',{read:true});
  await step('在阅读画布选中两个不同对象',async()=>{
    await button('搜索').click();
    await page.getByLabel('搜索知识对象').fill('原理');
    const results=page.getByRole('region',{name:'搜索结果'});
    const choices=names.map(name=>results.getByRole('checkbox',{name:new RegExp('^多选 '+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))}).first());
    for(const choice of choices)await choice.check();
    for(const choice of choices)assert.equal(await choice.isChecked(),true,'两个选择应同时保留');
    if(!await reader.isVisible())await button('详情').click();
    await button('比较所选',reader).waitFor();
  });
  await step('比较所选直接展示双方正文',async()=>{
    await button('比较所选',reader).click();await compare.waitFor();
    for(const [name,excerpt] of [[names[0],'汉弗莱誊写'],[names[1],'文森特博士']]){
      const body=compare.getByRole('region',{name:'内容 · '+name});await body.waitFor();
      assert.ok((await body.innerText()).includes(excerpt),`${name}应显示正文`);
    }
    await button('返回记录',compare).click();
    await reader.waitFor();await button('比较所选',reader).waitFor();
  });
}
