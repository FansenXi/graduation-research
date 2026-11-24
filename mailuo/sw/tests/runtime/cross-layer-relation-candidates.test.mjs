import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as viewEngine from '../../dist/view-engine/src/index.js';
import {importPack} from '../../dist/package-io/src/index.js';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=structuredClone;
const citation={id:'citation:letter',target:{kind:'relation',id:'relation:letter'},
  locator:{sourceId:'source:letter',versionId:'v1',pageId:'p12',range:{start:0,end:2},excerpt:'原文'},status:'verified'};

function setup(){
  const workspace=clone(fixture);
  workspace.views[0].authoredDisplay.layers.push({id:'layer:manuscript',name:'手稿',visible:true});
  workspace.citations=[clone(citation),{id:'citation:person',target:{kind:'record',id:'person:a'},locator:{sourceId:'source:letter'}}];
  const imported=importPack(workspace),graph=imported.editor.snapshot,schema=imported.editor.schema;
  const editor=new viewEngine.ViewEditor(workspace.views[0]);
  editor.transact([{type:'node-display.move',id:'node:b:letters',targetLayerId:'layer:manuscript',x:240,y:80,
    expectedEntityId:'person:b'}],graph);
  return {workspace,graph,schema,view:editor.view};
}
const endpoint=(nodeDisplayId,entityId,layerId,branches)=>({nodeDisplayId,entityId,layerId,branches});
const branch=(branchId,role,participantId)=>({branchId,role,participantId});
const inspect=(sample,nodeDisplayId,extra={})=>viewEngine.queryCrossLayerRelationCandidates({viewId:sample.view.id,
  config:sample.view.authoredDisplay,graph:sample.graph,schema:sample.schema,nodeDisplayId,...extra});
const query=(sample,nodeDisplayId,extra={})=>inspect(sample,nodeDisplayId,extra).candidates;

test('moving one display exposes the same multi-role relation in both directions without rewriting evidence',()=>{
  const sample=setup(),{workspace,view,graph}=sample;
  const before=clone(workspace),snapshotBefore=clone(graph),viewBefore=clone(view);
  const forward=query(sample,'node:a:letters',{citationIndex:workspace.citations});
  assert.deepEqual(forward,[{
    viewId:'view:layers',relationDisplayId:'display:letter:letters',relationDisplayLayerId:'layer:letters',
    relation:{id:'relation:letter',typeId:'fixture.correspondence',schemaVersion:1,
      roles:{sender:['person:a'],recipient:['person:b'],author:['person:a']},
      fields:{alias:'通信别名',source_id:'source:letter'}},
    from:endpoint('node:a:letters','person:a','layer:letters',[
      branch('sender','sender','person:a'),branch('author','author','person:a')]),
    to:endpoint('node:b:letters','person:b','layer:manuscript',[branch('recipient','recipient','person:b')]),
    visibility:{from:true,relationDisplay:true,to:true},evidence:{index:{state:'provided'},citations:[{
      reference:citation,locatorCheck:{state:'not-checked',reason:'source-versions-not-provided'}}]},
  }]);
  const reverse=query(sample,'node:b:letters',{citationIndex:workspace.citations});
  assert.equal(reverse.length,1);
  assert.deepEqual(reverse[0].from,endpoint('node:b:letters','person:b','layer:manuscript',[
    branch('recipient','recipient','person:b')]));
  assert.deepEqual(reverse[0].to,endpoint('node:a:letters','person:a','layer:letters',[
    branch('sender','sender','person:a'),branch('author','author','person:a')]));
  assert.deepEqual(reverse[0].relation,forward[0].relation);
  assert.deepEqual(reverse[0].evidence,{index:{state:'provided'},citations:[{
    reference:citation,locatorCheck:{state:'not-checked',reason:'source-versions-not-provided'}}]});
  assert.deepEqual(query(sample,'node:b:people',{citationIndex:workspace.citations}),[],
    'another display of the same object has its own relation display and does not inherit branches');
  assert.deepEqual(view.authoredDisplay.nodeDisplays.find(item=>item.id==='node:b:people'),{
    id:'node:b:people',entityId:'person:b',layerId:'layer:people',position:{x:115,y:120}});
  assert.deepEqual(view.authoredDisplay.relationDisplays,workspace.views[0].authoredDisplay.relationDisplays);
  assert.deepEqual(graph.relations.get('relation:letter'),workspace.relations[0]);
  assert.deepEqual(workspace.citations,[citation,{id:'citation:person',target:{kind:'record',id:'person:a'},locator:{sourceId:'source:letter'}}]);
  assert.deepEqual(workspace,before);assert.deepEqual(graph,snapshotBefore);assert.deepEqual(view,viewBefore);
  forward[0].relation.roles.sender.push('person:mutation');
  forward[0].evidence.citations[0].reference.locator.pageId='mutated';
  assert.deepEqual(graph,snapshotBefore);assert.deepEqual(workspace,before,'results must not alias caller-owned evidence');
  assert.deepEqual(viewEngine.authoredLayerDestinations(view.authoredDisplay,'node:a:letters','enter'),[]);
});

