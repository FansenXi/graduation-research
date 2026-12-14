import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {settle} from '../authoring/files.mjs';

function countResources(){
  if(window.__previewResources)return;
  const gl=WebGL2RenderingContext.prototype;
  const stats=window.__previewResources={};
  for(const key of ['createProgram','deleteProgram','createBuffer','deleteBuffer']){
    stats[key]=0;
    const original=gl[key];
    gl[key]=function(...args){
      const result=original.apply(this,args);
      if((key.startsWith('create')?result:args[0]))stats[key]++;
      return result;
    };
  }
}

export async function observeSceneResources({page,dir}){
  const samples=[];
  await page.addInitScript(countResources);
  await page.evaluate(countResources);
  async function quiet(){
    await settle(page);
    // The camera can stop a little before the last fade or idle disposal.
    let previous;
    const deadline=Date.now()+15000;
    while(Date.now()<deadline){
      const state=await page.evaluate(()=>{
        const scene=window.__spatialDebug.diagnose();
        return {serial:scene.currentFrameSerial,programs:{...window.__previewResources},
          records:scene.nodes.filter(item=>item.kind==='record'&&item.frame?.visible).map(item=>item.renderId).sort()};
      });
      if(state.records.length&&Number.isInteger(state.serial)&&state.serial===previous?.serial&&
         state.programs.deleteBuffer===previous.programs.deleteBuffer)return state;
      previous=state;await page.waitForTimeout(180);
    }
    throw new Error('预览切换后画布未停止更新');
  }
  const snapshot=async label=>{
    const state=await quiet();
    samples.push({label,...state});
    await writeFile(join(dir,'programs.json'),JSON.stringify(samples,null,2));
    return state;
  };
  const verify=()=>{
    const first=samples[2].programs,last=samples.at(-1).programs;
    assert.ok(first.createProgram>0&&first.createBuffer>0);
    assert.equal(last.createProgram,first.createProgram,'switching modes recompiled an unchanged shader');
    assert.equal(last.deleteProgram,first.deleteProgram,'switching modes dropped a scene material');
    assert.equal(last.createBuffer-last.deleteBuffer,first.createBuffer-first.deleteBuffer,'GPU buffers accumulated across identical switches');
  };
  return {snapshot,verify};
}
