import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {settle,download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,dir,step,button,openProject}=ctx;
  const ms='《原理》付印手稿',hand='手稿上的三种手迹',print='皇家学会决定印刷',light='宣读与转递光学答复';
  const reader=page.getByRole('region',{name:'记录内容'}),heading=name=>reader.getByRole('heading',{name,exact:true});
  const layer=name=>button('查看「'+name+'」图层');
  const contents=page.getByRole('region',{name:'「'+hand+'」的节点和关系'});
  const back=button('返回上一视点');
  const state=()=>page.evaluate(()=>{
    const debug=window.__spatialDebug;
    return {camera:debug.snapshot().camera,nodes:debug.diagnose().nodes.filter(n=>n.kind==='record'&&n.frame?.visible)
      .map(n=>({key:n.renderId,x:n.screen.x,y:n.screen.y})).sort((a,b)=>a.key.localeCompare(b.key))};
  });
  const select=async id=>{
    await settle(page);
    const xy=await page.evaluate(id=>{
      const b=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const n=window.__spatialDebug.diagnose().nodes.find(n=>n.kind==='record'&&n.frame?.visible&&n.entityId===id&&n.screen.inFront);
      return n&&[b.x+n.screen.x,b.y+n.screen.y];
    },id);
    assert.ok(xy);await page.mouse.click(...xy);await page.mouse.move(5,100);
  };
  const check=async(name,title)=>{
    await page.waitForFunction(label=>document.querySelector('button[aria-current="true"][aria-label="'+label+'"]'), '查看「'+name+'」图层',{timeout:6000});
    await settle(page);
    if(title)await heading(title).waitFor({timeout:4500});
    else assert.equal(await reader.getByRole('heading',{level:2}).count(),0);
  };
  let before,entry,baseline;
  await openProject('newton',{read:true});
  await step('点初版，从正文沿着同一条记录进入印刷决定',async()=>{
    await select('r:principia');
    if(await button('详情').getAttribute('aria-expanded')!=='true')await button('读正文').click();
    await heading('《原理》1687 初版').waitFor();
    await button('在「从观测到出版」中查看 · 《原理》：写作与付印').click();await settle(page);
    await button('在「《原理》从手稿到初版」中查看 · 皇家学会决定印刷').click();await settle(page);
    baseline=await download(ctx,'打开目录前');
  });
  await step('选中手稿，打开层级，记录原镜头和四个节点',async()=>{
    await select('r:ms69');await heading(ms).waitFor();
    if(!await layer(hand).isVisible())await button('层级').click();
    await check(print,ms);
    before=await state();assert.equal(before.nodes.length,4);
  });
  await step('点三角展开目录，核对没有换层、移动镜头或更换手稿',async()=>{
    await button('展开「'+hand+'」的内容').click();await contents.waitFor();
    await check(print,ms);assert.deepEqual(await state(),before);
    await button('收起「'+hand+'」的内容').click();await contents.waitFor({state:'hidden'});
  });
  await step('直接点层名，看见另一层的五个节点，保持同一手稿',async()=>{
    await layer(hand).click();await check(hand,ms);
    entry=await state();assert.equal(entry.nodes.length,5);
    assert.ok(!await contents.isVisible());
  });
  await step('进入未展示手稿的光学层，不替读者选一篇文章',async()=>{
    await layer(light).click();await check(light);
    const optics=await state();
    assert.equal(optics.nodes.length,5);
    assert.notDeepEqual(optics.nodes.map(n=>n.key),entry.nodes.map(n=>n.key));
    await layer(light).click();await check(light);
  });
  await step('沿来路返回两次，恢复原记录和镜头，核对项目没有被改写',async()=>{
    await back.click();await check(hand,ms);
    await back.click();await check(print,ms);
    const actual=await state();
    await writeFile(join(dir,'layers.json'),JSON.stringify({before,entry,actual}));
    assert.deepEqual(actual.nodes.map(n=>n.key),before.nodes.map(n=>n.key));
    for(const [i,n] of actual.nodes.entries())assert.ok(Math.hypot(n.x-before.nodes[i].x,n.y-before.nodes[i].y)<1.5);
    assert.deepEqual(await download(ctx,'按原路返回后'),baseline);
  });

  const relation=page.getByRole('region',{name:'关系详情'});
  const trace=page.locator('[data-relation-trace]');
  let hub;
  await step('在三方交汇处悬停，核对三条分支同时亮起，移开后解除',async()=>{
    await button('层级').click();await settle(page);
    hub=await page.evaluate(()=>{
      const rect=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const id='rrd:decision:society-principia-publication';
      const junction=window.__spatialDebug.diagnose().nodes.find(n=>n.kind==='aggregate'&&JSON.parse(n.renderId)[2]===id);
      return {id,x:rect.x+junction.screen.x,y:rect.y+junction.screen.y};
    });
    await page.mouse.move(hub.x,hub.y);
    await trace.waitFor();
    assert.equal(await trace.getAttribute('data-relation-trace'),hub.id);
    assert.equal((await trace.locator('path').first().getAttribute('d')).match(/M/g).length,3);
    await page.mouse.move(5,100);await trace.waitFor({state:'hidden'});
    await page.mouse.move(hub.x,hub.y);await trace.waitFor();
  });
  await step('单击同一处直接核读三方角色和来源，关闭后返回当前手稿',async()=>{
    await page.mouse.click(hub.x,hub.y);
    await relation.waitFor();
    assert.equal(await page.getByRole('region',{name:'选择关系线'}).count(),0);
    const text=await relation.innerText();
    for(const name of ['办理机构','1686 年办理','后存印刷底稿','来源与定位'])assert.ok(text.includes(name),text);
    await button('关闭关系详情').click();await heading(ms).waitFor();
  });
}
