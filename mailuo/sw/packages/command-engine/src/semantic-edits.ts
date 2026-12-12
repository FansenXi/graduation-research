import type {RelationEntity,RelationSemantic} from '../../core-model/src/index.js';
import {relationEndpointUniquenessKey} from '../../core-model/src/relation-semantics.js';
import {declaredSourceIds,sourceReferenceIssues} from '../../core-model/src/source-references.js';
import type {EditOperation,WorkingState} from './index.js';

type SemanticOperation=Extract<EditOperation,{type:'relation.semantic.upsert'|'relation.semantic.remove'}>;
const copy=<T>(value:T)=>structuredClone(value);

/** A seeded rebuild may reorder assertions. Prefer the original owner's assertion
 * until the author deletes it. After that the first remaining item is the mirror. */
function primaryAssertion(relation:RelationEntity):RelationSemantic|undefined {
  const items=relation.mailuoSemantics?.items;
  return items?.find(item=>item.id===`legacy-relation:${relation.id}`)??items?.[0];
}

function fieldSources(item:RelationSemantic,draft:WorkingState):string[]{
  return declaredSourceIds(item.fields,draft.schema.getRelationType(item.relationTypeId)?.fields??[]);
}
function legacyAssertion(relation:RelationEntity,draft:WorkingState):RelationSemantic {
  const item:RelationSemantic={id:`legacy-relation:${relation.id}`,relationTypeId:relation.typeId,
    schemaVersion:relation.schemaVersion,roles:copy(relation.roles),fields:copy(relation.fields),
    ...(relation.legacy!==undefined?{legacy:copy(relation.legacy)}:{}),
    ...(relation.mailuoRelationCompletion!==undefined?{completion:copy(relation.mailuoRelationCompletion)}:{})};
  item.sourceIds=[...new Set(fieldSources(item,draft))].sort();
  return item;
}

/** Only keep independent citations when replacing a field that used to refer to a source. */
function updateSources(next:RelationSemantic,previous:RelationSemantic|undefined,draft:WorkingState,explicit?:string[]){
  const oldFields=new Set(previous?fieldSources(previous,draft):[]);
  const independent=explicit??previous?.sourceIds?.filter(id=>!oldFields.has(id))??[];
  next.sourceIds=[...new Set([...independent,...fieldSources(next,draft)])].sort();
}

/** Old field editors may still issue relation.upsert. Route their change to
 * the mirrored item too, without discarding the other assertions or provenance. */
export function synchronizeLegacyEdit(value:RelationEntity,old:RelationEntity,draft:WorkingState){
  if(!old.mailuoSemantics)return;
  value.mailuoSemantics??=copy(old.mailuoSemantics);
  const previous=primaryAssertion(old),target=primaryAssertion(value);
  if(!previous||!target||previous.id!==target.id||
    JSON.stringify(value.mailuoSemantics.items.map(item=>item.id))!==JSON.stringify(old.mailuoSemantics.items.map(item=>item.id)))
    throw Error('请在关系详情中逐项添加或删除关系语义。');
  target.relationTypeId=value.typeId;target.schemaVersion=value.schemaVersion;
  target.roles=copy(value.roles);target.fields=copy(value.fields);
  if(value.mailuoRelationCompletion)target.completion=copy(value.mailuoRelationCompletion);
  else delete target.completion;
  updateSources(target,previous,draft);
}

export function editAssertion(draft:WorkingState,op:SemanticOperation):RelationEntity {
  const relation=draft.snapshot.relations.get(op.relationId);
  if(!relation)throw Error('missing relation');
  if(op.expectedRevision!==undefined&&(relation.revision??0)!==op.expectedRevision)throw Error('stale relation revision');
  const key=relationEndpointUniquenessKey(relation);
  if(!key?.startsWith('["binary"'))throw Error('仅支持在两个不同节点的直接关系上编辑语义。');
  const value=copy(relation);
  const collection=value.mailuoSemantics??={format:'mailuo-relation-semantics',version:1,
    items:[legacyAssertion(relation,draft)],sourceRelationIds:[relation.id],fusionSeed:0};
  const items=collection.items;
  if(op.type==='relation.semantic.remove'){
    const index=items.findIndex(item=>item.id===op.semanticId);
    if(index<0)throw Error('semantic assertion not found');
    if(items.length===1)throw Error('请至少保留一种语义。要移除最后一种，请删除整条关系。');
    items.splice(index,1);
  }else{
    const index=items.findIndex(item=>item.id===op.value.id),previous=items[index];
    const item={...previous,...copy(op.value)};
    if(!item.id?.trim())throw Error('invalid semantic ID');
    const type=draft.schema.getRelationType(item.relationTypeId);
    if(!type||type.version!==item.schemaVersion)throw Error('semantic relation type/version is unavailable');
    const assertion={id:relation.id,typeId:item.relationTypeId,schemaVersion:item.schemaVersion,roles:item.roles,fields:item.fields};
    if(relationEndpointUniquenessKey(assertion)!==key)throw Error('semantic assertion must describe the same direct endpoint pair');
    const validation=draft.schema.validateRelation(assertion,draft.snapshot.records);
    if(!validation.ok)throw Error(`semantic ${item.id}: ${validation.errors.join('; ')}`);
    const issues=sourceReferenceIssues(item.fields,type.fields??[],draft.snapshot.sources);
    if(issues.length)throw Error(`invalid or missing source for semantic ${item.id}: ${issues.join('; ')}`);
    updateSources(item,previous,draft,op.value.sourceIds);
    if(index<0)items.push(item);
    else items[index]=item;
  }
  const primary=primaryAssertion(value)!;
  value.typeId=primary.relationTypeId;value.schemaVersion=primary.schemaVersion;
  value.fields=copy(primary.fields);value.roles=copy(primary.roles);
  if(primary.legacy!==undefined)value.legacy=copy(primary.legacy);
  else delete value.legacy;
  value.revision=(relation.revision??0)+1;
  return value;
}
