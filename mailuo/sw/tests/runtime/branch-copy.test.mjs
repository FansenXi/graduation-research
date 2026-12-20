import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {analyzeBranchCopy,applyBranchCopy,copiedDisplayId} from '../../dist/workspace-commands/src/branch-copy.js';
import {decodeWorkspaceV3,decodeWorkspaceV2,rebuildPortablePackRelations} from '../../dist/package-io/src/index.js';
import {diagnoseAuthoredDisplay,diagnoseAuthoredStyleTargets} from '../../dist/view-engine/src/index.js';
import {parseCitations,parseSourceVersions,validateCitationResources} from '../../dist/citation-engine/src/index.js';
import {relationEndpointUniquenessKey} from '../../dist/core-model/src/relation-semantics.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const config=w=>w.views[0].authoredDisplay;
const [a,b,aa,bb]=config(fixture).nodeDisplays.map(n=>n.id);
const [A,B]=fixture.records.map(r=>r.id);
const c='node:c:letters',C='person:c',viewId=fixture.views[0].id;
const selection=[a,b],op=(extra={})=>({type:'branch.copy',viewId,mode:'duplicate',displayIds:selection,seed:'sample',decisions:{},...extra});
const pasted=(w,id,seed='sample')=>config(w).nodeDisplays.find(n=>n.id===copiedDisplayId(seed,id));
const preview=(w,ids=selection)=>analyzeBranchCopy(w,viewId,ids);

