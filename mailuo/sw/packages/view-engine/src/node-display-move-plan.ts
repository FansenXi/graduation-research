import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,ViewDefinition} from '../../core-model/src/index.js';
import {inspectAuthoredDisplay,type AuthoredDisplayGraph} from './authored-display.js';
import type {NodeDisplayMoveConflict,NodeDisplayMoveOp,NodeDisplayMovePolicy,NodeDisplayMovePreview,
  NodeDisplayMoveRelationEffect,NodeDisplayMoveTransitionEffect} from './node-display-move-contract.js';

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

export interface NodeDisplayMovePlan {
  config:AuthoredDisplayConfig;
  previews:NodeDisplayMovePreview[];
  transitions:NodeDisplayMoveTransitionEffect[];
  canCommit:boolean;
}

/**
 * One structural planner for preview, apply and batch apply. It evaluates the complete final
 * arrangement before creating any preview, so an intermediate arrangement never decides whether
 * a complete batch is legal. Ordinary relations must keep all branches in their own layer (R1).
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

  const previews:NodeDisplayMovePreview[]=[],transitionEffects=new Map<string,NodeDisplayMoveTransitionEffect>();
  for(const op of byId.values()){
    const node=nodes.get(op.id)!,source=layers.get(node.layerId)!,target=layers.get(op.targetLayerId)!;
    const conflicts:NodeDisplayMoveConflict[]=[];
    const duplicates=config.nodeDisplays.filter(other=>other.id!==node.id&&
      layerOf(finalNodes,other.id)===target.id&&other.entityId===node.entityId).map(other=>other.id);
    if(duplicates.length&&op.duplicate!=='keep-both')
      conflicts.push({kind:'duplicate-node-display',existingDisplayIds:duplicates,choices:['keep-both','cancel']});

    const relations:NodeDisplayMoveRelationEffect[]=[];
    for(const display of config.relationDisplays){
      const branches=display.branches.filter(branch=>branch.nodeDisplayId===node.id);
      if(!branches.length)continue;
      const relation=graph.relations.get(display.relationId);
      if(!relation)throw Error(`unknown relation ${display.relationId}`);
      const beforeLayerIds=[...new Set(display.branches.map(branch=>layerOf(nodes,branch.nodeDisplayId)))];
      const afterLayerIds=[...new Set(display.branches.map(branch=>layerOf(finalNodes,branch.nodeDisplayId)))];
      relations.push({displayId:display.id,relationId:display.relationId,relationTypeId:relation.typeId,
        relationLabel:displayLabel(relation.fields.alias,relation.typeId),branchIds:branches.map(branch=>branch.id),
        beforeLayerIds,afterLayerIds});
      // The relation display itself is the layer owner. All of its branches, including branches
      // moved by another item in this batch, must end in that same layer.
      const sameBranchLayer=afterLayerIds.length===1;
      const displayLayerKnown=layers.has(display.layerId);
      if(!sameBranchLayer||(displayLayerKnown&&afterLayerIds[0]!==display.layerId))
        conflicts.push({kind:'relation-display-layer-mismatch',displayId:display.id,relationId:display.relationId,
          affectedBranchIds:display.branches.map(branch=>branch.id),beforeLayerIds,afterLayerIds,choices:['cancel']});
      if(policy&&!sameBranchLayer){
        for(const otherLayerId of afterLayerIds.filter(id=>id!==target.id)){
          const allowed=policy.allowedRelationTypes(otherLayerId,target.id);
          if(allowed!==undefined&&!allowed.includes(relation.typeId)){
            conflicts.push({kind:'relation-type-not-permitted',displayId:display.id,relationId:display.relationId,
              relationTypeId:relation.typeId,choices:['cancel']});
            break;
          }
        }
      }
    }

    const transitions:NodeDisplayMoveTransitionEffect[]=[];
    for(const route of config.transitions??[]){
      const ids=[route.upperNodeDisplayId,route.lowerNodeDisplayId];
      if(!ids.includes(node.id))continue;
      const beforeLayerIds=ids.map(id=>layerOf(nodes,id)),afterLayerIds=ids.map(id=>layerOf(finalNodes,id));
      const becomesSameLayer=beforeLayerIds[0]!==beforeLayerIds[1]&&afterLayerIds[0]===afterLayerIds[1];
      const effect={transitionId:route.id,beforeLayerIds,afterLayerIds,becomesSameLayer};
      transitions.push(effect);
      if(!transitionEffects.has(route.id))transitionEffects.set(route.id,effect);
      if(becomesSameLayer&&!removed.has(route.id))
        conflicts.push({kind:'transition-same-layer',transitionId:route.id,choices:['remove-transition','cancel']});
    }

    previews.push({operation:structuredClone(op),entityId:node.entityId,
      entityLabel:displayLabel(graph.records.get(node.entityId)?.fields.name,node.entityId),sourceLayerId:source.id,
      sourceLayerLabel:source.name,targetLayerId:target.id,targetLayerLabel:target.name,
      ...(node.position?{beforePosition:structuredClone(node.position)}:{}),afterPosition:{x:op.x,y:op.y},
      relations,transitions,conflicts,canCommit:conflicts.length===0});
  }

  const transitions=config.transitions?.filter(route=>!removed.has(route.id));
  const finalConfig:AuthoredDisplayConfig={...config,nodeDisplays:config.nodeDisplays.map(node=>finalNodes.get(node.id)!),
    ...(transitions?{transitions}:{})};
  return {config:finalConfig,previews,transitions:[...transitionEffects.values()],
    canCommit:previews.every(preview=>preview.canCommit)};
}
