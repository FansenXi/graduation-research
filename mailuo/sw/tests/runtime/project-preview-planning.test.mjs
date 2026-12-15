import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {migrateWorkspaceV2ToV3,decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {prepareRelationDeletionForHistory,previewRelationDeletion} from '../../dist/workspace-commands/src/relation-deletion.js';
import {planNewLayerDisplay} from '../../dist/workspace-commands/src/layer-authoring.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
fixture.formatVersion='0.5.2';
fixture.exchange={format:'mailuo-exchange',version:1};
fixture.views[1].authoredDisplay={format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]};
const workspace=await migrateWorkspaceV2ToV3(fixture);
const op={type:'relation.delete-with-displays',id:'relation:letter',expectedRelationRevision:0};

test('history handoff isolates copies and matches the whole document and operation',async()=>{
  const expected=await previewRelationDeletion(workspace,op);
  assert.equal(expected.canCommit,true);
  let calls=0;
  const result=await prepareRelationDeletionForHistory(workspace,op,async command=>{
    calls++;
    const copy=await previewRelationDeletion(structuredClone(workspace),command);
    assert.deepEqual(copy,{...expected,operation:command});
    copy.baseline.views.length=0;
    copy.candidate.views.length=0;
    copy.changes.length=0;
    assert.deepEqual(await previewRelationDeletion(workspace,command),{...expected,operation:command});
    const edited=await previewRelationDeletion({...workspace,extension:'changed'},command);
    assert.ok(edited.blockers.some(b=>b.kind==='stale-preview'));
    const stale=await previewRelationDeletion(workspace,{...command,expectedRelationRevision:1});
    assert.ok(stale.blockers.some(b=>b.kind==='stale-revision'));
    const changing=structuredClone(workspace),pending=previewRelationDeletion(changing,command);
    changing.views.length=0;
    await assert.rejects(pending,/input changed/);
    command.id='other';
  });
  assert.equal(calls,1);
  assert.deepEqual(result.command,{...op,expectedPreviewSha256:expected.previewSha256});
  const blocked=await prepareRelationDeletionForHistory(workspace,{...op,expectedRelationRevision:1},async()=>assert.fail());
  assert.equal(blocked.summary.canCommit,false);
});

test('new layer displays require a fresh matching upsert and complete participant bindings',async()=>{
  const decoded=await decodeWorkspaceV3(JSON.stringify(workspace)),view=decoded.views[0],graph=decoded.editor.snapshot;
  const display={kind:'node',id:'node:new',layerId:'layer:letters',recordId:'person:new'};
  const record={type:'record.upsert',value:workspace.records[0]};
  assert.throws(()=>planNewLayerDisplay(graph,view,{display,graphOperations:[record]}),/not created/);
  assert.throws(()=>planNewLayerDisplay(graph,view,{display:{...display,recordId:record.value.id},graphOperations:[record]}),/already exists/);
  const relation={type:'relation.upsert',value:{...workspace.relations[0],id:'relation:new'}};
  const edge={kind:'relation',id:'edge:new',layerId:display.layerId,relationId:relation.value.id,branches:[]};
  assert.throws(()=>planNewLayerDisplay(graph,view,{display:edge,graphOperations:[relation]}),/participant and role/);
});
