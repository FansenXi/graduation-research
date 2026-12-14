import {WorkspaceEditor,type EditOperation} from '../../command-engine/src/index.js';
import type {AuthoredDisplayConfig,AuthoredRelationBranch,AuthoredViewNodeDisplay,ViewDefinition,GraphSnapshot,RelationEntity} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,inspectAuthoredDisplay,ViewEditor} from '../../view-engine/src/index.js';
import {sameValue} from './value-equality.js';

export type LayerCreationDisplay=
  |{kind:'node';id:string;recordId:string;layerId:string;position?:{x:number;y:number};fixed?:boolean}
  |{kind:'relation';id:string;relationId:string;layerId:string;branches:AuthoredRelationBranch[]};
export interface LayerCreationInput {graphOperations:EditOperation[];display:LayerCreationDisplay;initialConfig?:AuthoredDisplayConfig;/** The view belongs to a validated 0.5.3 workspace, so layer depth/space ops are legal. */v3?:boolean;}
export interface CoordinatedLayerHistoryEntry {
  beforeGraphRevision:number;afterGraphRevision:number;viewId:string;beforeView:ViewDefinition;afterView:ViewDefinition;
  beforeImplicitView?:boolean;afterImplicitView?:boolean;
}

function creationTarget(beforeGraph:GraphSnapshot,beforeView:ViewDefinition,input:LayerCreationInput){
  const inspection=inspectAuthoredDisplay(beforeView);
  if(inspection.status==='occupied'||inspection.status==='absent'&&!input.initialConfig)throw Error('a supported layer configuration is required');
  if(inspection.status==='authored'&&input.initialConfig)throw Error('cannot replace an existing layer configuration');
  const config=inspection.status==='authored'?inspection.config:structuredClone(input.initialConfig!),display=input.display;
  if(!config.layers.some(layer=>layer.id===display.layerId))throw Error('target layer does not exist');
  if(display.kind==='node'&&beforeGraph.records.has(display.recordId))throw Error('record already exists');
  if(display.kind==='relation'&&beforeGraph.relations.has(display.relationId))throw Error('relation already exists');
  return config;
}

function appendDisplay(config:AuthoredDisplayConfig,display:LayerCreationDisplay,relation?:RelationEntity){
  let next;
  if(display.kind==='node'){
    const node:AuthoredViewNodeDisplay={id:display.id,entityId:display.recordId,layerId:display.layerId,
      ...(display.position?{position:structuredClone(display.position)}:{}),
      ...(display.fixed!==undefined?{fixed:display.fixed}:{})};
    next={...config,nodeDisplays:[...config.nodeDisplays,node]};
  }else{
    if(!relation)throw Error('new relation was not created');
    const expected=Object.entries(relation.roles).flatMap(([role,ids])=>ids.map(id=>JSON.stringify([role,id]))).sort();
    const actual=display.branches.map(branch=>JSON.stringify([branch.role,branch.participantId])).sort();
    if(!sameValue(actual,expected))throw Error('relation branches must represent each participant and role');
    for(const branch of display.branches){
      const node=config.nodeDisplays.find(item=>item.id===branch.nodeDisplayId);
      if(!node||node.entityId!==branch.participantId)
        throw Error('relation branch must connect to the chosen participant in this view');
    }
    const relationDisplay={id:display.id,relationId:display.relationId,layerId:display.layerId,branches:structuredClone(display.branches)};
    next={...config,relationDisplays:[...config.relationDisplays,relationDisplay]};
  }
  return next;
}

/** Compose a single new object's display for a subsequent unified graph/view
 * transaction. The service generates only an optional type followed by a new
 * entity. Bind roles to that exact upsert. The combined transaction performs
 * the schema, graph and final view checks on the actual resulting workspace. */
export function planNewLayerDisplay(beforeGraph:GraphSnapshot,view:ViewDefinition,input:LayerCreationInput){
  const config=creationTarget(beforeGraph,view,input);
  const {display,graphOperations:ops}=input;
  const definition=display.kind==='node'?'schema.publish':'schema.relation.publish';
  if(ops.length!==1&&(ops.length!==2||ops[0]!.type!==definition))
    throw Error('expected a single new object and optional schema');
  const op=ops.at(-1)!;
  if(display.kind==='node'){
    if(op.type!=='record.upsert'||op.value.id!==display.recordId)throw Error('new record was not created');
    return appendDisplay(config,display);
  }
  if(op.type!=='relation.upsert'||op.value.id!==display.relationId)throw Error('new relation was not created');
  return appendDisplay(config,display,op.value);
}

