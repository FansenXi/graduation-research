import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {convertWorkspaceToCurrentProject} from '../../dist/project-files/src/project-codec.js';
import {decodeWorkspaceV3,migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {createWorkspaceHistoryApi,prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';

const relationId='relation:letter',primary='legacy-relation:'+relationId;
const add={type:'relation.semantic.upsert',relationId,expectedRevision:0,value:{
  id:'semantic:teaching',relationTypeId:'teaching',schemaVersion:1,
  roles:{teacher:['person:b'],student:['person:a']},fields:{references:['source:letter']}}};
const drop=(semanticId,expectedRevision)=>({type:'relation.semantic.remove',relationId,semanticId,expectedRevision});
const config=workspace=>workspace.views[0].authoredDisplay;
async function fixture(){
  const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  input.formatVersion='0.5.2';input.exchange={format:'mailuo-exchange',version:1};
  delete input.schema.relationTypes[0].roles.author;
  delete input.relations[0].roles.author;
  input.schema.relationTypes.push({id:'teaching',version:1,roles:{teacher:{min:1,max:1},student:{min:1,max:1}},
    fields:[{id:'references',dataType:'source-reference-list'}]});
  for(const display of config(input).relationDisplays)display.branches=display.branches.filter(branch=>branch.role!=='author');
  return migrateWorkspaceV2ToV3(input);
}

test('semantic history borrows only its verified base and preserves branch styles through removal and undo',async t=>{
  const initial=await fixture(),api=createWorkspaceHistoryApi();
  initial.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{
    displays:[{displayId:config(initial).relationDisplays[0].id,branches:[{branchId:'sender',style:{color:'#ee5500'}}]}]}};
  initial.views[0].positions['person:a'].note='author coordinate metadata';
  let session=await api.startWorkspaceSession('semantic-history',initial);
  const snapshots=[structuredClone(initial)];
  const stringify=JSON.stringify,reads=[];
  t.mock.method(JSON,'stringify',(value,...args)=>{
    if(value===session.workspace)reads.push(session.revision);
    return stringify(value,...args);
  });
  const apply=async action=>{
    const plan=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:randomUUID(),action});
    session=(await api.commitHistoryAction(session,plan)).session;
  };
  for(const op of [add,drop(primary,1)]){
    const before=session.workspace;
    const expected=await prepareVersionedWorkspaceBatch(structuredClone(before),[op]);
    await apply({kind:'edit',operations:[structuredClone(op)]});
    assert.deepEqual(before,snapshots.at(-1));
    assert.deepEqual(session.workspace,expected.workspace);
    assert.equal(session.workspace.views[1],before.views[1]);
    assert.ok(Object.isFrozen(config(session.workspace).relationDisplays[0].branches));
    snapshots.push(expected.workspace);
  }
  assert.deepEqual(reads,[],'a verified history input must not be serialized again to stage a semantic edit');
  assert.deepEqual(session.workspace.views[0].authoredStyles.edge.displays[0].branches,[]);
  for(const [kind,i] of [['undo',1],['undo',0],['redo',1],['redo',2]]){
    await apply({kind});assert.deepEqual(session.workspace,snapshots[i]);
  }
});

test('semantic staging checks but does not duplicate unrelated views, and public results are detached',async t=>{
  const w=await fixture(),other=structuredClone(w.views[0]);
  other.id='unrelated';other.authoredDisplay.relationDisplays=[];
  other.authoredDisplay.marker='unrelated';w.views.unshift(other);
  const before=structuredClone(w),clone=globalThis.structuredClone;
  const copies=[];
  t.mock.method(globalThis,'structuredClone',value=>{
    if(value?.marker==='unrelated'||value?.authoredDisplay?.marker==='unrelated'||
      Array.isArray(value)&&value[0]?.authoredDisplay?.marker==='unrelated')copies.push(value);
    return clone(value);
  });
  const {workspace,changes}=await prepareVersionedWorkspaceBatch(w,[add]);
  assert.deepEqual(changes.map(c=>c.kind),['relation','view']);
  assert.deepEqual(workspace.views[0],other);
  workspace.views[0].authoredDisplay.layers[0].name='edited';
  workspace.views[1].authoredDisplay.nodeDisplays[0].position.x=300;
  assert.deepEqual(changes[1].before.value,w.views[1]);
  assert.deepEqual(changes[1].after.value.authoredDisplay.nodeDisplays,w.views[1].authoredDisplay.nodeDisplays);
  assert.deepEqual(w,before);
  assert.equal(copies.length,0);
});

