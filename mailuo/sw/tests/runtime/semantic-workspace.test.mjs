import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {convertWorkspaceToCurrentProject} from '../../dist/project-files/src/project-codec.js';
import {decodeWorkspaceV3,migrateWorkspaceV2ToV3,rebuildPortablePackRelations} from '../../dist/package-io/src/index.js';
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

const scope=(id,semanticIds,owner=relationId)=>({type:'view.edit',viewId:'view:layers',operations:[
  {type:'relation-display.semantics.set',id,relationId:owner,semanticIds},
]});
async function projectedAssertions(workspace){
  const parsed=await decodeWorkspaceV3(JSON.stringify(workspace));
  const projected=projectAuthoredView(parsed.views[0],parsed.editor.snapshot);
  assert.deepEqual(projected.issues,[]);
  assert.deepEqual(projected.projection.invalidatedTargets,[]);
  assert.ok(projected.projection.edges.every(e=>!e.partial));
  return config(workspace).relationDisplays.map(d=>projected.projection.edges.filter(e=>e.displayId===d.id).map(e=>e.semanticId).sort());
}

test('a single legacy meaning can be pinned before a second is added and follows identity through history',async()=>{
  const base=await fixture(),api=createWorkspaceHistoryApi();
  const [letters,people]=config(base).relationDisplays;
  base.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{
    displays:[{displayId:letters.id,branches:[{branchId:'sender',style:{color:'#ee5500'}}]}]}};
  letters.editorExtension={chapter:1};
  let session=await api.startWorkspaceSession('pinned',base);
  async function apply(action){
    const plan=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:randomUUID(),action});
    session=(await api.commitHistoryAction(session,plan)).session;
    return session.workspace;
  }
  const edit=(...operations)=>apply({kind:'edit',operations});
  const one=await edit(scope(letters.id,[primary]));
  assert.deepEqual(one.relations,base.relations);
  assert.deepEqual(config(one).relationDisplays[0],{...letters,mailuoVisibleSemanticIds:[primary]});
  const two=await edit(add),a=add.value.id;
  assert.deepEqual(await projectedAssertions(two),[[primary,primary],[primary,primary,a,a].sort()]);
  assert.deepEqual(config(two).relationDisplays.map(d=>d.branches.length),[4,4]);
  const both=await edit(scope(people.id,[primary,a]));
  const third={...add,expectedRevision:1,value:{...add.value,id:'semantic:later'}};
  const three=await edit(third);
  assert.deepEqual(await projectedAssertions(three),await projectedAssertions(two));
  assert.equal(config(three).relationDisplays[1].branches.length,6);
  const peopleAll=await edit(scope(people.id,null));
  assert.equal(config(peopleAll).relationDisplays[1].mailuoVisibleSemanticIds,undefined);
  assert.deepEqual((await projectedAssertions(peopleAll)).map(ids=>ids.length),[2,6]);
  assert.deepEqual(await apply({kind:'undo'}),three);
  assert.deepEqual(await apply({kind:'undo'}),both);
  assert.deepEqual(await apply({kind:'redo'}),three);
  assert.deepEqual(await apply({kind:'redo'}),peopleAll);
  assert.deepEqual(peopleAll.views[0].authoredStyles,base.views[0].authoredStyles);
  assert.deepEqual(config(peopleAll).relationDisplays[0].editorExtension,{chapter:1});
  assert.deepEqual(peopleAll.relations,three.relations);
});

test('invalid selections and removing the only displayed judgment never silently widen a different chapter',async()=>{
  const two=(await prepareVersionedWorkspaceBatch(await fixture(),[add])).workspace;
  const [first,second]=config(two).relationDisplays,a=add.value.id;
  const pins=[scope(first.id,[a]),scope(second.id,[primary,a])];
  const before=structuredClone(two);
  const pinned=(await prepareVersionedWorkspaceBatch(two,pins)).workspace;
  assert.deepEqual(pinned,(await prepareVersionedWorkspaceBatch(two,pins,{preview:true})).workspace);
  assert.deepEqual(before,two);
  assert.deepEqual(await projectedAssertions(pinned),[[a,a],[primary,primary,a,a].sort()]);
  assert.deepEqual(pinned.relations,two.relations);
  for(const op of [scope(first.id,[]),scope(first.id,[a,a]),scope(first.id,[' ']),scope(first.id,['unknown']),
    scope('missing',[primary]),scope(first.id,[primary],'wrong-relation'),scope(first.id,undefined)]){
    await assert.rejects(prepareVersionedWorkspaceBatch(two,[op]));
  }
  const copy=structuredClone(pinned);
  await assert.rejects(prepareVersionedWorkspaceBatch(pinned,[drop(a,1)]),/通信.*唯一显示/);
  assert.deepEqual(copy,pinned);
  const removed=(await prepareVersionedWorkspaceBatch(pinned,[drop(primary,1)])).workspace;
  assert.deepEqual(config(removed).relationDisplays.map(d=>d.mailuoVisibleSemanticIds),[[a],[a]]);
  assert.deepEqual(await projectedAssertions(removed),[[a,a],[a,a]]);
  const revised={...add,expectedRevision:2,value:{...add.value,roles:{teacher:['person:a'],student:['person:b']}}};
  const reversed=(await prepareVersionedWorkspaceBatch(removed,[revised])).workspace;
  assert.deepEqual(await projectedAssertions(reversed),[[a,a],[a,a]]);
  for(const d of config(reversed).relationDisplays)
    assert.equal(d.branches.find(b=>b.participantId==='person:a').role,'teacher');
});

