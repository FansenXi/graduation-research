import test from 'node:test';
import assert from 'node:assert/strict';
import {adjacencyProjection,projectAuthoredDisplays} from '../../dist/projection-engine/src/index.js';
import {SemanticProjector} from '../../dist/projection-engine/src/semantic.js';

const record=id=>({id,typeId:'example.person',schemaVersion:1,fields:{tier:'overview',name:id}});
const relation=(id,roles)=>({id,typeId:'example.relationship',schemaVersion:1,roles,fields:{alias:'用户关系别名',source:'source:1'}});
const node=(id,entityId,layerId)=>({id,entityId,layerId});
const branch=(id,role,participantId,nodeDisplayId)=>({id,role,participantId,nodeDisplayId});
const display=(id,relationId,layerId,branches)=>({id,relationId,layerId,branches});

function fixture(){
  const records=new Map(['a','b','c','p','q','b:c'].map(id=>[id,record(id)]));
  const relations=new Map([
    ['r:shared',relation('r:shared',{sender:['a'],author:['a'],recipient:['b','c']})],
    ['r:other',relation('r:other',{sender:['a'],recipient:['b']})],
    ['a:b',relation('a:b',{member:['c','p','q']})],
    ['a',relation('a',{member:['b:c','p','q']})],
  ]);
  const nodeDisplays=[node('a:A','a','A'),node('b:A','b','A'),node('c:A','c','A'),
    node('a:B','a','B'),node('b:B','b','B'),node('c:B','c','B'),
    node('a:A2','a','A'),node('b:A2','b','A'),node('c:A2','c','A'),
    node('node:c','c','A'),node('node:b:c','b:c','A')];
  const shared=(suffix)=>[branch('send','sender','a',`a:${suffix}`),branch('author','author','a',`a:${suffix}`),
    branch('receive-b','recipient','b',`b:${suffix}`),branch('receive-c','recipient','c',`c:${suffix}`)];
  const relationDisplays=[display('shared:A','r:shared','A',shared('A')),
    display('shared:B','r:shared','B',shared('B')),display('shared:A2','r:shared','A',shared('A2')),
    display('other:A','r:other','A',[branch('send','sender','a','a:A'),branch('receive-b','recipient','b','b:A')]),
    display('a:b','a:b','A',[branch('c','member','c','node:c')]),
    display('a','a','A',[branch('b:c','member','b:c','node:b:c')])];
  const overrides=[{displayId:'shared:A',branchId:'receive-c',property:'width',value:3},
    {displayId:'shared:A',branchId:'author',property:'color',value:'#aabbcc'},
    {displayId:'shared:B',property:'label',value:'另一层'}];
  return {viewId:'view:1',records,relations,nodeDisplays,relationDisplays,overrides};
}
const target=edge=>JSON.stringify([edge.viewId,edge.displayId,edge.branchId]);
const keyedEdges=result=>new Map(result.edges.map(edge=>[target(edge),edge]));
const targets=result=>result.invalidatedTargets.map(item=>JSON.stringify([item.displayId,item.branchId??null])).sort();

test('same relation in two layers and twice in one layer has independent display and branch identities',()=>{
  const input=fixture(),before=structuredClone(input);
  const result=projectAuthoredDisplays(input);
  assert.deepEqual(input,before);
  assert.deepEqual(result.issues,[]);
  assert.deepEqual(result.orphanedOverrides,[]);
  for(const [id,layer] of [['shared:A','A'],['shared:B','B'],['shared:A2','A']]){
    const edges=result.edges.filter(edge=>edge.displayId===id);
    assert.equal(edges.length,4);
    assert.ok(edges.every(edge=>edge.viewId==='view:1'&&edge.layerId===layer&&edge.relationId==='r:shared'));
    const hub=result.nodes.find(item=>item.kind==='aggregate'&&item.displayId===id);
    assert.equal(hub.memberRenderIds.length,3);
    assert.ok(edges.every(edge=>edge.source===hub.renderId&&hub.memberRenderIds.includes(edge.target)));
  }
  assert.equal(new Set(result.edges.filter(edge=>edge.relationId==='r:shared').map(edge=>edge.renderId)).size,12);
  assert.equal(new Set(result.nodes.filter(item=>item.kind==='record'&&item.entityId==='a').map(item=>item.renderId)).size,3);
  const sender=result.edges.find(edge=>edge.displayId==='shared:A'&&edge.branchId==='send');
  const author=result.edges.find(edge=>edge.displayId==='shared:A'&&edge.branchId==='author');
  assert.equal(sender.target,author.target);
  assert.notEqual(sender.renderId,author.renderId);
  assert.deepEqual([sender.role,author.role],['sender','author']);
  assert.deepEqual(input.relations.get('r:shared').roles,{sender:['a'],author:['a'],recipient:['b','c']});
  assert.equal(input.relations.get('r:shared').fields.alias,'用户关系别名');
});

