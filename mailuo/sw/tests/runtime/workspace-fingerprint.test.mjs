import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {checkedWorkspaceFingerprint,validateHistoryWorkspaceV3} from '../../dist/workspace-commands/src/workspace-validation.js';
import {workspaceDigest,committedWorkspace} from '../../tools/commit-workspace.mjs';

const raw=JSON.parse(await readFile(new URL('../fixtures/context-restore-refresh-v3.json',import.meta.url),'utf8'));
const digest=value=>createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');
function frozen(x){
  if(x&&typeof x==='object'){
    for(const child of Object.values(x))frozen(child);
    Object.freeze(x);
  }
  return x;
}

test('a receipt can reuse the exact text length and digest only after a successful immutable check',async()=>{
  const original={...raw,extra:{text:'甲🌥️',score:1}};
  const a=frozen(structuredClone(original)),b=frozen(structuredClone(original));
  for(const value of [a,b]){
    assert.equal(checkedWorkspaceFingerprint(value),undefined);
    await validateHistoryWorkspaceV3(value);
    const proof=checkedWorkspaceFingerprint(value);
    assert.deepEqual(proof,{sha256:digest(value),length:JSON.stringify(value).length});
    assert.throws(()=>{proof.sha256='replaced';},TypeError);
    assert.equal(workspaceDigest(value),digest(value));
    const before={workspaceId:'doc',revision:1,workspace:raw};
    const next={workspaceId:'doc',revision:2,workspace:value};
    const reply=committedWorkspace(before,{session:next,receipt:{committedRevision:2}},'delta-v1');
    assert.equal(reply.workspaceDelta.sha256,digest(value));
  }
  assert.equal(checkedWorkspaceFingerprint(original),undefined);
  original.extra={score:1,text:'甲🌥️'};
  assert.notEqual(workspaceDigest(original),workspaceDigest(a));
  assert.equal(workspaceDigest(original),digest(original));
  original.extra.text='changed';
  assert.equal(workspaceDigest(original),digest(original));
});
test('neither a partial freeze nor a rejected workspace supplies a receipt proof',async()=>{
  const invalid=frozen({...raw,records:[]});
  const shallow=Object.freeze(structuredClone(raw));
  for(const value of [invalid,shallow]){
    await assert.rejects(validateHistoryWorkspaceV3(value));
    assert.equal(checkedWorkspaceFingerprint(value),undefined);
  }
});
test('an inherited serializer invalidates the shortcut without changing the recorded proof',async()=>{
  const value=frozen(structuredClone(raw));
  await validateHistoryWorkspaceV3(value);
  const expected=digest(value);
  let borrowed,actual;
  Object.defineProperty(Array.prototype,'toJSON',{value(){return 'replacement';},configurable:true});
  try{
    borrowed=checkedWorkspaceFingerprint(value);
    actual=workspaceDigest(value);
    assert.equal(actual,digest(value));
  }finally{delete Array.prototype.toJSON;}
  assert.notEqual(expected,actual);
  assert.equal(borrowed,undefined);
  assert.equal(workspaceDigest(value),expected);
});
