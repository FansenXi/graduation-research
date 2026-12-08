import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {migrateWorkspaceV2ToV3,decodePackArchiveV3} from '../../dist/package-io/src/index.js';
import {prepareAnyWorkspaceBatch} from '../../tools/workspace-batch.mjs';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';

globalThis.location={search:'?workspace=test'};
const entry=fileURLToPath(new URL('../fixtures/retired-browser-workspace/workspace.ts',import.meta.url));
const bundle=await build({entryPoints:[entry],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const moduleDir=await mkdtemp(join(tmpdir(),'mailuo-v3-web-')),moduleFile=join(moduleDir,'workspace.mjs');
await writeFile(moduleFile,bundle.outputFiles[0].contents,{flag:'wx'});
const citationBundle=await build({entryPoints:[fileURLToPath(new URL('../fixtures/retired-browser-workspace/citation-workspace.ts',import.meta.url))],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const citationFile=join(moduleDir,'citation-workspace.mjs');await writeFile(citationFile,citationBundle.outputFiles[0].contents,{flag:'wx'});
test.after(async()=>cleanup(moduleDir));
const workspace=await import(pathToFileURL(moduleFile).href);
const citations=await import(pathToFileURL(citationFile).href);
const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
async function sample(){
  const raw={...structuredClone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},
    sourceVersions:[{sourceId:'source:letter',versionId:'old',pages:[{pageId:'p1',text:'甲乙'}]}],
    citations:[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'old',pageId:'p1',excerpt:'甲',range:{start:0,end:1}},status:'unverified'}],
    unknownRoot:{keep:['opaque',null]}};
  raw.schema.relationTypes[0].roles.recipient={min:1,max:1};raw.schema.relationTypes[0].roles.carrier={min:1,max:1};
  raw.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});raw.relations[0].roles.carrier=['person:c'];
  raw.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:220,y:20}});
  raw.views[0].authoredDisplay.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  const v3=await migrateWorkspaceV2ToV3(raw);
  return (await prepareAnyWorkspaceBatch(v3,[{type:'record.delete-linked',id:'person:b',expectedRevision:0}])).workspace;
}
async function cleanup(temp){const path=await realpath(temp),root=await realpath(tmpdir());assert.equal(dirname(path).toLowerCase(),root.toLowerCase());assert.ok(basename(path).startsWith('mailuo-v3-web-'));await rm(path,{recursive:true,force:true});}

test('web V3 load, layer planning, session capture and archive preserve pending relations and citations',async()=>{
  const raw=await sample(),original=structuredClone(raw);
  let ws=await workspace.parseWorkspace(JSON.stringify(raw));
  ws=workspace.stageWorkspaceViewEdit(ws,{type:'layer.depth.set',id:'layer:people',depth:-8});
  const projection=await workspace.captureWorkspaceProjection(ws);
  assert.equal(projection.formatVersion,'0.5.3');assert.equal(projection.graph.revision,ws.editor.snapshot.revision);
  const plan=workspace.planNewWorkspaceLayer(ws,{id:'layer:new',name:'新层',visible:true});
  const added=workspace.stageNewWorkspaceLayer(ws,plan);
  assert.equal(added.view.authoredDisplay.layers.at(-1).mailuoLayerDepth.depth,-13.5);
  assert.equal(projection.view.authoredDisplay.layers.length,2);
  const prepared=await prepareAuthoredSpatial({view:projection.view,snapshot:projection.graph});
  assert.deepEqual(composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:projection.formatVersion==='0.5.3'}).projection.layers.map(item=>item.depth),[0,-8]);
  const saved=workspace.captureLocalWorkspace(added),reopened=workspace.workspaceFromLocalSession(structuredClone(saved));
  const archive=await workspace.encodeWorkspaceArchive(reopened),decoded=(await decodePackArchiveV3(archive)).raw;
  assert.equal(decoded.relations[0].mailuoRelationCompletion.status,'incomplete');
  assert.equal(decoded.views[0].authoredDisplay.layers[1].mailuoLayerDepth.depth,-8);
  assert.equal(decoded.views[0].authoredDisplay.layers.at(-1).mailuoLayerDepth.depth,-13.5);
  assert.deepEqual(decoded.sourceVersions,raw.sourceVersions);assert.deepEqual(decoded.citations,raw.citations);
  assert.deepEqual(decoded.unknownRoot,raw.unknownRoot);assert.deepEqual(raw,original);
});

