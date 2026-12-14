import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {decodeWorkspaceV2,decodeWorkspaceV3,migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {prepareAnyWorkspaceBatch as cliBatch} from '../../tools/workspace-batch.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function v2(){
  const raw={...structuredClone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},
    sourceVersions:[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙'}],extra:{keep:true}}],
    citations:[{id:'citation:one',target:{kind:'relation',id:'relation:letter'},status:'unverified',
      locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:1},excerpt:'甲'}}],
    extension:{keep:[null,{source:'原样'}]}};
  raw.records[0].vendor={keep:'记录扩展'};
  raw.views[0].positions['person:a'].vendor={keep:'位置扩展'};
  return raw;
}

test('browser-shared V2 dispatch preserves raw graph, view and evidence resources just like the CLI',async()=>{
  const raw=v2(),original=structuredClone(raw);
  const operations=[{type:'record.upsert',expectedRevision:0,value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'甲修订'}}},
    {type:'view.edit',viewId:'view:layers',operations:[{type:'position.set',id:'person:a',x:31,y:42}]}];
  assert.equal(typeof commands.prepareVersionedWorkspaceBatch,'function','versioned dispatch must be available to browser callers');
  const result=await commands.prepareVersionedWorkspaceBatch(raw,operations),cli=await cliBatch(raw,operations);
  assert.equal(result.workspace.formatVersion,'0.5.2');
  assert.deepEqual(result.workspace.records[0],{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'甲修订'},vendor:{keep:'记录扩展'},revision:1});
  assert.deepEqual(result.workspace.views[0].positions['person:a'],{x:31,y:42,vendor:{keep:'位置扩展'}});
  assert.deepEqual(result.workspace.relations,raw.relations);assert.deepEqual(result.workspace.sources,raw.sources);
  assert.deepEqual(result.workspace.citations,raw.citations);assert.deepEqual(result.workspace.sourceVersions,raw.sourceVersions);
  assert.deepEqual(result.workspace.extension,raw.extension);assert.deepEqual(result.workspace.exchange,raw.exchange);
  assert.deepEqual(result.workspace,cli.workspace);await decodeWorkspaceV2(JSON.stringify(result.workspace));
  assert.deepEqual(raw,original);
});

test('V3 direct deletion keeps pending roles and cited evidence while deleting only the selected record',async()=>{
  const raw=v2();raw.schema.relationTypes[0].roles.recipient={min:1,max:1};raw.schema.relationTypes[0].roles.carrier={min:1,max:1};
  raw.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});raw.relations[0].roles.carrier=['person:c'];
  raw.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters'});
  raw.views[0].authoredDisplay.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  const before=await migrateWorkspaceV2ToV3(raw),saved=structuredClone(before),op=[{type:'record.delete-linked',id:'person:b',expectedRevision:0}];
  const result=await commands.prepareVersionedWorkspaceBatch(before,op),cli=await cliBatch(before,op);
  assert.equal(result.workspace.formatVersion,'0.5.3');assert.equal(result.workspace.records.some(item=>item.id==='person:b'),false);
  assert.deepEqual(result.workspace.relations[0].roles,{sender:['person:a'],recipient:[],author:['person:a'],carrier:['person:c']});
  assert.deepEqual(result.workspace.relations[0].mailuoRelationCompletion.missing,[{role:'recipient',minimum:1,actual:0}]);
  assert.deepEqual(result.workspace.sources,before.sources);assert.deepEqual(result.workspace.citations,before.citations);
  assert.deepEqual(result.workspace.sourceVersions,before.sourceVersions);assert.deepEqual(result.workspace.extension,before.extension);
  assert.deepEqual(result.workspace,cli.workspace);await decodeWorkspaceV3(JSON.stringify(result.workspace));assert.deepEqual(before,saved);
});

