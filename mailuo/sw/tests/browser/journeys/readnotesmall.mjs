import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  const title='1758 年末再次观测到彗星',reader=page.getByRole('region',{name:'记录内容'}),writing=page.getByRole('dialog',{name:'主题写作'});
  await openProject('newton',{read:true});
  await step('选择记录后缩窄窗口',async()=>{
    await button('层级').click();await page.getByLabel('搜索知识对象').fill(title);
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:new RegExp('^'+title)}).first().click();
    await reader.getByRole('heading',{level:2,name:title}).waitFor();
    await page.setViewportSize({width:480,height:800});
    await button('写笔记',reader).waitFor();
  });
  await step('窄屏打开写作',async()=>{
    await button('写笔记',reader).click();
    await writing.getByLabel('主题笔记').fill('窄屏笔记：核对日期。');
    const bounds=await button('保存笔记',writing).boundingBox();
    assert.ok(bounds&&bounds.y>=0&&bounds.y+bounds.height<=800,'窄屏保存按钮应在可见区域内');
  });
  await step('保存并回到记录',async()=>{
    await button('保存笔记',writing).click();await writing.getByText('已存本机',{exact:true}).waitFor();
    await button('关闭',writing).click();await reader.getByText('窄屏笔记：核对日期。',{exact:true}).waitFor();
    assert.ok(await button('继续写作',reader).isVisible());
  });
}
