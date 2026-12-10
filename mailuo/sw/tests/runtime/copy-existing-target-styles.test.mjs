import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceV2,decodeWorkspaceV3,migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/authored-styles.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const labels={'person:a':'甲','person:b':'乙','person:c':'丙','person:d':'丁'};
const selected=['node:a:letters','node:b:letters'];
const request={viewId:'view:layers',selectedNodeDisplayIds:selected,
  targets:[{sourceLayerId:'layer:letters',existingLayerId:'layer:target'}],recordLabels:labels};
const locator={sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'};
function ids(){const counts=new Map();return kind=>{const n=(counts.get(kind)??0)+1;counts.set(kind,n);return `copy:${kind}:${n}`;};}
function sample(){
  const workspace={...structuredClone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  workspace.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}},
    {id:'person:d',typeId:'fixture.person',schemaVersion:1,fields:{name:'丁'}});
  workspace.relations.push({id:'relation:target',typeId:'fixture.correspondence',schemaVersion:1,
    roles:{sender:['person:c'],recipient:['person:d'],author:['person:c']},fields:{alias:'目标关系',source_id:'source:letter'}});
  const config=workspace.views[0].authoredDisplay;
  config.layers.push({id:'layer:target',name:'目标',visible:true});
  config.nodeDisplays.push({id:'node:c:target',entityId:'person:c',layerId:'layer:target',position:{x:20,y:30}},
    {id:'node:d:target',entityId:'person:d',layerId:'layer:target',position:{x:70,y:30}});
  config.relationDisplays.push({id:'display:target',relationId:'relation:target',layerId:'layer:target',branches:[
    {id:'target:sender',role:'sender',participantId:'person:c',nodeDisplayId:'node:c:target'},
    {id:'target:recipient',role:'recipient',participantId:'person:d',nodeDisplayId:'node:d:target'},
    {id:'target:author',role:'author',participantId:'person:c',nodeDisplayId:'node:c:target'}]});
  workspace.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{defaults:{fill:'#111111',stroke:'#222222'},layers:[
      {layerId:'layer:letters',style:{fill:'#aa0000'}},{layerId:'layer:target',style:{fill:'#00aa00'}}],
      rules:[{id:'source-rule',priority:2,match:{layerId:'layer:letters'},style:{shape:'diamond'}},
        {id:'target-rule',priority:2,match:{layerId:'layer:target'},style:{shape:'triangle'}}],
      displays:[{nodeDisplayId:'node:a:letters',style:{shape:'square',stroke:'#abcdef'}},
        {nodeDisplayId:'node:c:target',style:{shape:'circle'}}]},
    edge:{defaults:{color:'#111111',widthPx:1},layers:[
      {layerId:'layer:letters',style:{widthPx:2}},{layerId:'layer:target',style:{widthPx:8}}],
      rules:[{id:'target-edge-rule',priority:3,match:{layerId:'layer:target'},style:{opacity:0.5}}],
      displays:[{displayId:'display:letter:letters',style:{color:'#123456'},
        branches:[{branchId:'sender',style:{line:'dashed'}}]},
        {displayId:'display:target',style:{color:'#654321'},branches:[{branchId:'target:sender',style:{line:'dotted'}}]}]}};
  workspace.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙通信'}]}];
  workspace.citations=[{id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator,
    originalLocator:locator,status:'verified',opaqueEvidence:{text:'保留'}}];
  return workspace;
}
async function resolved(workspace){
  const graph=(await decodeWorkspaceV2(JSON.stringify(workspace))).editor.snapshot;
  const styles=prepareAuthoredStyles(workspace.views[0],graph);
  assert.equal(styles.status,'ready');return styles;
}

