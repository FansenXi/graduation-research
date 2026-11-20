import type {AuthoredDisplayConfig, AuthoredLayer, AuthoredViewNodeDisplay, ViewDefinition} from '../../core-model/src/index.js';
import {inspectAuthoredDisplay, type AuthoredDisplayGraph} from './authored-display.js';
import type {NodeDisplayMoveOp, NodeDisplayMovePolicy, NodeDisplayMovePreview, NodeDisplayMoveConflict,
  NodeDisplayMoveRelationEffect, NodeDisplayMoveTransitionEffect} from './node-display-move-contract.js';

function nonempty(value:unknown,name:string):asserts value is string {
  if(typeof value!=='string'||!value.trim())throw Error(`${name} must be a non-empty string`);
}

function displayLabel(value:unknown,fallback:string):string {
  return typeof value==='string'&&value.trim()?value:fallback;
}

function inspectMove(view:ViewDefinition,graph:AuthoredDisplayGraph,op:NodeDisplayMoveOp,policy?:NodeDisplayMovePolicy){
  if(op?.type!=='node-display.move')throw Error('expected node-display.move');
  nonempty(op.id,'node display ID');nonempty(op.targetLayerId,'target layer ID');
  if(!Number.isFinite(op.x)||!Number.isFinite(op.y))throw Error('target position must have finite x and y');
  if(op.expectedEntityId!==undefined)nonempty(op.expectedEntityId,'expected entity ID');
  if(op.duplicate!==undefined&&op.duplicate!=='keep-both')throw Error('unsupported duplicate resolution');
  if(op.removeTransitions!==undefined&&(!Array.isArray(op.removeTransitions)||
    op.removeTransitions.some(id=>typeof id!=='string'||!id.trim())||new Set(op.removeTransitions).size!==op.removeTransitions.length))
    throw Error('removeTransitions must contain unique transition IDs');
  const inspected=inspectAuthoredDisplay(view);
  if(inspected.status!=='authored')throw Error('the view has no editable authored layers');
  const config=inspected.config;
  const nodes=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  const layers=new Map(config.layers.map(layer=>[layer.id,layer]));
  const node=nodes.get(op.id),target=layers.get(op.targetLayerId);
  if(!node)throw Error(`unknown node display ${op.id}`);
  if(!target)throw Error(`unknown target layer ${op.targetLayerId}`);
  const source=layers.get(node.layerId),entity=graph.records.get(node.entityId);
  if(!source)throw Error(`unknown source layer ${node.layerId}`);
  if(!entity)throw Error(`unknown node ${node.entityId}`);
  if(op.expectedEntityId!==undefined&&op.expectedEntityId!==node.entityId)throw Error('selected node display no longer references the expected node');

  const conflicts:NodeDisplayMoveConflict[]=[];
  const duplicates=config.nodeDisplays.filter(other=>other.id!==node.id&&other.layerId===target.id&&other.entityId===node.entityId).map(other=>other.id);
  if(duplicates.length&&op.duplicate!=='keep-both')conflicts.push({kind:'duplicate-node-display',existingDisplayIds:duplicates,choices:['keep-both','cancel']});

  const afterLayer=(id:string):string=>{
    const current=nodes.get(id);
    if(!current)throw Error(`unknown node display ${id}`);
    return current.id===node.id?target.id:current.layerId;
  };
  const beforeLayer=(id:string):string=>{
    const current=nodes.get(id);
    if(!current)throw Error(`unknown node display ${id}`);
    return current.layerId;
  };
  const relations:NodeDisplayMoveRelationEffect[]=[];
  for(const display of config.relationDisplays){
    const branches=display.branches.filter(branch=>branch.nodeDisplayId===node.id);
    if(!branches.length)continue;
    const relation=graph.relations.get(display.relationId);
    if(!relation)throw Error(`unknown relation ${display.relationId}`);
    const beforeLayerIds=[...new Set(display.branches.map(branch=>beforeLayer(branch.nodeDisplayId)))];
    const afterLayerIds=[...new Set(display.branches.map(branch=>afterLayer(branch.nodeDisplayId)))];
    relations.push({displayId:display.id,relationId:display.relationId,relationTypeId:relation.typeId,
      relationLabel:displayLabel(relation.fields.alias,relation.typeId),branchIds:branches.map(branch=>branch.id),beforeLayerIds,afterLayerIds});
    if(policy&&afterLayerIds.length>1){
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
  const sameLayerTransitions=new Set<string>();
  for(const transition of config.transitions??[]){
    const ids=[transition.upperNodeDisplayId,transition.lowerNodeDisplayId];
    if(!ids.includes(node.id))continue;
    const beforeLayerIds=ids.map(beforeLayer),afterLayerIds=ids.map(afterLayer);
    const becomesSameLayer=beforeLayerIds[0]!==beforeLayerIds[1]&&afterLayerIds[0]===afterLayerIds[1];
    transitions.push({transitionId:transition.id,beforeLayerIds,afterLayerIds,becomesSameLayer});
    if(becomesSameLayer){
      sameLayerTransitions.add(transition.id);
      if(!op.removeTransitions?.includes(transition.id))conflicts.push({kind:'transition-same-layer',transitionId:transition.id,choices:['remove-transition','cancel']});
    }
  }
  for(const id of op.removeTransitions??[])if(!sameLayerTransitions.has(id))
    throw Error(`transition ${id} is not an affected same-layer transition`);

  const preview:NodeDisplayMovePreview={operation:structuredClone(op),entityId:node.entityId,
    entityLabel:displayLabel(entity.fields.name,node.entityId),sourceLayerId:source.id,sourceLayerLabel:source.name,
    targetLayerId:target.id,targetLayerLabel:target.name,...(node.position?{beforePosition:structuredClone(node.position)}:{}),
    afterPosition:{x:op.x,y:op.y},relations,transitions,conflicts,canCommit:conflicts.length===0};
  return {config,preview};
}

/** Inspect one move without modifying the view, graph, history or source file. */
export function previewNodeDisplayMove(view:ViewDefinition,graph:AuthoredDisplayGraph,op:NodeDisplayMoveOp,policy?:NodeDisplayMovePolicy):NodeDisplayMovePreview {
  return inspectMove(view,graph,op,policy).preview;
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

/** Return an edited configuration; callers commit it as one ViewEditor transaction. */
export function applyNodeDisplayMove(view:ViewDefinition,graph:AuthoredDisplayGraph,op:NodeDisplayMoveOp,policy?:NodeDisplayMovePolicy):AuthoredDisplayConfig {
  const {config,preview}=inspectMove(view,graph,op,policy);
  if(!preview.canCommit)throw Error(`node-display.move has unresolved conflicts: ${JSON.stringify(preview.conflicts)}`);
  const nodeDisplays=config.nodeDisplays.map((item):AuthoredViewNodeDisplay=>item.id===op.id
    ?{...item,layerId:op.targetLayerId,position:{...item.position,x:op.x,y:op.y},fixed:true}:item);
  const transitions=config.transitions?.filter(transition=>!op.removeTransitions?.includes(transition.id));
  return {...config,nodeDisplays,...(transitions?{transitions}:{})};
}
