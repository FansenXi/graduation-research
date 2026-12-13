import type {AuthoredRelationBranch,AuthoredRelationDisplay,RelationEntity} from '../../core-model/src/index.js';
import {relationEndpointUniquenessKey} from '../../core-model/src/relation-semantics.js';

/** Existing branches belong to a concrete appearance, not a role name. A role
 * reversal keeps the original endpoint, branch ID, style and unknown fields. */
export function synchronizeSemanticDisplay(display:AuthoredRelationDisplay,previous:RelationEntity,
  relation:RelationEntity):AuthoredRelationDisplay {
  const collection=relation.mailuoSemantics;
  if(!collection||!relationEndpointUniquenessKey(relation)?.startsWith('["binary"'))return display;
  const legacy=`legacy-relation:${previous.id}`;
  const primary=previous.mailuoSemantics?.items.find(item=>item.id===legacy)?.id??
    previous.mailuoSemantics?.items[0]?.id??legacy;
  const used=new Set(display.branches.map(branch=>branch.id));
  const endpoints=new Map<string,string>();
  const branches:AuthoredRelationBranch[]=[];
  const roleFor=(roles:RelationEntity['roles'],id:string)=>{
    const role=Object.keys(roles).find(key=>roles[key].includes(id));
    if(!role)throw Error('关系显示中的节点与关系参与者不一致，请先检查关系。');
    return role;
  };
  for(const branch of display.branches){
    const semanticId=branch.semanticId??primary;
    const item=collection.items.find(entry=>entry.id===semanticId);
    endpoints.set(branch.nodeDisplayId,branch.participantId);
    if(!item){
      if(!previous.mailuoSemantics?.items.some(old=>old.id===semanticId))
        throw Error('关系显示引用了未知语义，请先检查关系。');
      if(Object.keys(branch).some(key=>!['id','semanticId','role','participantId','nodeDisplayId'].includes(key)))
        throw Error('要删除的语义分支包含未知扩展，无法安全移除。');
      continue;
    }
    branches.push({...branch,semanticId,role:roleFor(item.roles,branch.participantId)});
  }
  // A partial display stays partial. Do not infer another node display on its layer.
  for(const item of collection.items)for(const [nodeDisplayId,participantId] of endpoints){
    if(branches.some(branch=>branch.semanticId===item.id&&branch.nodeDisplayId===nodeDisplayId))continue;
    const prefix='semantic:'+JSON.stringify([item.id,nodeDisplayId]);
    let id=prefix,suffix=1;
    while(used.has(id))id=prefix+'~'+(++suffix);
    used.add(id);
    branches.push({id,semanticId:item.id,role:roleFor(item.roles,participantId),participantId,nodeDisplayId});
  }
  return {...display,branches};
}
