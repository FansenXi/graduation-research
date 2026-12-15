import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import fs,{mkdtemp,rm,writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {largeFileDigest,matchesFileBytes} from '../../tools/file-digest.mjs';

test('large digests consume short reads through EOF and drain a failed read before retrying',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-digest-read-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'generation'),prior=1024*1024;
  const bytes=randomBytes(prior+353);
  await writeFile(path,bytes);
  const open=fs.open;
  let inject=true,closed=0;
  try{
    fs.open=async(file,...args)=>{
      const handle=await open(file,...args);
      if(file!==path)return handle;
      const read=handle.read.bind(handle),close=handle.close.bind(handle);
      let calls=0;
      handle.read=async(buffer,offset,length,pos)=>{
        if(++calls===4&&inject)throw Error('read interruption');
        return read(buffer,offset,Math.min(length,49153),pos);
      };
      handle.close=async()=>{await close();closed++;};
      return handle;
    };
    syncBuiltinESMExports();
    await assert.rejects(largeFileDigest(path,prior),/read interruption/);
    assert.equal(closed,1);
    inject=false;
    for(const value of [bytes,bytes.subarray(0,256*1024),bytes.subarray(0,0)]){
      await writeFile(path,value);
      assert.equal(await largeFileDigest(path,prior),createHash('sha256').update(value).digest('hex'));
    }
    assert.equal(closed,4);
    assert.equal(largeFileDigest(path,prior-1),undefined);
  }finally{
    fs.open=open;
    syncBuiltinESMExports();
  }
});

test('an exact check and a digest can overlap without sharing live read buffers',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-byte-match-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'anchor'),other=join(root,'other');
  const chunk=512*1024,expected=randomBytes(3*chunk+89),different=randomBytes(expected.length);
  await Promise.all([writeFile(file,expected),writeFile(other,different)]);
  const digest=createHash('sha256').update(different).digest('hex');
  for(const i of [0,chunk-1,chunk,chunk+3,expected.length-1]){
    const changed=Buffer.from(expected);
    changed[i]^=1;
    assert.deepEqual(await Promise.all([
      matchesFileBytes(file,expected),matchesFileBytes(file,changed),largeFileDigest(other,different.length),
      matchesFileBytes(other,expected),matchesFileBytes(other,different),
    ]),[true,false,digest,false,true]);
  }
  for(const bytes of [Buffer.alloc(0),expected.subarray(0,2*chunk),expected.subarray(0,-1),Buffer.concat([expected,Buffer.alloc(1)])]){
    await writeFile(file,bytes);
    assert.equal(await matchesFileBytes(file,expected),false);
    assert.equal(await matchesFileBytes(file,bytes),true);
  }
  await assert.rejects(matchesFileBytes(join(root,'absent'),expected),{code:'ENOENT'});
});