test('a new appearance can start with one judgment in the same transaction that creates it',async()=>{
  const base=await fixture();
  const old=config(base).relationDisplays.pop();
  const display={type:'relation-display.add',layerId:old.layerId,id:'new',relationId,semanticIds:[add.value.id],
    branches:old.branches.map(({id,role,nodeDisplayId})=>({id,role,nodeDisplayId}))};
  const operations=[add,{type:'view.edit',viewId:'view:layers',operations:[display]}];
  const saved=await prepareVersionedWorkspaceBatch(base,operations);
  const rows=await projectedAssertions(saved.workspace);
  assert.equal(rows[0].length,4);
  assert.deepEqual(rows[1],[add.value.id,add.value.id]);
  assert.equal(config(saved.workspace).relationDisplays[1].branches.length,4);
  display.semanticIds.length=0;
  assert.deepEqual(await projectedAssertions(saved.workspace),rows);
  await assert.rejects(prepareVersionedWorkspaceBatch(base,operations));
});

test('choosing another judgment on an older single-binding display preserves all endpoint and style ids',async()=>{
  const two=(await prepareVersionedWorkspaceBatch(await fixture(),[add])).workspace;
  const display=config(two).relationDisplays[0];
  display.branches=display.branches.filter(branch=>branch.semanticId===primary);
  const source=structuredClone(display),saved=await prepareVersionedWorkspaceBatch(two,[scope(display.id,[add.value.id])]);
  const after=config(saved.workspace).relationDisplays[0];
  assert.equal(after.branches.length,4);
  assert.deepEqual(after.branches.slice(0,2),source.branches);
  assert.deepEqual((await projectedAssertions(saved.workspace))[0],[add.value.id,add.value.id]);
  assert.deepEqual(display,source);
});

test('a migrated multi-role appearance retains distinct roles of the same person across a visibility change',async()=>{
  const data=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  data.formatVersion='0.5.2';data.exchange={format:'mailuo-exchange',version:1};
  const before=await migrateWorkspaceV2ToV3(data);
  before.relations.push({...structuredClone(before.relations[0]),id:'other-letter'});
  const rebuilt=await rebuildPortablePackRelations(before,31);
  const owner=rebuilt.relations[0].id,first=config(rebuilt).relationDisplays[0];
  assert.equal(first.branches.length,6);
  const chosen='legacy-relation:other-letter';
  const pinned=(await prepareVersionedWorkspaceBatch(rebuilt,[scope(first.id,[chosen],owner)])).workspace;
  assert.deepEqual((await projectedAssertions(pinned))[0],[chosen,chosen,chosen]);
  assert.deepEqual(config(pinned).relationDisplays[0].branches.filter(e=>e.semanticId===chosen)
    .map(b=>[b.role,b.participantId]).sort(),[['author','person:a'],['recipient','person:b'],['sender','person:a']]);
  assert.deepEqual(pinned.relations,rebuilt.relations);
  assert.deepEqual((await prepareVersionedWorkspaceBatch(pinned,[scope(first.id,null,owner)])).workspace.views,rebuilt.views);
});

test('one shared edit may freeze only one of two identical display ids in different views',async()=>{
  const base=await fixture(),first=config(base).relationDisplays[0];
  const other={...structuredClone(base.views[0]),id:'other-view',label:'另一张图'};
  base.views.push(other);
  const changed=(await prepareVersionedWorkspaceBatch(base,[add,{...scope(first.id,[primary]),viewId:other.id}])).workspace;
  assert.equal(config(changed).relationDisplays[0].mailuoVisibleSemanticIds,undefined);
  const second=changed.views.find(v=>v.id===other.id);
  assert.deepEqual(second.authoredDisplay.relationDisplays[0].mailuoVisibleSemanticIds,[primary]);
  assert.equal(second.authoredDisplay.relationDisplays[1].mailuoVisibleSemanticIds,undefined);
  assert.equal(changed.relations.length,1);
  assert.equal(changed.relations[0].mailuoSemantics.items.length,2);
});
