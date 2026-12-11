import type {RelationEntity,RelationSemantic,ID} from './index.js';

export interface RelationFusionResult {
  relations:RelationEntity[];
  relationIdMap:ReadonlyMap<ID,ID>;
  groups:{canonicalId:ID;sourceIds:ID[];semanticIds:string[]}[];
  seed:number;
}
const clone=<T>(value:T):T=>structuredClone(value);
const sorted=(values:readonly string[])=>[...values].sort((a,b)=>a.localeCompare(b));
function canonicalParticipants(relation:RelationEntity):string{
  const roles=Object.entries(relation.roles??{}).filter(([,ids])=>Array.isArray(ids)&&ids.length)
    .map(([role,ids])=>({role,ids:sorted(ids)}));
  const all=sorted(roles.flatMap(item=>item.ids));
  if(all.length===2&&new Set(all).size===2)return JSON.stringify(['binary',all]);
  return JSON.stringify(['hyper',roles.sort((a,b)=>a.role.localeCompare(b.role))]);
}
function semanticOf(relation:RelationEntity):RelationSemantic{
  return {
    id:`legacy-relation:${relation.id}`,
    relationTypeId:relation.typeId,
    schemaVersion:relation.schemaVersion,
    roles:clone(relation.roles),
    fields:clone(relation.fields),
    ...(relation.legacy!==undefined?{legacy:clone(relation.legacy)}:{}),
    ...(relation.mailuoRelationCompletion!==undefined?{completion:clone(relation.mailuoRelationCompletion)}:{}),
  };
}
function seededShuffle<T>(values:T[],seed:number):T[]{
  let state=seed>>>0;if(state===0)state=0x9e3779b9;
  const result=[...values];
  for(let i=result.length-1;i>0;i--){
    state^=state<<13;state^=state>>>17;state^=state<<5;
    const j=(state>>>0)%(i+1);[result[i],result[j]]=[result[j]!,result[i]!];
  }
  return result;
}
function existingSemantics(relation:RelationEntity):RelationSemantic[]{
  const existing=relation.mailuoSemantics;
  if(!existing)return [semanticOf(relation)];
  if(existing.format!=='mailuo-relation-semantics'||existing.version!==1||!Array.isArray(existing.items))
    throw Error(`unsupported relation semantics extension: ${relation.id}`);
  return clone(existing.items);
}
/** Pure, repeatable migration. Canonical ID is stable; seed randomizes semantic processing order. */
export function fuseDuplicateRelations(relations:readonly RelationEntity[],seed:number):RelationFusionResult{
  if(!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff)throw Error('relation fusion seed must be an unsigned 32-bit integer');
  const groupsByKey=new Map<string,RelationEntity[]>();
  for(const relation of relations){
    if(!relation||typeof relation.id!=='string'||!relation.id.trim())throw Error('relation fusion requires valid relation IDs');
    const key=canonicalParticipants(relation),group=groupsByKey.get(key)??[];
    group.push(clone(relation));groupsByKey.set(key,group);
  }
  const output:RelationEntity[]=[],relationIdMap=new Map<ID,ID>(),groups:RelationFusionResult['groups']=[];
  for(const group of [...groupsByKey.values()].sort((a,b)=>canonicalParticipants(a[0]!).localeCompare(canonicalParticipants(b[0]!)))){
    const ordered=[...group].sort((a,b)=>a.id.localeCompare(b.id)),canonical=ordered[0]!;
    if(ordered.length===1){output.push(clone(canonical));relationIdMap.set(canonical.id,canonical.id);continue;}
    const byId=new Map<string,RelationSemantic>();
    for(const item of ordered.flatMap(existingSemantics)){
      const previous=byId.get(item.id);
      if(previous&&JSON.stringify(previous)!==JSON.stringify(item))throw Error(`conflicting semantic identity ${item.id}`);
      byId.set(item.id,item);
    }
    const semanticItems=seededShuffle([...byId.values()],seed);
    const sourceIds=sorted(ordered.flatMap(item=>[item.id,...(item.mailuoSemantics?.sourceRelationIds??[])]));
    const merged=clone(canonical);
    merged.mailuoSemantics={format:'mailuo-relation-semantics',version:1,items:semanticItems,sourceRelationIds:sourceIds};
    output.push(merged);
    for(const sourceId of sourceIds)relationIdMap.set(sourceId,canonical.id);
    groups.push({canonicalId:canonical.id,sourceIds,semanticIds:semanticItems.map(item=>item.id)});
  }
  return {relations:output,relationIdMap,groups,seed};
}
