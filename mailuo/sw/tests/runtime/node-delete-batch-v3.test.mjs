import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {convertWorkspaceToProject,decodeProject} from '../../dist/project-files/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {prepareAnyWorkspaceBatch} from '../../tools/workspace-batch.mjs';
import {createWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const batch={type:'record.delete-linked.batch',items:[{id:'person:b',expectedRevision:0},{id:'person:c',expectedRevision:0}]};
const cite=(id,kind,target)=>({id,target:{kind,id:target},
  locator:{sourceId:'source:letter',versionId:'v1',pageId:'p',range:{start:0,end:2},excerpt:'证据'},status:'unverified'});

async function workspace(){
  const w=structuredClone(fixture);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  w.schema.recordTypes[0].fields.push({id:'friend',dataType:'record-reference',required:false});
  w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙',friend:'person:b'}});
  w.schema.relationTypes[0].roles.recipient={min:1,max:1};
  w.schema.relationTypes[0].roles.carrier={min:1,max:1};w.relations[0].roles.carrier=['person:c'];
  w.schema.relationTypes.push({id:'fixture.binary',version:1,roles:{from:{min:1,max:1},to:{min:1,max:1}},fields:[]});
  w.relations.push({id:'relation:bc',typeId:'fixture.binary',schemaVersion:1,roles:{from:['person:b'],to:['person:c']},fields:{}});
  const view=w.views[0].authoredDisplay;
  view.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:220,y:20}});
  view.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  view.relationDisplays.push({id:'display:bc',relationId:'relation:bc',layerId:'layer:letters',branches:[
    {id:'from',role:'from',participantId:'person:b',nodeDisplayId:'node:b:letters'},
    {id:'to',role:'to',participantId:'person:c',nodeDisplayId:'node:c:letters'}]});
  w.citations=[cite('cite:b','record','person:b'),cite('cite:c','record','person:c'),
    cite('cite:bc','relation','relation:bc'),cite('cite:letter','relation','relation:letter'),cite('cite:a','record','person:a')];
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p',text:'证据'}]}];
  w.extension={unrelated:{keep:[null,3]}};
  return migrateWorkspaceV2ToV3(w);
}

test('linked selected nodes, direct evidence and pending relation are one undoable transaction',async()=>{
  const before=await workspace(),saved=structuredClone(before);
  const plan=await commands.previewNodeDeletionBatchV3(before,batch);
  assert.equal(plan.canCommit,true,JSON.stringify(plan));
  assert.deepEqual(plan.deletions.map(item=>item.recordId),['person:b','person:c']);
  assert.deepEqual(before,saved);
  const result=await commands.stageNodeDeletionBatchV3(before,plan),after=result.workspace;
  assert.deepEqual(after.records.map(item=>item.id),['person:a']);
  assert.deepEqual(after.relations.map(item=>item.id),['relation:letter']);
  assert.deepEqual(after.relations[0].roles,{sender:['person:a'],recipient:[],author:['person:a'],carrier:[]});
  assert.deepEqual(after.relations[0].mailuoRelationCompletion.missing.map(item=>item.role),['recipient','carrier']);
  assert.deepEqual(after.citations.map(item=>item.id),['cite:letter','cite:a']);
  assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);
  assert.deepEqual(after.extension,before.extension);
  assert.deepEqual(after.views[0].authoredDisplay.nodeDisplays.map(item=>item.entityId),['person:a','person:a']);
  assert.deepEqual(after.views[0].authoredDisplay.relationDisplays.map(item=>item.id),['display:letter:letters','display:letter:people']);
  assert.equal(result.changes.filter(item=>item.kind==='relation'&&item.id==='relation:letter').length,1);
  assert.deepEqual(commands.undoNodeDeletion(after,JSON.parse(JSON.stringify(result.history))),before);
  assert.deepEqual(commands.redoNodeDeletion(before,result.history),after);
  assert.deepEqual(before,saved);
});

