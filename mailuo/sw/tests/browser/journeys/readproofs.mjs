import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {observe} from '../reader-journey.mjs';
import {config,load,download,measure,settle} from '../authoring/files.mjs';
import {archive,workshop,names,papers,root,paths} from '../authoring/plan.mjs';

export async function run(ctx){
  const {page,step,openProject,button,dir}=ctx;
  page.setDefaultTimeout(30000);
  const original=await load(process.env.AUTHOR_INPUT);
  const c=config(original),levels=c.layers.map(l=>l.id);
  assert.deepEqual([original.records.length,c.nodeDisplays.length,original.relations.length,c.relationDisplays.length,c.transitions.length],[37,37,44,44,18]);
  await openProject(process.env.AUTHOR_INPUT,{read:true});
  const frames=[];
  async function frame(key){
    await page.mouse.move(5,100);
    await page.waitForTimeout(850);
    await settle(page);
    const scene=await page.evaluate(observe);
    frames.push({key,...scene});
    await writeFile(join(dir,'reading.json'),JSON.stringify(frames,null,2));
    return scene;
  }
  function focus(scene,level,name){
    assert.equal(scene.mode,'俯视');
    assert.equal(scene.current,levels[level]);
    assert.equal(scene.selection,name);
    const here=scene.points.filter(n=>n.layer===scene.current);
    assert.equal(here.length,[1,24,12][level]);
    const target=here.find(n=>n.selected);
    assert.ok(target.inside&&target.title&&!target.clipped,'选中的标题应完整可见');
    const others=scene.titles.filter(t=>t.layer!==scene.current);
    const destinations=paths.filter(p=>p[1]===name).map(p=>p[3]);
    assert.equal(scene.links,destinations.length?1:0);
    assert.equal(others.length,scene.links);
    if(destinations.length)assert.ok(destinations.includes(others[0].name));
  }
  let stack;
  await step('第一次打开成品，逐层查看总览、分册与复核档案',async()=>{
    if(await button('预览').isVisible())await button('预览').click();
    await button('逐层展开').click();
    stack=await frame('展开');
    assert.equal(stack.points.length,37);
    assert.equal(stack.points.filter(n=>n.inside).length,37);
    for(const [layer,labels] of [[workshop,names],[archive,papers]]){
      const report=await measure(ctx,original,layer,layer===workshop?'flow':'documents');
      assert.deepEqual(report.nodes.map(n=>n.name).sort(),[...labels].sort());
      assert.ok(report.nodes.every(n=>n.inside));
    }
  });
  await step('在画布上点中塔顶，进入俯视',async()=>{
    const p=stack.points.find(n=>n.layer===levels[0]);
    await page.mouse.click(p.x,p.y);await settle(page);
    await button('俯视').click();
    focus(await frame('总览'),0,root);
  });
  await step('沿高亮路线进入分册的定稿节点',async()=>{
    const next=frames.at(-1).next;
    await button('向下读').click();focus(await frame('分册'),1,next);
  });
  let previous,child;
  await step('在另一分册点选复校，核对它通往对应的勘误表',async()=>{
    const report=await measure(ctx,original,workshop,'current');
    const p=report.nodes.find(p=>p.name==='命题复校');
    assert.ok(p.inside);
    await page.mouse.click(p.x,p.y);
    const current=await frame('命题复校');
    previous=p.name;child='命题勘误表';
    focus(current,1,previous);
    assert.equal(current.next,child);
  });
  await step('进入勘误表，确认末层没有下一步',async()=>{
    await button('向下读').click();focus(await frame('勘误表'),2,child);
    assert.ok(await button('向下读').isDisabled());
  });
  await step('沿来路返回回到刚才的复校节点',async()=>{
    await button('沿来路返回').click();focus(await frame('返回'),1,previous);
  });
  await step('切回逐层展开，确认选择没有丢失',async()=>{
    await button('逐层展开').click();
    const scene=await frame('恢复展开');
    assert.equal(scene.selection,previous);assert.equal(scene.points.length,37);
  });
  await step('进入编辑，核对阅读未改写任何坐标、端点和显隐',async()=>{
    await button('进入编辑').click();await button('预览').waitFor();
    const saved=await download(ctx,'阅读后');
    assert.deepEqual(saved,original);
  });
}
