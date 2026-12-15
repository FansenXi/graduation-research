import type {FieldDefinition} from '../../../packages/core-model/src/index.js';

/** Resolve the target's definitions at most once, and only for a saved draft
 * that needs them. Invalid intermediate input stays out of the proposal. */
export function recoveryFieldValues(kind:'record'|'relation'|'source',fields:readonly string[],
  read:(field:string)=>string|undefined,definitions:()=>readonly FieldDefinition[]|undefined,
  parse:(field:FieldDefinition,raw:string)=>unknown):{field:string;present:boolean;value:unknown}[]{
  let resolved=false,types:readonly FieldDefinition[]|undefined;
  return fields.flatMap(field=>{
    const raw=read(field);if(raw===undefined)return [];
    if(kind==='source'){if(field==='title'&&!raw.trim())return [];return [{field,present:true,value:raw}];}
    if(!resolved){types=definitions();resolved=true;}
    const definition=types?.find(item=>item.id===field);if(!definition||definition.required&&!raw.trim())return [];
    try{const value=parse(definition,raw);return [{field,present:value!==undefined,value}];}catch{return [];}
  });
}
