import type {RelationTypeDefinition} from '../../../packages/core-model/src/index.js';

const keys=(value:object,allowed:string[])=>Object.keys(value).every(key=>allowed.includes(key));
/** Only the editor's untouched general-purpose schema is eligible for silent assignment. */
export function isSimpleNameType(type:RelationTypeDefinition):boolean {
  const rule=(r:RelationTypeDefinition['roles'][string]|undefined,label:string)=>!!r&&keys(r,['min','max','label'])&&r.min===1&&r.max===1&&r.label===label;
  return keys(type,['id','version','label','roles','fields'])&&Object.keys(type.roles).length===2&&
    rule(type.roles.source,'起点')&&rule(type.roles.target,'终点')&&
    type.fields.every(field=>keys(field,['id','label','dataType'])&&
      (field.id==='description'&&field.label==='说明'&&field.dataType==='text'||
       field.id==='source_id'&&field.label==='来源'&&field.dataType==='source-reference'))&&
    new Set(type.fields.map(field=>field.id)).size===type.fields.length;
}

/** A duplicate label is automatic only when it uniquely identifies a safe compatible type. */
export function automaticNameReuse(name:string,types:readonly RelationTypeDefinition[],compatible:ReadonlySet<string>,
  start:string,end:string,inputs:Record<string,string>):RelationTypeDefinition|undefined {
  const matches=types.filter(type=>type.label?.trim()===name.trim()&&name.trim());
  if(matches.length!==1||start!=='起点'||end!=='终点'||Object.values(inputs).some(value=>value.trim()))return;
  const [type]=matches;
  return type&&compatible.has(type.id)&&isSimpleNameType(type)?type:undefined;
}

/** Preserve every non-empty draft field when switching to an existing type. */
export function carryNameFields(source:RelationTypeDefinition,target:RelationTypeDefinition,values:Record<string,string>,existing:Record<string,string>):Record<string,string>|undefined {
  const next={...existing};
  for(const [id,value] of Object.entries(values)){
    if(!value.trim())continue;
    const from=source.fields.find(field=>field.id===id),to=target.fields.find(field=>field.id===id);
    if(!from||!to||from.dataType!==to.dataType||next[id]!==undefined&&next[id]!==value)return;
    next[id]=value;
  }
  return next;
}