test('semantic edits stage both layers, preserve branch identities, update the compatibility mirror and clean removed styles',async()=>{
  const base=await fixture(),before=structuredClone(base);
  const preview=await prepareVersionedWorkspaceBatch(base,[add],{preview:true});
  const result=await prepareVersionedWorkspaceBatch(base,[add]);
  assert.deepEqual(base,before);
  assert.deepEqual(result,preview);
  assert.deepEqual(result.changes.map(change=>change.kind),['relation','view']);
  const added=result.workspace,relation=added.relations[0];
  assert.equal(added.relations.length,1);
  assert.deepEqual(relation.mailuoSemantics.items[1].sourceIds,['source:letter']);
  const parsed=await decodeWorkspaceV3(JSON.stringify(added));
  const projected=projectAuthoredView(parsed.views[0],parsed.editor.snapshot);
  assert.deepEqual(projected.issues,[]);
  assert.equal(projected.projection.edges.length,8);
  for(const display of config(added).relationDisplays){
    assert.equal(display.branches.length,4);
    assert.deepEqual(display.branches.slice(0,2).map(b=>[b.id,b.semanticId]),[['sender',primary],['recipient',primary]]);
    assert.equal(display.branches[2].nodeDisplayId,display.branches[0].nodeDisplayId);
  }
  const edit={...add,expectedRevision:1,value:{...add.value,roles:{teacher:['person:a'],student:['person:b']},fields:{}}};
  const changed=(await prepareVersionedWorkspaceBatch(added,[edit])).workspace;
  const branch=config(changed).relationDisplays[0].branches[2];
  assert.equal(branch.role,'teacher');
  assert.equal(branch.id,config(added).relationDisplays[0].branches[2].id);
  assert.deepEqual(changed.relations[0].mailuoSemantics.items[1].sourceIds,[]);
  changed.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[
    {displayId:config(changed).relationDisplays[0].id,branches:[
      {branchId:'sender',style:{color:'#ee5500'}},{branchId:branch.id,style:{widthPx:2}}]}]}};
  const removed=(await prepareVersionedWorkspaceBatch(changed,[drop(primary,2)])).workspace;
  assert.equal(removed.relations[0].typeId,'teaching');
  assert.deepEqual(removed.relations[0].fields,{});
  assert.deepEqual(removed.views[0].authoredStyles.edge.displays[0].branches,[{branchId:branch.id,style:{widthPx:2}}]);
  for(const display of config(removed).relationDisplays)assert.equal(display.branches.length,2);
  await assert.rejects(()=>prepareVersionedWorkspaceBatch(removed,[drop(add.value.id,3)]),/至少保留/);
  await assert.rejects(()=>prepareVersionedWorkspaceBatch(removed,[edit]),/stale relation/);
  const legacy={type:'relation.upsert',expectedRevision:3,value:{...removed.relations[0],fields:{references:['source:letter']}}};
  const mirrored=(await prepareVersionedWorkspaceBatch(removed,[legacy])).workspace.relations[0];
  assert.deepEqual(mirrored.mailuoSemantics.items[0].fields,legacy.value.fields);
  assert.deepEqual(mirrored.mailuoSemantics.items[0].sourceIds,['source:letter']);
});

