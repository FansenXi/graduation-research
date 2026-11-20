import test from 'node:test';
import assert from 'node:assert/strict';
import {importPack} from '../../dist/package-io/src/index.js';
import * as views from '../../dist/view-engine/src/index.js';

const clone=structuredClone;
function setup(){
  const relation=(id,author,work)=>({id,typeId:'authorship',schemaVersion:1,roles:{author:[author],work:[work]},fields:{source_id:'source:records'}});
  const node=(id,entityId,layerId,x)=>({id,entityId,layerId,position:{x,y:0}});
  const branch=(id,role,participantId,nodeDisplayId)=>({id,role,participantId,nodeDisplayId});
  const display=(id,relationId,author,authorNode,work,workNode)=>({id,relationId,layerId:'layer:people',branches:[
    branch('author','author',author,authorNode),branch('work','work',work,workNode)]});
  const workspace={format:'mailuo-workspace',formatVersion:'0.5.1',id:'case:history',
    schema:{recordTypes:[{id:'record',version:1,fields:[{id:'name',dataType:'string'}]}],relationTypes:[{
      id:'authorship',version:1,roles:{author:{min:1,max:1},work:{min:1,max:1}},fields:[{id:'source_id',dataType:'source-reference'}]}]},
    records:[['person:a','甲'],['person:b','乙'],['work:x','著作甲'],['work:y','著作乙']].map(([id,name])=>({id,typeId:'record',schemaVersion:1,fields:{name}})),
    relations:[relation('relation:ax','person:a','work:x'),relation('relation:ay','person:a','work:y'),relation('relation:by','person:b','work:y')],
    sources:[{id:'source:records',title:'资料'}],views:[{id:'view:case',positions:{},authoredDisplay:{
      format:'mailuo-authored-display',version:1,layers:[{id:'layer:people',name:'人物',visible:true},{id:'layer:works',name:'著作',visible:true}],
      nodeDisplays:[node('node:a','person:a','layer:people',0),node('node:b','person:b','layer:people',1000),
        node('node:x','work:x','layer:works',1),node('node:y','work:y','layer:works',10000),node('node:a:works','person:a','layer:works',0)],
      relationDisplays:[display('display:ax','relation:ax','person:a','node:a','work:x','node:x'),
        display('display:ay','relation:ay','person:a','node:a','work:y','node:y'),
        display('display:by','relation:by','person:b','node:b','work:y','node:y')],
      transitions:[{id:'transition:ax',upperNodeDisplayId:'node:a',lowerNodeDisplayId:'node:x'}]}}]};
  const {editor}=importPack(workspace);
  return {workspace,config:workspace.views[0].authoredDisplay,graph:editor.snapshot,schema:editor.schema};
}
const input=(s,nodeDisplayId,targetLayerId,extra={})=>({viewId:'view:case',config:s.config,graph:s.graph,schema:s.schema,
  nodeDisplayId,targetLayerId,...extra});

test('semantic remapping uses the current focus and complete explicit order in both directions',()=>{
  const s=setup(),before=clone({workspace:s.workspace,graph:s.graph});
  const first=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works',{
    creationOrder:new Map([['node:x',5],['node:y',2]])}));
  assert.equal(first.kind,'target');assert.equal(first.target.nodeDisplayId,'node:y');
  assert.deepEqual(first.candidates.map(item=>item.nodeDisplayId).sort(),['node:x','node:y']);
  const x=first.candidates.find(item=>item.nodeDisplayId==='node:x');
  assert.deepEqual(x.mappingIds,['transition:ax']);
  assert.deepEqual(x.relations.map(item=>item.relation.id),['relation:ax']);
  assert.ok(!first.candidates.some(item=>item.nodeDisplayId==='node:a:works'),
    'another appearance of a shared object is not a navigation mapping by itself');

  // The reader entered from A, then selected work Y; mapping back follows Y, not the old entry.
  const reverse=views.resolveAuthoredLayerNavigation(input(s,'node:y','layer:people',{
    creationOrder:new Map([['node:a',9],['node:b',3]])}));
  assert.equal(reverse.kind,'target');assert.equal(reverse.target.nodeDisplayId,'node:b');
  assert.deepEqual(reverse.target.relations.map(item=>item.relation.id),['relation:by']);
  assert.equal(reverse.target.relations[0].relation.roles.author[0],'person:b');
  assert.deepEqual({workspace:s.workspace,graph:s.graph},before);
});

