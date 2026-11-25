import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import * as C from '../../dist/workspace-commands/src/index.js';
import {previewNodeDisplayDeletion} from '../../dist/workspace-commands/src/node-display-deletion.js';

const short=JSON.parse(await readFile(new URL('../fixtures/record-fusion-short-id-v3.json',import.meta.url),'utf8'));
const independent=JSON.parse(await readFile(new URL('../fixtures/record-fusion-separation-v3.json',import.meta.url),'utf8'));
const copy=value=>structuredClone(value),evidence=process.env.MAILUO_FUSION_DELETE_EVIDENCE;
async function save(name,value){if(evidence){await mkdir(evidence,{recursive:true});await writeFile(`${evidence}/${name}`,JSON.stringify(value,null,2));}}
async function act(api,session,id,action){const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;}
function replaceIds(value,removed){
  if(typeof value==='string')return value==='x'?'keeper':value==='y'?removed:value;
  if(Array.isArray(value))return value.map(v=>replaceIds(v,removed));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,replaceIds(v,removed)]));
  return value;
}
function renamed(id){const w=replaceIds(short,id);w.mailuoRecordSeparation.pairs=w.mailuoRecordSeparation.pairs.map(p=>p.sort());return w;}
const fusion={type:'record.fuse',viewId:'v:one',displayIds:['n:x','n:y'],keepRecordId:'keeper',keepDisplayId:'n:x',
  positionFromDisplayId:'n:y',styleFromDisplayId:'n:y',fields:{name:'星月'},branchChoices:[]};
function simple(){const w=copy(independent);w.relations=[];w.citations=[];for(const v of w.views){v.authoredDisplay.relationDisplays=[];delete v.authoredStyles;}return w;}
function expectedDeletion(initial,ids){
  const expected=copy(initial),removed=new Set(ids);expected.records=expected.records.filter(r=>!removed.has(r.id));
  for(const v of expected.views)v.authoredDisplay.nodeDisplays=v.authoredDisplay.nodeDisplays.filter(n=>!removed.has(n.entityId));
  expected.mailuoRecordSeparation.pairs=expected.mailuoRecordSeparation.pairs.filter(pair=>!pair.some(id=>removed.has(id)));
  return expected;
}
async function checkHistory(input,op,expected,label){
  const api=C.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession(label,input);
  const baseline=JSON.parse(api.serializeWorkspaceSession(session));
  const req={workspaceId:label,expectedRevision:session.revision,requestId:'delete',action:{kind:'edit',operations:[op]}};
  const plan=await api.prepareHistoryAction(session,req);assert.deepEqual(JSON.parse(api.serializeWorkspaceSession(session)),baseline);
  session=(await api.commitHistoryAction(session,plan)).session;assert.deepEqual(session.workspace,expected);
  const after=JSON.parse(api.serializeWorkspaceSession(session));assert.equal(after.state.past.length,1);assert.deepEqual(after.state.future,[]);
  session=await act(api,session,'undo',{kind:'undo'});assert.deepEqual(session.workspace,input);
  const undo=JSON.parse(api.serializeWorkspaceSession(session));assert.deepEqual(undo.state.future,after.state.past);assert.deepEqual(undo.state.past,[]);
  session=await act(api,session,'redo',{kind:'redo'});assert.deepEqual(session.workspace,expected);
  const redo=JSON.parse(api.serializeWorkspaceSession(session));assert.deepEqual(redo.state.past,after.state.past);assert.deepEqual(redo.state.future,[]);
  await save(`${label}-after.json`,after);await save(`${label}-undo.json`,undo);await save(`${label}-redo.json`,redo);
}

