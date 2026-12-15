import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {access,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {importPack,migrateWorkspaceV2ToV3,decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';
import {ViewEditor,diagnoseAuthoredDisplay} from '../../dist/view-engine/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {createWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';
import {prepareAnyWorkspaceBatch} from '../../tools/workspace-batch.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const projectId='project:one',workspaceVersion='0.5.1';
function setup({withRelations=true}={}){
  const workspace=structuredClone(fixture);
  workspace.views[0].authoredDisplay.layers.push({id:'layer:manuscript',name:'手稿',visible:true});
  if(!withRelations) workspace.views[0].authoredDisplay.relationDisplays=[];
  const {editor}=importPack(workspace);
  return {workspace,graph:editor.snapshot,viewEditor:new ViewEditor(workspace.views[0])};
}
const targets=[{id:'node:a:letters',targetLayerId:'layer:manuscript',x:210,y:30},
  {id:'node:b:letters',targetLayerId:'layer:manuscript',x:310,y:30}];
function expectedView(before){
  const expected=structuredClone(before);
  for(const [id,x] of [['node:a:letters',210],['node:b:letters',310]]){
    const item=expected.authoredDisplay.nodeDisplays.find(node=>node.id===id);
    item.layerId='layer:manuscript';item.position={x,y:30};item.fixed=true;
  }
  return expected;
}
function controller(){
  assert.equal(typeof commands.CutClipboardController,'function','cut clipboard controller must be exported');
  return new commands.CutClipboardController();
}
function cut(clipboard,s,ids=['node:a:letters','node:b:letters']){
  return clipboard.cut({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,displayIds:ids});
}
function preview(clipboard,s,items=targets,extra={}){
  return clipboard.previewPaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,targets:items,...extra});
}

test('cut only marks the selected instances and cancellation leaves data and history unchanged',()=>{
  const s=setup(),clipboard=controller(),before=s.viewEditor.exportSession(),graph=structuredClone(s.graph);
  const marked=cut(clipboard,s);
  assert.deepEqual(marked.displayIds,['node:a:letters','node:b:letters']);
  assert.deepEqual(s.viewEditor.exportSession(),before);assert.deepEqual(s.graph,graph);
  assert.deepEqual(clipboard.selection.displayIds,marked.displayIds);
  clipboard.cancel();assert.equal(clipboard.selection,null);
  assert.deepEqual(s.viewEditor.exportSession(),before);assert.deepEqual(s.graph,graph);
});

test('multi-cut previews final relationship effects and stages one undoable transaction',()=>{
  const s=setup({withRelations:false}),clipboard=controller(),before=s.viewEditor.exportSession(),graph=structuredClone(s.graph);
  cut(clipboard,s);const plan=preview(clipboard,s);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  assert.deepEqual(plan.relations,[],'an isolated cut has no relation display to preview');
  assert.equal(plan.command.type,'view.edit');assert.equal(plan.command.viewId,'view:layers');
  const staged=clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan});
  assert.deepEqual(s.viewEditor.exportSession(),before,'staging must not mutate the live view');
  assert.deepEqual(s.graph,graph);assert.deepEqual(staged.viewEditor.view,expectedView(before.current));
  assert.equal(staged.viewEditor.exportSession().past.length,before.past.length+1);
  assert.ok(clipboard.selection,'the mark remains until the caller confirms publication');
  assert.equal(staged.viewEditor.undo(),true);assert.deepEqual(staged.viewEditor.view,before.current);
  assert.equal(staged.viewEditor.redo(),true);assert.deepEqual(staged.viewEditor.view,expectedView(before.current));
  assert.throws(()=>clipboard.confirmPaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,receipt:staged.receipt}),/match/i);
  assert.ok(clipboard.selection,'failed publication must leave the cut mark available');
  clipboard.confirmPaste({projectId,workspaceVersion,viewEditor:staged.viewEditor,graph:s.graph,receipt:staged.receipt});
  assert.equal(clipboard.selection,null);
});

