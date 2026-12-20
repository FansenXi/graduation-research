import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {relationDisplayBindings,referenceDisplay} from '../../dist/view-engine/src/relation-display-bindings.js';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';

const multi=new URL('../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
const single=new URL('../../../docs/acceptance/evidence/relation-reference-20261123/reference/valid-citation-input.mlproj',import.meta.url);
const displays=w=>w.views[0].authoredDisplay.relationDisplays;
const sender={id:'new-sender',role:'sender',participantId:'person:a',nodeDisplayId:'node:a:people'};
const recipient={id:'new-recipient',role:'recipient',participantId:'person:b',nodeDisplayId:'node:b:people'};
const add=(branches,id='new-display')=>({type:'add-relation',display:{id,layerId:'layer:people',relationId:'relation:letter',branches}});
const bindings=display=>display.branches.map(({semanticId,role,participantId,nodeDisplayId})=>
  JSON.stringify([semanticId,role,participantId,nodeDisplayId])).sort();

async function project(t,file=multi){
  const root=await mkdtemp(join(tmpdir(),'mailuo-display-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const api=new LocalProjectAuthority(root);
  const {sessionId,clientId,workspace}=await api.open(await readFile(file));
  const viewId=workspace.views[0].id;
  const snapshot=()=>api.snapshot(sessionId,clientId);
  async function preview(action){
    const requestId=randomUUID(),expectedRevision=(await snapshot()).revision;
    const plan=await api.previewLayerAction(sessionId,clientId,{expectedRevision,requestId,intent:{viewId,action}});
    return {requestId,expectedRevision,intent:plan.intent,previewId:plan.previewId};
  }
  const commit=async action=>(await api.commitLayerAction(sessionId,clientId,await preview(action))).workspace;
  async function removePeopleDisplay(){
    const requestId=randomUUID();
    const intent={type:'relation.display.remove',viewId,displayId:'display:letter:people',expectedRelationRevision:workspace.relations[0].revision};
    const plan=await api.previewDeletion(sessionId,clientId,{kind:'relation',requestId,expectedRevision:0,intent});
    assert.equal(plan.canCommit,true);
    const result=await api.commitDeletion(sessionId,clientId,{requestId,expectedRevision:0,previewId:plan.previewId,intent:plan.intent});
    return result.workspace;
  }
  const history=async kind=>(await api.commit(sessionId,clientId,{requestId:randomUUID(),
    expectedRevision:(await snapshot()).revision,action:{kind}})).workspace;
  return {workspace,commit,preview,snapshot,history,removePeopleDisplay};
}

test('re-adding both endpoints restores all six role bindings and supports undo and redo',async t=>{
  const {workspace,removePeopleDisplay,commit,history}=await project(t);
  const removed=await removePeopleDisplay();
  const restored=await commit(add([sender,recipient]));
  const [letters,people]=displays(restored);
  assert.deepEqual(letters,displays(workspace)[0]);
  assert.deepEqual(bindings(people),bindings(displays(workspace)[1]));
  assert.equal(new Set(people.branches.map(b=>b.id)).size,6);
  const expected=structuredClone(workspace);
  displays(expected)[1]=people;
  assert.deepEqual(restored,expected);
  assert.deepEqual(await history('undo'),removed);
  assert.deepEqual(await history('redo'),restored);
});

test('a partial appearance binds only the chosen person in all three meanings',async t=>{
  const {workspace,removePeopleDisplay,commit,preview}=await project(t);
  await removePeopleDisplay();
  const partial=await commit(add([sender]));
  const original=displays(workspace)[1];
  const expected=bindings({...original,branches:original.branches.filter(b=>b.participantId===sender.participantId)});
  assert.deepEqual(bindings(displays(partial)[1]),expected);
  await assert.rejects(preview(add([{...sender,id:'different-id'}],'duplicate')),/已显示/);
  await assert.rejects(preview(add([{...sender,nodeDisplayId:'node:a:letters'}],'cross-layer')),
    /relation-display-layer-mismatch|同一图层|图层|不匹配/);
});

test('the authority refuses an equivalent display or one semantic branch removal, but permits distinct bindings',async t=>{
  const {workspace,commit,preview,snapshot}=await project(t);
  await assert.rejects(preview(add([recipient,sender])),/已显示/);
  await assert.rejects(preview({type:'remove-branch',displayId:'display:letter:people',branchId:'sender'}),/多语义/);
  assert.deepEqual((await snapshot()).workspace,workspace);
  const node={id:'other:person:a',layerId:'layer:people',entityId:'person:a'};
  await commit({type:'add-node',display:node});
  const alternate=await commit(add([{...sender,nodeDisplayId:node.id},recipient]));
  assert.equal(displays(alternate).length,3);
  const branches=displays(alternate)[2].branches;
  assert.equal(branches.length,6);
  assert.ok(branches.every(b=>b.nodeDisplayId===(b.participantId===sender.participantId?node.id:recipient.nodeDisplayId)));
});

test('invalid roles and node bindings cannot be silently repaired by semantic expansion',async t=>{
  const {removePeopleDisplay,preview,snapshot}=await project(t);
  const removed=await removePeopleDisplay();
  for(const branches of [[],[{...sender,role:'recipient'}],[{...sender,nodeDisplayId:'node:b:people'}],
    [{...sender,participantId:'person:b'}],[{...sender,semanticId:'missing'}]]){
    const reason=branches.length?'请为每个关系角色选择同一图层内匹配的节点。':'请为要显示的角色选择已有节点。';
    await assert.rejects(preview(add(branches)),{message:reason},JSON.stringify(branches));
  }
  const current=await snapshot();
  assert.equal(current.revision,1);
  assert.deepEqual(current.workspace,removed);
});

test('ordinary relations retain independent branch removal, citations and the other layer',async t=>{
  const {workspace,commit,history}=await project(t,single);
  const linked=await commit(add([sender,recipient]));
  const partial=await commit({type:'remove-branch',displayId:'new-display',branchId:'new-sender'});
  const expected=structuredClone(workspace);
  displays(expected).push(add([recipient]).display);
  assert.deepEqual(partial,expected);
  assert.deepEqual(await history('undo'),linked);
});

test('a repeated participant binds to the clicked appearance and never silently falls back across layers',()=>{
  const relation={id:'r',roles:{from:['a'],to:['b']}};
  const config={nodeDisplays:[
    {id:'a1',layerId:'here',entityId:'a'},{id:'a2',layerId:'here',entityId:'a'},
    {id:'b1',layerId:'here',entityId:'b'},{id:'b2',layerId:'other',entityId:'b'}
  ]};
  const resolve=target=>relationDisplayBindings(config,relation,{layerId:'here',bindings:{},...target});
  const choose=(sourceDisplayId,targetDisplayId)=>resolve({canvas:{sourceDisplayId,targetDisplayId}});
  const ends=rows=>rows.map(r=>r.nodeDisplayId);
  const build=rows=>referenceDisplay('r','here',rows,randomUUID);
  assert.deepEqual(ends(resolve({})),[undefined,'b1']);
  assert.deepEqual(ends(resolve({bindings:{'["from",0]':'a1'}})),['a1','b1']);
  assert.deepEqual(ends(choose('b1','a2')),['a2','b1']);
  assert.deepEqual(build(choose('b1','a2')).branches.map(b=>[b.role,b.nodeDisplayId]),[['from','a2'],['to','b1']]);
  for(const invalid of [choose('b2','a2'),choose('a2','a2'),resolve({bindings:{'["from",0]':'b1'}})]){
    assert.throws(()=>build(invalid),/具体显示/);
  }
});
