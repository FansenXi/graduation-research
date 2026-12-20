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

export interface SearchDisplayTitle {id:string;titles?:readonly string[];}

function titleRank(name:string,needle:string){
  const title=name.trim().toLocaleLowerCase();
  return title===needle?0:title.startsWith(needle)?1:title.includes(needle)?2:3;
}

/** Count a record once. A match on its public name can mean any location.
 * Preserve individual display-title hits without turning them into field hits. */
export function searchRecords(records:Iterable<RecordEntity>,types:readonly TypeDefinition[],query:string,
  titles:ReadonlyMap<string,string>,sources:ReadonlyMap<string,string>,
  displays?:ReadonlyMap<string,readonly SearchDisplayTitle[]>){
  const searchFieldHits=new Map<string,SearchFieldHit[]>();
  const searchDisplayHits=new Map<string,Map<string,string>>();
  const needle=query.trim().toLocaleLowerCase();
  if(!needle)return {searchFieldHits,searchDisplayHits,searchMatches:[] as RecordEntity[]};
  const byType=new Map(types.map(type=>[type.id,type]));
  const names:SearchNames={record:id=>titles.get(id)??'找不到原引用',source:id=>sources.get(id)??'找不到原引用'};
  const ranked:RecordEntity[][]=[[],[],[],[]];
  for(const record of records){
    const hits=matchFields(record,byType.get(record.typeId),needle,names);
    if(hits.length)searchFieldHits.set(record.id,hits);
    const primary=titleRank(titles.get(record.id)??'',needle);
    let rank=primary;
    for(const location of displays?.get(record.id)??[]){
      if(!location.titles)continue;
      let best=primary,matched:string|undefined;
      for(const title of location.titles){
        const score=titleRank(title,needle);
        if(score<best){best=score;matched=title;}
      }
      if(matched){
        let byId=searchDisplayHits.get(record.id);
        if(!byId)searchDisplayHits.set(record.id,byId=new Map());
        byId.set(location.id,matched);rank=Math.min(rank,best);
      }
    }
    if(rank<3||hits.length||typeof record.mailuoNote==='string'&&record.mailuoNote.toLocaleLowerCase().includes(needle))
      ranked[rank]!.push(record);
  }
  return {searchFieldHits,searchDisplayHits,searchMatches:ranked.flat()};
}
