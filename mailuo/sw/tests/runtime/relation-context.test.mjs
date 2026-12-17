import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {relationContext} from '../../tools/project-client/relation-context.mjs';

const fixture = JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function workspace() {
  const w = structuredClone(fixture);
  w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  w.schema.relationTypes.push({id:'other',version:1,roles:{witness:{min:1}},fields:[{id:'source',dataType:'source-reference'}]});
  w.relations[0].mailuoSemantics={format:'mailuo-relation-semantics',version:1,fusionSeed:1,sourceRelationIds:['relation:letter','old'],items:[
    {id:'s1',relationTypeId:'fixture.correspondence',schemaVersion:1,roles:{sender:['person:a'],recipient:['person:b']},fields:{source_id:'source:letter'}},
    {id:'s2',relationTypeId:'other',schemaVersion:1,roles:{witness:['person:c']},fields:{source:'source:other'},sourceIds:['source:other']}
  ]};
  w.sources.push({id:'source:other',title:'另一个来源'});
  w.citations=[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:other',versionId:'v1',pageId:'p1',excerpt:'证据'}}];
  w.contexts=[{context:{id:'context:1'},claims:[{id:'claim:1',statement:'主张',evidence:{relationIds:['relation:letter'],sourceIds:['source:other']}}]}];
  w.organization={version:1,lineages:[{id:'lineage:1',skeletonIds:[],baseRelationIds:['relation:letter'],steps:[]}]};
  return w;
}
test('finds non-primary semantic participants, all semantics, displays and direct evidence',()=>{
  const w=workspace(), before=structuredClone(w), result=relationContext(w,{recordId:'person:c'}), relation=result.relations[0];
  assert.equal(relation.id,'relation:letter');
  assert.deepEqual(relation.semantics.map(x=>x.id),['s1','s2']);
  assert.deepEqual(relation.participants.map(x=>x.name),['甲','乙','丙']);
  assert.deepEqual(relation.displays.map(x=>[x.view.id,x.layer.id,x.display.id]),[['view:layers','layer:letters','display:letter:letters'],['view:layers','layer:people','display:letter:people']]);
  assert.ok(relation.references.some(x=>x.path==='/citations/0/target/id'));
  assert.ok(relation.references.some(x=>x.path==='/contexts/0/claims/0/evidence/relationIds/0'));
  assert.ok(relation.references.some(x=>x.path==='/organization/lineages/0/baseRelationIds/0'));
  assert.equal(relation.evidence.find(x=>x.path==='/citations/0').value.locator.excerpt,'证据');
  assert.deepEqual(result.sources.map(x=>x.id),['source:letter','source:other']);
  assert.equal(result.relationTypes.length,2);
  assert.doesNotThrow(()=>JSON.stringify(result));
  result.relations[0].semantics[0].roles.sender[0]='changed';
  assert.deepEqual(w,before);
});
test('legacy semantic identity is stable and empty matches and errors are explicit',()=>{
  const w=structuredClone(fixture);
  assert.equal(relationContext(w,{relationId:'relation:letter'}).relations[0].semantics[0].id,'legacy-relation:relation:letter');
  w.records.push({id:'alone',typeId:'fixture.person',schemaVersion:1,fields:{name:'独立'}});
  assert.deepEqual(relationContext(w,{recordId:'alone'}).relations,[]);
  assert.throws(()=>relationContext(w,{}),/指定一个/);
  assert.throws(()=>relationContext(w,{recordId:'alone',relationId:'relation:letter'}),/指定一个/);
  assert.throws(()=>relationContext(w,{relationId:'missing'}),/找不到/);
});
