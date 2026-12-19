import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,GraphSnapshot,RecordEntity,RelationSemantic} from '../../../packages/core-model/src/index.js';

export type Observation = {record:RecordEntity; displays:AuthoredViewNodeDisplay[]};
export type Link = {relationId:string; assertion:RelationSemantic};
export type Neighbors = Map<string,Link[]>;

/** Direct comparisons group by record. A jump must have a concrete drawing
 * of this assertion that actually includes both displayed participants. */
export function comparisonLocations(config:AuthoredDisplayConfig,links:readonly Link[],first:string,second:string){
  const result=new Map<Link,{id:string;layer:string;firstDisplayId:string}[]>();
  if(first===second||!links.length)return result;
  const layers=new Map(config.layers.map(l=>[l.id,l.name]));
  const nodes=new Map(config.nodeDisplays.map(n=>[n.id,n]));
  const showing=new Map<string,Map<string,Link>>();
  for(const link of links){
    const choices=showing.get(link.relationId)??new Map<string,Link>();
    choices.set(link.assertion.id,link);
    showing.set(link.relationId,choices);
  }
  for(const line of config.relationDisplays){
    const choices=showing.get(line.relationId),layer=layers.get(line.layerId);
    if(!choices||!layer)continue;
    // Never join two different meanings, occurrences or layer references
    // to manufacture a line. One visible bundle gets a single destination.
    const matching=new Map<Link,{first?:string;second?:string}>();
    for(const branch of line.branches){
      const link=choices.get(branch.semanticId??line.relationId);
      const node=nodes.get(branch.nodeDisplayId);
      if(!link||!node||node.layerId!==line.layerId||node.entityId!==branch.participantId)continue;
      const pair=matching.get(link)??{};
      if(node.entityId===first)pair.first=node.id;
      if(node.entityId===second)pair.second=node.id;
      matching.set(link,pair);
      if(!pair.first||!pair.second)continue;
      const list=result.get(link)??[];
      list.push({id:line.id,layer,firstDisplayId:pair.first});
      result.set(link,list);
      break;
    }
  }
  return result;
}

/** A row represents a record. Its display choices remain separate navigation targets. */
export function observedRecords(snapshot:GraphSnapshot,config:AuthoredDisplayConfig,layerId?:string){
  const records=new Map<string,Observation>();
  for(const display of config.nodeDisplays){
    if(layerId && display.layerId!==layerId)continue;
    const record=snapshot.records.get(display.entityId);
    if(!record)continue;
    const row=records.get(record.id)??{record,displays:[]};
    row.displays.push(display);
    records.set(record.id,row);
  }
  return records;
}

/** Shared membership is evaluated per assertion, never by combining the roles of a fused relation. */
export function neighbors(snapshot:GraphSnapshot,records:ReadonlyMap<string,Observation>,anchor:string){
  const result:Neighbors=new Map();
  for(const relation of snapshot.relations.values()){
    const items=relation.mailuoSemantics?.items;
    const assertions=items?.length?items:[{...relation,relationTypeId:relation.typeId,completion:relation.mailuoRelationCompletion}];
    for(const assertion of assertions){
      const members=new Set(Object.values(assertion.roles).flat());
      if(!members.delete(anchor))continue;
      for(const id of members){
        if(!records.has(id))continue;
        const links=result.get(id)??[];
        links.push({relationId:relation.id,assertion});
        result.set(id,links);
      }
    }
  }
  return result;
}

export function compareNeighbors(left:Neighbors,right:Neighbors,leftId:string,rightId:string){
  const direct=left.get(rightId)??[];
  const common:string[]=[],onlyLeft:string[]=[],onlyRight:string[]=[];
  for(const id of left.keys())if(id!==rightId)(right.has(id)?common:onlyLeft).push(id);
  for(const id of right.keys())if(id!==leftId&&!left.has(id))onlyRight.push(id);
  return {direct,common,onlyLeft,onlyRight};
}

