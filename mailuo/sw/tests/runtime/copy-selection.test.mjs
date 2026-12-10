import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importPack} from '../../dist/package-io/src/index.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/authored-styles.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function ids(){const n=new Map();return kind=>{const next=(n.get(kind)??0)+1;n.set(kind,next);return `copy:${kind}:${next}`;};}
function plan(workspace,selected,targets,citations=[],recordLabels,resolutions){
  assert.equal(typeof commands.planSelectedLayerCopy,'function','copy needs a shared preview contract');
  return commands.planSelectedLayerCopy(workspace.views[0],importPack(workspace).editor.snapshot,{selectedNodeDisplayIds:selected,targets,citations,recordLabels,resolutions},ids());
}
const target={sourceLayerId:'layer:letters',newLayer:{id:'layer:copy',name:'通信副本',visible:true}};

test('copying selected nodes into a new layer keeps shared node identities and creates independent internal relations',()=>{
  const before=structuredClone(fixture),p=plan(fixture,['node:a:letters','node:b:letters'],[target]);
  assert.equal(p.canCommit,true);assert.deepEqual(p.conflicts,[]);
  assert.deepEqual(p.nodes.map(item=>[item.sourceDisplayId,item.newDisplayId,item.recordId,item.targetLayerId]),[
    ['node:a:letters','copy:node-display:1','person:a','layer:copy'],
    ['node:b:letters','copy:node-display:2','person:b','layer:copy'],
  ]);
  assert.deepEqual(p.relations.map(item=>[item.sourceRelationId,item.newRelationId]),[['relation:letter','copy:relation:1']]);
  const out=commands.prepareWorkspaceBatch(fixture,p.operations).workspace;
  assert.deepEqual(out.records,fixture.records,'same-project copies refer to the existing nodes');
  assert.deepEqual(out.relations.find(item=>item.id==='relation:letter'),fixture.relations[0]);
  const created=out.relations.find(item=>item.id==='copy:relation:1');
  assert.deepEqual(created.roles,fixture.relations[0].roles);
  assert.deepEqual(created.fields,fixture.relations[0].fields,'source fields must carry across');
  const config=out.views[0].authoredDisplay;
  assert.deepEqual(config.layers.at(-1),target.newLayer);
  assert.deepEqual(config.nodeDisplays.slice(-2).map(item=>[item.id,item.entityId,item.layerId]),[
    ['copy:node-display:1','person:a','layer:copy'],['copy:node-display:2','person:b','layer:copy']]);
  const line=config.relationDisplays.at(-1);
  assert.equal(line.relationId,'copy:relation:1');assert.equal(line.layerId,'layer:copy');
  assert.deepEqual(line.branches.map(branch=>branch.nodeDisplayId),['copy:node-display:1','copy:node-display:2','copy:node-display:1']);
  assert.deepEqual(out.views[1],fixture.views[1]);assert.deepEqual(fixture,before);
});

test('a relation partly outside the selected set is not copied or modified',()=>{
  const p=plan(fixture,['node:a:letters'],[target]);
  assert.equal(p.canCommit,true);assert.deepEqual(p.relations,[]);
  assert.deepEqual(p.excludedRelationDisplayIds,['display:letter:letters']);
  const out=commands.prepareWorkspaceBatch(fixture,p.operations).workspace;
  assert.deepEqual(out.relations,fixture.relations);
  assert.equal(out.views[0].authoredDisplay.relationDisplays.length,2);
});

test('citations attached to a copied relation block commit until evidence can be copied safely',()=>{
  const citation={id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'1',range:{start:0,end:4},excerpt:'text'},
    originalLocator:{sourceId:'source:letter',versionId:'v1',pageId:'1',range:{start:0,end:4},excerpt:'text'},status:'verified'};
  const p=plan(fixture,['node:a:letters','node:b:letters'],[target],[citation]);
  assert.equal(p.canCommit,false);assert.deepEqual(p.operations,[]);
  assert.deepEqual(p.conflicts,[{kind:'citation-copy-not-supported',relationId:'relation:letter',citationIds:['citation:letter']}]);
});

test('cross-layer selection copies mappings only when both ends are selected',()=>{
  const workspace=structuredClone(fixture);
  workspace.views[0].authoredDisplay.transitions=[{id:'transition:a',upperNodeDisplayId:'node:a:people',lowerNodeDisplayId:'node:a:letters'},
    {id:'transition:b',upperNodeDisplayId:'node:b:people',lowerNodeDisplayId:'node:b:letters'}];
  const p=plan(workspace,['node:a:people','node:a:letters'],[
    {sourceLayerId:'layer:people',newLayer:{id:'layer:people-copy',name:'人物副本',visible:true}},target]);
  assert.equal(p.canCommit,true);
  const out=commands.prepareWorkspaceBatch(workspace,p.operations).workspace;
  const routes=out.views[0].authoredDisplay.transitions;
  assert.equal(routes.length,3);assert.deepEqual(routes.slice(0,2),workspace.views[0].authoredDisplay.transitions);
  assert.deepEqual(routes[2],{id:'copy:transition:1',upperNodeDisplayId:'copy:node-display:1',lowerNodeDisplayId:'copy:node-display:2'});
});

