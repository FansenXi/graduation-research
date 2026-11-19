import type {AuthoredStylesConfig,ViewDefinition} from '../../core-model/src/index.js';
import {diagnoseAuthoredDisplay,inspectAuthoredDisplay,type AuthoredDisplayGraph} from './authored-display.js';

export const AUTHORED_STYLES_KEY='authoredStyles';
export const AUTHORED_STYLES_FORMAT='mailuo-authored-styles';
export type AuthoredStylesInspection=
  |{status:'absent'}|{status:'occupied';value:unknown}|{status:'authored';config:AuthoredStylesConfig};
export interface AuthoredStyleTarget {
  scope:'edge-layer'|'edge-rule'|'edge-display'|'edge-branch'|'node-layer'|'node-rule'|'node-display';
  layerId?:string;ruleId?:string;displayId?:string;branchId?:string;nodeDisplayId?:string;
}
export interface AuthoredStyleIssue extends AuthoredStyleTarget {
  reason:'layer-missing'|'display-missing'|'branch-missing'|'node-display-missing'|'target-invalid'|'requires-reattachment';cause?:string;
}
export const authoredStyleTargetKey=(target:AuthoredStyleTarget)=>JSON.stringify([target.scope,target.layerId??null,target.ruleId??null,
  target.displayId??null,target.branchId??null,target.nodeDisplayId??null]);

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
export const isAuthoredStylesMarker=(value:unknown):value is Record<string,unknown>=>
  object(value)&&value.format===AUTHORED_STYLES_FORMAT&&value.version===1;
