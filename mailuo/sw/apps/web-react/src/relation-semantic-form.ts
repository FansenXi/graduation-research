import type {GraphSnapshot,RelationEntity,RelationSemantic,RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import {declaredSourceIds} from '../../../packages/core-model/src/source-references.ts';

type Roles = RelationEntity['roles'];
// Role maps can be serialized in either order. Only source/target pairs
// assert a direction. A multi-party relation has no implicit first endpoint.
export function isDirectedPair(roles:Roles){
  return roles.source?.length===1&&roles.target?.length===1&&Object.keys(roles).length===2;
}
export function displayRoles(roles:Roles){
  const entries=Object.entries(roles);
  if(isDirectedPair(roles)&&entries[0]?.[0]==='target')entries.reverse();
  return entries;
}
export function participantNames(relation:RelationEntity,name:(id:string)=>string){
  const items=relation.mailuoSemantics?.items;
  const roles=items?.length?items.map(item=>item.roles):[relation.roles];
  if(roles.length===1&&isDirectedPair(roles[0]!))
    return [name(roles[0]!.source![0]!),name(roles[0]!.target![0]!)].join(' → ');
  return [...new Set(roles.flatMap(row=>Object.values(row).flat()))].map(name).join(' · ');
}

export function directPair(relation:RelationEntity):[string,string]|undefined {
  if(relation.mailuoRelationCompletion)return;
  const occupied=Object.values(relation.roles).filter(ids=>ids.length);
  if(occupied.length!==2||occupied.some(ids=>ids.length!==1))return;
  const [a,b]=occupied.flat();
  if(a!==b)return [a,b];
}

export function samePair(a:RelationEntity,b:RelationEntity){
  const left=directPair(a),right=directPair(b);
  return !!left&&!!right&&left.every(id=>right.includes(id));
}

/** Enumerate only assignments that can use both existing records without adding participants. */
export function roleAssignments(type:RelationTypeDefinition,pair:[string,string],snapshot:GraphSnapshot):Roles[]{
  const rules=Object.entries(type.roles);
  const accepts=(role:string,id:string)=>{
    const rule=type.roles[role],record=snapshot.records.get(id);
    return record&&rule.min<=1&&rule.max!==0&&(!rule.allowedTypes?.length||rule.allowedTypes.includes(record.typeId));
  };
  const choices:Roles[]=[];
  for(const [first] of rules)for(const [second] of rules){
    if(first===second||!accepts(first,pair[0])||!accepts(second,pair[1]))continue;
    if(rules.some(([role,rule])=>role!==first&&role!==second&&rule.min>0))continue;
    choices.push({[first]:[pair[0]],[second]:[pair[1]]});
  }
  return choices;
}

export function matchesRoles(assignment:Roles,roles:Roles){
  return Object.entries(assignment).every(([role,[id]])=>roles[role]?.length===1&&roles[role][0]===id);
}

/** Blank drafts have no implied direction. Only reuse an existing assignment or a unique legal one. */
export function initialRoleIndex(choices:Roles[],original?:Roles):number {
  if(original)return choices.findIndex(assignment=>matchesRoles(assignment,original));
  return choices.length===1?0:-1;
}

/** The command derives declared sources from the edited fields. Carry only independent references. */
export function semanticValue(type:RelationTypeDefinition,roles:Roles,fields:RelationEntity['fields'],original?:RelationSemantic):RelationSemantic {
  const fromFields=new Set(declaredSourceIds(original?.fields??{},type.fields));
  const sourceIds=original?.sourceIds?.filter(id=>!fromFields.has(id))??[];
  return {id:original?.id??'semantic:'+crypto.randomUUID(),relationTypeId:type.id,schemaVersion:type.version,roles,fields,
    ...(sourceIds.length?{sourceIds}:{})};
}

/** Only the untouched, generated binary schema can be named in place. Callers
 * also check external citations and context references for existing lines. */
export function isBlankCanvasLink(relation:RelationEntity,type:RelationTypeDefinition|undefined){
  const exactKeys=(value:object,allowed:string[])=>Object.keys(value).every(key=>allowed.includes(key));
  const rule=(value:RelationTypeDefinition['roles'][string]|undefined,label:string)=>!!value&&exactKeys(value,['min','max','label'])&&value.min===1&&value.max===1&&value.label===label;
  return !relation.mailuoSemantics&&
    relation.typeId.startsWith('relation.default.')&&relation.schemaVersion===1&&Object.keys(relation.fields).length===0&&
    exactKeys(relation,['id','typeId','schemaVersion','roles','fields','revision'])&&
    !!type&&exactKeys(type,['id','version','label','roles','fields'])&&type.version===1&&type.label==='待分类关系'&&type.fields.length===0&&
    Object.keys(type.roles).length===2&&rule(type.roles.source,'起点')&&rule(type.roles.target,'终点')&&
    Object.keys(relation.roles).length===2&&relation.roles.source?.length===1&&relation.roles.target?.length===1;
}