test('known structural keys do not become references in fusion or linked node deletion',async()=>{
  for(const id of ['x','y','id','fields','roles','position','nodeDisplays','layerId','participantId','format','version','records','views','sourceId',
    'formatVersion','schema','recordTypes','relationTypes','schemaVersion','typeId','revision','name','label','node','edge','style','displays','relationId','branches',
    'nodeDisplayId','visible','layers','title','pages','pageId','locator','target','kind','status','history','originalLocator','range','start','end','excerpt',
    'mailuoRecordSeparation','pairs','mailuoEditorPreferences','schemaDropReminderDisabled','mailuoFieldSources','fieldId','sourceIds','mailuoRecordFusionAliases','aliases','from','to','source','display','typeLabel','viewName','layerName','l:one','l:two','person','letter','sender','reader','v:one','s:one','n:y','d:letter','s:common']){
    const input=renamed(id);input.views[0].authoredStyles.node.defaults={labels:{detail:{fields:[{fieldId:'name',fallback:'x'}]}}};
    input.mailuoEditorPreferences={format:'mailuo-editor-preferences',version:1,schemaDropReminderDisabled:true};
    const before=copy(input),plan=await C.previewRecordFusion(input,fusion);
    assert.equal(plan.canCommit,true,`${id}: ${JSON.stringify(plan.blockers)}`);assert.deepEqual(input,before);
    assert.equal(plan.candidate.records.some(r=>r.id===id),false);
    const deletion=await C.previewNodeDeletionV3(input,{type:'record.delete-linked',id,expectedRevision:0});
    assert.equal(deletion.canCommit,true,`${id}: ${JSON.stringify(deletion.blockers)}`);assert.deepEqual(input,before);
    if(['x','y','id','fields'].includes(id)){
      await checkHistory(input,{...fusion,expectedPreviewSha256:plan.previewSha256},plan.candidate,`fusion-${id}`);
      const staged=await C.stageNodeDeletionV3(input,deletion);
      await checkHistory(input,{type:'record.delete-linked',id,expectedRevision:0},staged.workspace,`node-${id}`);
    }
    if(id==='y')await save('short-id-fusion-preview.json',C.publicRecordFusionPreview(plan));
  }
});

test('known keys do not block relation, relation-display or node-display deletion',async()=>{
  for(const id of ['x','y','id','fields','roles','position','sourceId','format']){
    const w=copy(independent);for(const v of w.views)delete v.authoredStyles;
    w.relations[0].id=id;for(const v of w.views)for(const d of v.authoredDisplay.relationDisplays)if(d.relationId==='rel:letter')d.relationId=id;
    const relation=await C.previewRelationDeletion(w,{type:'relation.delete-with-displays',id,expectedRelationRevision:0});
    assert.equal(relation.canCommit,true,`relation ${id}: ${JSON.stringify(relation.blockers)}`);
    if(id==='y')await checkHistory(w,{type:'relation.delete-with-displays',id,expectedRelationRevision:0,expectedPreviewSha256:relation.previewSha256},relation.candidate,'relation-y');
    const w2=copy(independent);for(const v of w2.views)delete v.authoredStyles;
    const view=w2.views[0],node=view.authoredDisplay.nodeDisplays.find(n=>n.id==='n:y');node.id=id;
    for(const d of view.authoredDisplay.relationDisplays)for(const b of d.branches)if(b.nodeDisplayId==='n:y')b.nodeDisplayId=id;
    const display=await previewNodeDisplayDeletion(w2,{viewId:view.id,displayIds:[id]});
    const result=await C.prepareVersionedWorkspaceBatch(w2,display.operations);assert.equal(result.workspace.views[0].authoredDisplay.nodeDisplays.some(n=>n.id===id),false);
    if(id==='position')await checkHistory(w2,display.operations[0],result.workspace,'display-position');
    const w3=copy(independent);for(const v of w3.views)delete v.authoredStyles;
    w3.views[0].authoredDisplay.relationDisplays[0].id=id;
    const local=await C.previewRelationDeletion(w3,{type:'relation.display.remove',viewId:'v:one',displayId:id,expectedRelationRevision:0});
    assert.equal(local.canCommit,true,`relation display ${id}: ${JSON.stringify(local.blockers)}`);
    if(id==='id')await checkHistory(w3,{type:'relation.display.remove',viewId:'v:one',displayId:id,expectedRelationRevision:0,expectedPreviewSha256:local.previewSha256},local.candidate,'relation-display-id');
  }
});

