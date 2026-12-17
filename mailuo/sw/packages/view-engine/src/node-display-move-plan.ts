import {preserveTopicSides} from './topic-sides.js';
import {retainTopicParents} from './topic-integrity.js';
import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,ViewDefinition} from '../../core-model/src/index.js';
import {inspectAuthoredDisplay,type AuthoredDisplayGraph} from './authored-display.js';
import type {NodeDisplayMoveConflict,NodeDisplayMoveOp,NodeDisplayMovePolicy,NodeDisplayMovePreview,
  NodeDisplayMoveRelationEffect,NodeDisplayMoveRelationSummary,NodeDisplayMoveTransitionEffect} from './node-display-move-contract.js';

function nonempty(value:unknown,name:string):asserts value is string {
  if(typeof value!=='string'||!value.trim())throw Error(`${name} must be a non-empty string`);
}

function displayLabel(value:unknown,fallback:string):string {
  return typeof value==='string'&&value.trim()?value:fallback;
}

function validateMove(op:NodeDisplayMoveOp):void {
  if(op?.type!=='node-display.move')throw Error('expected node-display.move');
  nonempty(op.id,'node display ID');nonempty(op.targetLayerId,'target layer ID');
  if(!Number.isFinite(op.x)||!Number.isFinite(op.y))throw Error('target position must have finite x and y');
  if(op.expectedEntityId!==undefined)nonempty(op.expectedEntityId,'expected entity ID');
  if(op.duplicate!==undefined&&op.duplicate!=='keep-both')throw Error('unsupported duplicate resolution');
  if(op.removeTransitions!==undefined&&(!Array.isArray(op.removeTransitions)||
    op.removeTransitions.some(id=>typeof id!=='string'||!id.trim())||new Set(op.removeTransitions).size!==op.removeTransitions.length))
    throw Error('removeTransitions must contain unique transition IDs');
}

type RelationDisplay=AuthoredDisplayConfig['relationDisplays'][number];
type PlannedRelationEffect={
  display:RelationDisplay;
  relationTypeId:string;
  relationLabel:string;
  beforeLayerIds:string[];
  afterLayerIds:string[];
  branchIdsByNode:Map<string,string[]>;
  affectedNodeDisplayIds:string[];
  movedBranchIds:string[];
};

function affectsNode(conflict:NodeDisplayMoveConflict,nodeDisplayId:string):boolean {
  return conflict.kind==='duplicate-node-display'?conflict.nodeDisplayId===nodeDisplayId:
    conflict.affectedNodeDisplayIds.includes(nodeDisplayId);
}

export interface NodeDisplayMovePlan {
  config:AuthoredDisplayConfig;
  previews:NodeDisplayMovePreview[];
  /** One summary per affected relation display, not one copy per moved node. */
  relations:NodeDisplayMoveRelationSummary[];
  transitions:NodeDisplayMoveTransitionEffect[];
  /** One shared conflict per relation display, transition or duplicate target. */
  conflicts:NodeDisplayMoveConflict[];
  canCommit:boolean;
}

/**
 * One structural planner for preview, apply and batch apply. It evaluates the complete final
 * arrangement before creating any preview, so an intermediate arrangement never decides whether
 * a complete batch is legal. Ordinary relations must keep all branches in their own layer (R1).
 * Relation conflicts are owned by the relation display and computed once for the whole batch.
 */
