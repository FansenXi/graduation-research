import type {RelationEntity,RelationSemantic,ID} from './index.js';

export interface RelationFusionResult {
  relations:RelationEntity[];
  relationIdMap:ReadonlyMap<ID,ID>;
  groups:{canonicalId:ID;sourceIds:ID[];semanticIds:string[]}[];
  seed:number;
}
const clone=<T>(value:T):T=>structuredClone(value);
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const sorted=(values:readonly string[])=>[...values].sort(compare);
/** Preserve the caller's role order. Only the identity key is unordered. */
export function directPair(relation:RelationEntity):[string,string]|undefined {
  if(relation.mailuoRelationCompletion)return;
  const occupied=Object.values(relation.roles??{}).filter(ids=>Array.isArray(ids)&&ids.length);
  if(occupied.length!==2||occupied.some(ids=>ids.length!==1))return;
  const a=occupied[0]![0]!,b=occupied[1]![0]!;
  if(a!==b)return [a,b];
}

export function directPairKey(relation:RelationEntity):string|undefined{
  const pair=directPair(relation);
  return pair&&JSON.stringify(['binary',pair.sort(compare)]);
}

export function relationEndpointUniquenessKey(relation:RelationEntity):string|undefined{
  // Incomplete authoring drafts cannot identify an endpoint pair conclusively.
  if(relation.mailuoRelationCompletion)return undefined;
  const pair=directPairKey(relation);
  if(pair)return pair;
  const roles=Object.entries(relation.roles??{}).filter(([,ids])=>Array.isArray(ids)&&ids.length)
    .map(([role,ids])=>({role,ids:sorted(ids)})).sort((a,b)=>compare(a.role,b.role));
  // Hyperedges must match every role and participant. Never flatten them pairwise.
  if(new Set(roles.flatMap(item=>item.ids)).size>=2)return JSON.stringify(['hyper',roles]);
  return undefined;
}
/** A seeded rebuild may reorder assertions. Prefer the original owner's assertion
 * until the author deletes it. After that the first remaining item is the mirror. */
export function primaryAssertion(relation:RelationEntity):RelationSemantic|undefined {
  const items=relation.mailuoSemantics?.items;
  return items?.find(item=>item.id===`legacy-relation:${relation.id}`)??items?.[0];
}

export function primarySemanticId(relation:RelationEntity):ID{
  return primaryAssertion(relation)?.id??`legacy-relation:${relation.id}`;
}

export function assertSemanticIds(value:unknown):asserts value is readonly ID[]{
  if(!Array.isArray(value)||!value.length)throw Error('每处连线至少选择一项判断。');
  const seen=new Set<string>();
  for(const id of value){
    if(typeof id!=='string'||!id.trim()||seen.has(id))throw Error('不能重复选择判断或使用空标识。');
    seen.add(id);
  }
}

/** Compare identities, not titles, types, order, or orientation of a pair. */
export function hasAllSemantics(relation:RelationEntity,ids:readonly ID[]):boolean{
  const items=relation.mailuoSemantics?.items;
  if(!items)return ids.length===1&&ids[0]===primarySemanticId(relation);
  const known=new Set(items.map(item=>item.id));
  return ids.length>0&&ids.every(id=>known.has(id));
}

export function visibleSemantics(items:RelationSemantic[],ids?:readonly ID[]):RelationSemantic[]{
  if(!ids)return items;
  const visible=new Set(ids);
  return items.filter(item=>visible.has(item.id));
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
export function existingSemantics(relation:RelationEntity):RelationSemantic[]{
  const existing=relation.mailuoSemantics;
  if(!existing)return [semanticOf(relation)];
  if(existing.format!=='mailuo-relation-semantics'||existing.version!==1||!Array.isArray(existing.items))
    throw Error(`unsupported relation semantics extension: ${relation.id}`);
  return clone(existing.items);
}
/** Extensions on the winner remain in place. Names on unrelated sources may collide, so
 * keep the original owner and its payload together rather than shallow-merging them. */
function absorbedExtensions(relation:RelationEntity){
  const {id,typeId,schemaVersion,roles,fields,legacy,mailuoRelationCompletion,mailuoSemantics,...properties}=relation;
  const {format,version,items,sourceRelationIds,fusionSeed,sourceExtensions=[],...collection}=mailuoSemantics??{};
  const result=clone(sourceExtensions);
  if(Object.keys(properties).length||Object.keys(collection).length)
    result.push({sourceRelationId:id,properties:clone(properties),...(Object.keys(collection).length?{collection:clone(collection)}:{})});
  return result;
}
/** Pure, repeatable migration. Canonical ID is stable; seed randomizes semantic processing order. */
export function fuseDuplicateRelations(relations:readonly RelationEntity[],seed:number):RelationFusionResult{
  if(!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff)throw Error('relation fusion seed must be an unsigned 32-bit integer');
  const groupsByKey=new Map<string,RelationEntity[]>();
  const ids=new Set<ID>(),aliasOwners=new Map<ID,ID>();
  for(const relation of relations){
    if(!relation||typeof relation.id!=='string'||!relation.id.trim())throw Error('relation fusion requires valid relation IDs');
    if(ids.has(relation.id))throw Error(`duplicate relation ID: ${relation.id}`);
    ids.add(relation.id);
    for(const id of [relation.id,...(relation.mailuoSemantics?.sourceRelationIds??[])]){
      const owner=aliasOwners.get(id);
      if(typeof id!=='string'||!id.trim()||(owner!==undefined&&owner!==relation.id))
        throw Error(`conflicting relation source identity: ${id}`);
      aliasOwners.set(id,relation.id);
    }
    const key=relationEndpointUniquenessKey(relation)??JSON.stringify(['unique',relation.id]);
    const group=groupsByKey.get(key)??[];group.push(clone(relation));groupsByKey.set(key,group);
  }
  const output:RelationEntity[]=[],relationIdMap=new Map<ID,ID>(),groups:RelationFusionResult['groups']=[];
  const groupsInOrder=[...groupsByKey.values()].map(group=>group.sort((a,b)=>compare(a.id,b.id)))
    .sort((a,b)=>compare(a[0]!.id,b[0]!.id));
  for(const ordered of groupsInOrder){
    const canonical=ordered[0]!;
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
    const sourceExtensions=[...(merged.mailuoSemantics?.sourceExtensions??[]),...ordered.slice(1).flatMap(absorbedExtensions)];
    merged.mailuoSemantics={...merged.mailuoSemantics,...(sourceExtensions.length?{sourceExtensions}:{}),format:'mailuo-relation-semantics',version:1,items:semanticItems,sourceRelationIds:sourceIds,fusionSeed:seed};
    output.push(merged);
    for(const sourceId of sourceIds)relationIdMap.set(sourceId,canonical.id);
    groups.push({canonicalId:canonical.id,sourceIds,semanticIds:semanticItems.map(item=>item.id)});
  }
  return {relations:output,relationIdMap,groups,seed};
}