test('the shared boundary rejects lossy JavaScript values and protected named snapshots',async()=>{
  const bad=v2();bad.extension.extra=undefined;
  await assert.rejects(commands.prepareVersionedWorkspaceBatch(bad,[{type:'view.edit',viewId:'view:layers',operations:[{type:'position.set',id:'person:a',x:1,y:2}]}]),/JSON|preserv/i);
  const raw=v2();raw.mailuoLocalSnapshot={format:'mailuo-local-snapshot-session',version:1};
  await assert.rejects(commands.prepareVersionedWorkspaceBatch(raw,[{type:'view.edit',viewId:'view:layers',operations:[{type:'position.set',id:'person:a',x:1,y:2}]}]),/snapshot/i);
});

test('the versioned dispatch can be bundled for the browser without node builtins',async()=>{
  await build({entryPoints:[fileURLToPath(new URL('../../packages/workspace-commands/src/versioned-batch.ts',import.meta.url))],
    bundle:true,platform:'browser',format:'esm',write:false,logLevel:'silent'});
});

test('V3 batch validation keeps post-edit metadata and isolates repeated preparations',async()=>{
  const raw=await migrateWorkspaceV2ToV3(v2()),original=structuredClone(raw);
  const operations=[
    {type:'record.upsert',expectedRevision:0,value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'甲修订'}}},
    {type:'view.edit',viewId:'view:layers',operations:[{type:'position.set',id:'person:a',x:31,y:42}]},
    {type:'project.preference.schema-drop-reminder',disabled:true},
  ];
  const first=await commands.prepareVersionedWorkspaceBatch(raw,operations);
  const earlier=structuredClone(first.workspace);
  first.workspace.records[0].fields.name='调用方修改';
  first.workspace.views[0].positions['person:a'].vendor.keep='调用方修改';
  const result=await cliBatch(raw,operations);
  assert.deepEqual(result.workspace,earlier);
  assert.equal(result.workspace.records[0].fields.name,'甲修订');
  assert.deepEqual(result.workspace.views[0].positions['person:a'],{x:31,y:42,vendor:{keep:'位置扩展'}});
  assert.equal(result.workspace.mailuoEditorPreferences.schemaDropReminderDisabled,true);
  await decodeWorkspaceV3(JSON.stringify(result.workspace));
  assert.deepEqual(raw,original);

  const hidden=structuredClone(raw);
  Object.defineProperty(hidden.records[0],'secret',{value:'hidden'});
  await assert.rejects(cliBatch(hidden,operations),/JSON data property/);
  const invalid=structuredClone(raw);
  invalid.records[1].typeId='invalid-type';
  await assert.rejects(cliBatch(invalid,operations));
});

test('structural analysis and emitted view changes preserve positions and isolate their extension data',async()=>{
  for(const mode of ['empty','untouched','moved','replaced']){
    const raw=await migrateWorkspaceV2ToV3(v2()),view=raw.views[0];
    const layer=view.authoredDisplay.layers[0];
    layer.extra={notes:['keep']};
    if(mode==='empty')view.positions={};
    const before=structuredClone(raw);
    const ops=[{type:'layer.visibility.set',id:layer.id,visible:!layer.visible}];
    if(mode==='replaced')ops.push({type:'position.remove',id:'person:a'});
    if(mode==='moved'||mode==='replaced')ops.push({type:'position.set',id:'person:a',x:8,y:6});
    const result=await commands.prepareVersionedWorkspaceBatch(raw,[{type:'view.edit',viewId:view.id,operations:ops}]);
    const change=result.changes.find(x=>x.kind==='view');
    assert.deepEqual(change.before.value,view);
    assert.deepEqual(change.after.value,result.workspace.views[0]);
    const changed=result.workspace.views[0];
    assert.equal(changed.authoredDisplay.layers[0].visible,!layer.visible);
    if(mode==='moved')assert.deepEqual(changed.positions['person:a'],{x:8,y:6,vendor:{keep:'位置扩展'}});
    if(mode==='replaced')assert.deepEqual(changed.positions['person:a'],{x:8,y:6});
    change.before.value.authoredDisplay.layers[0].extra.notes.push('before');
    change.after.value.authoredDisplay.layers[0].extra.notes.push('after');
    assert.deepEqual(changed.authoredDisplay.layers[0].extra,{notes:['keep']});
    assert.deepEqual(raw,before);
  }
});