test('same endpoints of distinct relations remain distinct and IDs are scoped to the view',()=>{
  const input=fixture(),first=projectAuthoredDisplays(input);
  const second=projectAuthoredDisplays({...input,viewId:'view:2'});
  const edges=first.edges.filter(edge=>edge.displayId==='shared:A'||edge.displayId==='other:A');
  const shared=edges.find(edge=>edge.displayId==='shared:A'&&edge.role==='sender');
  const other=edges.find(edge=>edge.displayId==='other:A'&&edge.role==='sender');
  assert.equal(shared.target,other.target);
  assert.notEqual(shared.relationId,other.relationId);
  assert.notEqual(shared.source,other.source);
  assert.notEqual(shared.renderId,other.renderId);
  assert.notEqual(shared.renderId,second.edges.find(edge=>edge.displayId==='shared:A'&&edge.role==='sender').renderId);
});

test('tuple IDs do not collide when identifiers contain separators',()=>{
  const result=projectAuthoredDisplays(fixture());
  const left=result.edges.find(edge=>edge.displayId==='a:b'&&edge.branchId==='c');
  const right=result.edges.find(edge=>edge.displayId==='a'&&edge.branchId==='b:c');
  assert.equal(left.relationId,'a:b');assert.equal(right.relationId,'a');
  assert.equal(`${left.displayId}:${left.branchId}`,`${right.displayId}:${right.branchId}`);
  assert.notEqual(left.renderId,right.renderId);
  assert.notEqual(left.source,right.source);
  assert.notEqual(left.target,right.target);
  assert.deepEqual(JSON.parse(left.renderId),['relation-branch','view:1','a:b','c']);
});

test('reordering nodes, displays, branches, roles and role arrays preserves identity and bindings',()=>{
  const input=fixture(),before=keyedEdges(projectAuthoredDisplays(input));
  const reordered=structuredClone(input);
  reordered.nodeDisplays.reverse();reordered.relationDisplays.reverse();
  for(const item of reordered.relationDisplays)item.branches.reverse();
  const original=reordered.relations.get('r:shared');
  original.roles=Object.fromEntries(Object.entries(original.roles).reverse().map(([role,ids])=>[role,[...ids].reverse()]));
  const after=keyedEdges(projectAuthoredDisplays(reordered));
  assert.equal(after.size,before.size);
  for(const [key,edge] of before)assert.deepEqual(after.get(key),edge);
});

test('visibility filters hide nodes and displays without orphaning overrides',()=>{
  const input=fixture();
  input.visibleNodeDisplayIds=new Set(input.nodeDisplays.map(item=>item.id).filter(id=>id!=='c:A'));
  input.visibleRelationDisplayIds=new Set(input.relationDisplays.map(item=>item.id).filter(id=>id!=='shared:B'));
  const result=projectAuthoredDisplays(input);
  assert.equal(result.edges.some(edge=>edge.displayId==='shared:A'&&edge.branchId==='receive-c'),false);
  assert.equal(result.edges.some(edge=>edge.displayId==='shared:B'),false);
  assert.deepEqual(result.issues,[]);assert.deepEqual(result.orphanedOverrides,[]);assert.deepEqual(result.invalidatedTargets,[]);
  assert.ok(result.edges.some(edge=>edge.displayId==='shared:A'&&edge.branchId==='author'));
});

