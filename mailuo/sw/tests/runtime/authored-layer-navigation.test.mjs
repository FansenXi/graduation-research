import test from 'node:test';
import assert from 'node:assert/strict';
import {importPack} from '../../dist/package-io/src/index.js';
import * as views from '../../dist/view-engine/src/index.js';

const clone=structuredClone;
const noRelations=candidate=>{assert.equal(Object.hasOwn(candidate,'relations'),false,'navigation candidates carry no relation evidence');};

function setup(){
  const relation=(id,author,work)=>({id,typeId:'authorship',schemaVersion:1,roles:{author:[author],work:[work]},fields:{source_id:'source:records'}});
  const node=(id,entityId,layerId,x)=>({id,entityId,layerId,position:{x,y:0}});
  const branch=(id,role,participantId,nodeDisplayId)=>({id,role,participantId,nodeDisplayId});
  const workspace={format:'mailuo-workspace',formatVersion:'0.5.1',id:'case:navigation',
    schema:{recordTypes:[{id:'record',version:1,fields:[{id:'name',dataType:'string'}]}],relationTypes:[{
      id:'authorship',version:1,roles:{author:{min:1,max:1},work:{min:1,max:1}},fields:[{id:'source_id',dataType:'source-reference'}]}]},
    records:[['person:a','甲'],['person:b','乙'],['work:x','著作甲'],['work:y','著作乙'],['work:z','著作丙'],['place:c','地点丙']]
      .map(([id,name])=>({id,typeId:'record',schemaVersion:1,fields:{name}})),
    relations:[relation('relation:ax','person:a','work:x'),relation('relation:by','person:b','work:y')],
    sources:[{id:'source:records',title:'资料'}],
    citations:[{id:'cite:ax',target:{kind:'relation',id:'relation:ax'},status:'verified',
      locator:{sourceId:'source:records',range:{start:0,end:1},excerpt:'甲'}}],
    views:[{id:'view:case',positions:{},authoredDisplay:{
      format:'mailuo-authored-display',version:1,
      layers:[{id:'layer:people',name:'人物',visible:true},{id:'layer:works',name:'著作',visible:true},
        {id:'layer:detail',name:'细节',visible:true}],
      nodeDisplays:[node('node:a','person:a','layer:people',0),node('node:b','person:b','layer:people',1000),
        node('node:a:detail','person:a','layer:detail',0),
        node('node:x','work:x','layer:works',0),node('node:y','work:y','layer:works',1000),
        node('node:z','work:z','layer:works',2000),node('node:x:people','work:x','layer:people',2000),
        node('node:c','place:c','layer:detail',3000)],
      relationDisplays:[{id:'display:ax:people',relationId:'relation:ax',layerId:'layer:people',branches:[
        branch('author','author','person:a','node:a'),branch('work','work','work:x','node:x:people')]}],
      transitions:[]}}]};
  const imported=importPack(workspace),editor=new views.ViewEditor(workspace.views[0]);
  return {workspace,view:editor.view,config:editor.view.authoredDisplay,graph:imported.editor.snapshot,schema:imported.editor.schema,editor};
}
const input=(s,nodeDisplayId,targetLayerId,extra={})=>({viewId:'view:case',config:s.editor.view.authoredDisplay,graph:s.graph,schema:s.schema,
  nodeDisplayId,targetLayerId,...extra});
const addTransition=(s,id,upperNodeDisplayId,lowerNodeDisplayId)=>s.editor.transact(
  [{type:'layer-transition.add',id,upperNodeDisplayId,lowerNodeDisplayId}],s.graph);

