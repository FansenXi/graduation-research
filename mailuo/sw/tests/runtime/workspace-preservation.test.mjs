import assert from 'node:assert/strict';
import {preserveWorkspaceEdits} from '../../dist/workspace-commands/src/index.js';

const base={formatVersion:'0.5.1',records:[{id:'r1',fields:{name:'甲'}},{id:'r2',fields:{name:'乙'}}],
  contexts:[{context:{id:'c1',version:1,title:'原题'}}],contextVersions:[]};
const raw={...structuredClone(base),formatVersion:'0.5.2',exchange:{files:[{file:'origin'}]},unrecognized:{values:[null,2,1]}};
raw.records[0].extension={value:'record annotation'};
raw.sourceVersions=[{sourceId:'s1',versionId:'v1',pages:[{pageId:'p1',text:'原文本'}]}];
raw.citations=[{id:'citation:1',status:'unverified'}];
raw.contexts[0].context.extension={value:'context annotation'};
const edited=structuredClone(base);
edited.records[0].fields.name='新名称';
edited.records.reverse();
edited.contexts[0].context.title='新题';
edited.contexts[0].context.version=2;
edited.contextVersions=[structuredClone(base.contexts[0])];

assert.deepEqual(preserveWorkspaceEdits(raw,base,base),raw);
const result=preserveWorkspaceEdits(raw,base,edited);
assert.deepEqual(result.unrecognized,raw.unrecognized);
assert.equal(result.formatVersion,'0.5.2');
assert.deepEqual(result.exchange,raw.exchange);
assert.deepEqual(result.sourceVersions,raw.sourceVersions);
assert.deepEqual(result.citations,raw.citations);
assert.deepEqual(result.records,[raw.records[1],{...raw.records[0],fields:{name:'新名称'}}]);
assert.deepEqual(result.contexts,[{context:{...raw.contexts[0].context,title:'新题',version:2}}]);
assert.deepEqual(result.contextVersions,raw.contexts);
assert.equal(raw.records[0].fields.name,'甲');
const unknown={...raw,schema:{extra:{format:'other'}}};
assert.throws(()=>preserveWorkspaceEdits(unknown,{...base,schema:{}},{...base,schema:{extra:'new'}}),/schema\.extra/);
console.log('PASS preservation of opaque resources, stable array identities and archived context');