function project(){
  const w=structuredClone(fixture),d=config(w);
  w.formatVersion='0.5.3';
  w.exchange={format:'mailuo-exchange',version:1};
  w.records.push({id:C,typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  d.nodeDisplays.push({id:c,entityId:C,layerId:'layer:letters',position:{x:230,y:20},fixed:true});
  // Deliberately store a literal that looks like an ID alongside a typed reference.
  w.schema.recordTypes[0].fields.push({id:'friend',dataType:'record-reference'});
  w.records[0].fields={name:B,friend:B};
  w.records[1].fields.friend=C;
  w.schema.relationTypes[0].fields.push({id:'owner',dataType:'record-reference'});
  w.relations[0].fields.owner=A;
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p',text:'甲乙'}]}];
  const locator={sourceId:'source:letter',versionId:'v1',pageId:'p',excerpt:'甲乙',range:{start:0,end:2}};
  w.citations=[{kind:'record',id:A},{kind:'relation',id:'relation:letter'}].map((target,i)=>({
    id:'cite:'+i,target,locator:structuredClone(locator),originalLocator:structuredClone(locator),history:[structuredClone(locator)],status:'verified'}));
  return w;
}
function pair(w){
  delete w.schema.relationTypes[0].roles.author;
  delete w.relations[0].roles.author;
  for(const entry of config(w).relationDisplays)entry.branches=entry.branches.filter(b=>b.role!=='author');
}
function addMail(w,id='mail',minimum=1){
  const typeId='type:'+id;
  w.schema.relationTypes.push({id:typeId,version:1,fields:[],roles:{sender:{min:1},recipient:{min:1},carrier:{min:minimum}}});
  w.relations.push({id,typeId,schemaVersion:1,fields:{},roles:{sender:[A],recipient:[B],carrier:[C]}});
  config(w).relationDisplays.push({id:'line:'+id,relationId:id,layerId:'layer:letters',branches:[
    {id:'from',role:'sender',participantId:A,nodeDisplayId:a},
    {id:'to',role:'recipient',participantId:B,nodeDisplayId:b},
    {id:'via',role:'carrier',participantId:C,nodeDisplayId:c}]});
}
async function valid(w){
  const codec=w.formatVersion==='0.5.3'?decodeWorkspaceV3:decodeWorkspaceV2;
  const {editor}=await codec(JSON.stringify(w));
  const graph=editor.snapshot;
  assert.deepEqual(diagnoseAuthoredDisplay(config(w),graph),[]);
  if(w.views[0].authoredStyles)assert.deepEqual(diagnoseAuthoredStyleTargets(w.views[0],w.views[0].authoredStyles,graph),[]);
  validateCitationResources({sourceIds:new Set(graph.sources.keys()),recordIds:new Set(graph.records.keys()),
    relationIds:new Set(graph.relations.keys())},parseSourceVersions(w.sourceVersions),parseCitations(w.citations));
}

test('independent duplicate preserves local hierarchy, manual geometry, field links, styles and exact citation anchors',async()=>{
  const w=project(),d=config(w);
  d.nodeDisplays[0].mailuoCollapsed=true;
  d.nodeDisplays[1].mailuoParentDisplayId=a;
  w.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{displays:[{nodeDisplayId:a,style:{fill:'#ff7700'}}]},
    edge:{displays:[{displayId:d.relationDisplays[0].id,style:{color:'#880000'},branches:[{branchId:'sender',style:{line:'dashed'}}]}]}};
  const before=structuredClone(w);
  assert.deepEqual(preview(w),{complete:1,partial:[]},'a person occupying two roles is not an extra participant');
  const out=applyBranchCopy(w,op());
  assert.deepEqual(w,before);
  assert.deepEqual(out,applyBranchCopy(w,op()),'the same stored intent must replay deterministically');
  assert.deepEqual(out.views[1],w.views[1]);
  assert.equal(out.records.length,w.records.length+2);
  const x=pasted(out,a),y=pasted(out,b),line=config(out).relationDisplays.at(-1),rel=out.relations.at(-1);
  assert.equal(y.mailuoParentDisplayId,x.id);
  assert.equal(x.mailuoCollapsed,true);
  assert.notEqual(x.position.y,d.nodeDisplays[0].position.y);
  assert.equal(y.position.x-x.position.x,100);
  assert.equal(y.position.y,x.position.y);
  assert.deepEqual(out.records.at(-2).fields,{name:B,friend:y.entityId});
  assert.equal(out.records.at(-1).fields.friend,C);
  assert.deepEqual(rel.roles,{sender:[x.entityId],recipient:[y.entityId],author:[x.entityId]});
  assert.equal(rel.fields.owner,x.entityId);
  assert.equal(line.relationId,rel.id);
  assert.deepEqual(line.branches.map(b=>b.nodeDisplayId),[x.id,y.id,x.id]);
  const styles=out.views[0].authoredStyles;
  assert.equal(styles.node.displays.at(-1).nodeDisplayId,x.id);
  assert.equal(styles.edge.displays.at(-1).branches[0].branchId,line.branches[0].id);
  assert.equal(out.citations.length,4);
  for(const [i,id] of [x.entityId,rel.id].entries()){
    const citation=out.citations[i+2];
    assert.equal(citation.target.id,id);
    assert.notEqual(citation.id,w.citations[i].id);
    assert.deepEqual(citation.history,w.citations[i].history);
    assert.deepEqual(citation.originalLocator,w.citations[i].originalLocator);
  }
  await valid(out);
  out.records.at(-2).fields.name='改名';
  out.citations.at(-1).history[0].pageId='new';
  assert.deepEqual(w,before,'independent fields and citations must not alias source content');
});

test('copies only the chosen display appearances, never a binary relation crossing the boundary',async()=>{
  const w=project();
  for(const ids of [[a],[a,bb],[a,c]]){
    assert.deepEqual(preview(w,ids),{complete:0,partial:[]});
    const out=applyBranchCopy(w,op({displayIds:ids}));
    assert.equal(out.relations.length,w.relations.length);
    assert.deepEqual(config(out).relationDisplays,config(w).relationDisplays);
    assert.equal(out.citations.length,w.citations.length+1);
    await valid(out);
  }
});

test('same-layer reference owns new displays and branches, never new record or citation identities',async()=>{
  const w=project(),out=applyBranchCopy(w,op({mode:'reference'}));
  for(const key of ['records','relations','citations'])assert.deepEqual(out[key],w[key]);
  const line=config(out).relationDisplays.at(-1);
  assert.equal(line.relationId,w.relations[0].id);
  assert.deepEqual(line.branches.map(b=>b.participantId),[A,B,A]);
  assert.deepEqual(line.branches.map(b=>b.nodeDisplayId),[pasted(out,a).id,pasted(out,b).id,pasted(out,a).id]);
  assert.notEqual(line.id,config(w).relationDisplays[0].id);
  await valid(out);
});

test('two layers share one new record per original and one new logical relation with separate appearances',async()=>{
  const w=project();
  config(w).transitions=[{id:'reading',upperNodeDisplayId:a,lowerNodeDisplayId:aa}];
  const out=applyBranchCopy(w,op({displayIds:[a,b,aa,bb]}));
  assert.equal(out.records.length,w.records.length+2);
  assert.equal(out.relations.length,w.relations.length+1);
  assert.equal(pasted(out,a).entityId,pasted(out,aa).entityId);
  assert.equal(config(out).transitions.at(-1).lowerNodeDisplayId,pasted(out,aa).id);
  assert.equal(config(out).transitions.at(-1).upperNodeDisplayId,pasted(out,a).id);
  assert.equal(config(out).relationDisplays.length,4);
  assert.equal(out.citations.length,4);
  assert.equal(config(applyBranchCopy(w,op())).transitions.length,1);
  await valid(out);
});

test('partial multiparty choices are mandatory, independent and source-preserving; retain only selected roles',async()=>{
  const w=project();addMail(w);addMail(w,'review');
  const old=structuredClone(w);
  assert.deepEqual(preview(w),{complete:1,partial:['mail','review'].map(relationId=>({
    relationId,missing:[{recordId:C,role:'carrier'}],incomplete:true}))});
  const out=applyBranchCopy(w,op({decisions:{mail:'keep',review:'skip'}}));
  const rel=out.relations.find((r,i)=>i>=w.relations.length&&r.typeId==='type:mail');
  assert.deepEqual(rel.roles,{sender:[pasted(out,a).entityId],recipient:[pasted(out,b).entityId],carrier:[]});
  assert.deepEqual(rel.mailuoRelationCompletion,{format:'mailuo-relation-completion',version:1,status:'incomplete',
    missing:[{role:'carrier',minimum:1,actual:0}]});
  assert.equal(out.relations.length,w.relations.length+2);
  assert.equal(config(out).relationDisplays.find(d=>d.relationId===rel.id).branches.length,2);
  assert.deepEqual(w,old);
  await valid(out);
});

test('one participant may remain; reference remains complete at the source and displays just this one participant',async()=>{
  const w=project();addMail(w);
  const intent=op({displayIds:[a],decisions:{mail:'keep'}});
  const duplicate=applyBranchCopy(w,intent);
  assert.deepEqual(duplicate.relations.at(-1).mailuoRelationCompletion.missing.map(m=>m.role),['recipient','carrier']);
  assert.equal(config(duplicate).relationDisplays.at(-1).branches.length,1);
  await valid(duplicate);
  w.formatVersion='0.5.2';
  assert.throws(()=>applyBranchCopy(w,intent),/待补/);
  const ref=applyBranchCopy(w,{...intent,mode:'reference'});
  assert.deepEqual(ref.relations,w.relations);
  assert.deepEqual(config(ref).relationDisplays.at(-1).branches.map(b=>b.participantId),[A]);
  await valid(ref);
  await valid(applyBranchCopy(w,{...intent,decisions:{mail:'skip'}}));
});

test('classify partial relations by real roles even when the missing branch was not drawn',async()=>{
  const w=project();addMail(w);
  config(w).relationDisplays.at(-1).branches.pop();
  assert.deepEqual(preview(w).partial[0].missing,[{role:'carrier',recordId:C}]);
  const included=applyBranchCopy(w,op({decisions:{mail:'keep'}}));
  assert.equal(included.relations.at(-1).mailuoRelationCompletion.status,'incomplete');
  await valid(included);
});

test('a clipped relation that becomes a duplicate binary pair is fused in the copy only',async()=>{
  const w=project();pair(w);addMail(w,'mail',0);
  const old=structuredClone(w);
  assert.equal(preview(w).partial[0].incomplete,false);
  const out=applyBranchCopy(w,op({decisions:{mail:'keep'}}));
  const rel=out.relations.at(-1),lines=config(out).relationDisplays.slice(-2);
  assert.equal(out.relations.length,w.relations.length+1);
  assert.equal(rel.mailuoSemantics.items.length,2);
  assert.equal(new Set(out.relations.map(relationEndpointUniquenessKey)).size,out.relations.length);
  assert.equal(new Set(lines.map(l=>l.relationId)).size,1);
  for(const l of lines)for(const branch of l.branches)assert.ok(rel.mailuoSemantics.items.some(item=>item.id===branch.semanticId));
  assert.equal(out.citations.at(-1).target.id,rel.id);
  assert.ok(rel.mailuoSemantics.items.some(i=>i.id===out.citations.at(-1).target.semanticId&&i.relationTypeId==='fixture.correspondence'));
  assert.deepEqual(w,old);
  await valid(out);
});

test('duplicating a canonical pair remaps individual assertion identities, citations and source aliases',async()=>{
  const w=project();pair(w);
  const original=w.relations[0],reverse={...structuredClone(original),id:'reply',roles:{sender:[B],recipient:[A]}};
  w.relations.push(reverse);
  const rebuilt=await rebuildPortablePackRelations(w,7);
  const source=rebuilt.relations[0];
  const assertion=source.mailuoSemantics.items.find(i=>i.roles.sender.includes(B));
  rebuilt.citations[1].target.semanticId=assertion.id;
  config(rebuilt).relationDisplays[0].mailuoVisibleSemanticIds=[assertion.id];
  const out=applyBranchCopy(rebuilt,op());
  const copied=out.relations.at(-1),target=out.citations.at(-1).target;
  assert.equal(copied.mailuoSemantics.items.length,2);
  assert.equal(target.id,copied.id);
  assert.notEqual(target.semanticId,assertion.id);
  assert.deepEqual(config(out).relationDisplays.at(-1).mailuoVisibleSemanticIds,[target.semanticId]);
  const ref=applyBranchCopy(rebuilt,op({mode:'reference'}));
  assert.deepEqual(config(ref).relationDisplays.at(-1).mailuoVisibleSemanticIds,[assertion.id]);
  assert.deepEqual(config(rebuilt).relationDisplays[0].mailuoVisibleSemanticIds,[assertion.id]);
  await valid(ref);
  const item=copied.mailuoSemantics.items.find(i=>i.id===target.semanticId);
  assert.deepEqual(item.roles.sender,[pasted(out,b).entityId]);
  assert.equal(item.fields.owner,pasted(out,a).entityId);
  for(const id of source.mailuoSemantics.sourceRelationIds)assert.ok(!copied.mailuoSemantics.sourceRelationIds.includes(id));
  await valid(out);
  await valid(await rebuildPortablePackRelations(out,11));
});

test('paste as sibling by default, explicit new root or under an existing parent with an independent inner tree',async()=>{
  const w=project(),d=config(w);
  d.nodeDisplays[0].mailuoParentDisplayId=c;
  d.nodeDisplays[1].mailuoParentDisplayId=a;
  assert.equal(pasted(applyBranchCopy(w,op()),a).mailuoParentDisplayId,c);
  const root=applyBranchCopy(w,op({parentId:null}));
  assert.equal(pasted(root,a).mailuoParentDisplayId,undefined);
  assert.equal(pasted(root,b).mailuoParentDisplayId,pasted(root,a).id);
  const out=applyBranchCopy(w,op({parentId:b}));
  assert.equal(pasted(out,a).mailuoParentDisplayId,b);
  assert.equal(pasted(out,b).mailuoParentDisplayId,pasted(out,a).id);
  assert.throws(()=>applyBranchCopy(w,op({parentId:aa})),/同一图层/);
  assert.throws(()=>applyBranchCopy(w,op({parentId:'gone'})),/不存在/);
  await valid(out);
});

test('reject malformed, missing, stale and replayed choices without changing the project',()=>{
  const w=project();addMail(w);
  const before=structuredClone(w);
  for(const extra of [{},{decisions:{mail:'maybe'}},{decisions:{mail:'keep',other:'skip'}},
    {decisions:{mail:'skip'},unsupported:{}},{displayIds:[a,a]},{displayIds:['not-found']},
    {displayIds:[]},{viewId:'view:legacy'},{seed:''},{parentId:23},{mode:'drop'},
    {displayIds:[a,b,c],decisions:{mail:'keep'}}]){
    assert.throws(()=>applyBranchCopy(w,op(extra)));
  }
  const choice=op({decisions:{mail:'skip'}});
  const out=applyBranchCopy(w,choice);
  assert.throws(()=>applyBranchCopy(out,choice),/粘贴标识/);
  const repeat=applyBranchCopy(out,{...choice,seed:'again'});
  assert.equal(config(repeat).nodeDisplays.length,config(w).nodeDisplays.length+4);
  assert.deepEqual(w,before);
});

test('identity screening honors opaque keys, ignores typed strings, and keeps repeated copies bounded',async()=>{
  const w=project(),id=copiedDisplayId('sample',a);
  w.records[0].fields.name=id;
  assert.doesNotThrow(()=>applyBranchCopy(w,op()));
  assert.throws(()=>applyBranchCopy({...w,metadata:{[id]:'hidden'}},op()),/粘贴标识/);
  let next=await rebuildPortablePackRelations(w,1),displayIds=[a,b];
  for(let generation=0;generation<15;generation++){
    const seed='round-'+generation;
    next=applyBranchCopy(next,op({seed,displayIds}));
    displayIds=displayIds.map(original=>copiedDisplayId(seed,original));
    for(const current of [...displayIds,next.records.at(-1).id,next.relations.at(-1).id,
        next.relations.at(-1).mailuoSemantics.items[0].id])assert.ok(current.length<100);
  }
  await valid(next);
});

test('pasting into a folded destination reveals the target ancestry without modifying the source',async()=>{
  const w=project(),d=config(w);
  d.nodeDisplays[0].mailuoParentDisplayId=c;
  d.nodeDisplays[1].mailuoParentDisplayId=a;
  d.nodeDisplays[0].mailuoCollapsed=true;
  d.nodeDisplays.at(-1).mailuoCollapsed=true;
  const original=structuredClone(w);
  const out=applyBranchCopy(w,op({displayIds:[c],parentId:b}));
  for(const n of config(out).nodeDisplays)assert.ok(!n.mailuoCollapsed);
  assert.equal(pasted(out,c).mailuoParentDisplayId,b);
  assert.deepEqual(w,original);
  await valid(out);
});

test('one confirmed branch paste is one durable history entry including incomplete roles, display targets and citations',async()=>{
  const {createWorkspaceHistoryApi}=await import('../../dist/workspace-commands/src/index.js');
  const w=project();addMail(w);
  const api=createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession('branch-roundtrip',w);
  const step=async action=>{
    const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'copy-'+session.revision,action};
    const prepared=await api.prepareHistoryAction(session,request);
    const committed=await api.commitHistoryAction(session,prepared);
    session=await api.restoreWorkspaceSession(api.serializeWorkspaceSession(committed.session));
  };
  await step({kind:'edit',operations:[op({decisions:{mail:'keep'}})]});
  const copied=structuredClone(session.workspace);
  assert.equal(copied.relations.find(r=>r.mailuoRelationCompletion).typeId,'type:mail');
  assert.equal(copied.citations.length,4);
  await step({kind:'undo'});
  assert.deepEqual(session.workspace,w);
  assert.equal(session.canUndo,false);
  await step({kind:'redo'});
  assert.deepEqual(session.workspace,copied);
  await valid(session.workspace);
});

