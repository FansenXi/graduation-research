import type {AuthoredEdgeStyle,AuthoredStyleRule,AuthoredStylesConfig,GraphSnapshot,RelationEntity,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {prepareAuthoredStyles,type EdgeStyleProperty,type EdgeStyleResolution} from '../../../packages/presentation-engine/src/index.js';
import {inspectAuthoredDisplay,inspectAuthoredStyles,type AuthoredStyleEditTarget} from '../../../packages/view-engine/src/index.js';

export type EdgePanelTarget={displayId:string;branchId?:string};
export type EdgePanelScope='view'|'layer'|'rule'|'display'|'branch';
export type ResolvedEdge=Extract<EdgeStyleResolution,{status:'resolved'}>;
export type EdgeRule=AuthoredStyleRule<AuthoredEdgeStyle>;
export const EDGE_PANEL_PROPERTIES:readonly EdgeStyleProperty[]=['widthPx','line','color','lightness','opacity','name','direction','roleLabels'];

/** Rule ordering and matching mirror the presentation resolver; IDs remain internal. */
export function matchingEdgeRules(rules:readonly EdgeRule[],layerId:string,relation:RelationEntity):EdgeRule[]{
  return rules.map((rule,index)=>({rule,index})).sort((a,b)=>a.rule.priority-b.rule.priority||a.index-b.index)
    .map(item=>item.rule).filter(rule=>{
      const match=rule.match;
      return (match.layerId===undefined||match.layerId===layerId)&&(match.typeId===undefined||match.typeId===relation.typeId)&&
        (!match.field||(Object.hasOwn(relation.fields,match.field.fieldId)&&relation.fields[match.field.fieldId]===match.field.equals));
    });
}

export function panelTarget(scope:EdgePanelScope,displayId:string,layerId:string,branchId?:string,ruleId?:string):AuthoredStyleEditTarget|undefined{
  if(scope==='view')return {scope};
  if(scope==='layer')return {scope,layerId};
  if(scope==='display')return {scope,displayId};
  if(scope==='branch')return branchId?{scope,displayId,branchId}:undefined;
  return ruleId?{scope,ruleId}:undefined;
}

function styleAt(config:AuthoredStylesConfig,target:AuthoredStyleEditTarget):AuthoredEdgeStyle|undefined{
  const edge=config.edge;
  if(target.scope==='view')return edge?.defaults;
  if(target.scope==='layer')return edge?.layers?.find(item=>item.layerId===target.layerId)?.style;
  if(target.scope==='rule')return edge?.rules?.find(item=>item.id===target.ruleId)?.style;
  const display=edge?.displays?.find(item=>item.displayId===target.displayId);
  if(target.scope==='display')return display?.style;
  return target.scope==='branch'?display?.branches?.find(item=>item.branchId===target.branchId)?.style:undefined;
}

/** Remove this scope and higher scopes from a copy to reveal what this scope inherits. */
function lowerPriorityView(view:ViewDefinition,target:AuthoredStyleEditTarget):ViewDefinition{
  const copy=structuredClone(view),inspection=inspectAuthoredStyles(copy);
  if(inspection.status!=='authored')return copy;
  const config=inspection.config,edge=config.edge,drop=(style:AuthoredEdgeStyle|undefined)=>{
    if(!style)return;
    for(const property of EDGE_PANEL_PROPERTIES)delete style[property];
  };
  const scope=target.scope;
  if(scope==='view')drop(edge?.defaults);
  if(scope==='view'||scope==='layer'){
    for(const layer of edge?.layers??[])if(scope==='view'||layer.layerId===target.layerId)drop(layer.style);
  }
  if(scope==='view'||scope==='layer'||scope==='rule'){
    const ordered=(edge?.rules??[]).map((rule,index)=>({rule,index}))
      .sort((a,b)=>a.rule.priority-b.rule.priority||a.index-b.index);
    const selected=scope==='rule'?ordered.findIndex(item=>item.rule.id===target.ruleId):-1;
    for(let index=0;index<ordered.length;index++)if(scope!=='rule'||index>=selected)drop(ordered[index]!.rule.style);
  }
  if(scope==='view'||scope==='layer'||scope==='rule'||scope==='display'){
    for(const display of edge?.displays??[])if(scope!=='display'||display.displayId===target.displayId){
      drop(display.style);
      for(const branch of display.branches??[])drop(branch.style);
    }
  }else if(scope==='branch'){
    drop(edge?.displays?.find(item=>item.displayId===target.displayId)?.branches?.find(item=>item.branchId===target.branchId)?.style);
  }
  copy.authoredStyles=config;
  return copy;
}

export type EdgePanelModel=
  |{status:'unavailable';reason:'no-display'|'no-branch'|'no-relation'|'occupied'|'invalid'}
  |{status:'ready';display:NonNullable<ReturnType<typeof displayFor>>;relation:RelationEntity;
    layerName:string;rules:EdgeRule[];target:AuthoredStyleEditTarget|undefined;
    override:AuthoredEdgeStyle;effective:ResolvedEdge;inherited?:ResolvedEdge};

function displayFor(view:ViewDefinition,id:string){
  const inspection=inspectAuthoredDisplay(view);
  return inspection.status==='authored'?inspection.config.relationDisplays.find(item=>item.id===id):undefined;
}
/** Use the production resolver for both the actual result and the lower-priority snapshot. */
function buildEdgePanelModelChecked(view:ViewDefinition,graph:GraphSnapshot,selection:EdgePanelTarget,
  scope:EdgePanelScope,ruleId?:string):EdgePanelModel{
  const displayInspection=inspectAuthoredDisplay(view),display=displayFor(view,selection.displayId);
  if(!display||displayInspection.status!=='authored')return {status:'unavailable',reason:'no-display'};
  if(selection.branchId&&!display.branches.some(item=>item.id===selection.branchId))return {status:'unavailable',reason:'no-branch'};
  const relation=graph.relations.get(display.relationId);
  if(!relation)return {status:'unavailable',reason:'no-relation'};
  const inspection=inspectAuthoredStyles(view);
  if(inspection.status==='occupied')return {status:'unavailable',reason:'occupied'};
  const config=inspection.status==='authored'?inspection.config:{format:'mailuo-authored-styles' as const,version:1 as const};
  const preparedView=inspection.status==='absent'?{...view,authoredStyles:config}:view;
  const prepared=prepareAuthoredStyles(preparedView,graph);
  if(prepared.status!=='ready')return {status:'unavailable',reason:'invalid'};
  const effective=prepared.resolveEdge(selection);
  if(effective.status!=='resolved')return {status:'unavailable',reason:'invalid'};
  const rules=matchingEdgeRules(config.edge?.rules??[],display.layerId,relation);
  const target=panelTarget(scope,display.id,display.layerId,selection.branchId,ruleId);
  let inherited:ResolvedEdge|undefined;
  if(target){
    const lower=prepareAuthoredStyles(lowerPriorityView(preparedView,target),graph);
    const result=lower.status==='ready'?lower.resolveEdge(selection):undefined;
    if(result?.status==='resolved')inherited=result;
  }
  return {status:'ready',display,relation,layerName:displayInspection.config.layers.find(item=>item.id===display.layerId)?.name??'未命名图层',
    rules,target,override:target?styleAt(config,target)??{}:{},effective,inherited};
}

export function buildEdgePanelModel(view:ViewDefinition,graph:GraphSnapshot,selection:EdgePanelTarget,
  scope:EdgePanelScope,ruleId?:string):EdgePanelModel{
  try{return buildEdgePanelModelChecked(view,graph,selection,scope,ruleId);}
  catch{return {status:'unavailable',reason:'invalid'};}
}
