import type {AuthoredDisplayConfig} from '../../core-model/src/index.js';
import {authoredNavigationEvidence,authoredTransitionDuplicateIds,parseAuthoredDisplay,type AuthoredNavigationEvidence} from './authored-display.js';
import type {CrossLayerRelationQuery} from './cross-layer-relation-candidates.js';

/** The input graph must come from the same caller-owned workspace snapshot as config. */
export interface AuthoredLayerNavigationInput extends CrossLayerRelationQuery {
  targetLayerId:string;
  /** Recorded creation ordinals for node displays, not IDs, layer order or array positions. */
  creationOrder?:ReadonlyMap<string,number>;
  /** A caller- or author-selected destination, which must still be a valid candidate. */
  preferredTargetId?:string;
  /** Carry prior invalidations until the mapping is explicitly reattached. */
  invalidatedTransitionIds?:ReadonlySet<string>;
}
export interface AuthoredLayerNavigationCandidate {
  nodeDisplayId:string;entityId:string;layerId:string;visible:boolean;
  /** Explicit transition IDs that connect the current focus to this display. */
  mappingIds:string[];
  /** Historical relations between the two endpoint records, for context only; never navigation qualification. */
  evidence?:AuthoredNavigationEvidence[];
}
export interface AuthoredLayerMappingIssue {kind:'transition';transitionId:string;reason:string;}
export type AuthoredLayerNavigationIssue=AuthoredLayerMappingIssue;
interface CandidateSet {candidates:AuthoredLayerNavigationCandidate[];issues:AuthoredLayerNavigationIssue[];}
export type AuthoredLayerNavigationResult=
  |(CandidateSet&{kind:'target';target:AuthoredLayerNavigationCandidate;reason:'preferred'|'only-candidate'|'creation-order'})
  |(CandidateSet&{kind:'unmapped';reason:'no-valid-candidates'})
  |(CandidateSet&{kind:'choice-required';reason:'creation-order-unavailable'|'creation-order-ambiguous'|'preferred-target-unavailable'});
export type AuthoredEditingLayerSwitchInput=Omit<AuthoredLayerNavigationInput,'nodeDisplayId'>&{nodeDisplayId?:string;hasCachedCamera:boolean};
export type AuthoredEditingLayerSwitchPlan=AuthoredLayerNavigationResult|{kind:'cached-camera'}|
  {kind:'current-layer';nodeDisplayId:string}|{kind:'origin';reason:'no-linked-display'};

/**
 * Resolve another layer from the current display, using only explicit layer transitions.
 * Ordinary relation displays, camera position, layer order, record identity and entry history
 * never create a navigation candidate. Multiple old candidates without recorded creation order
 * remain explicit instead of receiving fabricated order. Hidden destinations stay annotated;
 * this function never reveals a layer.
 */
export function resolveAuthoredLayerNavigation(input:AuthoredLayerNavigationInput):AuthoredLayerNavigationResult {
  const config=parseAuthoredDisplay(input.config);
  if(!config)throw Error('config must be a supported authored display');
  if(typeof input.targetLayerId!=='string'||!input.targetLayerId.trim()||!config.layers.some(layer=>layer.id===input.targetLayerId))
    throw Error(`unknown target layer ${String(input.targetLayerId)}`);
  if(input.creationOrder!==undefined&&(!input.creationOrder||typeof input.creationOrder.get!=='function'))throw Error('creationOrder must be a map');
  if(input.invalidatedTransitionIds!==undefined&&(!input.invalidatedTransitionIds||typeof input.invalidatedTransitionIds.has!=='function'))
    throw Error('invalidatedTransitionIds must be a set');
  if(input.preferredTargetId!==undefined&&(typeof input.preferredTargetId!=='string'||!input.preferredTargetId.trim()))
    throw Error('preferredTargetId must be a non-empty ID');
  const issues:AuthoredLayerNavigationIssue[]=[],groups=new Map<string,AuthoredLayerNavigationCandidate>();
  const nodes=new Map(config.nodeDisplays.map(node=>[node.id,node])),layers=new Map(config.layers.map(layer=>[layer.id,layer]));
  const source=nodes.get(input.nodeDisplayId);
  const visible=(node:{id:string;layerId:string})=>{
    const layer=layers.get(node.layerId);
    return !!layer&&(layer.visible||(input.sessionRevealedLayerIds?.has(node.layerId)??false))&&
      !(input.sessionHiddenLayerIds?.has(node.layerId)??false)&&(input.visibleNodeDisplayIds?.has(node.id)??true);
  };
  const group=(node:{id:string;entityId:string;layerId:string})=>{
    let value=groups.get(node.id);
    if(!value){value={nodeDisplayId:node.id,entityId:node.entityId,layerId:node.layerId,visible:visible(node),mappingIds:[]};groups.set(node.id,value);}
    return value;
  };
  // The only navigation source is the author's explicit transition list. A relation display that
  // happens to span two layers is a diagnosis item, never a navigation candidate.
  const duplicateTransitions=authoredTransitionDuplicateIds(config);
  for(const route of config.transitions??[]){
    const otherId=route.upperNodeDisplayId===input.nodeDisplayId?route.lowerNodeDisplayId:
      route.lowerNodeDisplayId===input.nodeDisplayId?route.upperNodeDisplayId:undefined;
    if(!otherId)continue;
    const bad=(reason:string)=>issues.push({kind:'transition',transitionId:route.id,reason});
    if(duplicateTransitions.has(route.id)){bad('transition-duplicate');continue;}
    if(input.invalidatedTransitionIds?.has(route.id)){bad('requires-reattachment');continue;}
    const other=nodes.get(otherId);
    if(!source||!other){bad('node-display-missing');continue;}
    if(!layers.has(source.layerId)||!layers.has(other.layerId)){bad('layer-missing');continue;}
    if(source.layerId===other.layerId){bad('transition-same-layer');continue;}
    const sourceRecord=input.graph.records.get(source.entityId),otherRecord=input.graph.records.get(other.entityId);
    if(!sourceRecord||sourceRecord.id!==source.entityId||!otherRecord||otherRecord.id!==other.entityId){bad('record-missing');continue;}
    if(other.layerId!==input.targetLayerId)continue;
    const target=group(other);
    target.mappingIds.push(route.id);
    if(!target.evidence){
      const evidence=authoredNavigationEvidence(input,source.entityId,other.entityId);
      if(evidence.length)target.evidence=evidence;
    }
  }
  const candidates=[...groups.values()];
  if(!candidates.length)return {kind:'unmapped',reason:'no-valid-candidates',candidates,issues};
  if(input.preferredTargetId!==undefined){
    const target=groups.get(input.preferredTargetId);
    return target?{kind:'target',target,reason:'preferred',candidates,issues}:
      {kind:'choice-required',reason:'preferred-target-unavailable',candidates,issues};
  }
  if(candidates.length===1)return {kind:'target',target:candidates[0]!,reason:'only-candidate',candidates,issues};
  const ordinals=candidates.map(candidate=>input.creationOrder?.get(candidate.nodeDisplayId));
  if(ordinals.some(order=>order===undefined))return {kind:'choice-required',reason:'creation-order-unavailable',candidates,issues};
  if(ordinals.some(order=>!Number.isSafeInteger(order)||order!<0))throw Error('creation order must contain non-negative safe integers');
  if(new Set(ordinals).size!==ordinals.length)return {kind:'choice-required',reason:'creation-order-ambiguous',candidates,issues};
  const earliest=(ordinals as number[]).reduce((smallest,order)=>Math.min(smallest,order),Number.POSITIVE_INFINITY);
  const target=candidates[ordinals.indexOf(earliest)]!;
  return {kind:'target',target,reason:'creation-order',candidates,issues};
}