test('single cut within a layer preserves position metadata and does not affect other displays',()=>{
  const s=setup(),original=s.viewEditor.view;
  original.authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').position.note={retain:true};
  s.viewEditor=new ViewEditor(original);
  const clipboard=controller();cut(clipboard,s,['node:a:letters']);
  const plan=preview(clipboard,s,[{id:'node:a:letters',targetLayerId:'layer:letters',x:55,y:65}]);
  const staged=clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan});
  const expected=structuredClone(original),node=expected.authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters');
  node.position={x:55,y:65,note:{retain:true}};node.fixed=true;
  assert.deepEqual(staged.viewEditor.view,expected);
  assert.equal(staged.viewEditor.undo(),true);assert.deepEqual(staged.viewEditor.view,original);
});

test('moving to another layer retains unknown position metadata',()=>{
  const s=setup({withRelations:false}),original=s.viewEditor.view;
  original.authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').position.note={retain:true};
  s.viewEditor=new ViewEditor(original);
  const clipboard=controller();cut(clipboard,s,['node:a:letters']);
  const plan=preview(clipboard,s,[targets[0]]);
  const staged=clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan});
  const expected=structuredClone(original),node=expected.authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters');
  node.layerId='layer:manuscript';node.position={x:210,y:30,note:{retain:true}};node.fixed=true;
  assert.deepEqual(staged.viewEditor.view,expected);
});

test('a cross-layer cut is refused instead of rewriting relation branches',()=>{
  const s=setup(),clipboard=controller(),before=s.viewEditor.exportSession();cut(clipboard,s,['node:a:letters']);
  const plan=preview(clipboard,s,[targets[0]]);
  assert.deepEqual(plan.relations[0].beforeLayerIds,['layer:letters']);
  assert.deepEqual(plan.relations[0].afterLayerIds,['layer:manuscript','layer:letters']);
  assert.equal(plan.canCommit,false,'the preview itself must surface the structural conflict');
  assert.ok(plan.conflicts.some(item=>item.kind==='relation-display-layer-mismatch'
    && item.displayId==='display:letter:letters'&&item.relationId==='relation:letter'
    && item.affectedBranchIds.slice().sort().join(',')==='author,sender'
    && !item.affectedBranchIds.includes('recipient')
    && item.afterLayerIds.includes('layer:manuscript')));
  assert.throws(()=>clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan}),
    /unresolved conflicts/i);
  assert.deepEqual(s.viewEditor.exportSession(),before,'a refused cut leaves the live view untouched');
  assert.deepEqual(s.viewEditor.view.authoredDisplay.relationDisplays,s.workspace.views[0].authoredDisplay.relationDisplays);
  // Historical data with the same shape remains readable and diagnosed, and is never repaired automatically.
  const legacy=structuredClone(s.workspace.views[0]);
  legacy.authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').layerId='layer:manuscript';
  const issues=diagnoseAuthoredDisplay(legacy.authoredDisplay);
  assert.ok(issues.some(issue=>issue.reason==='relation-display-layer-mismatch'&&issue.nodeDisplayId==='node:a:letters'));
  const projected=projectAuthoredView(legacy,s.graph);
  assert.equal(projected.status,'authored');
  const branch=projected.projection.edges.find(edge=>edge.displayId==='display:letter:letters'&&edge.branchId==='sender');
  assert.equal(branch.participantId,'person:a');
  assert.equal(legacy.authoredDisplay.relationDisplays[0].branches.length,s.workspace.views[0].authoredDisplay.relationDisplays[0].branches.length);
});

test('changing only layer visibility after cutting keeps the marked selection usable',()=>{
  const s=setup({withRelations:false}),clipboard=controller();cut(clipboard,s,['node:a:letters']);
  const config=s.viewEditor.view.authoredDisplay;config.layers.find(layer=>layer.id==='layer:people').visible=false;
  s.viewEditor.transact([{type:'view.setting',key:'authoredDisplay',value:config}],s.graph);
  const plan=preview(clipboard,s,[targets[0]]);
  assert.equal(plan.canCommit,true);assert.ok(clipboard.selection);
  const staged=clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan});
  assert.equal(staged.viewEditor.view.authoredDisplay.layers.find(layer=>layer.id==='layer:people').visible,false);
});

