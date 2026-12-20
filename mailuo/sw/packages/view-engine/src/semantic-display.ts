import type {AuthoredDisplayConfig,AuthoredRelationBranch,AuthoredRelationDisplay,RelationEntity,GraphSnapshot} from '../../core-model/src/index.js';
import {assertSemanticIds,hasAllSemantics,primarySemanticId,relationEndpointUniquenessKey} from '../../core-model/src/relation-semantics.js';

export interface DisplaySemanticsOp{
  type:'relation-display.semantics.set';
  id:string;
  relationId:string;
  semanticIds:readonly string[]|null;
}

/** Apply to an existing concrete display only. A null selection restores
 * automatic following. The original role bindings and styles are retained. */
export function setDisplaySemantics(config:AuthoredDisplayConfig,op:DisplaySemanticsOp,graph?:Pick<GraphSnapshot,'relations'>):AuthoredDisplayConfig{
  const display=config.relationDisplays.find(item=>item.id===op.id);
  if(!display||display.relationId!==op.relationId)throw Error('这处连线已变化，请重新选择。');
  const relation=graph?.relations.get(display.relationId);
  if(!relation)throw Error('找不到这处连线的关系。');
  const updated={...display};
  if(op.semanticIds===null)delete updated.mailuoVisibleSemanticIds;
  else{
    assertSemanticIds(op.semanticIds);
    if(!hasAllSemantics(relation,op.semanticIds))throw Error('选择的判断已变化，请重新选择。');
    updated.mailuoVisibleSemanticIds=[...op.semanticIds];
  }
  // Some older displays only bound the first assertion. Complete their
  // existing endpoints before allowing the user to select another one.
  const complete=completeSemanticBindings(updated,relation);
  return {...config,relationDisplays:config.relationDisplays.map(item=>item===display?complete:item)};
}

export function completeSemanticBindings(display:AuthoredRelationDisplay,relation:RelationEntity):AuthoredRelationDisplay{
  const items=relation.mailuoSemantics?.items;
  if(!items||items.length<2||!display.branches.length)return display;
  const represented=new Set(display.branches.map(branch=>branch.semanticId));
  if(items.every(item=>represented.has(item.id)))return display;
  return synchronizeSemanticDisplay(display,relation,relation);
}

/** Existing branches belong to a concrete appearance, not a role name. A role
 * reversal keeps the original endpoint, branch ID, style and unknown fields. */
export function synchronizeSemanticDisplay(display:AuthoredRelationDisplay,previous:RelationEntity,
  relation:RelationEntity):AuthoredRelationDisplay {
  const collection=relation.mailuoSemantics;
  if(!collection)return display;
  const key=relationEndpointUniquenessKey(relation);
  if(!key)return display;
  const direct=key.startsWith('["binary"');
  // Migrated multi-party judgments share complete role-labelled assignments.
  // One record may occur in several roles. Never infer those roles by record.
  if(!direct&&collection.items.length<2)return display;
  const primary=primarySemanticId(previous);
  const items=new Map(collection.items.map(item=>[item.id,item]));
  // Deleting one assertion can shrink a pinned set. A lost final member
  // must never turn the appearance into an automatic one.
  const pinned=display.mailuoVisibleSemanticIds;
  if(pinned){
    if(!pinned.every(id=>items.has(id))){
      if(!hasAllSemantics(previous,pinned))throw Error('关系显示引用了未知判断。');
      const kept=pinned.filter(id=>items.has(id));
      if(!kept.length)throw Error('这是这处连线唯一显示的判断，请先选择其他判断或移除这处显示。');
      display={...display,mailuoVisibleSemanticIds:kept};
    }
  }
  const used=new Set(display.branches.map(branch=>branch.id));
  const endpoints=new Map<string,AuthoredRelationBranch>();
  const occupied=new Set<string>();
  const branches:AuthoredRelationBranch[]=[];
  const roleFor=(roles:RelationEntity['roles'],branch:AuthoredRelationBranch)=>{
    const id=branch.participantId;
    const role=direct?Object.keys(roles).find(key=>roles[key].includes(id)):
      roles[branch.role]?.includes(id)?branch.role:undefined;
    if(!role)throw Error('关系显示中的节点与关系参与者不一致，请先检查关系。');
    return role;
  };
  for(const branch of display.branches){
    const semanticId=branch.semanticId??primary;
    const item=items.get(semanticId);
    const slot=direct?branch.nodeDisplayId:JSON.stringify([branch.nodeDisplayId,branch.role]);
    endpoints.set(slot,branch);
    if(!item){
      if(!previous.mailuoSemantics?.items.some(old=>old.id===semanticId))
        throw Error('关系显示引用了未知语义，请先检查关系。');
      if(Object.keys(branch).some(key=>!['id','semanticId','role','participantId','nodeDisplayId'].includes(key)))
        throw Error('要删除的语义分支包含未知扩展，无法安全移除。');
      continue;
    }
    occupied.add(JSON.stringify([semanticId,slot]));
    branches.push({...branch,semanticId,role:roleFor(item.roles,branch)});
  }
  // A partial display stays partial. Do not infer another node display on its layer.
  for(const item of collection.items)for(const [slot,branch] of endpoints){
    if(occupied.has(JSON.stringify([item.id,slot])))continue;
    const {nodeDisplayId,participantId}=branch;
    const prefix='semantic:'+JSON.stringify([item.id,nodeDisplayId]);
    let id=prefix,suffix=1;
    while(used.has(id))id=prefix+'~'+(++suffix);
    used.add(id);
    branches.push({id,semanticId:item.id,role:roleFor(item.roles,branch),participantId,nodeDisplayId});
  }
  return {...display,branches};
}