/** Layer-list switching restores a cached editing camera independently from semantic reading navigation. */
export function planAuthoredEditingLayerSwitch(input:AuthoredEditingLayerSwitchInput):AuthoredEditingLayerSwitchPlan {
  const config=parseAuthoredDisplay(input.config);
  if(!config)throw Error('config must be a supported authored display');
  if(!config.layers.some(layer=>layer.id===input.targetLayerId))throw Error(`unknown target layer ${input.targetLayerId}`);
  if(typeof input.hasCachedCamera!=='boolean')throw Error('hasCachedCamera must be a boolean');
  if(input.hasCachedCamera)return {kind:'cached-camera'};
  if(input.nodeDisplayId===undefined)return {kind:'origin',reason:'no-linked-display'};
  if(config.nodeDisplays.some(node=>node.id===input.nodeDisplayId&&node.layerId===input.targetLayerId))
    return {kind:'current-layer',nodeDisplayId:input.nodeDisplayId};
  const result=resolveAuthoredLayerNavigation({...input,config,nodeDisplayId:input.nodeDisplayId});
  return result.kind==='unmapped'?{kind:'origin',reason:'no-linked-display'}:result;
}

export interface AuthoredLayerHistoryPoint<Camera=unknown,Session=unknown> {
  viewId:string;layerId:string;focusNodeDisplayId:string|null;camera:Camera;session?:Session;
}
export interface AuthoredLayerHistoryPreview<Camera=unknown,Session=unknown> {token:number;point:AuthoredLayerHistoryPoint<Camera,Session>;}

/**
 * Session-only history. Record the actual prior state after a navigation has
 * succeeded; a camera pan alone is not a visit. Preview lets the caller check
 * the point still exists before consuming it. A stale token never pops history.
 */
export class AuthoredLayerNavigationHistory<Camera=unknown,Session=unknown> {
  private entries:AuthoredLayerHistoryPreview<Camera,Session>[]=[];
  private nextToken=1;
  recordBeforeNavigation(point:AuthoredLayerHistoryPoint<Camera,Session>):void {
    if(!point||typeof point.viewId!=='string'||!point.viewId.trim()||typeof point.layerId!=='string'||!point.layerId.trim()||
      point.focusNodeDisplayId!==null&&(typeof point.focusNodeDisplayId!=='string'||!point.focusNodeDisplayId.trim()))
      throw Error('navigation history requires a view, layer and optional focus display');
    if(!Number.isSafeInteger(this.nextToken))throw Error('navigation history token overflow');
    this.entries.push({token:this.nextToken++,point:structuredClone(point)});
  }
  peekBack():AuthoredLayerHistoryPreview<Camera,Session>|null {
    const entry=this.entries.at(-1);return entry?structuredClone(entry):null;
  }
  commitBack(token:number):AuthoredLayerHistoryPoint<Camera,Session>|null {
    const entry=this.entries.at(-1);
    if(!entry||entry.token!==token)return null;
    this.entries.pop();return structuredClone(entry.point);
  }
}