test('duplicate targets, invalid batches and policy conflicts leave the source and mark intact',()=>{
  const s=setup(),clipboard=controller(),before=s.viewEditor.exportSession();cut(clipboard,s);
  const duplicate=preview(clipboard,s,[targets[0],{id:'node:b:letters',targetLayerId:'layer:people',x:3,y:4}]);
  assert.equal(duplicate.canCommit,false);assert.ok(duplicate.conflicts.some(c=>c.kind==='duplicate-node-display'));
  assert.throws(()=>clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:duplicate}),/conflict|unresolved/i);
  const firstBlocked=preview(clipboard,s,[{id:'node:a:letters',targetLayerId:'layer:people',x:1,y:2},targets[1]]);
  assert.deepEqual(firstBlocked.uninspectedDisplayIds,[]);assert.equal(firstBlocked.nodes.length,2);
  assert.throws(()=>preview(clipboard,s,[targets[0]]),/target|selected/i);
  assert.throws(()=>preview(clipboard,s,[targets[0],{...targets[1],x:NaN}]),/finite/i);
  assert.throws(()=>clipboard.previewPaste({projectId:'another-project',workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,targets}),/project/i);
  const denied=preview(clipboard,s,[targets[0],{id:'node:b:letters',targetLayerId:'layer:letters',x:3,y:4}],
    {policy:{allowedRelationTypes:()=>[]}});
  assert.equal(denied.canCommit,false);assert.ok(denied.conflicts.some(c=>c.kind==='relation-type-not-permitted'));
  assert.deepEqual(s.viewEditor.exportSession(),before);assert.ok(clipboard.selection);
});

test('group policy checks the final arrangement rather than a transient cross-layer state',()=>{
  const s=setup({withRelations:false}),clipboard=controller();cut(clipboard,s);
  const plan=preview(clipboard,s,targets,{policy:{allowedRelationTypes:()=>[]}});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const staged=clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan});
  assert.deepEqual(staged.viewEditor.view,expectedView(s.viewEditor.view));
});

test('a move policy adds its own conflict but never overrides the structural relation rule',()=>{
  const s=setup(),clipboard=controller(),before=s.viewEditor.exportSession();cut(clipboard,s,['node:a:letters']);
  const plan=preview(clipboard,s,[targets[0]],{policy:{allowedRelationTypes:()=>[]}});
  assert.equal(plan.canCommit,false);
  assert.ok(plan.conflicts.some(item=>item.kind==='relation-display-layer-mismatch'));
  assert.ok(plan.conflicts.some(item=>item.kind==='relation-type-not-permitted'),
    'an explicit policy conflict is reported in addition to the structural conflict');
  assert.throws(()=>clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan}),
    /unresolved conflicts/i);
  assert.deepEqual(s.viewEditor.exportSession(),before);assert.ok(clipboard.selection);
});

test('a transition that would collapse to one layer is reported without being removed',()=>{
  const s=setup(),view=s.viewEditor.view;
  view.authoredDisplay.transitions=[{id:'route:b',upperNodeDisplayId:'node:b:people',lowerNodeDisplayId:'node:b:letters'}];
  s.viewEditor=new ViewEditor(view);
  const clipboard=controller();cut(clipboard,s,['node:b:letters']);
  const plan=preview(clipboard,s,[{id:'node:b:letters',targetLayerId:'layer:people',x:3,y:4,duplicate:'keep-both'}]);
  assert.equal(plan.canCommit,false);assert.ok(plan.conflicts.some(item=>item.kind==='transition-same-layer'));
  assert.deepEqual(plan.conflicts.find(item=>item.kind==='transition-same-layer').choices,['remove-transition','cancel']);
  assert.throws(()=>clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan}),/conflict/i);
  assert.deepEqual(s.viewEditor.view,view);assert.ok(clipboard.selection);
});

