import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as viewEngine from '../../dist/view-engine/src/index.js';
import {importPack} from '../../dist/package-io/src/index.js';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=structuredClone;

/** The fixture's relation display lives on layer:letters while node:b:letters is moved to
 *  layer:manuscript. That is now an in-layer rule violation, not a navigation candidate. */
function setup(){
  const workspace=clone(fixture);
  const config=workspace.views[0].authoredDisplay;
  config.layers.push({id:'layer:manuscript',name:'手稿',visible:true});
  // Simulate a historical project: the cross-layer binding predates the current validation and
  // must be read and diagnosed rather than created through a transaction.
  config.nodeDisplays.find(node=>node.id==='node:b:letters').layerId='layer:manuscript';
  const imported=importPack(workspace),graph=imported.editor.snapshot,schema=imported.editor.schema;
  return {workspace,graph,schema,view:new viewEngine.ViewEditor(workspace.views[0]).view};
}
const inspect=(sample,nodeDisplayId,extra={})=>viewEngine.queryCrossLayerRelationCandidates({viewId:sample.view.id,
  config:sample.view.authoredDisplay,graph:sample.graph,schema:sample.schema,nodeDisplayId,...extra});

test('a cross-layer relation display is diagnosed and never becomes a candidate',()=>{
  const sample=setup(),before=clone({workspace:sample.workspace,graph:sample.graph,view:sample.view});
  for(const id of ['node:a:letters','node:b:letters']){
    const result=inspect(sample,id);
    assert.deepEqual(result.candidates,[],'ordinary relations cannot cross layers');
    const mismatch=result.issues.filter(issue=>issue.reason==='relation-display-layer-mismatch');
    assert.equal(mismatch.length,1);
    assert.equal(mismatch[0].kind,'branch');assert.equal(mismatch[0].displayId,'display:letter:letters');
    assert.equal(mismatch[0].relationId,'relation:letter');assert.equal(mismatch[0].nodeDisplayId,'node:b:letters');
  }
  assert.deepEqual({workspace:sample.workspace,graph:sample.graph,view:sample.view},before,'diagnosis never repairs the old data');
});

test('a same-layer relation display is not a cross-layer candidate and has no diagnostic',()=>{
  const sample=setup();
  sample.view.authoredDisplay.nodeDisplays.find(node=>node.id==='node:b:letters').layerId='layer:letters';
  const result=inspect(sample,'node:a:letters');
  assert.deepEqual(result.candidates,[]);assert.deepEqual(result.issues,[]);
});

test('dangling relation, layer, display, role and participant references stay diagnosed',()=>{
  const cases=[
    ['deleted relation',s=>s.graph.relations.delete('relation:letter'),'relation-missing'],
    ['missing relation layer',s=>{s.view.authoredDisplay.relationDisplays[0].layerId='layer:missing';},'layer-missing'],
    ['missing target display',s=>{s.view.authoredDisplay.relationDisplays[0].branches[1].nodeDisplayId='node:missing';},'node-display-missing'],
    ['wrong displayed participant',s=>{s.view.authoredDisplay.relationDisplays[0].branches[1].nodeDisplayId='node:a:letters';},'node-display-mismatch'],
    ['unknown target role',s=>{s.view.authoredDisplay.relationDisplays[0].branches[1].role='missing-role';},'role-missing'],
    ['participant removed from role',s=>{s.graph.relations.get('relation:letter').roles.recipient=[];},'participant-removed'],
    ['ambiguous participant',s=>{s.graph.relations.get('relation:letter').roles.recipient=['person:b','person:b'];},'relation-invalid'],
    ['missing participant record',s=>{s.graph.records.delete('person:b');},'relation-invalid'],
    ['missing source reference',s=>{s.graph.sources.delete('source:letter');},'relation-invalid'],
    ['schema version mismatch',s=>{s.graph.relations.get('relation:letter').schemaVersion=999;},'relation-invalid'],
    ['invalid role array',s=>{s.graph.relations.get('relation:letter').roles.recipient='person:b';},'relation-invalid'],
  ];
  for(const [name,mutate,reason] of cases){
    const sample=setup();mutate(sample);const result=inspect(sample,'node:a:letters');
    assert.deepEqual(result.candidates,[],name);
    assert.ok(result.issues.some(issue=>issue.reason===reason),`${name}: expected ${reason}, got ${result.issues.map(issue=>issue.reason)}`);
  }
});

