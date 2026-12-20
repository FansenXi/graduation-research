import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {contrast,inkContrast} from './ink.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step,dir}=ctx,{center,heading,count}=readingMap(ctx);
  const naming=page.getByRole('dialog',{name:'命名连线'});
  const adding=page.getByRole('dialog',{name:'再加一种关系'});
  const [a,b,...others]=['林澄','方岳','易岚','仓库火灾','匿名来信'];
  const names=[a,others[0],b,...others.slice(1)];
  const log=[];
  let original;
  const save=async name=>{
    const w=await download(ctx,name);await button('关闭项目文件').click();return w;
  };
  const measure=async stage=>{
    await settle(page);
    const sample=await page.evaluate(()=>{
      const debug=window.__spatialDebug;
      return {camera:debug.snapshot().camera,nodes:debug.diagnose().nodes
        .filter(n=>n.kind==='record'&&n.frame?.visible)
        .map(({entityId,renderId,screen})=>({entityId,renderId,x:screen.x,y:screen.y}))};
    });
    assert.equal(sample.nodes.length,names.length);
    for(const n of sample.nodes){
      n.name=original.records.find(r=>r.id===n.entityId).fields.name;
      const p=log[0]?.nodes.find(p=>p.renderId===n.renderId);
      assert.ok(!log.length||p,'同一处显示的身份不变');
      n.shift=p?Math.hypot(n.x-p.x,n.y-p.y):0;
    }
    const offset=ids=>Math.max(...sample.nodes.filter(n=>ids.includes(n.name)).map(n=>n.shift));
    const summary={stage,ends:offset([a,b]),others:offset(others)};
    console.log(JSON.stringify(summary));
    log.push({...summary,...sample});
    await writeFile(join(dir,'positions.json'),JSON.stringify(log,null,2));
  };
  const connect=async (start,end)=>{
    await settle(page);await page.mouse.click(...await center(start));
    await heading(start).waitFor();await button('连线').click();
    await page.getByText('起点：'+start,{exact:true}).waitFor();
    await page.mouse.click(...await center(end));
  };
  await step('从零建五个平级节点，记录所有点的初始屏幕位置',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const outline=page.getByRole('dialog',{name:'添加大纲'});
    await outline.getByLabel('大纲内容').fill(names.join('\n'));
    await button('添加',outline).click();await heading(a).waitFor();
    await button('适配视图').click();await count(names.length);
    original=await save('连线前');await measure('原图');
  });
  const ratios=[];
  await step('选中一人，测量同一层其余四个节点的名称和标记对比度',async()=>{
    await page.mouse.click(...await center(a));await heading(a).waitFor();
    await page.mouse.move(5,10);await settle(page);
    const rect=await page.locator('.spatial-canvas-host canvas:visible').first().boundingBox();
    for(const n of log[0].nodes.filter(n=>n.name!==a)){
      const text=page.locator('main .spatial-label:visible .spatial-label-text').filter({hasText:n.name});
      const title=await contrast(page,text);
      const clip={x:Math.round(rect.x+n.x)-12,y:Math.round(rect.y+n.y)-12,width:24,height:24};
      const marker=await inkContrast(page,await page.screenshot({clip}));
      ratios.push({name:n.name,title,marker});
    }
    await writeFile(join(dir,'peers.json'),JSON.stringify(ratios,null,2));
    console.log('peer min',Math.min(...ratios.map(n=>n.title)),Math.min(...ratios.map(n=>n.marker)));
  });
  await step('从连线工具点到第二行，输入关系名称',async()=>{
    await connect(a,b);
    await naming.getByLabel('连线名称').fill('委托调查');
    await measure('命名');
  });
  await step('保存第一条关系，退出连线，检查两端和旁观节点',async()=>{
    await button('保存名称',naming).click();await naming.waitFor({state:'hidden'});
    await button('退出连线').click();
    await page.locator('[data-relation-caption]:visible').filter({hasText:'委托调查'}).waitFor();
    await measure('第一条关系');
  });
  await step('反向连线，给同一对人补充另一个判断',async()=>{
    await connect(b,a);await button('自定义名称',adding).click();
    await adding.getByLabel('类型名称').fill('隐瞒身份');
    await button('确认添加',adding).click();await adding.waitFor({state:'hidden'});
    await page.locator('[data-relation-caption]:visible').filter({hasText:'隐瞒身份'}).waitFor();
    await measure('第二种语义');
    const w=await save('两种语义');
    assert.deepEqual(config(w).layers,config(original).layers);
    assert.deepEqual(config(w).nodeDisplays,config(original).nodeDisplays);
    assert.equal(w.relations.length,1);assert.equal(w.relations[0].mailuoSemantics.items.length,2);
  });
  // Drawing and naming are separate history entries. The generic line
  // between them has ordinary roles and no named semantic items yet.
  for(const [command,n] of [['撤销',1],['撤销','连线'],['撤销',0],['重做','连线'],['重做',1],['重做',2]]){
    await step(command+'至'+(n==='连线'?'未命名连线':n+' 种语义')+'，核对所有显示的位置、名称和身份',async()=>{
      await button(command).click();await page.getByRole('status').filter({hasText:'已'+command}).waitFor();
      const w=await save(command+n);
      assert.deepEqual(config(w).nodeDisplays,config(original).nodeDisplays);
      assert.equal(w.relations.length,n===0?0:1);
      assert.equal(config(w).relationDisplays.length,w.relations.length);
      if(n==='连线')assert.match(w.relations[0].typeId,/^relation\.default\./);
      else assert.equal(w.relations[0]?.mailuoSemantics?.items.length??0,n);
      await measure(command+n);
    });
  }
  await step('从文件菜单返回首页，再从最近项目打开，所有点仍停在原来的位置',async()=>{
    const session=new URL(page.url()).searchParams.get('project-session');assert.ok(session);
    const home=page.getByRole('region',{name:'项目',exact:true});
    await button('返回工作区首页').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});
    await warning.or(home).first().waitFor();
    if(await warning.isVisible())await button('返回首页',warning).click();
    await home.locator('.project-row__open[href*="'+session+'"]').click();
    await button('适配视图').waitFor();
    await page.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot().animating);
    await page.locator('[data-relation-caption]:visible').filter({hasText:'隐瞒身份'}).waitFor();
    await measure('最近项目');
  });
  const x=page.getByRole('spinbutton',{name:'横坐标',exact:true});
  let intended;
  await step('重开后用坐标框移动其中一人，确认转为手动排布',async()=>{
    await page.mouse.click(...await center(a));await heading(a).waitFor();
    await button('移动此节点显示').click();await x.waitFor();
    const start=await x.inputValue();assert.ok(start);
    intended=Number(start)+17;
    await x.fill(String(intended));await x.press('Tab');
    await button('移动并转为手动排布').click({timeout:6000});
    await button('移动并转为手动排布').waitFor({state:'hidden'});
    await settle(page);
  });
  await step('核对移动结果，另外四个节点及两种语义保持不变',async()=>{
    const w=await save('移动林澄');
    const id=w.records.find(r=>r.fields.name===a).id;
    const view=config(w);
    assert.equal(view.layers[0].mailuoLayoutMode,'manual');
    assert.equal(view.nodeDisplays.find(n=>n.entityId===id).position.x,intended);
    assert.equal(w.relations[0].mailuoSemantics.items.length,2);
    const points=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.filter(n=>n.kind==='record').map(n=>[n.renderId,n.screen.x,n.screen.y]));
    for(const old of log[0].nodes){
      const [,px,py]=points.find(([id])=>id===old.renderId);
      const delta=Math.hypot(px-old.x,py-old.y);
      assert.ok(old.name===a?delta>1:delta<1,old.name+' 位移 '+delta);
    }
  });
  await step('撤销坐标操作，回到连线后的自动排布',async()=>{
    await button('撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const w=await save('撤销位置');
    assert.deepEqual(config(w).nodeDisplays,config(original).nodeDisplays);
    await measure('撤销移动');
  });
  for(const n of ratios){
    assert.ok(n.title>=4.5,n.name+' 名称对比度 '+n.title);
    assert.ok(n.marker>=3,n.name+' 标记对比度 '+n.marker);
  }
  for(const r of log)assert.ok(Math.max(r.ends,r.others)<1,r.stage+'后出现非用户请求的节点位移，见 positions.json');
}
