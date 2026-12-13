// Keep the server unaware of a request until the UI state is inspected. These
// controlled cases run separately from the latency measurement in immediate.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {names,workshop} from './plan.mjs';
import {config,download,load,measure,settle} from './files.mjs';

export const pendingSelector='.pending-node[data-state="saving"]';

export async function setup(ctx){
  const {button,page,dir,openProject,step}=ctx;
  page.setDefaultTimeout(60000);
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source),copy=join(dir,'建点练习.mlproj');
  await writeFile(copy,bytes,{flag:'wx'});
  await openProject(copy);
  await step('新建模拟校勘图层，选择手动布局',async()=>{
    await button('新建图层').click();
    await page.getByRole('textbox',{name:'新图层名称',exact:true}).fill(workshop);
    await page.getByLabel('默认为节点自动选择最优位置').uncheck();
    await button('添加图层').click();
    await page.getByRole('combobox',{name:'正在编辑的图层'}).locator('option:checked').filter({hasText:workshop}).waitFor({state:'attached'});
    await button('关闭编辑面板').click();await settle(page);
  });
  await step('隐藏科学发现，进入画布建点模式',async()=>{
    await button('隐藏「科学发现」').click();await button('画布建点').click();await settle(page);
  });
  const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
  const input=page.getByRole('textbox',{name:'节点名称'});
  const submit=button('创建',page.getByRole('form',{name:'新建节点'}));
  async function place(i,name){
    const box=await canvas.boundingBox();
    const x=box.x+box.width*(.12+.152*i),y=box.y+box.height*.26;
    await page.mouse.click(x,y);
    await input.fill(name);
    return {x,y};
  }
  return {source,copy,bytes,submit,input,place};
}

export async function queuedNodes(ctx){
  const {page,button}=ctx;
  const {copy,bytes,source,place,input,submit}=await setup(ctx);
  const original=await load(copy),points=[];
  const pending=page.locator(pendingSelector);
  const commits=[];
  const pattern='**/commit-canvas-node';
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const intercept=async route=>{
    const request=route.request().postDataJSON();
    commits.push({revision:request.expectedRevision,id:request.requestId});
    if(commits.length===1&&await gate==='refuse'){
      await route.fulfill({status:409,json:{error:'本次操作已拒绝，请重试'}});
    }else await route.continue();
  };
  await page.route(pattern,intercept);
  const ready=()=>page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
  async function create(i){
    points[i]=await place(i,names[i]);
    await submit.click();
    const marker=pending.filter({hasText:names[i]});
    await marker.waitFor({timeout:5000});
    const {x,y,width,height}=await marker.boundingBox();
    assert.ok(Math.hypot(points[i].x-x-width/2,points[i].y-y-height/2)<2,'待提交节点的中心应位于当前落点');
    await input.waitFor({state:'hidden',timeout:5000});
  }
  async function waitForCount(n){
    await page.getByText(n+' 个可见节点',{exact:true}).first().waitFor();
    await pending.first().waitFor({state:'detached'});
    await ready();
  }
  async function inspect(n,key){
    await waitForCount(n);
    const saved=await download(ctx,key);
    if(await button('关闭项目文件').isVisible())await button('关闭项目文件').click();
    const geometry=await measure(ctx,saved,workshop,key);
    assert.deepEqual(geometry.nodes.map(node=>node.name).sort(),names.slice(0,n).sort());
    assert.equal(saved.records.length,original.records.length+n);
    assert.deepEqual(saved.relations,original.relations);
    const displays=config(saved).nodeDisplays.filter(d=>d.layerId===geometry.layerId);
    assert.equal(displays.length,n);
    for(let i=0;i<n;i++){
      const records=saved.records.filter(r=>r.fields.name===names[i]);
      assert.equal(records.length,1);
      const display=displays.find(d=>d.entityId===records[0].id);
      assert.ok(display?.fixed&&display.position,'手动落点应保存为固定坐标');
      const node=geometry.nodes.find(node=>node.name===names[i]);
      assert.ok(node.inside&&Math.hypot(node.x-points[i].x,node.y-points[i].y)<2,'落点偏移 '+names[i]);
    }
    return saved;
  }
  async function finish(){
    // On an assertion failure, finish the blocked request before closing the page.
    release('refuse');
    await page.unrouteAll({behavior:'wait'});
    assert.deepEqual(await readFile(copy),bytes);
    assert.deepEqual(await readFile(source),bytes);
  }
  return {commits,release,create,input,submit,pending,waitForCount,inspect,finish};
}
