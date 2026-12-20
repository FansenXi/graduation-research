import assert from 'node:assert/strict';
import {rebuildPortablePackRelations,importPack} from '../../dist/package-io/src/index.js';
import {projectAuthoredDisplays} from '../../dist/projection-engine/src/index.js';

const pack={
 format:'mailuo-workspace',formatVersion:'0.5.1',id:'rebuild-relations',
 schema:{recordTypes:[{id:'person',version:1,fields:[]}],relationTypes:[
  {id:'teacher-student',version:1,roles:{teacher:{min:1,max:1},student:{min:1,max:1}},fields:[]},
  {id:'letters',version:1,roles:{sender:{min:1,max:1},recipient:{min:1,max:1}},fields:[]},
 ]},
 records:['A','B'].map(id=>({id,typeId:'person',schemaVersion:1,fields:{}})),
 relations:[
  {id:'r-teacher',typeId:'teacher-student',schemaVersion:1,roles:{teacher:['A'],student:['B']},fields:{}},
  {id:'r-letters',typeId:'letters',schemaVersion:1,roles:{sender:['B'],recipient:['A']},fields:{}},
 ],
 sources:[],views:[{id:'v',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
  layers:[{id:'L',name:'layer',visible:true}],
  nodeDisplays:[{id:'a',entityId:'A',layerId:'L'},{id:'b',entityId:'B',layerId:'L'}],
  relationDisplays:[
   {id:'d1',relationId:'r-teacher',layerId:'L',branches:[
    {id:'teacher-branch',role:'teacher',participantId:'A',nodeDisplayId:'a'},
    {id:'student-branch',role:'student',participantId:'B',nodeDisplayId:'b'}]},
   {id:'d2',relationId:'r-letters',layerId:'L',branches:[
    {id:'teacher-branch',role:'sender',participantId:'B',nodeDisplayId:'b'},
    {id:'recipient-branch',role:'recipient',participantId:'A',nodeDisplayId:'a'}]},
  ]},
  authoredStyles:{format:'mailuo-authored-styles',version:1,edge:{displays:[
   {displayId:'d1',style:{widthPx:2},branches:[{branchId:'teacher-branch',style:{color:'#112233'}}]},
   {displayId:'d2',style:{color:'#445566'},branches:[{branchId:'teacher-branch',style:{widthPx:3}}]},
  ]}}}],
 citations:[{id:'c1',target:{kind:'relation',id:'r-letters'}},{id:'c2',target:{kind:'record',id:'A'}}],
 contexts:[{context:{id:'ctx'},claims:[{relationId:'r-teacher'}],relationIds:['r-letters','r-teacher']}],
};
const rebuilt=await rebuildPortablePackRelations(pack,12345);
assert.equal(rebuilt.relations.length,1);
assert.equal(rebuilt.relations[0].id,'r-letters');
const canonical=rebuilt.relations[0].id;
const display=rebuilt.views[0].authoredDisplay.relationDisplays[0];
assert.equal(rebuilt.views[0].authoredDisplay.relationDisplays.length,1,'duplicate displays in one layer are merged');
assert.equal(display.id,'d1');
assert.equal(display.relationId,canonical);
assert.equal(display.branches.length,4);
assert.deepEqual(new Set(display.branches.map(branch=>branch.semanticId)),
 new Set(['legacy-relation:r-teacher','legacy-relation:r-letters']));
const edgeStyles=rebuilt.views[0].authoredStyles.edge.displays;
assert.equal(edgeStyles.length,1);
assert.equal(edgeStyles[0].displayId,'d1');
assert.equal(edgeStyles[0].style.widthPx,2);
assert.equal(edgeStyles[0].style.color,'#445566');
assert.equal(edgeStyles[0].branches.length,2);
assert.deepEqual(edgeStyles[0].branches.map(branch=>branch.branchId).sort(),['teacher-branch','teacher-branch~2']);
assert.ok(rebuilt.mailuoRelationFusion.branchConflicts.some(conflict=>conflict.kind==='branch-id-collision'));
const projection=projectAuthoredDisplays({viewId:'v',records:new Map(rebuilt.records.map(record=>[record.id,record])),
 relations:new Map(rebuilt.relations.map(relation=>[relation.id,relation])),
 nodeDisplays:rebuilt.views[0].authoredDisplay.nodeDisplays,relationDisplays:rebuilt.views[0].authoredDisplay.relationDisplays});
