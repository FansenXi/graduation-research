import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,step}=ctx;
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const alert=page.getByRole('alert').filter({hasText:'三维画布暂不可用'});
  const saved=async name=>{const result=await download(ctx,name);await button('关闭项目文件').click();return result;};
  let original;
  await page.evaluate(()=>{
    const original=HTMLCanvasElement.prototype.getContext,contexts=new WeakSet();
    const stats=window.__canvasStarts={block:true,failures:0,created:0};
    HTMLCanvasElement.prototype.getContext=function(kind,...args){
      const gl=kind==='webgl2'||kind==='webgl';
      if(gl&&stats.block){stats.failures++;return null;}
      const result=original.call(this,kind,...args);
      if(gl&&result&&!contexts.has(result)){contexts.add(result);stats.created++;}
      return result;
    };
  });
  const ready=async count=>{
    await page.waitForFunction(n=>{
      const scene=window.__spatialDebug?.diagnose?.();
      return window.__canvasStarts.created>=n&&scene?.nodes.filter(node=>node.kind==='record'&&node.frame?.visible).length===4;
    },count);
    assert.equal(await page.evaluate(()=>window.__canvasStarts.created),count);
    assert.equal(await page.locator('.spatial-canvas-host canvas').count(),1);
    assert.ok(!await alert.isVisible());
  };
  await step('禁用图形上下文后打开双层项目，仍能下载完整副本',async()=>{
    const [choose]=await Promise.all([page.waitForEvent('filechooser'),button('打开项目').click()]);
    await choose.setFiles(fileURLToPath(source));await alert.waitFor();
    original=await saved('无图形上下文');assert.equal(original.records.length,2);
  });
  await step('图形服务仍不可用，重试应重新检查并保留错误入口',async()=>{
    const before=await page.evaluate(()=>window.__canvasStarts.failures);
    await button('重试',alert).click();
    await page.waitForFunction(n=>window.__canvasStarts.failures>n,before);await alert.waitFor();
    assert.equal(await page.evaluate(()=>window.__canvasStarts.created),0);
  });
  await step('解除限制后重试，只为实际画布创建一个上下文',async()=>{
    await page.evaluate(()=>{window.__canvasStarts.block=false;});
    await button('重试',alert).click();await ready(1);
  });
  await step('正在使用的画布丢失上下文，重新打开同一工作区',async()=>{
    await page.locator('.spatial-canvas-host canvas').evaluate(c=>{
      const loss=c.getContext('webgl2').getExtension('WEBGL_lose_context');
      if(!loss)throw Error('missing WEBGL_lose_context');
      loss.loseContext();
    });
    await alert.waitFor();await button('重试',alert).click();await ready(2);
    assert.deepEqual(await saved('恢复图形上下文'),original);
  });
}
