import assert from 'node:assert/strict';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step,dir}=ctx,{center,heading,count}=readingMap(ctx);
  const naming=page.getByRole('dialog',{name:'命名连线'});
  const adding=page.getByRole('dialog',{name:'再加一种关系'});
  const title=page.locator('[data-relation-caption]:visible');
  const a='许晖',b='唐叶';
  const rolePreview=dialog=>dialog.getByRole('group',{name:'连线方向'});
  async function roles(dialog,start,end){
    await dialog.getByText('自定义角色名称',{exact:true}).click();
    await dialog.getByLabel('起点角色').fill(start);
    await dialog.getByLabel('终点角色').fill(end);
    const preview=rolePreview(dialog);
    assert.deepEqual(await preview.locator('small').allTextContents(),[start,end]);
    assert.deepEqual(await preview.locator('b').allTextContents(),[a,b]);
  }
  async function connect(from,to){
    await settle(page);
    await page.mouse.click(...await center(from));
    await heading(from).waitFor();await button('连线').click();
    await page.getByText('起点：'+from,{exact:true}).waitFor();
    await page.mouse.click(...await center(to));
  }
  async function check(label){
    await settle(page);
    assert.equal(await title.count(),1);
    assert.equal(await title.textContent(),label);
    assert.equal(await page.getByRole('button',{name:/查看 2 条判断/}).count(),label==='师生'?0:1);
    assert.equal(await page.locator('[data-link-end]:visible').count(),2);
  }
  await step('从空项目建立两个人物',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const d=page.getByRole('dialog',{name:'添加大纲'});
    await d.getByLabel('大纲内容').fill(a+'\n'+b);
    await button('添加',d).click();await heading(a).waitFor();
    await button('适配视图').click();await count(2);
  });
  await step('第一次连线，核对老师与学生',async()=>{
    await connect(a,b);await naming.getByLabel('连线名称').fill('师生');
    await roles(naming,'老师','学生');
  });
  await step('保存并退出连线',async()=>{
    await button('保存名称',naming).click();await naming.waitFor({state:'hidden'});
    await button('退出连线').click();await check('师生');
  });
  await step('反向再连同一对人，直接看到原角色，仍未选择新类型',async()=>{
    await connect(b,a);await adding.waitFor();
    assert.match(await adding.innerText(),/老师\s*许晖/);
    assert.equal(await adding.getByLabel('判断类型').inputValue(),'');
    assert.ok(await button('确认添加',adding).isDisabled());
    assert.equal(await page.getByRole('dialog',{name:'选择关系'}).count(),0);
  });
  await step('自定义第二种关系并交换方向，角色跟随人名',async()=>{
    await button('自定义名称',adding).click();
    await adding.getByLabel('类型名称').fill('合伙人');
    assert.deepEqual(await rolePreview(adding).locator('b').allTextContents(),[b,a]);
    await button('交换起点和终点',adding).click();await roles(adding,'出资人','设计师');
  });
  await step('一条线显示两个名称，键盘可查阅',async()=>{
    await button('确认添加',adding).click();await adding.waitFor({state:'hidden'});
    await check('师生 · 合伙人');
    assert.equal(await title.getAttribute('tabindex'),'0');
    await page.mouse.move(6,107);
    for(let i=0;i<65&&!await title.evaluate(el=>el===document.activeElement);i++)await page.keyboard.press('Tab');
    assert.equal(await title.evaluate(el=>el===document.activeElement),true);
    await settle(page);
    const hint=page.getByRole('tooltip');
    await hint.waitFor({timeout:2700});
    assert.deepEqual((await hint.innerText()).split('\n'),[
      '师生　许晖（老师） → 唐叶（学生）',
      '合伙人　许晖（出资人） → 唐叶（设计师）',
    ]);
    assert.equal(await hint.innerText(),await title.getAttribute('aria-description'));
  });
  await step('从键盘进入关系详情，给第二条关系改名',async()=>{
    await page.keyboard.press('Enter');
    const panel=page.getByRole('region',{name:'关系详情'});
    await button('改名：合伙人',panel).click();
    const rename=page.getByRole('dialog',{name:'改名'});
    assert.equal(await rename.getByLabel('更改类型').isVisible(),false);
    await rename.getByLabel('判断名称').fill('秘密合伙人');
    await button('保存更改',rename).click();await rename.waitFor({state:'hidden'});
    await check('师生 · 秘密合伙人');
  });
  await step('撤销、重做改名，导出合并标题',async()=>{
    await button('撤销').click();await title.filter({hasText:/^师生 · 合伙人$/}).waitFor();
    await check('师生 · 合伙人');
    await button('重做').click();await page.getByText('师生 · 秘密合伙人',{exact:true}).first().waitFor();
    await check('师生 · 秘密合伙人');
    await button('视图').click();
    const [image]=await Promise.all([page.waitForEvent('download'),button('导出图片').click()]);
    await image.saveAs(join(dir,'人物关系.png'));
  });
  await step('核对副本内两项判断、四条角色分支、一个关系显示',async()=>{
    const w=await download(ctx,'关系副本');
    assert.equal(w.relations.length,1);
    const [line]=config(w).relationDisplays;
    assert.equal(config(w).relationDisplays.length,1);assert.equal(line.branches.length,4);
    const items=w.relations[0].mailuoSemantics.items;
    assert.equal(items.length,2);
    const id=name=>w.records.find(r=>r.fields.name===name).id;
    for(const [i,item] of items.entries()){
      const type=w.schema.relationTypes.find(t=>t.id===item.relationTypeId);
      assert.equal(type.label,i?'秘密合伙人':'师生');
      assert.equal(type.roles.source.label,i?'出资人':'老师');assert.equal(type.roles.target.label,i?'设计师':'学生');
      assert.deepEqual(item.roles,{source:[id(a)],target:[id(b)]});
    }
  });
}
