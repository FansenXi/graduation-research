import type {RelationSemantic,RelationTypeDefinition} from '../../core-model/src/index.js';
import {sameValue} from './value-equality.js';

/** A change of classification cannot reinterpret a role, field or extension. */
export function compatibleRelationTypes(from:RelationTypeDefinition,to:RelationTypeDefinition):boolean {
  const shape=({id,version,label,...definition}:RelationTypeDefinition)=>definition;
  return sameValue(shape(from),shape(to));
}

export function deriveRelationType(types:readonly RelationTypeDefinition[],fromTypeId:string,id:string,label:string):RelationTypeDefinition {
  const from=types.find(type=>type.id===fromTypeId);
  if(!from)throw Error('找不到原关系类型。');
  if(!id.trim()||types.some(type=>type.id===id))throw Error('请使用新的关系类型 ID。');
  const name=label.trim();
  if(!name)throw Error('请填写新类型名称。');
  if(types.some(type=>(type.label?.trim()||type.id)===name))throw Error('已有同名关系类型，请选择已有类型或更换名称。');
  return {...structuredClone(from),id,version:1,label:name};
}

/** Only the assertion's editable wire fields belong in a semantic upsert.
 * The command engine retains legacy, completion and opaque keys by ID. */
export function reclassifySemantic(item:RelationSemantic,from:RelationTypeDefinition,to:RelationTypeDefinition):RelationSemantic {
  if(item.relationTypeId!==from.id||item.schemaVersion!==from.version)throw Error('关系类型已变化，请重新选择。');
  if(from.id===to.id)throw Error('请选择不同的关系类型。');
  if(!compatibleRelationTypes(from,to))throw Error('两个类型的角色、字段或扩展定义不一致，无法直接更改。');
  const {id,roles,fields,sourceIds}=item;
  return structuredClone({id,relationTypeId:to.id,schemaVersion:to.version,roles,fields,...(sourceIds?{sourceIds}:{})});
}
