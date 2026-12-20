import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';

export async function run({page,step,button,openProject}){
  const view=page.getByRole('combobox',{name:'当前视图'});
  const input=page.getByLabel('搜索知识对象');
  const matches=page.getByRole('list',{name:'可见关系与分支'});
  const reader=page.getByRole('region',{name:'记录内容'}),line=page.getByRole('region',{name:'关系详情'});
  const reply='答复入射角异议',followup='承认误读并保留疑问';
  const choose=async title=>{
    const label=page.locator('.spatial-label[data-visible=true]').filter({hasText:title}).first();
    const rect=await label.boundingBox({timeout:4200});
    await page.mouse.click(rect.x+rect.width/2,rect.y+rect.height/2);
    await settle(page);
  };
  await openProject('newton',{read:true});
  const id=new URL(page.url()).searchParams.get('project-session'),start=await view.inputValue();
  await step('从观测到出版，打开光学通信，读帕尔迪斯第二封信',async()=>{
    await view.click();await page.keyboard.press('End');await page.keyboard.press('Enter');await settle(page);
    if(await button('层级').getAttribute('aria-expanded')!=='true')await button('层级').click();
    await button('查看「光学通信」图层').click();await settle(page);
    await choose('帕尔迪斯第二封信');
    if(await button('详情').getAttribute('aria-expanded')!=='true')await button('读正文').click();
    await reader.getByRole('heading',{name:'帕尔迪斯第二封信',exact:true}).waitFor();
  });
  const next=await view.inputValue();
  assert.notEqual(start,next);
  const compare=page.getByRole('region',{name:'关联比较'});
  await step('比较第二封信和答复信，保留记录字段名，只给有内容的关联提供展开入口',async()=>{
    await button('比较').click();
    await compare.getByRole('searchbox',{name:'对比对象'}).fill('牛顿答帕尔迪斯');
    await compare.locator('.ob-choices button').filter({hasText:'牛顿答帕尔迪斯'}).first().click();await settle(page);
    assert.equal(await compare.locator('.ob-record-body h4').filter({hasText:'说明'}).count(),2);
    assert.equal(await compare.locator('summary strong').filter({hasText:/^0$/}).count(),0);
    assert.match(await compare.innerText(),/共同关联\s*1/);
  });
  await step('回到图层搜索帕尔迪斯，同一条四方关系只占一个结果',async()=>{
    await button('返回记录').click();await settle(page);
    if(!await input.isVisible())await button('搜索').click();
    await input.fill('帕尔迪斯');await settle(page);
    await matches.getByRole('button').first().scrollIntoViewIfNeeded();
    const rows=await matches.getByRole('button').allTextContents();
    assert.equal(rows.length,2,JSON.stringify(rows));
    assert.equal(rows.filter(row=>row.includes(reply)).length,1);
    assert.equal(rows.filter(row=>row.includes(followup)).length,1);
  });
  await step('从角色名检索同一条线，打开后核对四个角色和来源',async()=>{
    await input.fill('异议提出者');await settle(page);
    await matches.getByRole('button').filter({hasText:reply}).click();
    const text=await line.innerText();
    for(const role of ['写信人','收信人','异议提出者','答复信'])assert.ok(text.includes(role),role);
    assert.match(text,/来源/);
  });
  const topics=page.getByRole('tab',{name:'专题',exact:true});
  await step('选择第二封信相关的判断，切至专题，保留阅读位置',async()=>{
    await button('关闭关系详情').click();
    await input.fill('帕尔迪斯');await settle(page);
    await matches.getByRole('button').filter({hasText:followup}).click();await topics.click();
    assert.match(await line.innerText(),/承认误读并保留疑问/);
  });
  async function resume(){
    await button('返回工作区首页').click();
    const leave=button('返回首页');
    await leave.or(button('新建项目')).first().waitFor();if(await leave.isVisible())await leave.click();
    await page.locator('.project-row__open[href*="'+id+'"]').click();
    await page.locator('canvas:visible').first().waitFor();await settle(page);
  }
  await step('从最近项目续读同一条关系和专题栏',async()=>{
    await resume();await line.waitFor({timeout:5000});
    assert.match(await line.innerText(),/承认误读并保留疑问/);
    assert.equal(await topics.getAttribute('aria-selected'),'true');
  });
  await step('主动关闭关系，再次续读只恢复原记录',async()=>{
    await button('关闭关系详情').click();await resume();
    await reader.getByRole('heading',{name:'帕尔迪斯第二封信',exact:true}).waitFor();
    assert.equal(await line.count(),0);
  });
  const back=button('返回上一视点');
  await step('返回未选中记录的原图总览，不替读者指定记录',async()=>{
    await page.getByText('来路 2',{exact:true}).waitFor({timeout:3800});
    await back.click();await settle(page);
    assert.equal(await view.inputValue(),next);
    assert.equal(await reader.isVisible(),false);
  });
  await step('从总览续读，再沿来路返回最初的视图',async()=>{
    await resume();
    assert.equal(await view.inputValue(),next);assert.equal(await reader.isVisible(),false);
    await button('沿来路返回').click({timeout:4000});await settle(page);
    assert.equal(await view.inputValue(),start);
  });
}
