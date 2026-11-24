import type {AuthoredViewNodeDisplay,GraphSnapshot,RecordEntity,RelationEntity,ViewDefinition} from '../../core-model/src/index.js';
import {inspectAuthoredDisplay,previewNodeDisplayMove,ViewEditor,type NodeDisplayMoveConflict,
  type NodeDisplayMoveOp,type NodeDisplayMovePolicy,type NodeDisplayMovePreview,type NodeDisplayMoveTransitionEffect,
  type ViewOp,type ViewSession} from '../../view-engine/src/index.js';
import {sameValue} from './value-equality.js';
import type {CrossViewCutPlan} from './cross-view-cut.js';

export type CutWorkspaceVersion='0.5.1'|'0.5.2'|'0.5.3';
export interface CutClipboardSelection {projectId:string;workspaceVersion:CutWorkspaceVersion;viewId:string;displayIds:string[];}
export interface CutPasteTarget {id:string;targetLayerId:string;x:number;y:number;duplicate?:'keep-both';removeTransitions?:string[];}
export type CutPasteConflict=(Exclude<NodeDisplayMoveConflict,{kind:'transition-same-layer'}>&{nodeDisplayId:string})|
  {kind:'transition-same-layer';transitionId:string;nodeDisplayId:string;choices:readonly ['remove-transition','cancel'];
    endpoints?:{id:string;name:string;layer:string}[]};
export type CutPasteNodePreview=Omit<NodeDisplayMovePreview,'conflicts'>&{conflicts:CutPasteConflict[]};
export interface CutPasteRelationEffect {
  displayId:string;relation:RelationEntity;branchIds:string[];beforeLayerIds:string[];afterLayerIds:string[];
}
export interface CutPastePreview {
  token:object;nodes:CutPasteNodePreview[];relations:CutPasteRelationEffect[];
  transitions:NodeDisplayMoveTransitionEffect[];conflicts:CutPasteConflict[];uninspectedDisplayIds:string[];canCommit:boolean;
  command?:{type:'view.edit';viewId:string;operations:ViewOp[]};
  crossView?:Omit<CrossViewCutPlan,'operations'>;
}
export interface CutPasteStage {viewEditor:ViewEditor;command:NonNullable<CutPastePreview['command']>;receipt:object;}

type PendingCut={projectId:string;workspaceVersion:CutWorkspaceVersion;viewId:string;nodes:AuthoredViewNodeDisplay[];records:[string,RecordEntity][];token:object};
type TargetInput={projectId:string;workspaceVersion:string;viewEditor:ViewEditor;graph:GraphSnapshot;targets:readonly CutPasteTarget[];policy?:NodeDisplayMovePolicy};
type Plan=Omit<CutPastePreview,'token'>;
type PreviewState={pending:object;baselineView:ViewSession;baselineGraph:ReturnType<typeof graphBaseline>;
  targets:CutPasteTarget[];policy?:NodeDisplayMovePolicy;plan:Plan};
type StageState={pending:object;projectId:string;view:ViewSession;graph:ReturnType<typeof graphBaseline>};

function nonempty(value:unknown,label:string):asserts value is string{
  if(typeof value!=='string'||!value.trim())throw Error(`${label} must be a non-empty string`);
}
function workspaceVersion(value:unknown):asserts value is CutWorkspaceVersion{
  if(value!=='0.5.1'&&value!=='0.5.2'&&value!=='0.5.3')throw Error(`unsupported workspace version for cut: ${String(value)}`);
}
function graphBaseline(graph:GraphSnapshot){
  if(!graph||!Number.isSafeInteger(graph.revision)||graph.revision<0||!(graph.records instanceof Map)||
    !(graph.relations instanceof Map)||!(graph.sources instanceof Map))throw Error('a current graph snapshot is required');
  return structuredClone({revision:graph.revision,records:[...graph.records],
    relations:[...graph.relations],sources:[...graph.sources]});
}
function selectedNodes(view:ViewDefinition,ids:readonly string[]):AuthoredViewNodeDisplay[]{
  const inspection=inspectAuthoredDisplay(view);
  if(inspection.status!=='authored')throw Error('a supported layer configuration is required');
  const nodes=ids.map(id=>inspection.config.nodeDisplays.find(node=>node.id===id));
  if(nodes.some(node=>!node))throw Error('a selected display is missing');
  return nodes.map(node=>structuredClone(node!));
}

