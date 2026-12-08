import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import * as io from '../../dist/package-io/src/index.js';
import * as views from '../../dist/view-engine/src/index.js';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
import {prepareAnyWorkspaceBatch} from '../../tools/workspace-batch.mjs';
import {planSelectedLayerCopy,stageSelectedLayerCopy} from '../../dist/workspace-commands/src/index.js';
import {convertWorkspaceToProject,decodeProject,encodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=structuredClone, enc=new TextEncoder();
const marker=(depth,extra={})=>({format:'mailuo-authored-layer-depth',version:1,depth,...extra});
const depthOp=depth=>[{type:'view.edit',viewId:'view:layers',operations:[{type:'layer.depth.set',id:'layer:people',depth}]}];
const layer=w=>w.views[0].authoredDisplay.layers.find(item=>item.id==='layer:people');
const v2=()=>({...clone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}});
const digest=value=>createHash('sha256').update(value).digest('hex');

test('legacy depths stay opaque and cannot be authored by either command or generic view replacement',async()=>{
  const old=v2(),before=clone(old);layer(old).mailuoLayerDepth=marker(-8,{vendor:{keep:true}});
  const oldWithField=clone(old),decoded=await io.decodeWorkspaceV2(JSON.stringify(old));
  const prepared=await prepareAuthoredSpatial({view:old.views[0],snapshot:decoded.editor.snapshot});
  assert.deepEqual(composePreparedAuthoredSpatial(prepared).projection.layers.map(item=>item.depth),[0,-5.5],'opaque V2 field is ignored and depth derives from author order');
  assert.deepEqual(composePreparedAuthoredSpatial(prepared,{layerDepths:new Map([['layer:people',-3]])}).projection.layers.map(item=>item.depth),[0,-3]);
  await assert.rejects(prepareAnyWorkspaceBatch(old,depthOp(-4)),/V3|0\.5\.3/i);
  await assert.rejects(io.migrateWorkspaceV2ToV3(old),/depth.*occupied|occupied.*depth/i);
  assert.deepEqual(old,oldWithField);
  const next=clone(before.views[0].authoredDisplay);next.layers[1].mailuoLayerDepth=marker(-4);
  await assert.rejects(prepareAnyWorkspaceBatch(before,[{type:'view.edit',viewId:'view:layers',operations:[{type:'view.setting',key:'authoredDisplay',value:next}]}]),/depth.*V3|V3.*depth/i);
  const editor=new views.ViewEditor(before.views[0]);
  assert.throws(()=>editor.transact([{type:'layer.depth.set',id:'layer:people',depth:-4}],decoded.editor.snapshot),/V3|0\.5\.3/i);
});

test('validated V3 depth round trips, follows IDs across reorder and visibility, and cannot silently downgrade',async()=>{
  const legacy=v2(),legacyBefore=clone(legacy),v3=await io.migrateWorkspaceV2ToV3(legacy);
  v3.extra={nested:['keep',null]};
  const changed=(await prepareAnyWorkspaceBatch(v3,depthOp(-8))).workspace;
  layer(changed).mailuoLayerDepth.vendor={future:['keep']};
  const decoded=await io.decodeWorkspaceV3(JSON.stringify(changed));
  const prepared=await prepareAuthoredSpatial({view:changed.views[0],snapshot:decoded.editor.snapshot});
  assert.deepEqual(composePreparedAuthoredSpatial(prepared).projection.layers.map(item=>item.depth),[0,-5.5],'unselected policy treats fields as opaque and derives depth from author order');
  const project=composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:true});
  assert.deepEqual(project.projection.layers.map(item=>[item.id,item.depth]),[['layer:letters',0],['layer:people',-8]]);
  assert.equal(project.projection.nodes.find(item=>item.kind==='aggregate'&&item.displayId==='display:letter:people').position[2],-8);
  const hidden=composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:true,sessionHiddenLayerIds:new Set(['layer:people'])});
  assert.equal(hidden.projection.layers.find(item=>item.id==='layer:people').depth,-8);
  const reordered=clone(changed.views[0]);reordered.authoredDisplay.layers.reverse();
  const again=await prepareAuthoredSpatial({view:reordered,snapshot:decoded.editor.snapshot});
  assert.deepEqual(composePreparedAuthoredSpatial(again,{useAuthoredLayerDepth:true}).projection.layers.map(item=>[item.id,item.depth]),[['layer:people',-8],['layer:letters',0]]);
  const archive=await io.encodePackArchiveV3(changed);
  assert.deepEqual((await io.decodePackArchiveV3(archive)).raw,changed);
  await assert.rejects(io.migrateWorkspaceV3ToV2(changed),/depth/i);
  await assert.rejects(io.decodeWorkspaceV2(JSON.stringify(changed)),/unsupported V2/);
  assert.throws(()=>io.importPack(changed),/unsupported package/);
  const bad=clone(changed);layer(bad).mailuoLayerDepth.depth='bad';
  await assert.rejects(io.decodeWorkspaceV3(JSON.stringify(bad)),/depth/i);
  const future=clone(changed);layer(future).mailuoLayerDepth.version=2;
  await assert.rejects(io.decodeWorkspaceV3(JSON.stringify(future)),/depth/i);
  assert.deepEqual(legacy,legacyBefore);
});

