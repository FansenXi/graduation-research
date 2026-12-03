import type {AuthoredDisplayConfig,AuthoredLayerTransition} from '../../core-model/src/index.js';

export type AuthoredDisplayAddition=
  |{type:'node-display.add';id:string;layerId:string;recordId:string;position?:{x:number;y:number}}
  |{type:'relation-display.add';id:string;layerId:string;relationId:string;
    branches:readonly {id:string;role:string;nodeDisplayId:string}[]}
  |({type:'layer-transition.add'}&AuthoredLayerTransition);

export function isAuthoredDisplayAddition(op:{type:string}):op is AuthoredDisplayAddition{
  return op.type==='node-display.add'||op.type==='relation-display.add'||op.type==='layer-transition.add';
}

/** Resolve against the view as built so far. ViewEditor then validates the result against the graph. */
export function appendAuthoredDisplay(config:AuthoredDisplayConfig,op:AuthoredDisplayAddition):AuthoredDisplayConfig{
  const node=(id:string)=>{
    const display=config.nodeDisplays.find(item=>item.id===id);
    if(!display)throw Error(`node display ${id} was not found in this view`);
    return display;
  };
  if(op.type==='layer-transition.add'){
    const {id,upperNodeDisplayId,lowerNodeDisplayId}=op;
    const upper=node(upperNodeDisplayId),lower=node(lowerNodeDisplayId);
    if(upper.entityId!==lower.entityId)throw Error('layer transition displays must show the same record');
    return {...config,transitions:[...config.transitions??[],{id,upperNodeDisplayId,lowerNodeDisplayId}]};
  }
  if(op.type==='node-display.add'){
    const {id,recordId,layerId,position}=op;
    const display={id,entityId:recordId,layerId,...(position?{position,fixed:true}:{})};
    return {...config,nodeDisplays:[...config.nodeDisplays,display]};
  }
  const {id,layerId,relationId}=op;
  const branches=op.branches.map(({id,role,nodeDisplayId})=>({id,role,nodeDisplayId,participantId:node(nodeDisplayId).entityId}));
  return {...config,relationDisplays:[...config.relationDisplays,{id,layerId,relationId,branches}]};
}