test('required reference from another selected node is resolved by choosing a safe deletion order',async()=>{
  const before=await workspace();
  before.schema.recordTypes[0].fields.find(item=>item.id==='friend').required=true;
  before.records.find(item=>item.id==='person:a').fields.friend='person:a';
  before.records.find(item=>item.id==='person:b').fields.friend='person:a';
  const plan=await commands.previewNodeDeletionBatchV3(before,batch);
  assert.equal(plan.canCommit,true,JSON.stringify(plan));
  assert.deepEqual(plan.deletions.map(item=>item.recordId),['person:c','person:b']);
  const result=await commands.stageNodeDeletionBatchV3(before,plan);
  assert.deepEqual(result.workspace.records.map(item=>item.id),['person:a']);
  assert.deepEqual(commands.undoNodeDeletion(result.workspace,result.history),before);
});

test('a required reference from an unselected record blocks the complete batch',async()=>{
  const before=await workspace();
  before.schema.recordTypes[0].fields.find(item=>item.id==='friend').required=true;
  before.records.find(item=>item.id==='person:a').fields.friend='person:c';
  before.records.find(item=>item.id==='person:b').fields.friend='person:a';
  const saved=structuredClone(before),plan=await commands.previewNodeDeletionBatchV3(before,batch);
  assert.equal(plan.canCommit,false);
  assert.ok(plan.blockedDeletions.some(item=>item.recordId==='person:c'&&item.blockers.some(blocker=>blocker.kind==='field-reference')));
  await assert.rejects(commands.stageNodeDeletionBatchV3(before,plan),/unresolved/);
  const preview=await prepareAnyWorkspaceBatch(before,[batch],{preview:true});
  assert.equal(preview.blocked,true);assert.deepEqual(preview.workspace,before);assert.deepEqual(preview.changes,[]);
  await assert.rejects(prepareAnyWorkspaceBatch(before,[batch]),/unresolved/);
  assert.deepEqual(before,saved);
});

test('the batch checks original revisions and rejects stale preview or invalid selections',async()=>{
  const before=await workspace(),plan=await commands.previewNodeDeletionBatchV3(before,batch);
  const changed=structuredClone(before);changed.views[0].label='其他编辑';
  await assert.rejects(commands.stageNodeDeletionBatchV3(changed,plan),/changed/);
  const changedOperation=structuredClone(plan);changedOperation.operation.items[0].id='person:a';
  await assert.rejects(commands.stageNodeDeletionBatchV3(before,changedOperation),/preview changed/);
  const changedSummary=structuredClone(plan);changedSummary.deletions[0].recordLabel='不同的预览';
  await assert.rejects(commands.stageNodeDeletionBatchV3(before,changedSummary),/preview changed/);
  for(const items of [[],[{id:'person:b'},{id:'person:b'}],[{id:'missing'}],[{id:'person:b',expectedRevision:1}],
    [{id:'person:b',unknown:true}]]){
    await assert.rejects(commands.previewNodeDeletionBatchV3(before,{type:batch.type,items}));
  }
});

