import type {AuthoredDisplayConfig,AuthoredEdgeDisplayStyle,AuthoredEdgeStyle,AuthoredNodeDisplayStyle,AuthoredStyleLayer,AuthoredStyleMatch,
  AuthoredStyleRule,AuthoredStylesConfig,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,checkAuthoredDisplay,diagnoseAuthoredDisplay,inspectAuthoredDisplay,type AuthoredDisplayGraph} from './authored-display.js';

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

/** Check only the recognized shape. Unknown values stay opaque. */
export function checkAuthoredStyles(value:unknown):value is AuthoredStylesConfig{
  if(!isAuthoredStylesMarker(value))return false;
  if(value.edge!==undefined)validateScope(value.edge,'authoredStyles.edge','edge');
  if(value.node!==undefined)validateScope(value.node,'authoredStyles.node','node');
  return true;
}
/** Exact marker enables validation; unknown values and unknown extension fields remain intact. */
export function parseAuthoredStyles(value:unknown):AuthoredStylesConfig|undefined{
  return checkAuthoredStyles(value)?structuredClone(value):undefined;
}
export function inspectAuthoredStyles(view:ViewDefinition):AuthoredStylesInspection{
  if(!Object.hasOwn(view,AUTHORED_STYLES_KEY))return {status:'absent'};
  const value=view[AUTHORED_STYLES_KEY],config=parseAuthoredStyles(value);
  return config?{status:'authored',config}:{status:'occupied',value:structuredClone(value)};
}

/** Report stale targets, retaining the original overrides for later deletion or explicit reattachment. */
export function diagnoseAuthoredStyleTargets(view:ViewDefinition,styles:AuthoredStylesConfig,
  graph?:AuthoredDisplayGraph):AuthoredStyleIssue[]{
  return indexTargets(checkedDisplay(view),styles,graph,false).issues;
}

function checkedDisplay(view:ViewDefinition){
  if(!Object.hasOwn(view,AUTHORED_DISPLAY_KEY))return;
  const display=view[AUTHORED_DISPLAY_KEY];
  return checkAuthoredDisplay(display)?display:undefined;
}

/** Inspectors receive the whole detached display, including future fields. */
export function inspectAuthoredStyleTargets(view:ViewDefinition,styles:AuthoredStylesConfig,graph?:AuthoredDisplayGraph){
  const inspected=inspectAuthoredDisplay(view);
  return indexTargets(inspected.status==='authored'?inspected.config:undefined,styles,graph,false);
}

/** Capture only validated scalar bindings for deferred style reads. The
 * original configuration is used synchronously for complete diagnostics. */
export function captureAuthoredStyleTargets(view:ViewDefinition,styles:AuthoredStylesConfig,graph:AuthoredDisplayGraph){
  return indexTargets(checkedDisplay(view),styles,graph,true);
}

function indexTargets(authored:AuthoredDisplayConfig|undefined,styles:AuthoredStylesConfig,
  graph:AuthoredDisplayGraph|undefined,bindingsOnly:boolean){
  const layers=new Set(authored?.layers.map(layer=>layer.id)??[]);
  const displays=new Map<string,AuthoredDisplayConfig['relationDisplays'][number]>();
  const nodes=new Map<string,AuthoredDisplayConfig['nodeDisplays'][number]>();
  for(const display of authored?.relationDisplays??[]){
    const {id,relationId,layerId,branches}=display;
    displays.set(id,bindingsOnly?{id,relationId,layerId,
      branches:branches.map(({id,role,participantId,nodeDisplayId,semanticId})=>({id,role,participantId,nodeDisplayId,semanticId}))}:display);
  }
  for(const node of authored?.nodeDisplays??[]){
    const {id,entityId,layerId}=node;
    nodes.set(id,bindingsOnly?{id,entityId,layerId}:node);
  }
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
  const unique=issues.filter(issue=>{const key=issueKey(issue);if(seen.has(key))return false;seen.add(key);return true;});
  return {issues:unique,displays,nodes,targetIssues};
}
const issueKey=(issue:AuthoredStyleIssue)=>JSON.stringify([issue.scope,issue.reason,issue.layerId??null,issue.ruleId??null,
  issue.displayId??null,issue.branchId??null,issue.nodeDisplayId??null,issue.cause??null]);