test('a removed participant invalidates only affected branches and preserves original overrides',()=>{
  const input=fixture();
  input.relations.get('r:shared').roles.recipient=['b'];
  const original=structuredClone(input);
  const result=projectAuthoredDisplays(input);
  assert.deepEqual(input,original);
  assert.deepEqual(result.issues.map(item=>[item.displayId,item.branchId,item.reason]),[
    ['shared:A','receive-c','participant-removed'],['shared:B','receive-c','participant-removed'],
    ['shared:A2','receive-c','participant-removed'],
  ]);
  assert.deepEqual(result.orphanedOverrides,[{displayId:'shared:A',branchId:'receive-c',overrideIndex:0,reason:'participant-removed'}]);
  assert.deepEqual(targets(result),['["shared:A","receive-c"]','["shared:A2","receive-c"]','["shared:B","receive-c"]']);
  assert.ok(result.edges.some(edge=>edge.displayId==='shared:A'&&edge.branchId==='author'));
  assert.ok(result.edges.some(edge=>edge.displayId==='shared:A'&&edge.branchId==='receive-b'));
  assert.equal(input.overrides[0].value,3);
});

test('visibility cannot conceal a removed binding or turn it into a hidden target',()=>{
  const input=fixture();
  input.relations.get('r:shared').roles.recipient=['b'];
  input.visibleRelationDisplayIds=new Set();
  const result=projectAuthoredDisplays(input);
  assert.equal(result.edges.length,0);
  assert.ok(result.issues.some(issue=>issue.displayId==='shared:A'&&issue.branchId==='receive-c'&&issue.reason==='participant-removed'));
  assert.equal(result.orphanedOverrides[0].reason,'participant-removed');
});

test('previously invalidated bindings require explicit reattachment only when carried forward',()=>{
  const removed=fixture();removed.relations.get('r:shared').roles.recipient=['b'];
  const invalidatedTargets=projectAuthoredDisplays(removed).invalidatedTargets;
  const restored=fixture();
  const retained=projectAuthoredDisplays({...restored,invalidatedTargets});
  assert.equal(retained.edges.some(edge=>edge.displayId==='shared:A'&&edge.branchId==='receive-c'),false);
  assert.equal(retained.orphanedOverrides[0].reason,'requires-reattachment');
  assert.ok(retained.edges.some(edge=>edge.displayId==='shared:A'&&edge.branchId==='author'));
  const explicitlyReattached=projectAuthoredDisplays({...restored,invalidatedTargets:invalidatedTargets.filter(item=>item.displayId!=='shared:A')});
  assert.ok(explicitlyReattached.edges.some(edge=>edge.displayId==='shared:A'&&edge.branchId==='receive-c'));
  assert.deepEqual(explicitlyReattached.orphanedOverrides,[]);
  assert.ok(projectAuthoredDisplays(restored).edges.some(edge=>edge.displayId==='shared:A'&&edge.branchId==='receive-c'));
});

test('recreating a missing relation is accepted by default and remains stale only with explicit prior state',()=>{
  const deleted=fixture();deleted.relations.delete('r:other');
  deleted.overrides.push({displayId:'other:A',branchId:'send',value:'keep'});
  const missing=projectAuthoredDisplays(deleted);
  assert.ok(missing.invalidatedTargets.some(item=>item.displayId==='other:A'&&item.branchId===undefined));
  const restored=fixture();restored.overrides.push({displayId:'other:A',branchId:'send',value:'keep'});
  const retained=projectAuthoredDisplays({...restored,invalidatedTargets:missing.invalidatedTargets});
  assert.equal(retained.edges.some(edge=>edge.displayId==='other:A'),false);
  assert.equal(retained.orphanedOverrides.find(item=>item.displayId==='other:A').reason,'requires-reattachment');
  assert.ok(projectAuthoredDisplays(restored).edges.some(edge=>edge.displayId==='other:A'));
});