const literal=(value:unknown)=>typeof value==='string'?value.trim():typeof value==='number'&&Number.isFinite(value)?String(value):'';

/** Order by recorded leading year and optional month/day. Keep uncertain dates verbatim. */
export function recordedDate(value:unknown){
  let label=literal(value),start=label;
  if(value&&typeof value==='object'){
    const range=value as Record<string,unknown>;
    start=literal(range.start);
    const end=literal(range.end);
    label=start&&end?start+' – '+end:start?start+' 起':end?'截至 '+end:'';
  }
  // A double year (1686/7) needs calendar context. Ordering it as early 1686 would invert the letters.
  if(/^\d{3,4}\s*\/\s*\d/.test(start))return {label,order:undefined};
  const parts=/^(?:约|约于|公元|ca\.?|c\.)?\s*(\d{3,4})(?!\d)(?:[-年](\d{1,2})(?!\d)(?:[-月](\d{1,2})(?!\d))?)?/i.exec(start);
  if(!parts)return {label,order:undefined};
  const month=Number(parts[2]??0),day=Number(parts[3]??0);
  const order=month>12||day>31?undefined:Number(parts[1])*10000+month*100+day;
  return {label,order};
}

export function timeline(rows:Iterable<Observation>,dateField:string){
  const all=Array.from(rows,row=>({...row,date:recordedDate(row.record.fields[dateField])}));
  const dated=all.filter(row=>row.date.order!==undefined).sort((a,b)=>a.date.order!-b.date.order!);
  const unsorted=all.filter(row=>row.date.order===undefined&&row.date.label);
  const unknown=all.filter(row=>!row.date.label);
  return {dated,unsorted,unknown};
}

type Citation={target:{kind:'record'|'relation';id:string;semanticId?:unknown};locator:{sourceId:string}};
type Context={claims:readonly {evidence:{relationIds:readonly string[];sourceIds:readonly string[]}}[]};

/** A citation that names no assertion belongs to the whole relation, never each individual meaning. */
export function observationSources(contexts:readonly Context[],citations:Iterable<Citation>){
  const index=new Map<string,Set<string>>();
  function add(key:string,ids:readonly string[]){
    const sources=index.get(key)??new Set<string>();
    ids.forEach(id=>sources.add(id));
    index.set(key,sources);
  }
  for(const context of contexts)for(const {evidence} of context.claims){
    for(const id of evidence.relationIds)add(JSON.stringify(['relation',id,null]),evidence.sourceIds);
  }
  for(const {target,locator} of citations){
    add(JSON.stringify([target.kind,target.id,typeof target.semanticId==='string'?target.semanticId:null]),[locator.sourceId]);
  }
  return (kind:'record'|'relation',id:string,semanticId?:string)=>
    Array.from(index.get(JSON.stringify([kind,id,semanticId]))??[]);
}

/** A comparison is between records. Use a concrete display only to locate
 * the candidate in the picture, preferring one beside the current record. */
export function comparisonChoices(records:ReadonlyMap<string,Observation>,anchor:string,
    layerId:string|undefined,links:Neighbors,recordName:(id:string)=>string,query:string,dateField:string){
  const needle=query.trim().toLocaleLowerCase();
  const choices=[];
  for(const [id,{displays,record}] of records){
    if(id===anchor||!displays.length)continue;
    const name=recordName(id);
    // Only add a date to the result if it explains a match outside the title.
    let matchedDate='';
    if(needle&&!name.toLocaleLowerCase().includes(needle)){
      matchedDate=recordedDate(record.fields[dateField]).label;
      if(!matchedDate.toLocaleLowerCase().includes(needle))continue;
    }
    const local=displays.find(d=>d.layerId===layerId);
    choices.push({id,name,matchedDate,display:local??displays[0],direct:links.has(id),local:!!local});
  }
  return choices.sort((a,b)=>Number(b.direct)-Number(a.direct)||Number(b.local)-Number(a.local));
}
