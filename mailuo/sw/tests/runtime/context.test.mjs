import assert from 'node:assert/strict';
import {
  buildContextIndex, buildActivityIndex, ContextEditor, parseResearchContextDocuments, projectContextAtScale, resolveMacroRegion,
  buildRelationIndex,
} from '../../dist/context-engine/src/index.js';

const records=new Map([
  ['m1',{id:'m1',typeId:'knowledge.topic',schemaVersion:1,fields:{name:'macro one'}}],
  ['m2',{id:'m2',typeId:'knowledge.topic',schemaVersion:1,fields:{name:'macro two'}}],
  ['a',{id:'a',typeId:'knowledge.document',schemaVersion:1,fields:{name:'shared object'}}],
  ['act1',{id:'act1',typeId:'history.event',schemaVersion:1,fields:{name:'an activity',date_hint:'1665'}}],
  ['act2',{id:'act2',typeId:'history.practice',schemaVersion:1,fields:{name:'another activity'}}],
]);
const relations=[
  {id:'rel:a-m1',typeId:'history.rel.context',schemaVersion:1,roles:{source:['a'],target:['m1']},fields:{status:'catalogue',source_ids:['s1']}},
  {id:'rel:act1-p',typeId:'history.rel.collaboration',schemaVersion:1,roles:{activity:['act1'],participant:['a']},fields:{source_ids:['s1']}},
  {id:'rel:act2-p',typeId:'history.rel.method',schemaVersion:1,roles:{activity:['act2'],method:['m2']},fields:{}},
];
const sources=[{id:'s1',title:'catalogue entry'}];
const refs={recordIds:new Set(records.keys()),relationIds:new Set(relations.map(relation=>relation.id)),sourceIds:new Set(sources.map(source=>source.id))};

const base=()=>({
  format:'mailuo-research-context',formatVersion:'0.1',
  context:{
    id:'ctx:telescope',typeId:'research.context',label:'测试语境',description:'fixture',
    focusRecordIds:['a'],activityRecordIds:['act1','act2'],claimIds:['claim:1'],sourceIds:['s1'],
    sectionIds:['sec:1','sec:2'],pathIds:[],anchorIds:['anchor:1','anchor:2'],viewIds:[],
    macroAnchorIds:['m1','m2'],status:'draft',author:'test',version:1,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',
    revisionHistory:[{revision:1,author:'test',at:'2026-01-01T00:00:00Z',summary:'init',ops:0}],
  },
  sections:[
    {id:'sec:1',contextId:'ctx:telescope',label:'activity section',order:0,membershipIds:['mem:1','mem:2']},
    {id:'sec:2',contextId:'ctx:telescope',label:'record section',order:1,membershipIds:['mem:3']},
  ],
  memberships:[
    {id:'mem:1',contextId:'ctx:telescope',sectionId:'sec:1',subject:{kind:'activity',id:'act1'},role:'activity',reason:'真实活动记录',order:0,status:'reviewed',provenance:[{kind:'relation',id:'rel:act1-p'}],addedBy:'test',addedAt:'2026-01-01T00:00:00Z'},
    {id:'mem:2',contextId:'ctx:telescope',sectionId:'sec:1',subject:{kind:'activity',id:'act2'},role:'activity',reason:'真实活动记录',order:1,status:'reviewed',provenance:[{kind:'relation',id:'rel:act2-p'}],addedBy:'test',addedAt:'2026-01-01T00:00:00Z'},
    {id:'mem:3',contextId:'ctx:telescope',sectionId:'sec:2',subject:{kind:'record',id:'a'},role:'evidence',reason:'共享对象',order:0,status:'proposed',provenance:[{kind:'source',id:'s1'}],addedBy:'test',addedAt:'2026-01-01T00:00:00Z'},
  ],
  anchors:[
    {id:'anchor:1',contextId:'ctx:telescope',subject:{kind:'record',id:'a'},macroRecordId:'m1',basis:'historical_relation',relationIds:['rel:a-m1'],status:'in_review',provenance:[{kind:'relation',id:'rel:a-m1'}]},
    {id:'anchor:2',contextId:'ctx:telescope',subject:{kind:'record',id:'a'},macroRecordId:'m2',basis:'researcher_defined',reason:'专题组织理由',weight:.4,status:'draft',provenance:[{kind:'editorial',note:'test'}]},
  ],
  paths:[],
  views:[{id:'view:topic',contextId:'ctx:telescope',label:'topic',level:'topic_overview',visibleSectionIds:['sec:1','sec:2']}],
  claims:[{id:'claim:1',contextId:'ctx:telescope',subjectIds:['a'],activityIds:['act1'],statement:'关系数据记录了一处关联',evidence:{sourceIds:['s1'],relationIds:['rel:a-m1']},reviewStatus:'catalogued',author:'test',createdAt:'2026-01-01T00:00:00Z',provenance:[{kind:'relation',id:'rel:a-m1'}]}],
});

