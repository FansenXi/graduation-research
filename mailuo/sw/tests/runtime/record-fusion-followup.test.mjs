import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import * as cmd from '../../dist/workspace-commands/src/index.js';

const input=JSON.parse(await readFile(new URL('../fixtures/record-fusion-independent-v3.json',import.meta.url),'utf8'));
const copy=value=>structuredClone(value),evidence=process.env.MAILUO_FUSION_FOLLOWUP_EVIDENCE;
const operation={type:'record.fuse',viewId:'view:one',displayIds:['da','db'],keepRecordId:'a',keepDisplayId:'da',
  positionFromDisplayId:'db',styleFromDisplayId:'db',fields:{name:'甲乙',note:'乙备注'},
  branchChoices:[{viewId:'view:one',displayId:'disp:group',role:'member',keepBranchId:'group:b'}]};
async function save(name,value){if(evidence){await mkdir(evidence,{recursive:true});await writeFile(`${evidence}/${name}`,JSON.stringify(value,null,2));}}
async function apply(api,session,requestId,action){const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId,action};return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;}
async function historyCheck(initial,plan,label){
  const api=cmd.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession(label,initial);
  const op={...plan.operation,expectedPreviewSha256:plan.previewSha256};
  session=await apply(api,session,'fuse',{kind:'edit',operations:[op]});assert.deepEqual(session.workspace,plan.candidate);
  const after=JSON.parse(api.serializeWorkspaceSession(session));assert.equal(after.state.past.length,1);assert.deepEqual(after.state.future,[]);
  session=await apply(api,session,'undo',{kind:'undo'});assert.deepEqual(session.workspace,initial);
  const undone=JSON.parse(api.serializeWorkspaceSession(session));assert.deepEqual(undone.state.past,[]);assert.deepEqual(undone.state.future,after.state.past);
  session=await apply(api,session,'redo',{kind:'redo'});assert.deepEqual(session.workspace,plan.candidate);
  const redone=JSON.parse(api.serializeWorkspaceSession(session));assert.deepEqual(redone.state.past,after.state.past);assert.deepEqual(redone.state.future,[]);
  await save(`${label}-after.json`,after);await save(`${label}-undo.json`,undone);await save(`${label}-redo.json`,redone);
}

test('default keeps both field sources; preview shows original values and explicit removals',async()=>{
  const before=copy(input),plan=await cmd.previewRecordFusion(input,operation);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.deepEqual(input,before);
  const name=plan.fieldImpacts.find(i=>i.fieldId==='name');assert.deepEqual(name.original,[
    {recordId:'a',value:{present:true,value:'甲'},sourceIds:['src:red']},{recordId:'b',value:{present:true,value:'乙'},sourceIds:['src:blue']}]);
  assert.deepEqual(name.finalValue,{present:true,value:'甲乙'});
  assert.deepEqual(name.retainedSources.map(s=>[s.sourceId,s.recordIds,s.source.title]),[['src:red',['a'],'红来源'],['src:blue',['b'],'蓝来源']]);
  assert.deepEqual(name.removedSources,[]);
  assert.deepEqual(plan.candidate.records.find(r=>r.id==='a').mailuoFieldSources.fields,[{fieldId:'name',sourceIds:['src:red','src:blue']}]);
  assert.deepEqual(plan.candidate.sources,input.sources);assert.deepEqual(plan.candidate.sourceVersions,input.sourceVersions);
  const unchanged=await cmd.previewRecordFusion(input,{...operation,fieldSourceRemovals:{name:[]}});assert.deepEqual(unchanged.candidate,plan.candidate);
  const removed=await cmd.previewRecordFusion(input,{...operation,fieldSourceRemovals:{name:['src:blue']}});
  assert.equal(removed.canCommit,true,JSON.stringify(removed.blockers));const impact=removed.fieldImpacts.find(i=>i.fieldId==='name');
  assert.deepEqual(impact.removedSources.map(s=>[s.sourceId,s.recordIds,s.source.title]),[['src:blue',['b'],'蓝来源']]);
  assert.deepEqual(impact.retainedSources.map(s=>s.sourceId),['src:red']);
  assert.deepEqual(removed.candidate.sources,input.sources);assert.deepEqual(removed.candidate.sourceVersions,input.sourceVersions);
  assert.deepEqual(removed.candidate.citations,input.citations.map(c=>c.target.kind==='record'&&c.target.id==='b'?{...c,target:{...c.target,id:'a'}}:c));
  const removeAll=await cmd.previewRecordFusion(input,{...operation,fieldSourceRemovals:{name:['src:red','src:blue']}});
  assert.equal(removeAll.canCommit,true,JSON.stringify(removeAll.blockers));
  assert.deepEqual(removeAll.fieldImpacts.find(i=>i.fieldId==='name').removedSources.map(s=>s.sourceId),['src:red','src:blue']);
  assert.deepEqual(removeAll.candidate.records.find(r=>r.id==='a').mailuoFieldSources.fields,[]);
  assert.deepEqual(removeAll.candidate.sources,input.sources);await historyCheck(input,removeAll,'source-remove-all');
  await save('source-default-preview.json',cmd.publicRecordFusionPreview(plan));await save('source-removal-preview.json',cmd.publicRecordFusionPreview(removed));
  await historyCheck(input,removed,'source-removal');
  const invalid=await cmd.previewRecordFusion(input,{...operation,fieldSourceRemovals:{name:['missing']}});
  assert.ok(invalid.blockers.some(b=>b.kind==='field-sources'));const result=await cmd.prepareVersionedWorkspaceBatch(input,[invalid.operation],{preview:true});
  assert.equal(result.blocked,true);assert.deepEqual(result.workspace,input);
  await assert.rejects(cmd.previewRecordFusion(input,{...operation,fieldSources:{name:[]}}),/invalid record fusion operation/);
});

