import type {RelationEntity,RelationSemantic,ID} from './index.js';

export interface RelationFusionResult {
  relations:RelationEntity[];
  relationIdMap:ReadonlyMap<ID,ID>;
  groups:{canonicalId:ID;sourceIds:ID[];semanticIds:string[]}[];
  seed:number;
}
const clone=<T>(value:T):T=>structuredClone(value);
const sorted=(values:readonly string[])=>[...values].sort((a,b)=>a.localeCompare(b));
export function relationEndpointUniquenessKey(relation:RelationEntity):string|undefined{
  const roles=Object.entries(relation.roles??{}).filter(([,ids])=>Array.isArray(ids)&&ids.length)
    .map(([role,ids])=>({role,ids:sorted(ids)})).sort((a,b)=>a.role.localeCompare(b.role));
  const all=sorted(roles.flatMap(item=>item.ids)),unique=[...new Set(all)];
  // A binary direct link is identified by its unordered endpoint pair, independent of legacy
  // relation type or role names. A true hyperedge is only equivalent to another hyperedge when
  // its complete role-labelled participant assignment is identical; never flatten it pairwise.
  if(unique.length===2&&all.length>=2)return JSON.stringify(['binary',unique]);
  if(unique.length>2)return JSON.stringify(['hyper',roles]);
  return undefined;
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
    const key=relationEndpointUniquenessKey(relation)??JSON.stringify(['unique',relation.id]);
    const group=groupsByKey.get(key)??[];group.push(clone(relation));groupsByKey.set(key,group);
  }
  const output:RelationEntity[]=[],relationIdMap=new Map<ID,ID>(),groups:RelationFusionResult['groups']=[];
  for(const group of [...groupsByKey.values()].sort((a,b)=>JSON.stringify(a[0]!.id).localeCompare(JSON.stringify(b[0]!.id)))){
    const ordered=[...group].sort((a,b)=>a.id.localeCompare(b.id)),canonical=ordered[0]!;
    if(ordered.length===1){
      const only=clone(canonical);
      if(!only.mailuoSemantics){
        only.mailuoSemantics={format:'mailuo-relation-semantics',version:1,
          items:[semanticOf(only)],sourceRelationIds:[only.id],fusionSeed:seed};
      }
      output.push(only);
      const aliases=only.mailuoSemantics.sourceRelationIds;
      for(const sourceId of aliases)relationIdMap.set(sourceId,only.id);
      continue;
    }
    const byId=new Map<string,RelationSemantic>();
    for(const item of ordered.flatMap(existingSemantics)){
      const previous=byId.get(item.id);
      if(previous&&JSON.stringify(previous)!==JSON.stringify(item))throw Error(`conflicting semantic identity ${item.id}`);
      byId.set(item.id,item);
    }
    const semanticItems=seededShuffle([...byId.values()],seed);
    const sourceIds=sorted([...new Set(ordered.flatMap(item=>[item.id,...(item.mailuoSemantics?.sourceRelationIds??[])]))]);
    const merged=clone(canonical);
    merged.mailuoSemantics={format:'mailuo-relation-semantics',version:1,items:semanticItems,sourceRelationIds:sourceIds,fusionSeed:seed};
    output.push(merged);
    for(const sourceId of sourceIds)relationIdMap.set(sourceId,canonical.id);
    groups.push({canonicalId:canonical.id,sourceIds,semanticIds:semanticItems.map(item=>item.id)});
  }
  return {relations:output,relationIdMap,groups,seed};
}
