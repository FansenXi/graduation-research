import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  const panel=page.getByRole('region',{name:'选中节点操作'});
  const reading=page.getByRole('region',{name:'记录内容'});
  const routes=panel.getByRole('group',{name:'层间导航'});
  const heading=name=>panel.getByRole('heading',{name,exact:true});
  const person='埃德蒙·哈雷',book='《原理》1687 初版';
  const first=button('前往 著作、书信与手稿 · '+book,routes);
  const issues=[];
  const check=async()=>{
    await heading(person).waitFor();
    await first.waitFor();
    const fromTop=async item=>(await item.boundingBox()).y-(await heading(person).boundingBox()).y;
    const date=await fromTop(reading.getByText('1656–1742',{exact:true}));
    const intro=await fromTop(reading.getByText(/天文学家；推动/));
    const links=await fromTop(first);
    console.log('日期、正文与首个去向离标题的距离',date,intro,links);
    if(!(date>0&&date<intro&&intro<links&&links<240))issues.push('日期、正文、去向的阅读顺序或可见范围异常');
    assert.equal(await routes.getByRole('button',{name:/^前往 /}).count(),9);
    assert.equal(await button('查看关联',routes).count(),9);
    const toward=layer=>routes.getByRole('group',{name:layer,exact:true}).getByRole('button',{name:/^前往 /}).count();
    assert.equal(await toward('著作、书信与手稿'),4);
    assert.equal(await toward('科学发现')+await toward('小事件'),5);
    assert.doesNotMatch(await routes.innerText(),/[↑↓]/);
    for(const layer of ['著作、书信与手稿','科学发现','小事件']){
      if((await routes.innerText()).split(layer).length!==2)issues.push('图层重复出现或缺少 '+layer);
    }
    assert.equal(await reading.getByRole('link').count(),2);
    assert.match(await reading.innerText(),/依据字段：说明 · 记录来源/);
  };
  await openProject('newton');
  await step('搜索并选中埃德蒙·哈雷，查看身份、时间、正文、去向与来源',async()=>{
    const search=page.getByLabel('搜索知识对象');
    await search.click();
    await search.fill('哈雷');
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/^埃德蒙·哈雷/}).first().click();
    await page.waitForTimeout(1100);
    await check();
  });
  await step('通过记录面板打开编辑器，核对对象名称',async()=>{
    await button('编辑记录',panel).click();
    assert.equal(await page.locator('#field-name').inputValue(),person);
  });
  await step('关闭编辑器并沿著作图层前往《原理》初版',async()=>{
    await button('关闭编辑面板').click();
    await first.click();
    await heading(book).waitFor();
    await page.waitForTimeout(1300);
    await button('返回上一视点').waitFor();
  });
  await step('返回哈雷，检查跨层阅读仍保留原有内容',async()=>{
    await button('返回上一视点').click();
    await page.waitForTimeout(1200);
    await check();
  });
  await step('切换到预览，核对人物内容和去向，确认没有写入操作',async()=>{
    await button('预览').click();
    await button('返回编辑').waitFor();
    await page.waitForTimeout(1100);
    await check();
    assert.equal(await button('编辑记录',panel).count(),0);
  });
  await step('点选上层小事件中的彗星预言并核对返回入口',async()=>{
    await button('前往 小事件 · 1705 年预言彗星回归',routes).click();
    await heading('1705 年预言彗星回归').waitFor();
    await page.waitForTimeout(1200);
    assert.ok(await button('沿来路返回').isEnabled());
  });
  assert.deepEqual(issues,[]);
}