test('existing target inherits its rules, copies explicit display and branch overrides and leaves target styles unchanged',async()=>{
  const before=sample(),original=structuredClone(before),styles=await resolved(before);
  const beforeNodes=['node:c:target','node:d:target'].map(nodeDisplayId=>styles.resolveNode({nodeDisplayId,stage:'overview'}));
  const beforeEdges=[undefined,'target:sender','target:recipient','target:author'].map(branchId=>
    styles.resolveEdge({displayId:'display:target',...(branchId?{branchId}:{})}));
  const plan=await commands.planWorkspaceSelectionCopy(before,request,ids());
  assert.equal(plan.canCommit,true);assert.deepEqual(plan.conflicts,[]);
  assert.deepEqual(plan.styleEffects,{
    existingTargetStyles:'unchanged',
    targets:[{sourceLayerId:'layer:letters',targetLayerId:'layer:target',inheritance:'target-layer-and-rules'}],
    nodes:[{sourceDisplayId:'node:a:letters',targetDisplayId:'copy:node-display:1',explicitOverride:'copy-source'},
      {sourceDisplayId:'node:b:letters',targetDisplayId:'copy:node-display:2',explicitOverride:'none'}],
    relations:[{sourceDisplayId:'display:letter:letters',targetDisplayId:'copy:relation-display:1',
      explicitOverride:'copy-source',branchOverrides:[{sourceBranchId:'sender',targetBranchId:'copy:branch:1'}]}]});
  const {workspace:after,history}=await commands.commitWorkspaceSelectionCopy(before,plan),next=await resolved(after);
  const targetStyles=after.views[0].authoredStyles,oldStyles=before.views[0].authoredStyles;
  assert.deepEqual(targetStyles.node.defaults,oldStyles.node.defaults);assert.deepEqual(targetStyles.edge.defaults,oldStyles.edge.defaults);
  assert.deepEqual(targetStyles.node.layers,oldStyles.node.layers);assert.deepEqual(targetStyles.edge.layers,oldStyles.edge.layers);
  assert.deepEqual(targetStyles.node.rules,oldStyles.node.rules);assert.deepEqual(targetStyles.edge.rules,oldStyles.edge.rules);
  for(const old of oldStyles.node.displays)assert.deepEqual(targetStyles.node.displays.find(item=>item.nodeDisplayId===old.nodeDisplayId),old);
  for(const old of oldStyles.edge.displays)assert.deepEqual(targetStyles.edge.displays.find(item=>item.displayId===old.displayId),old);
  assert.deepEqual(['node:c:target','node:d:target'].map(nodeDisplayId=>next.resolveNode({nodeDisplayId,stage:'overview'})),beforeNodes);
  assert.deepEqual([undefined,'target:sender','target:recipient','target:author'].map(branchId=>
    next.resolveEdge({displayId:'display:target',...(branchId?{branchId}:{})})),beforeEdges);
  assert.deepEqual(next.resolveNode({nodeDisplayId:'copy:node-display:1',stage:'overview'}).style,
    {fill:'#00aa00',stroke:'#abcdef',shape:'square'});
  assert.deepEqual(next.resolveNode({nodeDisplayId:'copy:node-display:2',stage:'overview'}).style,
    {fill:'#00aa00',stroke:'#222222',shape:'triangle'});
  assert.deepEqual(next.resolveEdge({displayId:'copy:relation-display:1',branchId:'copy:branch:1'}).style,
    {color:'#123456',widthPx:8,opacity:0.5,line:'dashed'});
  assert.deepEqual(after.citations.at(-1),{...before.citations[0],id:'copy:citation:1',
    target:{kind:'relation',id:'copy:relation:1'}});
  assert.deepEqual(after.citations[0],before.citations[0]);
  assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(after,history,'undo'),before);
  assert.deepEqual(before,original);
});

test('reusing an existing display preserves its own explicit style and copies no duplicate override',async()=>{
  const before=sample(),config=before.views[0].authoredDisplay;
  config.nodeDisplays.push({id:'node:a:target',entityId:'person:a',layerId:'layer:target',position:{x:45,y:80}});
  before.views[0].authoredStyles.node.displays.push({nodeDisplayId:'node:a:target',style:{shape:'diamond',fill:'#246810'}});
  const beforeStyle=(await resolved(before)).resolveNode({nodeDisplayId:'node:a:target',stage:'overview'});
  const req={...request,resolutions:{'node:a:letters':{kind:'reuse-display',displayId:'node:a:target'}}};
  const plan=await commands.planWorkspaceSelectionCopy(before,req,ids());
  assert.equal(plan.canCommit,true);
  assert.deepEqual(plan.styleEffects.nodes[0],{sourceDisplayId:'node:a:letters',targetDisplayId:'node:a:target',explicitOverride:'keep-target'});
  const result=await commands.commitWorkspaceSelectionCopy(before,plan),styles=await resolved(result.workspace);
  assert.deepEqual(styles.resolveNode({nodeDisplayId:'node:a:target',stage:'overview'}),beforeStyle);
  assert.equal(result.workspace.views[0].authoredStyles.node.displays.filter(item=>item.nodeDisplayId==='node:a:target').length,1);
  assert.equal(result.workspace.views[0].authoredDisplay.relationDisplays.at(-1).branches[0].nodeDisplayId,'node:a:target');
  assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(result.workspace,result.history,'undo'),before);
});