test('selection from multiple layers preserves other displays and their relationships',()=>{
  const s=setup({withRelations:false}),clipboard=controller(),before=s.viewEditor.view;
  cut(clipboard,s,['node:a:letters','node:b:people']);
  const plan=preview(clipboard,s,[targets[0],{id:'node:b:people',targetLayerId:'layer:letters',x:5,y:6,duplicate:'keep-both'}]);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const staged=clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan});
  const expected=structuredClone(before),a=expected.authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters');
  const b=expected.authoredDisplay.nodeDisplays.find(n=>n.id==='node:b:people');
  a.layerId='layer:manuscript';a.position={x:210,y:30};a.fixed=true;
  b.layerId='layer:letters';b.position={x:5,y:6};b.fixed=true;
  assert.deepEqual(staged.viewEditor.view,expected);assert.equal(plan.relations.length,0);
  assert.equal(staged.viewEditor.undo(),true);assert.deepEqual(staged.viewEditor.view,before);
});

test('one cut undo does not split an earlier coordinated graph and view edit',()=>{
  const s=setup({withRelations:false}),graphEditor=importPack(s.workspace).editor;
  const joint=commands.stageLayerAuthoring(graphEditor,s.viewEditor,{graphOperations:[{type:'record.upsert',value:{
    id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}}}],
    display:{kind:'node',id:'node:c:letters',recordId:'person:c',layerId:'layer:letters'}});
  s.viewEditor=joint.viewEditor;s.graph=joint.editor.snapshot;
  const jointView=s.viewEditor.view,clipboard=controller();cut(clipboard,s,['node:a:letters']);
  const plan=preview(clipboard,s,[targets[0]]);
  const staged=clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan});
  assert.doesNotThrow(()=>commands.assertIndependentViewHistory(joint.editor,staged.viewEditor,[joint.historyEntry],'undo'));
  assert.equal(staged.viewEditor.undo(),true);assert.deepEqual(staged.viewEditor.view,jointView);
  assert.throws(()=>commands.assertIndependentViewHistory(joint.editor,staged.viewEditor,[joint.historyEntry],'undo'),/together|joint/i);
});

test('cut and preview are bound to their source identity and preview revision',()=>{
  const s=setup(),clipboard=controller();cut(clipboard,s);const plan=preview(clipboard,s);
  const changedGraph=structuredClone(s.graph);changedGraph.revision++;
  changedGraph.records.get('person:a').fields.name='并发修改';
  assert.throws(()=>clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:changedGraph,preview:plan}),/stale|changed/i);
  assert.throws(()=>clipboard.previewPaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:changedGraph,targets}),/record changed/i);
  const changedKeys=structuredClone(s.graph),source=changedKeys.sources.get('source:letter');
  changedKeys.sources.delete('source:letter');changedKeys.sources.set('source:other',source);
  assert.throws(()=>clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:changedKeys,preview:plan}),/stale|changed/i);
  const changedView=ViewEditor.restoreSession(s.viewEditor.exportSession());
  changedView.transact([{type:'position.set',id:'person:a',x:4,y:5}]);
  assert.throws(()=>clipboard.stagePaste({projectId,workspaceVersion,viewEditor:changedView,graph:s.graph,preview:plan}),/stale|changed/i);
  assert.ok(clipboard.selection);
  const altered=s.viewEditor.view;altered.authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters').layerId='layer:people';
  assert.throws(()=>clipboard.previewPaste({projectId,workspaceVersion,viewEditor:new ViewEditor(altered),graph:s.graph,targets}),/changed|stale/i);
  const otherView=s.viewEditor.view;otherView.id='view:other';
  assert.throws(()=>clipboard.previewPaste({projectId,workspaceVersion,viewEditor:new ViewEditor(otherView),graph:s.graph,targets}),/view/i);
});

test('unsupported 0.5.4 is rejected without changing the pending cut or view',()=>{
  const s=setup(),clipboard=controller(),before=s.viewEditor.exportSession();
  assert.throws(()=>clipboard.cut({projectId,workspaceVersion:'0.5.4',viewEditor:s.viewEditor,graph:s.graph,
    displayIds:['node:a:letters']}),/unsupported workspace version/i);
  assert.equal(clipboard.selection,null);cut(clipboard,s);const plan=preview(clipboard,s);
  assert.throws(()=>clipboard.previewPaste({projectId,workspaceVersion:'0.5.4',viewEditor:s.viewEditor,graph:s.graph,targets}),/unsupported workspace version/i);
  assert.throws(()=>clipboard.stagePaste({projectId,workspaceVersion:'0.5.4',viewEditor:s.viewEditor,graph:s.graph,preview:plan}),/unsupported workspace version/i);
  assert.deepEqual(s.viewEditor.exportSession(),before);assert.ok(clipboard.selection);
});