test('detect a required legacy cross-layer line before replacing the clipboard; the original remains readable',()=>{
  const w=project();
  config(w).relationDisplays[0].branches.find(branch=>branch.role==='recipient').nodeDisplayId=bb;
  const before=structuredClone(w);
  assert.throws(()=>preview(w,[a,bb]),/旧版跨层连线/);
  assert.throws(()=>applyBranchCopy(w,op({displayIds:[a,bb]})),/旧版跨层连线/);
  assert.deepEqual(preview(w,[a]),{partial:[],complete:0},'an external binary relation is not copied');
  assert.deepEqual(w,before);
});

test('a partial cross-layer appearance can still be skipped before paste',()=>{
  const w=project();addMail(w);
  config(w).relationDisplays.at(-1).branches.find(branch=>branch.role==='recipient').nodeDisplayId=bb;
  const ids=[a,bb],ask=choice=>analyzeBranchCopy(w,viewId,ids,choice);
  assert.equal(ask().partial.length,1);
  for(const mode of ['duplicate','reference']){
    const skip={mode,decisions:{mail:'skip'}},keep={mode,decisions:{mail:'keep'}};
    assert.throws(()=>ask(keep),/跨层连线.*跳过/);
    assert.throws(()=>applyBranchCopy(w,op({...keep,displayIds:ids})),/跨层连线.*跳过/);
    assert.doesNotThrow(()=>ask(skip));
    const out=applyBranchCopy(w,op({...skip,displayIds:ids}));
    assert.equal(config(out).nodeDisplays.length,config(w).nodeDisplays.length+2);
    assert.deepEqual(config(out).relationDisplays,config(w).relationDisplays);
  }
});

test('a legacy workspace can choose reference or skip while a duplicate requiring a missing-role marker is declined',()=>{
  const w=project();w.formatVersion='0.5.2';addMail(w);
  const ask=(mode,mail)=>analyzeBranchCopy(w,viewId,selection,{mode,decisions:{mail}});
  assert.throws(()=>ask('duplicate','keep'),/待补/);
  assert.doesNotThrow(()=>ask('duplicate','skip'));
  assert.doesNotThrow(()=>ask('reference','keep'));
});

test('a pinned single legacy judgment follows an independent pair through repeated copying',async()=>{
  let w=project();pair(w);
  const display=config(w).relationDisplays[0];
  display.mailuoVisibleSemanticIds=['legacy-relation:'+display.relationId];
  let displayIds=selection;
  for(const seed of ['once','twice']){
    w=applyBranchCopy(w,op({displayIds,seed}));
    const line=config(w).relationDisplays.at(-1);
    assert.deepEqual(line.mailuoVisibleSemanticIds,['legacy-relation:'+w.relations.at(-1).id]);
    assert.equal(line.relationId,w.relations.at(-1).id);
    displayIds=displayIds.map(id=>copiedDisplayId(seed,id));
    await valid(w);
  }
});
