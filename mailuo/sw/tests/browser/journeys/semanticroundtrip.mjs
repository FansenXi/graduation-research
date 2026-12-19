import {chooseCommand} from '../authoring/menus.mjs';
// node tests/browser/journeys/run.mjs semanticroundtrip /tmp/semantic-roundtrip 1440
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/project-codec.js';
import {semanticInspector} from './semantic-inspector.mjs';

const demo=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
const type='书稿校订',title='秋季观测手记',source='来往书信汇编';
const assignment='校订人 · 叶宁　/　撰稿人 · 陈冬';
const fields=[['校样题名','短文本'],['勘误处数','数字'],['校订依据','来源引用']];

// Read the exported files only after the user journey. The two layers should
// still reference one relation with all of the original semantic identities.
async function checkExport(original,copy){
  const {workspace:before}=await decodeProject(original);
  const {workspace:after}=await decodeProject(await readFile(copy));
  assert.deepEqual(await readFile(demo),original,'原始示例文件发生变化');
  for(const key of ['records','sources'])assert.deepEqual(after[key],before[key]);
  assert.equal(after.relations.length,1);
  const [relation]=after.relations,[prior]=before.relations;
  assert.equal(relation.id,prior.id);
  const schema=after.schema.relationTypes.find(item=>item.label===type);
  assert.ok(schema,'副本中缺少校订类型');
  assert.deepEqual(after.schema.relationTypes.filter(item=>item!==schema),before.schema.relationTypes);
  const items=relation.mailuoSemantics.items;
  assert.equal(items.length,4);
  const added=items.find(item=>item.relationTypeId===schema.id);
  assert.deepEqual(items.filter(item=>item!==added),prior.mailuoSemantics.items);
  assert.deepEqual(added.roles,{source:['person:b'],target:['person:a']});
  assert.deepEqual(added.sourceIds,['source:letter']);
  assert.deepEqual(Object.fromEntries(schema.fields.map(field=>[field.label,added.fields[field.id]])),
    {'校样题名':title,'勘误处数':7,'校订依据':'source:letter'});
  const displays=after.views[0].authoredDisplay.relationDisplays;
  assert.equal(displays.length,2);
  for(const old of before.views[0].authoredDisplay.relationDisplays){
    const display=displays.find(d=>d.id===old.id);
    assert.equal(display.relationId,relation.id);
    assert.equal(display.layerId,old.layerId);
    assert.deepEqual(display.branches.filter(branch=>branch.semanticId!==added.id),old.branches);
    const roles=display.branches.filter(branch=>branch.semanticId===added.id);
    assert.equal(roles.length,2);
    assert.deepEqual(Object.fromEntries(roles.map(b=>[b.role,b.participantId])),{source:'person:b',target:'person:a'});
  }
}

