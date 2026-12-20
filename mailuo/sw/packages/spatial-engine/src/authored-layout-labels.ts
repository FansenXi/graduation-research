import {visibleSemantics} from '../../core-model/src/relation-semantics.js';
import type {AuthoredDisplayConfig,AuthoredGraphProjection,DomainSchema,GraphSnapshot,RelationSemantic,ViewDefinition} from '../../core-model/src/index.js';
import {prepareAuthoredStyles,resolveDateNumber,resolveRecordLabel,resolveTypeLabelWithLegacy,type PreparedAuthoredStyles,type PresentationConfig} from '../../presentation-engine/src/index.js';
import {roleLabel} from '../../presentation-engine/src/role-label.js';
import type {AuthoredDisplayGraph} from '../../view-engine/src/index.js';
import {inspectAuthoredDisplay} from '../../view-engine/src/index.js';

export interface LayoutLabel {text:string;width:number;height:number;scope?:'relation'|'branch';}
export interface LayoutMetrics {
  nodes:ReadonlyMap<string,Pick<LayoutLabel,'width'|'height'>>;
  edges:ReadonlyMap<string,Pick<LayoutLabel,'width'|'height'|'scope'>>;
}
export interface LayoutLabels extends LayoutMetrics {nodes:Map<string,LayoutLabel>;edges:Map<string,LayoutLabel>;}

// Existing callers can supply a custom resolver with only the original full
// resolution methods. Built-in resolvers avoid copying unused properties.
function nodeLayoutLabel(styles:PreparedAuthoredStyles,nodeDisplayId:string){
  if(styles.status!=='ready')return;
  const target={nodeDisplayId,stage:'overview' as const};
  if(styles.layoutNodeLabel)return styles.layoutNodeLabel(target);
  const resolved=styles.resolveNode(target);
  if(resolved.status!=='resolved'||!resolved.label)return;
  return {fields:resolved.label.fields,separator:resolved.style.labels?.[resolved.label.sourceStage]?.separator??' · '};
}
function edgeLayoutLabel(styles:PreparedAuthoredStyles,displayId:string,branchId:string){
  if(styles.status!=='ready')return;
  const target={displayId,branchId};
  if(styles.layoutEdgeLabel)return styles.layoutEdgeLabel(target);
  const resolved=styles.resolveEdge(target);
  if(resolved.status!=='resolved')return;
  return {name:resolved.style.name,roleLabels:resolved.style.roleLabels};
}

/** Deterministic reference widths. The renderer separately measures actual fonts. */
function width(text:string,font:number,max:number,padding:number):number{
  const value=[...text].reduce((sum,char)=>sum+(/\s/u.test(char)?.33:/[\u2e80-\u9fff\uf900-\ufaff\uff01-\uff60]/u.test(char)?1:.62)*font,0);
  return Math.min(max,Math.max(12,value))+padding;
}

export function authoredLayoutLabels(view:ViewDefinition,graph:AuthoredGraphProjection,snapshot:AuthoredDisplayGraph,
  presentation:PresentationConfig,schema?:DomainSchema):LayoutLabels{
  const inspection=inspectAuthoredDisplay(view),layers=inspection.status==='authored'?inspection.config.layers:[];
  return resolveAuthoredLayoutLabels(layers,graph,snapshot,presentation,prepareAuthoredStyles(view,snapshot,{schema}),schema);
}

