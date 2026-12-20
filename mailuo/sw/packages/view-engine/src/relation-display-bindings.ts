import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,RelationEntity} from '../../core-model/src/index.js';
import type {AuthoredDisplayAddition} from './authored-display-additions.js';

export interface RelationDisplayTarget {
  layerId:string;
  bindings:Readonly<Record<string,string>>;
  canvas?:{sourceDisplayId:string;targetDisplayId:string};
}

/** A pointer picks the exact appearances, even when names or records repeat.
 * A form may infer only a unique appearance in the destination layer. */
export function relationDisplayBindings(config:AuthoredDisplayConfig,relation:RelationEntity,target:RelationDisplayTarget){
  const {layerId,bindings,canvas}=target;
  const chosen=canvas&&new Set([canvas.sourceDisplayId,canvas.targetDisplayId]);
  const available=new Map<string,AuthoredViewNodeDisplay[]>();
  for(const node of config.nodeDisplays){
    if(node.layerId!==layerId||chosen&&!chosen.has(node.id))continue;
    const nodes=available.get(node.entityId);
    if(nodes)nodes.push(node);
    else available.set(node.entityId,[node]);
  }
  return Object.entries(relation.roles).flatMap(([role,ids])=>ids.map((participantId,index)=>{
    const matches=available.get(participantId)??[],key=JSON.stringify([role,index]);
    const explicit=!canvas&&Object.hasOwn(bindings,key)?bindings[key]:undefined;
    const nodeDisplayId=matches.length===1?matches[0].id:matches.find(node=>node.id===explicit)?.id;
    return {role,participantId,key,matches,nodeDisplayId};
  }));
}

export function referenceDisplay(relationId:string,layerId:string,bindings:ReturnType<typeof relationDisplayBindings>,newId:()=>string)
  :Extract<AuthoredDisplayAddition,{type:'relation-display.add'}>{
  const branches=bindings.map(({role,nodeDisplayId})=>{
    if(!nodeDisplayId)throw Error('请选择每个参与者在目标图层的具体显示');
    return {id:'branch:'+newId(),role,nodeDisplayId};
  });
  return {type:'relation-display.add',id:'relation-display:'+newId(),layerId,relationId,branches};
}
