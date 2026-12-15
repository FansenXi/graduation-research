import type {FieldDefinition,FieldSources} from './index.js';

/** Read-only structural check. Use readFieldSources for an editable copy. */
export function isFieldSources(value:unknown,fields:readonly FieldDefinition[]):value is FieldSources {
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const x=value as Record<string,unknown>;
  if(x.format!=='mailuo-field-sources'||x.version!==1||Object.keys(x).some(k=>!['format','version','fields'].includes(k))||!Array.isArray(x.fields))return false;
  const allowed=new Set(fields.map(f=>f.id)),seen=new Set<string>();
  for(const entry of x.fields){
    if(!entry||typeof entry!=='object'||Array.isArray(entry))return false;
    const e=entry as Record<string,unknown>;
    if(Object.keys(e).some(k=>!['fieldId','sourceIds'].includes(k))||typeof e.fieldId!=='string'||!allowed.has(e.fieldId)||seen.has(e.fieldId)||!Array.isArray(e.sourceIds)||e.sourceIds.some(id=>typeof id!=='string'||!id.trim()||id.trim()!==id)||new Set(e.sourceIds).size!==e.sourceIds.length)return false;
    seen.add(e.fieldId);
  }
  return true;
}

/** Undefined means an unsupported extension, which must never be overwritten. */
export function readFieldSources(value:unknown,fields:readonly FieldDefinition[]):FieldSources|undefined {
  return isFieldSources(value,fields)?structuredClone(value):undefined;
}

export function emptyFieldSources():FieldSources{return {format:'mailuo-field-sources',version:1,fields:[]};}
