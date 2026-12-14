import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stageGraphTransaction,WorkspaceEditor} from '../../dist/command-engine/src/index.js';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';
import {prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url)));
const fresh=()=>({...structuredClone(input),formatVersion:'0.5.3',exchange:{format:'mailuo-exchange',version:1}});
function ownedGraph(){
  const doc=fresh(),index=items=>new Map(items.map(item=>[item.id,item]));
  return {snapshot:{records:index(doc.records),relations:index(doc.relations),sources:index(doc.sources),revision:17},
    schema:new SchemaRegistry(doc.schema)};
}
const rename=()=>({type:'record.upsert',value:{...input.records[0],fields:{name:'新姓名'}}});
const migrate=()=>({type:'schema.migrate',value:{next:{...input.schema.recordTypes[0],version:2,
  fields:[{id:'surname',dataType:'string',required:true}]},rename:{name:'surname'}}});

test('graph staging owns its indexes, shares untouched rows and detaches each new row from the command',()=>{
  const base=ownedGraph(),op=rename();
  const {draft,changed}=stageGraphTransaction(base,[op]);
  assert.deepEqual(changed,['person:a']);
  for(const key of ['records','relations','sources'])assert.notEqual(draft.snapshot[key],base.snapshot[key]);
  assert.equal(draft.snapshot.records.get('person:b'),base.snapshot.records.get('person:b'));
  assert.equal(draft.snapshot.relations.get('relation:letter'),base.snapshot.relations.get('relation:letter'));
  assert.equal(draft.schema,base.schema);
  op.value.fields.name='稍后输入';
  assert.equal(draft.snapshot.records.get('person:a').fields.name,'新姓名');
  assert.equal(base.snapshot.records.get('person:a').fields.name,'甲');
  assert.equal(base.snapshot.revision,17);
});

test('migration and the final checks are atomic even after a valid operation in the same batch',()=>{
  const base=ownedGraph(),original=structuredClone(base.snapshot),schema=base.schema.toJSON();
  const {draft}=stageGraphTransaction(base,[rename(),migrate()]);
  assert.equal(draft.schema.getRecordType('fixture.person').version,2);
  assert.deepEqual(draft.snapshot.records.get('person:a').fields,{surname:'新姓名'});
  assert.deepEqual(draft.snapshot.records.get('person:b').fields,{surname:'乙'});
  assert.throws(()=>stageGraphTransaction(base,[migrate(),{type:'record.delete',id:'person:b'}]),/referenced/);
  assert.deepEqual(base.snapshot,original);
  assert.deepEqual(base.schema.toJSON(),schema);
  base.snapshot.relations.get('relation:letter').roles.sender=['absent'];
  assert.throws(()=>stageGraphTransaction(base,[rename()]),/dangling/);
  assert.equal(base.snapshot.records.get('person:a').fields.name,'甲');
});

test('ordinary editor publications remain isolated across schema writes, undo, redo and branching',()=>{
  const {snapshot,schema}=ownedGraph(),editor=new WorkspaceEditor(snapshot,schema);
  const old=editor.snapshot;
  editor.transact([rename()]);editor.transact([migrate()]);
  old.records.get('person:b').fields.name='外部编辑';
  editor.snapshot.records.get('person:a').fields.surname='第二次外部编辑';
  assert.equal(editor.snapshot.records.get('person:a').fields.surname,'新姓名');
  assert.equal(editor.undo(),true);assert.equal(editor.schema.getRecordType('fixture.person').version,1);
  assert.equal(editor.snapshot.records.get('person:b').fields.name,'乙');
  assert.equal(editor.redo(),true);assert.equal(editor.schema.getRecordType('fixture.person').version,2);
  editor.undo();editor.undo();
  assert.equal(editor.transact([rename()]).revision,20);
  assert.equal(editor.canRedo,false);
});

test('mutable V3 batch input, its result and the change log never share nested caller data',async()=>{
  const doc=fresh(),op=rename();
  doc.records[1].extra={tags:['保留']};
  const result=await prepareVersionedWorkspaceBatch(doc,[op]);
  result.workspace.records[1].extra.tags.push('后写');
  doc.relations[0].roles.sender.length=0;
  op.value.fields.name='后写';
  result.changes[0].after.value.fields.name='修改变更记录';
  assert.deepEqual(doc.records[1].extra.tags,['保留']);
  assert.deepEqual(result.workspace.relations[0].roles.sender,['person:a']);
  assert.equal(result.workspace.records[0].fields.name,'新姓名');
});

test('field source checks reject unknown shapes and editable reads stay independent of the metadata',async()=>{
  const {isFieldSources,readFieldSources}=await import('../../dist/core-model/src/field-sources.js');
  const fields=input.schema.recordTypes[0].fields,entry={fieldId:'name',sourceIds:['source:letter']};
  const links={format:'mailuo-field-sources',version:1,fields:[entry]};
  assert.equal(isFieldSources(links,fields),true);
  const copy=readFieldSources(links,fields);
  copy.fields[0].sourceIds.push('added');
  assert.deepEqual(links.fields[0].sourceIds,['source:letter']);
  for(const invalid of [null,{...links,future:true},{...links,fields:[entry,entry]},
    {...links,fields:[{...entry,sourceIds:['a','a']}]},{...links,fields:[{...entry,fieldId:'missing'}]}]){
    assert.equal(isFieldSources(invalid,fields),false);
    assert.equal(readFieldSources(invalid,fields),undefined);
  }
});

test('reference checks read only the current field identifiers and kinds without sharing schema definitions',()=>{
  const {schema}=ownedGraph(),record=input.schema.recordTypes[0],relation=input.schema.relationTypes[0];
  const next={...record,version:2,fields:[{id:'book',dataType:'source-reference',label:'文献',required:true,vendor:{opaque:[1,2]}}]};
  const earlier=schema.referenceFields('record',record.id);
  assert.deepEqual(earlier,{version:1,fields:[{id:'name',dataType:'string'}]});
  schema.registerRecordType(next);
  assert.equal(earlier.version,1);
  const active=schema.referenceFields('record',record.id);
  assert.deepEqual(active,{version:2,fields:[{id:'book',dataType:'source-reference'}]});
  active.fields[0].id='changed';
  assert.deepEqual(schema.getRecordType(record.id),next);
  const fields=schema.referenceFields('relation',relation.id);
  assert.deepEqual(fields,{version:relation.version,fields:relation.fields.map(({id,dataType})=>({id,dataType}))});
  fields.fields.length=0;
  assert.deepEqual(schema.getRelationType(relation.id),relation);
  assert.equal(schema.referenceFields('record',relation.id),undefined);
});
