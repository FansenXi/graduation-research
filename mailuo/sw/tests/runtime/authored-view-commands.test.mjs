import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ViewEditor,authoredLayerDestinations,diagnoseAuthoredDisplay,inspectAuthoredDisplay,planAuthoredLayerRemoval} from '../../dist/view-engine/src/index.js';
import {importPack,exportPackArchive,importPackArchive} from '../../dist/package-io/src/index.js';
import {executeViewBatch,prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';

const base=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const graph=importPack(base).editor.snapshot;
const view=base.views[0],config=view.authoredDisplay;
const setting=value=>[{type:'view.setting',key:'authoredDisplay',value}];
const viewEdit=value=>({type:'view.edit',viewId:view.id,operations:setting(value)});
const clone=structuredClone;

test('two authored layers preserve shared relation, roles and independent coordinates',()=>{
  const before=clone(base),result=projectAuthoredView(view,graph);
  assert.equal(result.status,'authored');assert.deepEqual(result.issues,[]);
  assert.deepEqual(result.config,config);assert.deepEqual(base,before);
  assert.equal(result.projection.edges.length,6);
  for(const [displayId,layerId] of [['display:letter:letters','layer:letters'],['display:letter:people','layer:people']]){
    const edges=result.projection.edges.filter(edge=>edge.displayId===displayId);
    assert.equal(edges.length,3);
    assert.ok(edges.every(edge=>edge.layerId===layerId&&edge.relationId==='relation:letter'));
    const sender=edges.find(edge=>edge.role==='sender'),author=edges.find(edge=>edge.role==='author');
    assert.equal(sender.participantId,'person:a');assert.equal(sender.target,author.target);assert.notEqual(sender.renderId,author.renderId);
  }
  assert.deepEqual(result.config.nodeDisplays.find(node=>node.id==='node:a:letters').position,{x:10,y:20});
  assert.deepEqual(result.config.nodeDisplays.find(node=>node.id==='node:a:people').position,{x:15,y:120});
  assert.deepEqual(view.positions,{'person:a':{x:7,y:8}});
  assert.equal(graph.relations.get('relation:letter').fields.alias,'通信别名');
});

test('author visibility persists while temporary visibility and filtering stay in session input',()=>{
  const editor=new ViewEditor(view),updated=clone(config);
  updated.layers[1].visible=false;
  executeViewBatch(editor,setting(updated),graph);
  const saved=editor.view,projection=projectAuthoredView(saved,graph);
  assert.equal(projection.status,'authored');assert.equal(projection.projection.edges.length,3);
  assert.ok(projection.projection.edges.every(edge=>edge.layerId==='layer:letters'));
  const temporary=projectAuthoredView(saved,graph,{sessionRevealedLayerIds:new Set(['layer:people'])});
  assert.equal(temporary.projection.edges.length,6);
  const hidden=projectAuthoredView(saved,graph,{sessionRevealedLayerIds:new Set(['layer:people']),sessionHiddenLayerIds:new Set(['layer:letters'])});
  assert.equal(hidden.projection.edges.length,3);
  assert.ok(hidden.projection.edges.every(edge=>edge.layerId==='layer:people'));
  assert.equal(saved.authoredDisplay.layers[1].visible,false);
  assert.equal(config.layers[1].visible,true);
  assert.equal(editor.undo(),true);assert.deepEqual(editor.view,view);
  assert.equal(editor.redo(),true);assert.deepEqual(editor.view,saved);
  assert.deepEqual(ViewEditor.restoreSession(editor.exportSession()).view,saved);
});

test('reordering layers preserves node positions and display and branch identities',()=>{
  const original=projectAuthoredView(view,graph),editor=new ViewEditor(view);
  executeViewBatch(editor,[{type:'layer.move',id:'layer:people',index:0}],graph);
  const result=projectAuthoredView(editor.view,graph);
  assert.deepEqual(result.config.layers.map(layer=>layer.id),['layer:people','layer:letters']);
  assert.deepEqual(result.config.nodeDisplays,original.config.nodeDisplays);
  assert.deepEqual(result.projection.edges.map(edge=>edge.renderId).sort(),original.projection.edges.map(edge=>edge.renderId).sort());
  assert.deepEqual(editor.view.positions,view.positions);
});

test('layer transitions target exact displays and are separate from shared relations',()=>{
  const configured={...clone(config),transitions:[
    {id:'route:a',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},
    {id:'route:b',upperNodeDisplayId:'node:b:letters',lowerNodeDisplayId:'node:b:people'},
    {id:'route:cross',upperNodeDisplayId:'node:b:letters',lowerNodeDisplayId:'node:a:people'},
  ]};
  const prepared=prepareWorkspaceBatch(base,[viewEdit(configured)]).workspace;
  assert.deepEqual(prepared.records,base.records);
  assert.deepEqual(prepared.relations,base.relations);
  assert.deepEqual(prepared.views[0].authoredDisplay.transitions,configured.transitions);
  assert.deepEqual(authoredLayerDestinations(configured,'node:a:people','exit').map(target=>target.node.id),['node:a:letters','node:b:letters']);
  const viewEditor=new ViewEditor(prepared.views[0]);
  const sameLayer={...configured,transitions:[{id:'same',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:letters'}]};
  assert.throws(()=>executeViewBatch(viewEditor,setting(sameLayer),graph),/transition-same-layer/);
  const duplicate={...configured,transitions:[...configured.transitions,{...configured.transitions[0],id:'route:duplicate'}]};
  assert.throws(()=>executeViewBatch(viewEditor,setting(duplicate),graph),/transition-duplicate/);
  const dangling={...configured,transitions:[{id:'dangling',upperNodeDisplayId:'no-display',lowerNodeDisplayId:'node:b:people'}]};
  assert.throws(()=>executeViewBatch(viewEditor,setting(dangling),graph),/node-display-missing/);
  assert.deepEqual(viewEditor.view,prepared.views[0]);
  const deleted=planAuthoredLayerRemoval(configured,'layer:letters');
  assert.deepEqual(deleted.removedTransitions,configured.transitions);
  assert.deepEqual(deleted.config.transitions,[]);
  const archive=importPackArchive(exportPackArchive(prepared));
  assert.deepEqual(archive.views[0].authoredDisplay.transitions,configured.transitions);
});

test('layer removal reports cross-layer effects and CLI batches only change the specified view',()=>{
  const workspace=clone(base);
  const before=workspace.views[0].authoredDisplay;
  before.relationDisplays[1].branches[0].nodeDisplayId='node:a:letters';
  const removal=planAuthoredLayerRemoval(before,'layer:letters');
  assert.equal(removal.removedNodeDisplays.length,2);
  assert.equal(removal.removedRelationDisplays.length,1);
  assert.deepEqual(removal.removedBranches,[{displayId:'display:letter:people',branchId:'sender',layerId:'layer:people'}]);
  const edit={type:'view.edit',viewId:view.id,operations:[{type:'layer.remove',id:'layer:letters'}]};
  const prepared=prepareWorkspaceBatch(workspace,[edit]).workspace;
  assert.deepEqual(prepared,{...workspace,views:[{...workspace.views[0],authoredDisplay:removal.config},workspace.views[1]]});
  const editor=new ViewEditor(workspace.views[0]);
  executeViewBatch(editor,edit.operations,graph);
  assert.deepEqual(editor.view.authoredDisplay,removal.config);
  assert.equal(editor.undo(),true);
  assert.deepEqual(editor.view.authoredDisplay,before);
  const previous=editor.exportSession();
  assert.throws(()=>executeViewBatch(editor,[{type:'layer.move',id:'layer:letters',index:20}],graph),/invalid layer order/);
  assert.deepEqual(editor.exportSession(),previous);
});

test('unknown extension values are occupied, survive JSON and ZIP, and cannot be overwritten by authoring',()=>{
  assert.equal(inspectAuthoredDisplay({id:'empty',positions:{}}).status,'absent');
  assert.equal(projectAuthoredView({id:'empty',positions:{}},graph).status,'absent');
  const unknown=[null,false,[],{future:[null,{}]},
    {format:'mailuo-authored-display',version:2,layers:[]},{format:'other',version:1,data:null}];
  for(const original of unknown){
    const legacy={id:'legacy',positions:{},authoredDisplay:clone(original),other:{empty:[],value:null}};
    const inspection=inspectAuthoredDisplay(legacy);
    assert.equal(inspection.status,'occupied');assert.deepEqual(inspection.value,original);
    assert.deepEqual(projectAuthoredView(legacy,graph),{status:'occupied',value:original});
    const pack={...clone(base),views:[legacy]};
    assert.deepEqual(importPack(JSON.parse(JSON.stringify(pack))).views,[legacy]);
    assert.deepEqual(importPackArchive(exportPackArchive(pack)).views,[legacy]);
    const editor=new ViewEditor(legacy),before=editor.exportSession();
    assert.throws(()=>executeViewBatch(editor,setting(config),graph),/occupied by an unrecognized value/);
    assert.deepEqual(editor.exportSession(),before);
    executeViewBatch(editor,[{type:'view.setting',key:'label',value:'仍可编辑'}]);
    assert.deepEqual(editor.view.authoredDisplay,original);
  }
  assert.deepEqual(importPackArchive(exportPackArchive(base)).views,base.views);
});

test('marked malformed configuration is rejected atomically',()=>{
  const changes=[
    value=>value.layers.push(clone(value.layers[0])),
    value=>{value.layers[0].visible=null;},
    value=>{value.layers[0].name=' ';},
    value=>{value.nodeDisplays[0].position.x=Infinity;},
    value=>{value.nodeDisplays[0].position=null;},
    value=>value.nodeDisplays.push(clone(value.nodeDisplays[0])),
    value=>value.relationDisplays.push(clone(value.relationDisplays[0])),
    value=>value.relationDisplays[0].branches.push(clone(value.relationDisplays[0].branches[0])),
    value=>{value.relationDisplays[0].branches=null;},
  ];
  for(const change of changes){
    const editor=new ViewEditor(view),before=editor.exportSession(),invalid=clone(config);change(invalid);
    assert.throws(()=>executeViewBatch(editor,setting(invalid),graph));
    assert.deepEqual(editor.exportSession(),before);
  }
  const invalidView=clone(view);invalidView.authoredDisplay.layers[0].visible=null;
  assert.throws(()=>new ViewEditor(invalidView),/visible must be a boolean/);
  assert.throws(()=>importPack({...clone(base),views:[invalidView]}),/visible must be a boolean/);
});

test('new local and graph reference errors are rejected without changing view history',()=>{
  const changes=[
    value=>{value.nodeDisplays[0].layerId='missing';},
    value=>{value.relationDisplays[0].layerId='missing';},
    value=>{value.relationDisplays[0].branches[0].nodeDisplayId='missing';},
    value=>{value.relationDisplays[0].branches[0].nodeDisplayId='node:b:letters';},
    value=>value.nodeDisplays.push({id:'new',entityId:'missing',layerId:'layer:letters'}),
    value=>{value.relationDisplays[0].relationId='relation:missing';},
    value=>{value.relationDisplays[0].branches[0].role='unknown';},
    value=>{value.relationDisplays[0].branches[0].participantId='person:b';value.relationDisplays[0].branches[0].nodeDisplayId='node:b:letters';},
  ];
  for(const change of changes){
    const editor=new ViewEditor(view),before=editor.exportSession(),invalid=clone(config);change(invalid);
    assert.throws(()=>executeViewBatch(editor,setting(invalid),graph),/invalid references/);
    assert.deepEqual(editor.exportSession(),before);
  }
  const editor=new ViewEditor(view),before=editor.exportSession();
  assert.throws(()=>executeViewBatch(editor,setting(config)),/require the current graph snapshot/);
  assert.throws(()=>editor.transact(setting(config)),/require the current graph snapshot/);
  const badDirect=clone(config);badDirect.relationDisplays[0].relationId='missing';
  assert.throws(()=>editor.transact(setting(badDirect),graph),/invalid references/);
  assert.deepEqual(editor.exportSession(),before);
  const empty=new ViewEditor({id:'empty',positions:{}}),ambiguous=clone(graph);
  ambiguous.relations.get('relation:letter').roles.sender=['person:a','person:a'];
  assert.throws(()=>executeViewBatch(empty,setting(config),ambiguous),/ambiguous-participant/);
});

test('removed graph participants remain diagnosable; unrelated edits do not discard them',()=>{
  const changedGraph=clone(graph);
  changedGraph.relations.get('relation:letter').roles.recipient=[];
  const original=clone(view),issues=diagnoseAuthoredDisplay(config,changedGraph);
  assert.equal(issues.filter(issue=>issue.reason==='participant-removed').length,2);
  const editor=new ViewEditor(view),renamed=clone(config);renamed.layers[0].name='通信与往来';
  executeViewBatch(editor,setting(renamed),changedGraph);
  assert.equal(editor.view.authoredDisplay.layers[0].name,'通信与往来');
  assert.deepEqual(view,original);
  const newDangling=clone(renamed);
  newDangling.relationDisplays[0].branches.push({...clone(newDangling.relationDisplays[0].branches[1]),id:'new-stale-branch'});
  const checkpoint=editor.exportSession();
  assert.throws(()=>executeViewBatch(editor,setting(newDangling),changedGraph),/participant-removed/);
  assert.deepEqual(editor.exportSession(),checkpoint);
  const withoutRecord=clone(graph);withoutRecord.records.delete('person:b');
  assert.ok(diagnoseAuthoredDisplay(config,withoutRecord).some(issue=>issue.reason==='record-missing'));
  const retained=new ViewEditor(view);executeViewBatch(retained,setting(renamed),withoutRecord);
  assert.equal(retained.view.authoredDisplay.nodeDisplays.find(node=>node.id==='node:b:letters').entityId,'person:b');
});

test('dangling author layers survive reopen and report targets until explicitly reattached',()=>{
  const stale=clone(view);stale.authoredDisplay.layers=stale.authoredDisplay.layers.filter(layer=>layer.id!=='layer:letters');
  const editor=new ViewEditor(stale),observed=projectAuthoredView(editor.view,graph);
  assert.ok(observed.issues.some(issue=>issue.reason==='layer-missing'));
  assert.ok(observed.projection.invalidatedTargets.some(target=>target.displayId==='display:letter:letters'));
  const changed=clone(stale.authoredDisplay);changed.layers[0].name='人物调整';
  executeViewBatch(editor,setting(changed),graph);
  const restored=projectAuthoredView(view,graph,{invalidatedTargets:observed.projection.invalidatedTargets});
  assert.equal(restored.projection.edges.some(edge=>edge.displayId==='display:letter:letters'),false);
  assert.ok(restored.projection.issues.some(issue=>issue.reason==='requires-reattachment'));
  assert.equal(projectAuthoredView(view,graph).projection.edges.length,6);
});

test('mixed graph edits compare author references against the final graph',()=>{
  const updatedRelation=clone(base.relations[0]);updatedRelation.roles.recipient=[];
  const updated=clone(config);updated.layers[0].name='通信的新名称';
  const result=prepareWorkspaceBatch(base,[
    {type:'relation.upsert',value:updatedRelation},viewEdit(updated),
  ]);
  assert.deepEqual(result.workspace.relations[0].roles.recipient,[]);
  assert.equal(result.workspace.views[0].authoredDisplay.layers[0].name,'通信的新名称');
  assert.deepEqual(result.workspace.views[1],base.views[1]);
  assert.ok(diagnoseAuthoredDisplay(result.workspace.views[0].authoredDisplay,importPack(result.workspace).editor.snapshot)
    .some(issue=>issue.reason==='participant-removed'));
  const replacement=clone(config);
  for(const node of replacement.nodeDisplays)if(node.entityId==='person:b')node.entityId='person:c';
  for(const display of replacement.relationDisplays)
    for(const branch of display.branches)if(branch.participantId==='person:b')branch.participantId='person:c';
  const relationWithNew=clone(base.relations[0]);relationWithNew.roles.recipient=['person:c'];
  const combined=prepareWorkspaceBatch(base,[viewEdit(replacement),
    {type:'relation.upsert',value:relationWithNew},
    {type:'record.upsert',value:{id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}}},
  ]);
  const combinedGraph=importPack(combined.workspace).editor.snapshot;
  assert.deepEqual(diagnoseAuthoredDisplay(combined.workspace.views[0].authoredDisplay,combinedGraph),[]);
  assert.ok(combinedGraph.records.has('person:c'));
});

test('authoring an implicit default view creates it without changing shared graph resources',()=>{
  const input=clone(base);delete input.views;
  const result=prepareWorkspaceBatch(input,[{type:'view.edit',viewId:'default',operations:setting(config)}]);
  assert.deepEqual(result.workspace.views,[{id:'default',positions:{},authoredDisplay:config}]);
  assert.deepEqual(result.workspace.records,input.records);
  assert.deepEqual(result.workspace.relations,input.relations);
  assert.deepEqual(result.workspace.sources,input.sources);
  assert.deepEqual(result.changes[0].before,{present:false});
});

test('real CLI preview and apply preserve unrelated data and roll back invalid mixed batches',async()=>{
  const workdir=fileURLToPath(new URL('../..',import.meta.url));
  const command=join(workdir,'tools','workspace-edit.mjs');
  const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-authored-view-'));
  const safeTemp=await realpath(temp);
  assert.equal(dirname(safeTemp),tempBase);assert.ok(basename(safeTemp).startsWith('mailuo-authored-view-'));
  const baseFile=join(temp,'base.json'),opsFile=join(temp,'ops.json'),badFile=join(temp,'bad.json');
  const outFile=join(temp,'out.json'),badOut=join(temp,'failed.json');
  const cli=(...args)=>spawnSync(process.execPath,[command,...args],{cwd:workdir,encoding:'utf8'});
  try{
    const edited=clone(config);edited.layers[1].visible=false;edited.nodeDisplays[0].position={x:42,y:24};
    const operations=[viewEdit(edited)],expected=prepareWorkspaceBatch(base,operations);
    const bad=clone(edited);bad.relationDisplays[0].branches[0].participantId='person:b';
    const badOperations=[{type:'record.upsert',value:{...clone(base.records[0]),fields:{name:'不应写入'}}},viewEdit(bad)];
    await writeFile(baseFile,JSON.stringify(base,null,2));await writeFile(opsFile,JSON.stringify(operations));
    await writeFile(badFile,JSON.stringify(badOperations));
    const inputBytes=await readFile(baseFile,'utf8'),beforeNames=await readdir(temp);
    const preview=cli('preview','--workspace',baseFile,'--operations',opsFile);
    assert.equal(preview.status,0,preview.stderr);assert.deepEqual(JSON.parse(preview.stdout),{ok:true,changes:expected.changes});
    assert.deepEqual(await readdir(temp),beforeNames);
    const apply=cli('apply','--workspace',baseFile,'--operations',opsFile,'--output',outFile);
    assert.equal(apply.status,0,apply.stderr);assert.deepEqual(JSON.parse(apply.stdout).changes,expected.changes);
    const result=JSON.parse(await readFile(outFile,'utf8'));assert.deepEqual(result,expected.workspace);
    assert.deepEqual(result.views[1],base.views[1]);assert.deepEqual(result.records,base.records);
    assert.deepEqual(result.relations,base.relations);assert.deepEqual(result.sources,base.sources);
    assert.deepEqual(result.views[0].positions,base.views[0].positions);
    const outputBytes=await readFile(outFile,'utf8');
    assert.notEqual(cli('apply','--workspace',baseFile,'--operations',opsFile,'--output',outFile).status,0);
    assert.equal(await readFile(outFile,'utf8'),outputBytes);
    const failure=cli('apply','--workspace',baseFile,'--operations',badFile,'--output',badOut);
    assert.notEqual(failure.status,0);assert.match(failure.stderr,/invalid references/);
    assert.equal((await readdir(temp)).includes('failed.json'),false);
    assert.equal(await readFile(baseFile,'utf8'),inputBytes);
  }finally{
    for(const entry of await readdir(safeTemp)){
      const file=resolve(safeTemp,entry);assert.ok(file.startsWith(safeTemp+sep));await unlink(file);
    }
    await rmdir(safeTemp);
  }
});


test('relation display creation rejects duplicate same-layer geometry but allows one display per layer',()=>{
  const existing=config.relationDisplays[0];
  const single={...clone(view),authoredDisplay:{...clone(config),relationDisplays:[clone(existing)]}};
  const editor=new ViewEditor(single);
  const duplicate={type:'relation-display.add',id:'display:duplicate',layerId:existing.layerId,
    relationId:'relation:duplicate',branches:existing.branches.map(branch=>({
      id:`copy:${branch.id}`,role:branch.role,nodeDisplayId:branch.nodeDisplayId,
    }))};
  assert.throws(()=>executeViewBatch(editor,[duplicate],graph),/already has a display in layer/);
  assert.equal(editor.view.authoredDisplay.relationDisplays.length,1);

  const otherLayer=config.layers.find(layer=>layer.id!==existing.layerId);
  const second={type:'relation-display.add',id:'display:other-layer',layerId:otherLayer.id,
    relationId:existing.relationId,branches:existing.branches.map(branch=>({
      id:`other:${branch.id}`,role:branch.role,
      nodeDisplayId:config.nodeDisplays.find(node=>node.entityId===branch.participantId&&node.layerId===otherLayer.id)?.id,
    }))};
  assert.ok(second.branches.every(branch=>branch.nodeDisplayId));
  executeViewBatch(editor,[second],graph);
  assert.equal(editor.view.authoredDisplay.relationDisplays.length,2);
});
