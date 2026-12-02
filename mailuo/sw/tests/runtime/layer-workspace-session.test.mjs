import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {importPack} from '../../dist/package-io/src/index.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import {planSelectedLayerCopy,stageLayerAuthoring,stageSelectedLayerCopy} from '../../dist/workspace-commands/src/index.js';
import {planCanvasNodeCreation} from '../../dist/workspace-commands/src/canvas-node-create.js';

globalThis.location={search:'?workspace=test'};
const bundle=await build({entryPoints:[fileURLToPath(new URL('../fixtures/retired-browser-workspace/workspace.ts',import.meta.url))],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const workspace=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));

test('undoing the first canvas node restores implicit or explicit empty views exactly',()=>{
  for(const implicitView of [true,false]){
    const pack={format:'mailuo-workspace',formatVersion:'0.5.1',id:'workspace:empty',schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],sources:[],views:[]};
    const {editor}=importPack(pack),viewEditor=new ViewEditor({id:'default',positions:{}});
    const initial={id:pack.id,implicitView,editor,view:viewEditor.view,viewEditor,viewEditors:[viewEditor],presentation:{}};
    const original=workspace.serializeWorkspace(initial),counter={value:0};
    const plan=planCanvasNodeCreation(editor,viewEditor,{target:{kind:'initial'},position:{x:12,y:34},name:'首点'},kind=>`${kind}:${++counter.value}`);
    const staged=stageLayerAuthoring(editor,viewEditor,plan.input);
    const created={...initial,implicitView:false,editor:staged.editor,view:staged.viewEditor.view,viewEditor:staged.viewEditor,
      viewEditors:[staged.viewEditor],coordinatedLayerHistory:[{...staged.historyEntry,beforeImplicitView:implicitView,afterImplicitView:false}]};
    const restored=workspace.workspaceFromLocalSession(JSON.parse(JSON.stringify(workspace.captureLocalWorkspace(created))));
    const undone=workspace.stageWorkspaceGraphHistory(restored,'undo');
    assert.deepEqual(workspace.serializeWorkspace(undone),original,`undo must restore the ${implicitView?'implicit':'explicit'} empty view`);
    const redone=workspace.stageWorkspaceGraphHistory(undone,'redo');
    assert.deepEqual(workspace.serializeWorkspace(redone),workspace.serializeWorkspace(created));
  }
});

test('web layer move and removal receive the graph snapshot and have independent undo',()=>{
  const {editor}=importPack(fixture),viewEditor=new ViewEditor(fixture.views[0]);
  const live={id:'workspace:test',implicitView:false,editor,view:viewEditor.view,viewEditor,viewEditors:[viewEditor],presentation:{}};
  const before=editor.exportSession();
  const moved=workspace.stageWorkspaceViewEdit(live,{type:'layer.move',id:'layer:people',index:0});
  assert.deepEqual(moved.view.authoredDisplay.layers.map(layer=>layer.id),['layer:people','layer:letters']);
  assert.deepEqual(moved.editor.exportSession(),before);
  const movedUndo=workspace.stageWorkspaceViewEdit(moved,'undo');
  assert.deepEqual(movedUndo.view,fixture.views[0]);
  assert.deepEqual(workspace.stageWorkspaceViewEdit(movedUndo,'redo').view,moved.view);
  const removed=workspace.stageWorkspaceViewEdit(live,{type:'layer.remove',id:'layer:people'});
  assert.deepEqual(removed.view.authoredDisplay.layers.map(layer=>layer.id),['layer:letters']);
  assert.deepEqual(removed.editor.exportSession(),before);
  assert.deepEqual(workspace.stageWorkspaceViewEdit(removed,'undo').view,fixture.views[0]);
});

test('the real web workspace captures and restores a joint edit with its undo boundary',()=>{
  const {editor}=importPack(fixture),viewEditor=new ViewEditor(fixture.views[0]),other=new ViewEditor(fixture.views[1]);
  const staged=stageLayerAuthoring(editor,viewEditor,{graphOperations:[{type:'record.upsert',value:{
    id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}}}],
    display:{kind:'node',id:'node:c:letters',recordId:'person:c',layerId:'layer:letters'}});
  const live={id:'workspace:test',implicitView:false,editor:staged.editor,view:staged.viewEditor.view,
    viewEditor:staged.viewEditor,viewEditors:[staged.viewEditor,other],presentation:{},coordinatedLayerHistory:[staged.historyEntry]};
  const saved=workspace.captureLocalWorkspace(live);
  assert.deepEqual(saved.coordinatedLayerHistory,[staged.historyEntry]);
  const restored=workspace.workspaceFromLocalSession(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(workspace.captureLocalWorkspace(restored),saved);
  assert.throws(()=>workspace.stageWorkspaceViewEdit(restored,'undo'),/工作区的撤销/);
  const undone=workspace.stageWorkspaceGraphHistory(restored,'undo');
  assert.equal(undone.editor.snapshot.records.has('person:c'),false);
  assert.deepEqual(undone.view,fixture.views[0]);
  assert.deepEqual(undone.viewEditors[1].view,fixture.views[1]);
  const redone=workspace.stageWorkspaceGraphHistory(undone,'redo');
  assert.equal(redone.editor.snapshot.records.get('person:c').fields.name,'丙');
  assert.equal(redone.view.authoredDisplay.nodeDisplays.find(item=>item.id==='node:c:letters').layerId,'layer:letters');
});

test('a copied layer and its independent relation survive cache restore and one coordinated undo',()=>{
  const {editor}=importPack(fixture),viewEditor=new ViewEditor(fixture.views[0]),other=new ViewEditor(fixture.views[1]);
  const counts=new Map(),createId=kind=>{const n=(counts.get(kind)??0)+1;counts.set(kind,n);return `copy:${kind}:${n}`;};
  const preview=planSelectedLayerCopy(viewEditor.view,editor.snapshot,{selectedNodeDisplayIds:['node:a:letters','node:b:letters'],
    targets:[{sourceLayerId:'layer:letters',newLayer:{id:'layer:copy',name:'副本',visible:true}}],citations:[]},createId);
  const staged=stageSelectedLayerCopy(editor,viewEditor,preview,[]);
  const live={id:'workspace:test',implicitView:false,editor:staged.editor,view:staged.viewEditor.view,
    viewEditor:staged.viewEditor,viewEditors:[staged.viewEditor,other],presentation:{},coordinatedLayerHistory:[staged.historyEntry]};
  const saved=JSON.parse(JSON.stringify(workspace.captureLocalWorkspace(live))),restored=workspace.workspaceFromLocalSession(saved);
  assert.ok(restored.editor.snapshot.relations.has('copy:relation:1'));
  assert.ok(restored.view.authoredDisplay.layers.some(layer=>layer.id==='layer:copy'));
  const undone=workspace.stageWorkspaceGraphHistory(restored,'undo');
  assert.equal(undone.editor.snapshot.relations.has('copy:relation:1'),false);
  assert.deepEqual(undone.view,fixture.views[0]);assert.deepEqual(undone.viewEditors[1].view,fixture.views[1]);
  const redone=workspace.stageWorkspaceGraphHistory(undone,'redo');
  assert.ok(redone.editor.snapshot.relations.has('copy:relation:1'));
  assert.ok(redone.view.authoredDisplay.layers.some(layer=>layer.id==='layer:copy'));
});
