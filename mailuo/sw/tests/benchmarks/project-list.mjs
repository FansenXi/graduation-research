// Run from a built sw directory with node --expose-gc <path>/project-list.mjs
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const {LocalProjectAuthority}=await import(pathToFileURL(resolve('tools/local-project-authority.mjs')));
const bytes=await readFile('../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj');
const root=await mkdtemp(join(tmpdir(),'mailuo-list-resident-'));
const count=8;
async function seed(){
  const writer=new LocalProjectAuthority(root);
  for(let i=0;i<count;i++)await writer.open(bytes);
}
async function heap(){
  for(let i=0;i<3;i++){
    await new Promise(resolve=>setImmediate(resolve));global.gc();
  }
  return process.memoryUsage().heapUsed;
}
try{
  await seed();
  const reader=new LocalProjectAuthority(root);
  const samples=[await heap()];
  const ids=new Set();
  for(let i=1;i<=3;i++){
    const listed=await reader.list();
    assert.equal(listed.length,count);
    for(const item of listed){
      assert.ok(!item.error&&item.sessionId&&item.name&&item.revision===0);
      ids.add(item.sessionId);
    }
    assert.equal(ids.size,count);
    samples.push(await heap());
  }
  const reconnect=await reader.connect([...ids][0]);
  assert.ok(reconnect.workspace.records.length>0);
  console.log(JSON.stringify({input:createHash('sha256').update(bytes).digest('hex'),node:process.version,count,heapBytes:samples,reopened:true}));
}finally{await rm(root,{recursive:true,force:true});}
