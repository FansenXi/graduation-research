import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';

export const run=ctx=>scenario(ctx,false);
export async function scenario(ctx,share){
  const {page,step,button}=ctx;
  const outline=share?'周六茶会分工\n  小周\n    采购茶叶\n    布置茶席\n  小夏\n    准备茶点\n  小杨\n    发送邀请\n    接待来宾':
    '春日茶会分工\n  小夏\n    采购茶叶\n    布置茶席\n  小林\n    制作茶点\n    冲泡茶水\n  小周\n    发送邀请\n    接待来宾';
  let initial;
  const save=async name=>{const value=await download(ctx,name);await button('关闭项目文件').click();return value;};
  const frame=w=>inspectLayer(page,w,config(w).layers[0].name);
  await step(`建立茶会分工图并连接${share?'小夏':'小周'}与布置茶席`,async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});await dialog.getByLabel('大纲内容').fill(outline);await button('添加',dialog).click();
    await settle(page);initial=await save('茶会初始图');
    const scene=await frame(initial),source=scene.nodes.find(n=>n.name===(share?'小夏':'小周')),target=scene.nodes.find(n=>n.name==='布置茶席');
    assert.ok(source?.inside&&target?.inside);await page.mouse.click(source.x,source.y);await button('连线').click();await page.mouse.click(target.x,target.y);
    const naming=page.getByRole('dialog',{name:'命名连线'});await naming.waitFor();await naming.getByLabel('连线名称').fill('共同负责');await button('保存名称',naming).click();await naming.waitFor({state:'hidden'});await button('退出连线').click();
  });
  await step('未选中时标题靠近自己的线，避开发送邀请',async()=>{
    const canvas=await page.locator('.spatial-canvas-host canvas').first().boundingBox();await page.mouse.click(canvas.x+canvas.width*.5,canvas.y+canvas.height*.68);await settle(page);
    assert.ok(!(await page.evaluate(()=>window.__spatialDebug.snapshot().selectedId)),'空白点击应清除节点选中');
    const label=page.locator('[data-authored-edge-label]').filter({hasText:'共同负责'});await label.first().waitFor({state:'visible'});
    const saved=await save('茶会已命名');const display=config(saved).relationDisplays.find(d=>saved.relations.some(r=>r.id===d.relationId&&r.mailuoSemantics?.items.some(i=>saved.schema.relationTypes.find(t=>t.id===i.relationTypeId)?.label==='共同负责')));
    assert.ok(display);const rect=await label.first().boundingBox();const scene=await page.evaluate(()=>window.__spatialDebug.diagnose());
    const nodes=new Map(scene.nodes.map(n=>[n.renderId,n.screen]));const view=saved.views[0].id;
    const toScreen=id=>nodes.get(JSON.stringify(['node-display',view,id]));
    const hub=d=>nodes.get(JSON.stringify(['relation-display',view,d.id]));
    const point={x:rect.x+rect.width/2-canvas.x,y:rect.y+rect.height/2-canvas.y};
    const distance=(p,a,b)=>{const dx=b.x-a.x,dy=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy)};
    const own=Math.min(...display.branches.map(b=>distance(point,hub(display),toScreen(b.nodeDisplayId))));
    const others=config(saved).relationDisplays.filter(d=>d.id!==display.id&&hub(d)).flatMap(d=>d.branches.map(b=>toScreen(b.nodeDisplayId)).filter(Boolean).map(p=>distance(point,hub(d),p)));
    const displays=config(saved).nodeDisplays;
    for(const node of displays){
      if(!node.mailuoParentDisplayId)continue;
      const a=toScreen(node.mailuoParentDisplayId),b=toScreen(node.id);if(!a||!b)continue;
      let previous=a;
      for(let step=1;step<=16;step++){
        const t=step/16,k=t*t*(3-2*t),next={x:a.x+(b.x-a.x)*(.75*t+.25*k),y:a.y+(b.y-a.y)*k};
        others.push(distance(point,previous,next));previous=next;
      }
    }
    assert.ok(own<45,`离自身连线 ${own}px`);assert.ok(others.every(d=>d+1>=own),`标题离其他分支更近: ${own} / ${Math.min(...others)}`);
  });
}