assert.deepEqual(projection.issues,[]);
assert.equal(projection.edges.length,4,'all semantic role branches project through the single relation display');
assert.equal(rebuilt.citations[0].target.id,canonical);
assert.deepEqual(rebuilt.contexts[0].relationIds,[canonical]);
assert.equal(rebuilt.contexts[0].claims[0].relationId,canonical);
assert.deepEqual(rebuilt.mailuoRelationFusion.groups[0].sourceIds,['r-letters','r-teacher']);
assert.equal(rebuilt.mailuoRelationFusion.seed,12345);
assert.equal(rebuilt.mailuoRelationFusion.displayConflicts.length,0);
assert.equal(pack.relations.length,2,'source pack is immutable');
const imported=importPack(rebuilt);
assert.equal(imported.editor.snapshot.relations.size,1);
const again=await rebuildPortablePackRelations(rebuilt,12345);
assert.deepEqual(again.relations,rebuilt.relations);
assert.deepEqual(again.views,rebuilt.views);
assert.deepEqual(again.mailuoRelationFusion,rebuilt.mailuoRelationFusion);
console.log('PASS historical relation rebuild, semantic branch remapping, display/style merge, projection, citations/context remapping, seed persistence and idempotency');

// Preserve the original assertion for evidence, even when the citation was on the winning relation.
assert.equal(rebuilt.citations[0].target.semanticId,'legacy-relation:r-letters');
assert.deepEqual(rebuilt.citations[1],pack.citations[1]);
const extra=structuredClone(pack);
extra.citations.push({id:'c3',target:{kind:'relation',id:'r-teacher',extra:true}});
extra.contexts[0].claims[0].provenance=[{kind:'relation',id:'r-teacher'}];
extra.contextVersions=structuredClone(extra.contexts);
extra.extraResource={baseRelationIds:['r-teacher','r-letters'],baseRelationId:'r-teacher'};
extra.views[0].authoredStyles.edge.displays[1].comment='preserve';
extra.views[0].authoredDisplay.relationDisplays[1].extra={detail:1};
const extended=await rebuildPortablePackRelations(extra,42);
assert.deepEqual(extended.citations[2].target,{kind:'relation',id:canonical,semanticId:'legacy-relation:r-teacher',extra:true});
assert.equal(extended.contexts[0].claims[0].provenance[0].id,canonical);
assert.deepEqual(extended.contextVersions,extra.contextVersions,'archived context versions remain unchanged');
assert.deepEqual(extended.extraResource,{baseRelationIds:[canonical],baseRelationId:canonical});
assert.equal(extended.views[0].authoredStyles.edge.displays[0].comment,'preserve');
assert.deepEqual(extended.views[0].authoredDisplay.relationDisplays[0].extra,{detail:1});
assert.deepEqual(await rebuildPortablePackRelations(extended,42),extended);
const invalid=structuredClone(extended);
invalid.relations[0].mailuoSemantics.items[0].sourceIds=['missing'];
assert.throws(()=>importPack(invalid),/missing source IDs/);

// A seed changes item order, not a specific appearance's selection.
for(const seed of [1,12345]){
  const original=structuredClone(pack);
  for(const entry of original.views[0].authoredDisplay.relationDisplays)
    entry.mailuoVisibleSemanticIds=['legacy-relation:'+entry.relationId];
  const result=await rebuildPortablePackRelations(original,seed),view=result.views[0];
  assert.equal(result.relations.length,1);
  assert.deepEqual(view.authoredDisplay.relationDisplays.map(d=>[d.id,d.relationId,d.mailuoVisibleSemanticIds]),[
    ['d1',canonical,['legacy-relation:r-teacher']],['d2',canonical,['legacy-relation:r-letters']],
  ]);
  assert.equal(view.authoredStyles.edge.displays.length,2);
  const projected=projectAuthoredDisplays({viewId:'v',records:new Map(result.records.map(r=>[r.id,r])),
    relations:new Map(result.relations.map(r=>[r.id,r])),nodeDisplays:view.authoredDisplay.nodeDisplays,
    relationDisplays:view.authoredDisplay.relationDisplays});
  assert.deepEqual(projected.issues,[]);
  assert.deepEqual(projected.edges.map(e=>e.semanticId).sort(),
    ['legacy-relation:r-letters','legacy-relation:r-letters','legacy-relation:r-teacher','legacy-relation:r-teacher']);
  assert.deepEqual((await rebuildPortablePackRelations(result,seed)).views,result.views);
  assert.ok(view.authoredDisplay.relationDisplays.every(d=>d.branches.length===4),'unpinning either occurrence must reveal both judgments');
}

const repeated=structuredClone(rebuilt);
const drawings=repeated.views[0].authoredDisplay.relationDisplays;
drawings[0].mailuoVisibleSemanticIds=['legacy-relation:r-teacher'];
drawings.push({...structuredClone(drawings[0]),id:'independent-occurrence'});
const preserved=await rebuildPortablePackRelations(repeated,44);
assert.deepEqual(preserved.views[0].authoredDisplay.relationDisplays,drawings,'two existing references are still two editable occurrences');