test('a V3 cut moves the same appearances, retaining their saved layer depths and evidence',async()=>{
  const s=setup({withRelations:false}),legacy={...s.workspace,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},
    citations:[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'12'}}]};
  const w=await migrateWorkspaceV2ToV3(legacy);
  w.views[0].authoredDisplay.layers.find(item=>item.id==='layer:people').mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:-8};
  const before=structuredClone(w),decoded=await decodeWorkspaceV3(JSON.stringify(w)),graph=decoded.editor.snapshot;
  const viewEditor=new ViewEditor(w.views[0]),clipboard=controller(),version='0.5.3';
  clipboard.cut({projectId,workspaceVersion:version,viewEditor,graph,displayIds:['node:a:letters','node:b:letters']});
  const plan=clipboard.previewPaste({projectId,workspaceVersion:version,viewEditor,graph,targets});
  assert.equal(plan.canCommit,true);
  const staged=clipboard.stagePaste({projectId,workspaceVersion:version,viewEditor,graph,preview:plan});
  const result=(await prepareAnyWorkspaceBatch(w,[plan.command])).workspace;
  assert.deepEqual(result.views[0],staged.viewEditor.view);
  assert.equal(result.views[0].authoredDisplay.layers.find(item=>item.id==='layer:people').mailuoLayerDepth.depth,-8);
  assert.deepEqual(result.relations,before.relations);assert.deepEqual(result.sources,before.sources);assert.deepEqual(result.citations,before.citations);
  assert.deepEqual(w,before);
});

test('T-CUT-01 a partial cross-layer cut is refused by preview before staging',()=>{
  const s=setup(),clipboard=controller(),before=s.viewEditor.exportSession();
  cut(clipboard,s,['node:a:letters']);
  const plan=preview(clipboard,s,[targets[0]]);
  assert.equal(plan.canCommit,false);
  const conflict=plan.conflicts.find(item=>item.kind==='relation-display-layer-mismatch');
  assert.ok(conflict);
  assert.equal(conflict.displayId,'display:letter:letters');
  assert.equal(conflict.relationId,'relation:letter');
  assert.ok(conflict.affectedBranchIds.includes('sender'));
  assert.throws(()=>clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan}),
    /unresolved conflicts/i);
  assert.deepEqual(s.viewEditor.exportSession(),before);
  assert.ok(clipboard.selection);
});

test('T-CUT-02 moving every branch is still refused when the relation display stays in the old layer',()=>{
  const s=setup(),clipboard=controller(),before=s.viewEditor.exportSession();
  cut(clipboard,s,['node:a:letters','node:b:letters']);
  const plan=preview(clipboard,s,[targets[0],targets[1]]);
  assert.equal(plan.canCommit,false);
  assert.ok(plan.conflicts.some(item=>item.kind==='relation-display-layer-mismatch'
    && item.displayId==='display:letter:letters'
    && item.afterLayerIds.includes('layer:manuscript')));
  assert.throws(()=>clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan}),
    /unresolved conflicts/i);
  assert.deepEqual(s.viewEditor.exportSession(),before,'no branch is rewritten and no relation is silently repaired');
  assert.deepEqual(s.viewEditor.view.authoredDisplay.relationDisplays,s.workspace.views[0].authoredDisplay.relationDisplays);
});