test('cached editing camera wins, while an uncached layer uses only explicit order or an explicit choice',()=>{
  const s=setup(),before=clone(s.workspace);
  assert.deepEqual(views.planAuthoredEditingLayerSwitch({...input(s,undefined,'layer:works'),hasCachedCamera:true}),{kind:'cached-camera'});
  assert.deepEqual(views.planAuthoredEditingLayerSwitch({...input(s,'node:a','layer:people'),hasCachedCamera:false}),
    {kind:'current-layer',nodeDisplayId:'node:a'});
  const first=views.planAuthoredEditingLayerSwitch({...input(s,'node:a','layer:works'),hasCachedCamera:false,
    creationOrder:new Map([['node:x',5],['node:y',2]])});
  assert.equal(first.kind,'target');assert.equal(first.target.nodeDisplayId,'node:y');
  const old=views.planAuthoredEditingLayerSwitch({...input(s,'node:a','layer:works'),hasCachedCamera:false});
  assert.equal(old.kind,'choice-required');assert.equal(old.reason,'creation-order-unavailable');
  assert.deepEqual(old.candidates.map(item=>item.nodeDisplayId).sort(),['node:x','node:y']);
  const selected=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works',{preferredTargetId:'node:x'}));
  assert.equal(selected.kind,'target');assert.equal(selected.target.nodeDisplayId,'node:x');
  const invalid=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works',{preferredTargetId:'node:a:works'}));
  assert.equal(invalid.kind,'choice-required');assert.equal(invalid.reason,'preferred-target-unavailable');
  const duplicate=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works',{creationOrder:new Map([['node:x',2],['node:y',2]])}));
  assert.equal(duplicate.kind,'choice-required');assert.equal(duplicate.reason,'creation-order-ambiguous');
  assert.deepEqual(s.workspace,before);
});

test('reorder, positions, hidden layers and stale references cannot manufacture a route',()=>{
  const s=setup(),orders=new Map([['node:x',5],['node:y',2]]);
  const initial=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works',{creationOrder:orders}));
  s.config.layers.reverse();s.config.nodeDisplays.reverse();s.config.relationDisplays.reverse();
  for(const node of s.config.nodeDisplays)node.position={x:-node.position.x,y:999};
  const again=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works',{creationOrder:orders}));
  assert.equal(again.target.nodeDisplayId,initial.target.nodeDisplayId);
  s.config.layers.find(layer=>layer.id==='layer:works').visible=false;
  const hidden=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works',{creationOrder:orders}));
  assert.equal(hidden.target.nodeDisplayId,'node:y');assert.equal(hidden.target.visible,false);
  assert.equal(s.config.layers.find(layer=>layer.id==='layer:works').visible,false,'selection must not change visibility');
  s.graph.relations.delete('relation:ay');
  const after=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(after.kind,'target');assert.equal(after.target.nodeDisplayId,'node:x');
  assert.ok(after.issues.some(issue=>issue.reason==='relation-missing'&&issue.relationId==='relation:ay'));
  s.config.transitions=[];s.graph.relations.delete('relation:ax');
  const none=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(none.kind,'unmapped');assert.deepEqual(none.candidates,[]);
});

test('invalidated explicit mappings and missing identities are reported without reattaching',()=>{
  const s=setup();s.graph.relations.delete('relation:ax');s.graph.relations.delete('relation:ay');
  const retained=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works',{invalidatedTransitionIds:new Set(['transition:ax'])}));
  assert.equal(retained.kind,'unmapped');
  assert.ok(retained.issues.some(issue=>issue.kind==='transition'&&issue.transitionId==='transition:ax'&&issue.reason==='requires-reattachment'));
  const reattached=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(reattached.kind,'target');assert.equal(reattached.target.nodeDisplayId,'node:x');
  assert.deepEqual(reattached.target.mappingIds,['transition:ax']);assert.deepEqual(reattached.target.relations,[]);
  s.graph.records.delete('work:x');
  const dangling=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(dangling.kind,'unmapped');
  assert.ok(dangling.issues.some(issue=>issue.kind==='transition'&&issue.reason==='record-missing'));
});

test('explicit history restores actual visited focus and camera without using semantic remapping',()=>{
  const history=new views.AuthoredLayerNavigationHistory();
  const earlier={viewId:'view:case',layerId:'layer:people',focusNodeDisplayId:'node:a',
    camera:{position:[1,2,3],target:[4,5,6],scale:2},session:{hiddenLayerIds:['other']}};
  const later={viewId:'view:case',layerId:'layer:works',focusNodeDisplayId:'node:y',
    camera:{position:[8,9,10],target:[7,6,5],scale:4},session:{hiddenLayerIds:[]}};
  history.recordBeforeNavigation(earlier);history.recordBeforeNavigation(later);
  earlier.camera.position[0]=999;later.session.hiddenLayerIds.push('mutated');
  const offered=history.peekBack();assert.equal(offered.point.focusNodeDisplayId,'node:y');
  offered.point.camera.position[0]=999;
  assert.deepEqual(history.commitBack(offered.token),{viewId:'view:case',layerId:'layer:works',focusNodeDisplayId:'node:y',
    camera:{position:[8,9,10],target:[7,6,5],scale:4},session:{hiddenLayerIds:[]}});
  assert.equal(history.commitBack(offered.token),null,'stale confirmation cannot pop a second history entry');
  const previous=history.peekBack();assert.equal(previous.point.focusNodeDisplayId,'node:a');
  assert.equal(history.commitBack(previous.token).camera.position[0],1);
  assert.equal(history.peekBack(),null);
});
