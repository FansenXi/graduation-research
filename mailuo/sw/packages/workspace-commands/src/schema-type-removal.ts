import type {AuthoredEdgeStyle,AuthoredNodeStyle,DomainSchema,RecordEntity,RelationEntity} from '../../core-model/src/index.js';
import {inspectAuthoredStyles} from '../../view-engine/src/index.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';

export interface SchemaTypeRemoval {
  type:'schema.type.remove';
  target:'record'|'relation';
  id:string;
  expectedVersion:number;
  clearCanvasDefault?:boolean;
}
export interface SchemaTypeRemovalPreview {
  canCommit:boolean;
  blockers:string[];
  clearsCanvasDefault:boolean;
}

/** The catalogue and deletion preview both count a relation once per type,
 * even when several assertions use that same type. */
export function schemaTypeUsage(records:Iterable<RecordEntity>,relations:Iterable<RelationEntity>){
  const counts={record:new Map<string,number>(),relation:new Map<string,number>()};
  const tally=(kind:'record'|'relation',id:string)=>counts[kind].set(id,(counts[kind].get(id)??0)+1);
  for(const record of records)tally('record',record.typeId);
  for(const relation of relations){
    const types=new Set([relation.typeId,...(relation.mailuoSemantics?.items.map(item=>item.relationTypeId)??[])]);
    for(const id of types)tally('relation',id);
  }
  return counts;
}

type Raw=Record<string,any>;
const own=(value:unknown,key:string)=>!!value&&typeof value==='object'&&Object.hasOwn(value,key);
const list=(value:unknown):Raw[]=>Array.isArray(value)?value:[];
const label=(definition:{id:string;label?:string})=>definition.label?.trim()||definition.id;
function validate(op:SchemaTypeRemoval){
  if(op.type!=='schema.type.remove'||!['record','relation'].includes(op.target)||
    typeof op.id!=='string'||!op.id.trim()||!Number.isSafeInteger(op.expectedVersion)||op.expectedVersion<1||
    (op.clearCanvasDefault!==undefined&&(op.target!=='relation'||typeof op.clearCanvasDefault!=='boolean'))||
    Object.keys(op).some(key=>!['type','target','id','expectedVersion','clearCanvasDefault'].includes(key)))
    throw Error('类型删除请求无效。');
}

// A shared field selector is still valid while another type supplies that field.
// A rule scoped to a different type never depends on the definition being removed.
function usesStyle(view:Raw,record:boolean,id:string,exclusive:Set<string>,roles:Set<string>):boolean{
  const result=inspectAuthoredStyles(view as Parameters<typeof inspectAuthoredStyles>[0]);
  if(result.status!=='authored')return false;
  const styles=record?result.config.node:result.config.edge;
  if(!styles)return false;
  function usesField(style?:AuthoredNodeStyle|AuthoredEdgeStyle){
    if(!style)return false;
    if(record)return Object.values((style as AuthoredNodeStyle).labels??{})
      .some(spec=>spec.fields.some(field=>exclusive.has(field.fieldId)));
    const {widthPx,direction}=style as AuthoredEdgeStyle;
    return typeof widthPx==='object'&&exclusive.has(widthPx.fieldId)||
      typeof direction==='object'&&(roles.has(direction.fromRole)||roles.has(direction.toRole));
  }
  return usesField(styles.defaults)||!!styles.layers?.some(layer=>usesField(layer.style))||
    !!styles.rules?.some(rule=>rule.match.typeId!==undefined?rule.match.typeId===id:
      !!rule.match.field&&exclusive.has(rule.match.field.fieldId)||usesField(rule.style));
}

/** This function receives the complete decoded V3 JSON, including views and
 * opaque extensions. A graph-only edit could not detect all live dependencies. */