test('project history references all assertions on another layer, rejects duplicate geometry and reopens after undo/redo',async t=>{
  const base=await fixture();
  config(base).relationDisplays.pop();
  const bytes=await convertWorkspaceToCurrentProject(new TextEncoder().encode(JSON.stringify(base)),{name:'多语义',sourceName:'fixture.json'});
  const root=await mkdtemp(join(tmpdir(),'mailuo-semantic-authority-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const authority=new LocalProjectAuthority(root),opened=await authority.open(bytes);
  const commit=(expectedRevision,action)=>authority.commit(opened.sessionId,opened.clientId,{expectedRevision,action,requestId:randomUUID()});
  const first=await commit(0,{kind:'edit',operations:[add]});
  const intent={viewId:'view:layers',relationId,layerId:'layer:people',bindings:{},
    canvas:{sourceDisplayId:'node:a:people',targetDisplayId:'node:b:people'}};
  const request={expectedRevision:1,requestId:randomUUID(),intent};
  const preview=await authority.previewRelationReference(opened.sessionId,opened.clientId,request);
  const referenced=await authority.commitRelationReference(opened.sessionId,opened.clientId,{...request,previewId:preview.previewId});
  const display=config(referenced.workspace).relationDisplays.at(-1);
  assert.deepEqual(display.branches.map(branch=>branch.semanticId),[primary,primary,add.value.id,add.value.id]);
  assert.ok(display.branches.every(branch=>branch.nodeDisplayId.endsWith(':people')));
  await assert.rejects(()=>authority.previewRelationReference(opened.sessionId,opened.clientId,
    {...request,expectedRevision:2,requestId:randomUUID()}),/已显示/);
  const deleted=await commit(2,{kind:'edit',operations:[drop(add.value.id,1)]});
  assert.ok(config(deleted.workspace).relationDisplays.every(display=>display.branches.length===2));
  assert.deepEqual((await commit(3,{kind:'undo'})).workspace,referenced.workspace);
  assert.deepEqual((await commit(4,{kind:'redo'})).workspace,deleted.workspace);
  const restarted=new LocalProjectAuthority(root),client=await restarted.connect(opened.sessionId);
  const restored=await restarted.commit(opened.sessionId,client.clientId,{expectedRevision:5,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(restored.workspace,referenced.workspace);
  assert.equal(config(first.workspace).relationDisplays.length,1);
});

test('quick add publishes a new relation type and assertion atomically, including validation failure and one undo',async t=>{
  const base=await fixture();
  const bytes=await convertWorkspaceToCurrentProject(new TextEncoder().encode(JSON.stringify(base)),{name:'新类型',sourceName:'fixture.json'});
  const root=await mkdtemp(join(tmpdir(),'mailuo-semantic-quick-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const authority=new LocalProjectAuthority(root),opened=await authority.open(bytes);
  const commit=(expectedRevision,action)=>authority.commit(opened.sessionId,opened.clientId,{expectedRevision,action,requestId:randomUUID()});
  const definition={id:'collaboration',label:'合作',version:1,roles:{source:{min:1,max:1},target:{min:1,max:1}},
    fields:[{id:'description',label:'说明',dataType:'text'},{id:'source_id',label:'来源',dataType:'source-reference'}]};
  const action=sourceId=>({kind:'edit',operations:[
    {type:'schema.relation.publish',value:definition},
    {...add,value:{id:'semantic:collaboration',relationTypeId:definition.id,schemaVersion:1,
      roles:{source:['person:b'],target:['person:a']},fields:{description:'一起写信',source_id:sourceId}}}]});
  await assert.rejects(()=>commit(0,action('missing')),/missing source/);
  const added=await commit(0,action('source:letter'));
  assert.equal(added.revision,1);
  assert.deepEqual(added.workspace.schema.relationTypes.at(-1),definition);
  const semantic=added.workspace.relations[0].mailuoSemantics.items.at(-1);
  assert.equal(semantic.fields.description,'一起写信');
  assert.deepEqual(semantic.sourceIds,['source:letter']);
  assert.ok(config(added.workspace).relationDisplays.every(display=>display.branches.length===4));
  const undone=await commit(1,{kind:'undo'});
  assert.deepEqual(undone.workspace,base);
  assert.deepEqual((await commit(2,{kind:'redo'})).workspace,added.workspace);
});
