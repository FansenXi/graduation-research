import {assertSemanticIds,hasAllSemantics,relationEndpointUniquenessKey} from '../../core-model/src/relation-semantics.js';
import {synchronizeSemanticDisplay} from './semantic-display.js';
import type {AuthoredDisplayGraph} from './authored-display.js';
import type {AuthoredDisplayConfig,AuthoredLayerTransition} from '../../core-model/src/index.js';
import {assertManualLayerPositions,assignNewManualLayerPositions} from './authored-layer-layout.js';

export type AuthoredDisplayAddition=
  |{type:'node-display.add';id:string;layerId:string;recordId:string;position?:{x:number;y:number}}
  |{type:'relation-display.add';id:string;layerId:string;relationId:string;semanticIds?:readonly string[];
    branches:readonly {id:string;role:string;nodeDisplayId:string}[]}
  |({type:'layer-transition.add'}&AuthoredLayerTransition);

export function isAuthoredDisplayAddition(op:{type:string}):op is AuthoredDisplayAddition{
  return op.type==='node-display.add'||op.type==='relation-display.add'||op.type==='layer-transition.add';
}

/** Navigation endpoints are unordered: a mapping between two displays exists at most once. */
const endpointKey=(a:string,b:string)=>JSON.stringify([a,b].sort());

type AddNode=Extract<AuthoredDisplayAddition,{type:'node-display.add'}>;
function appendNode(config:AuthoredDisplayConfig,op:AddNode){
  const {id,recordId,layerId,position}=op;
  const display={id,entityId:recordId,layerId,...(position?{position,fixed:true}:{})};
  return {...config,nodeDisplays:[...config.nodeDisplays,display]};
}

/** For a private staged view, an explicitly positioned node needs validation
 * but no grid search. Detach its input and borrow the untouched prior rows. */
export function stageNodeDisplay(config:AuthoredDisplayConfig,op:AddNode):AuthoredDisplayConfig{
  if(!op.position)return assignNewManualLayerPositions(config,appendNode(config,op));
  const next=appendNode(config,{...op,position:structuredClone(op.position)});
  assertManualLayerPositions(next);
  return next;
}

/** Resolve against the view as built so far. ViewEditor then validates the result against the graph. */
export function appendAuthoredDisplay(config:AuthoredDisplayConfig,op:AuthoredDisplayAddition,graph?:AuthoredDisplayGraph):AuthoredDisplayConfig{
  const node=(id:string)=>{
    const display=config.nodeDisplays.find(item=>item.id===id);
    if(!display)throw Error(`node display ${id} was not found in this view`);
    return display;
  };
  const layer=(id:string)=>{
    const value=config.layers.find(item=>item.id===id);
    if(!value)throw Error(`layer ${id} was not found in this view`);
    return value;
  };
  if(op.type==='layer-transition.add'){
    const {id,upperNodeDisplayId,lowerNodeDisplayId}=op;
    const upper=node(upperNodeDisplayId),lower=node(lowerNodeDisplayId);
    // A transition only records cross-layer navigation. Its endpoints need not show the same
    // record, and neither their entities nor any relation display take part in this decision.
    layer(upper.layerId);layer(lower.layerId);
    if(upper.layerId===lower.layerId)
      throw Error(`layer transition ${id} must connect different layers, but both displays are in ${upper.layerId}`);
    if((config.transitions??[]).some(route=>route.id===id))throw Error(`layer transition ${id} already exists`);
    const key=endpointKey(upperNodeDisplayId,lowerNodeDisplayId);
    if((config.transitions??[]).some(route=>endpointKey(route.upperNodeDisplayId,route.lowerNodeDisplayId)===key))
      throw Error(`layer transition between ${upperNodeDisplayId} and ${lowerNodeDisplayId} already exists`);
    return {...config,transitions:[...config.transitions??[],{id,upperNodeDisplayId,lowerNodeDisplayId}]};
  }
  if(op.type==='node-display.add')return assignNewManualLayerPositions(config,appendNode(config,op));
  const {id,layerId,relationId}=op;
  // A relation display is an in-layer history display: every branch must show a node display
  // that already belongs to the declared layer. Cross-layer references are diagnosed, never
  // repaired or silently redirected here.
  layer(layerId);
  const branches=op.branches.map(({id:branchId,role,nodeDisplayId})=>{
    const display=node(nodeDisplayId);
    if(display.layerId!==layerId)
      throw Error(`relation-display-layer-mismatch: node display ${nodeDisplayId} belongs to layer ${display.layerId}, `+
        `but relation display ${id} requires layer ${layerId}`);
    return {id:branchId,role,nodeDisplayId,participantId:display.entityId};
  });
  const relation=graph?.relations.get(relationId);
  const key=relation&&relationEndpointUniquenessKey(relation);
  // One display for a direct pair on a layer. An existing hyperedge may also
  // have a partial display on different concrete appearances in that layer.
  const duplicate=config.relationDisplays.find(display=>{
    if(display.layerId!==layerId)return false;
    const other=graph?.relations.get(display.relationId);
    if(key?.startsWith('["binary"')&&other)return relationEndpointUniquenessKey(other)===key;
    const geometry=(items:typeof display.branches)=>JSON.stringify(items.map(b=>[b.role,b.nodeDisplayId]).sort());
    return (!relation||display.relationId===relationId)&&geometry(display.branches)===geometry(branches);
  });
  if(duplicate)throw Error(`relation ${relationId} already has a display in layer ${layerId}`);
  if(op.semanticIds!==undefined){
    assertSemanticIds(op.semanticIds);
    if(!relation||!hasAllSemantics(relation,op.semanticIds))throw Error('选择的判断已变化，请重新选择。');
  }
  const display={id,layerId,relationId,branches,...(op.semanticIds?{mailuoVisibleSemanticIds:[...op.semanticIds]}:{})};
  return {...config,relationDisplays:[...config.relationDisplays,
    relation?synchronizeSemanticDisplay(display,relation,relation):display]};
}
