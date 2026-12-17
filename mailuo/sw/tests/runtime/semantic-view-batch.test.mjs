import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {convertWorkspaceToCurrentProject} from '../../dist/project-files/src/project-codec.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const primary='legacy-relation:relation:letter';
async function fixture(){
  const w=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  delete w.schema.relationTypes[0].roles.author;delete w.relations[0].roles.author;
  for(const d of w.views[0].authoredDisplay.relationDisplays)d.branches=d.branches.filter(b=>b.role!=='author');
  return migrateWorkspaceV2ToV3(w);
}
const definition={id:'teaching',version:1,roles:{teacher:{min:1,max:1},student:{min:1,max:1}},fields:[]};
const semantic=(id,revision)=>({type:'relation.semantic.upsert',relationId:'relation:letter',expectedRevision:revision,value:{id,relationTypeId:'teaching',schemaVersion:1,roles:{teacher:['person:a'],student:['person:b']},fields:{}}});
const createRelation={type:'relation.upsert',value:{id:'relation:new',typeId:'teaching',schemaVersion:1,roles:{teacher:['person:a'],student:['person:x']},fields:{}}};
const newRecord={type:'record.upsert',value:{id:'person:x',typeId:'fixture.person',schemaVersion:1,fields:{name:'X'}}};
const newNode={type:'node-display.add',id:'node:x:letters',layerId:'layer:letters',recordId:'person:x'};
const display={type:'relation-display.add',id:'display:new',layerId:'layer:letters',relationId:'relation:new',branches:[
  {id:'teacher',role:'teacher',nodeDisplayId:'node:a:letters'},
  {id:'student',role:'student',nodeDisplayId:'node:x:letters'}]};
const operations=[{type:'schema.relation.publish',value:definition},semantic(primary,0),newRecord,createRelation,
  {type:'view.edit',viewId:'view:layers',operations:[newNode,display]}];

test('semantic sync and additions commit together and persist through undo and redo',async t=>{
  const base=await fixture(),before=structuredClone(base);
  const preview=await prepareVersionedWorkspaceBatch(base,operations,{preview:true});
  const result=await prepareVersionedWorkspaceBatch(base,operations);
  assert.deepEqual(preview,result);assert.deepEqual(base,before);
  const views=result.changes.filter(c=>c.kind==='view');assert.equal(views.length,1);
  assert.deepEqual(views[0].before.value,base.views[0]);assert.deepEqual(views[0].after.value,result.workspace.views[0]);
  const config=result.workspace.views[0].authoredDisplay;
  assert.equal(config.relationDisplays.length,3);
  assert.deepEqual(config.relationDisplays[0].branches.map(b=>b.role),['teacher','student']);
  assert.deepEqual(config.extension,base.views[0].authoredDisplay.extension);
  const bytes=await convertWorkspaceToCurrentProject(new TextEncoder().encode(JSON.stringify(base)),{name:'batch',sourceName:'fixture.json'});
  const root=await mkdtemp(join(tmpdir(),'semantic-view-batch-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const authority=new LocalProjectAuthority(root),opened=await authority.open(bytes);
  const commit=(revision,action)=>authority.commit(opened.sessionId,opened.clientId,{expectedRevision:revision,requestId:randomUUID(),action});
  const saved=await commit(0,{kind:'edit',operations});assert.deepEqual(saved.workspace,result.workspace);
  assert.deepEqual((await commit(1,{kind:'undo'})).workspace,base);
  assert.deepEqual((await commit(2,{kind:'redo'})).workspace,result.workspace);
  const restarted=new LocalProjectAuthority(root),client=await restarted.connect(opened.sessionId);
  assert.deepEqual((await restarted.commit(opened.sessionId,client.clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'undo'}})).workspace,base);
});

test('multiple semantic changes and cross-view increments are retained; invalid branches fail atomically',async()=>{
  const base=await fixture();const other=structuredClone(base.views[0]);other.id='other';base.views.push(other);
  const ops=[{type:'schema.relation.publish',value:definition},semantic('semantic:one',0),semantic('semantic:two',1),newRecord,createRelation,
    {type:'view.edit',viewId:'view:layers',operations:[newNode,display]},
    {type:'view.edit',viewId:'other',operations:[newNode,{...display,id:'display:other'}]}];
  const result=await prepareVersionedWorkspaceBatch(base,ops);
  assert.equal(result.changes.filter(c=>c.kind==='view').length,2);
  for(const view of result.workspace.views.filter(view=>view.id!=='view:legacy')){
    assert.equal(view.authoredDisplay.relationDisplays.length,3);
    assert.equal(view.authoredDisplay.relationDisplays[0].branches.length,6);
    assert.deepEqual(view.authoredDisplay.relationDisplays[0].branches.slice(0,2).map(b=>b.id),['sender','recipient']);
  }
  const bad=structuredClone(ops);bad.at(-1).operations[1].branches[0].nodeDisplayId='missing';
  const before=structuredClone(base);
  await assert.rejects(()=>prepareVersionedWorkspaceBatch(base,bad));
  const preview=await prepareVersionedWorkspaceBatch(base,bad,{preview:true});assert.equal(preview.blocked,true);
  assert.deepEqual(preview.workspace,base);assert.deepEqual(base,before);
  await assert.rejects(()=>prepareVersionedWorkspaceBatch(base,[{type:'schema.relation.publish',value:definition},semantic('semantic:one',0),{type:'view.edit',viewId:'other',operations:[{type:'view.setting',key:'authoredDisplay',value:other.authoredDisplay}]}]),/单独提交/);
});

test('semantic removal and an increment share one original-to-final view change',async()=>{
  const base=await fixture();
  const added=(await prepareVersionedWorkspaceBatch(base,[{type:'schema.relation.publish',value:definition},semantic('semantic:one',0)])).workspace;
  const old=structuredClone(added);
  const ops=[{type:'relation.semantic.remove',relationId:'relation:letter',semanticId:primary,expectedRevision:1},
    newRecord,createRelation,{type:'view.edit',viewId:'view:layers',operations:[newNode,display]}];
  const result=await prepareVersionedWorkspaceBatch(added,ops);
  const changes=result.changes.filter(change=>change.kind==='view');assert.equal(changes.length,1);
  assert.deepEqual(changes[0].before.value,old.views[0]);assert.deepEqual(changes[0].after.value,result.workspace.views[0]);
  const displays=result.workspace.views[0].authoredDisplay.relationDisplays;
  assert.equal(displays.length,3);
  assert.ok(displays[0].branches.every(branch=>branch.semanticId==='semantic:one'));
  assert.deepEqual(added,old);
});