/** Measurements are mutable per layout. Keep them separate from style and projection caches. */
export function resolveAuthoredLayoutLabels(layers:AuthoredDisplayConfig['layers'],graph:AuthoredGraphProjection,
  snapshot:AuthoredDisplayGraph,presentation:PresentationConfig,styles:PreparedAuthoredStyles,schema?:DomainSchema):LayoutLabels{
  const nodes=new Map<string,LayoutLabel>(),edges=new Map<string,LayoutLabel>();
  const counts=new Map<string,number>();for(const node of graph.nodes)if(node.kind==='record')counts.set(node.entityId,(counts.get(node.entityId)??0)+1);
  const sources=(snapshot as Partial<GraphSnapshot>).sources;
  for(const node of graph.nodes){
    if(node.kind!=='record')continue;
    const record=snapshot.records.get(node.entityId),custom=nodeLayoutLabel(styles,node.nodeDisplayId);
    const raw=resolveRecordLabel(record,presentation),title=typeof record?.fields.title==='string'?record.fields.title.trim():'';
    const name=raw&&raw!==node.entityId?raw:title||'未命名记录';
    const type=schema?.recordTypes.find(item=>item.id===record?.typeId);
    const values=custom?.fields.map(field=>{
      if(field.fallbackUsed||!record)return field.value;
      const dataType=type?.fields.find(item=>item.id===field.fieldId)?.dataType,raw=Object.hasOwn(record.fields,field.fieldId)?record.fields[field.fieldId]:undefined;
      if(dataType==='record-reference'&&typeof raw==='string')return resolveRecordLabel(snapshot.records.get(raw),presentation)||'找不到原记录';
      if(dataType==='source-reference'&&typeof raw==='string')return sources?.get(raw)?.title??'找不到原来源';
      if(dataType==='source-reference-list'&&Array.isArray(raw))return raw.map(id=>typeof id==='string'?sources?.get(id)?.title??'找不到原来源':String(id)).join('、');
      return field.value;
    })??[];
    const customText=custom?values.join(custom.separator):'';
    const content=customText?(customText===name||values.includes(name)?customText:`${name} · ${customText}`):name;
    const layerName=(counts.get(node.entityId)??0)>1?layers.find(layer=>layer.id===node.layerId)?.name:undefined;
    const text=[content,layerName].filter(Boolean).join(' · ');
    // Reserve the selected title and its secondary line using deterministic
    // reference metrics; actual fonts are measured again by the renderer.
    const date=resolveDateNumber(record,presentation),typeLabel=resolveTypeLabelWithLegacy(record,presentation);
    const secondary=[counts.get(node.entityId)!>1?undefined:layers.find(layer=>layer.id===node.layerId)?.name,date===undefined?undefined:String(date),typeLabel].filter(Boolean).join(' · ');
    nodes.set(node.renderId,{text,width:Math.max(width(text,13,180,7),secondary?width(secondary,11,180,7):0),height:13*1.25+(secondary?12:0)});
  }
  const displayItems=new Map<string,RelationSemantic[]>();
  for(const edge of graph.edges){
    const style=edgeLayoutLabel(styles,edge.displayId,edge.branchId)??{name:undefined,roleLabels:false};
    const relation=snapshot.relations.get(edge.relationId);

    const semantic=edge.semanticId?relation?.mailuoSemantics?.items.find(item=>item.id===edge.semanticId):undefined;
    const type=schema?.relationTypes.find(item=>item.id===(semantic?.relationTypeId??relation?.typeId));
    let items=relation?.mailuoSemantics?.items;
    if(items&&edge.visibleSemanticIds){
      items=displayItems.get(edge.displayId)??visibleSemantics(items,edge.visibleSemanticIds);
      displayItems.set(edge.displayId,items);
    }
    const participants=semantic&&Object.values(semantic.roles).flat();
    const title=semantic&&type&&!type.id.startsWith('relation.default.')&&participants?.length===2&&new Set(participants).size===2&&!style.name&&!style.roleLabels?type.label:undefined;
    const text=items&&items.length>1?`${schema?.relationTypes.find(t=>t.id===items[0]?.relationTypeId)?.label??items[0]?.relationTypeId} · ${items.length} 条判断`:
      title||[style.name,style.roleLabels?roleLabel(edge.role,type?.roles[edge.role]?.label):undefined].filter(Boolean).join(' · ');
    if(text)edges.set(edge.renderId,{text,width:width(text,11,180,6),height:16,scope:title||items&&items.length>1||style.name&&!style.roleLabels?'relation':'branch'});
  }
  return {nodes,edges};
}
