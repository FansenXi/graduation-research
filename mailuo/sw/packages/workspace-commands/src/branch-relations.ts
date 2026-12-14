import type {AuthoredDisplayConfig,AuthoredRelationDisplay,FieldDefinition,RelationCompletion,RelationEntity,RelationTypeDefinition} from '../../core-model/src/index.js';
import {fuseDuplicateRelations,relationEndpointUniquenessKey} from '../../core-model/src/relation-semantics.js';
import {declaredSourceIds} from '../../core-model/src/source-references.js';

type Roles=RelationEntity['roles'];
type Types=ReadonlyMap<string,RelationTypeDefinition>;
interface SelectedRelation {
  relation:RelationEntity;
  displays:AuthoredRelationDisplay[];
  participants:Set<string>;
  missing:{role:string;recordId:string}[];
  incomplete:boolean;
}

function typeFor(types:Types,id:string){
  const type=types.get(id);
  if(!type)throw Error('关系类型已不存在，请重新选择。');
  return type;
}
function required(type:RelationTypeDefinition,roles:Roles,selected:ReadonlySet<string>):RelationCompletion|undefined{
  const missing=Object.entries(type.roles).flatMap(([role,rule])=>{
    const ids=Object.hasOwn(roles,role)?roles[role]:[];
    const actual=ids.filter(id=>selected.has(id)).length;
    return actual<rule.min?[{role,minimum:rule.min,actual}]:[];
  });
  if(missing.length)return {format:'mailuo-relation-completion',version:1,status:'incomplete',missing};
}

/** Start with concrete appearances. A different copy of a node in this view
 * cannot silently stand in for a missing endpoint. Count records, not arms. */
export function selectedRelations(config:AuthoredDisplayConfig,relations:readonly RelationEntity[],
  selected:ReadonlySet<string>,types:Types):SelectedRelation[]{
  const byId=new Map(relations.map(r=>[r.id,r])),groups=new Map<string,SelectedRelation>();
  for(const display of config.relationDisplays){
    const branches=display.branches.filter(b=>selected.has(b.nodeDisplayId));
    if(!branches.length)continue;
    const relation=byId.get(display.relationId);
    if(!relation)throw Error('所选连线引用的关系已不存在。');
    let group=groups.get(relation.id);
    if(!group){
      group={relation,displays:[],participants:new Set(),missing:[],incomplete:false};
      groups.set(relation.id,group);
    }
    group.displays.push({...display,branches});
    for(const b of branches)group.participants.add(b.participantId);
  }
  const result:SelectedRelation[]=[];
  for(const group of groups.values()){
    const {relation,participants}=group,all=new Set<string>(),missing=new Map<string,{role:string;recordId:string}>();
    function inspect(typeId:string,roles:Roles){
      if(required(typeFor(types,typeId),roles,participants))group.incomplete=true;
      for(const [role,ids] of Object.entries(roles))for(const recordId of ids){
        all.add(recordId);
        if(!participants.has(recordId))missing.set(JSON.stringify([role,recordId]),{role,recordId});
      }
    }
    inspect(relation.typeId,relation.roles);
    for(const item of relation.mailuoSemantics?.items??[])inspect(item.relationTypeId,item.roles);
    if(all.size<=2){
      // Two half-selected appearances of the same pair are not one selected line.
      group.displays=group.displays.filter(d=>new Set(d.branches.map(b=>b.participantId)).size===all.size);
      if(!group.displays.length)continue;
    }
    group.missing=[...missing.values()];
    result.push(group);
  }
  return result;
}

/** Rewrite only typed references. A text field can legitimately spell an ID. */
export function remapRecordFields(fields:Record<string,unknown>,definitions:readonly FieldDefinition[],ids:ReadonlyMap<string,string>){
  for(const field of definitions){
    const value=fields[field.id];
    if(field.dataType==='record-reference'&&typeof value==='string'&&ids.has(value))fields[field.id]=ids.get(value)!;
  }
}