test('explicitly bound displays remain distinct and the current focus chooses the reverse candidate',()=>{
  const sample=setup(),config=sample.view.authoredDisplay;
  config.nodeDisplays.push({id:'node:b:second',entityId:'person:b',layerId:'layer:manuscript'});
  config.relationDisplays[0].branches.push({id:'recipient:second',role:'recipient',participantId:'person:b',nodeDisplayId:'node:b:second'});
  const candidates=query(sample,'node:a:letters');
  assert.deepEqual(candidates.map(item=>item.to),[
    endpoint('node:b:letters','person:b','layer:manuscript',[branch('recipient','recipient','person:b')]),
    endpoint('node:b:second','person:b','layer:manuscript',[branch('recipient:second','recipient','person:b')]),
  ]);
  assert.deepEqual(candidates.map(item=>item.evidence),[
    {index:{state:'not-provided',reason:'citation-index-not-provided'},citations:null},
    {index:{state:'not-provided',reason:'citation-index-not-provided'},citations:null}],
    'omitting the citation index means unknown, not an empty index');
  assert.deepEqual(query(sample,'node:b:second',{citationIndex:[]})[0].evidence,{index:{state:'provided'},citations:[]});
  assert.deepEqual(query(sample,'node:b:second')[0].from,endpoint('node:b:second','person:b','layer:manuscript',[
    branch('recipient:second','recipient','person:b')]));
});

test('visibility stays separate from identity and validity, including temporary session filters',()=>{
  const sample=setup(),config=sample.view.authoredDisplay,before=clone(config);
  config.layers.find(layer=>layer.id==='layer:manuscript').visible=false;
  assert.deepEqual(query(sample,'node:a:letters')[0].visibility,{from:true,relationDisplay:true,to:false});
  assert.deepEqual(query(sample,'node:a:letters',{sessionRevealedLayerIds:new Set(['layer:manuscript'])})[0].visibility,
    {from:true,relationDisplay:true,to:true});
  assert.deepEqual(query(sample,'node:a:letters',{sessionRevealedLayerIds:new Set(['layer:manuscript']),
    sessionHiddenLayerIds:new Set(['layer:manuscript']),visibleRelationDisplayIds:new Set()})[0].visibility,
    {from:true,relationDisplay:false,to:false});
  assert.deepEqual(query(sample,'node:b:letters',{visibleNodeDisplayIds:new Set(['node:a:letters'])})[0].visibility,
    {from:false,relationDisplay:true,to:true});
  config.layers.find(layer=>layer.id==='layer:manuscript').visible=true;
  assert.deepEqual(config,before,'temporary visibility and the query cannot rewrite the view');
});