let count=0;
const test=(name,run)=>{try{run();count++;console.log('PASS',name);}catch(error){console.error('FAIL',name);throw error;}};

test('research view restricts sections, membership and focus without changing the document',()=>{
  const draft=base();
  draft.views.push({id:'view:activity',contextId:draft.context.id,label:'Activity only',level:'activity_view',
    visibleSectionIds:['sec:1'],visibleMembershipIds:['mem:1']});
  draft.context.viewIds.push('view:activity');
  const [document]=parseResearchContextDocuments([draft],refs);
  const config={levels:[{id:'evidence',minScale:0,maxScale:3,contextVisible:true,
    sections:'all',memberships:'all',claims:true}]};
  const before=structuredClone(document);
  const focused=projectContextAtScale(document,config,2,'a','view:activity');
  assert.deepEqual(focused.sections.map(section=>section.id),['sec:1']);
  assert.deepEqual(focused.visibleMembershipIds,['mem:1']);
  assert.deepEqual(focused.focusPath,[]);
  assert.deepEqual(projectContextAtScale(document,config,2).visibleMembershipIds,['mem:1','mem:2','mem:3']);
  assert.deepEqual(document,before);
});

test('research context parses and indexes shared objects without copying',()=>{
  const documents=parseResearchContextDocuments([base()],refs);
  assert.equal(documents.length,1);
  const index=buildContextIndex(documents);
  assert.deepEqual(index.byRecordId.get('a'),['ctx:telescope']);
  assert.equal(index.byContextId.size,1);
});

test('same record can be referenced by multiple contexts',()=>{
  const second=base();
  second.context.id='ctx:timekeeping';second.context.macroAnchorIds=['m1','m2'];
  second.sections=second.sections.map(section=>({...section,id:'time:'+section.id,contextId:'ctx:timekeeping',membershipIds:[]}));
  second.memberships=[];second.context.sectionIds=second.sections.map(section=>section.id);second.context.claimIds=[];second.claims=[];second.anchors=[];second.context.anchorIds=[];second.views=[];second.context.viewIds=[];
  const docs=parseResearchContextDocuments([base(),second],refs);
  const index=buildContextIndex(docs);
  assert.deepEqual([...index.byRecordId.get('a')].sort(),['ctx:telescope','ctx:timekeeping']);
});

test('context accepts zero or more existing associations and rejects missing references',()=>{
  for(const ids of [[],['m1'],['m1','m2']]){
    const doc=base();doc.context.macroAnchorIds=ids;
    assert.deepEqual(parseResearchContextDocuments([doc],refs)[0].context.macroAnchorIds,ids);
  }
  const absent=base();absent.context.macroAnchorIds=['missing'];
  assert.throws(()=>parseResearchContextDocuments([absent],refs),/missing record/);
  const noReason=base();delete noReason.memberships[0].reason;
  assert.throws(()=>parseResearchContextDocuments([noReason],refs),/reason/);
  const noRelation=base();noRelation.anchors[0].relationIds=[];
  assert.throws(()=>parseResearchContextDocuments([noRelation],refs),/relationIds is required/);
  const missingRecord=base();missingRecord.context.focusRecordIds=['missing'];
  assert.throws(()=>parseResearchContextDocuments([missingRecord],refs),/missing record/);
});

test('historical activities are derived from record relations without duplication',()=>{
  const activityTypeIds=new Set(['history.event','history.practice']);
  const activity=buildActivityIndex(records,relations,activityTypeIds,{},[
    {id:'history.rel.collaboration',version:1,roles:{},fields:[{id:'source_ids',dataType:'source-reference-list'}]},
  ]);
  const act1=activity.byRecordId.get('act1');
  assert.ok(act1);
  assert.equal(act1.typeId,'history.event');
  assert.deepEqual(act1.participants[0].recordIds,['a']);
  assert.equal(act1.timeHint,'1665');
  assert.deepEqual(act1.sourceIds,['s1']);
});

test('activity sources follow declarations, not ordinary same-name arrays',()=>{
  const rows=[...relations,{id:'custom',typeId:'custom.link',schemaVersion:1,roles:{activity:['act1'],participant:['a']},
    fields:{source_ids:['not-a-source'],evidence:[{sourceId:'also-not-a-source'}],source_id:'single'}}];
  const types=[{id:'history.rel.collaboration',version:1,roles:{},fields:[{id:'source_ids',dataType:'source-reference-list'}]},
    {id:'custom.link',version:1,roles:{},fields:[{id:'source_ids',dataType:'array'},{id:'evidence',dataType:'array'},
      {id:'source_id',dataType:'source-reference'}]}];
  const index=buildActivityIndex(records,rows,new Set(['history.event']),{},types);
  assert.deepEqual(index.byRecordId.get('act1').sourceIds,['s1','single']);
});

