import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3,decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {encodeProject,decodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';

const evidence=process.env.MAILUO_FUSION_EVIDENCE;
const copy=value=>structuredClone(value);
const original=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
async function fixture(){
  const raw=copy(original);raw.formatVersion='0.5.2';raw.exchange={format:'mailuo-exchange',version:1};
  raw.schema.recordTypes[0].fields.push({id:'note',dataType:'text'},{id:'mentor',dataType:'record-reference'});
  raw.schema.relationTypes[0].fields.push({id:'witness',dataType:'record-reference'});
  raw.schema.relationTypes.push({id:'fixture.team',version:1,roles:{member:{min:1,max:3}},fields:[]});
  raw.records[0].fields.note='甲的说明';raw.records[1].fields.note='乙的说明';
  raw.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙',mentor:'person:b'}});
  raw.relations[0].fields.witness='person:b';
  raw.relations.push({id:'relation:extra',typeId:'fixture.correspondence',schemaVersion:1,roles:{sender:['person:a'],recipient:['person:c'],author:['person:a']},fields:{alias:'另一关系'}});
  raw.relations.push({id:'relation:team',typeId:'fixture.team',schemaVersion:1,roles:{member:['person:a','person:b']},fields:{}});
  raw.sources.push({id:'source:other',title:'另一来源'});
  raw.sourceVersions=[{sourceId:'source:letter',versionId:'version:one',pages:[{pageId:'p1',text:'通信依据'}]},
    {sourceId:'source:letter',versionId:'version:two',pages:[{pageId:'p2',text:'有关通信依据'}]}];
  raw.citations=[{id:'citation:node',target:{kind:'record',id:'person:b'},locator:{sourceId:'source:letter',versionId:'version:two',pageId:'p2',range:{start:2,end:4},excerpt:'通信'},
    originalLocator:{sourceId:'source:letter',versionId:'version:one',pageId:'p1',range:{start:0,end:2},excerpt:'通信'},
    history:[{sourceId:'source:letter',versionId:'version:one',pageId:'p1',range:{start:0,end:2},excerpt:'通信'}],status:'verified'},
    {id:'citation:rel',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'version:one',pageId:'p1',range:{start:0,end:2},excerpt:'通信'},status:'unverified'}];
  raw.views[0].positions={};delete raw.views[0].authoredDisplay.extension;
  raw.views[0].authoredDisplay.relationDisplays.push({id:'display:team',relationId:'relation:team',layerId:'layer:letters',branches:[
    {id:'team:a',role:'member',participantId:'person:a',nodeDisplayId:'node:a:letters'},
    {id:'team:b',role:'member',participantId:'person:b',nodeDisplayId:'node:b:letters'}]});
  raw.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[
    {nodeDisplayId:'node:a:letters',style:{fill:'#111111'}},{nodeDisplayId:'node:b:letters',style:{fill:'#222222'}},
    {nodeDisplayId:'node:b:people',style:{shape:'diamond'}}]},edge:{displays:[{displayId:'display:team',branches:[
      {branchId:'team:a',style:{color:'#111111'}},{branchId:'team:b',style:{color:'#222222'}}]}]}};
  raw.views[1]={id:'view:second',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
    layers:[{id:'layer:second',name:'第二视图',visible:true}],nodeDisplays:[{id:'node:b:second',entityId:'person:b',layerId:'layer:second',position:{x:31,y:45}}],relationDisplays:[]},
    authoredStyles:{format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:'node:b:second',style:{fill:'#123456'}}]}}};
  const workspace=await migrateWorkspaceV2ToV3(raw);
  workspace.records.find(r=>r.id==='person:a').mailuoFieldSources={format:'mailuo-field-sources',version:1,fields:[{fieldId:'name',sourceIds:['source:letter']}]};
  workspace.records.find(r=>r.id==='person:b').mailuoFieldSources={format:'mailuo-field-sources',version:1,fields:[{fieldId:'name',sourceIds:['source:other','source:letter']}]};
  await decodeWorkspaceV3(JSON.stringify(workspace));return workspace;
}
const operation={type:'record.fuse',viewId:'view:layers',displayIds:['node:a:letters','node:b:letters'],keepRecordId:'person:a',
  keepDisplayId:'node:a:letters',positionFromDisplayId:'node:b:letters',styleFromDisplayId:'node:b:letters',
  fields:{name:'合并姓名',note:'乙的说明'},
  branchChoices:[{viewId:'view:layers',displayId:'display:team',role:'member',keepBranchId:'team:b'}]};