export function introducedAuthoredStyleIssues(view:ViewDefinition,previous:AuthoredStylesConfig|undefined,
  next:AuthoredStylesConfig,graph?:AuthoredDisplayGraph):AuthoredStyleIssue[]{
  const prior=new Set(previous?diagnoseAuthoredStyleTargets(view,previous,graph).map(issueKey):[]);
  return diagnoseAuthoredStyleTargets(view,next,graph).filter(issue=>!prior.has(issueKey(issue)));
}

export type AuthoredStyleKind='edge'|'node';
export type AuthoredStyleScope='view'|'layer'|'rule'|'display'|'branch'|'node-display';
export interface AuthoredStyleEditTarget {
  scope:AuthoredStyleScope;layerId?:string;ruleId?:string;displayId?:string;branchId?:string;nodeDisplayId?:string;
}
/** One property edit; `clear` removes the value so the next inheritance level applies. */
export interface AuthoredStyleEdit {kind?:AuthoredStyleKind;clear?:boolean;target:AuthoredStyleEditTarget;property:string;value?:unknown;}
export const EDGE_STYLE_PROPERTIES=['line','widthPx','color','lightness','opacity','name','direction','roleLabels'] as const;
export const NODE_STYLE_PROPERTIES=['shape','fill','stroke','labels'] as const;
const LABEL_STAGES=['overview','detail','selected'] as const;

type MutableLayer={layerId:string;style:Record<string,unknown>};
type MutableRule={id:string;style?:Record<string,unknown>};
type MutableBranch={branchId:string;style:Record<string,unknown>};
type MutableEdgeDisplay={displayId:string;style?:Record<string,unknown>;branches?:MutableBranch[]};
type MutableNodeDisplay={nodeDisplayId:string;style:Record<string,unknown>};
type MutableScope={defaults?:Record<string,unknown>;layers?:MutableLayer[];rules?:MutableRule[];displays?:unknown[]};
type MutableStyles={edge?:MutableScope;node?:MutableScope};