/** Stage a newly created graph object and its explicit layer display on private editor copies. */
export function stageLayerAuthoring(current:WorkspaceEditor,currentView:ViewEditor,input:LayerCreationInput){
  const beforeGraph=current.snapshot,beforeView=currentView.view;
  const config=creationTarget(beforeGraph,beforeView,input),display=input.display;
  const editor=WorkspaceEditor.restoreSession(current.exportSession());
  const viewEditor=ViewEditor.restoreSession(currentView.exportSession());
  editor.transact(input.graphOperations);
  const afterGraph=editor.snapshot;
  if(display.kind==='node'&&!afterGraph.records.has(display.recordId))throw Error('new record was not created');
  const next=appendDisplay(config,display,display.kind==='relation'?afterGraph.relations.get(display.relationId):undefined);
  const viewOperation={type:'view.setting' as const,key:AUTHORED_DISPLAY_KEY,value:next};
  viewEditor.transact([viewOperation],afterGraph,input.v3?{authoredLayerDepth:'v3'}:{});
  const historyEntry:CoordinatedLayerHistoryEntry={beforeGraphRevision:beforeGraph.revision,afterGraphRevision:afterGraph.revision,
    viewId:beforeView.id,beforeView,afterView:viewEditor.view};
  const operations=[...structuredClone(input.graphOperations),{type:'view.edit' as const,viewId:beforeView.id,operations:[viewOperation]}];
  return {editor,viewEditor,historyEntry,operations};
}

/** Undo/redo both components on copies; reject intervening changes without discarding either side. */
export function stageCoordinatedLayerHistory(current:WorkspaceEditor,currentView:ViewEditor,entry:CoordinatedLayerHistoryEntry,direction:'undo'|'redo'){
  const expectedGraph=direction==='undo'?entry.afterGraphRevision:entry.beforeGraphRevision;
  const targetGraph=direction==='undo'?entry.beforeGraphRevision:entry.afterGraphRevision;
  const expectedView=direction==='undo'?entry.afterView:entry.beforeView;
  const targetView=direction==='undo'?entry.beforeView:entry.afterView;
  if(current.snapshot.revision!==expectedGraph||currentView.view.id!==entry.viewId||!sameValue(currentView.view,expectedView))
    throw Error('graph or layer view changed; resolve intervening edits before undo/redo');
  const editor=WorkspaceEditor.restoreSession(current.exportSession());
  const viewEditor=ViewEditor.restoreSession(currentView.exportSession());
  if(!editor[direction]()||!viewEditor[direction]()||editor.snapshot.revision!==targetGraph||!sameValue(viewEditor.view,targetView))
    throw Error('graph or layer view history changed; cannot undo/redo safely');
  return {editor,viewEditor};
}

/** Apply the graph history step to its matching view, even if another view is currently open. */
export function stageLayerWorkspaceHistory(current:WorkspaceEditor,views:ViewEditor[],entries:readonly CoordinatedLayerHistoryEntry[],direction:'undo'|'redo'){
  const session=current.exportSession();
  const revision=direction==='undo'?session.current.revision:session.future.at(-1)?.revision;
  if(revision===undefined)return;
  const matches=entries.filter(entry=>entry.afterGraphRevision===revision);
  if(matches.length>1)throw Error('ambiguous joint graph and layer history');
  const entry=matches[0];
  if(entry){
    const index=views.findIndex(view=>view.view.id===entry.viewId);
    if(index<0)throw Error('joint layer view is no longer available');
    const result=stageCoordinatedLayerHistory(current,views[index]!,entry,direction);
    return {editor:result.editor,viewEditors:views.map((view,i)=>i===index?result.viewEditor:view),entry};
  }
  const editor=WorkspaceEditor.restoreSession(session);
  if(!editor[direction]())return;
  return {editor,viewEditors:views,entry:undefined};
}

/** Prevent a view-only undo from splitting a joint graph and layer operation. */
export function assertIndependentViewHistory(current:WorkspaceEditor,currentView:ViewEditor,entries:readonly CoordinatedLayerHistoryEntry[],direction:'undo'|'redo'){
  const view=ViewEditor.restoreSession(currentView.exportSession());
  if(!view[direction]())return;
  const graph=current.exportSession(),revisions=new Set([graph.current,...graph.past,...graph.future].map(state=>state.revision));
  for(const entry of entries){
    if(entry.viewId!==currentView.view.id||!revisions.has(entry.afterGraphRevision))continue;
    const from=direction==='undo'?entry.afterView:entry.beforeView,to=direction==='undo'?entry.beforeView:entry.afterView;
    if(sameValue(currentView.view,from)&&sameValue(view.view,to))
      throw Error('this joint graph and layer change must be undone or redone together');
  }
}
