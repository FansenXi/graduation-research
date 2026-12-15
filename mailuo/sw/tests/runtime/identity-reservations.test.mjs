import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {identityReserved,createIdentityReservations} from '../../dist/workspace-commands/src/identity-reservations.js';
import {opaqueDeletionReferences,indexBindingReferences} from '../../dist/workspace-commands/src/deletion-opaque-references.js';
import {planWorkspaceSelectionCopy,commitWorkspaceSelectionCopy,createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {previewNodeDisplayDeletion} from '../../dist/workspace-commands/src/node-display-deletion.js';
import {planCrossViewCut} from '../../dist/workspace-commands/src/cross-view-cut.js';
import {previewRelationReconnect,stageRelationReconnect,undoRelationReconnect,redoRelationReconnect} from '../../dist/workspace-commands/src/relation-reconnect.js';
const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function sample(){const w=structuredClone(fixture);w.formatVersion='0.5.3';w.exchange={format:'mailuo-exchange',version:1};
 w.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#123456'}}]},edge:{displays:[{displayId:'display:letter:letters',style:{color:'#445566'},branches:[{branchId:'sender',style:{line:'dashed'}}]}]}};
 w.views[1]={id:'view:other',label:'目标',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,layers:[{id:'layer:target',name:'目标层',visible:true}],nodeDisplays:[],relationDisplays:[]}};
 w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙档案'}]}];w.citations=[{id:'citation:source',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'},status:'verified'}];return w;}