const styleTargetId=(value:unknown,label:string):string=>{
  if(typeof value!=='string'||!value.trim())throw Error(`${label} must be a non-empty string`);
  return value;
};
const styleObject=(holder:Record<string,unknown>,key:string):Record<string,unknown>=>{
  const value=holder[key];
  if(!value||typeof value!=='object'||Array.isArray(value))holder[key]={};
  return holder[key] as Record<string,unknown>;
};
const mutableScope=(config:AuthoredStylesConfig,kind:AuthoredStyleKind):MutableScope=>{
  const record=config as unknown as MutableStyles;
  return record[kind]??(record[kind]={});
};
const hasUnknown=(entry:object,known:readonly string[])=>Object.keys(entry).some(key=>!known.includes(key));
const dropEmpty=<T extends {style?:Record<string,unknown>}>(entries:T[]|undefined,matches:(entry:T)=>boolean,identity:string):T[]|undefined=>{
  if(!entries)return entries;
  return entries.filter(entry=>!matches(entry)||Object.keys(entry.style??{}).length>0||hasUnknown(entry,[identity,'style']));
};
function labelOpaquePaths(value:unknown,path:string):string[]{
  if(!object(value))return [];
  const paths=Object.keys(value).filter(key=>!['fields','separator','fallback'].includes(key)).map(key=>`${path}.${key}`);
  if(Array.isArray(value.fields))for(const [index,field] of value.fields.entries())
    if(object(field))for(const key of Object.keys(field))if(!['fieldId','fallback'].includes(key))paths.push(`${path}.fields[${index}].${key}`);
  return paths;
}
function assertLabelRemovable(value:unknown,path:string):void{
  const opaque=labelOpaquePaths(value,path);
  if(opaque.length)throw Error(`cannot clear label with unknown data: ${opaque.join(', ')}`);
}
function setOwn(target:Record<string,unknown>,key:string,value:unknown):void{
  Object.defineProperty(target,key,{value,enumerable:true,writable:true,configurable:true});
}
function retainLabelOpaque(previous:unknown,next:unknown,path:string):unknown{
  if(!object(previous)||!object(next))return structuredClone(next);
  if(JSON.stringify(previous)===JSON.stringify(next))return structuredClone(previous);
  const result:Record<string,unknown>={};
  for(const [key,value] of Object.entries(previous))if(!['fields','separator','fallback'].includes(key))setOwn(result,key,structuredClone(value));
  for(const [key,value] of Object.entries(next))setOwn(result,key,structuredClone(value));
  if(!Array.isArray(previous.fields)||!Array.isArray(next.fields))return result;
  const old=previous.fields,newFields=structuredClone(next.fields);
  for(const [index,item] of old.entries()){
    if(!object(item)||!hasUnknown(item,['fieldId','fallback']))continue;
    const from=old.filter(field=>object(field)&&field.fieldId===item.fieldId);
    const targets=newFields.map((field,i)=>({field,i})).filter(entry=>object(entry.field)&&entry.field.fieldId===item.fieldId);
    if(from.length!==1||targets.length!==1)throw Error(`cannot preserve unknown label field data at ${path}.fields[${index}]`);
    const target=targets[0]!,merged:Record<string,unknown>={};
    for(const [key,value] of Object.entries(item))if(!['fieldId','fallback'].includes(key))setOwn(merged,key,structuredClone(value));
    for(const [key,value] of Object.entries(target.field as Record<string,unknown>))setOwn(merged,key,structuredClone(value));
    newFields[target.i]=merged;
  }
  result.fields=newFields;return result;
}
function retainLabels(previous:unknown,next:unknown):unknown{
  if(!object(previous)||!object(next))return structuredClone(next);
  const result:Record<string,unknown>={};
  for(const [key,value] of Object.entries(previous))if(!(LABEL_STAGES as readonly string[]).includes(key))setOwn(result,key,structuredClone(value));
  for(const stage of LABEL_STAGES){
    if(Object.hasOwn(next,stage))result[stage]=retainLabelOpaque(previous[stage],next[stage],`labels.${stage}`);
    else if(Object.hasOwn(previous,stage))assertLabelRemovable(previous[stage],`labels.${stage}`);
  }
  for(const [key,value] of Object.entries(next))if(!(LABEL_STAGES as readonly string[]).includes(key))setOwn(result,key,structuredClone(value));
  return result;
}
function assertLabelsRemovable(value:unknown):void{
  if(!object(value))return;
  const unknown=Object.keys(value).filter(key=>!(LABEL_STAGES as readonly string[]).includes(key));
  if(unknown.length)throw Error(`cannot clear labels with unknown data: ${unknown.map(key=>`labels.${key}`).join(', ')}`);
  for(const stage of LABEL_STAGES)if(Object.hasOwn(value,stage))assertLabelRemovable(value[stage],`labels.${stage}`);
}
type StyleContainer={style:Record<string,unknown>;cleanup:()=>void};
function styleContainer(config:AuthoredStylesConfig,authored:AuthoredDisplayConfig|undefined,target:AuthoredStyleEditTarget,
  kind:AuthoredStyleKind,create:boolean):StyleContainer|undefined{
  const requireAuthored=()=>{
    if(!authored)throw Error(`style target ${target.scope} requires the authored display configuration`);
    return authored;
  };
  if(target.scope==='view'){
    if(!create&&config[kind]===undefined)return;
    const scope=mutableScope(config,kind);
    if(!scope.defaults){if(!create)return;scope.defaults={};}
    return {style:scope.defaults,cleanup:()=>{}};
  }
  if(target.scope==='node-display'){
    if(kind!=='node')throw Error('node-display style target requires node kind');
    const display=requireAuthored(),id=styleTargetId(target.nodeDisplayId,'target.nodeDisplayId');
    if(!display.nodeDisplays.some(node=>node.id===id))throw Error(`node display ${id} is missing from authoredDisplay`);
    const scope=mutableScope(config,'node'),displays=(scope.displays??[]) as MutableNodeDisplay[];
    let entry=displays.find(item=>item.nodeDisplayId===id);
    if(!entry){
      if(!create)return;
      entry={nodeDisplayId:id,style:{}};scope.displays=[...displays,entry];
    }
    return {style:entry.style,cleanup:()=>{const current=(config as unknown as MutableStyles).node?.displays as MutableNodeDisplay[]|undefined;
      const remaining=dropEmpty(current,item=>item.nodeDisplayId===id,'nodeDisplayId');
      if(current&&remaining&&remaining.length!==current.length)(config as unknown as MutableStyles).node!.displays=remaining;}};
  }
  if(target.scope==='rule'){
    const id=styleTargetId(target.ruleId,'target.ruleId'),rules=((config as unknown as MutableStyles)[kind]?.rules??[]) as MutableRule[];
    const rule=rules.find(item=>item.id===id);
    if(!rule)throw Error(`rule ${id} is missing from authoredStyles`);
    if(!rule.style)rule.style={};
    return {style:rule.style,cleanup:()=>{}};
  }
  const display=requireAuthored();
  if(target.scope==='layer'){
    const id=styleTargetId(target.layerId,'target.layerId');
    if(!display.layers.some(layer=>layer.id===id))throw Error(`layer ${id} is missing from authoredDisplay`);
    const scope=mutableScope(config,kind),layers=(scope.layers??[]) as MutableLayer[];
    let entry=layers.find(item=>item.layerId===id);
    if(!entry){
      if(!create)return;
      entry={layerId:id,style:{}};scope.layers=[...layers,entry];
    }
    return {style:entry.style,cleanup:()=>{const current=(config as unknown as MutableStyles)[kind]?.layers as MutableLayer[]|undefined;
      const remaining=dropEmpty(current,item=>item.layerId===id,'layerId');
      if(current&&remaining&&remaining.length!==current.length)(config as unknown as MutableStyles)[kind]!.layers=remaining;}};
  }
  if(target.scope==='display'){
    if(kind!=='edge')throw Error('display style target requires edge kind');
    const id=styleTargetId(target.displayId,'target.displayId');
    if(!display.relationDisplays.some(item=>item.id===id))throw Error(`relation display ${id} is missing from authoredDisplay`);
    const scope=mutableScope(config,'edge'),displays=(scope.displays??[]) as MutableEdgeDisplay[];
    let entry=displays.find(item=>item.displayId===id);
    if(!entry){
      if(!create)return;
      entry={displayId:id,style:{}};scope.displays=[...displays,entry];
    }
    return {style:styleObject(entry,'style'),cleanup:()=>{
      const current=(config as unknown as MutableStyles).edge?.displays as MutableEdgeDisplay[]|undefined;
      const remaining=current?.filter(item=>item.displayId!==id||Object.keys(item.style??{}).length>0||(item.branches?.length??0)>0||hasUnknown(item,['displayId','style','branches']));
      if(current&&remaining&&remaining.length!==current.length)(config as unknown as MutableStyles).edge!.displays=remaining;}};
  }
  const displayId=styleTargetId(target.displayId,'target.displayId'),branchId=styleTargetId(target.branchId,'target.branchId');
  const relationDisplay=display.relationDisplays.find(item=>item.id===displayId);
  if(!relationDisplay)throw Error(`relation display ${displayId} is missing from authoredDisplay`);
  if(!relationDisplay.branches.some(branch=>branch.id===branchId))throw Error(`branch ${branchId} is missing from display ${displayId}`);
  const scope=mutableScope(config,'edge'),displays=(scope.displays??[]) as MutableEdgeDisplay[];
  let entry=displays.find(item=>item.displayId===displayId);
  if(!entry){
    if(!create)return;
    entry={displayId,style:{},branches:[]};scope.displays=[...displays,entry];
  }
  const branches=(entry.branches??[]) as MutableBranch[];
  let branch=branches.find(item=>item.branchId===branchId);
  if(!branch){
    if(!create)return;
    branch={branchId,style:{}};entry.branches=[...branches,branch];
  }
  return {style:branch.style,cleanup:()=>{
    const currentEntry=((config as unknown as MutableStyles).edge?.displays as MutableEdgeDisplay[]|undefined)?.find(item=>item.displayId===displayId);
    if(currentEntry?.branches)currentEntry.branches=currentEntry.branches.filter(item=>item.branchId!==branchId||Object.keys(item.style??{}).length>0||hasUnknown(item,['branchId','style']));
    const current=(config as unknown as MutableStyles).edge?.displays as MutableEdgeDisplay[]|undefined;
    const remaining=current?.filter(item=>item.displayId!==displayId||Object.keys(item.style??{}).length>0||(item.branches?.length??0)>0||hasUnknown(item,['displayId','style','branches']));
    if(current&&remaining&&remaining.length!==current.length)(config as unknown as MutableStyles).edge!.displays=remaining;}};
}

