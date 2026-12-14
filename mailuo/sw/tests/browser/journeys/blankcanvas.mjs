// A real renderer survives zero records. Its blank state has no editing
// surface, labels, layer status, or ongoing draws.
import assert from 'node:assert/strict';
import {download} from '../authoring/files.mjs';

export async function run(ctx){
  const {button,page,step}=ctx,name='Orbit';
  await page.evaluate(()=>{
    const counters=window.__blankScene={contexts:0,clears:0,programs:0};
    const seen=new WeakSet(),get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(type,...args){
      const result=get.call(this,type,...args);
      if(result&&type.startsWith('webgl')&&!seen.has(result)){
        seen.add(result);counters.contexts++;
      }
      return result;
    };
    const gl=WebGL2RenderingContext.prototype;
    for(const [method,key] of [['clear','clears'],['createProgram','programs']]){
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
  let after;
  await step('创建首个节点，核对标题、图层和项目文件',async()=>{
    await button('新建节点').click();
    await page.getByLabel('名称',{exact:true}).fill(name);await button('创建新记录').click();
    await drawn();await button('关闭编辑面板').click();
    after=await saved('首节点');assert.equal(after.records.length,1);assert.equal(after.records[0].fields.name,name);
  });
  await step('撤销回空白，画布不再显示图层或标题',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    await blank();assert.equal((await saved('空白')).records.length,0);
  });
  await step('重做后继续使用原画布，核对项目文件',async()=>{
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    await drawn();assert.deepEqual(await saved('重做首节点'),after);
  });
}
