import type {AuthoredDisplayConfig,AuthoredLayer,AuthoredViewNodeDisplay,ViewDefinition} from '../../core-model/src/index.js';
import type {AuthoredDisplayGraph} from './authored-display.js';
import {planNodeDisplayMoves} from './node-display-move-plan.js';
import type {NodeDisplayMoveOp,NodeDisplayMovePolicy,NodeDisplayMovePreview} from './node-display-move-contract.js';

/** Inspect one move without modifying the view, graph, history or source file. */
export function previewNodeDisplayMove(view:ViewDefinition,graph:AuthoredDisplayGraph,op:NodeDisplayMoveOp,policy?:NodeDisplayMovePolicy):NodeDisplayMovePreview {
  return planNodeDisplayMoves(view,graph,[op],policy).previews[0]!;
}

/** Human-readable layer change, with no inference about historical or navigation semantics. */
export function formatNodeDisplayMoveLayers(effect:{beforeLayerIds:readonly string[];afterLayerIds:readonly string[]},layers:readonly AuthoredLayer[]){
  const names=new Map(layers.map(layer=>[layer.id,layer.name]));
  const format=(ids:readonly string[])=>{
    const unique=[...new Set(ids)];
    if(!unique.length)return '未定位图层';
    return `${unique.map(id=>names.get(id)??'未找到的图层').join('、')}（${unique.length===1?'层内':'跨层'}）`;
  };
  return {before:format(effect.beforeLayerIds),after:format(effect.afterLayerIds)};
}

export interface NodeDisplayMoveApplyOptions {
  /** A workspace batch may pass through a relation-layer mismatch that a later operation repairs. */
  deferRelationLayerMismatch?:boolean;
}

/** Only the relation ownership conflict is deferrable; every other conflict still blocks immediately. */
export function isDeferrableNodeDisplayMoveConflict(conflicts:readonly {kind:string}[]):boolean {
  return conflicts.length>0&&conflicts.every(conflict=>conflict.kind==='relation-display-layer-mismatch');
}

/** Apply one complete move batch from one final-state plan; never publish an intermediate layer state. */
export function applyNodeDisplayMoves(view:ViewDefinition,graph:AuthoredDisplayGraph,ops:readonly NodeDisplayMoveOp[],
  policy?:NodeDisplayMovePolicy,options:NodeDisplayMoveApplyOptions={}):AuthoredDisplayConfig {
  const plan=planNodeDisplayMoves(view,graph,ops,policy);
  if(!plan.canCommit&&!(options.deferRelationLayerMismatch&&isDeferrableNodeDisplayMoveConflict(plan.conflicts)))
    throw Error(`node display moves have unresolved conflicts: ${JSON.stringify(plan.conflicts)}`);
  return plan.config;
}

/** Return an edited configuration; callers commit it as one ViewEditor transaction. */
export function applyNodeDisplayMove(view:ViewDefinition,graph:AuthoredDisplayGraph,op:NodeDisplayMoveOp,policy?:NodeDisplayMovePolicy,
  options:NodeDisplayMoveApplyOptions={}):AuthoredDisplayConfig {
  const plan=planNodeDisplayMoves(view,graph,[op],policy);
  if(!plan.canCommit&&!(options.deferRelationLayerMismatch&&isDeferrableNodeDisplayMoveConflict(plan.conflicts)))
    throw Error(`node display moves have unresolved conflicts: ${JSON.stringify(plan.conflicts)}`);
  const config=plan.config;
  const nodeDisplays=config.nodeDisplays.map((item):AuthoredViewNodeDisplay=>item.id === op.id
    ?{...item,layerId:op.targetLayerId,position:{...item.position,x:op.x,y:op.y},fixed:true}:item);
  return {...config,nodeDisplays};
}