/** Session-only cut mark. No graph, view, clipboard OS resource or edit history changes at cut time. */
export class CutClipboardController {
  private pending:PendingCut|undefined;
  private previews=new WeakMap<object,PreviewState>();
  private stages=new WeakMap<object,StageState>();

  get selection():CutClipboardSelection|null{
    return this.pending?{projectId:this.pending.projectId,workspaceVersion:this.pending.workspaceVersion,viewId:this.pending.viewId,
      displayIds:this.pending.nodes.map(node=>node.id)}:null;
  }
  cut(input:{projectId:string;workspaceVersion:string;viewEditor:ViewEditor;graph:GraphSnapshot;displayIds:readonly string[]}):CutClipboardSelection{
    nonempty(input.projectId,'project ID');workspaceVersion(input.workspaceVersion);graphBaseline(input.graph);
    if(!Array.isArray(input.displayIds)||!input.displayIds.length||input.displayIds.some(id=>typeof id!=='string'||!id.trim())||
      new Set(input.displayIds).size!==input.displayIds.length)throw Error('select distinct node displays');
    const view=input.viewEditor.view,nodes=selectedNodes(view,input.displayIds);
    for(const node of nodes)if(!input.graph.records.has(node.entityId))throw Error(`selected record ${node.entityId} is missing`);
    const records=[...new Set(nodes.map(node=>node.entityId))].map(id=>[id,structuredClone(input.graph.records.get(id)!)] as [string,RecordEntity]);
    this.pending={projectId:input.projectId,workspaceVersion:input.workspaceVersion,viewId:view.id,nodes,records,token:{}};
    return this.selection!;
  }
  cancel():void{this.pending=undefined;}

  /** Check the marked source and shared records against the authoritative snapshot. */
  assertCurrent(input:{projectId:string;workspaceVersion:string;viewEditor:ViewEditor;graph:GraphSnapshot}):void{
    const pending=this.pending;if(!pending)throw Error('no cut selection is pending');
    workspaceVersion(input.workspaceVersion);
    if(input.projectId!==pending.projectId||input.workspaceVersion!==pending.workspaceVersion||input.viewEditor.view.id!==pending.viewId)
      throw Error('cut belongs to a different project or view');
    graphBaseline(input.graph);
    if(!sameValue(selectedNodes(input.viewEditor.view,pending.nodes.map(node=>node.id)),pending.nodes))throw Error('cut selection changed; cut it again');
    if(!sameValue(pending.records.map(([id])=>[id,input.graph.records.get(id)]),pending.records))throw Error('cut record changed; cut it again');
  }