test('a newly created V3 layer gets an explicit distinct depth without rewriting existing layers',()=>{
  const config=clone(fixture.views[0].authoredDisplay),before=clone(config);
  const next=views.createAuthoredLayerWithDepth(config,{id:'layer:new',name:'新层',visible:true});
  assert.deepEqual(next.layers.slice(0,2),before.layers);
  assert.equal(next.layers.at(-1).mailuoLayerDepth.depth,-5.5);
  const reordered=clone(next);reordered.layers.reverse();
  const next2=views.createAuthoredLayerWithDepth(reordered,{id:'layer:next',name:'再一层',visible:true});
  assert.equal(next2.layers.at(-1).mailuoLayerDepth.depth,-11);
  assert.throws(()=>views.createAuthoredLayerWithDepth(next,{id:'layer:new',name:'重复',visible:true}),/duplicate|already/i);
  assert.throws(()=>views.createAuthoredLayerWithDepth(next,{id:'layer:x',name:'坏间距',visible:true},{spacing:0}),/spacing/i);
  assert.deepEqual(config,before);
});

test('a V3 generic view replacement cannot silently add a layer without depth',async()=>{
  const raw=await io.migrateWorkspaceV2ToV3(v2()),decoded=await io.decodeWorkspaceV3(JSON.stringify(raw));
  const editor=new views.ViewEditor(raw.views[0]),config=clone(raw.views[0].authoredDisplay),before=editor.view;
  config.layers.push({id:'layer:unplanned',name:'未规划',visible:true});
  assert.throws(()=>editor.transact([{type:'view.setting',key:'authoredDisplay',value:config}],decoded.editor.snapshot,
    {authoredLayerDepth:'v3'}),/new layer.*depth|depth.*required/i);
  assert.deepEqual(editor.view,before);
});

test('copying displays to a planned V3 layer commits its new depth as one view change',async()=>{
  const original=await io.migrateWorkspaceV2ToV3(v2()),decoded=await io.decodeWorkspaceV3(JSON.stringify(original));
  const config=original.views[0].authoredDisplay;
  const added=views.createAuthoredLayerWithDepth(config,{id:'layer:copy',name:'副本',visible:true}).layers.at(-1);
  let id=0;
  const plan=planSelectedLayerCopy(original.views[0],decoded.editor.snapshot,{selectedNodeDisplayIds:['node:a:letters'],
    targets:[{sourceLayerId:'layer:letters',newLayer:added}],citations:[]},kind=>`copy:${kind}:${++id}`);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const viewEditor=new views.ViewEditor(original.views[0]);
  assert.throws(()=>stageSelectedLayerCopy(decoded.editor,viewEditor,plan,[]),/depth.*V3|V3.*depth/i);
  const staged=stageSelectedLayerCopy(decoded.editor,viewEditor,plan,[],{authoredLayerDepth:'v3'});
  assert.equal(staged.viewEditor.view.authoredDisplay.layers.at(-1).mailuoLayerDepth.depth,-5.5);
  const result=(await prepareAnyWorkspaceBatch(original,plan.operations)).workspace;
  assert.deepEqual(result.views[0],staged.viewEditor.view);assert.deepEqual(result.relations,original.relations);
  assert.deepEqual(result.sources,original.sources);
});

test('a copied old project saves V3 depth and an incomplete relation together with original resources',async()=>{
  const old=clone(fixture);old.schema.relationTypes[0].roles.recipient={min:1,max:1};
  old.schema.relationTypes[0].roles.carrier={min:1,max:1};
  old.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  old.relations[0].roles.carrier=['person:c'];
  old.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:220,y:20}});
  old.views[0].authoredDisplay.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  old.citations=[{id:'cite:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'12'}}];
  old.vendor={nested:['keep',null]};const input=enc.encode(JSON.stringify(old)),inputHash=digest(input);
  const originalProject=await decodeProject(await convertWorkspaceToProject(input,{name:'旧项目',sourceName:'old.json'}));
  const originalProjectBytes=await encodeProject(originalProject),sourceHash=digest(originalProjectBytes);
  const attachment=Uint8Array.of(0,255,17,42);
  originalProject.manifest.resources.push({kind:'vendor-data',path:'extensions/opaque.bin',size:attachment.length,sha256:digest(attachment),required:false});
  originalProject.resources.set('extensions/opaque.bin',attachment);
  const migrated=await io.migrateWorkspaceV2ToV3(originalProject.workspace);
  const withDepth=(await prepareAnyWorkspaceBatch(migrated,depthOp(-8))).workspace;
  const pending=(await prepareAnyWorkspaceBatch(withDepth,[{type:'record.delete-linked',id:'person:b',expectedRevision:0}])).workspace;
  assert.equal(pending.relations[0].mailuoRelationCompletion.status,'incomplete');
  const bytes=await encodeProject(await replaceProjectWorkspace(originalProject,enc.encode(JSON.stringify(pending))));
  const reopened=await decodeProject(bytes);
  assert.equal(layer(reopened.workspace).mailuoLayerDepth.depth,-8);
  assert.deepEqual(reopened.workspace.relations,pending.relations);assert.deepEqual(reopened.workspace.sources,old.sources);
  assert.deepEqual(reopened.workspace.citations,old.citations);assert.deepEqual(reopened.workspace.vendor,old.vendor);
  assert.deepEqual(reopened.resources.get('original/input'),input);assert.deepEqual(reopened.resources.get('extensions/opaque.bin'),attachment);
  assert.equal(digest(input),inputHash);assert.equal(digest(originalProjectBytes),sourceHash);
  await assert.rejects(io.migrateWorkspaceV3ToV2(reopened.workspace),/incomplete|depth/i);
});
