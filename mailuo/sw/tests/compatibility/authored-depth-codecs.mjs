// Run with two built, isolated snapshots: <project-files dist> <V3 workspace dist>.
// The V3 snapshot must also contain the candidate depth command and view-engine changes.
// This probe does not edit the snapshots or create project files on disk.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

const [projectDist,v3Dist]=process.argv.slice(2);
if(!projectDist||!v3Dist)throw Error('usage: node tests/compatibility/authored-depth-codecs.mjs <project-dist> <v3-dist>');
const load=(root,path)=>import(pathToFileURL(join(resolve(root),path)).href);
const project=await load(projectDist,'project-files/src/index.js');
const io=await load(v3Dist,'package-io/src/index.js');
const commands=await load(v3Dist,'workspace-commands/src/index.js');
const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
fixture.schema.relationTypes[0].roles.recipient={min:1,max:1};
fixture.views[0].authoredDisplay.layers[0].mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:-4,future:{keep:['layer']}};
const v2={...fixture,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},unknownRoot:{keep:['root',null]}};
const before=structuredClone(v2),bytes=new TextEncoder().encode(JSON.stringify(v2));

const legacy={...fixture,unknownRoot:{keep:['legacy',null]}};
const legacyBytes=new TextEncoder().encode(JSON.stringify(legacy));
const upgraded=await project.decodeProject(await project.convertWorkspaceToProject(legacyBytes,{name:'旧工作区',sourceName:'legacy.json'}));
assert.equal(upgraded.workspace.formatVersion,'0.5.2');assert.deepEqual(upgraded.workspace.views,legacy.views);
assert.deepEqual(upgraded.workspace.unknownRoot,legacy.unknownRoot);assert.deepEqual(upgraded.resources.get('original/input'),legacyBytes);
const opened=await project.decodeProject(await project.convertWorkspaceToProject(bytes,{name:'兼容性测试',sourceName:'workspace.json'}));
assert.deepEqual(opened.workspace,v2);assert.deepEqual(opened.resources.get('original/input'),bytes);
const changed=structuredClone(v2);changed.views[0].authoredDisplay.layers[0].mailuoLayerDepth.depth=-7;
const projectSaved=await project.encodeProject(await project.replaceProjectWorkspace(opened,new TextEncoder().encode(JSON.stringify(changed))));
const projectReopened=await project.decodeProject(projectSaved);
assert.deepEqual(projectReopened.workspace,changed);assert.deepEqual(projectReopened.resources.get('original/input'),bytes);

const v3=await io.migrateWorkspaceV2ToV3(v2),v3Before=structuredClone(v3);
assert.deepEqual(v3.views,v2.views);assert.deepEqual(v3.unknownRoot,v2.unknownRoot);
assert.deepEqual(await io.migrateWorkspaceV3ToV2(v3),v2);
await assert.rejects(()=>io.decodeWorkspaceV2(JSON.stringify(v3)),/unsupported V2 workspace/);
const v3Archive=await io.encodePackArchiveV3(v3);
assert.deepEqual((await io.decodePackArchiveV3(v3Archive)).raw,v3);
await assert.rejects(()=>io.decodePackArchiveV2(v3Archive),/unsupported V2 archive manifest/);

const plan=await commands.previewNodeDeletionV3(v3,{type:'record.delete-linked',id:'person:b',expectedRevision:0});
assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
const incomplete=(await commands.stageNodeDeletionV3(v3,plan)).workspace;
assert.equal(incomplete.relations[0].mailuoRelationCompletion.status,'incomplete');
assert.deepEqual(incomplete.views[0].authoredDisplay.layers[0].mailuoLayerDepth,v3.views[0].authoredDisplay.layers[0].mailuoLayerDepth);
assert.deepEqual(incomplete.unknownRoot,v3.unknownRoot);
assert.deepEqual((await io.decodePackArchiveV3(await io.encodePackArchiveV3(incomplete))).raw,incomplete);
const incompleteBefore=structuredClone(incomplete);
const depthEdit=await commands.prepareWorkspaceBatchV3(incomplete,[{type:'view.edit',viewId:'view:layers',operations:[
  {type:'layer.depth.set',id:'layer:letters',depth:-12}]}]);
assert.equal(depthEdit.workspace.views[0].authoredDisplay.layers[0].mailuoLayerDepth.depth,-12);
assert.deepEqual(depthEdit.workspace.relations,incomplete.relations);
assert.deepEqual(depthEdit.workspace.sources,incomplete.sources);
assert.deepEqual(depthEdit.workspace.unknownRoot,incomplete.unknownRoot);
assert.deepEqual((await io.decodePackArchiveV3(await io.encodePackArchiveV3(depthEdit.workspace))).raw,depthEdit.workspace);
assert.deepEqual(incomplete,incompleteBefore);
await assert.rejects(()=>io.migrateWorkspaceV3ToV2(incomplete),/incomplete relations/);
// This assertion documents #94 at 82b892a. Update when its V3 support lands.
await assert.rejects(()=>project.convertWorkspaceToProject(new TextEncoder().encode(JSON.stringify(v3)),
  {name:'V3',sourceName:'workspace-v3.json'}),/unsupported source workspace version/);
assert.deepEqual(v2,before);assert.deepEqual(v3,v3Before);
console.log('PASS V2 project, V3 migration, incomplete relation and marked layer depth compatibility');