  private plan(input:TargetInput):Plan{
    const pending=this.pending;
    if(!pending)throw Error('no cut selection is pending');
    workspaceVersion(input.workspaceVersion);
    if(input.workspaceVersion!==pending.workspaceVersion)throw Error('workspace version changed since cut');
    if(input.projectId!==pending.projectId)throw Error('cross-project cut and paste is not supported');
    const view=input.viewEditor.view;
    if(view.id!==pending.viewId)throw Error('cut and paste across views is not supported');
    graphBaseline(input.graph);
    const selected=selectedNodes(view,pending.nodes.map(node=>node.id));
    if(!sameValue(selected,pending.nodes))throw Error('cut selection changed; cut it again');
    const records=pending.records.map(([id])=>[id,input.graph.records.get(id)]);
    if(!sameValue(records,pending.records))throw Error('cut record changed; cut it again');
    if(!Array.isArray(input.targets)||input.targets.length!==selected.length)throw Error('each selected display requires one target');
    if(input.policy!==undefined&&(!input.policy||typeof input.policy.allowedRelationTypes!=='function'))throw Error('invalid move policy');
    const targets=new Map<string,CutPasteTarget>();
    for(const target of input.targets){
      if(!target||typeof target!=='object'||Object.keys(target).some(key=>!['id','targetLayerId','x','y','duplicate','removeTransitions'].includes(key)))
        throw Error('invalid paste target');
      nonempty(target.id,'target display ID');nonempty(target.targetLayerId,'target layer ID');
      if(!Number.isFinite(target.x)||!Number.isFinite(target.y))throw Error('target position must have finite x and y');
      if(target.duplicate!==undefined&&target.duplicate!=='keep-both')throw Error('unsupported duplicate resolution');
      if(target.removeTransitions!==undefined&&(!Array.isArray(target.removeTransitions)||target.removeTransitions.some((id:unknown)=>typeof id!=='string'||!id.trim())||new Set(target.removeTransitions).size!==target.removeTransitions.length))throw Error('invalid transition resolution');
      if(targets.has(target.id)||!selected.some(node=>node.id===target.id))throw Error('target does not match the selected displays');
      targets.set(target.id,structuredClone(target));
    }
    const simulation=ViewEditor.restoreSession(input.viewEditor.exportSession()),ops:ViewOp[]=[],nodes:CutPasteNodePreview[]=[];
    const conflicts:CutPasteConflict[]=[],relations=new Map<string,CutPasteRelationEffect>(),transitions=new Map<string,NodeDisplayMoveTransitionEffect>();
    for(const node of selected){
      const target=targets.get(node.id);
      if(!target)throw Error('each selected display requires one target');
      const move:NodeDisplayMoveOp={type:'node-display.move',id:node.id,targetLayerId:target.targetLayerId,
        x:target.x,y:target.y,expectedEntityId:node.entityId,...(target.duplicate?{duplicate:target.duplicate}:{}),...(target.removeTransitions?.length?{removeTransitions:target.removeTransitions}:{})};
      const sameLayer=node.layerId===target.targetLayerId;
      const step=previewNodeDisplayMove(simulation.view,input.graph,sameLayer?{...move,duplicate:'keep-both'}:move);
      const transitionDetails=(id:string)=>{const inspection=inspectAuthoredDisplay(simulation.view);if(inspection.status!=='authored')return;
        const route=inspection.config.transitions?.find(item=>item.id===id);if(!route)return;
        return [route.upperNodeDisplayId,route.lowerNodeDisplayId].map(id=>{const display=inspection.config.nodeDisplays.find(item=>item.id===id);
          const record=display&&input.graph.records.get(display.entityId),name=record?.fields.name;
          return {id,name:typeof name==='string'?name:display?.entityId??id,layer:inspection.config.layers.find(layer=>layer.id===display?.layerId)?.name??display?.layerId??''};});};
      const stepConflicts:CutPasteConflict[]=step.conflicts.map(conflict=>conflict.kind==='transition-same-layer'
        ?{kind:'transition-same-layer',transitionId:conflict.transitionId,nodeDisplayId:node.id,choices:['remove-transition','cancel'],endpoints:transitionDetails(conflict.transitionId)}
        :{...conflict,nodeDisplayId:node.id});
      nodes.push({...step,conflicts:stepConflicts});
      for(const effect of step.relations){
        const relation=input.graph.relations.get(effect.relationId);
        if(!relation)throw Error(`missing relation ${effect.relationId}`);
        const existing=relations.get(effect.displayId);
        if(existing){existing.afterLayerIds=[...effect.afterLayerIds];existing.branchIds=[...new Set([...existing.branchIds,...effect.branchIds])];}
        else relations.set(effect.displayId,{displayId:effect.displayId,relation:structuredClone(relation),branchIds:[...effect.branchIds],
          beforeLayerIds:[...effect.beforeLayerIds],afterLayerIds:[...effect.afterLayerIds]});
      }
      for(const effect of step.transitions){
        const existing=transitions.get(effect.transitionId);
        transitions.set(effect.transitionId,existing?{...existing,afterLayerIds:effect.afterLayerIds,
          becomesSameLayer:existing.becomesSameLayer||effect.becomesSameLayer}:structuredClone(effect));
      }
      conflicts.push(...stepConflicts);
      if(!step.canCommit)break;
      const operation:ViewOp=sameLayer?{type:'node-displays.position',layerId:node.layerId,
        items:[{id:node.id,position:{x:target.x,y:target.y}}]}:move;
      simulation.transact([operation],input.graph);ops.push(operation);
    }
    // Policy describes the committed arrangement, not a transient intermediate move.
    if(input.policy&&ops.length===selected.length){
      for(const node of selected){
        const target=targets.get(node.id)!;
        const finalMove:NodeDisplayMoveOp={type:'node-display.move',id:node.id,targetLayerId:target.targetLayerId,
          x:target.x,y:target.y,expectedEntityId:node.entityId,duplicate:'keep-both'};
        const final=previewNodeDisplayMove(simulation.view,input.graph,finalMove,input.policy);
        const policyConflicts=final.conflicts.filter(conflict=>conflict.kind==='relation-type-not-permitted')
          .map(conflict=>({...conflict,nodeDisplayId:node.id}));
        conflicts.push(...policyConflicts);
        const nodePreview=nodes.find(item=>item.operation.id===node.id)!;
        nodePreview.conflicts.push(...policyConflicts);
        if(policyConflicts.length)nodePreview.canCommit=false;
      }
    }
    const canCommit=conflicts.length===0&&ops.length===selected.length;
    return {nodes,relations:[...relations.values()],transitions:[...transitions.values()],conflicts,
      uninspectedDisplayIds:selected.slice(nodes.length).map(node=>node.id),canCommit,
      ...(canCommit?{command:{type:'view.edit' as const,viewId:view.id,operations:ops}}:{})};
  }

