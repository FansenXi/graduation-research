// node tests/browser/journeys/run.mjs outlineappend /absolute/evidence 1440
// The runner starts on the home page and saves a screenshot after every step.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,load} from '../authoring/files.mjs';

const gravity='用引力解释天体运动';
const existing=['对照资料','参考资料','待核问题'];
const outline=`- 参考资料
  - 初版与勘误
    - 核对原文
  - 核对原文
- 观测线索
  - 参考资料
    - 核对原文`;
// null means a direct child of the selected existing topic.
const expected=[
  ['参考资料',null],['初版与勘误',0],['核对原文',1],['核对原文',0],
  ['观测线索',null],['参考资料',4],['核对原文',5],
];
const names=(workspace,nodes)=>{
  const records=new Map(workspace.records.map(record=>[record.id,record]));
  return nodes.map(node=>records.get(node.entityId)?.fields.name);
};
const addedNodes=(before,after)=>{
  const ids=new Set(config(before).nodeDisplays.map(node=>node.id));
  return config(after).nodeDisplays.filter(node=>!ids.has(node.id));
};

// Compare the complete old workspace after removing only the new records,
// displays and default record type. This also covers coordinates, layer
// definitions, authored marker styles, sources, relations and navigation.
function unchangedExceptAdditions(before,after,expandedId){
  const reduced=structuredClone(after);
  const oldRecords=new Set(before.records.map(record=>record.id));
  const oldTypes=new Set(before.schema.recordTypes.map(type=>type.id));
  const oldNodes=new Set(config(before).nodeDisplays.map(node=>node.id));
  reduced.records=reduced.records.filter(record=>oldRecords.has(record.id));
  reduced.schema.recordTypes=reduced.schema.recordTypes.filter(type=>oldTypes.has(type.id));
  const display=config(reduced);
  display.nodeDisplays=display.nodeDisplays.filter(node=>oldNodes.has(node.id));
  if(expandedId){
    const old=config(before).nodeDisplays.find(node=>node.id===expandedId);
    const restored=display.nodeDisplays.find(node=>node.id===expandedId);
    assert.ok(old&&restored);
    if(Object.hasOwn(old,'mailuoCollapsed'))restored.mailuoCollapsed=old.mailuoCollapsed;
    else delete restored.mailuoCollapsed;
  }
  assert.deepEqual(reduced,before);
}

function checkAppend(before,after,targetId){
  const target=config(before).nodeDisplays.find(node=>node.id===targetId);
  const nodes=addedNodes(before,after);
  assert.ok(target?.mailuoCollapsed,'添加前的目标应已折叠');
  assert.equal(config(after).nodeDisplays.find(node=>node.id===targetId).mailuoCollapsed,undefined);
  assert.equal(nodes.length,expected.length);
  assert.equal(after.records.length,before.records.length+expected.length);
  assert.deepEqual(names(after,nodes),expected.map(([name])=>name));
  assert.equal(new Set(nodes.map(node=>node.id)).size,expected.length);
  assert.equal(new Set(nodes.map(node=>node.entityId)).size,expected.length);
  const priorRecords=new Set(before.records.map(record=>record.id));
  assert.ok(nodes.every(node=>!priorRecords.has(node.entityId)),
    '同名主题也应创建不同记录，而非复用已有记录');
  for(const [i,[name,parent]] of expected.entries()){
    assert.equal(nodes[i].layerId,target.layerId,name+' 的图层');
    assert.equal(nodes[i].mailuoParentDisplayId,parent===null?target.id:nodes[parent].id,name+' 的上级');
    assert.equal(nodes[i].fixed,true,name+' 应在手动图层上有固定坐标');
    assert.ok(Number.isFinite(nodes[i].position?.x)&&Number.isFinite(nodes[i].position?.y),name+' 缺少坐标');
  }
  const oldPoints=config(before).nodeDisplays.filter(node=>node.layerId===target.layerId&&node.position)
    .map(node=>JSON.stringify(node.position));
  const points=nodes.map(node=>JSON.stringify(node.position));
  assert.equal(new Set([...oldPoints,...points]).size,oldPoints.length+points.length,'新旧节点坐标重叠');
  unchangedExceptAdditions(before,after,targetId);
  return nodes;
}