test('dangling or invalid relation, role, display and branch references cannot produce candidates',()=>{
  const cases=[
    ['deleted relation',s=>s.graph.relations.delete('relation:letter')],
    ['relation key mismatch',s=>{s.graph.relations.get('relation:letter').id='relation:other';}],
    ['missing relation layer',s=>{s.view.authoredDisplay.relationDisplays[0].layerId='layer:missing';}],
    ['missing target layer',s=>{s.view.authoredDisplay.nodeDisplays.find(n=>n.id==='node:b:letters').layerId='layer:missing';}],
    ['missing target display',s=>{s.view.authoredDisplay.relationDisplays[0].branches[1].nodeDisplayId='node:missing';}],
    ['wrong displayed participant',s=>{s.view.authoredDisplay.relationDisplays[0].branches[1].nodeDisplayId='node:a:letters';}],
    ['wrong target role',s=>{s.view.authoredDisplay.relationDisplays[0].branches[1].role='sender';}],
    ['participant removed from role',s=>{s.graph.relations.get('relation:letter').roles.recipient=[];}],
    ['ambiguous participant',s=>{s.graph.relations.get('relation:letter').roles.recipient=['person:b','person:b'];}],
    ['missing participant record',s=>{s.graph.records.delete('person:b');}],
    ['unshown role has a missing participant',s=>{s.graph.relations.get('relation:letter').roles.author=['person:missing'];}],
    ['missing source reference',s=>{s.graph.sources.delete('source:letter');}],
    ['schema version mismatch',s=>{s.graph.relations.get('relation:letter').schemaVersion=999;}],
    ['invalid role array',s=>{s.graph.relations.get('relation:letter').roles.recipient='person:b';}],
  ];
  for(const [name,mutate] of cases){const sample=setup();mutate(sample);const result=inspect(sample,'node:a:letters');
    assert.deepEqual(result.candidates,[],name);assert.ok(result.issues.length,name+' has a diagnostic reason');}
  const sample=setup();
  for(const invalidatedTargets of [
    [{displayId:'display:letter:letters'}],
    [{displayId:'display:letter:letters',branchId:'recipient'}],
    [{displayId:'display:letter:letters',branchId:'sender'},{displayId:'display:letter:letters',branchId:'author'}],
  ])assert.deepEqual(query(sample,'node:a:letters',{invalidatedTargets}),[]);
  const unbound=setup();
  unbound.view.authoredDisplay.relationDisplays[0].branches=unbound.view.authoredDisplay.relationDisplays[0].branches.filter(b=>b.nodeDisplayId!=='node:a:letters');
  assert.deepEqual(query(unbound,'node:a:letters'),[],'a selected display without a branch is not a participant');
});

test('unrelated invalid branches do not invent participants or remove independent valid branches',()=>{
  const sample=setup(),display=sample.view.authoredDisplay.relationDisplays[0];
  display.branches.find(b=>b.id==='author').role='recipient';
  const result=query(sample,'node:a:letters');
  assert.equal(result.length,1);
  assert.deepEqual(result[0].from.branches,[branch('sender','sender','person:a')]);
  assert.deepEqual(result[0].relation.roles,{sender:['person:a'],recipient:['person:b'],author:['person:a']});
});

test('candidate direction and identity ignore coordinates and sidebar order',()=>{
  const sample=setup(),original=query(sample,'node:a:letters',{citationIndex:[]});
  sample.view.authoredDisplay.layers.reverse();
  for(const node of sample.view.authoredDisplay.nodeDisplays)node.position={x:-999,y:999};
  assert.deepEqual(query(sample,'node:a:letters',{citationIndex:[]}),original);
});