  /** Preview from the current revision. Effects and conflicts are recomputed before staging. */
  previewPaste(input:TargetInput):CutPastePreview{
    const plan=this.plan(input),token={};
    this.previews.set(token,{pending:this.pending!.token,baselineView:input.viewEditor.exportSession(),
      baselineGraph:graphBaseline(input.graph),targets:input.targets.map(target=>structuredClone(target)),policy:input.policy,plan:structuredClone(plan)});
    return {...structuredClone(plan),token};
  }

  /** Stage on a new editor; the caller publishes it and confirms only after persistence succeeds. */
  stagePaste(input:{projectId:string;workspaceVersion:string;viewEditor:ViewEditor;graph:GraphSnapshot;preview:CutPastePreview}):CutPasteStage{
    const saved=input.preview?.token&&this.previews.get(input.preview.token);
    if(!saved||!this.pending||saved.pending!==this.pending.token)throw Error('cut preview is invalid or stale');
    workspaceVersion(input.workspaceVersion);
    if(input.workspaceVersion!==this.pending.workspaceVersion)throw Error('workspace version changed since cut');
    if(input.projectId!==this.pending.projectId)throw Error('cross-project cut and paste is not supported');
    if(!sameValue(input.viewEditor.exportSession(),saved.baselineView)||!sameValue(graphBaseline(input.graph),saved.baselineGraph))
      throw Error('cut preview is stale: graph or view changed');
    if(!saved.plan.canCommit||!saved.plan.command)throw Error('cut preview has unresolved conflicts');
    const fresh=this.plan({projectId:input.projectId,workspaceVersion:input.workspaceVersion,viewEditor:input.viewEditor,graph:input.graph,
      targets:saved.targets,policy:saved.policy});
    if(!fresh.canCommit||!fresh.command||!sameValue(fresh.command,saved.plan.command))throw Error('cut preview changed or has unresolved conflicts');
    const editor=ViewEditor.restoreSession(saved.baselineView);
    editor.transact(fresh.command.operations,input.graph);
    const receipt={};this.stages.set(receipt,{pending:this.pending.token,projectId:input.projectId,
      view:editor.exportSession(),graph:graphBaseline(input.graph)});
    return {viewEditor:editor,command:structuredClone(fresh.command),receipt};
  }

  /** Clear the mark only when the caller presents the published staged view and matching graph. */
  confirmPaste(input:{projectId:string;workspaceVersion:string;viewEditor:ViewEditor;graph:GraphSnapshot;receipt:object}):void{
    workspaceVersion(input.workspaceVersion);
    const staged=this.stages.get(input.receipt);
    if(!staged||!this.pending||input.workspaceVersion!==this.pending.workspaceVersion||staged.pending!==this.pending.token||staged.projectId!==input.projectId||
      !sameValue(input.viewEditor.exportSession(),staged.view)||!sameValue(graphBaseline(input.graph),staged.graph))
      throw Error('published cut result does not match the staged result');
    this.pending=undefined;this.stages.delete(input.receipt);
  }
}