function obj(value:unknown,label:string):Record<string,unknown>{if(!object(value))throw Error(`${label} must be an object`);return value;}
function arr(value:unknown,label:string):unknown[]{if(!Array.isArray(value))throw Error(`${label} must be an array`);return value;}
function id(value:unknown,label:string):asserts value is string{if(typeof value!=='string'||!value.trim())throw Error(`${label} must be a non-empty string`);}
function str(value:unknown,label:string):void{if(typeof value!=='string')throw Error(`${label} must be a string`);}
function finite(value:unknown,label:string):asserts value is number{
  if(typeof value!=='number'||!Number.isFinite(value))throw Error(`${label} must be a finite number`);
}
function unit(value:unknown,label:string):void{finite(value,label);if(value<0||value>1)throw Error(`${label} must be between 0 and 1`);}
function positive(value:unknown,label:string):void{finite(value,label);if(value<=0)throw Error(`${label} must be positive`);}
function color(value:unknown,label:string):void{if(typeof value!=='string'||!/^#[0-9a-fA-F]{6}$/.test(value))throw Error(`${label} must be #RRGGBB`);}
function unique(seen:Set<string>,value:string,label:string):void{if(seen.has(value))throw Error(`duplicate ${label} ${value}`);seen.add(value);}

function validateWidth(value:unknown,label:string):void{
  if(typeof value==='number'){positive(value,label);return;}
  const map=obj(value,label);id(map.fieldId,`${label}.fieldId`);
  const domain=arr(map.domain,`${label}.domain`),range=arr(map.rangePx,`${label}.rangePx`);
  if(domain.length!==2||range.length!==2)throw Error(`${label} domain and rangePx must contain two numbers`);
  finite(domain[0],`${label}.domain[0]`);finite(domain[1],`${label}.domain[1]`);
  if(domain[0]>=domain[1]||!Number.isFinite(domain[1]-domain[0]))throw Error(`${label}.domain must increase with a finite span`);
  positive(range[0],`${label}.rangePx[0]`);positive(range[1],`${label}.rangePx[1]`);positive(map.fallback,`${label}.fallback`);
}
function validateEdgeStyle(raw:unknown,label:string):void{
  const value=obj(raw,label);
  if(value.line!==undefined&&(typeof value.line!=='string'||!['solid','dashed','dotted'].includes(value.line)))throw Error(`${label}.line is invalid`);
  if(value.widthPx!==undefined)validateWidth(value.widthPx,`${label}.widthPx`);
  if(value.color!==undefined)color(value.color,`${label}.color`);
  if(value.lightness!==undefined)unit(value.lightness,`${label}.lightness`);
  if(value.opacity!==undefined)unit(value.opacity,`${label}.opacity`);
  if(value.name!==undefined)str(value.name,`${label}.name`);
  if(value.roleLabels!==undefined&&typeof value.roleLabels!=='boolean')throw Error(`${label}.roleLabels must be a boolean`);
  if(value.direction!==undefined&&value.direction!=='none'){
    const direction=obj(value.direction,`${label}.direction`);
    id(direction.fromRole,`${label}.direction.fromRole`);id(direction.toRole,`${label}.direction.toRole`);
    if(direction.fromRole===direction.toRole)throw Error(`${label}.direction roles must differ`);
  }
}
function validateLabel(raw:unknown,label:string):void{
  const spec=obj(raw,label);
  arr(spec.fields,`${label}.fields`).forEach((entry,index)=>{
    const field=obj(entry,`${label}.fields[${index}]`);id(field.fieldId,`${label}.fields[${index}].fieldId`);
    if(field.fallback!==undefined)str(field.fallback,`${label}.fields[${index}].fallback`);
  });
  if(spec.separator!==undefined)str(spec.separator,`${label}.separator`);
  if(spec.fallback!==undefined)str(spec.fallback,`${label}.fallback`);
}
function validateNodeStyle(raw:unknown,label:string):void{
  const value=obj(raw,label);
  if(value.shape!==undefined&&(typeof value.shape!=='string'||!['circle','square','diamond','triangle'].includes(value.shape)))throw Error(`${label}.shape is invalid`);
  if(value.fill!==undefined)color(value.fill,`${label}.fill`);
  if(value.stroke!==undefined)color(value.stroke,`${label}.stroke`);
  if(value.labels!==undefined){
    const labels=obj(value.labels,`${label}.labels`);
    for(const stage of ['overview','detail','selected'])if(labels[stage]!==undefined)validateLabel(labels[stage],`${label}.labels.${stage}`);
  }
}
function validateMatch(raw:unknown,label:string):void{
  const match=obj(raw,label);
  if(match.layerId!==undefined)id(match.layerId,`${label}.layerId`);
  if(match.typeId!==undefined)id(match.typeId,`${label}.typeId`);
  if(match.field!==undefined){
    const field=obj(match.field,`${label}.field`);id(field.fieldId,`${label}.field.fieldId`);
    if(!Object.hasOwn(field,'equals'))throw Error(`${label}.field.equals is required`);
    const value=field.equals;
    if(value!==null&&typeof value!=='string'&&typeof value!=='boolean'&&typeof value!=='number')throw Error(`${label}.field.equals must be a scalar or null`);
    if(typeof value==='number'&&!Number.isFinite(value))throw Error(`${label}.field.equals must be finite`);
  }
}
function validateScope(raw:unknown,label:string,kind:'edge'|'node'):void{
  const value=obj(raw,label),validate=kind==='edge'?validateEdgeStyle:validateNodeStyle;
  if(value.defaults!==undefined)validate(value.defaults,`${label}.defaults`);
  const layerIds=new Set<string>();
  if(value.layers!==undefined)arr(value.layers,`${label}.layers`).forEach((entry,index)=>{
    const at=`${label}.layers[${index}]`,layer=obj(entry,at);id(layer.layerId,`${at}.layerId`);
    unique(layerIds,layer.layerId,`${kind} layer`);validate(layer.style,`${at}.style`);
  });
  const ruleIds=new Set<string>();
  if(value.rules!==undefined)arr(value.rules,`${label}.rules`).forEach((entry,index)=>{
    const at=`${label}.rules[${index}]`,rule=obj(entry,at);id(rule.id,`${at}.id`);unique(ruleIds,rule.id,`${kind} rule`);
    if(typeof rule.priority!=='number'||!Number.isSafeInteger(rule.priority))throw Error(`${at}.priority must be a safe integer`);
    validateMatch(rule.match,`${at}.match`);validate(rule.style,`${at}.style`);
  });
  const displayIds=new Set<string>();
  if(value.displays!==undefined)arr(value.displays,`${label}.displays`).forEach((entry,index)=>{
    const at=`${label}.displays[${index}]`,display=obj(entry,at);
    if(kind==='node'){
      id(display.nodeDisplayId,`${at}.nodeDisplayId`);unique(displayIds,display.nodeDisplayId,'node display style');
      validate(display.style,`${at}.style`);return;
    }
    id(display.displayId,`${at}.displayId`);unique(displayIds,display.displayId,'edge display style');
    if(display.style!==undefined)validate(display.style,`${at}.style`);
    const branchIds=new Set<string>();
    if(display.branches!==undefined)arr(display.branches,`${at}.branches`).forEach((item,branchIndex)=>{
      const branchAt=`${at}.branches[${branchIndex}]`,branch=obj(item,branchAt);id(branch.branchId,`${branchAt}.branchId`);
      unique(branchIds,branch.branchId,`branch style in ${display.displayId}`);validate(branch.style,`${branchAt}.style`);
    });
  });
}

/** Exact marker enables validation; unknown values and unknown extension fields remain intact. */
export function parseAuthoredStyles(value:unknown):AuthoredStylesConfig|undefined{
  if(!isAuthoredStylesMarker(value))return;
  if(value.edge!==undefined)validateScope(value.edge,'authoredStyles.edge','edge');
  if(value.node!==undefined)validateScope(value.node,'authoredStyles.node','node');
  return structuredClone(value) as unknown as AuthoredStylesConfig;
}
export function inspectAuthoredStyles(view:ViewDefinition):AuthoredStylesInspection{
  if(!Object.hasOwn(view,AUTHORED_STYLES_KEY))return {status:'absent'};
  const value=view[AUTHORED_STYLES_KEY],config=parseAuthoredStyles(value);
  return config?{status:'authored',config}:{status:'occupied',value:structuredClone(value)};
}

/** Report stale targets, retaining the original overrides for later deletion or explicit reattachment. */
export function diagnoseAuthoredStyleTargets(view:ViewDefinition,styles:AuthoredStylesConfig,
  graph?:AuthoredDisplayGraph):AuthoredStyleIssue[]{
  const inspected=inspectAuthoredDisplay(view),authored=inspected.status==='authored'?inspected.config:undefined;
  const layers=new Set(authored?.layers.map(layer=>layer.id)??[]);
  const displays=new Map(authored?.relationDisplays.map(display=>[display.id,display])??[]);
  const nodes=new Map(authored?.nodeDisplays.map(node=>[node.id,node])??[]);
  const targetIssues=authored?diagnoseAuthoredDisplay(authored,graph):[];
  const issues:AuthoredStyleIssue[]=[];
  for(const kind of ['edge','node'] as const){
    const scope=styles[kind];
    for(const layer of scope?.layers??[])if(!layers.has(layer.layerId))
      issues.push({scope:kind==='edge'?'edge-layer':'node-layer',reason:'layer-missing',layerId:layer.layerId});
    for(const rule of scope?.rules??[])if(rule.match.layerId&&!layers.has(rule.match.layerId))
      issues.push({scope:kind==='edge'?'edge-rule':'node-rule',reason:'layer-missing',layerId:rule.match.layerId,ruleId:rule.id});
  }
  for(const entry of styles.edge?.displays??[]){
    const display=displays.get(entry.displayId);
    if(!display)issues.push({scope:'edge-display',reason:'display-missing',displayId:entry.displayId});
    else for(const issue of targetIssues.filter(item=>item.kind==='relation-display'&&item.displayId===entry.displayId))
      issues.push({scope:'edge-display',reason:'target-invalid',displayId:entry.displayId,cause:issue.reason});
    for(const branch of entry.branches??[]){
      const ref={scope:'edge-branch' as const,displayId:entry.displayId,branchId:branch.branchId};
      if(!display){issues.push({...ref,reason:'display-missing'});continue;}
      if(!display.branches.some(item=>item.id===branch.branchId)){issues.push({...ref,reason:'branch-missing'});continue;}
      for(const issue of targetIssues.filter(item=>item.kind==='branch'&&item.displayId===entry.displayId&&item.branchId===branch.branchId))
        issues.push({...ref,reason:'target-invalid',cause:issue.reason});
      for(const issue of targetIssues.filter(item=>item.kind==='relation-display'&&item.displayId===entry.displayId))
        issues.push({...ref,reason:'target-invalid',cause:issue.reason});
    }
  }
  for(const entry of styles.node?.displays??[]){
    if(!nodes.has(entry.nodeDisplayId))issues.push({scope:'node-display',reason:'node-display-missing',nodeDisplayId:entry.nodeDisplayId});
    else for(const issue of targetIssues.filter(item=>item.kind==='node-display'&&item.nodeDisplayId===entry.nodeDisplayId))
      issues.push({scope:'node-display',reason:'target-invalid',nodeDisplayId:entry.nodeDisplayId,cause:issue.reason});
  }
  const seen=new Set<string>();
  return issues.filter(issue=>{const key=issueKey(issue);if(seen.has(key))return false;seen.add(key);return true;});
}
const issueKey=(issue:AuthoredStyleIssue)=>JSON.stringify([issue.scope,issue.reason,issue.layerId??null,issue.ruleId??null,
  issue.displayId??null,issue.branchId??null,issue.nodeDisplayId??null,issue.cause??null]);
export function introducedAuthoredStyleIssues(view:ViewDefinition,previous:AuthoredStylesConfig|undefined,
  next:AuthoredStylesConfig,graph?:AuthoredDisplayGraph):AuthoredStyleIssue[]{
  const prior=new Set(previous?diagnoseAuthoredStyleTargets(view,previous,graph).map(issueKey):[]);
  return diagnoseAuthoredStyleTargets(view,next,graph).filter(issue=>!prior.has(issueKey(issue)));
}
