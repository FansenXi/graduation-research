// Verify resource reuse in a real empty-to-linked editing session. This is a
// separate run from latency measurements: wrapping WebGL calls affects timing.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {run as addTopics} from './topicresponse.mjs';

function instrument(){
  const gl=WebGL2RenderingContext.prototype;
  const programs=window.__topicPrograms=[];
  const create=gl.createProgram,source=gl.shaderSource,attach=gl.attachShader;
  const descriptions=new WeakMap(),byShader=new WeakMap();
  gl.createProgram=function(...args){
    const program=create.apply(this,args);
    descriptions.set(program,{time:performance.now(),types:[]});
    programs.push(descriptions.get(program));
    return program;
  };
  gl.shaderSource=function(shader,text){
    byShader.set(shader,text.match(/#define SHADER_TYPE (.*)/)?.[1]??'unknown');
    return source.call(this,shader,text);
  };
  gl.attachShader=function(program,shader){
    descriptions.get(program)?.types.push(byShader.get(shader));
    return attach.call(this,program,shader);
  };
}

export async function run(ctx){
  const {page,dir}=ctx;
  await page.addInitScript(instrument);
  await page.evaluate(instrument);
  const counts=[];
  await addTopics({...ctx,step:async(label,action)=>ctx.step(label,async()=>{
    await action();
    counts.push({label,programs:await page.evaluate(()=>window.__topicPrograms)});
    await writeFile(join(dir,'programs.json'),JSON.stringify(counts,null,2));
  })});
  // Index zero includes the root and its selection; index one adds the first
  // parent curve. Later insertions include several capacity changes.
  assert.ok(counts[0].programs.length>0);
  assert.equal(counts[1].programs.length,counts[0].programs.length,
    'first parent curve should reuse the existing outline program');
  assert.equal(counts.at(-2).programs.length,counts[0].programs.length,
    'later parent curves and selections should keep the program');
}
