import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {largeFileDigest,matchesFileBytes} from '../../tools/file-digest.mjs';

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
