import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename,resolve} from 'node:path';
import {createProjectCheckpoints} from '../../tools/project-checkpoints.mjs';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {encodeProject,decodeProject} from '../../dist/project-files/src/project-codec.js';

test('named checkpoint forks the selected revision with its attachments and preserves both source history stacks',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'mailuo-project-checkpoints-'));
  t.after(async()=>{
    if(dirname(resolve(directory))!==resolve(tmpdir())||!basename(directory).startsWith('mailuo-project-checkpoints-'))throw Error('unexpected test directory');
    await rm(directory,{recursive:true,force:true});
  });
  const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
  const raw=new TextEncoder().encode(JSON.stringify(workspace)),attachment=Uint8Array.of(0,160,255,99);
  const resource=(kind,path,bytes)=>({kind,path,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
  const original=await decodeProject(await encodeProject({
    manifest:{format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'来源项目',
      resources:[resource('workspace','workspace.json',raw),resource('attachment','attachments/页.bin',attachment)]},
    resources:new Map([['workspace.json',raw],['attachments/页.bin',attachment]])}));
  const historyDir=join(directory,'history'),store=createNodeWorkspaceHistoryStore(historyDir);
  const api=createWorkspaceHistoryApi(store),snapshots=createProjectCheckpoints({store,project:original});
  let session=await api.startWorkspaceSession(workspace.id,workspace);
  let seq=0;
  async function commit(action) {
    const request={workspaceId:workspace.id,expectedRevision:session.revision,requestId:'e'+ ++seq,action};
    session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
  }
  async function rename(name) {
    const record=structuredClone(session.workspace.records.find(item=>item.id==='a'));
    record.fields.name=name;
    await commit({kind:'edit',operations:[{type:'record.upsert',expectedRevision:record.revision??0,value:record}]});
  }
  await rename('一稿');const firstDraft=structuredClone(session.workspace);
  await rename('二稿');await commit({kind:'undo'});
  assert(session.canUndo&&session.canRedo);
  const before=(await store.inspect()).record.serialized,request={expectedRevision:3,requestId:'checkpoint',name:'第一稿'};
  const saved=await snapshots.create(request);
  assert.equal(new Date(saved.createdAt).toISOString(),saved.createdAt);
  assert.deepEqual(await snapshots.create(request),saved);
  await assert.rejects(snapshots.create({...request,name:'另一个名称'}),/reused/);
  assert.deepEqual(await snapshots.list(),[saved]);assert.equal((await store.inspect()).record.serialized,before);
  await commit({kind:'redo'});
  const reloaded=createProjectCheckpoints({store:createNodeWorkspaceHistoryStore(historyDir),project:original});
  assert.deepEqual(await reloaded.create(request),saved);
  const preview=await reloaded.preview({expectedRevision:4,id:saved.id});
  assert.deepEqual(preview.changes.find(item=>item.resource==='records').updated,['a']);
  await assert.rejects(reloaded.preview({expectedRevision:3,id:saved.id}),/重新预览/);
  await assert.rejects(reloaded.export({expectedRevision:3,id:saved.id}),/重新预览/);
  await assert.rejects(reloaded.export({id:'absent'}),/找不到/);
  const history=(await store.inspect()).record.serialized;
  const output=await decodeProject(await reloaded.export({id:saved.id,expectedRevision:preview.revision}));
  assert.equal(output.manifest.name,saved.name);assert.deepEqual(output.workspace,firstDraft);
  assert.deepEqual(output.resources.get('attachments/页.bin'),attachment);assert.equal((await store.inspect()).record.serialized,history);
});

test('the shelf and a one-checkpoint comparison never request copies of unrelated checkpoint workspaces',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-checkpoint-read-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
  const store=createNodeWorkspaceHistoryStore(join(root,'history'),{compactHistory:true});
  const project={manifest:{projectId:'checkpoint-reader'},workspace,unverifiedResources:[]};
  await createWorkspaceHistoryApi(store).startWorkspaceSession(project.manifest.projectId,workspace);
  const requests=[];
  const reader=createProjectCheckpoints({project,store:{...store,
    inspect(){assert.fail('requested a copy of the entire checkpoint catalog');},
    inspectCheckpoint(id){requests.push(id);return store.inspectCheckpoint(id);},
  }});
  const save=n=>reader.create({requestId:'read-'+n,name:'保存 '+n,expectedRevision:0});
  const first=await save(1),last=await save(2);
  const list=await reader.list();
  assert.deepEqual(list,[last,first]);assert.deepEqual(requests,[]);
  list[0].name='edited copy';
  assert.deepEqual(await reader.preview({id:last.id,expectedRevision:0}),{id:last.id,revision:0,snapshot:last,changes:[]});
  assert.deepEqual(requests,[last.id]);
  const selected=await store.inspectCheckpoint(last.id);
  selected.checkpoint.workspace.records.pop();
  assert.deepEqual((await store.inspectCheckpoint(first.id)).checkpoint.workspace,workspace);
  assert.deepEqual((await store.inspectCheckpoint(last.id)).checkpoint.workspace,workspace);
  const wrong=createProjectCheckpoints({store,project,documentId:'foreign'});
  await assert.rejects(wrong.list(),/不属于/);
  await assert.rejects(wrong.preview({expectedRevision:0,id:last.id}),/不属于/);
  await assert.rejects(reader.preview({expectedRevision:1,id:'unknown'}),/重新预览/);
  await assert.rejects(reader.preview({expectedRevision:0,id:'unknown'}),/找不到/);
});
