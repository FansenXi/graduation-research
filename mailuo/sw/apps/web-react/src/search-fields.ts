import type {FieldDefinition,RecordEntity,TypeDefinition} from '../../../packages/core-model/src/index.js';

export interface SearchFieldHit {typeId:string;field:FieldDefinition;displayValue:string;}
export interface SearchNames {record:(id:string)=>string;source:(id:string)=>string;}

/** Search only values declared by the record's own type; labels never become hits. */
export function searchRecordFields(record:RecordEntity,type:TypeDefinition|undefined,query:string,names:SearchNames):SearchFieldHit[]{
  return matchFields(record,type,query.trim().toLocaleLowerCase(),names);
}

function matchFields(record:RecordEntity,type:TypeDefinition|undefined,needle:string,names:SearchNames):SearchFieldHit[]{
  if(!needle||!type)return [];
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

/** Rank record identities before mentions. Keep source order for ties and
 * preserve every field hit for navigation and highlighting. */
export function searchRecords(records:Iterable<RecordEntity>,types:readonly TypeDefinition[],query:string,
  titles:ReadonlyMap<string,string>,sources:ReadonlyMap<string,string>){
  const searchFieldHits=new Map<string,SearchFieldHit[]>();
  const needle=query.trim().toLocaleLowerCase();
  if(!needle)return {searchFieldHits,searchMatches:[] as RecordEntity[]};
  const byType=new Map(types.map(type=>[type.id,type]));
  const names:SearchNames={record:id=>titles.get(id)??'找不到原引用',source:id=>sources.get(id)??'找不到原引用'};
  const exact:RecordEntity[]=[],prefix:RecordEntity[]=[],partial:RecordEntity[]=[],mentions:RecordEntity[]=[];
  for(const record of records){
    const hits=matchFields(record,byType.get(record.typeId),needle,names);
    if(hits.length)searchFieldHits.set(record.id,hits);
    const title=(titles.get(record.id)??'').trim().toLocaleLowerCase();
    if(title===needle)exact.push(record);
    else if(title.startsWith(needle))prefix.push(record);
    else if(title.includes(needle))partial.push(record);
    else if(hits.length||typeof record.mailuoNote==='string'&&record.mailuoNote.toLocaleLowerCase().includes(needle))
      mentions.push(record);
  }
  return {searchFieldHits,searchMatches:exact.concat(prefix,partial,mentions)};
}
