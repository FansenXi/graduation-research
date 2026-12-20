// A mixed editing session from the home page. Timed actions use actual mouse
// and keyboard input. Diagnostics are read-only; screenshots occur after each
// operation group. The 50 ms budget is reported, not confused with functional success.
import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {activityProbe} from './editactivity-probe.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const {center,count,heading,panel}=readingMap(ctx);
  const measure=activityProbe(ctx);
  const root='冬季观测',a='行程安排',a1='集合地点',a2='返程路线',b='观测准备',b1='检查器材',b2='整理资料';
  const names=[root,a,a1,a2,b,b1,b2];
  const text=(value,selector)=>({kind:'text',value,selector});
  const btn=name=>({kind:'button',name});
  const label=name=>({kind:'label',name});
  const selected=name=>({kind:'selected',name});
  const geom=(n,visibleNames,added)=>({kind:'geometry',count:n,names:visibleNames,added});
  const both=(...all)=>({all});
  const either=(...any)=>({any});
  const pending={kind:'pending'};
  const click=(name,feedback,complete=feedback,scene=false)=>measure({name,event:'click',feedback,complete,scene},()=>button(name).click());
  const ready=()=>page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
  async function select(name){
    await settle(page);
    const xy=await center(name);
    return measure({name:'选中 · '+name,event:'click',feedback:selected(name),complete:both(selected(name),text(name,'[aria-label="选中节点操作"] h2, [aria-label="选中节点操作"] h3'))},()=>page.mouse.click(...xy));
  }
  async function add(anchor,action,name){
    await page.mouse.click(...await center(anchor));await heading(anchor).waitFor();
    await button(action).click();const input=page.getByLabel('主题名称',{exact:true});
    await input.fill(name);await input.press('Enter');await heading(name).waitFor();
    await button('适配视图').click();await settle(page);
  }

  await step('新建观测项目和三代主题，准备两条分支',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const input=page.getByLabel('名称',{exact:true});await input.fill(root);await input.press('Enter');
    await count(1);if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await settle(page);
    for(const args of [[root,'添加子主题',a],[a,'添加子主题',a1],[a1,'添加同级主题',a2],
      [a,'添加同级主题',b],[b,'添加子主题',b1],[b1,'添加同级主题',b2]])await add(...args);
    await count(7);
  });
  await step('点击选中行程分支',async()=>{await select(a);await heading(a).waitFor();});
  const collapsed=[root,a,b,b1,b2];
  await step('折叠行程分支，等待完整投影',async()=>{
    await click('折叠分支',either(pending,btn('展开分支')),both(btn('展开分支'),geom(5,collapsed)),true);
    await count(5);
  });
  await step('展开行程分支，恢复七个主题',async()=>{
    await click('展开分支',either(pending,btn('折叠分支')),both(btn('折叠分支'),geom(7,names)),true);
    await count(7);
  });
  await step('复制行程分支',async()=>{
    await click('复制副本',btn('粘贴副本'));
    assert.match(await button('粘贴副本').innerText(),/3/);
  });
  await step('选中观测准备并粘贴三项独立副本',async()=>{
    await select(b);
    await measure({name:'粘贴三项副本',event:'keydown',key:'v',scene:true,
      feedback:either({kind:'pending',selector:'.topic-paste[aria-label="粘贴副本"]'},text('已粘贴独立副本','[role="status"]')),
      complete:both(text('已粘贴独立副本','[role="status"]'),geom(10,names,3))},()=>page.keyboard.press('Control+v'));
    await button('适配视图').click();await settle(page);await count(10);await ready();
  });
  const field=page.locator('#field-name');
  await step('打开记录编辑，逐键输入新名称',async()=>{
    await select(b);
    await button('编辑记录',panel).click();
    await field.waitFor();
    await field.click();await page.keyboard.press('Control+a');
    const value='Equipment';
    for(let i=0;i<value.length;i++){
      const next=value.slice(0,i+1);
      const shown={kind:'value',selector:'#field-name',value:next};
      const final=i===value.length-1;
      await measure({name:'记录名称输入 · 第 '+(i+1)+' 键',event:'keydown',key:value[i],feedback:shown,
        scene:final,complete:final?both(shown,geom(10,[root,a,a1,a2,value,b1,b2])):shown},()=>page.keyboard.press(value[i]));
    }
    assert.equal(await field.inputValue(),value);
  });
  await step('结束名称输入，核对画布和选中记录',async()=>{
    await field.press('Tab');await ready();
    await button('关闭编辑面板').click();await heading('Equipment').waitFor();await settle(page);
  });
  await step('选中整理资料，打开移除显示的影响预览',async()=>{
    await select(b2);
    await click('移除选中显示',{kind:'visible',selector:'[aria-label="选区删除预览"]'},btn('确认移除显示'));
  });
  await step('确认移除一处显示',async()=>{
    await click('确认移除显示',either(pending,{kind:'hidden',selector:'[aria-label="选区删除预览"]'}),
      both({kind:'hidden',selector:'[aria-label="选区删除预览"]'},geom(9,[root,a,a1,a2,'Equipment',b1])),true);
    await count(9);await ready();
  });
  await step('撤销移除，恢复显示',async()=>{
    await click('撤销',either(pending,text('已撤销','[role="status"]')),
      both(text('已撤销','[role="status"]'),geom(10,[root,a,a1,a2,'Equipment',b1,b2])),true);
    await count(10);await ready();
  });
  await step('重做移除，再撤销以保留完整分支',async()=>{
    await click('重做',either(pending,text('已重做','[role="status"]')),
      both(text('已重做','[role="status"]'),geom(9,[root,a,a1,a2,'Equipment',b1])),true);
    await count(9);await ready();
    await click('撤销',either(pending,text('已撤销','[role="status"]')),
      both(text('已撤销','[role="status"]'),geom(10,[root,a,a1,a2,'Equipment',b1,b2])),true);
    await count(10);await ready();
  });
  await step('新建手动排布图层',async()=>{
    await click('新建图层',{kind:'visible',selector:'[aria-label="图层编辑器"]'});
    await page.getByRole('textbox',{name:'新图层名称',exact:true}).fill('现场手记');
    await page.getByLabel('默认为节点自动选择最优位置').uncheck();
    await click('添加图层',either(pending,btn('选择「现场手记」')),
      both(btn('选择「现场手记」'),{kind:'request',operation:'commit-layer-action'}));
    await page.getByRole('combobox',{name:'正在编辑的图层'}).locator('option:checked').filter({hasText:'现场手记'}).waitFor({state:'attached'});
    await button('关闭编辑面板').click();await settle(page);
  });
  await step('隐藏原图层，进入新图层建点',async()=>{
    await button('隐藏「图层0」').click();
    await button('显示「图层0」').waitFor();
    await button('隐藏「现场手记」').waitFor();
    await ready();
    await click('画布建点',{kind:'pressed',name:'画布建点'});await settle(page);
  });
  const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
  const input=page.getByRole('textbox',{name:'节点名称'});
  const manual=['天气记录','时间记录','现场照片'],points=[];
  for(const [i,title] of manual.entries()){
    await step('画布建点 · '+title,async()=>{
      const box=await canvas.boundingBox();
      const x=box.x+box.width*[.28,.52,.75][i],y=box.y+box.height*[.33,.67,.35][i];
      points.push({x,y});
      const form={kind:'visible',selector:'form[aria-label="新建节点"] input'};
      await measure({name:'画布落点 · '+title,event:'click',feedback:form,complete:form},()=>page.mouse.click(x,y));
      await input.click();
      const typed={kind:'value',selector:'form[aria-label="新建节点"] input',value:title};
      await measure({name:'画布名称输入 · '+title,event:'input',feedback:typed,complete:typed},()=>page.keyboard.insertText(title));
      const expected=both({kind:'hidden',selector:'form[aria-label="新建节点"]'},label(title),geom(i+1,manual.slice(0,i+1),1));
      await measure({name:'创建画布节点 · '+title,event:'keydown',key:'Enter',scene:true,
        feedback:either({kind:'pendingNode',name:title},label(title)),complete:expected},()=>input.press('Enter'));
      await count(i+1);await ready();await settle(page);
    });
  }
  await step('退出建点，连接天气记录与时间记录',async()=>{
    await page.keyboard.press('Escape');await click('连线',{kind:'visible',selector:'[aria-label="连线工具"]'});
    await page.getByText('请选择起点。',{exact:true}).waitFor();
    let xy=await center(manual[0]);
    await measure({name:'关系起点',event:'click',feedback:text('起点：'+manual[0]),complete:text('起点：'+manual[0])},()=>page.mouse.click(...xy));
    xy=await center(manual[1]);
    const linking=await measure({name:'关系终点',event:'click',scene:true,
      feedback:either(text('正在核对端点','[aria-label="连线工具"]'),text('正在处理连线','[aria-label="连线工具"]'),text('已建立关系','[role="status"]')),
      complete:both(text('已建立关系','[role="status"]'),geom(3,manual))},()=>page.mouse.click(...xy));
    if(process.env.MAILUO_REQUIRE_DIRECT_LINK==='1'){
      assert.deepEqual(linking.requests.map(r=>r.operation),['snapshot','commit-canvas-link']);
    }else if(process.env.MAILUO_REQUIRE_SHARED_CANVAS_READ==='1'){
      assert.deepEqual(linking.requests.map(r=>r.operation),['snapshot','preview-canvas-link','commit-canvas-link']);
    }
    // A committed blank link offers a separate optional naming operation.
    const naming=page.getByRole('dialog',{name:'命名连线'});
    await naming.waitFor();
    assert.deepEqual(await naming.getByRole('group',{name:'连线方向'}).locator('b').allTextContents(),manual.slice(0,2));
    await button('暂不命名',naming).click();await naming.waitFor({state:'hidden'});
    await ready();await button('退出连线').click();await settle(page);
  });
  await step('拖动天气记录，观察手势与最终落点',async()=>{
    await click('移动',{kind:'pressed',name:'移动'});await settle(page);
    const marker=page.locator('.spatial-label:visible').filter({has:page.getByText(manual[0],{exact:true})}).first();
    const renderId=await marker.getAttribute('data-render-id');
    const xy=await marker.evaluate(el=>{
      const n=window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===el.dataset.renderId);
      const c=document.querySelector('.spatial-canvas-host canvas').getBoundingClientRect();
      return {x:c.left+n.screen.x,y:c.top+n.screen.y};
    });
    await page.mouse.move(xy.x,xy.y);await page.mouse.down();
    const dx=40,dy=60;
    await measure({name:'手动拖动',event:'pointermove',from:xy,renderId,scene:true,
      feedback:{kind:'moved'},complete:{kind:'moved',final:true,dx,dy}},async()=>{
      await page.mouse.move(xy.x+dx,xy.y+dy,{steps:24});await page.mouse.up();
    });
    await ready();await page.getByText('已移动 1 个节点显示',{exact:true}).waitFor();await settle(page);
  });
  await step('下载并核对主题、图层、关系和手动落点',async()=>{
    await button('选择').click();const w=await download(ctx,'混合编辑结果');
    const layers=config(w).layers,all=config(w).nodeDisplays;
    assert.equal(layers.length,2);assert.equal(all.length,13);
    const manualLayer=layers.find(l=>l.name==='现场手记');assert.ok(manualLayer);
    assert.equal(layers.find(l=>l.name==='图层0')?.visible,false);
    assert.equal(manualLayer.visible,true);
    const inLayer=all.filter(n=>n.layerId===manualLayer.id);assert.equal(inLayer.length,3);
    assert.ok(inLayer.every(n=>n.fixed&&n.position));
    const geometry=await inspectLayer(page,w,'现场手记');
    assert.deepEqual(geometry.errors,[]);assert.deepEqual(geometry.missing,[]);
    for(const [i,name] of manual.entries()){
      const n=geometry.nodes.find(node=>node.name===name),point=points[i];
      assert.ok(n?.inside&&Math.hypot(n.x-point.x-(i===0?40:0),n.y-point.y-(i===0?60:0))<3,'画布落点不符：'+name);
    }
    assert.equal(geometry.relations.length,1);assert.equal(geometry.relations[0].hits,2);
    const byName=name=>w.records.filter(r=>r.fields.name===name);
    for(const name of manual)assert.equal(byName(name).length,1);
    assert.equal(byName('行程安排').length,2);assert.equal(byName('集合地点').length,2);assert.equal(byName('返程路线').length,2);
    assert.equal(w.relations.length,1);
    assert.deepEqual(w.relations[0].roles,{source:[byName(manual[0])[0].id],target:[byName(manual[1])[0].id]});
    const original=all.find(n=>n.entityId===byName('Equipment')[0].id);
    const copied=all.find(n=>n.entityId!==byName(a)[0].id&&n.mailuoParentDisplayId===original.id&&
      byName(a).some(r=>r.id===n.entityId));
    assert.ok(copied,'独立分支应挂在改名后的观测准备下');
    assert.equal(all.filter(n=>n.mailuoParentDisplayId===copied.id).length,2);
  });
}