test('V2 dispatch retains the actual workspace version and exchange resources',async()=>{
  const s=setup({withRelations:false}),clipboard=controller(),v2='0.5.2';
  clipboard.cut({projectId,workspaceVersion:v2,viewEditor:s.viewEditor,graph:s.graph,displayIds:['node:a:letters','node:b:letters']});
  const plan=clipboard.previewPaste({projectId,workspaceVersion:v2,viewEditor:s.viewEditor,graph:s.graph,targets});
  const input={...s.workspace,formatVersion:v2,exchange:{format:'mailuo-exchange',version:1},extra:{untouched:true}};
  const result=await prepareAnyWorkspaceBatch(input,[plan.command]);
  assert.equal(result.workspace.formatVersion,v2);assert.deepEqual(result.workspace.exchange,input.exchange);
  assert.deepEqual(result.workspace.extra,input.extra);assert.deepEqual(result.workspace.views[0],expectedView(s.viewEditor.view));
  const v3=await prepareAnyWorkspaceBatch({...input,formatVersion:'0.5.3'},[plan.command]);
  assert.equal(v3.workspace.formatVersion,'0.5.3');assert.deepEqual(v3.workspace.views[0],expectedView(s.viewEditor.view));
  assert.deepEqual(v3.workspace.exchange,input.exchange);assert.deepEqual(v3.workspace.extra,input.extra);
  await assert.rejects(prepareAnyWorkspaceBatch({...input,formatVersion:'0.5.4'},[plan.command]),/unsupported/i);
});

