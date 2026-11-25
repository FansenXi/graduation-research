import type {FieldDefinition,RecordEntity,TypeDefinition} from '../../../packages/core-model/src/index.js';

export interface SearchFieldHit {typeId:string;field:FieldDefinition;displayValue:string;}
export interface SearchNames {record:(id:string)=>string;source:(id:string)=>string;}

/** Search only values declared by the record's own type; labels never become hits. */
export function searchRecordFields(record:RecordEntity,type:TypeDefinition|undefined,query:string,names:SearchNames):SearchFieldHit[]{
  const needle=query.trim().toLocaleLowerCase();if(!needle||!type)return [];
  return type.fields.flatMap(field=>{
    const value=record.fields[field.id];if(value===undefined||value===null)return [];
    let displayValue:string;
    if(field.dataType==='boolean')displayValue=value===true?'是':value===false?'否':String(value);
    else if(field.dataType==='record-reference')displayValue=typeof value==='string'?names.record(value):String(value);
    else if(field.dataType==='source-reference')displayValue=typeof value==='string'?names.source(value):String(value);
    else if(field.dataType==='source-reference-list'&&Array.isArray(value))displayValue=value.map(id=>typeof id==='string'?names.source(id):String(id)).join('、');
    else displayValue=typeof value==='string'?value:JSON.stringify(value)??'';
    return displayValue.toLocaleLowerCase().includes(needle)?[{typeId:type.id,field,displayValue}]:[];
  });
}
