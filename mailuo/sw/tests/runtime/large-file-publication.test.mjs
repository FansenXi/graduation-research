import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,open,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {projectFileTarget} from '../../tools/project-file-io.mjs';
import {publishNewFile} from '../../tools/publish-new-file.mjs';
import {writeFileContents} from '../../tools/write-file-contents.mjs';

const mib=1024*1024;
const sha=data=>createHash('sha256').update(data).digest('hex');
async function scratch(t){
  const root=await mkdtemp(join(tmpdir(),'mailuo-publish-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('short writes resume at the first uncommitted byte of the original view',async()=>{
  const content=Buffer.alloc(2*mib+123,0xff).subarray(4,-6);
  for(let i=0;i<content.length;i+=997)content[i]=i%251;
  const result=Buffer.alloc(content.length);
  let cursor=0,writes=0;
  await writeFileContents({async write(view,offset,count){
    assert.equal(view,content);
    assert.equal(offset,cursor);
    assert.equal(count,view.byteLength-offset);
    const progress=Math.min(110001,count);
    result.set(view.subarray(offset,offset+progress),cursor);
    writes++;cursor+=progress;
    return {bytesWritten:progress};
  }},content);
  assert.ok(writes>1);
  assert.equal(cursor,content.length);
  assert.equal(sha(result),sha(content));
  for(const bytesWritten of [0,-1,0.5,NaN,undefined,content.length+1]){
    await assert.rejects(writeFileContents({async write(){return {bytesWritten};}},content),/incomplete file write/);
  }
});

test('a large archive bounds each request and a small UTF-8 stream is still consumed in order',async t=>{
  const content=new Uint8Array(17*mib);
  const writes=[];
  await writeFileContents({async write(view,offset,count){
    writes.push([offset,count]);
    return {bytesWritten:count};
  }},content);
  assert.deepEqual(writes,[[0,16*mib],[16*mib,mib]]);
  const path=join(await scratch(t),'notes');
  async function* stream(){yield '起点';yield Buffer.from('→');yield '🪐';}
  await publishNewFile(path,stream());
  assert.equal(await readFile(path,'utf8'),'起点→🪐');
});

test('an I/O failure after a short write leaves no final file and no partial temporary file',async t=>{
  const root=await scratch(t);
  const handle=await open(join(root,'probe'),'wx');
  const prototype=Object.getPrototypeOf(handle),write=prototype.write;
  await handle.close();
  let calls=0;
  t.mock.method(prototype,'write',async function(data,offset){
    if(++calls===1)return write.call(this,data,offset,100);
    throw Object.assign(Error('disk stopped'),{code:'EIO'});
  });
  await assert.rejects(publishNewFile(join(root,'unpublished'),Buffer.alloc(mib)),{code:'EIO'});
  assert.equal(calls,2);
  assert.deepEqual(await readdir(root),['probe']);
});

test('large typed array views preserve exact new, replacement and backup bytes across exclusive publication',async t=>{
  const root=await scratch(t),path=join(root,'draft.mlproj');
  const target=projectFileTarget(path);
  const original=new Uint8Array(mib+19).fill(17).subarray(5,-7);
  const replacement=Buffer.alloc(mib+37,92).subarray(21,-3);
  for(let i=0;i<original.length;i+=127)original[i]=i%227;
  await target.createNew(original);
  await assert.rejects(target.createNew(replacement),{code:'EEXIST'});
  assert.equal(sha(await readFile(path)),sha(original));
  const saved=await target.replaceWithChecks(sha(original),replacement);
  assert.equal(saved.status,'saved');
  assert.equal(sha(await readFile(saved.backup)),sha(original));
  assert.equal(sha(await readFile(path)),sha(replacement));
  const conflict=await target.replaceWithChecks(sha(original),original);
  assert.equal(conflict.status,'conflict');
  assert.equal(sha(await readFile(path)),sha(replacement));
  assert.equal((await readdir(root)).length,2);
});
