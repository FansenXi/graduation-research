import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeWorkspaceV2,decodeWorkspaceV3,migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {allocateIdentityMap,planInstanceImport,verifyInstanceImportPlan,executeGraphBatch,prepareWorkspaceBatchV3,createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';

const base={format:'mailuo-workspace',formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},id:'instance-test',
  schema:{recordTypes:[{id:'person',version:1,fields:[{id:'name',dataType:'string'},{id:'friend',dataType:'record-reference'},
    {id:'evidence',dataType:'source-reference'},{id:'note',dataType:'string'}]}],
  relationTypes:[{id:'history.rel.test',version:1,roles:{source:{min:1,max:1,allowedTypes:['person']},target:{min:1,max:1,allowedTypes:['person']}},
    fields:[{id:'description',dataType:'text'},{id:'source_ids',dataType:'source-reference-list'},{id:'source_id',dataType:'source-reference'}]}]},
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'旧甲'}},{id:'b',typeId:'person',schemaVersion:1,fields:{name:'旧乙'}}],
  relations:[{id:'r',typeId:'history.rel.test',schemaVersion:1,roles:{source:['a'],target:['b']},fields:{description:'旧关系',source_ids:['s'],source_id:'s'}}],
  sources:[{id:'s',title:'旧来源',uri:'https://example.test/original'}],views:[]};
const input={sources:[{id:'s',title:'新来源',uri:'https://example.test/source'}],
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'新甲',friend:'b',evidence:'s',note:'b'}},
    {id:'b',typeId:'person',schemaVersion:1,fields:{name:'新乙'}}],
  relations:[{id:'r',typeId:'history.rel.test',schemaVersion:1,roles:{source:['a'],target:['b']},fields:{description:'a 和 s 是文本',source_ids:['s'],source_id:'s'}}]};
const editor=async value=>(value.formatVersion==='0.5.3'?await decodeWorkspaceV3(JSON.stringify(value)):await decodeWorkspaceV2(JSON.stringify(value))).editor;
const ids=()=>{const next={record:['a','new:a','new:b'],relation:['r','new:r'],source:['s','new:s']};return kind=>next[kind].shift();};

test('identity allocation retries source and occupied IDs and stays unique',async()=>{
  const attempts=['incoming:b','existing','fresh:a','fresh:a','fresh:b'];
  const mapping=allocateIdentityMap('record',['incoming:a','incoming:b'],['existing'],()=>attempts.shift());
  assert.deepEqual([...mapping],[['incoming:a','fresh:a'],['incoming:b','fresh:b']]);assert.equal(attempts.length,0);
  const attemptsByKind={source:['a','fresh:source'],record:['fresh:source','r','fresh:a','fresh:b'],relation:['fresh:b','fresh:relation']};
  const plan=planInstanceImport(await editor(base),input,kind=>attemptsByKind[kind].shift());
  const targets=Object.values(plan.mapping).flat().map(row=>row.targetId);
  assert.deepEqual(targets.sort(),['fresh:a','fresh:b','fresh:relation','fresh:source']);
  assert.equal(new Set(targets).size,4);assert.ok(targets.every(id=>!['a','b','r','s'].includes(id)));
});

test('colliding batch gets new identities, typed references and one atomic V3 history entry',async()=>{
  const original=structuredClone(input),v3=await migrateWorkspaceV2ToV3(base),before=structuredClone(v3),e=await editor(v3);
  const plan=planInstanceImport(e,input,ids());assert.deepEqual(plan.counts,{records:2,relations:1,sources:1});
  assert.deepEqual(input,original);assert.deepEqual(v3,before);
  const operations=verifyInstanceImportPlan(e,plan,input),prepared=await prepareWorkspaceBatchV3(v3,operations),after=prepared.workspace;
  assert.deepEqual(after.records.find(x=>x.id==='new:a').fields,{name:'新甲',friend:'new:b',evidence:'new:s',note:'b'});
  assert.deepEqual(after.relations.find(x=>x.id==='new:r').roles,{source:['new:a'],target:['new:b']});
  assert.deepEqual(after.relations.find(x=>x.id==='new:r').fields,{description:'a 和 s 是文本',source_ids:['new:s'],source_id:'new:s'});
  for(const key of ['records','relations','sources'])assert.deepEqual(after[key].filter(row=>base[key].some(old=>old.id===row.id)),before[key]);
  assert.deepEqual(after.views,before.views);assert.deepEqual(v3,before);
  const api=createWorkspaceHistoryApi(),id='instance:history';let session=await api.startWorkspaceSession(id,v3);
  async function act(requestId,action){const request={workspaceId:id,expectedRevision:session.revision,requestId,action};session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;}
  await act('import',{kind:'edit',operations});assert.deepEqual(session.workspace,after);
  await act('undo',{kind:'undo'});assert.deepEqual(session.workspace,before);
  await act('redo',{kind:'redo'});assert.deepEqual(session.workspace,after);
});

test('outside references, invalid lists, missing and incompatible types reject without changes',async()=>{
  for(const [mutate,pattern] of [
    [x=>{x.relations[0].roles.target=['missing'];},/不在导入批次/],
    [x=>{x.records.splice(1,1);},/不在导入批次/],
    [x=>{x.records.splice(1,1);x.records[0].fields.friend='a';},/roles\.target.*不在导入批次/],
    [x=>{x.sources=[];},/不在导入批次/],
    [x=>{x.relations[0].fields.source_ids=[{sourceId:'s'}];},/source_ids/],
    [x=>{x.records[0].typeId='missing.type';},/类型/],
    [x=>{x.records[0].schemaVersion=99;},/version|版本|schema/i],
  ]){
    const e=await editor(base),before=e.exportSession(),invalid=structuredClone(input);mutate(invalid);
    assert.throws(()=>planInstanceImport(e,invalid,ids()),pattern);assert.deepEqual(e.exportSession(),before);
  }
  const incompatible=structuredClone(base);incompatible.schema.recordTypes.push({id:'other',version:1,fields:[{id:'name',dataType:'string'}]});
  const bad=structuredClone(input);bad.records[1].typeId='other';
  const e=await editor(incompatible);
  assert.throws(()=>planInstanceImport(e,bad,ids()),/type|类型/i);
});