test('context projection levels are configuration-driven',()=>{
  const document=parseResearchContextDocuments([base()],refs)[0];
  const config={levels:[
    {id:'skeleton',minScale:0,maxScale:1.2,contextVisible:false,sections:'none',memberships:'none',claims:false},
    {id:'topic',minScale:1.2,maxScale:1.6,contextVisible:true,sections:'headers',memberships:'none',claims:false},
    {id:'activity',minScale:1.6,maxScale:1.9,contextVisible:true,sections:'all',memberships:'activities',claims:false},
    {id:'evidence',minScale:1.9,maxScale:3,contextVisible:true,sections:'all',memberships:'all',claims:true},
  ]};
  const topic=projectContextAtScale(document,config,1.3);
  assert.equal(topic.levelId,'topic');
  assert.equal(topic.sections.length,2);
  assert.equal(topic.visibleMembershipIds.length,0);
  const activity=projectContextAtScale(document,config,1.7,'a');
  assert.equal(activity.levelId,'activity');
  assert.deepEqual([...activity.visibleMembershipIds].sort(),['mem:1','mem:2']);
  const evidence=projectContextAtScale(document,config,2.1,'a');
  assert.equal(evidence.visibleMembershipIds.length,3);
  assert.equal(evidence.claims.length,1);
  assert.equal(evidence.focusPath[0].membershipId,'mem:3');
});

test('macro region uses anchors and history, not fixed entry or screen distance',()=>{
  const document=parseResearchContextDocuments([base()],refs)[0];
  const relationIndex=buildRelationIndex(relations);
  const withoutHistory=resolveMacroRegion(document,{kind:'record',id:'a'},[],relationIndex);
  assert.equal(withoutHistory.macroIds.length>=1,true);
  assert.equal(withoutHistory.basis,'historical_relation');
  const withHistory=resolveMacroRegion(document,{kind:'record',id:'a'},['m2'],relationIndex);
  assert.ok(withHistory.macroIds.includes('m2'));
  assert.ok(withHistory.evidence.some(item=>item.startsWith('anchor:2')));
  const noAnchorDoc=base();noAnchorDoc.anchors=[];noAnchorDoc.context.anchorIds=[];
  const fallback=resolveMacroRegion(parseResearchContextDocuments([noAnchorDoc],refs)[0],{kind:'record',id:'a'},[]);
  assert.equal(fallback.basis,'context_macro_anchor');
  assert.deepEqual(fallback.macroIds,['m1','m2']);
  noAnchorDoc.context.macroAnchorIds=[];
  const empty=resolveMacroRegion(parseResearchContextDocuments([noAnchorDoc],refs)[0],{kind:'record',id:'a'},[]);
  assert.deepEqual(empty.macroIds,[]);assert.equal(empty.primaryMacroId,undefined);assert.deepEqual(empty.evidence,[]);
});

test('context editor edits context resources without touching historical records',()=>{
  const document=parseResearchContextDocuments([base()],refs)[0];
  const before=structuredClone([...records.values()]);
  const editor=new ContextEditor(document,refs,'test-editor',()=> '2026-01-02T00:00:00Z');
  const next=editor.apply([{type:'context.update',patch:{label:'新标题'}}],'rename');
  assert.equal(next.context.label,'新标题');
  assert.equal(next.context.version,2);
  assert.equal(next.context.revisionHistory.length,2);
  const withSection=editor.apply([{type:'section.add',section:{id:'sec:3',contextId:'ctx:telescope',label:'new section',order:2,membershipIds:[]}}],'add section');
  assert.ok(withSection.sections.some(section=>section.id==='sec:3'));
  const undone=editor.undo();
  assert.equal(undone.sections.some(section=>section.id==='sec:3'),false);
  const redone=editor.redo();
  assert.ok(redone.sections.some(section=>section.id==='sec:3'));
  assert.deepEqual([...records.values()],before);
});

test('context editor rejects invalid reference changes',()=>{
  const document=parseResearchContextDocuments([base()],refs)[0];
  const editor=new ContextEditor(document,refs,'test-editor',()=> '2026-01-02T00:00:00Z');
  assert.throws(()=>editor.apply([{type:'membership.add',membership:{id:'mem:9',contextId:'ctx:telescope',sectionId:'sec:1',subject:{kind:'record',id:'missing'},role:'x',reason:'bad',order:9,status:'proposed',provenance:[{kind:'source',id:'s1'}],addedBy:'test',addedAt:'2026-01-02T00:00:00Z'}}],'bad'),/missing/);
});

console.log(JSON.stringify({passed:count}));