test('generic V3 view edits preserve a real incomplete relation and its evidence',async()=>{
  const w=setup().workspace;w.formatVersion='0.5.2';
  const entry=(path,bytes)=>({path,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')});
  const manifest=entry('manifest.json',Buffer.from('{"synthetic":true}')),attachment=entry('evidence/original.bin',Buffer.from([0,255,3]));
  w.exchange={format:'mailuo-exchange',version:1,directory:{kind:'directory',directories:['evidence'],files:[manifest,attachment],manifestSha256:manifest.sha256}};
  w.schema.relationTypes[0].roles.recipient={min:1,max:1};w.schema.relationTypes[0].roles.carrier={min:1,max:1};
  w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  w.relations[0].roles.carrier=['person:c'];
  const config=w.views[0].authoredDisplay;
  config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:220,y:20}});
  config.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  w.citations=[{id:'cite:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'12'}}];
  w.extra={unrecognized:['preserve']};
  const v3=await migrateWorkspaceV2ToV3(w),op={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const pending=(await commands.stageNodeDeletionV3(v3,await commands.previewNodeDeletionV3(v3,op))).workspace;
  assert.deepEqual(pending.relations[0].mailuoRelationCompletion.missing,[{role:'recipient',minimum:1,actual:0}]);
  const edit={type:'view.edit',viewId:'view:layers',operations:[{type:'node-display.move',id:'node:a:letters',
    targetLayerId:'layer:letters',x:90,y:110,expectedEntityId:'person:a'}]};
  const after=(await prepareAnyWorkspaceBatch(pending,[edit])).workspace;
  assert.equal(after.formatVersion,'0.5.3');
  for(const key of ['schema','records','relations','sources','citations','exchange','extra'])assert.deepEqual(after[key],pending[key],key);
  assert.deepEqual(after.views[1],pending.views[1]);
  const node=after.views[0].authoredDisplay.nodeDisplays.find(item=>item.id==='node:a:letters');
  assert.deepEqual(node.position,{x:90,y:110});assert.equal(node.entityId,'person:a');
  await decodeWorkspaceV3(JSON.stringify(after));
});

test('one command works through CLI and store concurrency without partial publication',async()=>{
  const s=setup({withRelations:false}),clipboard=controller();cut(clipboard,s);const plan=preview(clipboard,s);
  const expected=structuredClone(s.workspace);expected.views[0]=expectedView(s.viewEditor.view);
  const direct=commands.prepareWorkspaceBatch(s.workspace,[plan.command]);
  assert.deepEqual(direct.workspace,expected);
  const root=await realpath(tmpdir()),temp=await mkdtemp(join(root,'mailuo-cut-paste-'));
  try{
    const input=join(temp,'input.json'),ops=join(temp,'ops.json'),output=join(temp,'output.json');
    const source=JSON.stringify(s.workspace);await writeFile(input,source);await writeFile(ops,JSON.stringify([plan.command]));
    const run=(...args)=>spawnSync(process.execPath,['tools/workspace-edit.mjs',...args],{encoding:'utf8'});
    const pre=run('preview','--workspace',input,'--operations',ops);assert.equal(pre.status,0,pre.stderr);
    const apply=run('apply','--workspace',input,'--operations',ops,'--output',output);assert.equal(apply.status,0,apply.stderr);
    assert.deepEqual(JSON.parse(await readFile(output,'utf8')),expected);assert.equal(await readFile(input,'utf8'),source);
    const bad=structuredClone(plan.command);bad.operations[0].items[1].targetLayerId='layer:people';
    const badOps=join(temp,'bad-ops.json'),badOutput=join(temp,'bad-output.json');await writeFile(badOps,JSON.stringify([bad]));
    const badPre=run('preview','--workspace',input,'--operations',badOps);assert.equal(badPre.status,0,badPre.stderr);
    assert.equal(JSON.parse(badPre.stdout).blocked,true);
    const badApply=run('apply','--workspace',input,'--operations',badOps,'--output',badOutput);
    assert.notEqual(badApply.status,0);await assert.rejects(access(badOutput));assert.equal(await readFile(input,'utf8'),source);
    const futureInput=join(temp,'future.json'),futureOutput=join(temp,'future-output.json');
    const futureBytes=JSON.stringify({...s.workspace,formatVersion:'0.5.4'});await writeFile(futureInput,futureBytes);
    const futurePre=run('preview','--workspace',futureInput,'--operations',ops);assert.notEqual(futurePre.status,0);
    const futureApply=run('apply','--workspace',futureInput,'--operations',ops,'--output',futureOutput);
    assert.notEqual(futureApply.status,0);assert.match(futureApply.stderr,/unsupported/i);
    await assert.rejects(access(futureOutput));assert.equal(await readFile(futureInput,'utf8'),futureBytes);
    const store=join(temp,'store');await createWorkspaceStore(store,s.workspace);
    const results=await Promise.allSettled(['cut-a','cut-b'].map(requestId=>commitWorkspaceStore(store,{expectedRevision:0,requestId,operations:[plan.command]})));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
    const winner=results.findIndex(r=>r.status==='fulfilled'),requestId=['cut-a','cut-b'][winner];
    const again=await commitWorkspaceStore(store,{expectedRevision:0,requestId,operations:[plan.command]});assert.equal(again.replayed,true);
    const current=await readWorkspaceStore(store);assert.equal(current.revision,1);assert.deepEqual(current.workspace,expected);
  }finally{
    const actual=await realpath(temp);assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());
    assert.ok(basename(actual).startsWith('mailuo-cut-paste-'));await rm(actual,{recursive:true,force:true});
  }
});

test('staging detects changed map membership and order even when every row is frozen',async()=>{
  const {assertFrozenJsonData}=await import('../../dist/core-model/src/json-data.js');
  const freeze=value=>{
    if(value&&typeof value==='object'&&!Object.isFrozen(value)){Object.values(value).forEach(freeze);Object.freeze(value);}
    return value;
  };
  const s=setup({withRelations:false}),clipboard=controller();
  for(const map of [s.graph.records,s.graph.relations,s.graph.sources])for(const value of map.values())assertFrozenJsonData(freeze(value));
  cut(clipboard,s);
  const plan=preview(clipboard,s,targets);
  const stage=()=>clipboard.stagePaste({projectId,workspaceVersion,viewEditor:s.viewEditor,graph:s.graph,preview:plan});
  const original=[...s.graph.records];
  assert.ok(original.length>1);
  const [id,row]=original[0];
  s.graph.records.delete(id);s.graph.records.set(id,row);
  assert.throws(stage,/stale/);
  s.graph.records.clear();
  for(const [id,row] of original)s.graph.records.set(id,row);
  const extra={...row,id:'extra'};
  assertFrozenJsonData(freeze(extra));s.graph.records.set(extra.id,extra);
  assert.throws(stage,/stale/);
  s.graph.records.delete(extra.id);
  const result=stage();
  s.graph.sources.clear();
  assert.throws(()=>clipboard.confirmPaste({projectId,workspaceVersion,viewEditor:result.viewEditor,graph:s.graph,receipt:result.receipt}),/match/);
  assert.ok(clipboard.selection);
});