test('unrecognized or opaque authored styles block without graph, citation or style changes',async()=>{
  const variants=[
    value=>{value.format='unknown-style-format';},
    value=>{value.extension={future:'unknown'};},
    value=>{value.node.displays[0].style.unknownEffect={target:'node:a:letters'};},
    value=>{value.edge.displays[0].branches[0].style.futureEffect={target:'sender'};},
    value=>{value.node.rules[0].match.futurePredicate={value:true};}];
  for(const change of variants){
    const before=sample();change(before.views[0].authoredStyles);const snapshot=structuredClone(before);
    const plan=await commands.planWorkspaceSelectionCopy(before,request,ids());
    assert.equal(plan.canCommit,false);assert.ok(plan.conflicts.some(item=>item.kind==='style-copy-not-supported'));
    await assert.rejects(commands.commitWorkspaceSelectionCopy(before,plan),/conflict|blocked/i);
    assert.deepEqual(before,snapshot);
  }
});

test('a changed target style invalidates the preview without partial copying',async()=>{
  const before=sample(),plan=await commands.planWorkspaceSelectionCopy(before,request,ids());
  const changed=structuredClone(before);changed.views[0].authoredStyles.node.layers[1].style.fill='#246810';
  const snapshot=structuredClone(changed);
  await assert.rejects(commands.commitWorkspaceSelectionCopy(changed,plan),/stale|changed/i);
  assert.deepEqual(changed,snapshot);
});

test('layer visibility changes do not invalidate a copy while real content changes still do',async()=>{
  const before=sample(),plan=await commands.planWorkspaceSelectionCopy(before,request,ids());
  const toggled=structuredClone(before);
  toggled.views[0].authoredDisplay.layers.forEach(layer=>{layer.visible=!layer.visible;});
  const committed=await commands.commitWorkspaceSelectionCopy(toggled,plan);
  const copied=committed.workspace.views[0].authoredDisplay.nodeDisplays
    .filter(node=>node.id.startsWith('copy:node-display:'));
  assert.deepEqual(copied.map(node=>node.layerId).sort(),['layer:target','layer:target']);
  const undone=await commands.restoreWorkspaceSelectionCopy(committed.workspace,committed.history,'undo');
  assert.deepEqual(undone.views[0].authoredDisplay.layers.map(layer=>layer.visible),
    toggled.views[0].authoredDisplay.layers.map(layer=>layer.visible));
  assert.equal(undone.views[0].authoredDisplay.nodeDisplays.some(node=>node.id.startsWith('copy:node-display:')),false);
  const redone=await commands.restoreWorkspaceSelectionCopy(undone,committed.history,'redo');
  assert.equal(redone.views[0].authoredDisplay.nodeDisplays.filter(node=>node.id.startsWith('copy:node-display:')).length,2);
  const changed=structuredClone(toggled);
  changed.views[0].authoredDisplay.nodeDisplays.find(node=>node.id==='node:a:letters').entityId='person:c';
  const snapshot=structuredClone(changed);
  await assert.rejects(commands.commitWorkspaceSelectionCopy(changed,plan),/stale|changed/i);
  assert.deepEqual(changed,snapshot);
});

