import assert from 'node:assert/strict';
import {config,download,load} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,openProject}=ctx;
  const original=await load(new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url));
  const title='1758 年末再次观测到彗星',root=original.records.find(r=>r.fields.name===title);
  const first='这份年表记录了观测，但仅凭这一条记录无法还原此前预言的计算过程和误差。';
  const text='回归观测与预言需要分开核对',note=first+'\n'+text;
  const child='核查预言的原始措辞';
  const writing=page.getByRole('dialog',{name:'主题写作'}),body=writing.getByLabel('主题笔记');
  const reader=page.getByRole('region',{name:'记录内容'}),input=page.getByLabel('搜索知识对象');
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  const results=page.getByRole('region',{name:'搜索结果'});
  let written,branch;
  await openProject('newton',{read:true});
  await step('查找观测记录，从阅读详情转入编辑',async()=>{
    await button('层级').click();await input.fill(title);
    await results.getByRole('button',{name:/^1758 年末/}).first().click();
    await button('转到编辑',reader).click();await button('写笔记').click();
  });
  await step('核对记录自身的年表信息，未收录正文时不自动代入无关书信',async()=>{
    const materials=writing.getByRole('region',{name:'主题资料'});
    await materials.getByText(root.fields.description,{exact:true}).waitFor();
    const source=original.sources.find(s=>s.id===root.fields.source_ids[0]);
    assert.ok((await materials.innerText()).includes(source.title));
    assert.equal(await writing.getByLabel('资料一正文').count(),0);
    await body.fill(note);await button('保存笔记',writing).click();
    await writing.getByText('已存本机',{exact:true}).waitFor();
  });
  await step('结束一段写作，关闭字段面板，按笔记内容找到原主题',async()=>{
    await button('关闭',writing).click();await button('关闭编辑面板').click();
    written=await save('观测读书笔记');
    const saved=written.records.find(r=>r.id===root.id);assert.equal(saved.mailuoNote,note);
    assert.deepEqual(saved.fields,root.fields);assert.deepEqual(written.citations,original.citations);
    await input.fill('分开核对');
    const match=results.getByRole('button',{name:/^1758 年末/}).first();
    assert.match(await match.innerText(),/主题笔记/);await match.click();
    await button('继续写作',reader).click();assert.equal(await body.inputValue(),note);
  });
  await step('未划选时从上级笔记选取长段，完整保留标题，放弃子主题后原笔记仍在',async()=>{
    await button('提炼子主题',writing).click();
    const picker=writing.getByRole('group',{name:'从上级笔记选取'});
    assert.equal(await picker.getByRole('button').count(),2);
    await picker.getByRole('button',{name:'用整段',exact:true}).first().click();
    assert.equal(await writing.getByLabel('主题名称').inputValue(),first);
    assert.equal(await body.inputValue(),first);
    await button('当前主题',writing).click();await button('放弃修改',writing).click();
    assert.equal(await body.inputValue(),note);
    await button('提炼子主题',writing).click();await picker.waitFor();
  });
  await step('拖选上级长段中的一句，拖动本身不会填入整段',async()=>{
    const picker=writing.getByRole('group',{name:'从上级笔记选取'});
    const source=picker.getByLabel('上级笔记第 1 段');
    const box=await source.boundingBox();
    await page.mouse.move(box.x+10,box.y+15);await page.mouse.down();
    await page.mouse.move(box.x+120,box.y+15,{steps:9});await page.mouse.up();
    const selection=await source.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd));
    assert.ok(selection.length>2&&selection.length<first.length&&first.includes(selection));
    const name=writing.getByLabel('主题名称');
    assert.equal(await name.inputValue(),'');assert.equal(await body.inputValue(),'');
    await button('用选文',picker).click();
    assert.equal(await name.inputValue(),selection);assert.equal(await body.inputValue(),selection);
    await button('当前主题',writing).click();await button('放弃修改',writing).click();
    assert.equal(await body.inputValue(),note);
    await button('提炼子主题',writing).click();await picker.waitFor();
    await source.focus();await page.keyboard.press('Control+Home');
    await page.keyboard.type('x');await page.keyboard.press('Delete');
    assert.equal(await source.inputValue(),first);
    await page.keyboard.press('Shift+ArrowRight');await page.keyboard.press('Shift+ArrowRight');
    await button('用选文',picker).waitFor();
    await page.keyboard.press('Tab');await page.keyboard.press('Enter');
    assert.equal(await body.inputValue(),first.slice(0,2));
    await button('当前主题',writing).click();await button('放弃修改',writing).click();
    assert.equal(await body.inputValue(),note);
    await button('提炼子主题',writing).click();await picker.waitFor();
  });
  await step('选中第二段直接提炼个人观点，保留原笔记',async()=>{
    await button('当前主题',writing).click();
    await body.press('Control+End');await body.press('Shift+Home');
    await button('提炼子主题',writing).click();
    const name=writing.getByLabel('主题名称');
    assert.equal(await name.inputValue(),text);assert.equal(await body.inputValue(),text);
    await name.fill(child);
    assert.ok(await button('创建子主题',writing).isEnabled());
  });
  await step('创建后选中新主题，不虚构来源或历史关系',async()=>{
    await button('创建子主题',writing).click();
    await page.getByRole('status').filter({hasText:/^已创建子主题$/}).waitFor();
    await reader.getByRole('heading',{name:child,exact:true}).waitFor();
    branch=await save('观测与预言');
    assert.equal(branch.records.length,written.records.length+1);
    assert.deepEqual(branch.records.find(r=>r.id===root.id),written.records.find(r=>r.id===root.id));
    const added=branch.records.find(r=>r.fields.name===child);
    assert.equal(added.mailuoNote,text);
    const nodes=config(branch).nodeDisplays;
    const parent=nodes.find(n=>n.entityId===root.id);
    assert.equal(nodes.find(n=>n.entityId===added.id).mailuoParentDisplayId,parent.id);
    for(const key of ['sources','sourceVersions','citations','relations','contexts'])assert.deepEqual(branch[key],original[key],key);
    assert.deepEqual(config(branch).layers,config(original).layers);
  });
  for(const [action,expected] of [['撤销',written],['重做',branch]]){
    await step(action+'子主题并核对完整项目',async()=>{
      await button(action).click();await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
      assert.deepEqual(await save(action+'个人观点'),expected);
    });
  }
}