/** Apply one property override, or clear it so the next inheritance level applies. */
export function applyAuthoredStyleEdit(view:ViewDefinition,edit:AuthoredStyleEdit):AuthoredStylesConfig{
  if(!edit||typeof edit!=='object'||!edit.target||typeof edit.target!=='object')throw Error('style edit requires a target object');
  const target=edit.target;
  if(!['view','layer','rule','display','branch','node-display'].includes(target.scope))throw Error(`unsupported style scope ${String(target.scope)}`);
  const targetFields:Record<AuthoredStyleScope,readonly string[]>={view:[],layer:['layerId'],rule:['ruleId'],display:['displayId'],
    branch:['displayId','branchId'],'node-display':['nodeDisplayId']};
  for(const key of Object.keys(target))if(key!=='scope'&&!targetFields[target.scope].includes(key))
    throw Error(`target.${key} is not valid for ${target.scope} scope`);
  if(target.scope==='node-display'&&edit.kind!==undefined&&edit.kind!=='node')throw Error('node-display style target requires node kind');
  if(typeof edit.property!=='string'||!edit.property.trim())throw Error('style edit property must be a non-empty string');
  const kind:AuthoredStyleKind=target.scope==='node-display'?'node':edit.kind??'edge';
  if(kind!=='edge'&&kind!=='node')throw Error('style edit kind must be edge or node');
  if(target.scope==='branch'&&kind!=='edge')throw Error('branch style target requires edge kind');
  const property=edit.property,labelProperty=property.startsWith('labels.');
  if(labelProperty){
    if(kind!=='node')throw Error(`unsupported edge style property ${property}`);
    if(!(LABEL_STAGES as readonly string[]).includes(property.slice(7)))throw Error(`unsupported node label stage ${property.slice(7)}`);
  }else if(!((kind==='edge'?EDGE_STYLE_PROPERTIES:NODE_STYLE_PROPERTIES) as readonly string[]).includes(property)){
    throw Error(`unsupported ${kind} style property ${property}`);
  }
  const displayInspection=inspectAuthoredDisplay(view);
  if(displayInspection.status==='occupied')throw Error('authoredDisplay field is occupied by an unrecognized value');
  const authored=displayInspection.status==='authored'?displayInspection.config:undefined;
  const current=inspectAuthoredStyles(view);
  if(current.status==='occupied')throw Error('authoredStyles field is occupied by an unrecognized value');
  const clear=edit.clear===true||edit.value===undefined;
  const base=current.status==='authored'?current.config:undefined;
  if(clear&&!base)throw Error('authoredStyles is absent; nothing to clear');
  const config=structuredClone(base??({format:AUTHORED_STYLES_FORMAT,version:1} as AuthoredStylesConfig));
  const container=styleContainer(config,authored,target,kind,!clear);
  if(!container)return structuredClone(base!);
  const style=container.style;
  if(clear){
    if(labelProperty){
      const stage=property.slice(7),labels=style.labels as Record<string,unknown>|undefined;
      if(labels&&Object.hasOwn(labels,stage)){
        assertLabelRemovable(labels[stage],`labels.${stage}`);
        const next={...labels};delete next[stage];
        if(Object.keys(next).length)style.labels=next;else delete style.labels;
      }
    }else {if(kind==='node'&&property==='labels')assertLabelsRemovable(style.labels);delete style[property];}
  }else if(labelProperty){
    const labels=(style.labels as Record<string,unknown>|undefined)??{},stage=property.slice(7);
    style.labels={...labels,[stage]:retainLabelOpaque(labels[stage],edit.value,`labels.${stage}`)};
  }else if(kind==='node'&&property==='labels')style.labels=retainLabels(style.labels,edit.value);
  else style[property]=structuredClone(edit.value);
  container.cleanup();
  const parsed=parseAuthoredStyles(config);
  if(!parsed)throw Error('style edit did not produce an authored styles configuration');
  return parsed;
}