export async function run(ctx){
  const {page,button,step,dir,openProject}=ctx;
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source),input=join(dir,'牛顿分类阅读副本.mlproj');
  await writeFile(input,bytes,{flag:'wx'});
  const original=await load(input);
  const originalRoot=config(original).nodeDisplays.find(node=>node.id==='four:discoveries:guide-gravity');
  assert.deepEqual(originalRoot.position,{x:0,y:0});
  assert.equal(originalRoot.fixed,true);
  const panel=page.getByRole('region',{name:'选中节点操作'});
  const heading=name=>panel.getByRole('heading',{name,exact:true});
  const contents=page.getByRole('region',{name:'「科学发现」的节点和关系'});
  const dialog=page.getByRole('dialog',{name:'添加大纲',exact:true});
  const text=dialog.getByRole('textbox',{name:'大纲内容',exact:true});

  async function save(name){
    const workspace=await download(ctx,name);
    await button('关闭项目文件').click();
    return workspace;
  }
  async function selectRoot(){
    if(!await contents.isVisible())await button('展开「科学发现」的内容').click();
    await button(gravity,contents).click();
    await heading(gravity).waitFor();
  }
  async function create(action,name){
    await button(action,panel).click();
    const topic=page.getByRole('dialog',{name:action,exact:true});
    await topic.getByRole('textbox',{name:'主题名称',exact:true}).fill(name);
    await button('添加',topic).click();
    await topic.waitFor({state:'hidden'});
    await heading(name).waitFor({timeout:30000});
  }
  async function pasteOutline(){
    // Use cut/paste within the control so the browser sends a real paste
    // event; no project data or application state is injected.
    await text.fill(outline);await text.focus();
    await page.keyboard.press('Control+a');await page.keyboard.press('Control+x');
    assert.equal(await text.inputValue(),'');
    await page.keyboard.press('Control+v');
    assert.equal(await text.inputValue(),outline);
  }
  // The status reports a viewport count and, if needed, a total after '/ 共'.
  // Read that user-visible total so offscreen labels do not make a false failure.
  async function count(total){
    await page.waitForFunction(expected=>{
      const value=document.querySelector('main .canvas-status-count')?.textContent?.trim()??'';
      const match=value.match(/^(\d+) 个可见节点(?: \/ 共 (\d+) 个)?$/);
      return !!match&&+(match[2]??match[1])===expected;
    },total,{timeout:30000});
  }
  async function history(action,total){
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
    await count(total);
  }

  await openProject(input);
  let two,prepared,folded,appended;
  await step('核对牛顿分类阅读副本，选择已有坐标的引力主题',async()=>{
    assert.deepEqual(await save('牛顿原始导出'),original);
    await count(3);await selectRoot();
  });
  await step('为引力新建两个同级主题，保留前两次历史',async()=>{
    await create('添加子主题',existing[0]);
    await create('添加同级主题',existing[1]);
    await count(5);
    two=await save('已有两个主题');
  });
  await step('再新建第三个同级主题，检查原项目及坐标未变',async()=>{
    await create('添加同级主题',existing[2]);
    await count(6);
    prepared=await save('添加前的三个主题');
    const nodes=addedNodes(original,prepared);
    assert.deepEqual(names(prepared,nodes),existing);
    assert.ok(nodes.every(node=>node.mailuoParentDisplayId===originalRoot.id));
    assert.ok(nodes.every(node=>node.layerId===originalRoot.layerId&&node.fixed&&
      Number.isFinite(node.position?.x)&&Number.isFinite(node.position?.y)));
    unchangedExceptAdditions(original,prepared);
  });
  await step('选中引力并折叠已有三个主题',async()=>{
    await selectRoot();await button('折叠分支',panel).click();
    await button('展开分支',panel).waitFor();await count(3);
    folded=await save('添加前已折叠');
    const expectedFold=structuredClone(prepared);
    config(expectedFold).nodeDisplays.find(node=>node.id===originalRoot.id).mailuoCollapsed=true;
    assert.deepEqual(folded,expectedFold);
  });
  await step('向折叠的引力粘贴含同名主题的多层大纲，检查预览',async()=>{
    await button('添加大纲',panel).click();await dialog.waitFor();
    await pasteOutline();
    await dialog.getByText(/与已有记录或其他大纲条目同名，将分别新建。/).waitFor();
    const preview=dialog.getByRole('region',{name:'大纲预览'});
    await preview.getByText('共 '+expected.length+' 个主题',{exact:true}).waitFor();
    const items=preview.getByRole('listitem');assert.equal(await items.count(),expected.length);
    const depths=[];
    for(const [i,[name,parent]] of expected.entries()){
      depths[i]=parent===null?1:depths[parent]+1;
      assert.equal(await items.nth(i).getAttribute('aria-label'),'第 '+depths[i]+' 级：'+name);
    }
    assert.ok(await button('添加',dialog).isEnabled());
  });
  await step('确认添加，展开原分支并选中新建的首个同名主题',async()=>{
    await button('添加',dialog).click();await dialog.waitFor({state:'hidden'});
    await heading(expected[0][0]).waitFor({timeout:30000});
    await count(13);
    const label=page.locator('main .spatial-label[data-selected="true"]').filter({hasText:expected[0][0]});
    await label.waitFor({timeout:30000});
    appended=await save('添加嵌套大纲');
    const nodes=checkAppend(folded,appended,originalRoot.id);
    assert.equal(await label.getAttribute('data-render-id'),
      JSON.stringify(['node-display',appended.views[0].id,nodes[0].id]));
  });
  await step('一次撤销大纲，恢复折叠和全部原有内容',async()=>{
    await history('撤销',3);
    assert.deepEqual(await save('撤销大纲'),folded);
  });
  await step('继续撤销折叠和一个先前主题，核对既有历史',async()=>{
    await history('撤销',6);assert.deepEqual(await save('撤销折叠'),prepared);
    await history('撤销',5);assert.deepEqual(await save('撤销先前主题'),two);
  });
  await step('依次重做先前主题、折叠和整份大纲',async()=>{
    await history('重做',6);assert.deepEqual(await save('重做先前主题'),prepared);
    await history('重做',3);assert.deepEqual(await save('重做折叠'),folded);
    await history('重做',13);
    const redone=await save('牛顿添加大纲完成');
    checkAppend(folded,redone,originalRoot.id);
    assert.deepEqual(redone,appended);
  });
  await step('返回首页，准备重开下载副本',async()=>{
    await button('返回工作区首页').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});
    await warning.or(button('新建项目')).first().waitFor();
    if(await warning.isVisible())await button('返回首页',warning).click();
    await button('新建项目').waitFor();
  });
  await openProject(join(dir,'牛顿添加大纲完成.mlproj'));
  await step('重开后核对完整项目、展开状态和输入副本未被改写',async()=>{
    await count(13);
    const reopened=await save('牛顿重开核对');
    checkAppend(folded,reopened,originalRoot.id);
    assert.deepEqual(reopened,appended);
    assert.deepEqual(await readFile(source),bytes);
    assert.deepEqual(await readFile(input),bytes);
  });
  await step('查阅原引力主题的来源并沿原有路线前往印刷决定',async()=>{
    await selectRoot();
    const reading=page.getByRole('region',{name:'记录内容'});
    await reading.getByText(/从《原理》命题 XI 的椭圆与平方反比力入手/).waitFor();
    const reference=reading.getByRole('link',{name:/《原理》英译本：第一卷第三节命题 XI/});
    await reference.waitFor();
    assert.equal(await reference.getAttribute('href'),
      'https://pages.jh.edu/rrynasi1/PhysicalPrinciples/literature/Newton1934MathematicalPrinciplesOfNaturalPhilosophy%28Cajorie-Motte%29.pdf#page=84');
    await button('预览').click();await button('返回编辑').waitFor();
    await button('聚焦').click();await heading(gravity).waitFor();
    const routes=panel.getByRole('group',{name:'层间导航'});
    await button('前往 小事件 · 1686 年呈交与印刷决定',routes).click();
    await heading('1686 年呈交与印刷决定').waitFor();
    await button('返回上一视点').click();await heading(gravity).waitFor();
    await button('返回编辑').click();await button('预览').waitFor();
    assert.deepEqual(await save('阅读后核对'),appended);
  });
}