export async function run({page,button,openProject,step,dir}){
  const {panel,badge,meaning,dialog,expand,checkTeaching}=semanticInspector(page,button);
  const add=dialog('再加一种关系'),custom=meaning(type);
  const original=await readFile(demo),copy=join(dir,'叶宁与陈冬的书稿校订.mlproj');
  const schemaFields=page.getByRole('group',{name:'关系字段',exact:true});
  // Native menus live outside the page. Click the control and navigate the
  // enabled options by their displayed labels, including on a scrolled form.
  async function choose(control,label){
    const options=await control.locator('option:enabled').allTextContents();
    const index=options.indexOf(label);
    assert.ok(index>=0,'没有可选项 '+label);
    await control.click();
    await page.keyboard.press('Home');
    for(let i=0;i<index;i++)await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await control.locator('option:checked').innerText(),label);
  }
  async function checkList(count){
    await badge(count).waitFor();
    await panel.waitFor();
    const summaries=panel.locator('.semantic-item > details > summary');
    assert.equal(await summaries.count(),count);
    for(const label of ['通信','师生','共同研究'])assert.equal(await summaries.filter({hasText:label}).count(),1);
    assert.equal(await custom.count(),count-3);
  }
  async function checkCustom(){
    await checkList(4);
    await expand(custom);
    const text=await custom.getByRole('region',{name:'选中关系'}).innerText();
    assert.match(text,/撰稿人\s*陈冬/);
    assert.match(text,/校订人\s*叶宁/);
    assert.match(text,/校样题名\s*秋季观测手记/);
    assert.match(text,/勘误处数\s*7\b/);
    assert.ok(text.includes(source),'校订依据未显示');
  }

  await openProject('demo');
  await step('点开通信层的三条语义，核对原先的老师和学生',async()=>{
    await badge(3).click();
    await checkList(3);
    await checkTeaching('讲授天文学','陈冬','叶宁');
  });
  await step('从关系菜单直接进入关系类型，略过记录字段表单',async()=>{
    await chooseCommand(button,'关系','关系类型');
    await page.getByLabel('关系类型名称',{exact:true}).waitFor();
    assert.equal(await page.getByLabel('记录类型操作').count(),0);
  });
  await step('定义书稿校订，分别填写撰稿人和校订人',async()=>{
    await page.getByLabel('关系类型名称',{exact:true}).fill(type);
    await page.getByLabel('角色 1 名称').fill('撰稿人');
    await page.getByLabel('角色 2 名称').fill('校订人');
    await page.getByLabel('角色 2 名称').hover();
  });
  for(const [index,[name,kind]] of fields.entries()){
    await step('添加关系字段 '+name+' · '+kind,async()=>{
      await button('添加关系字段').click();
      await schemaFields.getByLabel('字段 '+(index+1)+' 名称').fill(name);
      await choose(schemaFields.getByLabel('字段 '+(index+1)+' 类型'),kind);
    });
  }
  await step('发布校订类型，检查新关系表单的字段',async()=>{
    await button('发布关系类型').click();
    await page.getByLabel('校样题名',{exact:true}).waitFor();
  });
  await step('关闭新关系表单，回到已有连线',async()=>{
    await button('关闭编辑面板').click();
    if(!await panel.isVisible())await badge(3).click();
    await checkList(3);
  });
  await step('从原关系再加一种关系，核对两个图层',async()=>{
    await button('再加一种关系',panel).click();
    await add.getByText('同步到 2 个图层',{exact:true}).click();
    for(const layer of ['通信','人物'])await add.getByText('两层观察 / '+layer,{exact:true}).waitFor();
    await choose(add.getByLabel('语义类型'),type);
  });
  await step('指定陈冬撰稿、叶宁校订，填写题名、勘误数和依据',async()=>{
    await choose(add.getByLabel('角色分配'),assignment);
    await add.getByLabel('校样题名').fill(title);
    await add.getByLabel('勘误处数').fill('7');
    await choose(add.getByLabel('校订依据',{exact:true}),source);
  });
  await step('保存并展开第四条语义，核对角色、字段值和来源',async()=>{
    await button('确认添加',add).click();
    await add.waitFor({state:'hidden'});
    await checkCustom();
  });
  await step('撤销新增语义，保留原三条及师生方向',async()=>{
    await button('撤销').click();
    await checkList(3);
    await checkTeaching('讲授天文学','陈冬','叶宁');
  });
  await step('重做新增语义，核对校订内容恢复',async()=>{
    await button('重做').click();
    await checkCustom();
  });
  await step('下载包含书稿校订的副本',async()=>{
    const [download]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
    await download.saveAs(copy);
    await button('关闭项目文件').click();
  });
  await step('点击脉络返回工作区首页，核对未写回提示',async()=>{
    await button('返回工作区首页').click();
    const guard=dialog('未保存的修改');
    await guard.getByText('原文件',{exact:true}).waitFor();
    await guard.getByText('未写回',{exact:true}).waitFor();
    await guard.getByText('项目副本',{exact:true}).waitFor();
    await guard.getByText('已请求下载当前版本',{exact:true}).waitFor();
  });
  await step('确认继续，回到首页',async()=>{
    await button('返回首页',dialog('未保存的修改')).click();
    await button('新建项目').waitFor();
  });
  await openProject(copy);
  await step('从副本重新打开通信层的校订记录',async()=>{
    await badge(4).click();
    await checkCustom();
  });
  await step('重新打开编辑窗，核对校订依据和数值字段回填',async()=>{
    await button('编辑语义',custom).click();
    const edit=dialog('编辑语义');
    assert.equal(await edit.getByLabel('角色分配').locator('option:checked').innerText(),assignment);
    assert.equal(await edit.getByLabel('校样题名').inputValue(),title);
    assert.equal(await edit.getByLabel('勘误处数').inputValue(),'7');
    assert.equal(await edit.getByLabel('校订依据',{exact:true}).locator('option:checked').innerText(),source);
  });
  await step('切换至人物层，再看同一条校订记录',async()=>{
    await button('取消',dialog('编辑语义')).click();
    await button('选择「人物」').click();
    await badge(4).click();
    await checkCustom();
  });
  await step('收起校订记录，核对老师和学生及书信来源',async()=>{
    await custom.locator('summary').click();
    await checkTeaching('讲授天文学','陈冬','叶宁');
  });
  for(const [label,content,a,b] of [['通信','互寄讲义',/发信人\s*叶宁/,/收信人\s*陈冬/],
      ['共同研究','共同整理笔记',/提议人\s*叶宁/,/协作者\s*陈冬/]]){
    await step('复查'+label+'的角色、内容和来源',async()=>{
      const item=meaning(label);
      await expand(item);
      await item.getByText(source,{exact:true}).hover();
      const text=await item.innerText();
      assert.ok(text.includes(content)&&text.includes(source));
      assert.match(text,a);
      assert.match(text,b);
    });
  }
  await checkExport(original,copy);
}