test('a mismatched branch or colliding target is rejected before a copy can be committed',()=>{
  const workspace=structuredClone(fixture),config=workspace.views[0].authoredDisplay;
  config.relationDisplays[0].branches[1].nodeDisplayId='node:a:letters';
  assert.throws(()=>plan(workspace,['node:a:letters','node:b:letters'],[target]),/participant|branch/i);
  assert.throws(()=>plan(fixture,['node:a:letters','node:b:letters'],[
    {sourceLayerId:'layer:letters',newLayer:{id:'layer:people',name:'重复',visible:true}}]),/target/i);
});

test('customized styles follow copied node and relation displays while original styles remain unchanged',()=>{
  const workspace=structuredClone(fixture);
  workspace.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{layers:[{layerId:'layer:letters',style:{fill:'#445566'}}],rules:[
      {id:'rule:letters',priority:2,match:{layerId:'layer:letters'},style:{stroke:'#123456'}},
      {id:'rule:global',priority:2,match:{},style:{fill:'#778899'}},
    ],displays:[{nodeDisplayId:'node:a:letters',style:{shape:'square',fill:'#112233'}}]},
    edge:{layers:[{layerId:'layer:letters',style:{widthPx:2}}],displays:[{
      displayId:'display:letter:letters',style:{color:'#778899'},branches:[{branchId:'sender',style:{line:'dashed'}}],
    }]}};
  const before=structuredClone(workspace.views[0].authoredStyles);
  const p=plan(workspace,['node:a:letters','node:b:letters'],[target]);
  assert.equal(p.canCommit,true);assert.deepEqual(p.conflicts,[]);
  const result=commands.prepareWorkspaceBatch(workspace,p.operations).workspace,out=result.views[0].authoredStyles;
  assert.deepEqual(out.node.layers,[...before.node.layers,{layerId:'layer:copy',style:{fill:'#445566'}}]);
  assert.deepEqual(out.node.rules.map(rule=>[rule.id,rule.match.layerId??null]),[
    ['rule:letters','layer:letters'],['copy:node-style-rule:1','layer:copy'],['rule:global',null]]);
  assert.deepEqual(out.node.displays,[...before.node.displays,{nodeDisplayId:'copy:node-display:1',style:{shape:'square',fill:'#112233'}}]);
  assert.deepEqual(out.edge.layers,[...before.edge.layers,{layerId:'layer:copy',style:{widthPx:2}}]);
  assert.deepEqual(out.edge.displays,[...before.edge.displays,{displayId:'copy:relation-display:1',style:{color:'#778899'},
    branches:[{branchId:'copy:branch:1',style:{line:'dashed'}}]}]);
  const resolved=prepareAuthoredStyles(result.views[0],importPack(result).editor.snapshot);
  assert.equal(resolved.status,'ready');
  assert.deepEqual(resolved.resolveNode({nodeDisplayId:'copy:node-display:1',stage:'overview'}).style,
    {fill:'#112233',stroke:'#123456',shape:'square'});
  assert.deepEqual(resolved.resolveEdge({displayId:'copy:relation-display:1',branchId:'copy:branch:1'}).style,
    {widthPx:2,color:'#778899',line:'dashed'});
  const staged=commands.stageSelectedLayerCopy(importPack(workspace).editor,new ViewEditor(workspace.views[0]),p,[]);
  const undone=commands.stageCoordinatedLayerHistory(staged.editor,staged.viewEditor,staged.historyEntry,'undo');
  assert.deepEqual(undone.viewEditor.view.authoredStyles,before);
  assert.equal(undone.editor.snapshot.relations.has('copy:relation:1'),false);
  assert.deepEqual(workspace.views[0].authoredStyles,before);
});

test('an unknown style format prevents copying until its contents can be preserved',()=>{
  const workspace=structuredClone(fixture);workspace.views[0].authoredStyles={format:'unknown',version:9,custom:{keep:true}};
  const p=plan(workspace,['node:a:letters','node:b:letters'],[target]);
  assert.equal(p.canCommit,false);assert.deepEqual(p.operations,[]);
  assert.deepEqual(p.conflicts,[{kind:'style-copy-not-supported'}]);
});