test('missing displays, relations, branches and records report targets without removing their overrides',()=>{
  const input=fixture();
  input.overrides.push({displayId:'missing',branchId:'branch',value:{color:'red'}},{displayId:'shared:A',branchId:'missing-branch',value:null});
  input.relations.delete('r:other');
  input.overrides.push({displayId:'other:A',branchId:'send',value:'untouched'});
  input.records.delete('c');
  const before=structuredClone(input),result=projectAuthoredDisplays(input);
  assert.deepEqual(input,before);
  assert.ok(result.issues.some(issue=>issue.displayId==='other:A'&&issue.reason==='relation-missing'));
  assert.ok(result.issues.some(issue=>issue.displayId==='shared:A'&&issue.branchId==='receive-c'&&issue.reason==='record-missing'));
  assert.deepEqual(result.orphanedOverrides.map(item=>[item.overrideIndex,item.reason]),[
    [0,'record-missing'],[3,'display-missing'],[4,'branch-missing'],[5,'relation-missing'],
  ]);
  assert.deepEqual(input.overrides[3].value,{color:'red'});
  assert.ok(targets(result).includes('["missing","branch"]'));
  assert.ok(targets(result).includes('["shared:A","missing-branch"]'));
  assert.ok(targets(result).includes('["other:A",null]'));
});

test('duplicate historical bindings are ambiguous rather than assigned by array position',()=>{
  const input=fixture();input.relations.get('r:shared').roles.recipient=['b','c','c'];
  const result=projectAuthoredDisplays(input);
  assert.ok(result.issues.some(issue=>issue.displayId==='shared:A'&&issue.branchId==='receive-c'&&issue.reason==='ambiguous-participant'));
  assert.ok(result.orphanedOverrides.some(item=>item.overrideIndex===0&&item.reason==='ambiguous-participant'));
  assert.ok(result.edges.some(edge=>edge.displayId==='shared:A'&&edge.branchId==='receive-b'));
});

test('removed roles and node displays, mismatched endpoints, and removed authored branches are distinct',()=>{
  const input=fixture();
  delete input.relations.get('r:shared').roles.author;
  input.nodeDisplays=input.nodeDisplays.filter(item=>item.id!=='c:A2');
  input.nodeDisplays.find(item=>item.id==='a:B').entityId='b';
  input.relationDisplays.find(item=>item.id==='shared:A').branches=
    input.relationDisplays.find(item=>item.id==='shared:A').branches.filter(item=>item.id!=='receive-c');
  const result=projectAuthoredDisplays(input);
  assert.ok(result.issues.some(item=>item.displayId==='shared:A'&&item.branchId==='author'&&item.reason==='role-missing'));
  assert.ok(result.issues.some(item=>item.displayId==='shared:A2'&&item.branchId==='receive-c'&&item.reason==='node-display-missing'));
  assert.ok(result.issues.some(item=>item.displayId==='shared:B'&&item.branchId==='send'&&item.reason==='node-display-mismatch'));
  assert.ok(result.orphanedOverrides.some(item=>item.overrideIndex===0&&item.reason==='branch-missing'));
});

test('duplicate authored IDs are rejected within their scope without mutating input',()=>{
  for(const change of [
    input=>input.nodeDisplays.push({...input.nodeDisplays[0]}),
    input=>input.relationDisplays.push({...input.relationDisplays[0]}),
    input=>input.relationDisplays[0].branches.push({...input.relationDisplays[0].branches[0]}),
  ]){
    const input=fixture();change(input);const before=structuredClone(input);
    assert.throws(()=>projectAuthoredDisplays(input),/duplicate/);assert.deepEqual(input,before);
  }
});

test('the existing adjacency and semantic projections keep their default topology',()=>{
  const records=new Map(['a','b','c'].map(id=>[id,record(id)]));
  const relations=[relation('binary',{sender:['a'],recipient:['b']}),relation('multi',{member:['a','b','c']})];
  const context={focusIds:['a'],expandedIds:new Set(),zoom:1,viewport:{width:800,height:600},filters:{}};
  const semantic=new SemanticProjector({granularityField:'tier',overviewTiers:['overview'],
    rules:[{id:'overview',enterZoom:0,exitZoom:0,allowedTiers:['overview']}],portalLinks:{}});
  for(const result of [adjacencyProjection.project(records,relations,context),semantic.project(records,relations,context)]){
    assert.deepEqual(result.nodes.map(item=>item.renderId).sort(),['record:a','record:b','record:c','relation-hub:multi']);
    assert.deepEqual(result.edges.map(item=>item.renderId).sort(),['relation-spoke:multi:a','relation-spoke:multi:b','relation-spoke:multi:c','relation:binary']);
    assert.deepEqual(result.edges.find(item=>item.relationId==='binary'),{renderId:'relation:binary',relationId:'binary',source:'record:a',target:'record:b'});
  }
});
