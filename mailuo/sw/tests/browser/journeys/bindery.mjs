import assert from 'node:assert/strict';
import {openInput,download,measure,config,settle} from '../authoring/files.mjs';
import {strands,cross,checks,archive,workshop} from '../authoring/plan.mjs';

export async function run(ctx){
  const {step,button,page}=ctx;
  const initial=await openInput(ctx);
  const layer=process.env.AUTHOR_EDGES==='checks'?archive:workshop;
  const edges={strands,cross,checks,newton:cross.slice(0,5)}[process.env.AUTHOR_EDGES];
  assert.ok(edges,'Choose strands, cross, checks or newton');
  let points;
  await step('定位已保存的图层，核对落点与可见范围',async()=>{
    await button('选择「'+layer+'」').click();
    await button('适配视图').click();await page.waitForTimeout(900);
    const geometry=await measure(ctx,initial,layer,'before');
    assert.ok(geometry.nodes.every(p=>p.inside));
    points=new Map(geometry.nodes.map(p=>[p.name,p]));
  });
  const tap=async name=>{
    const p=points.get(name);
    assert.ok(p?.inside,'画布上找不到 '+name);
    await page.mouse.click(Math.round(p.x),Math.round(p.y));
  };
  const ready=page.getByText('请选择起点。',{exact:true});
  await step('在画布上试选起点，取消后继续连线',async()=>{
    await button('连线').click();
    // The tool adopts a previously selected node as its starting point.
    await ready.or(page.locator('.canvas-link-status__origin')).waitFor();
    if(await button('取消起点（继续连线）').isVisible())await button('取消起点（继续连线）').click();
    await ready.waitFor();
    await tap(edges[0][0]);
    await button('取消起点（继续连线）').click();
    await ready.waitFor();
  });
  for(const [a,b] of edges){
    await step(a+' → '+b,async()=>{
      await tap(a);await page.getByText('起点：'+a,{exact:true}).waitFor({timeout:5000});
      await tap(b);
      // A blank canvas link is committed automatically and then offers a
      // name. Leave it unnamed so this journey can continue drawing.
      const naming=page.getByRole('dialog',{name:'命名连线'});
      await naming.waitFor();
      await button('暂不命名',naming).click();
      await naming.waitFor({state:'hidden'});
      await ready.waitFor();
      await page.getByText(/已建立关系/).first().waitFor({timeout:5000});
      await settle(page);
    });
  }
  await step('退出连线，撤销最后一条关系',async()=>{
    await button('退出连线').click();
    await button('撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const w=await download(ctx,'undone');
    checkLinks(initial,w,edges.slice(0,-1),layer);
    if(await button('关闭项目文件').isVisible())await button('关闭项目文件').click();
  });
  let report;
  await step('重做并下载，逐条核对方向、分支和可点击区域',async()=>{
    await button('重做').click();
    await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    const w=await download(ctx,'edges');
    checkLinks(initial,w,edges,layer);
    if(await button('关闭项目文件').isVisible())await button('关闭项目文件').click();
    await page.mouse.move(5,80);
    report=await measure(ctx,w,layer,'after');
    assert.ok(report.nodes.every(n=>n.inside));
    assert.equal(report.relations.length,config(w).relationDisplays.filter(d=>d.layerId===report.layerId).length);
    assert.deepEqual(report.relations.filter(r=>r.hits!==2).map(r=>r.relationId),[]);
  });
  await step('在画布上点击新连线，打开关系详情',async()=>{
    const hit=report.relations.slice(-edges.length).find(r=>r.click);
    assert.ok(hit,'没有可单独点选的连线');
    await page.mouse.click(hit.click.x,hit.click.y);
    await page.getByRole('region',{name:'关系详情'}).waitFor({timeout:5000});
  });
}

function checkLinks(initial,w,pairs,layer){
  const c=config(w),before=config(initial),id=c.layers.find(l=>l.name===layer).id;
  assert.deepEqual(w.records,initial.records);
  assert.deepEqual(c.nodeDisplays,before.nodeDisplays);
  const existing=new Set(initial.relations.map(r=>r.id));
  assert.deepEqual(w.relations.filter(r=>existing.has(r.id)),initial.relations);
  const added=w.relations.filter(r=>!existing.has(r.id));
  assert.equal(added.length,pairs.length);
  assert.equal(c.relationDisplays.length,before.relationDisplays.length+pairs.length);
  const record=name=>w.records.find(r=>r.fields.name===name).id;
  for(const [a,b] of pairs){
    const relation=added.find(r=>r.roles.source?.[0]===record(a)&&r.roles.target?.[0]===record(b));
    assert.ok(relation,'未保存正确的起止方向 '+a+' → '+b);
    const display=c.relationDisplays.find(d=>d.relationId===relation.id&&d.layerId===id);
    assert.equal(display?.branches.length,2);
    for(const [role,name] of [['source',a],['target',b]]){
      const branch=display.branches.find(branch=>branch.role===role);
      assert.equal(branch?.participantId,record(name));
      assert.ok(c.nodeDisplays.some(n=>n.id===branch.nodeDisplayId&&n.layerId===id&&n.entityId===record(name)));
    }
  }
}