async function act(api,session,id,action){const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};const plan=await api.prepareHistoryAction(session,request);return (await api.commitHistoryAction(session,plan)).session;}
async function save(name,value){if(evidence){await mkdir(evidence,{recursive:true});await writeFile(`${evidence}/${name}`,JSON.stringify(value,null,2));}}

test('fusion preview, evidence and all views are one replayable history entry',async()=>{
  const initial=await fixture(),before=copy(initial),op=copy(operation);await save('input.json',initial);
  const data=Buffer.from(JSON.stringify(initial)),attachment=Buffer.from('附件内容'),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
  const manifest={format:'mailuo-project',formatVersion:1,projectId:initial.id,name:'融合合成项目',resources:[
    {kind:'workspace',path:'workspace.json',size:data.length,sha256:sha(data)},
    {kind:'attachment',path:'attachments/evidence.txt',size:attachment.length,sha256:sha(attachment)}]};
  const project=await encodeProject({manifest,resources:new Map([['workspace.json',data],['attachments/evidence.txt',attachment]])});
  const opened=await decodeProject(project);assert.deepEqual(opened.workspace,initial);
  if(evidence)await writeFile(`${evidence}/input.mlproj`,project);
  const preview=await commands.previewRecordFusion(initial,op);await save('preview.json',commands.publicRecordFusionPreview(preview));
  assert.deepEqual(preview.blockers,[]);assert.equal(preview.canCommit,true);assert.deepEqual(initial,before);
  assert.equal(preview.branchConflicts.length,1);assert.equal(preview.relationCounts.find(x=>x.recordId==='person:a').count,3);
  const candidate=preview.candidate;await save('candidate.json',candidate);
  assert.equal(candidate.records.some(r=>r.id==='person:b'),false);
  const a=candidate.records.find(r=>r.id==='person:a');assert.deepEqual(a.fields,{name:'合并姓名',note:'乙的说明'});
  assert.deepEqual(a.mailuoFieldSources.fields,[{fieldId:'name',sourceIds:['source:letter','source:other']}]);
  assert.equal(candidate.records.find(r=>r.id==='person:c').fields.mentor,'person:a');
  assert.equal(candidate.relations.find(r=>r.id==='relation:letter').fields.witness,'person:a');
  assert.deepEqual(candidate.relations.find(r=>r.id==='relation:letter').roles,{sender:['person:a'],recipient:['person:a'],author:['person:a']});
  assert.deepEqual(candidate.relations.find(r=>r.id==='relation:team').roles,{member:['person:a']});
  const view=candidate.views[0];assert.equal(view.authoredDisplay.nodeDisplays.some(n=>n.id==='node:b:letters'),false);
  assert.deepEqual(view.authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').position,{x:110,y:20});
  assert.deepEqual(view.authoredStyles.node.displays.find(n=>n.nodeDisplayId==='node:a:letters').style,{fill:'#222222'});
  assert.deepEqual(view.authoredStyles.node.displays.find(n=>n.nodeDisplayId==='node:b:people').style,{shape:'diamond'});
  assert.equal(view.authoredDisplay.nodeDisplays.find(n=>n.id==='node:b:people').entityId,'person:a');
  assert.deepEqual(view.authoredDisplay.relationDisplays.find(d=>d.id==='display:team').branches.map(b=>b.id),['team:b']);
  assert.deepEqual(view.authoredStyles.edge.displays.find(d=>d.displayId==='display:team').branches,[{branchId:'team:b',style:{color:'#222222'}}]);
  assert.equal(candidate.views[1].authoredDisplay.nodeDisplays[0].entityId,'person:a');
  assert.deepEqual(candidate.views[1].authoredStyles,initial.views[1].authoredStyles);
  assert.deepEqual(candidate.citations[0],{...initial.citations[0],target:{kind:'record',id:'person:a'}});
  assert.deepEqual(candidate.citations[1],initial.citations[1]);assert.deepEqual(candidate.sources,initial.sources);assert.deepEqual(candidate.sourceVersions,initial.sourceVersions);
  const output=await encodeProject(await replaceProjectWorkspace(opened,Buffer.from(JSON.stringify(candidate))));
  const reopened=await decodeProject(output);assert.deepEqual(reopened.workspace,candidate);
  assert.deepEqual(Buffer.from(reopened.resources.get('attachments/evidence.txt')),attachment);
  if(evidence)await writeFile(`${evidence}/output.mlproj`,output);
  const api=commands.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('fusion',initial);
  const committed={...op,expectedPreviewSha256:preview.previewSha256};
  session=await act(api,session,'fuse',{kind:'edit',operations:[committed]});assert.deepEqual(session.workspace,candidate);
  const after=JSON.parse(api.serializeWorkspaceSession(session));await save('history-after.json',after);
  assert.equal(after.state.past.length,1);assert.deepEqual(after.state.future,[]);
  session=await act(api,session,'undo',{kind:'undo'});assert.deepEqual(session.workspace,initial);
  const undone=JSON.parse(api.serializeWorkspaceSession(session));await save('history-undo.json',undone);
  assert.deepEqual(undone.state.past,[]);assert.deepEqual(undone.state.future,after.state.past);
  session=await act(api,session,'redo',{kind:'redo'});assert.deepEqual(session.workspace,candidate);
  const redone=JSON.parse(api.serializeWorkspaceSession(session));await save('history-redo.json',redone);
  assert.deepEqual(redone.state.past,after.state.past);assert.deepEqual(redone.state.future,[]);
  await commands.inspectWorkspaceHistorySession(api.serializeWorkspaceSession(session));
});

test('choices, stale baseline, opaque data and unsupported references fail without mutation',async()=>{
  const input=await fixture(),snapshot=copy(input),missing=copy(operation);missing.branchChoices=[];
  const conflict=await commands.previewRecordFusion(input,missing);assert.equal(conflict.canCommit,false);assert.ok(conflict.blockers.some(b=>b.kind==='branch-choice'));
  const old=await commands.previewRecordFusion(input,operation),changed=copy(input);changed.records[2].fields.name='不同版本';
  const stale=await commands.previewRecordFusion(changed,{...operation,expectedPreviewSha256:old.previewSha256});assert.ok(stale.blockers.some(b=>b.kind==='stale-preview'));
  await assert.rejects(commands.prepareVersionedWorkspaceBatch(changed,[{...operation,expectedPreviewSha256:old.previewSha256}]));
  const opaque=copy(input);opaque.extension={externalTarget:'person:b'};const blocked=await commands.previewRecordFusion(opaque,operation);
  assert.ok(blocked.blockers.some(b=>b.kind==='opaque-reference'));assert.deepEqual(input,snapshot);
  const wrong=copy(operation);wrong.keepRecordId='person:b';assert.ok((await commands.previewRecordFusion(input,wrong)).blockers.some(b=>b.kind==='identity-priority'));
  const invalidSourceRemoval=copy(operation);invalidSourceRemoval.fieldSourceRemovals={name:['unknown:source']};
  assert.ok((await commands.previewRecordFusion(input,invalidSourceRemoval)).blockers.some(b=>b.kind==='field-sources'));
  const unsupported=copy(input);unsupported.records.find(r=>r.id==='person:b').customEvidence={note:'不可丢弃'};
  assert.ok((await commands.previewRecordFusion(unsupported,operation)).blockers.some(b=>b.kind==='record-extension'));
  const legacy=copy(input);legacy.views[1].positions['person:b']={x:2,y:7};
  const moved=await commands.previewRecordFusion(legacy,operation);assert.equal(moved.canCommit,true,JSON.stringify(moved.blockers));
  assert.deepEqual(moved.candidate.views[1].positions['person:a'],{x:2,y:7});assert.equal(Object.hasOwn(moved.candidate.views[1].positions,'person:b'),false);
  const invalid=copy(operation);invalid.fields.name='';assert.ok((await commands.previewRecordFusion(input,invalid)).blockers.some(b=>b.kind==='graph-constraint'));
});

test('layer transitions are retargeted only when they remain unambiguous',async()=>{
  const input=await fixture(),view=input.views[0];
  view.authoredDisplay.transitions=[{id:'transition:b',upperNodeDisplayId:'node:b:letters',lowerNodeDisplayId:'node:b:people'}];
  const plan=await commands.previewRecordFusion(input,operation);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.candidate.views[0].authoredDisplay.transitions,[{id:'transition:b',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'}]);
  const duplicate=copy(input);duplicate.views[0].authoredDisplay.transitions.push({id:'transition:a',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'});
  const blocked=await commands.previewRecordFusion(duplicate,operation);assert.ok(blocked.blockers.some(b=>b.kind==='transition'));
  const result=await commands.prepareVersionedWorkspaceBatch(duplicate,[operation],{preview:true});assert.equal(result.blocked,true);assert.deepEqual(result.workspace,duplicate);
});

test('record and relation IDs remain scoped when their strings coincide',async()=>{
  const input=await fixture();input.records.find(r=>r.id==='person:c').roles={note:'记录扩展'};input.relations.push({id:'person:b',typeId:'fixture.correspondence',schemaVersion:1,
    roles:{sender:['person:a'],recipient:['person:b'],author:['person:a']},fields:{alias:'同名关系',witness:'person:b'}});
  const plan=await commands.previewRecordFusion(input,operation);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const relation=plan.candidate.relations.find(r=>r.id==='person:b');assert.ok(relation);
  assert.equal(relation.roles.recipient[0],'person:a');assert.equal(relation.fields.witness,'person:a');
  assert.equal(plan.candidate.records.find(r=>r.id==='person:c').fields.mentor,'person:a');
  assert.deepEqual(plan.candidate.records.find(r=>r.id==='person:c').roles,{note:'记录扩展'});
});

test('concurrent edit rejects an already prepared fusion without a partial write',async()=>{
  const input=await fixture(),store=commands.createInMemoryWorkspaceHistoryStore(),api=commands.createWorkspaceHistoryApi(store);
  const session=await api.startWorkspaceSession('concurrent',input),other=await api.loadWorkspaceSession('concurrent');
  const preview=await commands.previewRecordFusion(input,operation);
  const request={workspaceId:'concurrent',expectedRevision:session.revision,requestId:'fusion',action:{kind:'edit',operations:[{...operation,expectedPreviewSha256:preview.previewSha256}]}};
  const plan=await api.prepareHistoryAction(session,request);
  const changed=await act(api,other,'other-edit',{kind:'edit',operations:[{type:'record.upsert',value:{...input.records[2],fields:{...input.records[2].fields,name:'另一标签修改'}},expectedRevision:0}]});
  await assert.rejects(api.commitHistoryAction(session,plan));
  assert.deepEqual((await api.loadWorkspaceSession('concurrent')).workspace,changed.workspace);
  assert.equal(changed.workspace.records.length,input.records.length);assert.equal(changed.workspace.citations[0].target.id,'person:b');
  await save('history-concurrent.json',JSON.parse(api.serializeWorkspaceSession(changed)));
});

test('keep separate is an unordered project pair with ordinary undo and redo',async()=>{
  const input=await fixture(),api=commands.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('pairs',input);
  const op={type:'record.separation.set',recordIds:['person:b','person:a'],separate:true};
  session=await act(api,session,'separate',{kind:'edit',operations:[op]});
  assert.deepEqual(session.workspace.mailuoRecordSeparation.pairs,[['person:a','person:b']]);const saved=copy(session.workspace);
  session=await act(api,session,'undo',{kind:'undo'});assert.deepEqual(session.workspace,input);
  session=await act(api,session,'redo',{kind:'redo'});assert.deepEqual(session.workspace,saved);
  session=await act(api,session,'restore-prompts',{kind:'edit',operations:[{...op,recordIds:['person:a','person:b'],separate:false}]});
  assert.deepEqual(session.workspace.mailuoRecordSeparation.pairs,[]);
  session=await act(api,session,'undo-restore',{kind:'undo'});assert.deepEqual(session.workspace,saved);
});
