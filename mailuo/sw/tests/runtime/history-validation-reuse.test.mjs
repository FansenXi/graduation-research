import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';

const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));

test('a previous decode cannot validate lossy JS values or a modified workspace',async()=>{
  const api=createWorkspaceHistoryApi(),input=structuredClone(workspace);
  await api.startWorkspaceSession('valid',input);
  // A stringify-only cache would accept this hidden property under the previous key.
  Object.defineProperty(input,'hidden',{value:123,configurable:true});
  await assert.rejects(api.startWorkspaceSession('hidden',input),/JSON data property/);
  delete input.hidden;
  input.records[0].typeId='missing-type';
  for(const id of ['invalid','retried'])await assert.rejects(api.startWorkspaceSession(id,input));
  assert.deepEqual((await api.loadWorkspaceSession('valid')).workspace,workspace);
});

test('reopened stores isolate returned objects and check the complete latest file and sequence on every read',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-validation-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const directory=join(root,'history'),open=()=>createNodeWorkspaceHistoryStore(directory);
  await createWorkspaceHistoryApi(open()).startWorkspaceSession('shared',workspace);
  const {checkpoint}=await open().checkpoint({expectedRevision:0,requestId:'save',name:'first'});
  const first=await open().inspect();
  const reread=await open().inspect();
  for(const result of [first,reread]){
    result.record.checkpoints[0].name='modified';
    result.record.metadataReceipts.length=0;
    result.record.serialized='invalid';
    assert.ok(Object.isFrozen(result.inspection.workspace.records[0].fields));
  }
  const snapshot=await open().readCheckpoint('shared',checkpoint.id);
  snapshot.workspace.records.length=0;
  const {record}=await open().inspect();
  assert.equal(record.checkpoints[0].name,'first');
  assert.deepEqual(record.checkpoints[0].workspace,workspace);
  assert.equal(record.metadataReceipts.length,1);
  assert.equal(record.serialized,(await open().read('shared')).serialized);

  const zero=join(directory,'0000000000000000.json'),one=join(directory,'0000000000000001.json');
  const contents=await readFile(one),corrupt=JSON.parse(contents);
  const key=corrupt.checkpoints[0].digest;
  corrupt.checkpoints[0].digest=(key[0]==='0'?'1':'0')+key.slice(1);
  const altered=Buffer.from(JSON.stringify(corrupt)+'\n');
  assert.equal(altered.length,contents.length);
  await writeFile(one,altered);
  await assert.rejects(open().inspect(),/checkpoint digest mismatch/);
  await writeFile(one,contents);
  await rename(zero,join(root,'removed'));
  await assert.rejects(open().inspect(),/missing history store generation/);
  await rename(join(root,'removed'),zero);
  assert.deepEqual((await open().inspect()).record,record);
});

test('repeated history reads still reject a changed checksum, duplicate keys and inexact numbers',async()=>{
  const api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('cache',workspace);
  const serialized=api.serializeWorkspaceSession(session);
  const {inspectTrustedWorkspaceHistorySession:inspect}=await import('../../dist/workspace-commands/src/workspace-history.js');
  const result=await inspect(serialized);
  assert.deepEqual(await inspect(serialized),result);
  const corrupted=serialized.replace('"workspaceId":"cache"','"workspaceId":"cachE"');
  await assert.rejects(inspect(corrupted),/checksum/);
  for(const [token,reason] of [['"revision":0,"revision":0',/duplicate/],['"revision":-0',/preserved/]]){
    const changed=serialized.replace('"revision":0',token);
    assert.notEqual(changed,serialized);
    await assert.rejects(inspect(changed),reason);
    assert.deepEqual(await inspect(serialized),result);
  }
});

test('a verified cold read can retain its exact workspace within budget even after another session replaces the weak hint',async()=>{
  const {inspectHistoryForStore,pinHistoryForStore}=await import('../../dist/workspace-commands/src/workspace-history.js');
  const api=createWorkspaceHistoryApi();
  const session=await api.startWorkspaceSession('one',workspace);
  const serialized=api.serializeWorkspaceSession(session);
  const {inspection,pin}=await inspectHistoryForStore(serialized);
  await api.startWorkspaceSession('two',{...workspace,id:'changed'});
  assert.equal(pinHistoryForStore(serialized,1024*1024),undefined);
  assert.equal(pin(1),undefined);
  const holder=pin(1024*1024);
  assert.ok(holder);
  assert.equal((await api.loadWorkspaceSession('one')).workspace,inspection.workspace);
  assert.ok(Object.isFrozen(inspection.workspace));
  assert.deepEqual(Object.keys(holder),[]);
  await assert.rejects(inspectHistoryForStore(serialized.replace('"workspaceId":"one"','"workspaceId":"two"')),/checksum/);
});
