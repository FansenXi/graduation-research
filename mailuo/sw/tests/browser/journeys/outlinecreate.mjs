// node tests/browser/journeys/run.mjs outlinecreate /absolute/evidence 1440
// The runner opens the home page and records a screenshot after every step.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {config,download} from '../authoring/files.mjs';

// A pasted outline with several roots, three nested levels and ordinary list
// markers. The independent parent indices below are the expected forest.
const outline=`1. 城市观星
  - 观测准备
    - 确定地点
    - 清点器材
      - 双筒望远镜
      - 星图与红光灯
  - 天气预报
    - 查看云量
    - 记录温度

2. 出行安排
  - 交通
    - 查询末班车
    - 约定集合地点
  - 随身补给
    - 准备饮水
    - 回收垃圾
3. 记录与分享
  - 整理观测日志
  - 归档星空照片`;
const expected=[
  ['城市观星',null],['观测准备',0],['确定地点',1],['清点器材',1],
  ['双筒望远镜',3],['星图与红光灯',3],['天气预报',0],['查看云量',6],['记录温度',6],
  ['出行安排',null],['交通',9],['查询末班车',10],['约定集合地点',10],
  ['随身补给',9],['准备饮水',13],['回收垃圾',13],
  ['记录与分享',null],['整理观测日志',16],['归档星空照片',16],
];

function checkForest(workspace){
  const display=config(workspace),nodes=display.nodeDisplays;
  assert.equal(workspace.records.length,expected.length);
  assert.equal(nodes.length,expected.length);
  assert.equal(new Set(nodes.map(node=>node.id)).size,expected.length);
  assert.equal(new Set(nodes.map(node=>node.entityId)).size,expected.length);
  const records=new Map(workspace.records.map(record=>[record.id,record]));
  assert.deepEqual(nodes.map(node=>records.get(node.entityId)?.fields.name),expected.map(([name])=>name));
  assert.equal(new Set(nodes.map(node=>node.layerId)).size,1);
  assert.ok(display.layers.some(layer=>layer.id===nodes[0].layerId));
  for(const [i,[name,parent]] of expected.entries()){
    assert.equal(nodes[i].mailuoParentDisplayId,parent===null?undefined:nodes[parent].id,name+' 的上级');
  }
  assert.deepEqual(workspace.relations,[]);
  assert.deepEqual(display.relationDisplays,[]);
  assert.deepEqual(display.transitions??[],[]);
}

export async function run(ctx){
  const {page,button,step,dir,openProject}=ctx;
  const dialog=page.getByRole('dialog',{name:'添加大纲',exact:true});
  const text=dialog.getByRole('textbox',{name:'大纲内容',exact:true});
  const selected=page.getByRole('region',{name:'选中节点操作'});
  const heading=name=>selected.getByRole('heading',{name,exact:true});
  async function save(name){
    const workspace=await download(ctx,name);
    await button('关闭项目文件').click();
    return workspace;
  }
  async function openOutline(){
    await button('从大纲建图').click();
    await dialog.waitFor();
    await text.waitFor();
  }
  async function pasteOutline(){
    // Put the actual text on the browser clipboard using the control itself,
    // then exercise a real paste without changing any application state.
    await text.fill(outline);await text.focus();
    await page.keyboard.press('Control+a');await page.keyboard.press('Control+x');
    assert.equal(await text.inputValue(),'');
    await page.keyboard.press('Control+v');
    assert.equal(await text.inputValue(),outline);
  }
  async function history(action){
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
  }
  let blank,built;

  await step('从首页新建空白项目，下载空项目作为对照',async()=>{
    await button('新建项目').click();
    await button('从大纲建图').waitFor();
    blank=await save('空白对照');
    assert.equal(blank.records.length,0);
    assert.deepEqual(blank.relations,[]);
  });
  await step('粘贴跳级缩进，错误指出第三行且不能提交',async()=>{
    await openOutline();
    await text.fill('城市观星\n  观测准备\n      跳过一级');
    await dialog.getByRole('alert').filter({hasText:'第 3 行：'}).waitFor();
    assert.ok(await button('添加',dialog).isDisabled());
  });
  await step('取消错误输入，下载确认没有写入',async()=>{
    await button('取消',dialog).click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(await save('取消错误输入'),blank);
  });
  await step('粘贴多根多层的大纲并检查预览',async()=>{
    await openOutline();
    await pasteOutline();
    assert.ok(await button('添加',dialog).isEnabled());
    const preview=dialog.getByRole('region',{name:'大纲预览'});
    await preview.getByText('共 '+expected.length+' 个主题',{exact:true}).waitFor();
    const inputBox=await text.boundingBox(),previewBox=await preview.boundingBox();
    assert.ok(inputBox.width>=300&&previewBox.width>=300&&previewBox.x>=inputBox.x+inputBox.width,
      '桌面上的大纲输入和预览应并排，各自留足一列文字');
    const items=preview.getByRole('listitem');
    assert.equal(await items.count(),expected.length);
    const depths=[];
    for(const [i,[name,parent]] of expected.entries()){
      depths[i]=parent===null?1:depths[parent]+1;
      assert.equal(await items.nth(i).getAttribute('aria-label'),'第 '+depths[i]+' 级：'+name);
    }
  });
  await step('取消有效大纲，下载确认预览未写入',async()=>{
    await button('取消',dialog).click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(await save('取消有效大纲'),blank);
  });
  await step('确认一次建图，选中第一根主题并核对完整森林',async()=>{
    await openOutline();await pasteOutline();
    await button('添加',dialog).click();
    await dialog.waitFor({state:'hidden'});
    await heading(expected[0][0]).waitFor({timeout:30000});
    const label=page.locator('main .spatial-label[data-selected="true"]').filter({hasText:expected[0][0]});
    await label.waitFor({timeout:30000});
    built=await save('大纲建图');
    checkForest(built);
    assert.equal(await label.getAttribute('data-render-id'),
      JSON.stringify(['node-display',built.views[0].id,config(built).nodeDisplays[0].id]));
  });
  await step('一次撤销整份大纲，恢复空白项目',async()=>{
    await history('撤销');
    await button('从大纲建图').waitFor();
    assert.deepEqual(await save('撤销建图'),blank);
  });
  await step('一次重做整份大纲并保存项目',async()=>{
    await history('重做');
    const redone=await save('重做建图');
    checkForest(redone);
    assert.deepEqual(redone,built);
  });
  await step('返回首页，准备打开刚下载的项目',async()=>{
    await button('返回工作区首页').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});
    await warning.or(button('新建项目')).first().waitFor();
    if(await warning.isVisible())await button('返回首页',warning).click();
    await button('新建项目').waitFor();
  });
  await openProject(join(dir,'重做建图.mlproj'));
  await step('重开下载副本，核对名称、顺序、父子结构和零关系',async()=>{
    const reopened=await save('重开建图');
    checkForest(reopened);
    assert.deepEqual(reopened,built);
  });
}