test('a stale new-layer plan cannot overwrite an intervening layer edit',async()=>{
  const raw=await sample(),ws=await workspace.parseWorkspace(JSON.stringify(raw));
  const plan=workspace.planNewWorkspaceLayer(ws,{id:'layer:new',name:'新层',visible:true});
  const changed=workspace.stageWorkspaceViewEdit(ws,{type:'layer.depth.set',id:'layer:people',depth:-8});
  const before=workspace.captureLocalWorkspace(changed);
  assert.throws(()=>workspace.stageNewWorkspaceLayer(changed,plan),/changed|stale|变化/i);
  assert.deepEqual(workspace.captureLocalWorkspace(changed),before);
  const fresh=workspace.planNewWorkspaceLayer(changed,{id:'layer:new',name:'新层',visible:true});
  const staged=workspace.stageNewWorkspaceLayer(changed,fresh);
  assert.equal(staged.view.authoredDisplay.layers.at(-1).mailuoLayerDepth.depth,-13.5);
});

test('a new V3 workspace can create two distinct layers without first creating nodes',async()=>{
  const empty=await workspace.createEmptyV3Workspace('workspace:empty');
  const first=workspace.stageNewWorkspaceLayer(empty,workspace.planNewWorkspaceLayer(empty,{id:'layer:first',name:'第一层',visible:true}));
  const second=workspace.stageNewWorkspaceLayer(first,workspace.planNewWorkspaceLayer(first,{id:'layer:second',name:'第二层',visible:true}));
  const raw=(await decodePackArchiveV3(await workspace.encodeWorkspaceArchive(second))).raw;
  assert.deepEqual(raw.views[0].authoredDisplay.layers.map(item=>item.mailuoLayerDepth.depth),[0,-5.5]);
  assert.deepEqual(raw.records,[]);assert.deepEqual(raw.relations,[]);
  const undone=workspace.stageWorkspaceViewEdit(first,'undo');
  assert.deepEqual((await decodePackArchiveV3(await workspace.encodeWorkspaceArchive(undone))).raw.views,[]);
  const redone=workspace.stageWorkspaceViewEdit(undone,'redo');
  assert.equal((await decodePackArchiveV3(await workspace.encodeWorkspaceArchive(redone))).raw.views[0].authoredDisplay.layers[0].mailuoLayerDepth.depth,0);
});

test('legacy V2 unknown depth stays opaque and new layers require an explicit copy migration',async()=>{
  const legacy={...structuredClone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  legacy.views[0].authoredDisplay.layers[1].mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:-8};
  const before=structuredClone(legacy),ws=await workspace.parseWorkspace(JSON.stringify(legacy));
  const snapshot=await workspace.captureWorkspaceProjection(ws);assert.equal(snapshot.formatVersion,'0.5.2');
  const prepared=await prepareAuthoredSpatial({view:snapshot.view,snapshot:snapshot.graph});
  assert.deepEqual(composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:snapshot.formatVersion==='0.5.3'}).projection.layers.map(item=>item.depth),[0,-5.5]);
  assert.throws(()=>workspace.planNewWorkspaceLayer(ws,{id:'layer:new',name:'新层',visible:true}),/V3|0\.5\.3/);
  await assert.rejects(workspace.createV3WorkspaceCopy(ws,'workspace:copy'),/depth.*occupied|occupied.*depth/i);
  assert.deepEqual(legacy,before);
});

