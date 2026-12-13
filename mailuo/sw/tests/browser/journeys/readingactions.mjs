import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  await openProject('newton');
  const main=page.getByRole('main');
  const heading=name=>page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name,exact:true});
  const gravity='用引力解释天体运动',event='1686 年呈交与印刷决定',hooke='罗伯特·胡克';
  const paste=button('粘贴已剪切节点');
  const details=page.getByRole('region',{name:'关系详情'});
  const count=n=>main.getByText(n+' 个可见节点',{exact:true}).waitFor({timeout:25000});
  const title=async name=>main.getByText(name,{exact:true}).filter({visible:true}).first().boundingBox();
  async function clickTitle(name){
    const box=await title(name);assert.ok(box);
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.move(8,100);
  }
  const problems=[];
  await step('在编辑画布点引力，标记剪切',async()=>{
    await count(3);await clickTitle(gravity);await heading(gravity).waitFor();
    await page.keyboard.press('Control+x');await paste.waitFor();
  });
  await step('带着剪切标记进入全图，检查粘贴入口',async()=>{
    await button('全图').click();await count(52);await page.waitForTimeout(950);
    if(await paste.isVisible()&&await paste.isEnabled())problems.push('只读全图仍允许粘贴');
  });
  await step('返回编辑，取消仍保留的剪切，并显示人物层',async()=>{
    await button('返回编辑').click();await count(3);await paste.waitFor();
    await button('取消剪切').click();await paste.waitFor({state:'hidden'});
    await button('显示「人物」').click();await count(21);
  });
  await step('进入聚焦，确认引力的直接去向',async()=>{
    await button('预览').click();
    await button('聚焦').click();await count(10);await heading(gravity).waitFor();
    await page.waitForTimeout(1450);
  });
  await step('点引力与彗星预言之间的实线，打开关系',async()=>{
    const source=await title(gravity),target=await title('预言彗星再次回归');
    await page.mouse.click((source.x+source.width/2+target.x+target.width/2)/2,source.y+source.height+16);
    await details.waitFor();
  });
  await step('不关闭关系，直接点画布上的印刷决定',async()=>{
    await clickTitle(event);await page.waitForTimeout(1450);
    if(await details.isVisible()||!await heading(event).isVisible())problems.push('关系详情挡住跨层点击');
  });
  await step('搜索已显示人物层中不在当前邻域的胡克',async()=>{
    const input=page.getByLabel('搜索知识对象');
    await input.click();await input.fill(hooke);
    const results=page.getByRole('region',{name:'搜索结果'});
    const choice=results.getByRole('button',{name:new RegExp('^'+hooke)}).first();
    await choice.waitFor();
    if(await choice.isDisabled())problems.push('聚焦禁用了视野外的搜索结果');
  });
  await step('核对只读和跳转行为，点胡克并切回全图',async()=>{
    assert.deepEqual(problems,[]);
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:new RegExp('^'+hooke)}).first().click();
    await heading(hooke).waitFor();await page.waitForTimeout(1000);
    assert.ok(await title(hooke));
    await button('全图').click();await count(52);await page.waitForTimeout(1200);
    await heading(hooke).waitFor();assert.ok(await title(hooke));
  });
  await step('返回编辑，核对原选择和图层，撤销显示人物',async()=>{
    await button('返回编辑').click();await count(21);await heading(gravity).waitFor();
    await button('撤销').click();await count(3);await page.waitForTimeout(1000);
  });
}