test('changes to the workspace or preview during async preparation prevent publication',async()=>{
  for(const changedPart of ['workspace','preview']){
    const before=await workspace(),bytes=Buffer.from('input bytes');
    before.exchange.origin={kind:'workspace',name:'input.json',size:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
    const plan=await commands.previewNodeDeletionBatchV3(before,batch);
    const originalDigest=crypto.subtle.digest,digest=originalDigest.bind(crypto.subtle);let calls=0,changed=false;
    crypto.subtle.digest=async(...args)=>{
      calls++;
      if(calls===2){
        if(changedPart==='workspace')before.views[0].label='concurrent edit';
        else plan.operation.items[0].id='person:a';
        changed=true;
      }
      return digest(...args);
    };
    try{
      await assert.rejects(commands.stageNodeDeletionBatchV3(before,plan),/changed/);
      assert.equal(changed,true,'the concurrent change must occur after preparation starts');
    }finally{crypto.subtle.digest=originalDigest;}
  }
});

test('changes to the workspace or request during async preview invalidate that preview',async()=>{
  for(const changedPart of ['workspace','request']){
    const before=await workspace(),request=structuredClone(batch),bytes=Buffer.from('input bytes');
    before.exchange.origin={kind:'workspace',name:'input.json',size:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
    const originalDigest=crypto.subtle.digest,digest=originalDigest.bind(crypto.subtle);let calls=0,changed=false;
    crypto.subtle.digest=async(...args)=>{
      calls++;
      if(calls===2){
        if(changedPart==='workspace')before.views[0].label='concurrent edit';
        else request.items[0].id='person:a';
        changed=true;
      }
      return digest(...args);
    };
    try{
      await assert.rejects(commands.previewNodeDeletionBatchV3(before,request),/changed/);
      assert.equal(changed,true,'the concurrent change must occur after preview starts');
    }finally{crypto.subtle.digest=originalDigest;}
  }
});

test('CLI discovers, previews and applies a complete batch to a new workspace file',async()=>{
  const before=await workspace(),dir=await mkdtemp(join(tmpdir(),'mailuo-batch-delete-'));
  const input=join(dir,'before.json'),ops=join(dir,'ops.json'),output=join(dir,'after.json');
  await writeFile(input,JSON.stringify(before));await writeFile(ops,JSON.stringify([batch]));
  const run=(...args)=>spawnSync(process.execPath,['tools/workspace-edit.mjs',...args],{encoding:'utf8'});
  const describe=run('operations','describe',batch.type,'--json','--version','3');
  assert.equal(describe.status,0,describe.stderr);assert.equal(JSON.parse(describe.stdout).operation.type,batch.type);
  const preview=run('preview','--workspace',input,'--operations',ops);
  assert.equal(preview.status,0,preview.stderr);assert.equal(JSON.parse(preview.stdout).deletionPreviews.length,2);
  const applied=run('apply','--workspace',input,'--operations',ops,'--output',output);
  assert.equal(applied.status,0,applied.stderr);
  const result=JSON.parse(await readFile(output,'utf8'));
  assert.deepEqual(result.records.map(item=>item.id),['person:a']);
  assert.deepEqual(JSON.parse(await readFile(input,'utf8')),before);
  const store=join(dir,'store');await createWorkspaceStore(store,before);
  const first=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'batch-delete',operations:[batch]});
  const retry=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'batch-delete',operations:[batch]});
  assert.equal(first.replayed,false);assert.equal(retry.replayed,true);
  assert.deepEqual((await readWorkspaceStore(store)).workspace,result);
  const original=await convertWorkspaceToProject(Buffer.from(JSON.stringify(before)),{name:'合成测试',sourceName:'before.json'});
  const project=join(dir,'before.mlproj'),projectOut=join(dir,'after.mlproj');
  await writeFile(project,original,{flag:'wx'});
  const runProject=(...args)=>spawnSync(process.execPath,['tools/project-file.mjs',...args],{encoding:'utf8'});
  const projectPreview=runProject('preview','--input',project,'--operations',ops);
  assert.equal(projectPreview.status,0,projectPreview.stderr);assert.equal(JSON.parse(projectPreview.stdout).deletionPreviews.length,2);
  const projectApply=runProject('apply','--input',project,'--operations',ops,'--output',projectOut);
  assert.equal(projectApply.status,0,projectApply.stderr);
  assert.deepEqual((await decodeProject(await readFile(projectOut))).workspace,result);
  assert.deepEqual(await readFile(project),Buffer.from(original));
});

test('evidence creation and selected node deletion share the same undo boundary',async()=>{
  const before=await workspace();
  const resource={type:'source.version.upsert',value:{sourceId:'source:letter',versionId:'v2',pages:[{pageId:'p',text:'新证据'}]}};
  const result=await prepareAnyWorkspaceBatch(before,[batch,resource]);
  assert.deepEqual(result.workspace.sourceVersions.map(item=>item.versionId),['v1','v2']);
  assert.deepEqual(commands.undoNodeDeletion(result.workspace,result.history),before);
  assert.deepEqual(commands.redoNodeDeletion(before,result.history),result.workspace);
});