test('legacy graph-and-view staging preserves styles and undoes them in one coordinated step',async()=>{
  const before=sample();before.citations=[];
  const decoded=await decodeWorkspaceV2(JSON.stringify(before)),view=decoded.views[0];
  const {viewId,...copyRequest}=request;
  const plan=commands.planSelectedLayerCopy(view,decoded.editor.snapshot,{...copyRequest,citations:[]},ids());
  assert.equal(plan.canCommit,true);assert.equal(plan.styleEffects.targets[0].inheritance,'target-layer-and-rules');
  const staged=commands.stageSelectedLayerCopy(decoded.editor,new ViewEditor(view),plan,[]);
  assert.deepEqual(staged.viewEditor.view.authoredStyles.node.layers,view.authoredStyles.node.layers);
  assert.deepEqual(staged.viewEditor.view.authoredStyles.node.rules,view.authoredStyles.node.rules);
  const undone=commands.stageCoordinatedLayerHistory(staged.editor,staged.viewEditor,staged.historyEntry,'undo');
  assert.deepEqual(undone.viewEditor.view,view);
  assert.equal(undone.editor.snapshot.relations.has('copy:relation:1'),false);
  assert.deepEqual(before.views[0],view);
});

test('a serialized copy history from before style previews can still be undone and redone',async()=>{
  const before=sample();
  const req={...request,targets:[{sourceLayerId:'layer:letters',newLayer:{id:'layer:new',name:'新层',visible:true}}]};
  const committed=await commands.commitWorkspaceSelectionCopy(before,
    await commands.planWorkspaceSelectionCopy(before,req,ids()));
  const oldHistory=JSON.parse(JSON.stringify(committed.history));oldHistory.plan.version=1;delete oldHistory.plan.styleEffects;
  const undone=await commands.restoreWorkspaceSelectionCopy(committed.workspace,oldHistory,'undo');
  assert.deepEqual(undone,before);
  const redone=await commands.restoreWorkspaceSelectionCopy(undone,oldHistory,'redo');
  assert.deepEqual(redone,committed.workspace);
});

test('a new copy preview cannot drop its style effects before commit',async()=>{
  const before=sample(),plan=await commands.planWorkspaceSelectionCopy(before,request,ids());
  const changed=structuredClone(plan);delete changed.styleEffects;
  const snapshot=structuredClone(before);
  await assert.rejects(commands.commitWorkspaceSelectionCopy(before,changed),/preview|plan|changed/i);
  assert.deepEqual(before,snapshot);
});