test('invalidated targets are diagnosed without rewriting displays or relations',()=>{
  const sample=setup(),before=clone({workspace:sample.workspace,graph:sample.graph,view:sample.view});
  const result=inspect(sample,'node:a:letters',{invalidatedTargets:[{displayId:'display:letter:letters'}]});
  assert.deepEqual(result.candidates,[]);
  assert.deepEqual(result.issues,[{kind:'relation-display',displayId:'display:letter:letters',relationId:'relation:letter',reason:'requires-reattachment'}]);
  assert.deepEqual({workspace:sample.workspace,graph:sample.graph,view:sample.view},before);
});

function setupSourceArray(){
  const sample=setup(),definition=sample.schema.toJSON();
  definition.relationTypes[0].id='history.rel.correspondence';
  sample.graph.relations.get('relation:letter').typeId='history.rel.correspondence';
  definition.relationTypes[0].fields.push({id:'source_ids',dataType:'source-reference-list'},{id:'tags',dataType:'array'});
  sample.schema=new SchemaRegistry(definition);
  sample.graph.sources.set('source:review',{id:'source:review',title:'评论'});
  sample.graph.sources.set('source:archive',{id:'source:archive',title:'档案'});
  sample.graph.relations.get('relation:letter').fields.source_ids=['source:review','source:archive'];
  sample.graph.relations.get('relation:letter').fields.tags=['source:unrelated-tag'];
  return sample;
}

test('every source_ids reference is still validated on both sides of a diagnosed display',()=>{
  const sample=setupSourceArray(),before=clone({graph:sample.graph,view:sample.view,workspace:sample.workspace});
  for(const id of ['node:a:letters','node:b:letters']){
    const result=inspect(sample,id,{citationIndex:[],sourceVersions:[]});
    assert.deepEqual(result.candidates,[]);
    assert.deepEqual(result.issues.map(issue=>issue.reason),['relation-display-layer-mismatch']);
  }
  assert.deepEqual({graph:sample.graph,view:sample.view,workspace:sample.workspace},before);

  sample.graph.sources.delete('source:archive');
  const result=inspect(sample,'node:a:letters');
  assert.deepEqual(result.issues,[{kind:'relation-display',displayId:'display:letter:letters',relationId:'relation:letter',
    reason:'relation-invalid',detail:'missing source-reference source_ids[1]: source:archive'}]);
  assert.deepEqual(sample.graph.relations.get('relation:letter').fields.source_ids,['source:review','source:archive'],
    'a failed lookup cannot rewrite historical evidence');
});

test('source_ids validates every array item and retains optional empty arrays',()=>{
  for(const [value,detail] of [
    [['source:missing','source:archive'],'missing source-reference source_ids[0]: source:missing'],
    [['source:review',''],'invalid source-reference source_ids[1]'],
    [['source:review',null],'invalid source-reference source_ids[1]'],
    [['source:review',42],'invalid source-reference source_ids[1]'],
  ]){
    const sample=setupSourceArray();sample.graph.relations.get('relation:letter').fields.source_ids=value;
    const result=inspect(sample,'node:a:letters');
    assert.deepEqual(result.candidates,[]);assert.equal(result.issues[0].reason,'relation-invalid');
    assert.equal(result.issues[0].detail,detail);
  }
  const notArray=setupSourceArray();notArray.graph.relations.get('relation:letter').fields.source_ids='';
  assert.equal(inspect(notArray,'node:a:letters').issues[0].detail,'invalid source-reference source_ids');
});

test('ordinary same-name arrays are not checked as source references',()=>{
  const sample=setupSourceArray(),definition=sample.schema.toJSON();
  definition.relationTypes[0].fields.find(field=>field.id==='source_ids').dataType='array';
  definition.relationTypes[0].id='custom.link';sample.schema=new SchemaRegistry(definition);
  const relation=sample.graph.relations.get('relation:letter');relation.typeId='custom.link';
  relation.fields.source_ids=['missing',null,{sourceId:'source:missing'}];
  const result=inspect(sample,'node:a:letters');
  assert.deepEqual(result.candidates,[]);
  assert.deepEqual(result.issues.map(issue=>issue.reason),['relation-display-layer-mismatch'],'only the layer rule remains');
  assert.deepEqual(relation.fields.source_ids,['missing',null,{sourceId:'source:missing'}]);
});