const request={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters'],targets:[{sourceLayerId:'layer:letters',existingLayerId:'layer:people'}],recordLabels:{'person:a':'甲','person:b':'乙'},resolutions:{'node:a:letters':{kind:'keep-both'}}};
const factory=id=>{let index=0;return kind=>kind==='node-display'?id:`copy:${kind}:${++index}`};

test('retained bindings preserve exact path segments and keep global and view-local uses separate',()=>{
 const w=sample(),target=w.views[0].id,foreign=w.views[1];
 w['a.b']={one:'person:a','node:a:letters':'sender'};
 w.a={b:{one:'person:a'}};
 w.extra={payload:[{'person:a':'node:a:letters'}]};
 foreign.label=target;
 foreign.authoredDisplay.layers[0].opaque={node:'node:a:letters'};
 foreign.authoredDisplay.layers[0].name='sender';
 foreign.joint={source:[{[target]:true}],to:{key:'node:a:letters',other:'sender'}};
 foreign[target]={same:'person:a'};
 foreign.hidden={entity:'person:a'};
 foreign.nested=[target,{[target]:'sender'}];
 w.contextVersions=[{copy:structuredClone(foreign)}];
 const ids=new Set(['person:a','relation:letter','sender','node:a:letters',target,'absent','constructor']);
 for(const archived of [false,true]){
  if(archived)w.mailuoLocalSnapshot={format:'mailuo-local-snapshot-session'};
  const result=indexBindingReferences(w,w,target,ids,ids);
  for(const id of ids)for(const local of [false,true]){
   const single=[];
   opaqueDeletionReferences(w,w,new Set(local?[]:[id]),new Map([[target,new Set(local?[id]:[])]]),
     new Set(),new Set(local?[id]:[]),'',new Set(),single);
   assert.deepEqual((local?result.local:result.entities).get(id)??[],single,id+' local='+local);
  }
  const seen=(id,path)=>result.local.get(id)?.some(p=>p.join('/')===path);
  assert.ok(seen('sender','workspace/views/1/joint'));
  assert.ok(seen('node:a:letters','workspace/views/1/joint'));
  assert.ok(seen(target,'workspace/views/1/nested'));
  assert.ok(!seen('node:a:letters','workspace/views/1/authoredDisplay/layers/0/opaque'));
  assert.ok(!seen('person:a','workspace/views/1/hidden/entity'));
  assert.ok(result.entities.get('person:a').some(path=>path.join('/')==='workspace/views/1/hidden/entity'));
  assert.ok(result.entities.get('person:a').some(path=>path[1]==='a.b'));
  assert.ok(result.entities.get('person:a').some(path=>path[1]==='a'&&path[2]==='b'));
 }
});
for(const id of ['new:normal:11','new/id/with-slash','node-display:11111111-2222-4333-8444-555555555555'])test(`copy keeps ordinary values separate from allocated identities: ${id}`,async()=>{
 for(const mutate of [w=>{w.records[0].fields.name=id},w=>{w.schema.recordTypes[0].fields.push({id:'ordinary',dataType:'array'});w.records[0].fields.ordinary=[[[id]]]},w=>{w.schema.recordTypes[0].fields.push({id:'quantity',dataType:'quantity'},{id:'range',dataType:'date-range'});w.records[0].fields.quantity={value:1,unit:id};w.records[0].fields.range={start:id,end:id}},w=>{w.sources.push({id,title:'同名来源'})},w=>{w.views[1].authoredDisplay.nodeDisplays.push({id,entityId:'person:a',layerId:'layer:target',position:{x:0,y:0}})}]){
  const w=sample();mutate(w);const before=structuredClone(w),plan=await planWorkspaceSelectionCopy(w,request,factory(id));assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));assert.equal(plan.nodes[0].newDisplayId,id);const result=await commitWorkspaceSelectionCopy(w,plan);assert.ok(result.workspace.views[0].authoredDisplay.nodeDisplays.some(n=>n.id===id));assert.deepEqual(w,before);
 }
 for(const mutate of [w=>{w.vendor={pointer:id}},w=>{w.vendor={[id]:true}},w=>{w.schema.recordTypes[0].fields.push({id:'ordinary',dataType:'array'});w.records[0].fields.ordinary=[[{'0':id}]]},w=>{w.views[0].authoredStyles.node.displays.push({nodeDisplayId:id,style:{fill:'#abcdef'}})}]){
  const w=sample();mutate(w);const before=structuredClone(w);await assert.rejects(planWorkspaceSelectionCopy(w,request,factory(id)),/reserved/);assert.deepEqual(w,before);
 }
});
test('typed domains and scopes allow unrelated spelling while preserving real targets',()=>{
 const w=sample();assert.equal(identityReserved(w,'node-display','node:a:letters',{viewId:'view:layers'}),true);assert.equal(identityReserved(w,'node-display','node:a:letters',{viewId:'view:other'}),false);
 assert.equal(identityReserved(w,'relation','person:a'),false);assert.equal(identityReserved(w,'relation','source:letter'),false);assert.equal(identityReserved(w,'relation','relation:letter'),true);assert.equal(identityReserved(w,'citation','relation:letter'),false);
 assert.equal(identityReserved(w,'branch','sender',{viewId:'view:layers',displayId:'display:letter:letters'}),true);assert.equal(identityReserved(w,'branch','sender',{viewId:'view:layers',displayId:'new-display'}),false);
 for(const id of ['layer:letters','display:letter:letters','view:layers'])assert.equal(identityReserved(w,'node-display',id,{viewId:'view:layers'}),false,`${id} belongs to another domain`);
 for(const id of ['branches','style','fields','sourceIds','domain','details'])assert.equal(identityReserved(w,'node-display',id,{viewId:'view:layers'}),false,`${id} is an unrelated structural label`);
 w.views[0].contextLayouts={topic:{algorithm:'elk',positions:{'person:a':{x:1,y:2}},fixed:{'person:a':{x:1,y:2}}}};
 w.views[0].semanticProjection={granularityField:'name',overviewTiers:['macro'],rules:[{id:'person:a',enterZoom:0,exitZoom:0,allowedTiers:['macro']}],portalLinks:{'person:a':['person:b']}};
 assert.equal(identityReserved(w,'relation','person:a'),false,'record references and projection rules belong to other domains');
 w.views[0].crossScaleAnchors=[{recordId:'person:a',macroRecordId:'person:b',weight:1,mappingType:'link',basis:'relation:missing-link'}];
 assert.equal(identityReserved(w,'relation','missing-link'),true,'an unresolved declared relation anchor cannot be rebound silently');
 w.views[0].presentation={connectionExpansions:[{id:'expansion',baseRelationId:'missing:relation',entryRecordId:'person:a',exitRecordId:'person:b',detailRelationIds:[],spineRecordIds:[]}]};
 assert.equal(identityReserved(w,'relation','missing:relation'),true,'a declared unresolved presentation relation is reserved');
 assert.equal(identityReserved(w,'node-display','missing:relation',{viewId:'view:layers'}),false,'a relation reference is not a display identity');
 const malformed=sample();malformed.schema.recordTypes[0].fields.push({id:'custom',dataType:'array',defaultValue:[{0:'unknown:nested'}]});
 assert.equal(identityReserved(malformed,'relation','unknown:nested'),true,'an object in a schema default remains opaque even with a numeric key');
 const future=sample();future.views[1].authoredDisplay={format:'future-display',version:1,relationDisplays:[{relationId:'future:identity'}]};
 assert.equal(identityReserved(future,'relation','future:identity'),true,'an unrecognized format remains opaque even if it resembles a known field');
});
test('archived typed references and opaque data cannot silently bind a new relation',()=>{
 const w=sample(),base={format:'mailuo-research-context',formatVersion:'0.1',context:{id:'topic',label:'说明',sourceIds:[],focusRecordIds:[],activityRecordIds:[],macroAnchorIds:[],provenance:[]},sections:[],memberships:[],claims:[{evidence:{relationIds:['old:relation'],sourceIds:[]},statement:'普通说明'}],anchors:[],paths:[],views:[]};
 w.contextVersions=[base];assert.equal(identityReserved(w,'relation','old:relation'),true);assert.equal(identityReserved(w,'relation','普通说明'),false);
 w.contextVersions[0].vendor={uncertain:'other:relation'};assert.equal(identityReserved(w,'relation','other:relation'),true);
});
test('indexed allocations agree with the shared scanner across domains, scopes and foreign extensions',()=>{
 const w=sample();w.views[1].vendor={foreign:{view:'view:layers',target:'foreign:target'},other:'other:target'};w.vendor={pointer:'global:target'};
 w.views[0].authoredStyles.node.displays.push({nodeDisplayId:'missing:display',style:{fill:'#fff'}});
 for(const id of ['person:a','source:letter','relation:letter','citation:source','node:a:letters','sender','foreign:target','other:target','global:target','missing:display','unrelated'])for(const [domain,viewId,displayId] of [['relation'],['citation'],['node-display','view:layers'],['node-display','view:other'],['branch','view:layers','display:letter:letters']]){
   const global=!viewId,expected=opaqueDeletionReferences(w,w,new Set(global?[id]:[]),new Map(global?[]:[[viewId,new Set([id])]]),new Set(domain==='branch'?[id]:[]),new Set(!global&&domain!=='branch'?[id]:[]),'',new Set(),undefined,{domain,viewId,displayId}).length>0;
   assert.equal(identityReserved(w,domain,id,{viewId,displayId}),expected,`${domain}/${viewId}/${id}`);
 }
});
test('multiple allocations reuse a single workspace index and reserve within the planning operation',()=>{
 for(const count of [50,200]){const raw=sample();let scans=0;const workspace=new Proxy(raw,{ownKeys(target){scans++;return Reflect.ownKeys(target)}}),index=createIdentityReservations(workspace);
  for(let i=0;i<count;i++)assert.equal(index.reserve('node-display',`new:${i}`,{viewId:'view:layers'}),true);
  assert.equal(index.reserve('node-display','new:0',{viewId:'view:layers'}),false);assert.equal(scans,1);
 }
});
test('the same declared values and opaque references are classified consistently for deletion and allocation',async()=>{
 const fresh='candidate:id:77',removed='node:a:letters',w=sample();w.schema.recordTypes[0].fields.push({id:'ordinary',dataType:'array'});w.records[0].fields.name=removed;w.records[0].fields.ordinary=[[[fresh]]];
 assert.equal(identityReserved(w,'node-display',fresh,{viewId:'view:layers'}),false);const plan=await previewNodeDisplayDeletion(w,{viewId:'view:layers',displayIds:[removed]});assert.ok(plan.operations.length);
 const unknown=structuredClone(w);unknown.vendor={removed,fresh};const before=structuredClone(unknown);assert.equal(identityReserved(unknown,'node-display',fresh,{viewId:'view:layers'}),true);
 await assert.rejects(previewNodeDisplayDeletion(unknown,{viewId:'view:layers',displayIds:[removed]}),/扩展/);assert.deepEqual(unknown,before);
});
test('copy, split and citation keep different domains distinct and one history step',async()=>{
 const w=sample(),before=structuredClone(w),req={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters','node:b:letters'],targets:[{sourceLayerId:'layer:letters',existingLayerId:'layer:people'}],recordLabels:{'person:a':'甲','person:b':'乙'},resolutions:{'node:a:letters':{kind:'keep-both'},'node:b:letters':{kind:'keep-both'}}};let n=0;
 const plan=await planWorkspaceSelectionCopy(w,req,(kind,old)=>kind==='relation'||kind==='citation'?'source:letter':kind==='branch'?old:`new:${kind}:${++n}`);assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));assert.equal(plan.relations[0].newRelationId,'source:letter');assert.equal(plan.citations[0].newCitationId,'source:letter');
 const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('identity-copy',w);const act=async(id,action)=>{const q={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,q))).session};await act('copy',{kind:'copy-selection',plan});const after=structuredClone(session.workspace);assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);assert.deepEqual(after.citations.find(c=>c.id==='source:letter').locator,before.citations[0].locator);await act('undo',{kind:'undo'});assert.deepEqual(session.workspace,before);await act('redo',{kind:'redo'});assert.deepEqual(session.workspace,after);
});
test('cross-view cut retains IDs despite ordinary data and reallocates for target unknown reference',async()=>{
 const before=sample(),id='node:a:letters';before.records[0].fields.name=id;before.views[1].unrelatedText='ordinary';let n=0;
 const target={id,targetLayerId:'layer:target',x:40,y:60},clean=await planCrossViewCut(before,'view:layers','view:other',[target],[],()=>`cut:${++n}`);assert.equal(clean.canCommit,true);assert.equal(clean.nodeIds[id],id);
 const changed=structuredClone(before);changed.views[1].unrelatedText=id;const duplicate=await planCrossViewCut(changed,'view:layers','view:other',[target],[],()=>`cut:new:${++n}`);assert.equal(duplicate.canCommit,true);assert.notEqual(duplicate.nodeIds[id],id);assert.equal(changed.views[1].unrelatedText,id);
 const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('cut:identity',changed);const act=async(id,action)=>{const q={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,q))).session};await act('move',{kind:'edit',operations:duplicate.operations});const after=structuredClone(session.workspace);assert.equal(after.views[1].unrelatedText,id);assert.deepEqual(after.citations,changed.citations);assert.deepEqual(after.sourceVersions,changed.sourceVersions);await act('undo',{kind:'undo'});assert.deepEqual(session.workspace,changed);await act('redo',{kind:'redo'});assert.deepEqual(session.workspace,after);
 const branch=structuredClone(before);branch.views[1].vendor={possibleBranch:'sender'};const planned=await planCrossViewCut(branch,'view:layers','view:other',[target],[],()=>`branch:new:${++n}`);assert.equal(planned.canCommit,true);const api2=createWorkspaceHistoryApi();let s=await api2.startWorkspaceSession('cut:branch-identity',branch);const q={workspaceId:s.workspaceId,expectedRevision:s.revision,requestId:'move',action:{kind:'edit',operations:planned.operations}};s=(await api2.commitHistoryAction(s,await api2.prepareHistoryAction(s,q))).session;const moved=s.workspace.views[1].authoredDisplay.relationDisplays[0],sender=moved.branches.find(b=>b.role==='sender'),local=s.workspace.views[1].authoredStyles.edge.displays.find(e=>e.displayId===moved.id);assert.notEqual(sender.id,'sender');assert.equal(local.branches.find(b=>b.branchId===sender.id).style.line,'dashed');assert.deepEqual(s.workspace.views[1].vendor,branch.views[1].vendor);
});
test('relation reconnect checks relation and citation IDs by domain and opaque references',async()=>{
 const w=sample();w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});w.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:450,y:30}});
 const op={type:'relation.branch.reconnect',viewId:'view:layers',displayId:'display:letter:letters',branchId:'recipient',targetNodeDisplayId:'node:c:letters',expectedRelationRevision:0,split:{relationId:'source:letter',citationIds:[{oldId:'citation:source',newId:'source:letter'}]}};
 const good=await previewRelationReconnect(w,op);assert.equal(good.canCommit,true,JSON.stringify(good.blockers));const result=await stageRelationReconnect(w,good);assert.deepEqual(result.workspace.sourceVersions,w.sourceVersions);assert.deepEqual(result.workspace.citations.find(c=>c.id==='source:letter').locator,w.citations[0].locator);assert.deepEqual(await undoRelationReconnect(result.workspace,result.history),w);assert.deepEqual(await redoRelationReconnect(w,result.history),result.workspace);
 const same=structuredClone(w);same.vendor={possible:'source:letter'};const before=structuredClone(same),blocked=await previewRelationReconnect(same,op);assert.equal(blocked.canCommit,false);assert.ok(blocked.blockers.some(b=>/reserved/.test(b.kind)));await assert.rejects(stageRelationReconnect(same,blocked),/unresolved/);assert.deepEqual(same,before);
});