test('a genuinely incomplete V3 relation uses the versioned transaction while the legacy panel remains blocked',async()=>{
  const v2=sample();v2.citations=[];v2.schema.relationTypes[0].roles.recipient.min=1;
  const v3=await migrateWorkspaceV2ToV3(v2),operation={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const deletion=await commands.previewNodeDeletionV3(v3,operation);
  assert.equal(deletion.canCommit,true,JSON.stringify(deletion.blockers));
  const pending=(await commands.stageNodeDeletionV3(v3,deletion)).workspace,snapshot=structuredClone(pending);
  assert.equal(pending.relations.find(item=>item.id==='relation:letter').mailuoRelationCompletion.status,'incomplete');
  const unified=await commands.planWorkspaceSelectionCopy(pending,{...request,selectedNodeDisplayIds:['node:a:letters']},ids());
  assert.equal(unified.canCommit,true,JSON.stringify(unified.conflicts));
  const decoded=await decodeWorkspaceV3(JSON.stringify(pending));
  const plan=commands.planSelectedLayerCopy(decoded.views[0],decoded.editor.snapshot,{
    selectedNodeDisplayIds:['node:a:letters'],targets:request.targets,recordLabels:labels,citations:[]},ids());
  assert.equal(plan.canCommit,false);
  assert.ok(plan.conflicts.some(item=>item.kind==='incomplete-relation-copy-not-supported'&&item.relationId==='relation:letter'));
  assert.throws(()=>commands.stageSelectedLayerCopy(decoded.editor,new ViewEditor(decoded.views[0]),plan,[]),/conflict/i);
  assert.deepEqual(pending,snapshot);
});

test('new display, relation display and branch IDs cannot adopt stale style references',async()=>{
  const cases=[
    ['node-display',w=>w.views[0].authoredStyles.node.displays.push({nodeDisplayId:'copy:node-display:1',style:{fill:'#ff0000'}})],
    ['relation-display',w=>w.views[0].authoredStyles.edge.displays.push({displayId:'copy:relation-display:1',style:{color:'#ff0000'}})],
    ['branch',w=>w.views[0].authoredStyles.edge.displays.push({displayId:'copy:relation-display:1',
      branches:[{branchId:'copy:branch:1',style:{line:'dashed'}}]})],
    ['node-display',w=>{w.views[0].authoredDisplay.transitions=[{id:'orphan-transition',
      upperNodeDisplayId:'copy:node-display:1',lowerNodeDisplayId:'node:a:people'}];}],
    ['relation',w=>w.views[0].authoredDisplay.relationDisplays.push({id:'orphan-display',relationId:'copy:relation:1',
      layerId:'layer:target',branches:[]})],
  ];
  for(const [kind,change] of cases){
    const before=sample();change(before);const snapshot=structuredClone(before);
    // A typed style entry for a prospective copy display reserves that display
    // identity before branch allocation, so the branch case can reject at either
    // level while still preserving the full (displayId, branchId) identity.
    const expected=kind==='branch'?/duplicate (relation-display|branch) ID/i:new RegExp(`duplicate ${kind} ID`,'i');
    await assert.rejects(commands.planWorkspaceSelectionCopy(before,request,ids()),expected);
    assert.deepEqual(before,snapshot,`${kind} collision must not change the workspace`);
  }
});

test('style-only branch IDs are reserved in their own display scope without making live branches global',async()=>{
  const reserved=sample();
  reserved.views[0].authoredStyles.edge.displays.find(item=>item.displayId==='display:target').branches.push(
    {branchId:'copy:branch:1',style:{color:'#ff0000'}},{branchId:'copy:branch:2',style:{color:'#00ff00'}});
  const plan=await commands.planWorkspaceSelectionCopy(reserved,request,ids());
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const committed=await commands.commitWorkspaceSelectionCopy(reserved,plan);
  assert.ok(committed.workspace.views[0].authoredDisplay.relationDisplays
    .find(display=>display.id==='copy:relation-display:1').branches.some(branch=>branch.id==='copy:branch:1'));

  const duplicate=sample();
  let duplicateCalls=0;
  const sameId=(kind,old)=>{duplicateCalls+=1;return kind==='branch'?'copy:branch:1':`dup:${kind}:${duplicateCalls}`;};
  await assert.rejects(commands.planWorkspaceSelectionCopy(duplicate,request,sameId),/duplicate branch ID/i);

  const clean=sample();
  let calls=0;
  const live=(kind,old)=>{calls+=1;return kind==='branch'?old:`copy:${kind}:${calls}`;};
  const livePlan=await commands.planWorkspaceSelectionCopy(clean,request,live);
  assert.equal(livePlan.canCommit,true,JSON.stringify(livePlan.conflicts));
  const copied=livePlan.relations[0].newRelationId;
  assert.ok(copied);
});

test('F06-01: a style-only branch ID can be reused by a copy in another display',async()=>{
  const before=sample();
  const targetStyle=before.views[0].authoredStyles.edge.displays.find(item=>item.displayId==='display:target');
  targetStyle.branches.push({branchId:'copy:branch:1',style:{line:'dotted',opacity:0.25}});
  const targetStyleBefore=structuredClone(targetStyle);
  const plan=await commands.planWorkspaceSelectionCopy(before,request,ids());
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const committed=await commands.commitWorkspaceSelectionCopy(before,plan),after=committed.workspace;
  const copied=after.views[0].authoredDisplay.relationDisplays.find(display=>display.id==='copy:relation-display:1');
  assert.ok(copied.branches.some(branch=>branch.id==='copy:branch:1'));
  assert.deepEqual(after.views[0].authoredStyles.edge.displays.find(item=>item.displayId==='display:target'),targetStyleBefore);
  const styles=await resolved(after);
  assert.deepEqual(styles.resolveEdge({displayId:'copy:relation-display:1',branchId:'copy:branch:1'}).style,
    {color:'#123456',widthPx:8,opacity:0.5,line:'dashed'});
  const undone=await commands.restoreWorkspaceSelectionCopy(after,committed.history,'undo');
  assert.deepEqual(undone,before);
  const redone=await commands.restoreWorkspaceSelectionCopy(undone,committed.history,'redo');
  assert.deepEqual(redone,after);
});

test('F06-02: a duplicate branch ID inside the same new display is still rejected',async()=>{
  const before=sample(),snapshot=structuredClone(before);
  let calls=0;
  const duplicateBranches=(kind,old)=>{calls+=1;return kind==='branch'?'same:branch':`f06:${kind}:${calls}`;};
  await assert.rejects(commands.planWorkspaceSelectionCopy(before,request,duplicateBranches),/duplicate branch ID/i);
  assert.deepEqual(before,snapshot,'failed branch allocation must not partially copy the workspace');
});

test('F06-03: equal branch IDs in two displays keep independent style references',async()=>{
  const before=sample();
  const displays=before.views[0].authoredStyles.edge.displays;
  const letters=displays.find(item=>item.displayId==='display:letter:letters');
  letters.branches.find(branch=>branch.branchId==='sender').style={line:'dotted',color:'#111111'};
  const people=displays.find(item=>item.displayId==='display:letter:people')??(()=>{
    const entry={displayId:'display:letter:people',branches:[]};displays.push(entry);return entry;
  })();
  people.branches.push({branchId:'sender',style:{line:'dashed',color:'#222222'}});
  const stylesBefore=await resolved(before);
  assert.deepEqual(stylesBefore.resolveEdge({displayId:'display:letter:letters',branchId:'sender'}).style,
    {color:'#111111',widthPx:2,line:'dotted'});
  assert.deepEqual(stylesBefore.resolveEdge({displayId:'display:letter:people',branchId:'sender'}).style,
    {color:'#222222',widthPx:1,line:'dashed'});
  const committed=await commands.commitWorkspaceSelectionCopy(before,
    await commands.planWorkspaceSelectionCopy(before,request,ids()));
  const stylesAfter=await resolved(committed.workspace);
  assert.deepEqual(stylesAfter.resolveEdge({displayId:'display:letter:letters',branchId:'sender'}).style,
    {color:'#111111',widthPx:2,line:'dotted'});
  assert.deepEqual(stylesAfter.resolveEdge({displayId:'display:letter:people',branchId:'sender'}).style,
    {color:'#222222',widthPx:1,line:'dashed'});
  const undone=await commands.restoreWorkspaceSelectionCopy(committed.workspace,committed.history,'undo');
  const stylesUndone=await resolved(undone);
  assert.deepEqual(stylesUndone.resolveEdge({displayId:'display:letter:letters',branchId:'sender'}).style,
    {color:'#111111',widthPx:2,line:'dotted'});
  assert.deepEqual(stylesUndone.resolveEdge({displayId:'display:letter:people',branchId:'sender'}).style,
    {color:'#222222',widthPx:1,line:'dashed'});
  assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(undone,committed.history,'redo'),committed.workspace);
});

