import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';

export async function run({page,openProject,step,button}){
  const record='《原理》1687 初版',book='《原理》从手稿到初版',network='从观测到出版';
  const reader=page.getByRole('region',{name:'记录内容'});
  const choices=reader.getByRole('group',{name:'其他视图中的同一记录'});
  const location=(view,layer)=>button('在「'+view+'」中查看 · '+layer,choices);
  const manuscript=location(book,'皇家学会决定印刷');
  await openProject('newton',{read:true});
  await step('从阅读工具栏找初版，直接看到成书和协作两种读法',async()=>{
    await button('搜索').click();
    await page.getByLabel('搜索知识对象').fill(record);
    const first=page.getByRole('region',{name:'搜索结果'}).getByRole('button').first();
    assert.ok((await first.innerText()).startsWith(record));
    await first.click();
    await reader.getByRole('heading',{name:record,exact:true}).waitFor();
    await settle(page);
    await manuscript.waitFor();
    assert.ok((await manuscript.innerText()).startsWith('皇家学会决定印刷'),'入口应先标出实际会到达的图层');
    assert.equal(await manuscript.locator('small').textContent(),book);
    assert.ok(await location(network,'《原理》：写作与付印').isVisible());
    assert.equal(await choices.getByRole('button').count(),2);
  });
  await step('核对从呈交到校改的经过和两封信的出处',async()=>{
    const expand=reader.getByRole('button',{name:/展开说明/});
    if(await expand.isVisible())await expand.click();
    assert.match(await reader.locator('.record-identity').innerText(),/1686 年 4 月 28 日.*文森特.*呈交.*5 月 22 日.*哈雷.*印刷.*10 月 18 日.*牛顿.*第 63 图.*1687 年.*印本.*MS\/69.*手稿/s);
    const halley=reader.getByRole('link',{name:/哈雷致牛顿，1686 年 5 月 22 日/});
    const newton=reader.getByRole('link',{name:/牛顿致哈雷.*1686年10月18日/});
    assert.equal(await halley.getAttribute('href'),'https://rcin.org.pl/Content/235304/6087.pdf#page=168');
    assert.equal(await newton.getAttribute('href'),'https://www.newtonproject.ox.ac.uk/view/texts/normalized/NATP00328');
    await halley.scrollIntoViewIfNeeded();
  });
  await step('展开后仍能找到同一读法中的另一处显示',async()=>{
    const more=choices.locator('summary');await more.click();
    await location(network,'开卷导览').waitFor();
    await more.click();
    assert.equal(await choices.getByRole('button').count(),2);
  });
  await step('从成书读法打开皇家学会决定印刷，核对初版和来路',async()=>{
    await manuscript.click();
    const view=page.getByRole('combobox',{name:'当前视图'});
    await page.locator('.canvas-status-layer strong').filter({hasText:'皇家学会决定印刷'}).waitFor();
    await settle(page);
    assert.equal(await view.getAttribute('title'),book);
    await reader.getByRole('heading',{name:record,exact:true}).waitFor();
    await checkLayer();
  });
  async function checkLayer(){
    const observed=await page.evaluate(()=>({
      marks:window.__spatialDebug.diagnose().nodes.filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>n.entityId).sort(),
      titles:Array.from(document.querySelectorAll('.spatial-label[data-visible="true"]')).map(el=>el.innerText),
    }));
    assert.deepEqual(observed.marks,['r:decision1686','r:ms69','r:principia','r:royalsociety']);
    for(const name of ['1686 年呈交与印刷决定','伦敦皇家学会',record,'《原理》付印手稿'])
      assert.ok(observed.titles.some(title=>title.includes(name)),name+' 在目标图层中没有可读标题');
    assert.equal(await button('聚焦').getAttribute('aria-pressed'),'false');
    assert.equal(await button('全图').getAttribute('aria-pressed'),'false');
  }
  await step('单击印刷决定，核读正文，返回时仍在命名的图层',async()=>{
    const mark=page.locator('.spatial-label[data-visible="true"]').filter({hasText:'1686 年呈交与印刷决定'});
    const rect=await mark.boundingBox();
    await page.mouse.click(rect.x+rect.width*.6,rect.y+rect.height/2);await page.mouse.move(8,120);
    await reader.getByRole('heading',{name:'1686 年呈交与印刷决定',exact:true}).waitFor();await settle(page);
    assert.match(await reader.innerText(),/文森特/);
    await button('返回上一视点').click();await reader.getByRole('heading',{name:record,exact:true}).waitFor();await settle(page);
    await checkLayer();
  });
  await step('沿来路返回原读法',async()=>{
    const view=page.getByRole('combobox',{name:'当前视图'});
    await button('返回上一视点').or(button('沿来路返回')).first().click();
    await page.locator('.canvas-status-layer strong').filter({hasText:'著作、书信与手稿'}).waitFor();
    await manuscript.waitFor();
    assert.equal(await view.getAttribute('title'),'三项发现 · 分类阅读');
  });
}