export type AuthoredNodeRuleEdit=
  |{action:'set';ruleId:string;priority:number;match:AuthoredStyleMatch}
  |{action:'remove';ruleId:string};
function retainMatch(previous:unknown,next:unknown):Record<string,unknown>{
  const old=object(previous)?previous:{},value=obj(next,'node rule match');
  const result:Record<string,unknown>={};
  for(const [key,item] of Object.entries(old))if(!['layerId','typeId','field'].includes(key))setOwn(result,key,structuredClone(item));
  for(const [key,item] of Object.entries(value))setOwn(result,key,structuredClone(item));
  if(object(old.field)){
    const unknown=Object.keys(old.field).filter(key=>!['fieldId','equals'].includes(key));
    if(unknown.length){
      if(!object(value.field)||value.field.fieldId!==old.field.fieldId)
        throw Error(`cannot preserve unknown node rule match.field data: ${unknown.join(', ')}`);
      const field:Record<string,unknown>={};
      for(const key of unknown)setOwn(field,key,structuredClone(old.field[key]));
      for(const [key,item] of Object.entries(value.field))setOwn(field,key,structuredClone(item));
      result.field=field;
    }
  }
  return result;
}
function assertRuleRemovable(rule:Record<string,unknown>,ruleId:string):void{
  const unknown=Object.keys(rule).filter(key=>!['id','priority','match','style'].includes(key)).map(key=>`rule.${key}`);
  if(object(rule.match)){
    unknown.push(...Object.keys(rule.match).filter(key=>!['layerId','typeId','field'].includes(key)).map(key=>`rule.match.${key}`));
    if(object(rule.match.field))unknown.push(...Object.keys(rule.match.field).filter(key=>!['fieldId','equals'].includes(key)).map(key=>`rule.match.field.${key}`));
  }
  if(object(rule.style)){
    unknown.push(...Object.keys(rule.style).filter(key=>!['shape','fill','stroke','labels'].includes(key)).map(key=>`rule.style.${key}`));
    if(object(rule.style.labels)){
      unknown.push(...Object.keys(rule.style.labels).filter(key=>!(LABEL_STAGES as readonly string[]).includes(key)).map(key=>`rule.style.labels.${key}`));
      for(const stage of LABEL_STAGES)unknown.push(...labelOpaquePaths(rule.style.labels[stage],`rule.style.labels.${stage}`));
    }
  }
  if(unknown.length)throw Error(`cannot remove node rule ${ruleId} with unknown data: ${unknown.join(', ')}`);
}
/** Create/update selector and priority or explicitly remove a node rule. */
export function applyAuthoredNodeRuleEdit(view:ViewDefinition,edit:AuthoredNodeRuleEdit):AuthoredStylesConfig{
  if(!edit||typeof edit!=='object')throw Error('node rule edit must be an object');
  const ruleId=styleTargetId(edit.ruleId,'ruleId');
  if(edit.action!=='set'&&edit.action!=='remove')throw Error('node rule action must be set or remove');
  if(inspectAuthoredDisplay(view).status==='occupied')throw Error('authoredDisplay field is occupied by an unrecognized value');
  const current=inspectAuthoredStyles(view);
  if(current.status==='occupied')throw Error('authoredStyles field is occupied by an unrecognized value');
  if(edit.action==='remove'&&current.status==='absent')throw Error('authoredStyles is absent; nothing to remove');
  const config=structuredClone(current.status==='authored'?current.config:{format:AUTHORED_STYLES_FORMAT,version:1} as AuthoredStylesConfig);
  const scope=mutableScope(config,'node'),rules=(scope.rules??[]) as unknown as Record<string,unknown>[];
  const index=rules.findIndex(rule=>rule.id===ruleId);
  if(edit.action==='remove'){
    if(index<0)throw Error(`node rule ${ruleId} is missing from authoredStyles`);
    assertRuleRemovable(rules[index]!,ruleId);scope.rules=rules.filter((_,at)=>at!==index) as unknown as MutableRule[];
  }else{
    if(!Number.isSafeInteger(edit.priority))throw Error('node rule priority must be a safe integer');
    validateMatch(edit.match,'node rule match');
    const previous=index<0?undefined:rules[index]!,match=retainMatch(previous?.match,edit.match);
    const next={...(previous??{}),id:ruleId,priority:edit.priority,match,style:previous?.style??{}};
    const updated=[...rules];if(index<0)updated.push(next);else updated[index]=next;
    scope.rules=updated as unknown as MutableRule[];
  }
  const parsed=parseAuthoredStyles(config);
  if(!parsed)throw Error('node rule edit did not produce an authored styles configuration');
  return parsed;
}