test('only declared history lists are source references, optional lists retain their values',async()=>{
  const custom=structuredClone(base),payload=structuredClone(input);
  custom.schema.relationTypes[0].id='custom.link';custom.relations[0].typeId='custom.link';
  custom.schema.relationTypes[0].fields.find(field=>field.id==='source_ids').dataType='array';
  custom.schema.relationTypes[0].fields.push({id:'evidence',dataType:'array'});
  payload.relations[0].typeId='custom.link';payload.relations[0].fields.evidence=[{sourceId:'s',locator:'p.1'}];
  const e=await editor(custom),before=e.exportSession();
  const p=planInstanceImport(e,payload,ids());
  const relation=p.operations.find(op=>op.type==='relation.upsert').value;
  assert.deepEqual(relation.fields.source_ids,['s']);assert.deepEqual(relation.fields.evidence,[{sourceId:'s',locator:'p.1'}]);
  assert.equal(relation.fields.source_id,'new:s');assert.deepEqual(e.exportSession(),before);
  for(const value of [undefined,null,[]]){
    const batch=structuredClone(input);
    if(value===undefined)delete batch.relations[0].fields.source_ids;else batch.relations[0].fields.source_ids=value;
    const op=planInstanceImport(await editor(base),batch,ids()).operations.find(item=>item.type==='relation.upsert');
    assert.deepEqual(op.value.fields.source_ids,value);
  }
  for(const value of [['missing'],[null],[''],[' s ']]){
    const batch=structuredClone(input);batch.relations[0].fields.source_ids=value;
    const current=await editor(base),snapshot=current.exportSession();
    assert.throws(()=>planInstanceImport(current,batch,ids()),/r\.source_ids\[0\]/);
    assert.deepEqual(current.exportSession(),snapshot);
  }
  const missing=structuredClone(input);missing.sources=[];
  // Source s exists in the target, but must never be silently reused.
  const current=await editor(base),snapshot=current.exportSession();
  assert.throws(()=>planInstanceImport(current,missing,ids()),/不在导入批次/);
  assert.deepEqual(current.exportSession(),snapshot);
});

test('two history source references and a single reference map to their batch identities',async()=>{
  const target=structuredClone(base);target.sources.push({id:'t',title:'第二个目标旧来源',uri:'https://example.test/old'});
  const batch=structuredClone(input);batch.sources.push({id:'t',title:'第二个批次来源',uri:'https://example.test/new'});
  batch.relations[0].fields.source_ids=['s','t'];batch.relations[0].fields.source_id='t';
  const e=await editor(target),before=e.exportSession(),plan=planInstanceImport(e,batch,(kind,id)=>`new:${id}`);
  const relation=plan.operations.find(op=>op.type==='relation.upsert').value;
  assert.deepEqual(relation.fields.source_ids,['new:s','new:t']);assert.equal(relation.fields.source_id,'new:t');
  assert.deepEqual(e.exportSession(),before);
});

test('an existing missing history source remains openable and does not block unrelated text edits',async()=>{
  const broken=structuredClone(base);broken.relations[0].fields.source_ids=['absent'];
  const e=await editor(broken),before=e.exportSession();
  const relation=structuredClone(e.snapshot.relations.get('r'));relation.fields.description='修订';
  e.transact([{type:'relation.upsert',value:relation}]);
  assert.deepEqual(e.snapshot.relations.get('r').fields.source_ids,['absent']);
  assert.equal(e.snapshot.relations.get('r').fields.description,'修订');
  assert.notDeepEqual(e.exportSession(),before);
  const record=structuredClone(e.snapshot.records.get('a'));record.fields.name='其他编辑';
  e.transact([{type:'record.upsert',value:record}]);assert.equal(e.snapshot.records.get('a').fields.name,'其他编辑');
  const changed=structuredClone(e.snapshot.relations.get('r'));changed.fields.source_ids=['other-missing'];
  const snapshot=e.exportSession();assert.throws(()=>e.transact([{type:'relation.upsert',value:changed}]),/source_ids\[0\].*other-missing/);
  assert.deepEqual(e.exportSession(),snapshot);
  changed.fields.source_ids=['s'];e.transact([{type:'relation.upsert',value:changed}]);
  assert.deepEqual(e.snapshot.relations.get('r').fields.source_ids,['s']);
});

test('plan detects target, source and mapping changes while legacy editor keeps its history',async()=>{
  const e=await editor(base),plan=planInstanceImport(e,input,ids());
  const changed=structuredClone(input);changed.records[0].fields.name='不同';assert.throws(()=>verifyInstanceImportPlan(e,plan,changed),/变化/);
  const altered=structuredClone(plan);altered.operations[0].value.title='不同';assert.throws(()=>verifyInstanceImportPlan(e,altered,input),/变化/);
  const operations=verifyInstanceImportPlan(e,plan,input),before=e.exportSession().current;executeGraphBatch(e,operations);
  assert.equal(e.undo(),true);assert.deepEqual(e.exportSession().current,before);
  const later=await editor(base),preview=planInstanceImport(later,input,ids());
  executeGraphBatch(later,[{type:'record.upsert',value:{id:'other',typeId:'person',schemaVersion:1,fields:{name:'随后'}}}]);
  assert.throws(()=>verifyInstanceImportPlan(later,preview,input),/变化/);
});
