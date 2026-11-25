import type {FieldDefinition,FieldSources} from './index.js';

/** Undefined means an unsupported extension, which must never be overwritten. */
export function readFieldSources(value:unknown,fields:readonly FieldDefinition[]):FieldSources|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const x=value as Record<string,unknown>;
  if(x.format!=='mailuo-field-sources'||x.version!==1||Object.keys(x).some(k=>!['format','version','fields'].includes(k))||!Array.isArray(x.fields))return undefined;
  const allowed=new Set(fields.map(f=>f.id)),seen=new Set<string>();
  for(const entry of x.fields){
    if(!entry||typeof entry!=='object'||Array.isArray(entry))return undefined;
    const e=entry as Record<string,unknown>;
    if(Object.keys(e).some(k=>!['fieldId','sourceIds'].includes(k))||typeof e.fieldId!=='string'||!allowed.has(e.fieldId)||seen.has(e.fieldId)||!Array.isArray(e.sourceIds)||e.sourceIds.some(id=>typeof id!=='string'||!id.trim()||id.trim()!==id)||new Set(e.sourceIds).size!==e.sourceIds.length)return undefined;
    seen.add(e.fieldId);
  }
  return structuredClone(value) as FieldSources;
}

export function emptyFieldSources():FieldSources{return {format:'mailuo-field-sources',version:1,fields:[]};}
