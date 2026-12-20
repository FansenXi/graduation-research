import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function run({page,step,button,openProject,dir}){
  const panel=page.getByRole('region',{name:'选中节点操作'});
  const person='埃德蒙·哈雷';
  const content='这段文字只供编辑器布局测试。\n'.repeat(14)+'全文末行。';
  await openProject('newton');
  await step('搜索哈雷，进入记录编辑',async()=>{
    await page.getByLabel('搜索知识对象').fill('哈雷');
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/^埃德蒙·哈雷/}).first().click();
    await panel.getByRole('heading',{name:person}).waitFor();
    await page.waitForTimeout(1000);
    await button('编辑记录',panel).click();
  });
  await step('在隔离副本中填入十五行说明',async()=>{
    const description=page.locator('textarea#field-description');
    await description.click();
    await description.fill(content);
    await page.keyboard.press('Tab');
    await page.getByRole('button',{name:'撤销',exact:true,disabled:false}).waitFor();
  });
  const target=button('前往 著作、书信与手稿 · 《原理》1687 初版',panel);
  const text=panel.getByText(/全文末行/).last();
  const position=async item=>(await item.boundingBox()).y;
  let start;
  await step('退出编辑，检查前四行和第一个去向同时可见',async()=>{
    await button('关闭编辑面板').click();
    await text.waitFor();
    await target.waitFor();
    start=await position(target);
    const lines=await text.evaluate(el=>el.parentElement.getBoundingClientRect().height/parseFloat(getComputedStyle(el).lineHeight));
    const point=await target.evaluate(el=>{
      const box=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    });
    await writeFile(join(dir,'reader.json'),JSON.stringify({firstDestinationY:start,lines,hit:point}));
    assert.ok(start<340,'首个去向离开阅读区域');
    assert.ok(point&&Math.abs(lines-4)<.1,'四行说明与可点击的首个去向应同时可见');
    await button('展开说明',panel).waitFor();
  });
  await step('展开完整正文，检查去向跟在正文之后',async()=>{
    await button('展开说明',panel).click();
    await button('收起说明',panel).waitFor();
    assert.ok((await position(target))>start+100);
  });
  await step('收起正文，通过键盘进入《原理》初版',async()=>{
    await button('收起说明',panel).click();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await panel.getByRole('heading',{name:'《原理》1687 初版',exact:true}).waitFor();
    await page.waitForTimeout(1000);
  });
  await step('返回哈雷，长文恢复折叠并保留来源',async()=>{
    await button('返回上一视点').click();
    await button('展开说明',panel).waitFor();
    assert.equal(await panel.getByRole('link').count(),2);
  });
}
