import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  await openProject('newton');
  const layers=page.getByRole('group',{name:'当前视图图层'});
  const search=page.getByLabel('搜索知识对象');
  const person=page.getByRole('heading',{name:'埃德蒙·哈雷',exact:true});
  const row=name=>layers.getByRole('listitem').filter({has:button('选择「'+name+'」')});
  const people=row('人物');
  const hidden=button('显示「人物」',layers);
  const keep=button('保留显示「人物」',layers);
  const exit=button('退出临时显示「人物」',layers);
  const undo=button('撤销');
  const originalUndo=await undo.isEnabled();
  const discoveryHud=page.getByLabel('当前图层',{exact:true}).getByText('科学发现',{exact:true});
  const names=['科学发现','小事件','人物','著作、书信与手稿'];
  const totals=[3,11,18,20];
  async function checkPreview(scope,shown){
    await page.getByRole('button',{name:scope,exact:true,pressed:true}).waitFor();
    const count=shown.reduce((a,b)=>a+b,0);
    await page.getByRole('main').getByText(count+' 个可见节点',{exact:true}).waitFor({timeout:25000});
    for(const [index,name] of names.entries()){
      await button('展开「'+name+'」的内容',layers).waitFor();
      const layer=button('查看「'+name+'」图层',layers);
      const expected=shown[index]===totals[index]?String(totals[index]):shown[index]+'/'+totals[index];
      await layer.getByText(expected,{exact:true}).waitFor();
      await layer.locator('svg').waitFor();
      const clipped=await layer.getByText(name,{exact:true}).evaluate(el=>el.scrollWidth>el.clientWidth+1);
      assert.ok(!clipped,'预览截断了图层名「'+name+'」');
    }
    assert.equal(await layers.getByRole('button',{name:/^(保留显示|退出临时显示|隐藏「|显示「|选择「)|更多操作/}).count(),0);
    assert.equal(await page.getByRole('button',{name:/^(新建图层|编辑图层)$/}).count(),0);
    assert.equal(await layers.getByText('预览显示',{exact:true}).count(),0);
    await page.waitForTimeout(1000);
  }
  async function checkTemporary(){
    await people.getByText('临时显示',{exact:true}).waitFor();
    assert.ok(await keep.isEnabled()&&await exit.isEnabled());
    assert.equal(await hidden.count(),0);
    const [label,actions]=await Promise.all([people.getByText('人物',{exact:true}).boundingBox(),keep.boundingBox()]);
    assert.ok(label.width>=23&&label.y+label.height<=actions.y,'操作与层名分行显示');
    await person.waitFor();
  }
  async function locate(){
    await step('在图层栏搜索哈雷',async()=>{
      await hidden.waitFor();
      await search.click();
      await search.fill('哈雷');
    });
    await step('点选搜索结果埃德蒙·哈雷',async()=>{
      const results=page.getByRole('region',{name:'搜索结果'});
      await results.getByRole('button',{name:/^埃德蒙·哈雷/}).first().click();
      await person.waitFor();
    });
    await step('查看人物层的临时状态和可用操作',async()=>{
      await page.getByRole('tab',{name:'图层',exact:true}).click();
      await checkTemporary();
    });
  }
  await locate();
  await step('前往小事件层的彗星预言',async()=>{
    await page.getByRole('button',{name:/^前往 小事件 · 1705 年预言彗星回归/}).click();
    await page.getByRole('heading',{name:/1705 年预言彗星回归/}).waitFor();
    await row('小事件').getByText('临时显示',{exact:true}).waitFor();
  });
  await step('退出小事件层并返回哈雷',async()=>{
    await button('退出临时显示「小事件」',layers).click();
    await button('显示「小事件」',layers).waitFor();
    await checkTemporary();
  });
  await step('进入逐层展开预览，核对四层总数和只读操作',async()=>{
    const preview=button('预览');
    assert.equal(await preview.innerText(),'预览全部图层');
    assert.match(await preview.getAttribute('aria-description'),/编辑时隐藏/);
    await preview.click();
    await checkPreview('逐层展开',totals);
    await button('空间').click();
    await checkPreview('空间',totals);
  });
  await step('聚焦哈雷，核对 1 项发现、4 个事件、1 个人物和 4 份著作或书信',async()=>{
    await button('聚焦').click();
    await checkPreview('聚焦',[1,4,1,4]);
  });
  await step('返回编辑并恢复原来的临时查看',async()=>{
    await button('返回编辑').click();
    await checkTemporary();
  });
  await step('退出人物层并核对编辑历史未变',async()=>{
    await exit.click();
    await hidden.waitFor();
    await layers.getByRole('button',{name:'选择「科学发现」',pressed:true}).waitFor();
    await discoveryHud.waitFor();
    assert.equal(await person.count(),0);
    assert.equal(await undo.isEnabled(),originalUndo);
  });
  await step('未选对象时进入聚焦，核对其余三层显示零个节点',async()=>{
    await button('预览').click();
    await button('聚焦').click();
    await checkPreview('聚焦',[3,0,0,0]);
  });
  await step('返回编辑，核对人物层仍隐藏',async()=>{
    await button('返回编辑').click();
    await hidden.waitFor();
    assert.equal(await undo.isEnabled(),originalUndo);
  });
  await locate();
  await step('保留人物层并核对持久显示状态',async()=>{
    await keep.click();
    await button('隐藏「人物」',layers).waitFor();
    assert.equal(await exit.count(),0);
    assert.ok(await undo.isEnabled());
    await person.waitFor();
  });
  await step('撤销保留并恢复临时状态',async()=>{
    await undo.click();
    await checkTemporary();
  });
  await step('保留哈雷选择，再搜索 1705',async()=>{
    await search.click();
    await search.fill('1705');
  });
  await step('勾选小事件层的彗星预言',async()=>{
    await page.getByRole('checkbox',{name:/^多选 1705 年预言彗星回归 · 小事件/}).first().click();
  });
  const events=row('小事件');
  async function checkMultiple(){
    for(const layer of [people,events]){
      await layer.getByText('临时显示',{exact:true}).waitFor();
      await layer.getByText('已选 1',{exact:true}).waitFor();
    }
    assert.equal(await undo.isEnabled(),originalUndo);
  }
  await step('查看两层的选择和临时状态',async()=>{
    await page.getByRole('tab',{name:'图层',exact:true}).click();
    await checkMultiple();
  });
  await step('多选时进入预览，聚焦最后选中的彗星预言',async()=>{
    await button('预览').click();
    await button('聚焦').click();
    await checkPreview('聚焦',[1,2,1,1]);
  });
  await step('返回编辑并核对两个选择',async()=>{
    await button('返回编辑').click();
    await checkMultiple();
  });
  await step('仅退出小事件层，核对哈雷仍选中',async()=>{
    await button('退出临时显示「小事件」',layers).click();
    await button('显示「小事件」',layers).waitFor();
    await checkTemporary();
    await people.getByText('已选 1',{exact:true}).waitFor();
  });
  await step('关闭临时查看并核对原始可见性',async()=>{
    await exit.click();
    await hidden.waitFor();
    await button('隐藏「科学发现」',layers).waitFor();
    await discoveryHud.waitFor();
    assert.equal(await undo.isEnabled(),originalUndo);
  });
  await step('隐藏唯一持久显示的科学发现层',async()=>{
    await button('隐藏「科学发现」',layers).click();
    await button('显示「科学发现」',layers).waitFor();
  });
  await step('所有层隐藏时临时查看人物',async()=>{
    await button('选择「人物」',layers).click();
    await exit.waitFor();
    await people.getByText('临时显示',{exact:true}).waitFor();
    assert.equal(await person.count(),0,'重新打开已退出的层不应带回已清除的选择');
  });
  await step('退出后所有图层仍隐藏',async()=>{
    await exit.click();
    await hidden.waitFor();
    assert.equal(await layers.getByRole('button',{name:/^显示「/}).count(),4);
    assert.equal(await layers.getByText('临时显示',{exact:true}).count(),0);
  });
  await step('撤销隐藏，恢复初始持久状态',async()=>{
    await undo.click();
    await button('隐藏「科学发现」',layers).waitFor();
    await hidden.waitFor();
    await discoveryHud.waitFor();
    assert.equal(await undo.isEnabled(),originalUndo);
  });
}