test('same field value sources deduplicate while retaining each original origin',async()=>{
  const initial=copy(input);initial.records.find(r=>r.id==='b').fields.name='甲';
  initial.records.find(r=>r.id==='b').mailuoFieldSources.fields[0].sourceIds=['src:blue','src:red'];
  const plan=await cmd.previewRecordFusion(initial,{...operation,fields:{name:'甲',note:'乙备注'}});assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const impact=plan.fieldImpacts.find(i=>i.fieldId==='name');assert.deepEqual(impact.retainedSources.map(s=>s.sourceId),['src:red','src:blue']);
  assert.deepEqual(impact.retainedSources.find(s=>s.sourceId==='src:red').recordIds,['a','b']);
  assert.deepEqual(plan.candidate.records.find(r=>r.id==='a').mailuoFieldSources.fields,[{fieldId:'name',sourceIds:['src:red','src:blue']}]);
  const removal=await cmd.previewRecordFusion(initial,{...operation,fields:{name:'甲',note:'乙备注'},fieldSourceRemovals:{name:['src:red']}});
  assert.equal(removal.canCommit,true,JSON.stringify(removal.blockers));
  assert.deepEqual(removal.fieldImpacts.find(i=>i.fieldId==='name').removedSources[0].recordIds,['a','b']);
  assert.deepEqual(removal.candidate.records.find(r=>r.id==='a').mailuoFieldSources.fields,[{fieldId:'name',sourceIds:['src:blue']}]);
  await historyCheck(initial,plan,'source-dedup');
});

test('separation decisions follow the fused identity and undo as one edit',async()=>{
  const initial=copy(input);initial.mailuoRecordSeparation={format:'mailuo-record-separation',version:1,
    pairs:[['a','b'],['a','d'],['b','d'],['b','c'],['c','d']]};
  const plan=await cmd.previewRecordFusion(initial,operation);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.candidate.mailuoRecordSeparation.pairs,[['a','d'],['a','c'],['c','d']]);
  assert.deepEqual(plan.separationImpact.effects.map(x=>x.action),['remove-fused-pair','deduplicate','inherit']);
  assert.deepEqual(plan.separationImpact.before,initial.mailuoRecordSeparation.pairs);
  assert.deepEqual(plan.separationImpact.after,plan.candidate.mailuoRecordSeparation.pairs);
  assert.deepEqual(plan.candidate.sources,input.sources);await save('separation-preview.json',cmd.publicRecordFusionPreview(plan));
  await historyCheck(initial,plan,'separation-inherit');
  const invalid=copy(initial);invalid.mailuoRecordSeparation.vendor={unknown:true};
  const bad=await cmd.previewRecordFusion(invalid,operation);assert.ok(bad.blockers.some(b=>b.kind==='separation'));assert.equal(bad.canCommit,false);
  const preview=await cmd.prepareVersionedWorkspaceBatch(invalid,[operation],{preview:true});assert.deepEqual(preview.workspace,invalid);
});