test('T01 different records can be connected as an explicit navigation mapping',()=>{
  const s=setup(),beforeNodes=clone(s.config.nodeDisplays),beforeRelations=clone(s.editor.view.positions);
  addTransition(s,'transition:a-x','node:a','node:x');
  const config=s.editor.view.authoredDisplay;
  assert.deepEqual(config.transitions,[{id:'transition:a-x',upperNodeDisplayId:'node:a',lowerNodeDisplayId:'node:x'}]);
  assert.deepEqual(config.nodeDisplays,beforeNodes,'a mapping never edits its endpoints');
  assert.deepEqual(config.relationDisplays,s.view.authoredDisplay.relationDisplays,'a mapping never creates a relation display');
  assert.equal(s.graph.relations.has('relation:a-x'),false,'no historical relation is synthesized');
  assert.deepEqual(views.diagnoseAuthoredDisplay(config,s.graph),[]);
  const result=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(result.kind,'target');assert.equal(result.target.nodeDisplayId,'node:x');
  assert.deepEqual(result.target.mappingIds,['transition:a-x']);noRelations(result.target);
});

test('T02 two displays of one record on different layers remain connectable',()=>{
  const s=setup();
  addTransition(s,'transition:a-detail','node:a','node:a:detail');
  const config=s.editor.view.authoredDisplay;
  assert.equal(config.transitions[0].id,'transition:a-detail');
  assert.deepEqual(views.diagnoseAuthoredDisplay(config,s.graph),[]);
  const result=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:detail'));
  assert.equal(result.kind,'target');assert.equal(result.target.nodeDisplayId,'node:a:detail');
});

test('T03 a mapping between two displays of the same layer is rejected',()=>{
  const s=setup(),before=clone(s.editor.view);
  assert.throws(()=>addTransition(s,'transition:same','node:a','node:b'),/different layers/);
  assert.deepEqual(s.editor.view,before,'rejected mappings do not change the view');
  assert.throws(()=>s.editor.transact([{type:'layer-transition.add',id:'transition:missing',
    upperNodeDisplayId:'node:a',lowerNodeDisplayId:'node:missing'}],s.graph),/not found/);
});

test('T04 duplicate transition IDs and duplicate endpoint pairs are rejected',()=>{
  const s=setup();
  addTransition(s,'transition:a-x','node:a','node:x');
  assert.throws(()=>addTransition(s,'transition:a-x','node:a','node:y'),/already exists/);
  assert.throws(()=>addTransition(s,'transition:second','node:x','node:a'),/already exists/);
  assert.throws(()=>addTransition(s,'transition:third','node:a','node:x'),/already exists/);
  assert.deepEqual(s.editor.view.authoredDisplay.transitions,[{id:'transition:a-x',upperNodeDisplayId:'node:a',lowerNodeDisplayId:'node:x'}]);
  const legacy=clone(s.editor.view.authoredDisplay);
  legacy.transitions.push({id:'transition:reverse',upperNodeDisplayId:'node:x',lowerNodeDisplayId:'node:a'});
  assert.ok(views.diagnoseAuthoredDisplay(legacy).some(issue=>issue.reason==='transition-duplicate'),
    'a persisted reverse endpoint pair is still the same unordered mapping');
});

test('T05 a relation display cannot bind a branch node from another layer',()=>{
  const s=setup();
  s.workspace.views[0].authoredDisplay.relationDisplays[0].branches[1].nodeDisplayId='node:x'; // works layer branch on a people-layer display
  const imported=importPack(s.workspace),editor=new views.ViewEditor(s.workspace.views[0]);
  const config=editor.view.authoredDisplay;
  const issues=views.diagnoseAuthoredDisplay(config,imported.editor.snapshot);
  const mismatch=issues.find(issue=>issue.reason==='relation-display-layer-mismatch');
  assert.ok(mismatch,'the old cross-layer binding is diagnosed');
  assert.equal(mismatch.kind,'branch');assert.equal(mismatch.displayId,'display:ax:people');
  assert.equal(mismatch.branchId,'work');assert.equal(mismatch.nodeDisplayId,'node:x');
  assert.equal(mismatch.layerId,'layer:works','the actual endpoint layer is reported');
  assert.ok(issues.some(issue=>issue.reason==='relation-display-layer-mismatch'&&issue.branchId==='work'));
  const before=clone(editor.view);
  assert.throws(()=>editor.transact([{type:'relation-display.add',id:'display:new',layerId:'layer:people',
    relationId:'relation:by',branches:[{id:'author',role:'author',nodeDisplayId:'node:a'},
      {id:'work',role:'work',nodeDisplayId:'node:y'}]}],imported.editor.snapshot),
  error=>{assert.match(error.message,/relation-display-layer-mismatch/);assert.match(error.message,/node:y/);return true;});
  assert.deepEqual(editor.view,before,'a rejected transaction cannot silently repair or rewrite the old data');
});

