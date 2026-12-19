import {chooseCommand} from '../authoring/menus.mjs';
// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs manageviews /tmp/edited-views 1440
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {inspectLayer} from '../authoring/geometry.mjs';
import {checkCanvasCount} from './canvas-count.mjs';
import {decodeProject} from '../../../dist/project-files/src/index.js';

export async function run({page,button,dir,step,openProject}){
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const input=join(dir,'双层通信原始副本.mlproj'),original=await readFile(source);
  await writeFile(input,original,{flag:'wx'});
  const {workspace:before}=await decodeProject(original),first=before.views[0];
  const current=page.getByRole('combobox',{name:'当前视图'});
  const manager=page.getByRole('dialog',{name:'管理视图'});
  const field=manager.getByRole('textbox',{name:'视图名称'});
  const fresh='校勘',copy='通信观察副本',updated='通信与人物';
  async function open(){
    await chooseCommand(button,'视图','管理视图');
    await manager.waitFor();
  }
  async function confirm(name){
    await button(name,manager).click();await manager.waitFor({state:'hidden'});
  }
  async function download(name){
    const path=join(dir,name+'.mlproj');
    const [event]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
    await event.saveAs(path);await button('关闭项目文件').click();
    const {workspace}=await decodeProject(await readFile(path));
    const {views,...resources}=workspace;
    assert.deepEqual({...resources,views:before.views},before);
    return views;
  }
  async function history(name){
    await button(name).click();
    await page.getByRole('status').filter({hasText:'已'+name}).waitFor();
  }
  async function pick(control,name){
    const index=(await control.locator('option').allTextContents()).indexOf(name);
    assert.ok(index>=0);
    await control.click();await page.keyboard.press('Home');
    for(let i=0;i<index;i++)await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await control.locator('option:checked').innerText(),name);
  }
  const switchTo=name=>pick(current,name);
  await openProject(input);
  let blank,duplicate,renamed,result;
  await step('打开视图管理，最后一个视图不可删除',async()=>{
    await open();assert.ok(await button('删除视图',manager).isDisabled());
  });
  await step('新建视图，先核对同名冲突和空名称',async()=>{
    await button('新建视图',manager).click();
    assert.ok(await button('创建并打开',manager).isDisabled());
    await field.fill(first.label);
    assert.ok(await button('创建并打开',manager).isDisabled());
    assert.match(await manager.getByRole('alert').innerText(),/同名/);
  });
  await step('新建空白校勘视图，下载核对原视图及共享资料',async()=>{
    await field.fill(fresh);await confirm('创建并打开');
    await button('选择「图层0」').waitFor();
    const views=await download('空白校勘');
    assert.equal(views.length,2);assert.deepEqual(views[0],first);blank=views[1];
    assert.equal(blank.label,fresh);assert.equal(await current.inputValue(),blank.id);
    assert.equal(blank.authoredDisplay.layers.length,1);
    assert.deepEqual(blank.authoredDisplay.nodeDisplays,[]);
    assert.deepEqual(blank.authoredDisplay.relationDisplays,[]);
  });
  await step('撤销创建回到原图，重做后再次取得相同视图',async()=>{
    await history('撤销');assert.deepEqual(await download('撤销创建'),before.views);
    await button('选择「通信」').waitFor();assert.equal(await current.count(),0);
    await history('重做');assert.deepEqual(await download('重做创建'),[first,blank]);
    assert.equal(await current.inputValue(),first.id);
  });
  await step('复制通信视图，核对原有两层、三条语义和分支',async()=>{
    await open();await button('复制视图',manager).click();
    await field.fill(copy);await confirm('复制并打开');
    const views=await download('通信视图复制');
    duplicate={...first,label:copy,id:await current.inputValue()};
    assert.ok(![first.id,blank.id].includes(duplicate.id));
    assert.deepEqual(views,[first,blank,duplicate]);
  });
  await step('只在副本中隐藏人物层，检查原视图保留该层',async()=>{
    await button('隐藏「人物」').click();
    await button('显示「人物」').waitFor();
    duplicate=structuredClone(duplicate);
    duplicate.authoredDisplay.layers.find(l=>l.name==='人物').visible=false;
    assert.deepEqual(await download('隐藏副本人物层'),[first,blank,duplicate]);
    await switchTo(first.label);await button('隐藏「人物」').waitFor();
    await switchTo(copy);await button('显示「人物」').waitFor();
  });
  await step('给副本改名，核对两侧名称和显示标识不变',async()=>{
    await open();await button('重命名视图',manager).click();
    assert.equal(await field.inputValue(),copy);
    await field.fill(updated);await confirm('保存名称');
    renamed={...duplicate,label:updated};
    assert.equal(await current.locator('option:checked').innerText(),updated);
    assert.deepEqual(await download('视图改名'),[first,blank,renamed]);
  });
  await step('查看原视图的删除范围',async()=>{
    await switchTo(first.label);await open();await button('删除视图',manager).click();
    assert.match(await manager.innerText(),/2 个图层.*4 个节点显示.*2 处关系显示/);
  });
  await step('取消删除，原视图完整保留',async()=>{
    await confirm('取消');assert.deepEqual(await download('取消视图删除'),[first,blank,renamed]);
  });
  await step('删除原视图，只保留校勘和通信副本，撤销后核对还原',async()=>{
    await open();await button('删除视图',manager).click();await confirm('确认删除');
    assert.deepEqual(await download('删除原视图'),[blank,renamed]);
    assert.equal(await current.inputValue(),blank.id);
    await history('撤销');assert.deepEqual(await download('撤销删除视图'),[first,blank,renamed]);
  });
  await step('重做删除，下载保存并复查输入未改变',async()=>{
    await history('重做');result=await download('两份新视图');
    assert.deepEqual(result,[blank,renamed]);
    assert.deepEqual(await readFile(input),original);
  });
  await step('返回首页，在新会话中重开下载副本',async()=>{
    await button('返回工作区首页').click();
    await button('返回首页',page.getByRole('dialog',{name:'未保存的修改'})).click();
    await button('新建项目').waitFor();
  });
  await openProject(join(dir,'两份新视图.mlproj'));
  await step('重开后在校勘图层引用叶宁和陈冬，检查共享记录与另一视图均未改变',async()=>{
    assert.equal(await current.inputValue(),blank.id);
    await button('展开「图层0」的内容').click();
    const region=page.getByRole('region',{name:'「图层0」的节点和关系'});
    await region.getByText('没有节点').waitFor();
    await button('编辑图层').click();
    const editor=page.getByRole('complementary',{name:'图层编辑器'});
    const record=editor.getByRole('combobox',{name:'引用已有对象'});
    const names=['叶宁','陈冬'];
    for(const name of names){
      await pick(record,name);
      await button('添加节点显示',editor).click();
      await region.getByRole('button',{name:new RegExp(name)}).waitFor();
    }
    await button('关闭编辑面板').click();
    const [changed,other]=await download('新视图引用已有节点');
    const nodes=changed.authoredDisplay.nodeDisplays;
    assert.deepEqual(nodes.map(node=>node.entityId),names.map(name=>before.records.find(item=>item.fields.name===name).id));
    assert.ok(nodes.every(node=>node.layerId===blank.authoredDisplay.layers[0].id));
    assert.deepEqual(other,renamed);
    assert.equal(changed.id,blank.id);
    blank=changed;
    await page.mouse.move(5,5);
    // Saving can finish while the previous, stationary camera still shows
    // the first node. Wait for a frame of the new projection before checking
    // the initial fit. The separate geometry assertion still checks both IDs.
    await checkCanvasCount(page,nodes.length);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    const frame=await inspectLayer(page,{...before,views:[blank,other]},blank.authoredDisplay.layers[0].name);
    await writeFile(join(dir,'新视图初次布局.json'),JSON.stringify(frame,null,2));
    assert.deepEqual(frame.errors,[]);
    assert.deepEqual(frame.nodes.filter(node=>node.inside).map(node=>node.name),names,
      '首次编排的两个独立节点应直接出现在新视图内');
  });
  for(const name of ['叶宁','陈冬'])await step('在新视图的画布直接点选'+name,async()=>{
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    const frame=await inspectLayer(page,{...before,views:[blank,renamed]},blank.authoredDisplay.layers[0].name);
    const marker=frame.nodes.find(node=>node.name===name&&node.inside);
    assert.ok(marker,'画布内应有'+name+'的节点显示');
    await page.mouse.click(marker.x,marker.y);
    await page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name,exact:true}).waitFor();
  });
  await step('切换到重命名的通信副本，重新显示人物层，检查共享内容',async()=>{
    await switchTo(updated);
    await button('显示「人物」').click();await button('隐藏「人物」').waitFor();
    assert.deepEqual(await download('重开后显示人物'),[blank,{...first,id:renamed.id,label:updated}]);
    assert.deepEqual(await readFile(source),original);
  });
}
