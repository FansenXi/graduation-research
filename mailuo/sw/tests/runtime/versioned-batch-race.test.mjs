import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=value=>structuredClone(value);
async function workspace(version){
  const initial=clone(fixture);initial.formatVersion='0.5.2';initial.exchange={format:'mailuo-exchange',version:1};
  return version==='0.5.3'?migrateWorkspaceV2ToV3(initial):initial;
}
const operations=initial=>[{type:'record.upsert',expectedRevision:0,
  value:{...clone(initial.records[0]),fields:{name:'甲修订'}}}];

for(const version of ['0.5.2','0.5.3'])test(`${version} batch rejects input mutations while asynchronous validation is pending`,async()=>{
  for(const target of ['workspace','operations','options']){
    const initial=await workspace(version),baseline=clone(initial),ops=operations(initial),opts={preview:false};
    const pending=prepareVersionedWorkspaceBatch(initial,ops,opts);
    if(target==='workspace')initial.records[0].fields.name='外部修改';
    if(target==='operations')ops[0].value.fields.name='外部修改';
    if(target==='options')opts.preview=true;
    await assert.rejects(pending,/changed|stale|变化|过期/i);
    if(target!=='workspace')assert.deepEqual(initial,baseline);
  }
});
