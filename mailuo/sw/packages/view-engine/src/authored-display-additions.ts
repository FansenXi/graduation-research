import type {AuthoredDisplayConfig,AuthoredLayerTransition} from '../../core-model/src/index.js';
import {assignNewManualLayerPositions} from './authored-layer-layout.js';

export type AuthoredDisplayAddition=
  |{type:'node-display.add';id:string;layerId:string;recordId:string;position?:{x:number;y:number}}
  |{type:'relation-display.add';id:string;layerId:string;relationId:string;
    branches:readonly {id:string;role:string;nodeDisplayId:string}[]}
  |({type:'layer-transition.add'}&AuthoredLayerTransition);

export function isAuthoredDisplayAddition(op:{type:string}):op is AuthoredDisplayAddition{
  return op.type==='node-display.add'||op.type==='relation-display.add'||op.type==='layer-transition.add';
}

/** Navigation endpoints are unordered: a mapping between two displays exists at most once. */
const endpointKey=(a:string,b:string)=>JSON.stringify([a,b].sort());

/** Resolve against the view as built so far. ViewEditor then validates the result against the graph. */
export function appendAuthoredDisplay(config:AuthoredDisplayConfig,op:AuthoredDisplayAddition):AuthoredDisplayConfig{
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
  if(op.type==='node-display.add'){
    const {id,recordId,layerId,position}=op;
    const display={id,entityId:recordId,layerId,...(position?{position,fixed:true}:{})};
    return assignNewManualLayerPositions(config,{...config,nodeDisplays:[...config.nodeDisplays,display]});
  }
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
  const participants=[...new Set(branches.map(branch=>branch.participantId))].sort();
  if(participants.length===2){
    const duplicate=config.relationDisplays.find(display=>display.layerId===layerId&&
      [...new Set(display.branches.map(branch=>branch.participantId))].sort().join('\\u0000')===participants.join('\\u0000'));
    if(duplicate)throw Error(`direct relation between ${participants.join(' and ')} already has a display in layer ${layerId} (${duplicate.id}); add another semantic to the existing relation`);
  }else if(config.relationDisplays.some(display=>display.layerId===layerId&&display.relationId===relationId)){
    throw Error(`relation ${relationId} already has a display in layer ${layerId}`);
  }
  return {...config,relationDisplays:[...config.relationDisplays,{id,layerId,relationId,branches}]};
}