test('copying into an existing layer preserves its contents and places new displays automatically',()=>{
  const workspace=structuredClone(fixture);
  workspace.schema.recordTypes[0].fields[0].required=true;
  workspace.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  const config=workspace.views[0].authoredDisplay;
  config.layers.push({id:'layer:target',name:'目标',visible:true});
  config.nodeDisplays.push({id:'node:c:target',entityId:'person:c',layerId:'layer:target',position:{x:10,y:20},fixed:true});
  const before=structuredClone(workspace);
  const p=plan(workspace,['node:a:letters','node:b:letters'],[{sourceLayerId:'layer:letters',existingLayerId:'layer:target'}],[],
    {'person:a':'甲','person:b':'乙','person:c':'丙'});
  assert.equal(p.canCommit,true);assert.deepEqual(p.conflicts,[]);
  const out=commands.prepareWorkspaceBatch(workspace,p.operations).workspace;
  assert.deepEqual(out.views[0].authoredDisplay.layers,before.views[0].authoredDisplay.layers);
  assert.deepEqual(out.views[0].authoredDisplay.nodeDisplays.find(item=>item.id==='node:c:target'),config.nodeDisplays.at(-1));
  for(const node of out.views[0].authoredDisplay.nodeDisplays.filter(item=>item.id.startsWith('copy:node-display:'))){
    assert.equal(node.layerId,'layer:target');assert.equal(typeof node.position?.x,'number');assert.equal(typeof node.position?.y,'number');assert.equal(node.fixed,true);
  }
  assert.deepEqual(out.records,before.records);assert.deepEqual(workspace,before);
});

test('duplicate identities and distinct records with the same name require an explicit resolution',()=>{
  const workspace=structuredClone(fixture),config=workspace.views[0].authoredDisplay;
  workspace.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'甲'}});
  config.layers.push({id:'layer:target',name:'目标',visible:true});
  config.nodeDisplays.push({id:'node:a:target',entityId:'person:a',layerId:'layer:target'});
  config.nodeDisplays.push({id:'node:c:target',entityId:'person:c',layerId:'layer:target'});
  const p=plan(workspace,['node:a:letters','node:b:letters'],[{sourceLayerId:'layer:letters',existingLayerId:'layer:target'}],[],
    {'person:a':'甲','person:b':'乙','person:c':'甲'});
  assert.equal(p.canCommit,false);assert.deepEqual(p.operations,[]);
  assert.deepEqual(p.conflicts,[
    {kind:'duplicate-target',sourceDisplayId:'node:a:letters',existingDisplayIds:['node:a:target']},
    {kind:'name-collision',sourceDisplayId:'node:a:letters',existingDisplayIds:['node:c:target']},
  ]);
  assert.throws(()=>plan(workspace,['node:a:letters'],[{sourceLayerId:'layer:letters',existingLayerId:'layer:target'}]),/label|name/i);
});

test('two source layers targeting the same existing layer detect collisions between the proposed copies',()=>{
  const workspace=structuredClone(fixture);
  workspace.views[0].authoredDisplay.layers.push({id:'layer:target',name:'目标',visible:true});
  const p=plan(workspace,['node:a:letters','node:a:people'],[
    {sourceLayerId:'layer:letters',existingLayerId:'layer:target'},
    {sourceLayerId:'layer:people',existingLayerId:'layer:target'},
  ],[],{'person:a':'甲'});
  assert.equal(p.canCommit,false);
  assert.deepEqual(p.conflicts,[{kind:'duplicate-target',sourceDisplayId:'node:a:people',existingDisplayIds:['copy:node-display:1']}]);
  assert.deepEqual(p.operations,[]);
});

test('the author can reuse the same target display or keep a second display for the same object',()=>{
  const workspace=structuredClone(fixture),config=workspace.views[0].authoredDisplay;
  workspace.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'甲'}});
  config.layers.push({id:'layer:target',name:'目标',visible:true});
  config.nodeDisplays.push({id:'node:a:target',entityId:'person:a',layerId:'layer:target',position:{x:40,y:50}});
  config.nodeDisplays.push({id:'node:c:target',entityId:'person:c',layerId:'layer:target',position:{x:60,y:70}});
  const targets=[{sourceLayerId:'layer:letters',existingLayerId:'layer:target'}],labels={'person:a':'甲','person:b':'乙','person:c':'甲'};
  const reuse=plan(workspace,['node:a:letters','node:b:letters'],targets,[],labels,{'node:a:letters':{kind:'reuse-display',displayId:'node:a:target'}});
  assert.equal(reuse.canCommit,true);assert.deepEqual(reuse.conflicts,[]);
  const reused=commands.prepareWorkspaceBatch(workspace,reuse.operations).workspace.views[0].authoredDisplay;
  assert.deepEqual(reused.nodeDisplays.find(item=>item.id==='node:a:target'),config.nodeDisplays.find(item=>item.id==='node:a:target'));
  assert.equal(reused.nodeDisplays.filter(item=>item.layerId==='layer:target'&&item.entityId==='person:a').length,1);
  assert.equal(reused.relationDisplays.at(-1).branches.find(item=>item.role==='sender').nodeDisplayId,'node:a:target');
  const keep=plan(workspace,['node:a:letters','node:b:letters'],targets,[],labels,{'node:a:letters':{kind:'keep-both'}});
  assert.equal(keep.canCommit,true);
  const kept=commands.prepareWorkspaceBatch(workspace,keep.operations).workspace.views[0].authoredDisplay;
  assert.equal(kept.nodeDisplays.filter(item=>item.layerId==='layer:target'&&item.entityId==='person:a').length,2);
  const namesake=plan(workspace,['node:a:letters','node:b:letters'],targets,[],labels,{'node:a:letters':{kind:'reuse-display',displayId:'node:c:target'}});
  assert.equal(namesake.canCommit,false);assert.deepEqual(namesake.conflicts,[{kind:'identity-merge-not-supported',sourceDisplayId:'node:a:letters',targetDisplayId:'node:c:target'}]);
});