test('explicit copy migration keeps legacy origin and extensions while preserving the original session',async()=>{
  const legacy={...structuredClone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},vendor:{keep:[null,'unknown']}};
  legacy.views[0].authoredDisplay.layers[0].vendorLayer={keep:true};
  const ws=await workspace.parseWorkspace(JSON.stringify(legacy)),before=workspace.captureLocalWorkspace(ws);
  const migrated=await workspace.createV3WorkspaceCopy(ws,'workspace:copy');
  const exported=await workspace.materializeWorkspace(migrated);
  assert.equal(exported.id,'workspace:copy');assert.equal(exported.formatVersion,'0.5.3');
  assert.deepEqual(exported.vendor,legacy.vendor);assert.deepEqual(exported.views,legacy.views);
  assert.deepEqual(exported.relations,legacy.relations);assert.deepEqual(exported.sources,legacy.sources);
  assert.deepEqual(workspace.captureLocalWorkspace(ws),before);assert.deepEqual(await workspace.materializeWorkspace(ws),legacy);
});

test('V3 export rejects unrepresentable live view data instead of silently dropping it',async()=>{
  const raw=await sample(),ws=await workspace.parseWorkspace(JSON.stringify(raw));
  ws.viewEditor.transact([{type:'view.setting',key:'vendorView',value:{keep:undefined}}]);
  const before=workspace.captureLocalWorkspace(ws);
  await assert.rejects(workspace.encodeWorkspaceArchive(ws),/JSON|preserv|represent/i);
  assert.deepEqual(workspace.captureLocalWorkspace(ws),before);
});

test('an asynchronous citation edit rejects an intervening view change and preserves both sessions',async()=>{
  const raw=await sample(),ws=await workspace.parseWorkspace(JSON.stringify(raw));
  const pending=citations.stageWorkspaceCitationEdit(ws,{type:'source.version.upsert',value:{sourceId:'source:letter',versionId:'new',pages:[{pageId:'p2',text:'甲乙'}]}});
  ws.viewEditor.transact([{type:'position.set',id:'person:a',x:99,y:5}]);
  const changed=workspace.captureLocalWorkspace(ws);
  await assert.rejects(pending,/stale|changed|变化/i);
  assert.deepEqual(workspace.captureLocalWorkspace(ws),changed);
  assert.deepEqual(raw.sourceVersions,[{sourceId:'source:letter',versionId:'old',pages:[{pageId:'p1',text:'甲乙'}]}]);
});

test('a new process reopens a captured V3 session and exports the same depth and evidence',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-v3-web-'));
  try{
    const raw=await sample(),ws=workspace.stageWorkspaceViewEdit(await workspace.parseWorkspace(JSON.stringify(raw)),{type:'layer.depth.set',id:'layer:people',depth:-8});
    const entryFile=join(temp,'workspace.mjs'),sessionFile=join(temp,'session.json');
    await writeFile(entryFile,bundle.outputFiles[0].contents,{flag:'wx'});
    await writeFile(sessionFile,JSON.stringify(workspace.captureLocalWorkspace(ws)),{flag:'wx'});
    const script="import {readFile} from 'node:fs/promises';import {pathToFileURL} from 'node:url';globalThis.location={search:'?workspace=test'};const w=await import(pathToFileURL(process.argv[1]).href);const ws=w.workspaceFromLocalSession(JSON.parse(await readFile(process.argv[2],'utf8')));process.stdout.write(Buffer.from(await w.encodeWorkspaceArchive(ws)).toString('base64'));";
    const child=spawnSync(process.execPath,['--input-type=module','-e',script,entryFile,sessionFile],{encoding:'utf8',maxBuffer:10*1024*1024});
    assert.equal(child.status,0,child.stderr);
    const saved=(await decodePackArchiveV3(Buffer.from(child.stdout,'base64'))).raw;
    assert.equal(saved.relations[0].mailuoRelationCompletion.status,'incomplete');
    assert.equal(saved.views[0].authoredDisplay.layers[1].mailuoLayerDepth.depth,-8);
    assert.deepEqual(saved.sourceVersions,raw.sourceVersions);assert.deepEqual(saved.citations,raw.citations);
  }finally{await cleanup(temp);}
});
