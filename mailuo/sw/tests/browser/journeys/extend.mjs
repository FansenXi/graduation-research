import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}) {
  const issues=[];
  const badge=count=>page.getByRole('button',{name:new RegExp('查看 '+count+' 条语义')});
  const choice=page.getByRole('dialog',{name:'选择关系',exact:true});
  const add=page.getByRole('dialog',{name:'添加语义',exact:true});
  const panel=page.getByRole('region',{name:'关系详情'});
  const type='书稿校订',description='校订天文观察笔记';
  const summary=panel.locator('summary').filter({hasText:type});
  const detail=panel.locator('details').filter({has:page.locator('summary').filter({hasText:type})});

  async function clickNode(name) {
    // The example's two endpoints sit under their labels, level with the count badge.
    const label=await page.locator('.spatial-label:visible').filter({hasText:name}).first().boundingBox();
    const line=await badge(3).boundingBox();
    assert.ok(label&&line,'需要看见节点名称和中间的语义数量');
    await page.mouse.click(label.x+label.width/2,line.y+line.height/2);
  }
  async function inspectFourth() {
    await summary.waitFor();
    if(!await button('编辑语义',detail).isVisible())await summary.click();
    await button('编辑语义',detail).waitFor();
    const text=await detail.innerText();
    assert.match(text,/撰稿人\s*叶宁/);
    assert.match(text,/校订人\s*陈冬/);
    for(const label of [description,'来往书信汇编'])assert.ok(text.includes(label),label+' 未显示');
    for(const label of ['通信','师生','共同研究',type]){
      assert.equal(await panel.locator('summary').filter({hasText:label}).count(),1,label+' 应仅有一条');
    }
  }
  await openProject('demo');
  await step('选择连线工具，核对原有三条语义',async()=>{
    await badge(3).waitFor();
    await button('连线').click();
  });
  await step('点击通信图层中的叶宁作为起点',async()=>{
    await clickNode('叶宁');
    await page.getByText('起点：叶宁',{exact:true}).waitFor();
  });
  await step('点击陈冬作为终点，检查是否识别已有关系',async()=>{
    await clickNode('陈冬');
    await choice.waitFor();
    const candidate=await choice.innerText();
    const missing=['通信','师生','共同研究','发信人','收信人','老师','学生','提议人','协作者'].filter(label=>!candidate.includes(label));
    if(missing.length)issues.push('候选未列全原有语义和角色，缺少'+missing.join('、'));
    if(/共同研究\s*·\s*通信/.test(candidate))issues.push('关系候选标题重复附加“通信”');
    assert.equal(await choice.getByRole('radio').count(),1);
    assert.equal(await button('新建独立关系',choice).count(),0);
  });
  await step('选择已有关系，确认本层不能重复引用',async()=>{
    await choice.getByRole('radio').check();
    assert.equal(await button('引用已有关系',choice).isDisabled(),true);
  });
  await step('在已有关系上添加另一种语义',async()=>{
    await button('添加语义',choice).click();
    await add.waitFor();
  });
  const scope=add.getByText('同步到 2 个图层',{exact:true});
  if(await scope.isVisible()){
    await step('展开同步范围，核对通信和人物两个图层',async()=>{
      await scope.click();
      await add.getByText('两层观察 / 通信',{exact:true}).waitFor();
      await add.getByText('两层观察 / 人物',{exact:true}).waitFor();
    });
    await scope.click();
  }else issues.push('无法展开同步范围查看受影响的图层');
  await step('选择新建关系类型，保留空名称并尝试保存',async()=>{
    await add.getByLabel('语义类型').selectOption({label:'＋ 新建关系类型'});
    await add.getByLabel('角色分配').selectOption({label:'起点 · 叶宁　/　终点 · 陈冬'});
    await button('保存语义',add).click();
    await add.getByRole('alert').filter({hasText:'类型名称'}).waitFor();
    const dialog=await add.boundingBox();
    for(const label of ['取消','保存语义']){
      const box=await button(label,add).boundingBox();
      if(!dialog||!box||box.x<dialog.x||box.y<dialog.y||
        box.x+box.width>dialog.x+dialog.width||box.y+box.height>dialog.y+dialog.height)
        issues.push('类型名称校验后，“'+label+'”按钮未完整显示在对话框内');
    }
  });
  await step('输入书稿校订、分配两个角色并选择来源',async()=>{
    await add.getByLabel('类型名称').fill(type);
    if(await add.getByRole('alert').filter({hasText:'类型名称'}).isVisible())
      issues.push('已补填名称，仍提示填写类型名称');
    await add.getByLabel('起点角色').fill('撰稿人');
    await add.getByLabel('终点角色').fill('校订人');
    await add.getByLabel('说明').fill(description);
    await add.getByLabel('来源',{exact:true}).selectOption({label:'来往书信汇编'});
  });
  await step('保存到原连线，展开第四条语义',async()=>{
    await button('保存语义',add).click();
    await add.waitFor({state:'hidden'});
    await badge(4).waitFor();
    await inspectFourth();
  });
  await step('切到人物图层，悬停核对四条语义',async()=>{
    await button('选择「人物」').click();
    await panel.waitFor({state:'hidden'});
    await badge(4).hover();
    await page.getByRole('tooltip').filter({hasText:type}).waitFor();
  });
  await step('点开人物图层中的同一关系，核对角色、说明与来源',async()=>{
    await badge(4).click();
    await inspectFourth();
  });
  await step('一次撤销新增语义，检查人物图层恢复三条',async()=>{
    await button('撤销').click();
    await badge(3).waitFor();
    await summary.waitFor({state:'hidden'});
  });
  await step('返回通信图层，核对同一撤销在两层生效',async()=>{
    await button('选择「通信」').click();
    await badge(3).click();
    await panel.waitFor();
    assert.equal(await summary.count(),0);
  });
  await step('重做新增语义，再次核对完整内容',async()=>{
    await button('重做').click();
    await badge(4).waitFor();
    await inspectFourth();
  });
  assert.deepEqual(issues,[],issues.join('；'));
}