test('unknown keys and values still protect record, relation and display identities',async()=>{
  const input=renamed('y');input.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='n:z').position.extra={y:'opaque'};
  const plan=await C.previewRecordFusion(input,fusion);assert.equal(plan.canCommit,false);
  assert.ok(plan.blockers.some(b=>b.kind==='opaque-reference'&&b.resource.endsWith('.position.extra.y')));
  const recordExtension=renamed('roles');recordExtension.records.find(r=>r.id==='w').roles={note:'opaque'};
  const recordPlan=await C.previewRecordFusion(recordExtension,fusion);assert.equal(recordPlan.canCommit,false);
  assert.ok(recordPlan.blockers.some(b=>b.kind==='opaque-reference'&&b.resource.endsWith('.roles')));
  const unknownNodeStyle=renamed('line');unknownNodeStyle.views[0].authoredStyles.node.displays.find(x=>x.nodeDisplayId==='n:w').style.line='opaque';
  const stylePlan=await C.previewRecordFusion(unknownNodeStyle,fusion);assert.equal(stylePlan.canCommit,false);
  assert.ok(stylePlan.blockers.some(b=>b.kind==='opaque-reference'&&b.resource.endsWith('.style.line')));
  const invalidField=renamed('y');invalidField.records.find(r=>r.id==='w').mailuoFieldSources={format:'mailuo-field-sources',version:1,fields:[{fieldId:'y',sourceIds:[]}]};
  const fieldPlan=await C.previewRecordFusion(invalidField,fusion);assert.equal(fieldPlan.canCommit,false);
  assert.ok(fieldPlan.blockers.some(b=>b.kind==='opaque-reference'&&b.resource.endsWith('.fieldId')));
  const spoof=renamed('id');spoof.views[0]['authoredDisplay/nodeDisplays/0/id']='id';
  const spoofPlan=await C.previewRecordFusion(spoof,fusion);assert.equal(spoofPlan.canCommit,false);
  assert.ok(spoofPlan.blockers.some(b=>b.kind==='opaque-reference'&&b.resource.includes('authoredDisplay/nodeDisplays/0/id')));
  const declaredSlash=renamed('a/b');declaredSlash.schema.recordTypes[0].fields.push({id:'note',dataType:'string'});
  declaredSlash.records.find(r=>r.id==='w').fields.note='a/b';
  const slashPlan=await C.previewRecordFusion(declaredSlash,fusion);assert.equal(slashPlan.canCommit,true,JSON.stringify(slashPlan.blockers));
  assert.equal(slashPlan.candidate.records.find(r=>r.id==='w').fields.note,'a/b');
  const n=renamed('y');n.extra={target:'y'};const node=await C.previewNodeDeletionV3(n,{type:'record.delete-linked',id:'y',expectedRevision:0});
  assert.equal(node.canCommit,false);assert.ok(node.blockers.some(b=>b.kind==='opaque-resource'&&b.resource==='workspace.extra.target'));
  const r=copy(independent);for(const v of r.views)delete v.authoredStyles;r.relations[0].id='roles';
  for(const v of r.views)for(const d of v.authoredDisplay.relationDisplays)if(d.relationId==='rel:letter')d.relationId='roles';
  r.extra={roles:'opaque'};const relation=await C.previewRelationDeletion(r,{type:'relation.delete-with-displays',id:'roles',expectedRelationRevision:0});
  assert.equal(relation.canCommit,false);assert.ok(relation.blockers.some(b=>b.kind==='opaque-reference'&&b.resource==='workspace.extra.roles'));
  const d=copy(independent);for(const v of d.views)delete v.authoredStyles;const v=d.views[0];
  v.authoredDisplay.nodeDisplays.find(n=>n.id==='n:y').id='position';for(const rel of v.authoredDisplay.relationDisplays)for(const b of rel.branches)if(b.nodeDisplayId==='n:y')b.nodeDisplayId='position';
  d.extra={target:'position'};await assert.rejects(previewNodeDisplayDeletion(d,{viewId:v.id,displayIds:['position']}),/扩展数据/);
});

