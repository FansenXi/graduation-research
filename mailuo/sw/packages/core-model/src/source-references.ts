import type {FieldDefinition} from './index.js';

/** A generic array does not declare references, except for the established history relation contract. */
export function sourceReferenceKind(field:FieldDefinition, relationTypeId?:string):'single'|'list'|undefined {
  if(field.dataType==='source-reference')return 'single';
  if(relationTypeId?.startsWith('history.rel.')&&field.id==='source_ids'&&field.dataType==='array')return 'list';
  return undefined;
}

/** Read only declared IDs; callers that need a complete reference validate values and existence separately. */
export function declaredSourceIds(fields:Record<string,unknown>,definitions:readonly FieldDefinition[],relationTypeId?:string):string[] {
  const ids:string[]=[];
  for(const field of definitions){
    const value=fields[field.id],kind=sourceReferenceKind(field,relationTypeId);
    if(kind==='single'&&typeof value==='string'&&value.trim())ids.push(value);
    if(kind==='list'&&Array.isArray(value))for(const id of value)if(typeof id==='string'&&id.trim())ids.push(id);
  }
  return ids;
}

/** Diagnose declared references without changing or rejecting an already opened workspace. */
export function sourceReferenceIssues(fields:Record<string,unknown>,definitions:readonly FieldDefinition[],sources:ReadonlyMap<string,unknown>,relationTypeId?:string):string[] {
  const issues:string[]=[];
  for(const field of definitions){
    const kind=sourceReferenceKind(field,relationTypeId),value=fields[field.id];
    if(!kind||value===undefined||value===null||kind==='single'&&value==='')continue;
    if(kind==='list'&&!Array.isArray(value)){issues.push(`${field.id}: 来源列表格式无效`);continue;}
    const values=kind==='list'?value as unknown[]:[value];
    values.forEach((id,index)=>{
      const path=kind==='list'?`${field.id}[${index}]`:field.id;
      if(typeof id!=='string'||!id.trim()||id.trim()!==id)issues.push(`${path}: 来源 ID 无效`);
      else if(!sources.has(id))issues.push(`${path}: 找不到来源 ${id}`);
    });
  }
  return issues;
}
