import {WorkspaceEditor,type EditOperation} from '../../command-engine/src/index.js';
import type {AuthoredDisplayConfig,AuthoredRelationBranch,AuthoredViewNodeDisplay,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,inspectAuthoredDisplay,ViewEditor} from '../../view-engine/src/index.js';
import {sameValue} from './value-equality.js';
import {DISPLAY_CREATION_ORDER_KEY,prepareAuthoredDisplayCreationOrder} from './display-creation-order.js';

export type LayerCreationDisplay=
  |{kind:'node';id:string;recordId:string;layerId:string;position?:{x:number;y:number};fixed?:boolean}
  |{kind:'relation';id:string;relationId:string;layerId:string;branches:AuthoredRelationBranch[]};
export interface LayerCreationInput {graphOperations:EditOperation[];display:LayerCreationDisplay;initialConfig?:AuthoredDisplayConfig;}
export interface CoordinatedLayerHistoryEntry {
  beforeGraphRevision:number;afterGraphRevision:number;viewId:string;beforeView:ViewDefinition;afterView:ViewDefinition;
  beforeImplicitView?:boolean;afterImplicitView?:boolean;
}

/** A confirmed creation must not smuggle unrelated graph or schema edits into its transaction. */
function validateV3Creation(current:WorkspaceEditor,input:LayerCreationInput):void{
  if(!input||typeof input!=='object'||Object.keys(input).some(key=>!['graphOperations','display','initialConfig'].includes(key))||
    !Array.isArray(input.graphOperations)||!input.display||typeof input.display!=='object')throw Error('invalid creation request');
  const display=input.display;
  if(display.kind!=='node'&&display.kind!=='relation')throw Error('invalid creation display kind');
  const allowed=display.kind==='node'?['kind','id','recordId','layerId','position','fixed']:
    ['kind','id','relationId','layerId','branches'];
  if(Object.keys(display).some(key=>!allowed.includes(key)))throw Error('unsupported creation display data');
  const creates=input.graphOperations.filter(op=>op.type===(display.kind==='node'?'record.upsert':'relation.upsert'));
  if(creates.length!==1)throw Error('creation requires exactly one new graph object');
  const created=creates[0];
  if(!created||(created.type!=='record.upsert'&&created.type!=='relation.upsert')||
    created.value.id!==(display.kind==='node'?display.recordId:display.relationId))throw Error('creation graph object does not match its display');
  const publications=input.graphOperations.filter(op=>op.type===(display.kind==='node'?'schema.publish':'schema.relation.publish'));
  if(publications.length>1||input.graphOperations.length!==1+publications.length)throw Error('creation cannot include unrelated graph edits');
  for(const op of publications){
    if(op.type!=='schema.publish'&&op.type!=='schema.relation.publish')throw Error('invalid creation schema');
    const existing=display.kind==='node'?current.schema.getRecordType(op.value.id):current.schema.getRelationType(op.value.id);
    if(existing||op.value.id!==created.value.typeId)throw Error('creation can publish only its own new schema');
  }
}

/** Stage a newly created graph object and its explicit layer display on private editor copies. */
function stageLayerAuthoringInternal(current:WorkspaceEditor,currentView:ViewEditor,input:LayerCreationInput,recordOrder:boolean){
  const beforeGraph=current.snapshot,beforeView=currentView.view,inspection=inspectAuthoredDisplay(beforeView);
  if(inspection.status==='occupied'||inspection.status==='absent'&&!input.initialConfig)throw Error('a supported layer configuration is required');
  if(inspection.status==='authored'&&input.initialConfig)throw Error('cannot replace an existing layer configuration');
  const config=inspection.status==='authored'?inspection.config:structuredClone(input.initialConfig!),display=input.display;
  if(!config.layers.some(layer=>layer.id===display.layerId))throw Error('target layer does not exist');
  if(display.kind==='node'&&beforeGraph.records.has(display.recordId))throw Error('record already exists');
  if(display.kind==='relation'&&beforeGraph.relations.has(display.relationId))throw Error('relation already exists');
  const editor=WorkspaceEditor.restoreSession(current.exportSession());
  const viewEditor=ViewEditor.restoreSession(currentView.exportSession());
  editor.transact(input.graphOperations);
  let next;
  if(display.kind==='node'){
    if(!editor.snapshot.records.has(display.recordId))throw Error('new record was not created');
    const node:AuthoredViewNodeDisplay={id:display.id,entityId:display.recordId,layerId:display.layerId,
      ...(display.position?{position:structuredClone(display.position)}:{}),
      ...(display.fixed!==undefined?{fixed:display.fixed}:{})};
    next={...config,nodeDisplays:[...config.nodeDisplays,node]};
  }else{
    const relation=editor.snapshot.relations.get(display.relationId);
    if(!relation)throw Error('new relation was not created');
    const expected=Object.entries(relation.roles).flatMap(([role,ids])=>ids.map(id=>JSON.stringify([role,id]))).sort();
    const actual=display.branches.map(branch=>JSON.stringify([branch.role,branch.participantId])).sort();
    if(!sameValue(actual,expected))throw Error('relation branches must represent each participant and role');
    for(const branch of display.branches){
      const node=config.nodeDisplays.find(item=>item.id===branch.nodeDisplayId);
      if(!node||node.layerId!==display.layerId||node.entityId!==branch.participantId)
        throw Error('relation branch must connect to the chosen participant in the target layer');
    }
    const relationDisplay={id:display.id,relationId:display.relationId,layerId:display.layerId,branches:structuredClone(display.branches)};
    next={...config,relationDisplays:[...config.relationDisplays,relationDisplay]};
  }
  if(recordOrder){
    if(inspection.status==='absent'&&Object.hasOwn(config,DISPLAY_CREATION_ORDER_KEY))
      throw Error('initial creation order field is occupied');
    next=prepareAuthoredDisplayCreationOrder(config,next,{mode:display.kind==='node'?'single':'unordered'});
  }
  const viewOperation={type:'view.setting' as const,key:AUTHORED_DISPLAY_KEY,value:next};
  viewEditor.transact([viewOperation],editor.snapshot,recordOrder?{authoredLayerDepth:'v3'}:{});
  const historyEntry:CoordinatedLayerHistoryEntry={beforeGraphRevision:beforeGraph.revision,afterGraphRevision:editor.snapshot.revision,
    viewId:beforeView.id,beforeView,afterView:viewEditor.view};
  const operations=[...structuredClone(input.graphOperations),{type:'view.edit' as const,viewId:beforeView.id,operations:[viewOperation]}];
  return {editor,viewEditor,historyEntry,operations};
}

/** Existing pre-V3 entry point; it leaves unknown authored fields untouched. */
export function stageLayerAuthoring(current:WorkspaceEditor,currentView:ViewEditor,input:LayerCreationInput){
  return stageLayerAuthoringInternal(current,currentView,input,false);
}

/** Call only with a workspace already validated as V3; the existing history stays authoritative. */
export function stageLayerAuthoringV3(current:WorkspaceEditor,currentView:ViewEditor,input:LayerCreationInput){
  if(current.exportSession().formatVersion!==2)throw Error('V3 authoring requires a validated V3 editor');
  validateV3Creation(current,input);
  return stageLayerAuthoringInternal(current,currentView,input,true);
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