export function planNodeDisplayMoves(view:ViewDefinition,graph:AuthoredDisplayGraph,ops:readonly NodeDisplayMoveOp[],
  policy?:NodeDisplayMovePolicy):NodeDisplayMovePlan {
  if(!Array.isArray(ops)||!ops.length)throw Error('display moves require a nonempty batch');
  const inspected=inspectAuthoredDisplay(view);
  if(inspected.status!=='authored')throw Error('the view has no editable authored layers');
  const config=inspected.config,nodes=new Map(config.nodeDisplays.map(node=>[node.id,node])),
    layers=new Map(config.layers.map(layer=>[layer.id,layer])),byId=new Map<string,NodeDisplayMoveOp>();
  for(const op of ops){
    validateMove(op);
    if(byId.has(op.id))throw Error('invalid or duplicate display move');
    byId.set(op.id,op);
  }
  for(const [id,op] of byId){
    const node=nodes.get(id);
    if(!node)throw Error(`unknown node display ${id}`);
    if(!layers.has(op.targetLayerId))throw Error(`unknown target layer ${op.targetLayerId}`);
    if(!layers.has(node.layerId))throw Error(`unknown source layer ${node.layerId}`);
    if(!graph.records.has(node.entityId))throw Error(`unknown node ${node.entityId}`);
    if(op.expectedEntityId!==undefined&&op.expectedEntityId!==node.entityId)
      throw Error('selected node display no longer references the expected node');
  }

  const finalNodes=new Map<string,AuthoredViewNodeDisplay>();
  for(const node of config.nodeDisplays){
    const op=byId.get(node.id);
    finalNodes.set(node.id,op?{...node,layerId:op.targetLayerId,position:{...node.position,x:op.x,y:op.y},fixed:true}:node);
  }
  const layerOf=(values:ReadonlyMap<string,AuthoredViewNodeDisplay>,id:string):string=>{
    const display=values.get(id);
    if(!display)throw Error(`unknown node display ${id}`);
    return display.layerId;
  };

  // A removal is globally effective: one item may remove the transition for both moved endpoints.
  const removed=new Set<string>();
  for(const op of byId.values())for(const id of op.removeTransitions??[]){
    const route=config.transitions?.find(value=>value.id===id);
    if(!route)throw Error(`transition ${id} is not an affected same-layer transition`);
    const before=[layerOf(nodes,route.upperNodeDisplayId),layerOf(nodes,route.lowerNodeDisplayId)];
    const after=[layerOf(finalNodes,route.upperNodeDisplayId),layerOf(finalNodes,route.lowerNodeDisplayId)];
    const becomesSameLayer=before[0]!==before[1]&&after[0]===after[1];
    if(!becomesSameLayer||![route.upperNodeDisplayId,route.lowerNodeDisplayId].includes(op.id))
      throw Error(`transition ${id} is not an affected same-layer transition`);
    removed.add(id);
  }

  // Compute relation ownership once per display, from the complete final arrangement.
  const relationEffects:PlannedRelationEffect[]=[];
  const conflicts:NodeDisplayMoveConflict[]=[];
  for(const display of config.relationDisplays){
    const movedBranches=display.branches.filter(branch=>byId.has(branch.nodeDisplayId));
    if(!movedBranches.length)continue;
    const relation=graph.relations.get(display.relationId);
    if(!relation)throw Error(`unknown relation ${display.relationId}`);
    const beforeLayerIds=[...new Set(display.branches.map(branch=>layerOf(nodes,branch.nodeDisplayId)))];
    const afterLayerIds=[...new Set(display.branches.map(branch=>layerOf(finalNodes,branch.nodeDisplayId)))];
    const branchIdsByNode=new Map<string,string[]>();
    for(const branch of movedBranches){
      const ids=branchIdsByNode.get(branch.nodeDisplayId);
      if(ids)ids.push(branch.id);else branchIdsByNode.set(branch.nodeDisplayId,[branch.id]);
    }
    const effect:PlannedRelationEffect={display,relationTypeId:relation.typeId,
      relationLabel:displayLabel(relation.fields.alias,relation.typeId),beforeLayerIds,afterLayerIds,
      branchIdsByNode,affectedNodeDisplayIds:[...branchIdsByNode.keys()],movedBranchIds:movedBranches.map(branch=>branch.id)};
    relationEffects.push(effect);
    // The relation display itself is the layer owner. All of its branches, including branches
    // moved by another item in this batch, must end in that same layer.
    const sameBranchLayer=afterLayerIds.length===1;
    const displayLayerKnown=layers.has(display.layerId);
    if(!sameBranchLayer||(displayLayerKnown&&afterLayerIds[0]!==display.layerId))
      conflicts.push({kind:'relation-display-layer-mismatch',id:`relation-display-layer-mismatch:${display.id}`,
        displayId:display.id,relationId:display.relationId,affectedNodeDisplayIds:effect.affectedNodeDisplayIds,
        affectedBranchIds:effect.movedBranchIds,beforeLayerIds,afterLayerIds,choices:['cancel']});
    if(policy&&!sameBranchLayer){
      const targets=[...new Set(movedBranches.map(branch=>layerOf(finalNodes,branch.nodeDisplayId)))];
      let denied=false;
      for(const target of targets){
        for(const otherLayerId of afterLayerIds.filter(id=>id!==target)){
          const allowed=policy.allowedRelationTypes(otherLayerId,target);
          if(allowed!==undefined&&!allowed.includes(relation.typeId)){denied=true;break;}
        }
        if(denied)break;
      }
      if(denied)conflicts.push({kind:'relation-type-not-permitted',
        id:`relation-type-not-permitted:${display.id}`,displayId:display.id,relationId:display.relationId,
        relationTypeId:relation.typeId,affectedNodeDisplayIds:effect.affectedNodeDisplayIds,choices:['cancel']});
    }
  }

  const transitionEffects=new Map<string,NodeDisplayMoveTransitionEffect>();
  for(const route of config.transitions??[]){
    const ids=[route.upperNodeDisplayId,route.lowerNodeDisplayId];
    const affectedNodeDisplayIds=[...new Set(ids.filter(id=>byId.has(id)))];
    if(!affectedNodeDisplayIds.length)continue;
    const beforeLayerIds=ids.map(id=>layerOf(nodes,id)),afterLayerIds=ids.map(id=>layerOf(finalNodes,id));
    const becomesSameLayer=beforeLayerIds[0]!==beforeLayerIds[1]&&afterLayerIds[0]===afterLayerIds[1];
    transitionEffects.set(route.id,{transitionId:route.id,beforeLayerIds,afterLayerIds,becomesSameLayer});
    if(becomesSameLayer&&!removed.has(route.id))
      conflicts.push({kind:'transition-same-layer',id:`transition-same-layer:${route.id}`,transitionId:route.id,
        affectedNodeDisplayIds,choices:['remove-transition','cancel']});
  }

  for(const op of byId.values()){
    const node=nodes.get(op.id)!;
    const duplicates=config.nodeDisplays.filter(other=>other.id!==node.id&&
      layerOf(finalNodes,other.id)===op.targetLayerId&&other.entityId===node.entityId).map(other=>other.id);
    if(duplicates.length&&op.duplicate!=='keep-both')
      conflicts.push({kind:'duplicate-node-display',id:`duplicate-node-display:${node.id}`,
        nodeDisplayId:node.id,existingDisplayIds:duplicates,choices:['keep-both','cancel']});
  }

  const previews:NodeDisplayMovePreview[]=[];
  for(const op of byId.values()){
    const node=nodes.get(op.id)!,source=layers.get(node.layerId)!,target=layers.get(op.targetLayerId)!;
    const nodeConflicts=conflicts.filter(conflict=>affectsNode(conflict,node.id));
    const relations:NodeDisplayMoveRelationEffect[]=[];
    for(const effect of relationEffects){
      const branchIds=effect.branchIdsByNode.get(node.id);
      if(!branchIds)continue;
      relations.push({displayId:effect.display.id,relationId:effect.display.relationId,
        relationTypeId:effect.relationTypeId,relationLabel:effect.relationLabel,branchIds,
        beforeLayerIds:effect.beforeLayerIds,afterLayerIds:effect.afterLayerIds});
    }
    const transitions=[...transitionEffects.values()].filter(effect=>{
      const route=config.transitions?.find(value=>value.id===effect.transitionId);
      return route!==undefined&&[route.upperNodeDisplayId,route.lowerNodeDisplayId].includes(node.id);
    });
    previews.push({operation:structuredClone(op),entityId:node.entityId,
      entityLabel:displayLabel(graph.records.get(node.entityId)?.fields.name,node.entityId),sourceLayerId:source.id,
      sourceLayerLabel:source.name,targetLayerId:target.id,targetLayerLabel:target.name,
      ...(node.position?{beforePosition:structuredClone(node.position)}:{}),afterPosition:{x:op.x,y:op.y},
      relations,transitions,conflictIds:nodeConflicts.map(conflict=>conflict.id),conflicts:nodeConflicts,
      canCommit:nodeConflicts.length===0});
  }

  const transitions=config.transitions?.filter(route=>!removed.has(route.id));
  const finalConfig:AuthoredDisplayConfig={...config,nodeDisplays:preserveTopicSides(config.nodeDisplays,retainTopicParents(config.nodeDisplays.map(node=>finalNodes.get(node.id)!)),config.layers),
    ...(transitions?{transitions}:{})};
  const relations:NodeDisplayMoveRelationSummary[]=relationEffects.map(effect=>({
    displayId:effect.display.id,relationId:effect.display.relationId,relationTypeId:effect.relationTypeId,
    relationLabel:effect.relationLabel,affectedNodeDisplayIds:effect.affectedNodeDisplayIds,
    affectedBranchIds:effect.movedBranchIds,beforeLayerIds:effect.beforeLayerIds,afterLayerIds:effect.afterLayerIds}));
  return {config:finalConfig,previews,relations,transitions:[...transitionEffects.values()],
    conflicts,canCommit:conflicts.length===0};
}