test('F06-04: a style-only branch reference for the exact new display identity still blocks',async()=>{
  const before=sample();
  before.views[0].authoredStyles.edge.displays.push({displayId:'copy:relation-display:1',
    branches:[{branchId:'copy:branch:1',style:{line:'dashed'}}]});
  const snapshot=structuredClone(before);
  await assert.rejects(commands.planWorkspaceSelectionCopy(before,request,ids()),/duplicate (relation-display|branch) ID/i);
  assert.deepEqual(before,snapshot);
});

test('new layer ID cannot adopt a stale layer default or layer-specific rule',async()=>{
  for(const change of [
    w=>w.views[0].authoredStyles.node.layers.push({layerId:'layer:copy',style:{fill:'#ff0000'}}),
    w=>w.views[0].authoredStyles.edge.rules.push({id:'orphan-rule',priority:9,match:{layerId:'layer:copy'},style:{opacity:0.9}}),
    w=>w.views[0].authoredDisplay.nodeDisplays.push({id:'node:orphan',entityId:'person:c',layerId:'layer:copy'}),
    w=>w.views[0].authoredDisplay.relationDisplays.push({id:'display:orphan',relationId:'relation:target',layerId:'layer:copy',branches:[]}),
  ]){
    const before=sample();change(before);const snapshot=structuredClone(before);
    const req={...request,targets:[{sourceLayerId:'layer:letters',newLayer:{id:'layer:copy',name:'副本',visible:true}}]};
    await assert.rejects(commands.planWorkspaceSelectionCopy(before,req,ids()),/invalid or duplicate target layer/i);
    assert.deepEqual(before,snapshot);
  }
});
