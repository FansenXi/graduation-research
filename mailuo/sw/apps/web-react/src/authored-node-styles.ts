import type {AuthoredLabelStage,AuthoredNodeStyle,DomainSchema,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {projectAuthoredView} from '../../../packages/projection-engine/src/index.js';
import {DEFAULT_FIELD_ROLES,prepareAuthoredStyles,resolvePresentation,type FieldRoles,type NodeStyleResolution} from '../../../packages/presentation-engine/src/index.js';
import type {AuthoredRenderRegistry} from '../../../packages/spatial-engine/src/index.js';
import {inspectAuthoredStyles} from '../../../packages/view-engine/src/index.js';
import {titleContainsDate} from './title-date.js';

export type ResolvedNodeStyle=Extract<NodeStyleResolution,{status:'resolved'}>;
export interface AuthoredCanvasNodeStyle {
  shape?:AuthoredNodeStyle['shape'];fill?:string;stroke?:string;
  stages:Record<AuthoredLabelStage,ResolvedNodeStyle>;
  fieldRoles?:Pick<FieldRoles,'label'|'date'>;
}
export interface AuthoredCanvasNodeStyles {
  styles:ReadonlyMap<string,AuthoredCanvasNodeStyle>;
  issues:number;
}
export interface NodeReferenceNames {recordName:(id:string)=>string;sourceName:(id:string)=>string;}

const hasStyle=(style:AuthoredNodeStyle|undefined)=>!!style&&(
  style.shape!==undefined||style.fill!==undefined||style.stroke!==undefined||
  !!style.labels&&Object.values(style.labels).some(value=>value!==undefined));

/** Resolve every valid display once; zoom and selection only choose a prepared label stage. */
export function buildAuthoredCanvasNodeStyles(view:ViewDefinition,graph:GraphSnapshot,schema:DomainSchema,
  references:NodeReferenceNames,registry?:AuthoredRenderRegistry):AuthoredCanvasNodeStyles|undefined{
  const inspection=inspectAuthoredStyles(view);
  if(inspection.status!=='authored'||!inspection.config.node)return;
  const node=inspection.config.node;
  if(!hasStyle(node.defaults)&&!(node.layers??[]).some(item=>hasStyle(item.style))&&
    !(node.rules??[]).some(item=>hasStyle(item.style))&&!(node.displays??[]).some(item=>hasStyle(item.style)))return;
  const prepared=registry?.styles??prepareAuthoredStyles(view,graph,{schema});
  if(prepared.status!=='ready')return;
  let projection=registry?.projection;
  if(!projection){
    const full=projectAuthoredView(view,graph,{includeCollapsedTopics:true,includeHiddenLayers:true});
    if(full.status!=='authored')return;
    projection=full.projection;
  }
  const {fieldRoles}=resolvePresentation(schema,view);
  const styles=new Map<string,AuthoredCanvasNodeStyle>();
  for(const item of projection.nodes){
    if(!('nodeDisplayId' in item))continue;
    const overview=prepared.resolveNode({nodeDisplayId:item.nodeDisplayId,stage:'overview'});
    const detail=prepared.resolveNode({nodeDisplayId:item.nodeDisplayId,stage:'detail'});
    const selected=prepared.resolveNode({nodeDisplayId:item.nodeDisplayId,stage:'selected'});
    if(overview.status!=='resolved'||detail.status!=='resolved'||selected.status!=='resolved')continue;
    styles.set(item.renderId,{fieldRoles,shape:overview.style.shape,fill:overview.style.fill,stroke:overview.style.stroke,
      stages:{overview:readableNodeResolution(overview,graph,schema,references),
        detail:readableNodeResolution(detail,graph,schema,references),selected:readableNodeResolution(selected,graph,schema,references)}});
  }
  return {styles,issues:prepared.issues.length};
}

/** Render references by name while retaining the original field values in the workspace. */
export function readableNodeResolution(resolution:ResolvedNodeStyle,graph:GraphSnapshot,schema:DomainSchema,
  references:NodeReferenceNames):ResolvedNodeStyle{
  const label=resolution.label,record=graph.records.get(resolution.entityId);
  if(!label?.fields.length||!record)return resolution;
  const type=schema.recordTypes.find(item=>item.id===record.typeId);
  const fields=label.fields.map(field=>{
    if(field.fallbackUsed)return field;
    const dataType=type?.fields.find(item=>item.id===field.fieldId)?.dataType;
    const raw=record.fields[field.fieldId];
    const value=dataType==='source-reference-list'&&Array.isArray(raw)?raw.map(id=>typeof id==='string'?references.sourceName(id):String(id)).join('、'):
      dataType==='record-reference'?references.recordName(field.value):
      dataType==='source-reference'?references.sourceName(field.value):field.value;
    return value===field.value?field:{...field,value};
  });
  const separator=resolution.style.labels?.[label.sourceStage]?.separator??' · ';
  return {...resolution,label:{...label,fields,text:fields.map(field=>field.value).join(separator)}};
}

export function authoredNodeLabelStage(zoom:number,renderId:string,selectedRenderId?:string|null,detailAt=1.35):AuthoredLabelStage{
  return selectedRenderId===renderId?'selected':zoom>=detailAt?'detail':'overview';
}

/** Keep the record name visible even when the configured stage contains only disambiguating fields. */
export function authoredNodeLabel(style:AuthoredCanvasNodeStyle,stage:AuthoredLabelStage,name:string,layerName?:string):string{
  const resolution=style.stages[stage],label=resolution.label;
  const containsName=label?.text===name||label?.fields.some(field=>field.value===name);
  const prependName=stage!=='selected'&&name&&!containsName;
  let value=label?.text;
  // Keep the original stage and field values in the style editor. A chapter
  // number can equal the date, so only collapse the actual date field.
  const roles=style.fieldRoles??DEFAULT_FIELD_ROLES;
  if(label&&roles.label!==roles.date&&(prependName||label.fields.some(field=>
      field.fieldId===roles.label&&!field.fallbackUsed&&field.value===name))){
    const fields=label.fields.filter(field=>field.fieldId!==roles.date||field.fallbackUsed||!titleContainsDate(name,field.value));
    if(fields.length!==label.fields.length)
      value=fields.map(field=>field.value).join(resolution.style.labels?.[label.sourceStage]?.separator??' · ');
  }
  const content=value?(prependName?`${name} · ${value}`:value):name;
  return [content,layerName].filter(Boolean).join(' · ');
}