export function prepareSchemaTypeRemoval(raw:Raw,op:SchemaTypeRemoval){
  validate(op);
  const {id,target}=op,record=target==='record';
  const key=record?'recordTypes':'relationTypes',schema=raw.schema as DomainSchema;
  const definitions=schema[key],matches=definitions.filter(t=>t.id===id);
  if(!matches.length)throw Error('类型已不存在，请重新选择。');
  if(matches.length!==1)throw Error('项目含同一类型的多份定义，请先核对版本。');
  const definition=matches[0];
  if(definition.version!==op.expectedVersion)throw Error('类型版本已变化，请重新检查。');
  const blockers=new Set<string>();
  const exclusive=new Set((definition.fields??[]).map(f=>f.id));
  for(const type of definitions)if(type.id!==id)for(const field of type.fields??[])exclusive.delete(field.id);

  const roles=new Set(record?[]:Object.keys(schema.relationTypes.find(type=>type.id===id)!.roles));
  if(!record)for(const type of schema.relationTypes)if(type.id!==id)for(const role of Object.keys(type.roles))roles.delete(role);
  const uses=schemaTypeUsage(raw.records,raw.relations)[target].get(id)??0;
  function presentation(owner:string,spec?:Raw){
    if(record&&own(spec?.typeLabels,id))blockers.add(owner+'设有该类型的名称，请先移除对应的显示设置。');
    const {relationEvidenceStatus,...recordFields}=spec?.fieldRoles??{};
    const fields=record?Object.values(recordFields):[spec?.evidencePolicy?.relationStatusField,relationEvidenceStatus];
    if(fields.some(field=>typeof field==='string'&&exclusive.has(field)))
      blockers.add(owner+'使用该类型独有的字段，请先调整显示设置。');
  }
  if(record){
    if(uses)blockers.add('仍有 '+uses+' 条记录使用此类型，请先处理这些记录。');
    for(const type of schema.relationTypes)for(const [role,rule] of Object.entries(type.roles)){
      if(rule.allowedTypes?.includes(id))blockers.add('关系类型「'+label(type)+'」的「'+(rule.label||role)+'」限定了此类型，请先解除约束。');
    }
  }else{
    if(uses)blockers.add('仍有 '+uses+' 条关系使用此类型，请先处理对应的语义或关系。');
  }
  presentation('项目',schema.presentation);
  for(const view of list(raw.views)){
    const owner='视图「'+(view.label||view.id)+'」';
    presentation(owner,view.presentation);
    if(own(record?view.visuals?.nodeTypes:view.visuals?.relationTypes,id)||usesStyle(view,record,id,exclusive,roles))
      blockers.add(owner+'使用此类型或其独有的字段、角色，请先调整样式规则。');
    if(record){
      if(list(view.spatial?.layers).some(layer=>list(layer.strata).some(s=>Array.isArray(s.types)&&s.types.includes(id))))
        blockers.add(owner+'使用此类型分层，请先调整分层设置。');
      const projection=view.semanticProjection;
      const fields=[projection?.granularityField,projection?.detailScopeField,...Object.values(projection?.fieldRoles??{})];
      if(fields.some(field=>typeof field==='string'&&exclusive.has(field)))
        blockers.add(owner+'按该类型独有的字段组织内容，请先调整视图。');
    }
  }
  const preferences=raw.mailuoEditorPreferences;
  const isDefault=!record&&preferences?.defaultCanvasRelationTypeId===id;
  if(isDefault){
    if(preferences.format!=='mailuo-editor-preferences'||preferences.version!==1)blockers.add('无法识别项目的连线设置，请先检查。');
    else if(!op.clearCanvasDefault)blockers.add('此类型是画布默认连线，请先确认取消默认设置。');
  }
  const candidate=structuredClone(raw);
  candidate.schema[key]=candidate.schema[key].filter((type:{id:string})=>type.id!==id);
  const clearsCanvasDefault=isDefault&&op.clearCanvasDefault===true;
  if(clearsCanvasDefault)delete candidate.mailuoEditorPreferences.defaultCanvasRelationTypeId;
  // Reuse the deletion classifier. Typed text, participant role names and
  // archived provenance are not live links. Unknown keys and values may be.
  if(!blockers.size){
    const paths=opaqueDeletionReferences(raw,candidate,new Set([id]),new Map(),new Set(),new Set(),'');
    if(paths.length)blockers.add('项目扩展中有 '+paths.length+' 处可能引用此类型，请先核对扩展。');
  }
  const preview:SchemaTypeRemovalPreview={canCommit:!blockers.size,blockers:[...blockers],clearsCanvasDefault};
  const changes:unknown[]=[{kind:record?'record-type':'relation-type',id,before:{present:true,value:definition},after:{present:false}}];
  if(clearsCanvasDefault)changes.push({kind:'project-preference',key:'defaultCanvasRelationTypeId',before:preferences,after:candidate.mailuoEditorPreferences});
  return {preview,workspace:preview.canCommit?candidate:structuredClone(raw),changes:preview.canCommit?changes:[]};
}
