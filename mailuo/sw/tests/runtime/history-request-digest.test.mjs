import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const request=()=>({workspaceId:'test:canonical',expectedRevision:0,requestId:'request:one',action:{kind:'edit',operations:[{
  type:'record.upsert',expectedRevision:0,value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'甲修订'}}}]}});

test('request digest uses canonical JSON and equals the committed history receipt',async()=>{
  assert.equal(typeof commands.digestHistoryRequest,'function');
  const value=request();
  const canonical='{"action":{"kind":"edit","operations":[{"expectedRevision":0,"type":"record.upsert","value":{"fields":{"name":"甲修订"},"id":"person:a","schemaVersion":1,"typeId":"fixture.person"}}]},"expectedRevision":0,"requestId":"request:one","workspaceId":"test:canonical"}';
  const expected=createHash('sha256').update(canonical,'utf8').digest('hex');
  assert.equal(await commands.digestHistoryRequest(value),expected);
  const reordered={action:value.action,requestId:value.requestId,expectedRevision:value.expectedRevision,workspaceId:value.workspaceId};
  assert.equal(await commands.digestHistoryRequest(reordered),expected);
  assert.notEqual(await commands.digestHistoryRequest({...value,extension:'retained in digest'}),expected);
  const input=structuredClone(fixture);input.formatVersion='0.5.2';input.exchange={format:'mailuo-exchange',version:1};
  const workspace=await migrateWorkspaceV2ToV3(input),api=commands.createWorkspaceHistoryApi();
  const session=await api.startWorkspaceSession(value.workspaceId,workspace);
  const prepared=await api.prepareHistoryAction(session,value);
  const committed=await api.commitHistoryAction(session,prepared);
  const inspected=await commands.inspectWorkspaceHistorySession(api.serializeWorkspaceSession(committed.session));
  assert.equal(inspected.receipts[0].requestDigest,expected);
});

test('request digest rejects malformed, lossy and concurrently changed requests',async()=>{
  for(const invalid of [null,{}, {...request(),workspaceId:''},{...request(),expectedRevision:-1},
    {...request(),expectedRevision:0.5},{...request(),requestId:' '},
    {...request(),action:{kind:'undo',operations:[]}},{...request(),action:{kind:'edit',operations:[undefined]}}]){
    await assert.rejects(commands.digestHistoryRequest(invalid));
  }
  const changed=request(),pending=commands.digestHistoryRequest(changed);
  changed.action.operations[0].value.fields.name='并发修改';
  await assert.rejects(pending,/changed|stale|变化|过期/i);
});
