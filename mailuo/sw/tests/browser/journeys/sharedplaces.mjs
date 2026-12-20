import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {chooseCommand} from '../authoring/menus.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {startEmptyLayer} from './layerreuse.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const {editor,nodes,status,relations}=await startEmptyLayer(ctx);
  const shared=count=>button('共享记录 · '+count+' 处');
  const list=page.getByRole('group',{name:'共享记录的位置'});
  const current=page.getByRole('combobox',{name:'当前视图'});
  const currentLayer=name=>page.getByText('当前图层 '+name,{exact:true}).waitFor({timeout:3400});
  const copy='人物核对';
  let original,both;
  async function find(project,layer){
    await settle(page);
    const result=await inspectLayer(page,project,layer);
    const node=result.nodes.find(n=>n.name==='林舟');
    assert.ok(node?.inside,'林舟应出现在'+layer+'可视范围内');
    if(layer==='调查线'){
      assert.deepEqual(result.missing,[],'不能只显示林舟的分支而丢失对方');
      assert.ok(result.nodes.some(n=>n.name==='顾寒'&&n.visible));
      assert.equal(result.relations.length,1);
      assert.equal(result.relations[0].hits,2,'目标层的两端应保持连接');
    }
    return node;
  }
  await step('调查线引用两人和他们的关系，隐藏调查线，再从原层点选林舟',async()=>{
    await nodes.selectOption({label:'林舟'});await button('添加节点',editor).click();
    await status.getByText(/1 个节点/).waitFor();
    await nodes.selectOption({label:'顾寒'});await button('添加节点',editor).click();
    await status.getByText(/2 个节点/).waitFor();
    const option=relations.locator('option').filter({hasText:'互不信任'}).first();
    await relations.selectOption(await option.getAttribute('value'));
    await button('添加连线',editor).click();await status.getByText(/2 个节点 · 1 条关系/).waitFor();
    await button('关闭编辑面板').click();await button('隐藏「调查线」').click();
    await button('显示「调查线」').waitFor();await button('选择「图层0」').click();
    original=await download(ctx,'定位前');await button('适配视图').click();
    const node=await find(original,'图层0');await page.mouse.click(node.x,node.y);
    await shared(2).waitFor({timeout:2900});
  });
  await step('查看共享位置，区分当前和隐藏的层，按 Esc 收起',async()=>{
    await shared(2).click();await list.waitFor();
    assert.equal(await list.locator(':scope > button').count(),2);
    assert.equal(await list.locator('button:enabled:focus').count(),1);
    assert.match(await list.locator('[aria-current=location]').innerText(),/图层0/);
    assert.match(await list.innerText(),/调查线\s*隐藏/);
    await page.keyboard.press('Escape');await list.waitFor({state:'hidden'});
    assert.ok(await shared(2).evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Enter');await list.waitFor();
    assert.equal(await list.locator('button:enabled:focus').count(),1);
  });
  await step('从共享位置进入隐藏的调查线，核对两个人物和关系同时可见',async()=>{
    await page.keyboard.press('Enter');await currentLayer('调查线');
    await button('退出临时显示「调查线」').waitFor({timeout:3400});
    await find(original,'调查线');
  });
  await step('从同一条记录回到原处，核对文件未改写',async()=>{
    await shared(2).click();
    assert.match(await list.locator('[aria-current=location]').innerText(),/调查线/);
    await list.getByRole('button',{name:/图层0/}).click();await currentLayer('图层0');
    await button('显示「调查线」').waitFor({timeout:3400});await find(original,'图层0');
    assert.deepEqual(await download(ctx,'同图定位后'),original);
  });
  await step('复制整张视图，选择林舟，查看两张图里的四处显示',async()=>{
    await chooseCommand(button,'视图','管理视图');
    const manager=page.getByRole('dialog',{name:'管理视图'});
    await button('复制视图',manager).click();await manager.getByRole('textbox',{name:'视图名称'}).fill(copy);
    await button('复制并打开',manager).click();await manager.waitFor({state:'hidden'});
    both=await download(ctx,'两张图');assert.equal(both.views.length,2);
    assert.equal(await current.inputValue(),both.views[1].id);
    await button('适配视图').click();
    const node=await find({...both,views:[both.views[1]]},'图层0');
    await page.mouse.click(node.x,node.y);await shared(4).click();await list.waitFor();
    assert.equal(await list.locator(':scope > button').count(),4);
    assert.match(await list.locator('[aria-current=location]').innerText(),/人物核对.*图层0/);
  });
  await step('从副本直接去原视图的隐藏位置，再从原视图返回副本',async()=>{
    const other=list.getByRole('button',{name:/调查线/}).filter({hasNotText:copy});
    await other.click();await currentLayer('调查线');
    assert.equal(await current.inputValue(),both.views[0].id);
    await button('退出临时显示「调查线」').waitFor({timeout:3400});
    await find(both,'调查线');await shared(4).click();
    assert.match(await list.locator('[aria-current=location]').innerText(),/调查线/);
    await list.getByRole('button',{name:/人物核对.*图层0/}).click();await currentLayer('图层0');
    assert.equal(await current.inputValue(),both.views[1].id);
    await find({...both,views:[both.views[1]]},'图层0');
    await shared(4).click();await list.waitFor();
    await page.getByRole('heading',{name:'林舟',exact:true}).first().click();
    await list.waitFor({state:'hidden'});
    assert.deepEqual(await download(ctx,'跨图定位后'),both);
    assert.equal(config(both).layers.find(l=>l.name==='调查线').visible,false);
  });
  await step('在副本折叠大纲，再从原图的林舟定位到折叠中的同一人物',async()=>{
    const inCopy={...both,views:[both.views[1]]};
    await button('适配视图').click();await settle(page);
    const scene=await inspectLayer(page,inCopy,'图层0'),root=scene.nodes.find(n=>n.name==='雾港来信');
    assert.ok(root?.inside);await page.mouse.click(root.x,root.y);
    await button('折叠分支').click();await button('展开分支').waitFor();await settle(page);
    const folded=await download(ctx,'折叠副本');
    assert.ok(folded.views[1].authoredDisplay.nodeDisplays.some(n=>n.mailuoCollapsed));
    await current.selectOption(both.views[0].id);await button('适配视图').click();
    const node=await find(folded,'图层0');await page.mouse.click(node.x,node.y);
    await shared(4).click();await list.waitFor();
    const target=list.getByRole('button',{name:/人物核对.*图层0/});
    assert.match(await target.innerText(),/已折叠/);await target.click();await settle(page);
    assert.equal(await current.inputValue(),both.views[1].id);
    const found=await find({...folded,views:[folded.views[1]]},'图层0');
    const picked=page.locator('.spatial-label[data-selected=true][data-shared]:visible');
    assert.equal(await picked.getAttribute('data-render-id'),found.renderId);
    assert.deepEqual(await download(ctx,'临时定位后'),folded);
  });
}