test('T06 an ordinary in-layer relation without a transition produces no navigation',()=>{
  const s=setup();
  const result=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(result.kind,'unmapped');assert.deepEqual(result.candidates,[]);assert.deepEqual(result.issues,[]);
});

test('T07 a transition between different records supplies navigation on its own',()=>{
  const s=setup();
  addTransition(s,'transition:a-x','node:a','node:x');
  const result=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(result.kind,'target');assert.equal(result.target.nodeDisplayId,'node:x');
  assert.deepEqual(result.target.mappingIds,['transition:a-x']);
});

test('T08 an existing ordinary relation cannot stand in for a missing transition',()=>{
  const s=setup();
  // relation:ax exists and its in-layer display is valid, but no explicit transition was authored.
  assert.equal(s.graph.relations.has('relation:ax'),true);
  assert.equal(views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works')).kind,'unmapped');
  assert.equal(views.resolveAuthoredLayerNavigation(input(s,'node:x:people','layer:works')).kind,'unmapped');
});

test('T09 multiple transitions follow explicit preference and complete creation order only',()=>{
  const s=setup();
  for(const [id,target] of [['transition:a-x','node:x'],['transition:a-y','node:y'],['transition:a-z','node:z']])
    addTransition(s,id,'node:a',target);
  const targetLayer='layer:works';
  const preferred=views.resolveAuthoredLayerNavigation(input(s,'node:a',targetLayer,{preferredTargetId:'node:y'}));
  assert.equal(preferred.kind,'target');assert.equal(preferred.target.nodeDisplayId,'node:y');
  const earliest=views.resolveAuthoredLayerNavigation(input(s,'node:a',targetLayer,
    {creationOrder:new Map([['node:x',5],['node:y',2],['node:z',9]])}));
  assert.equal(earliest.kind,'target');assert.equal(earliest.target.nodeDisplayId,'node:y');
  const missing=views.resolveAuthoredLayerNavigation(input(s,'node:a',targetLayer));
  assert.equal(missing.kind,'choice-required');assert.equal(missing.reason,'creation-order-unavailable');
  assert.deepEqual(missing.candidates.map(item=>item.nodeDisplayId).sort(),['node:x','node:y','node:z']);
  const duplicate=views.resolveAuthoredLayerNavigation(input(s,'node:a',targetLayer,
    {creationOrder:new Map([['node:x',2],['node:y',2],['node:z',9]])}));
  assert.equal(duplicate.kind,'choice-required');assert.equal(duplicate.reason,'creation-order-ambiguous');
  const invalid=views.resolveAuthoredLayerNavigation(input(s,'node:a',targetLayer,{preferredTargetId:'node:a:detail'}));
  assert.equal(invalid.kind,'choice-required');assert.equal(invalid.reason,'preferred-target-unavailable');
});

test('T10 navigation follows the current focus instead of replaying the original entry',()=>{
  const s=setup();
  addTransition(s,'transition:a-x','node:a','node:x');
  addTransition(s,'transition:x-c','node:x','node:c');
  const entered=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(entered.target.nodeDisplayId,'node:x');
  const deeper=views.resolveAuthoredLayerNavigation(input(s,'node:x','layer:detail'));
  assert.equal(deeper.kind,'target');assert.equal(deeper.target.nodeDisplayId,'node:c');
  const backToWorks=views.resolveAuthoredLayerNavigation(input(s,'node:c','layer:works'));
  assert.equal(backToWorks.kind,'target');assert.equal(backToWorks.target.nodeDisplayId,'node:x',
    'returning from C follows C, not the original A entry');
  const backToPeople=views.resolveAuthoredLayerNavigation(input(s,'node:x','layer:people'));
  assert.equal(backToPeople.kind,'target');assert.equal(backToPeople.target.nodeDisplayId,'node:a');
  const noDirect=views.resolveAuthoredLayerNavigation(input(s,'node:c','layer:people'));
  assert.equal(noDirect.kind,'unmapped','entry history must not invent a direct C->people mapping');
});

test('T11 a hidden destination remains a candidate and is never revealed automatically',()=>{
  const s=setup();
  addTransition(s,'transition:a-x','node:a','node:x');
  const config=s.editor.view.authoredDisplay;
  config.layers.find(layer=>layer.id==='layer:works').visible=false;
  const result=views.resolveAuthoredLayerNavigation({...input(s,'node:a','layer:works'),config});
  assert.equal(result.kind,'target');assert.equal(result.target.visible,false);
  assert.equal(config.layers.find(layer=>layer.id==='layer:works').visible,false,'selection never changes layer visibility');
});

test('T12 historical cross-layer relation displays are readable, diagnosed and preserved',()=>{
  const s=setup();
  const old=s.workspace;
  old.views[0].authoredDisplay.relationDisplays[0].branches[1].nodeDisplayId='node:x';
  const imported=importPack(old),editor=new views.ViewEditor(old.views[0]);
  const config=editor.view.authoredDisplay;
  const issues=views.diagnoseAuthoredDisplay(config,imported.editor.snapshot);
  assert.ok(issues.some(issue=>issue.reason==='relation-display-layer-mismatch'));
  const branch=config.relationDisplays[0].branches[1];
  assert.deepEqual(branch,{id:'work',role:'work',participantId:'work:x',nodeDisplayId:'node:x'},
    'the original branch, role, participant and endpoint survive untouched');
  assert.deepEqual(config.transitions,[],'no transition is invented during reading');
  assert.deepEqual(imported.editor.snapshot.relations.get('relation:ax').roles,{author:['person:a'],work:['work:x']});
  assert.equal(imported.editor.snapshot.sources.has('source:records'),true);
  assert.equal(s.workspace.citations[0].id,'cite:ax');
});

test('T-DUP-01 A->B and B->A are both diagnosed and neither determines navigation',()=>{
  const s=setup();
  const config=clone(s.editor.view.authoredDisplay);
  config.transitions=[{id:'transition:ab',upperNodeDisplayId:'node:a',lowerNodeDisplayId:'node:x'},
    {id:'transition:ba',upperNodeDisplayId:'node:x',lowerNodeDisplayId:'node:a'}];
  const duplicates=views.diagnoseAuthoredDisplay(config,s.graph).filter(issue=>issue.reason==='transition-duplicate');
  assert.deepEqual(duplicates.map(issue=>issue.transitionId).sort(),['transition:ab','transition:ba']);
  const result=views.resolveAuthoredLayerNavigation({...input(s,'node:a','layer:works'),config});
  assert.equal(result.kind,'unmapped');
  assert.deepEqual(result.issues.filter(issue=>issue.reason==='transition-duplicate').map(issue=>issue.transitionId).sort(),
    ['transition:ab','transition:ba']);
  assert.deepEqual(result.candidates,[]);
  assert.deepEqual(views.authoredReadingRoutes({...input(s,'node:a','layer:works'),config}),[]);
  const reverse=views.resolveAuthoredLayerNavigation({...input(s,'node:x','layer:works'),config});
  assert.equal(reverse.kind,'unmapped');
  assert.deepEqual(reverse.candidates,[]);
  assert.deepEqual(reverse.issues.filter(issue=>issue.reason==='transition-duplicate').map(issue=>issue.transitionId).sort(),
    ['transition:ab','transition:ba']);
  assert.deepEqual(views.authoredReadingRoutes({...input(s,'node:x','layer:works'),config}),[]);
});

test('T-DUP-02 reversing the transition array does not change duplicate diagnosis or navigation',()=>{
  const s=setup();
  const forward=clone(s.editor.view.authoredDisplay),reverse=clone(forward);
  forward.transitions=[{id:'transition:ab',upperNodeDisplayId:'node:a',lowerNodeDisplayId:'node:x'},
    {id:'transition:ba',upperNodeDisplayId:'node:x',lowerNodeDisplayId:'node:a'}];
  reverse.transitions=[...forward.transitions].reverse();
  const signature=(config)=>{
    const issues=views.diagnoseAuthoredDisplay(config,s.graph).filter(issue=>issue.reason==='transition-duplicate');
    const result=views.resolveAuthoredLayerNavigation({...input(s,'node:a','layer:works'),config});
    return {diagnosis:issues.map(issue=>`${issue.transitionId}:${issue.reason}`).sort(),
      kind:result.kind,issues:result.issues.map(issue=>`${issue.transitionId}:${issue.reason}`).sort(),
      routes:views.authoredReadingRoutes({...input(s,'node:a','layer:works'),config}).map(route=>route.node.id)};
  };
  assert.deepEqual(signature(forward),signature(reverse));
  assert.deepEqual(signature(forward),{diagnosis:['transition:ab:transition-duplicate','transition:ba:transition-duplicate'],
    kind:'unmapped',issues:['transition:ab:transition-duplicate','transition:ba:transition-duplicate'],routes:[]});
});

test('T-DUP-03 two valid mappings to different targets still produce two candidates',()=>{
  const s=setup();
  addTransition(s,'transition:a-x','node:a','node:x');
  addTransition(s,'transition:a-y','node:a','node:y');
  const config=s.editor.view.authoredDisplay;
  assert.deepEqual(views.diagnoseAuthoredDisplay(config,s.graph),[]);
  const result=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(result.kind,'choice-required');assert.equal(result.reason,'creation-order-unavailable');
  assert.deepEqual(result.candidates.map(candidate=>candidate.nodeDisplayId).sort(),['node:x','node:y']);
  assert.deepEqual(result.candidates.map(candidate=>candidate.mappingIds).sort(),[['transition:a-x'],['transition:a-y']]);
});

test('T-DUP-04 deleting one half of a duplicate pair restores the remaining mapping',()=>{
  const s=setup();
  const config=clone(s.editor.view.authoredDisplay);
  config.transitions=[{id:'transition:ab',upperNodeDisplayId:'node:a',lowerNodeDisplayId:'node:x'},
    {id:'transition:ba',upperNodeDisplayId:'node:x',lowerNodeDisplayId:'node:a'}];
  config.transitions=config.transitions.filter(route=>route.id!=='transition:ba');
  assert.equal(views.diagnoseAuthoredDisplay(config,s.graph).some(issue=>issue.reason==='transition-duplicate'),false);
  const result=views.resolveAuthoredLayerNavigation({...input(s,'node:a','layer:works'),config});
  assert.equal(result.kind,'target');assert.equal(result.target.nodeDisplayId,'node:x');
  assert.deepEqual(result.target.mappingIds,['transition:ab']);
  assert.deepEqual(views.authoredReadingRoutes({...input(s,'node:a','layer:works'),config}).map(route=>route.node.id),['node:x']);
});

test('T-DUP-05 an ordinary relation without a transition still cannot become navigation',()=>{
  const s=setup();
  const result=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(result.kind,'unmapped');
  assert.deepEqual(result.candidates,[]);
  assert.deepEqual(views.authoredReadingRoutes({...input(s,'node:a','layer:works')}),[]);
});

test('T-SOURCE-01 explicit transitions carry source-aware historical context in both directions',()=>{
  const s=setup(),relationsBefore=clone([...s.graph.relations.values()]),citationsBefore=clone(s.workspace.citations);
  addTransition(s,'transition:a-x','node:a','node:x');
  const forward=views.resolveAuthoredLayerNavigation({...input(s,'node:a','layer:works'),citationIndex:citationsBefore});
  assert.equal(forward.kind,'target');
  assert.deepEqual(forward.target.mappingIds,['transition:a-x']);
  assert.deepEqual(forward.target.evidence,[{relationId:'relation:ax',relationTypeId:'authorship',sourceIds:['source:records'],
    citationState:'available',citations:[{id:'cite:ax',status:'verified',sourceId:'source:records'}]}]);
  const reverse=views.resolveAuthoredLayerNavigation({...input(s,'node:x','layer:people'),citationIndex:citationsBefore});
  assert.equal(reverse.kind,'target');assert.equal(reverse.target.nodeDisplayId,'node:a');
  assert.deepEqual(reverse.target.mappingIds,['transition:a-x']);
  assert.deepEqual(reverse.target.evidence,forward.target.evidence,'reverse focus reads the same explicit endpoint pair');
  assert.deepEqual([...s.graph.relations.values()],relationsBefore,'navigation never edits historical relations');
  assert.deepEqual(s.workspace.citations,citationsBefore,'navigation never edits citations');
  const unknown=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(unknown.target.evidence[0].citationState,'unavailable');
});

test('T-SOURCE-02 a route between displays of one record never inherits all its relations',()=>{
  const s=setup();
  addTransition(s,'transition:a-detail','node:a','node:a:detail');
  addTransition(s,'transition:a-x','node:a','node:x');
  const forward=input(s,'node:a','layer:detail',{citationIndex:s.workspace.citations});
  const reverse=input(s,'node:a:detail','layer:people',{citationIndex:s.workspace.citations});
  for(const [query,destination] of [[forward,'node:a:detail'],[reverse,'node:a']]){
    const result=views.resolveAuthoredLayerNavigation(query);
    assert.equal(result.kind,'target');
    assert.equal(result.target.nodeDisplayId,destination);
    assert.equal(result.target.evidence,undefined);
    const route=views.authoredReadingRoutes(query).find(route=>route.node.id===destination);
    assert.deepEqual(route.mappingIds,['transition:a-detail']);
    assert.equal(route.evidence,undefined);
  }
  const work=views.authoredReadingRoutes(forward).find(route=>route.node.id==='node:x');
  assert.deepEqual(work.evidence.map(item=>item.relationId),['relation:ax']);
  assert.deepEqual(work.evidence[0].citations.map(item=>item.id),['cite:ax']);
});

test('invalidated, missing and same-layer explicit mappings are reported without silent repair',()=>{
  const s=setup();
  addTransition(s,'transition:a-x','node:a','node:x');
  const invalidated=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works',
    {invalidatedTransitionIds:new Set(['transition:a-x'])}));
  assert.equal(invalidated.kind,'unmapped');
  assert.ok(invalidated.issues.some(issue=>issue.transitionId==='transition:a-x'&&issue.reason==='requires-reattachment'));
  s.graph.records.delete('work:x');
  const missingRecord=views.resolveAuthoredLayerNavigation(input(s,'node:a','layer:works'));
  assert.equal(missingRecord.kind,'unmapped');
  assert.ok(missingRecord.issues.some(issue=>issue.reason==='record-missing'));
  const config=s.editor.view.authoredDisplay;
  config.transitions.push({id:'transition:bad',upperNodeDisplayId:'node:a',lowerNodeDisplayId:'node:b'});
  const sameLayer=views.diagnoseAuthoredDisplay(config,s.graph);
  assert.ok(sameLayer.some(issue=>issue.reason==='transition-same-layer'));
  const result=views.resolveAuthoredLayerNavigation({...input(s,'node:a','layer:people'),config});
  assert.ok(result.issues.some(issue=>issue.transitionId==='transition:bad'&&issue.reason==='transition-same-layer'));
});
