// A real renderer survives zero records. Its blank state has no editing
// surface, labels, layer status, or ongoing draws.
import assert from 'node:assert/strict';
import {download} from '../authoring/files.mjs';

export async function run(ctx){
  const {button,page,step}=ctx,name='Orbit';
  await page.evaluate(()=>{
    const counters=window.__blankScene={contexts:0,clears:0,programs:0,draws:0};
    const seen=new WeakSet(),get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(type,...args){
      const result=get.call(this,type,...args);
      if(result&&type.startsWith('webgl')&&!seen.has(result)){
        seen.add(result);counters.contexts++;
      }
      return result;
    };
    const gl=WebGL2RenderingContext.prototype;
    const draws=['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced','drawRangeElements'];
    for(const [method,key] of [['clear','clears'],['createProgram','programs'],...draws.map(name=>[name,'draws'])]){
      const original=gl[method];
      gl[method]=function(...args){counters[key]++;return original.apply(this,args);};
    }
  });
  const count=()=>page.evaluate(()=>window.__blankScene);
  const saved=async title=>{const result=await download(ctx,title);await button('关闭项目文件').click();return result;};
  const blank=async()=>{
    await page.locator('.spatial-canvas-host[inert] canvas').waitFor();
    await page.waitForFunction(()=>window.__blankScene.clears>0);
    assert.equal(await page.locator('.canvas-status,.spatial-label-text,.spatial-fallback').count(),0);
    await page.waitForTimeout(500);
    const before=await count();
    assert.equal(before.contexts,1);
    await page.waitForTimeout(350);assert.deepEqual(await count(),before);
    return before;
  };
  const drawn=async()=>{
    await page.locator('.spatial-canvas-host:not([inert]) .spatial-label-text',{hasText:name}).first().waitFor();
    await page.locator('.canvas-status').waitFor();
    const {contexts,programs}=await count();assert.equal(contexts,1);assert.ok(programs>0);
  };
  await step('新建空项目，核对空闲画布和操作区',async()=>{
    await button('新建项目').click();await button('新建节点').waitFor();
    const first=await blank();assert.equal(first.programs,0);
  });
  await step('打开首个节点表单再取消，检查空项目没有新增内容',async()=>{
    await button('新建节点').click();await button('关闭编辑面板').click();
    await blank();assert.equal((await saved('取消新建')).records.length,0);
  });
  let after,prepared;
  await step('再次打开表单，检查空画布准备好后停止绘制',async()=>{
    const previous=await count();
    await button('新建节点').click();
    if(await page.evaluate(()=>typeof window.requestIdleCallback==='function')){
      await page.waitForFunction(n=>window.__blankScene.programs>n,previous.programs);
      prepared=await blank();
      assert.equal(prepared.draws,0);
    }
  });
  await step('创建首个节点，核对绘制程序、标题、图层和项目文件',async()=>{
    await page.getByLabel('名称',{exact:true}).fill(name);await button('创建新记录').click();
    await drawn();await button('关闭编辑面板').click();
    after=await saved('首节点');assert.equal(after.records.length,1);assert.equal(after.records[0].fields.name,name);
    if(prepared)assert.equal((await count()).programs,prepared.programs);
  });
  await step('撤销回空白，画布不再显示图层或标题',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    await blank();assert.equal((await saved('空白')).records.length,0);
  });
  await step('重做后继续使用原画布，核对项目文件',async()=>{
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    await drawn();assert.deepEqual(await saved('重做首节点'),after);
  });
  await step('在已有图层启用画布建点，检查静止时没有重复绘制',async()=>{
    await button('画布建点').click();
    await page.locator('.spatial-canvas-host:not([inert]) canvas').waitFor();
    await page.waitForTimeout(700);
    const before=await count();
    await page.waitForTimeout(450);
    const now=await count();
    console.log('等待落点',JSON.stringify({before,now}));
    assert.deepEqual(now,before);
  });
  await step('唤醒画布再建一个节点，确认标签、下载和撤销',async()=>{
    const canvas=page.locator('.spatial-canvas-host canvas'),box=await canvas.boundingBox();
    const second='Second';
    await page.mouse.click(box.x+box.width*.74,box.y+box.height*.6);
    await page.getByRole('textbox',{name:'节点名称'}).fill(second);
    await button('创建',page.getByRole('form',{name:'新建节点'})).click();
    await page.locator('.spatial-label-text',{hasText:second}).first().waitFor();
    await button('退出建点').click();
    const placed=await saved('画布节点');
    assert.deepEqual(placed.records.map(r=>r.fields.name).sort(),[name,second]);
    await button('撤销').click();
    await page.locator('.spatial-label-text',{hasText:second}).first().waitFor({state:'detached'});
    await drawn();assert.deepEqual(await saved('撤销建点'),after);
  });
}