test('known context and organization keys are not references, but their actual record references still block',async()=>{
  const input=renamed('id');input.contexts=[{format:'mailuo-research-context',formatVersion:'0.1',context:{id:'ctx',typeId:'topic',label:'专题',
    focusRecordIds:[],macroAnchorIds:[],status:'draft',author:'作者',version:1,createdAt:'2026-01-01',updatedAt:'2026-01-01',revisionHistory:[]},
    sections:[],memberships:[],claims:[],anchors:[],paths:[],views:[]}];
  input.organization={version:1,lineages:[{id:'lineage',label:'线索',skeletonIds:['w'],steps:[]}]};
  const safe=await C.previewRecordFusion(input,fusion);assert.equal(safe.canCommit,true,JSON.stringify(safe.blockers));
  assert.deepEqual(safe.candidate.contexts,input.contexts);assert.deepEqual(safe.candidate.organization,input.organization);
  const referenced=copy(input);referenced.contexts[0].context.focusRecordIds=['id'];
  const needsTime=await C.previewRecordFusion(referenced,fusion);assert.equal(needsTime.canCommit,false);
  assert.ok(needsTime.blockers.some(b=>b.kind==='context-timestamp'));
  const changed=await C.previewRecordFusion(referenced,{...fusion,contextTimestamp:'2026-11-25T09:00:00Z'});
  assert.equal(changed.canCommit,true,JSON.stringify(changed.blockers));assert.deepEqual(changed.candidate.contexts[0].context.focusRecordIds,['keeper']);
  const linked=await C.previewNodeDeletionV3(referenced,{type:'record.delete-linked',id:'id',expectedRevision:0});
  assert.equal(linked.canCommit,false);assert.ok(linked.blockers.some(b=>b.kind==='resource-reference'));
  const organized=copy(input);organized.organization.lineages[0].skeletonIds=['id'];
  const orgPlan=await C.previewRecordFusion(organized,fusion);assert.equal(orgPlan.canCommit,false);
  assert.ok(orgPlan.blockers.some(b=>b.kind==='organization-reference'));
});

test('single and batch linked deletions remove only affected separation decisions atomically',async()=>{
  const input=simple(),before=copy(input),one={type:'record.delete-linked',id:'person:x',expectedRevision:0};
  const preview=await C.previewNodeDeletionV3(input,one);assert.equal(preview.canCommit,true,JSON.stringify(preview.blockers));
  assert.deepEqual(preview.separationPairs,[['person:x','person:y'],['person:w','person:x']]);assert.deepEqual(input,before);
  const staged=await C.stageNodeDeletionV3(input,preview),change=staged.changes.find(c=>c.kind==='record-separation');
  assert.deepEqual(change.before.value,input.mailuoRecordSeparation);assert.deepEqual(change.after.value,expectedDeletion(input,['person:x']).mailuoRecordSeparation);
  await checkHistory(input,one,expectedDeletion(input,['person:x']),'single');
  const batch={type:'record.delete-linked.batch',items:[{id:'person:x',expectedRevision:0},{id:'person:y',expectedRevision:0}]};
  const batchPreview=await C.previewNodeDeletionBatchV3(input,batch);assert.equal(batchPreview.canCommit,true,JSON.stringify(batchPreview.blockedDeletions));
  const batchStage=await C.stageNodeDeletionBatchV3(input,batchPreview),batchChange=batchStage.changes.find(c=>c.kind==='record-separation');
  assert.deepEqual(batchChange.before.value,input.mailuoRecordSeparation);assert.deepEqual(batchChange.after.value,expectedDeletion(input,['person:x','person:y']).mailuoRecordSeparation);
  await save('batch-preview.json',batchPreview);await checkHistory(input,batch,expectedDeletion(input,['person:x','person:y']),'batch');
  const ordinary=copy(input);delete ordinary.mailuoRecordSeparation;
  assert.equal((await C.previewNodeDeletionV3(ordinary,one)).canCommit,true);
  const ordinaryExpected=expectedDeletion(input,['person:x']);delete ordinaryExpected.mailuoRecordSeparation;
  await checkHistory(ordinary,one,ordinaryExpected,'no-separation');
  const withEvidence=copy(input);withEvidence.citations=copy(independent.citations);
  const evidenceExpected=expectedDeletion(withEvidence,['person:x']);
  await checkHistory(withEvidence,one,evidenceExpected,'unrelated-citation');
});

