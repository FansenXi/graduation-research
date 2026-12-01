import type {AuthoredLabelStage,AuthoredNodeStyle,AuthoredStyleRule,AuthoredStylesConfig,DomainSchema,GraphSnapshot,RecordEntity,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {inheritedNodeProperty} from '../../../packages/presentation-engine/src/node-style-inheritance.js';
import {prepareAuthoredStyles,type NodeStyleProperty,type NodeStyleResolution} from '../../../packages/presentation-engine/src/index.js';
import {inspectAuthoredDisplay,inspectAuthoredStyles,type AuthoredStyleEditTarget} from '../../../packages/view-engine/src/index.js';

export type NodePanelScope='view'|'layer'|'rule'|'node-display';
export type NodeRule=AuthoredStyleRule<AuthoredNodeStyle>;
export type ResolvedNode=Extract<NodeStyleResolution,{status:'resolved'}>;
export const NODE_PANEL_PROPERTIES:readonly NodeStyleProperty[]=['shape','fill','stroke','labels.overview','labels.detail','labels.selected'];

function targetFor(scope:NodePanelScope,nodeDisplayId:string,layerId:string,ruleId?:string):AuthoredStyleEditTarget|undefined{
  if(scope==='view')return {scope};
  if(scope==='layer')return {scope,layerId};
  if(scope==='node-display')return {scope,nodeDisplayId};
  return ruleId?{scope,ruleId}:undefined;
}
function matchingRules(rules:readonly NodeRule[],layerId:string,record:RecordEntity):NodeRule[]{
  return rules.map((rule,index)=>({rule,index})).sort((a,b)=>a.rule.priority-b.rule.priority||a.index-b.index)
    .map(item=>item.rule).filter(({match})=>(match.layerId===undefined||match.layerId===layerId)&&
      (match.typeId===undefined||match.typeId===record.typeId)&&
      (!match.field||(Object.hasOwn(record.fields,match.field.fieldId)&&record.fields[match.field.fieldId]===match.field.equals)));
}
function styleAt(config:AuthoredStylesConfig,target:AuthoredStyleEditTarget):AuthoredNodeStyle|undefined{
  const node=config.node;
  if(target.scope==='view')return node?.defaults;
  if(target.scope==='layer')return node?.layers?.find(item=>item.layerId===target.layerId)?.style;
  if(target.scope==='rule')return node?.rules?.find(item=>item.id===target.ruleId)?.style;
  return target.scope==='node-display'?node?.displays?.find(item=>item.nodeDisplayId===target.nodeDisplayId)?.style:undefined;
}


export type NodePanelModel=
  |{status:'unavailable';reason:'occupied'|'invalid'}
  |{status:'ready';record:RecordEntity;layerId:string;layerName:string;rules:NodeRule[];
    target?:AuthoredStyleEditTarget;override:AuthoredNodeStyle;effective:Record<AuthoredLabelStage,ResolvedNode>;
    inherited:Partial<Record<NodeStyleProperty,ResolvedNode>>};

function buildChecked(view:ViewDefinition,graph:GraphSnapshot,schema:DomainSchema,nodeDisplayId:string,scope:NodePanelScope,ruleId?:string):NodePanelModel{
  const display=inspectAuthoredDisplay(view),inspection=inspectAuthoredStyles(view);
  if(inspection.status==='occupied')return {status:'unavailable',reason:'occupied'};
  if(display.status!=='authored')return {status:'unavailable',reason:'invalid'};
  const node=display.config.nodeDisplays.find(item=>item.id===nodeDisplayId),record=node&&graph.records.get(node.entityId);
  if(!node||!record)return {status:'unavailable',reason:'invalid'};
  const config=inspection.status==='authored'?inspection.config:{format:'mailuo-authored-styles' as const,version:1 as const};
  const preparedView=inspection.status==='absent'?{...view,authoredStyles:config}:view;
  const resolver=prepareAuthoredStyles(preparedView,graph,{schema});
  if(resolver.status!=='ready')return {status:'unavailable',reason:'invalid'};
  const overview=resolver.resolveNode({nodeDisplayId,stage:'overview'}),detail=resolver.resolveNode({nodeDisplayId,stage:'detail'}),
    selected=resolver.resolveNode({nodeDisplayId,stage:'selected'});
  if(overview.status!=='resolved'||detail.status!=='resolved'||selected.status!=='resolved')return {status:'unavailable',reason:'invalid'};
  const target=targetFor(scope,nodeDisplayId,node.layerId,ruleId),inherited:Partial<Record<NodeStyleProperty,ResolvedNode>>={};
  if(target)for(const property of NODE_PANEL_PROPERTIES){
    const result=inheritedNodeProperty(preparedView,graph,schema,nodeDisplayId,target,property);
    if(result)inherited[property]=result;
  }
  return {status:'ready',record,layerId:node.layerId,layerName:display.config.layers.find(layer=>layer.id===node.layerId)?.name??'未命名图层',
    rules:matchingRules(config.node?.rules??[],node.layerId,record),target,override:target?styleAt(config,target)??{}:{},
    effective:{overview,detail,selected},inherited};
}
export function buildNodePanelModel(view:ViewDefinition,graph:GraphSnapshot,schema:DomainSchema,nodeDisplayId:string,scope:NodePanelScope,ruleId?:string):NodePanelModel{
  try{return buildChecked(view,graph,schema,nodeDisplayId,scope,ruleId);}catch{return {status:'unavailable',reason:'invalid'};}
}
