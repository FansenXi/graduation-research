import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {inspectLayer} from './geometry.mjs';

export const load=async file=>(await decodeProject(await readFile(file))).workspace;
export const config=w=>w.views[0].authoredDisplay;
export async function download({page,button,dir},name){
  const path=join(dir,name+'.mlproj');
  const [download]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
  await download.saveAs(path);
  assert.equal(await button('关闭项目文件').isVisible(),false,'快捷下载不得展开文件菜单');
  return load(path);
}
export async function settle(page){
  await page.waitForTimeout(320);
  await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
}
export async function measure({page,dir},w,layer,key){
  await settle(page);
  const result=await inspectLayer(page,w,layer);
  await writeFile(join(dir,key+'.json'),JSON.stringify(result,null,2));
  assert.deepEqual(result.errors,[]);
  assert.deepEqual(result.missing,[]);
  return result;
}
export async function openInput(ctx){
  const path=process.env.AUTHOR_INPUT;
  assert.ok(path,'Set AUTHOR_INPUT to the previous UI download');
  ctx.page.setDefaultTimeout(60000);
  const w=await load(path);
  await ctx.openProject(path);
  return w;
}
