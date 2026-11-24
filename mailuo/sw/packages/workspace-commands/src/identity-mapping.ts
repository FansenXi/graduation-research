import type {FieldDefinition} from '../../core-model/src/index.js';
import {sourceReferenceKind} from '../../core-model/src/source-references.js';

const nonempty=(value:unknown):value is string=>typeof value==='string'&&!!value.trim()&&value.trim()===value;
export type ScopedIdFactory=(scope:string,sourceId:string)=>string;
export interface DeclaredReferenceMaps {records:ReadonlyMap<string,string>;sources:ReadonlyMap<string,string>;}

/** Allocate within one identity scope, reserving both source and target identities. */
export function allocateIdentityMap(scope:string,sourceIds:readonly string[],occupied:Iterable<string>,createId:ScopedIdFactory):Map<string,string>{
  if(!nonempty(scope)||sourceIds.some(id=>!nonempty(id))||new Set(sourceIds).size!==sourceIds.length)
    throw Error(`无效或重复的 ${scope} 来源标识`);
  const reserved=new Set([...occupied,...sourceIds]),mapping=new Map<string,string>();
  for(const sourceId of sourceIds){
    let target:string|undefined;
    for(let attempt=0;attempt<100;attempt++){
      const candidate=createId(scope,sourceId);
      if(!nonempty(candidate))throw Error(`无法为 ${scope} ${sourceId} 生成有效标识`);
      if(!reserved.has(candidate)){target=candidate;break;}
    }
    if(!target)throw Error(`无法为 ${scope} ${sourceId} 分配唯一标识`);
    mapping.set(sourceId,target);reserved.add(target);
  }
  return mapping;
}

function mapped(mapping:ReadonlyMap<string,string>,value:unknown,at:string,optional=false):unknown{
  if(optional&&(value===undefined||value===null||value===''))return value;
  if(!nonempty(value))throw Error(`${at} 引用必须是非空 ID`);
  const target=mapping.get(value);
  if(!target)throw Error(`${at} 引用 ${value} 不在导入批次中`);
  return target;
}

/** Rewrite only references declared by the schema or by the history-domain list contract. */
export function rewriteDeclaredInstanceFields(fields:Record<string,unknown>,definitions:readonly FieldDefinition[],
  maps:DeclaredReferenceMaps,options:{owner:string;relationTypeId?:string}):Record<string,unknown>{
  const result=structuredClone(fields);
  for(const field of definitions){
    if(!Object.hasOwn(result,field.id))continue;
    const at=`${options.owner}.${field.id}`;
    if(field.dataType==='record-reference')result[field.id]=mapped(maps.records,result[field.id],at,true);
    else if(sourceReferenceKind(field,options.relationTypeId)==='single')result[field.id]=mapped(maps.sources,result[field.id],`${at} 来源`,true);
    else if(sourceReferenceKind(field,options.relationTypeId)==='list'){
      const value=result[field.id];
      if(value===null||value===undefined)continue;
      if(!Array.isArray(value))throw Error(`${at} 必须是来源 ID 字符串数组`);
      result[field.id]=value.map((id,index)=>mapped(maps.sources,id,`${at}[${index}]`));
    }
  }
  return result;
}

/** Keep the role names and multiplicity while mapping each declared participant. */
export function rewriteRelationParticipants(roles:Record<string,string[]>,recordMap:ReadonlyMap<string,string>,owner:string):Record<string,string[]>{
  return Object.fromEntries(Object.entries(roles).map(([role,ids])=>
    [role,ids.map(id=>mapped(recordMap,id,`${owner}.roles.${role}`) as string)]));
}