test('unknown styles on unrelated nodes and layers survive; affected unknown styles block locally',async()=>{
  const ordinary=await cmd.previewRecordFusion(input,operation);assert.equal(ordinary.canCommit,true,JSON.stringify(ordinary.blockers));
  const initial=copy(input),style=initial.views[0].authoredStyles;
  style.node.displays.push({nodeDisplayId:'dd',style:{fill:'#abcdef',vendor:{label:'unrelated'}}});
  style.node.layers=[{layerId:'layer:one',style:{fill:'#123456',vendor:{label:'unrelated layer'}}}];
  const plan=await cmd.previewRecordFusion(initial,operation);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.candidate.views[0].authoredStyles.node.displays.find(x=>x.nodeDisplayId==='dd'),style.node.displays.at(-1));
  assert.deepEqual(plan.candidate.views[0].authoredStyles.node.layers,style.node.layers);
  const stripped=copy(plan.candidate);stripped.views[0].authoredStyles.node.displays=stripped.views[0].authoredStyles.node.displays.filter(x=>x.nodeDisplayId!=='dd');
  delete stripped.views[0].authoredStyles.node.layers;assert.deepEqual(stripped,ordinary.candidate);
  await save('unrelated-style-preview.json',cmd.publicRecordFusionPreview(plan));await historyCheck(initial,plan,'unrelated-style');
  const target=copy(input);target.views[0].authoredStyles.node.displays.find(x=>x.nodeDisplayId==='db').style.vendor={note:'cannot drop'};
  const blocked=await cmd.previewRecordFusion(target,operation);assert.ok(blocked.blockers.some(b=>b.kind==='view-style'&&b.resource==='view:one/db'));
  assert.equal(blocked.blockers.some(b=>b.kind==='branch-choice'||b.kind==='opaque-reference'),false);
  const result=await cmd.prepareVersionedWorkspaceBatch(target,[operation],{preview:true});assert.equal(result.blocked,true);assert.deepEqual(result.workspace,target);
  const branch=copy(input);branch.views[0].authoredStyles.edge.displays.find(d=>d.displayId==='disp:group').branches.find(b=>b.branchId==='group:a').style.vendor={note:'cannot discard'};
  const branchBlocked=await cmd.previewRecordFusion(branch,operation);assert.ok(branchBlocked.blockers.some(b=>b.kind==='view-style'&&b.resource==='view:one/disp:group/group:a'));
  assert.equal(branchBlocked.blockers.some(b=>b.kind==='branch-choice'||b.kind==='opaque-reference'),false);
  const branchResult=await cmd.prepareVersionedWorkspaceBatch(branch,[operation],{preview:true});assert.equal(branchResult.blocked,true);assert.deepEqual(branchResult.workspace,branch);
  const linked=copy(input);linked.views[0].authoredStyles.node.displays.push({nodeDisplayId:'dd',style:{vendor:{target:'db'}}});
  const ref=await cmd.previewRecordFusion(linked,operation);assert.ok(ref.blockers.some(b=>b.kind==='opaque-reference'));
  const ordinaryText=copy(input);ordinaryText.records.find(r=>r.id==='d').fields.note='b';ordinaryText.extra={comment:'unrelated'};
  const textPlan=await cmd.previewRecordFusion(ordinaryText,operation);assert.equal(textPlan.canCommit,true,JSON.stringify(textPlan.blockers));
  assert.equal(textPlan.candidate.records.find(r=>r.id==='d').fields.note,'b');assert.deepEqual(textPlan.candidate.extra,ordinaryText.extra);
  await save('affected-style-blocked.json',cmd.publicRecordFusionPreview(blocked));await save('unknown-target-blocked.json',cmd.publicRecordFusionPreview(ref));
});

test('a stale preview cannot commit source or separation changes',async()=>{
  const initial=copy(input);initial.mailuoRecordSeparation={format:'mailuo-record-separation',version:1,pairs:[['b','d']]};
  const plan=await cmd.previewRecordFusion(initial,{...operation,fieldSourceRemovals:{name:['src:blue']}});assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const changed=copy(initial);changed.records.find(r=>r.id==='d').fields.name='变更';
  const stale=await cmd.prepareVersionedWorkspaceBatch(changed,[{...plan.operation,expectedPreviewSha256:plan.previewSha256}],{preview:true});
  assert.equal(stale.blocked,true);assert.deepEqual(stale.workspace,changed);
  await assert.rejects(cmd.prepareVersionedWorkspaceBatch(changed,[{...plan.operation,expectedPreviewSha256:plan.previewSha256}]));
  assert.deepEqual(changed.mailuoRecordSeparation.pairs,[['b','d']]);assert.deepEqual(changed.sources,initial.sources);
  const store=cmd.createInMemoryWorkspaceHistoryStore(),api=cmd.createWorkspaceHistoryApi(store);
  const first=await api.startWorkspaceSession('followup-race',initial),second=await api.loadWorkspaceSession('followup-race');
  const request={workspaceId:'followup-race',expectedRevision:first.revision,requestId:'fuse',action:{kind:'edit',operations:[{...plan.operation,expectedPreviewSha256:plan.previewSha256}]}};
  const pending=await api.prepareHistoryAction(first,request);
  const other=await apply(api,second,'other',{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,
    value:{...initial.records.find(r=>r.id==='d'),fields:{name:'变更'}}}]});
  await assert.rejects(api.commitHistoryAction(first,pending));const current=await api.loadWorkspaceSession('followup-race');
  assert.deepEqual(current.workspace,other.workspace);assert.deepEqual(current.workspace.mailuoRecordSeparation.pairs,[['b','d']]);
  assert.deepEqual(current.workspace.records.find(r=>r.id==='b').mailuoFieldSources,initial.records.find(r=>r.id==='b').mailuoFieldSources);
  await save('stale-history.json',JSON.parse(api.serializeWorkspaceSession(current)));
});