test('a prepared copy commits graph and view together and one undo restores both',()=>{
  assert.equal(typeof commands.stageSelectedLayerCopy,'function');
  const {editor}=importPack(fixture),viewEditor=new ViewEditor(fixture.views[0]);
  const preview=plan(fixture,['node:a:letters','node:b:letters'],[target]);
  const staged=commands.stageSelectedLayerCopy(editor,viewEditor,preview,[]);
  assert.ok(staged.editor.snapshot.relations.has('copy:relation:1'));
  assert.ok(staged.viewEditor.view.authoredDisplay.layers.some(layer=>layer.id==='layer:copy'));
  assert.equal(editor.snapshot.relations.has('copy:relation:1'),false);
  const undone=commands.stageCoordinatedLayerHistory(staged.editor,staged.viewEditor,staged.historyEntry,'undo');
  assert.equal(undone.editor.snapshot.relations.has('copy:relation:1'),false);
  assert.deepEqual(undone.viewEditor.view,fixture.views[0]);
});

test('a stale view, graph or citation index cannot commit an old copy preview',()=>{
  const {editor}=importPack(fixture),viewEditor=new ViewEditor(fixture.views[0]);
  const preview=plan(fixture,['node:a:letters','node:b:letters'],[target]);
  const alteredView=ViewEditor.restoreSession(viewEditor.exportSession());
  alteredView.transact([{type:'position.set',id:'person:a',x:300,y:200}]);
  assert.throws(()=>commands.stageSelectedLayerCopy(editor,alteredView,preview,[]),/stale|changed/i);
  const alteredGraph=importPack(fixture).editor;
  alteredGraph.transact([{type:'record.upsert',value:{...fixture.records[0],fields:{name:'新甲'}}}]);
  assert.throws(()=>commands.stageSelectedLayerCopy(alteredGraph,viewEditor,preview,[]),/stale|changed/i);
  const newCitation={id:'citation:new',target:{kind:'relation',id:'relation:letter'}};
  assert.throws(()=>commands.stageSelectedLayerCopy(editor,viewEditor,preview,[newCitation]),/stale|changed/i);
  assert.deepEqual(viewEditor.view,fixture.views[0]);assert.equal(editor.snapshot.relations.size,1);
});

test('a selection with no internal relation has one view-only undo step',()=>{
  const {editor}=importPack(fixture),viewEditor=new ViewEditor(fixture.views[0]);
  const preview=plan(fixture,['node:a:letters'],[target]);
  const staged=commands.stageSelectedLayerCopy(editor,viewEditor,preview,[]);
  assert.equal(staged.historyEntry,undefined);
  assert.deepEqual(staged.editor.exportSession(),editor.exportSession());
  assert.equal(staged.viewEditor.undo(),true);assert.deepEqual(staged.viewEditor.view,fixture.views[0]);
});

test('clipboard rejects a changed selection without treating layer visibility as a content edit',()=>{
  const preview=plan(fixture,['node:a:letters','node:b:letters'],[target]);
  const {editor}=importPack(fixture);
  const hiddenView=structuredClone(fixture.views[0]);
  hiddenView.authoredDisplay.layers.find(layer=>layer.id==='layer:letters').visible=false;
  const staged=commands.stageSelectedLayerCopy(editor,new ViewEditor(hiddenView),preview,[]);
  assert.equal(staged.viewEditor.view.authoredDisplay.layers.find(layer=>layer.id==='layer:letters').visible,false);
  assert.equal(staged.editor.snapshot.relations.has('copy:relation:1'),true);
  const moved=new ViewEditor(structuredClone(hiddenView));
  moved.transact([{type:'position.set',id:'person:a',x:301,y:202}]);
  assert.throws(()=>commands.stageSelectedLayerCopy(editor,moved,preview,[]),/stale|changed/i);
  assert.equal(editor.snapshot.relations.has('copy:relation:1'),false);
});