test('citation locator checks distinguish missing input, invalid references, matching and unavailable text',()=>{
  const sample=setup();
  const result=extras=>query(sample,'node:a:letters',{citationIndex:sample.workspace.citations,...extras})[0].evidence;
  assert.deepEqual(result({}).citations[0].locatorCheck,{state:'not-checked',reason:'source-versions-not-provided'},
    'a stored verified flag alone is not a current locator check');
  const versions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p12',text:'原文后续'}]}];
  assert.deepEqual(result({sourceVersions:versions}).citations[0].locatorCheck,
    {state:'verified',reason:'locator-matches-source-version'});
  assert.deepEqual(result({sourceVersions:[]}).citations[0].locatorCheck,
    {state:'unavailable',reason:'version-unavailable'});
  const malformed=clone(citation);delete malformed.locator.pageId;
  const invalid=query(sample,'node:a:letters',{citationIndex:[malformed],sourceVersions:versions})[0].evidence;
  assert.equal(invalid.citations[0].locatorCheck.state,'invalid');
  assert.match(invalid.citations[0].locatorCheck.reason,/pageId/);
  const badIndex=query(sample,'node:a:letters',{citationIndex:[{id:'invalid'}]})[0].evidence;
  assert.equal(badIndex.index.state,'invalid');assert.match(badIndex.index.reason,/target/);assert.equal(badIndex.citations,null);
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

test('every source_ids reference must resolve on both sides without changing the historical evidence',()=>{
  const sample=setupSourceArray(),{graph,view}=sample;
  const before=clone({graph,view,workspace:sample.workspace});
  const options={citationIndex:[citation],sourceVersions:[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p12',text:'原文后续'}]}]};
  for(const id of ['node:a:letters','node:b:letters']){
    const result=inspect(sample,id,options);
    assert.equal(result.candidates.length,1);
    assert.deepEqual(result.issues,[]);
    assert.deepEqual(result.candidates[0].relation.fields.source_ids,['source:review','source:archive']);
    assert.deepEqual(result.candidates[0].evidence.citations[0].locatorCheck,
      {state:'verified',reason:'locator-matches-source-version'});
  }
  assert.deepEqual({graph,view,workspace:sample.workspace},before);

  // A matching separate citation cannot replace another missing source reference.
  graph.sources.delete('source:archive');
  const missingBefore=clone({graph,view,workspace:sample.workspace});
  for(const id of ['node:a:letters','node:b:letters']){
    const result=inspect(sample,id,options);
    assert.deepEqual(result.candidates,[]);
    assert.deepEqual(result.issues,[{kind:'relation-display',displayId:'display:letter:letters',relationId:'relation:letter',
      reason:'relation-invalid',detail:'missing source-reference source_ids[1]: source:archive'}]);
  }
  assert.deepEqual({graph,view,workspace:sample.workspace},missingBefore,
    'a failed lookup cannot delete or rewrite the relation, citations, remaining sources or displays');
  assert.deepEqual(graph.relations.get('relation:letter').fields.source_ids,['source:review','source:archive']);
  assert.deepEqual(graph.sources.get('source:review'),{id:'source:review',title:'评论'});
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
  const mismatched=setupSourceArray();
  mismatched.graph.sources.set('source:archive',{id:'source:other',title:'错误身份'});
  assert.equal(inspect(mismatched,'node:a:letters').issues[0].detail,
    'missing source-reference source_ids[1]: source:archive');
  const notArray=setupSourceArray();notArray.graph.relations.get('relation:letter').fields.source_ids='';
  assert.equal(inspect(notArray,'node:a:letters').issues[0].detail,'invalid source-reference source_ids');
  for(const value of [[],null,undefined]){
    const sample=setupSourceArray(),fields=sample.graph.relations.get('relation:letter').fields;
    if(value===undefined)delete fields.source_ids;else fields.source_ids=value;
    assert.equal(query(sample,'node:a:letters').length,1,'an empty optional array remains valid');
    assert.deepEqual(fields.tags,['source:unrelated-tag'],'unrelated arrays are not source references');
  }
});

test('ordinary same-name arrays are not checked as source references',()=>{
  const sample=setupSourceArray(),definition=sample.schema.toJSON();
  definition.relationTypes[0].fields.find(field=>field.id==='source_ids').dataType='array';
  definition.relationTypes[0].id='custom.link';sample.schema=new SchemaRegistry(definition);
  const relation=sample.graph.relations.get('relation:letter');relation.typeId='custom.link';
  relation.fields.source_ids=['missing',null,{sourceId:'source:missing'}];
  assert.equal(query(sample,'node:a:letters').length,1);
  assert.deepEqual(relation.fields.source_ids,['missing',null,{sourceId:'source:missing'}]);
});
