import type {AuthoredViewNodeDisplay,RelationEntity} from '../../../packages/core-model/src/index.js';

/** A binding concerns one role on one layer, including when a person fills
 * multiple roles. Undefined waits for a choice, '' is an explicit omission.
 * Never silently replace a stale explicit choice with the remaining occurrence. */
export function layerParticipants(roles:RelationEntity['roles'],nodes:readonly AuthoredViewNodeDisplay[],
  bindings:Readonly<Record<string,string>>){
  const locations=new Map<string,AuthoredViewNodeDisplay[]>();
  for(const node of nodes){
    const group=locations.get(node.entityId);
    if(group)group.push(node);else locations.set(node.entityId,[node]);
  }
  return Object.entries(roles).flatMap(([role,ids])=>[...new Set(ids)].map(id=>{
    const key=JSON.stringify([role,id]),matches=locations.get(id)??[],chosen=bindings[key];
    const value=chosen===undefined?(matches.length===1?matches[0]!.id:undefined):
      chosen===''||matches.some(node=>node.id===chosen)?chosen:undefined;
    return {role,id,key,matches,value};
  }));
}
