import test from 'node:test';
import assert from 'node:assert/strict';
import {assertFrozenJsonData,checkJsonData} from '../../dist/package-io/src/json-data.js';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';

function freeze(value){
  if(value&&typeof value==='object'){
    for(const child of Object.values(value))freeze(child);
    Object.freeze(value);
  }
  return value;
}
function definitions(){
  return {
    presentation:{palette:['ink']},
    recordTypes:[{id:'note',version:1,fields:[{id:'title',dataType:'string',validation:{minLength:3}}]}],
    relationTypes:[{id:'link',version:1,roles:{from:{min:1,allowedTypes:['note']}},fields:[]}]
  };
}
test('a checked snapshot has isolated schema editors, readers, field kinds and presentation',()=>{
  const input=freeze(definitions());
  assertFrozenJsonData(input);
  const a=SchemaRegistry.fromWorkspace(input),b=SchemaRegistry.fromWorkspace(input);
  const copy=a.toJSON();
  copy.recordTypes[0].fields[0].validation.minLength=0;
  copy.relationTypes[0].roles.from.allowedTypes.push('other');
  copy.presentation.palette[0]='changed';
  a.getRecordType('note').fields.splice(0);
  a.getRelationType('link').roles.from.min=0;
  a.listRecordTypes()[0].id='changed';
  a.referenceFields('record','note').fields[0].dataType='number';
  assert.deepEqual(a.toJSON(),definitions());
  const next=definitions();
  for(const row of [next.recordTypes[0],next.relationTypes[0]])row.version++;
  a.registerRecordType(next.recordTypes[0]);
  a.registerRelationType(next.relationTypes[0]);
  next.recordTypes[0].fields[0].validation.minLength=0;
  next.relationTypes[0].roles.from.min=0;
  assert.equal(a.getRecordType('note').version,2);
  assert.equal(a.getRecordType('note').fields[0].validation.minLength,3);
  assert.equal(a.getRelationType('link').roles.from.min,1);
  assert.deepEqual(b.toJSON(),definitions());
  assert.deepEqual(input,definitions());
});
test('a shallow freeze, a partial proof and later registration cannot lend mutable definitions',()=>{
  const input=Object.freeze(definitions());
  assertFrozenJsonData(freeze(input.recordTypes[0].fields));
  assert.equal(checkJsonData(input,'schema',new Set(),true),false);
  assert.throws(()=>assertFrozenJsonData(input));
  const a=SchemaRegistry.fromWorkspace(input);
  input.recordTypes[0].fields=[];
  input.relationTypes[0].roles.from.allowedTypes[0]='edited';
  input.presentation.palette[0]='changed';
  assert.deepEqual(a.toJSON(),definitions());
});
test('deep JSON proof never replaces definition, role or version validation',()=>{
  for(const edit of [
    s=>s.recordTypes.push(structuredClone(s.recordTypes[0])),
    s=>s.relationTypes.push(structuredClone(s.relationTypes[0])),
    s=>s.recordTypes[0].fields[0].dataType='not-a-type',
    s=>s.relationTypes[0].roles.from.max=0,
    s=>s.presentation=[]
  ]){
    const input=definitions();edit(input);freeze(input);assertFrozenJsonData(input);
    let expected;
    assert.throws(()=>new SchemaRegistry(input),e=>{expected=e.message;return true;});
    assert.throws(()=>SchemaRegistry.fromWorkspace(input),{message:expected});
  }
});
