import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {readingMap,viewportCount} from './linked.mjs';

const outline=[
  '潮汐小镇','  人物','    返乡的插画师','    修船的旧友',
  '  场景','    旧灯塔','    渔港','    海堤',
  '  情节','    未寄出的信','    重逢与告别','    风暴前夜',
];
export async function run(ctx){
  const {page,step,button,dir}=ctx,{center,heading}=readingMap(ctx);
  const side=name=>page.getByRole('group',{name:name+'面板布局'});
  const left=page.getByRole('complementary',{name:'层级面板',exact:true});
  const right=page.getByRole('complementary',{name:'属性',exact:true});
  const home=page.getByRole('region',{name:'项目',exact:true});
  const state={};
  let original,session;
  const observe=()=>{
    const labels=window.capturedLayerNames=[];
    const observer=new MutationObserver(()=>{
      const label=document.querySelector('.canvas-status-layer strong')?.textContent;
      if(label&&labels.at(-1)!==label)labels.push(label);
    });
    observer.observe(document,{childList:true,subtree:true,characterData:true});
  };
  await page.addInitScript(observe);await page.evaluate(observe);
  async function place(name,command){
    await button('窗口').click();await button(command,side(name)).click();
  }
  async function save(name){
    const w=await download(ctx,name);await button('关闭项目文件').click();return w;
  }
  async function frame(name){
    await settle(page);const inside=await viewportCount(page,outline.length);
    const geometry=await inspectLayer(page,original,config(original).layers[0].name);
    const panels=await Promise.all([left,right].map(async panel=>{
      if(!await panel.isVisible())return {place:'hidden'};
      return {place:await panel.getAttribute('data-placement'),rect:await panel.boundingBox()};
    }));
    const layers=await page.evaluate(()=>window.capturedLayerNames);
    const item={panels,inside,canvas:geometry.canvas,camera:geometry.camera,layers};
    state[name]=item;await writeFile(join(dir,'layout.json'),JSON.stringify(state,null,2));
    return item;
  }
  function unchanged(before,after){
    assert.deepEqual(after.panels,before.panels);
    assert.equal(after.inside,before.inside);
    assert.deepEqual(after.canvas,before.canvas);
    for(const key of ['distance','yaw','pitch'])assert.ok(Math.abs(after.camera[key]-before.camera[key])<.002,key);
    assert.ok(Math.hypot(...before.camera.target.map((n,i)=>n-after.camera.target[i]))<.002,'camera target');
    assert.ok(!after.layers.includes('图层已隐藏'),JSON.stringify(after.layers));
  }
  async function leave(){
    await button('返回工作区首页').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});
    await warning.or(home).first().waitFor();
    if(await warning.isVisible())await button('返回首页',warning).click();
    await home.waitFor();
  }
  async function resume(){
    await home.locator('.project-row__open[href*="'+session+'"]').click();
    await button('适配视图').waitFor();
    await page.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot().animating);
    await settle(page);
  }
  const selected='风暴前夜';
  await step('从零建立十二个主题，选中靠近画布边缘的末级主题',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    await dialog.getByLabel('大纲内容').fill(outline.join('\n'));await button('添加',dialog).click();
    await dialog.waitFor({state:'hidden'});await button('适配视图').click();await settle(page);
    original=await save('原稿');session=new URL(page.url()).searchParams.get('project-session');assert.ok(session);
    await page.mouse.click(...await center(selected));await heading(selected).waitFor();
    await frame('initial');
  });
  await step('关闭两侧面板，主动适配完整画布',async()=>{
    await place('层级','关闭');await place('属性','浮动');await button('关闭属性面板').click();
    await button('适配视图').click();await settle(page);
    const first=await frame('wide');
    assert.equal(first.inside,outline.length);assert.ok(first.panels.every(p=>p.place==='hidden'));
  });
  await step('返回首页，找到刚才编辑的本机稿件',leave);
  await step('从最近项目打开，对照面板位置、画布尺寸、镜头和视野内的节点数',async()=>{
    await resume();unchanged(state.wide,await frame('reopened'));
  });
  await step('浮出属性面板，移到自定位置，再手动放大画布',async()=>{
    await place('属性','浮动');await heading(selected).waitFor();
    const handle=right.locator('.floating-frame-handle'),box=await handle.boundingBox();
    const x=box.x+65,y=box.y+12;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-109,y+53,{steps:10});await page.mouse.up();
    const canvas=await page.locator('.spatial-canvas-host canvas:visible').first().boundingBox();
    await page.mouse.move(canvas.x+canvas.width*.32,canvas.y+canvas.height*.5);
    await page.mouse.wheel(0,-244);await page.waitForTimeout(950);
    const moved=await frame('moved');
    assert.ok(Math.abs(moved.panels[1].rect.x-(box.x-109))<4);
    assert.ok(moved.camera.distance<state.wide.camera.distance);
  });
  await step('重开后保留浮窗位置和手动缩放，再恢复默认布局',async()=>{
    await leave();await resume();
    unchanged(state.moved,await frame('movedReopened'));
    await heading(selected).waitFor();
    await button('窗口').click();await button('恢复默认布局').click();await left.waitFor();await right.waitFor();
    const restored=await frame('default');assert.ok(restored.panels.every(p=>p.place==='docked'));
  });
  await step('再次进入后保持默认布局，导出核对内容未变',async()=>{
    await leave();await resume();
    unchanged(state.default,await frame('defaultReopened'));
    assert.deepEqual(await save('复查稿'),original);
  });
}