test('direct record delete follows the same separation rule without bypassing guards',async()=>{
  const input=simple();input.views=[];
  const op={type:'record.delete',id:'person:x',expectedRevision:0},expected=copy(input);
  expected.records=expected.records.filter(r=>r.id!=='person:x');expected.mailuoRecordSeparation.pairs=expected.mailuoRecordSeparation.pairs.filter(p=>!p.includes('person:x'));
  await checkHistory(input,op,expected,'direct');
  const opaque=copy(input);opaque.extra={ref:'person:x'};await assert.rejects(C.prepareVersionedWorkspaceBatch(opaque,[op]),/扩展仍引用/);
  const citation=copy(input);citation.citations=[{...independent.citations[0],target:{kind:'record',id:'person:x'}}];
  await assert.rejects(C.prepareVersionedWorkspaceBatch(citation,[op]),/引文/);
  const shortInput=renamed('y');shortInput.views=[];shortInput.relations=[];shortInput.citations=[];
  const shortExpected=copy(shortInput);shortExpected.records=shortExpected.records.filter(r=>r.id!=='y');
  shortExpected.mailuoRecordSeparation.pairs=shortExpected.mailuoRecordSeparation.pairs.filter(p=>!p.includes('y'));
  await checkHistory(shortInput,{type:'record.delete',id:'y',expectedRevision:0},shortExpected,'direct-short-y');
});

test('malformed separation and stale deletion remain blocked without changing history',async()=>{
  const input=simple(),invalid=copy(input);invalid.mailuoRecordSeparation.vendor={unsafe:true};
  const one={type:'record.delete-linked',id:'person:x',expectedRevision:0};
  const bad=await C.previewNodeDeletionV3(invalid,one);assert.equal(bad.canCommit,false);assert.ok(bad.blockers.some(b=>b.kind==='resource-reference'));
  await assert.rejects(C.prepareVersionedWorkspaceBatch(invalid,[{type:'record.delete',id:'person:x',expectedRevision:0}]));
  const missing=copy(input);missing.mailuoRecordSeparation.pairs.push(['missing','person:x']);
  assert.equal((await C.previewNodeDeletionV3(missing,one)).canCommit,false);
  const beforePlan=await C.previewNodeDeletionV3(input,one),changed=copy(input);changed.records.find(r=>r.id==='person:w').fields.name='变化';
  await assert.rejects(C.stageNodeDeletionV3(changed,beforePlan),/changed since deletion preview/);
  const store=C.createInMemoryWorkspaceHistoryStore(),api=C.createWorkspaceHistoryApi(store);
  const first=await api.startWorkspaceSession('race',input),second=await api.loadWorkspaceSession('race');
  const req={workspaceId:'race',expectedRevision:first.revision,requestId:'delete',action:{kind:'edit',operations:[one]}};
  const pending=await api.prepareHistoryAction(first,req);
  const record=input.records.find(r=>r.id==='person:w'),other=await act(api,second,'edit',{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,value:{...record,fields:{...record.fields,name:'修改'}}}]});
  await assert.rejects(api.commitHistoryAction(first,pending));const current=await api.loadWorkspaceSession('race');assert.deepEqual(current.workspace,other.workspace);
  assert.deepEqual(current.workspace.mailuoRecordSeparation,input.mailuoRecordSeparation);
  await save('stale-history.json',JSON.parse(api.serializeWorkspaceSession(current)));
});

test('a later blocked item does not publish an earlier deletion or separation cleanup',async()=>{
  const input=simple();input.extra={target:'person:y'};
  const op={type:'record.delete-linked.batch',items:[{id:'person:x',expectedRevision:0},{id:'person:y',expectedRevision:0}]};
  const preview=await C.previewNodeDeletionBatchV3(input,op);assert.equal(preview.canCommit,false);
  assert.deepEqual(preview.deletions.map(item=>item.recordId),['person:x']);
  assert.ok(preview.blockedDeletions.some(item=>item.recordId==='person:y'&&item.blockers.some(b=>b.kind==='opaque-resource')));
  const result=await C.prepareVersionedWorkspaceBatch(input,[op],{preview:true});assert.equal(result.blocked,true);assert.deepEqual(result.workspace,input);
  const api=C.createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('blocked-batch',input),before=api.serializeWorkspaceSession(session);
  await assert.rejects(api.prepareHistoryAction(session,{workspaceId:'blocked-batch',expectedRevision:session.revision,requestId:'batch',action:{kind:'edit',operations:[op]}}));
  assert.equal(api.serializeWorkspaceSession(await api.loadWorkspaceSession('blocked-batch')),before);
  await save('blocked-batch-preview.json',preview);
});