export interface RelationBinding {
  id:string;
  semanticIds:Map<string,string>;
  defaultSemantic?:string;
}
export function duplicateRelations(groups:SelectedRelation[],recordIds:ReadonlyMap<string,string>,
  types:Types,allowIncomplete:boolean,allocate:(id:string)=>string){
  const bindings=new Map<string,RelationBinding>(),byPair=new Map<string,RelationEntity[]>(),copies:RelationEntity[]=[];
  for(const {relation,participants,incomplete} of groups){
    if(incomplete&&!allowIncomplete)throw Error('当前项目格式不能保存待补关系，请补选参与者、跳过该关系或复制引用。');
    const id=allocate(relation.id),copy=structuredClone(relation);
    copy.id=id;
    if(copy.revision!==undefined)copy.revision=0;
    function trim(roles:Roles,typeId:string,fields:Record<string,unknown>){
      const type=typeFor(types,typeId),completion=required(type,roles,participants);
      for(const role of Object.keys(roles))roles[role]=roles[role].filter(old=>participants.has(old)).map(old=>{
        const next=recordIds.get(old);
        if(!next)throw Error('所选连线与节点不一致。');
        return next;
      });
      remapRecordFields(fields,type.fields??[],recordIds);
      return completion;
    }
    const completion=trim(copy.roles,copy.typeId,copy.fields);
    if(completion)copy.mailuoRelationCompletion=completion;else delete copy.mailuoRelationCompletion;
    const key=relationEndpointUniquenessKey(copy),semanticIds=new Map<string,string>();
    const collection=copy.mailuoSemantics;
    if(collection){
      // Rebuilding the project later must not mistake the source's aliases
      // for aliases owned by this independent relation.
      const aliases=new Map(collection.sourceRelationIds.map(old=>[old,old===relation.id?id:allocate(old)]));
      collection.sourceRelationIds=[...aliases.values()];
      for(const extension of collection.sourceExtensions??[]){
        const owner=aliases.get(extension.sourceRelationId);
        if(owner)extension.sourceRelationId=owner;
      }
      for(const item of collection.items){
        const missing=trim(item.roles,item.relationTypeId,item.fields);
        if(missing)item.completion=missing;else delete item.completion;
        const itemKey=relationEndpointUniquenessKey({id,typeId:item.relationTypeId,schemaVersion:item.schemaVersion,
          roles:item.roles,fields:item.fields,mailuoRelationCompletion:item.completion});
        if(itemKey!==key)throw Error('保留的参与者无法同时满足各语义的角色要求，请补选参与者或跳过该关系。');
        const legacy=item.id.startsWith('legacy-relation:')&&aliases.get(item.id.slice('legacy-relation:'.length));
        const next=legacy?'legacy-relation:'+legacy:'assertion:'+id.length+':'+id+':'+item.id;
        semanticIds.set(item.id,next);
        item.id=next;
      }
    }
    bindings.set(relation.id,{id,semanticIds});
    if(key?.startsWith('["binary"')){
      const list=byPair.get(key)??[];
      list.push(copy);byPair.set(key,list);
    }else copies.push(copy);
  }
  // Trimming a hyperedge may create the same pair as another copied line.
  // Fuse only new identities and preserve semantic targets in lines and citations.
  const byCopy=new Map([...bindings.values()].map(b=>[b.id,b]));
  for(const group of byPair.values()){
    if(group.length===1){copies.push(group[0]);continue;}
    const merged=fuseDuplicateRelations(group,0).relations[0];
    for(const relation of group){
      const binding=byCopy.get(relation.id)!;
      binding.id=merged.id;
      const legacy='legacy-relation:'+relation.id;
      binding.defaultSemantic=relation.mailuoSemantics?.items.find(i=>i.id===legacy)?.id??
        relation.mailuoSemantics?.items[0]?.id??legacy;
    }
    for(const item of merged.mailuoSemantics!.items){
      const sources=declaredSourceIds(item.fields,typeFor(types,item.relationTypeId).fields??[]);
      item.sourceIds=[...new Set([...(item.sourceIds??[]),...sources])].sort();
    }
    copies.push(merged);
  }
  return {copies,bindings};
}
