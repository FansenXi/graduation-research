import type {AuthoredLabelStage,AuthoredNodeStyle,DomainSchema,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {projectAuthoredView} from '../../../packages/projection-engine/src/index.js';
import {DEFAULT_FIELD_ROLES,hasAuthoredNodePaint,prepareAuthoredStyles,resolvePresentation,
  type AuthoredNodePaintStage,type FieldRoles,type NodeStyleResolution} from '../../../packages/presentation-engine/src/index.js';
import type {AuthoredRenderRegistry} from '../../../packages/spatial-engine/src/index.js';
import {inspectAuthoredStyles} from '../../../packages/view-engine/src/index.js';
import {withLayerName} from './presentation.js';
import {titleContainsDate} from './title-date.js';

export type ResolvedNodeStyle=Extract<NodeStyleResolution,{status:'resolved'}>;
type CanvasStage=ResolvedNodeStyle|AuthoredNodePaintStage;
export interface AuthoredCanvasNodeStyle<T extends CanvasStage=CanvasStage> {
  shape?:AuthoredNodeStyle['shape'];fill?:string;stroke?:string;
  stages:Record<AuthoredLabelStage,T>;
  fieldRoles?:Pick<FieldRoles,'label'|'date'>;
}
export interface AuthoredCanvasNodeStyles<T extends CanvasStage=ResolvedNodeStyle> {
  styles:ReadonlyMap<string,AuthoredCanvasNodeStyle<T>>;
  issues:number;
}
export interface NodeReferenceNames {recordName:(id:string)=>string;sourceName:(id:string)=>string;}

/** A prepared registry includes hidden displays. Visibility and selection
 * choose a subset later, without materializing inspector data per stage. */
export function resolveAuthoredNodePaint(view:ViewDefinition,graph:GraphSnapshot,schema:DomainSchema,
  references:NodeReferenceNames,registry?:AuthoredRenderRegistry):AuthoredCanvasNodeStyles<CanvasStage>|undefined{
  if(!registry)return buildAuthoredCanvasNodeStyles(view,graph,schema,references);
  const {projection,styles}=registry;
  if(styles.status!=='ready'||styles.hasNodePaint===false)return;
  if(!styles.nodePaint||styles.hasNodePaint===undefined)
    return buildAuthoredCanvasNodeStyles(view,graph,schema,references,registry);
  return collectStages(view,graph,schema,references,projection,styles.issues.length,styles.nodePaint);
}

/** Resolve every valid display once; zoom and selection only choose a prepared label stage. */
export function buildAuthoredCanvasNodeStyles(view:ViewDefinition,graph:GraphSnapshot,schema:DomainSchema,
  references:NodeReferenceNames,registry?:AuthoredRenderRegistry):AuthoredCanvasNodeStyles|undefined{
  const inspection=inspectAuthoredStyles(view);
  if(inspection.status!=='authored'||!hasAuthoredNodePaint(inspection.config.node))return;
  const prepared=registry?.styles??prepareAuthoredStyles(view,graph,{schema});
  if(prepared.status!=='ready')return;
  let projection=registry?.projection;
  if(!projection){
    const full=projectAuthoredView(view,graph,{includeCollapsedTopics:true,includeHiddenLayers:true});
    if(full.status!=='authored')return;
    projection=full.projection;
  }
  return collectStages(view,graph,schema,references,projection,prepared.issues.length,target=>{
    const result=prepared.resolveNode(target);
    return result.status==='resolved'?result:undefined;
  });
}

function collectStages<T extends CanvasStage>(view:ViewDefinition,graph:GraphSnapshot,schema:DomainSchema,
  references:NodeReferenceNames,projection:AuthoredRenderRegistry['projection'],issues:number,
  resolve:(target:{nodeDisplayId:string;stage:AuthoredLabelStage})=>T|undefined):AuthoredCanvasNodeStyles<T>{
  const {fieldRoles}=resolvePresentation(schema,view);
  const styles=new Map<string,AuthoredCanvasNodeStyle<T>>();
  for(const item of projection.nodes){
    if(!('nodeDisplayId' in item))continue;
    const overview=resolve({nodeDisplayId:item.nodeDisplayId,stage:'overview'});
    const detail=resolve({nodeDisplayId:item.nodeDisplayId,stage:'detail'});
    const selected=resolve({nodeDisplayId:item.nodeDisplayId,stage:'selected'});
    if(!overview||!detail||!selected)continue;
    styles.set(item.renderId,{fieldRoles,shape:overview.style.shape,fill:overview.style.fill,stroke:overview.style.stroke,
      stages:{overview:readableNodeResolution(overview,graph,schema,references),
        detail:readableNodeResolution(detail,graph,schema,references),selected:readableNodeResolution(selected,graph,schema,references)}});
  }
  return {styles,issues};
}

function separatorOf(stage:CanvasStage):string{
  if('separator' in stage)return stage.separator;
  return (stage.label&&stage.style.labels?.[stage.label.sourceStage]?.separator)??' · ';
}

/** Render references by name while retaining the original field values in the workspace. */
export function readableNodeResolution<T extends CanvasStage>(resolution:T,graph:GraphSnapshot,schema:DomainSchema,
  references:NodeReferenceNames):T{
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
  return {...resolution,label:{...label,fields,text:fields.map(field=>field.value).join(separatorOf(resolution))}};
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
      value=fields.map(field=>field.value).join(separatorOf(resolution));
  }
  const content=value?(prependName?`${name} · ${value}`:value):name;
  return withLayerName(content,layerName,name);
}

/** The reading panel prints the date separately. Keep every other configured
 * heading intact in both the search destination and the panel itself. */
export function authoredNodeHeading(style:AuthoredCanvasNodeStyle|undefined,name:string,reading:boolean){
  if(!style)return name;
  const fields=style.stages.selected.label?.fields,roles=style.fieldRoles??DEFAULT_FIELD_ROLES;
  return reading&&fields?.length===2&&fields[0].fieldId===roles.label&&fields[0].value===name&&
    fields[1].fieldId===roles.date&&!fields[1].fallbackUsed?name:authoredNodeLabel(style,'selected',name);
}
