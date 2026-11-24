import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {sourceReferenceKind} from '../../dist/core-model/src/source-references.js';
import {planInstanceImport,verifyInstanceImportPlan,prepareWorkspaceBatchV3,createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {WorkspaceEditor} from '../../dist/command-engine/src/index.js';

const schema={recordTypes:[{id:'custom.person',version:1,fields:[{id:'name',dataType:'string'},
  {id:'witnesses',dataType:'source-reference-list'},{id:'primary',dataType:'source-reference'},
  {id:'source_ids',dataType:'array'},{id:'evidence',dataType:'array'}]}],
  relationTypes:[{id:'custom.connection',version:1,roles:{from:{min:1},to:{min:1}},fields:[
    {id:'archiveSet',dataType:'source-reference-list'},{id:'source_ids',dataType:'array'},{id:'evidence',dataType:'array'}]}]};
const workspace={format:'mailuo-workspace',formatVersion:'0.5.3',id:'qa:declared-list',exchange:{format:'mailuo-exchange',version:1},schema,
  records:[{id:'a',typeId:'custom.person',schemaVersion:1,fields:{name:'旧甲',witnesses:['s'],primary:'s'}},
    {id:'b',typeId:'custom.person',schemaVersion:1,fields:{name:'旧乙'}}],
  relations:[{id:'r',typeId:'custom.connection',schemaVersion:1,roles:{from:['a'],to:['b']},fields:{archiveSet:['s'],source_ids:['s']}}],
  sources:[{id:'s',title:'旧来源',uri:'https://example.invalid/old-s'},{id:'t',title:'旧来源二',uri:'https://example.invalid/old-t'}],views:[]};
const batch={sources:[{id:'s',title:'新来源',uri:'https://example.invalid/new-s'},{id:'t',title:'新来源二',uri:'https://example.invalid/new-t'}],
  records:[{id:'a',typeId:'custom.person',schemaVersion:1,fields:{name:'新甲',witnesses:['t','s'],primary:'s',source_ids:['s','t'],evidence:[{sourceId:'s'}]}},
    {id:'b',typeId:'custom.person',schemaVersion:1,fields:{name:'新乙'}}],
  relations:[{id:'r',typeId:'custom.connection',schemaVersion:1,roles:{from:['a'],to:['b']},
    fields:{archiveSet:['s','t'],source_ids:['s','t'],evidence:[{sourceId:'t'}]}}]};
const clone=structuredClone;
const editor=async value=>(await decodeWorkspaceV3(JSON.stringify(value))).editor;
const factory=(kind,id)=>`new:${kind}:${id}`;
async function act(api,session,id,action){const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};
  return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;}

test('only declared field types confer source semantics',()=>{
  for(const id of ['source_ids','evidence','arbitrary']){
    assert.equal(sourceReferenceKind({id,dataType:'array'}),undefined);
    assert.equal(sourceReferenceKind({id,dataType:'source-reference-list'}),'list');
  }
});
test('batch identities rewrite arbitrary declared record and relation lists, preserving order and ordinary arrays',async()=>{
  const original=clone(workspace),input=clone(batch),e=await editor(original),plan=planInstanceImport(e,input,factory);
  const operations=verifyInstanceImportPlan(e,plan,input),after=(await prepareWorkspaceBatchV3(original,operations)).workspace;
  assert.deepEqual(after.records.find(row=>row.id==='new:record:a').fields,{name:'新甲',witnesses:['new:source:t','new:source:s'],
    primary:'new:source:s',source_ids:['s','t'],evidence:[{sourceId:'s'}]});
  assert.deepEqual(after.relations.find(row=>row.id==='new:relation:r').fields,{archiveSet:['new:source:s','new:source:t'],
    source_ids:['s','t'],evidence:[{sourceId:'t'}]});
  assert.deepEqual(after.sources.filter(row=>['s','t'].includes(row.id)),original.sources);
  assert.deepEqual(input,batch);assert.deepEqual(original,workspace);
  const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession(original.id,original);
  session=await act(api,session,'import',{kind:'edit',operations});assert.deepEqual(session.workspace,after);
  session=await act(api,session,'undo',{kind:'undo'});assert.deepEqual(session.workspace,original);
  session=await act(api,session,'redo',{kind:'redo'});assert.deepEqual(session.workspace,after);
});
test('a history-prefixed type does not make an ordinary source_ids array a reference',async()=>{
  const target=clone(workspace),input=clone(batch);target.schema.relationTypes[0].id='history.rel.custom';
  target.relations[0].typeId='history.rel.custom';input.relations[0].typeId='history.rel.custom';
  const plan=planInstanceImport(await editor(target),input,factory);
  const relation=plan.operations.find(op=>op.type==='relation.upsert').value;
  assert.deepEqual(relation.fields.source_ids,['s','t']);assert.deepEqual(relation.fields.archiveSet,['new:source:s','new:source:t']);
});
test('a source list retains repeated values and has no implicit count limit',async()=>{
  const input=clone(batch);input.records[0].fields.witnesses=Array.from({length:110},(_,index)=>index%2?'s':'t');
  const plan=planInstanceImport(await editor(workspace),input,factory);
  assert.deepEqual(plan.operations.find(op=>op.type==='record.upsert'&&op.value.fields.name==='新甲').value.fields.witnesses,
    input.records[0].fields.witnesses.map(id=>`new:source:${id}`));
});
test('missing, malformed and outside-batch list references are rejected without edits',async()=>{
  for(const value of [['outside'],[null],[''],[' s '],'s']){
    const input=clone(batch);input.records[0].fields.witnesses=value;const e=await editor(workspace),before=e.exportSession();
    assert.throws(()=>planInstanceImport(e,input,factory));assert.deepEqual(e.exportSession(),before);
  }
  const input=clone(batch);input.sources=[];const e=await editor(workspace),before=e.exportSession();
  assert.throws(()=>planInstanceImport(e,input,factory),/不在导入批次/);assert.deepEqual(e.exportSession(),before);
});
test('unresolved source entries on opened records and relations do not block unrelated edits',async()=>{
  const value=clone(workspace);value.records[0].fields.witnesses=['missing'];value.relations[0].fields.archiveSet=['missing'];
  const e=await editor(value),record=clone(e.snapshot.records.get('a'));record.fields.name='修改名称';
  e.transact([{type:'record.upsert',value:record}]);assert.deepEqual(e.snapshot.records.get('a').fields.witnesses,['missing']);
  const relation=clone(e.snapshot.relations.get('r'));relation.fields.source_ids=['ordinary'];e.transact([{type:'relation.upsert',value:relation}]);
  const changed=clone(e.snapshot.records.get('a'));changed.fields.witnesses=['other-missing'];const before=e.exportSession();
  assert.throws(()=>e.transact([{type:'record.upsert',value:changed}]),/witnesses\[0\]/);assert.deepEqual(e.exportSession(),before);
});
test('an already-open record with an unresolved single source permits an unrelated edit',async()=>{
  const valid=await editor(workspace),snapshot=valid.snapshot;snapshot.records.get('a').fields.primary='missing';
  const e=new WorkspaceEditor(snapshot,valid.schema),record=clone(e.snapshot.records.get('a'));record.fields.name='修改名称';
  e.transact([{type:'record.upsert',value:record}]);assert.equal(e.snapshot.records.get('a').fields.primary,'missing');
  const bad=clone(e.snapshot.records.get('a'));bad.fields.primary='another-missing';const before=e.exportSession();
  assert.throws(()=>e.transact([{type:'record.upsert',value:bad}]),/primary/);assert.deepEqual(e.exportSession(),before);
});
