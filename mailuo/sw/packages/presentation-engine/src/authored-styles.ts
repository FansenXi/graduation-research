import type {AuthoredDirection,AuthoredEdgeStyle,AuthoredLabelSpec,AuthoredLabelStage,AuthoredNodeStyle,DomainSchema,
  AuthoredStyleMatch,AuthoredStyleRule,AuthoredStylesConfig,ViewDefinition} from '../../core-model/src/index.js';
import {authoredStyleTargetKey,captureAuthoredStyleTargets,inspectAuthoredStyles,
  type AuthoredDisplayGraph,type AuthoredDisplayIssue,type AuthoredStyleIssue,type AuthoredStyleTarget} from '../../view-engine/src/index.js';
import {captureStyleGraph} from './style-graph.js';

export interface AuthoredStyleSource {
  level:'view'|'layer'|'rule'|'display'|'branch';id?:string;displayId?:string;
  /** A numeric width mapping reports whether its field or fallback supplied the effective width. */
  fieldId?:string;fallbackUsed?:boolean;
}
export type EdgeStyleProperty=keyof AuthoredEdgeStyle;
export type NodeStyleProperty='shape'|'fill'|'stroke'|`labels.${AuthoredLabelStage}`;
export type ResolvedEdgeStyle=Omit<AuthoredEdgeStyle,'widthPx'>&{widthPx?:number};
export type DirectionResolution=
  |{status:'unset'|'none'}
  |{status:'unresolved';fromRole:string;toRole:string;reason:'unbound-role'|'ambiguous-binding'|'missing-participant'}
  |{status:'resolved';fromRole:string;toRole:string;from:string[];to:string[];branchRole?:'from'|'to'|'other'};
export interface ResolvedLabel {
  text:string;stage:AuthoredLabelStage;sourceStage:AuthoredLabelStage;
  fields:{fieldId:string;value:string;fallbackUsed:boolean}[];
  /** One entry for every configured field, including omitted fields, in author order. */
  attempts:{fieldId:string;status:'value'|'fallback'|'omitted';reason?:'missing'|'empty'|'unsupported';value?:string}[];
  /** True only when no field produced text and the label-level fallback supplied it. */
  fallbackUsed:boolean;
}
/** Only the fields needed to size a node caption; values are detached from the resolver cache. */
export interface AuthoredLayoutNodeLabel {
  fields:ResolvedLabel['fields'];separator:string;
}
/** Only the style properties that contribute text to a relation caption. */
export interface AuthoredLayoutEdgeLabel {name?:string;roleLabels?:boolean;}
/** Detached draw data. Keep source rules, arbitrary extensions, attempts and
 * complete direction bindings in the inspector's resolveNode/resolveEdge. */
export interface AuthoredNodePaintStage {
  entityId:string;nodeDisplayId:string;style:Pick<AuthoredNodeStyle,'shape'|'fill'|'stroke'>;
  label?:Pick<ResolvedLabel,'text'|'fields'>;separator:string;
}
export interface AuthoredEdgePaint extends Pick<ResolvedEdgeStyle,'name'|'roleLabels'|'widthPx'|'line'|'lightness'|'opacity'> {
  effectiveColor?:string;branchRole?:'from'|'to'|'other';
}
export type EdgeStyleResolution=
  |{status:'missing-display'|'missing-branch'|'missing-relation'}
  |{status:'invalid-target';issues:AuthoredDisplayIssue[]}
  |{status:'resolved';viewId:string;displayId:string;branchId?:string;role?:string;participantId?:string;layerId:string;relationId:string;
    style:ResolvedEdgeStyle;sources:Partial<Record<EdgeStyleProperty,AuthoredStyleSource>>;
    effectiveColor?:string;direction:DirectionResolution};
export type NodeStyleResolution=
  |{status:'missing-node-display'|'missing-record'}
  |{status:'invalid-target';issues:AuthoredDisplayIssue[]}
  |{status:'resolved';viewId:string;nodeDisplayId:string;layerId:string;entityId:string;style:AuthoredNodeStyle;
    sources:Partial<Record<NodeStyleProperty,AuthoredStyleSource>>;label?:ResolvedLabel};
export type PreparedAuthoredStyles=
  |{status:'absent'}|{status:'occupied';value:unknown}
  |{status:'ready';issues:AuthoredStyleIssue[];invalidatedTargets:AuthoredStyleTarget[];
    resolveEdge:(target:{displayId:string;branchId?:string})=>EdgeStyleResolution;
    resolveNode:(target:{nodeDisplayId:string;stage:AuthoredLabelStage})=>NodeStyleResolution;
    hasNodePaint?:boolean;
    edgePaint?:(target:{displayId:string;branchId?:string})=>AuthoredEdgePaint|undefined;
    nodePaint?:(target:{nodeDisplayId:string;stage:AuthoredLabelStage})=>AuthoredNodePaintStage|undefined;
    layoutEdgeLabel?:(target:{displayId:string;branchId?:string})=>AuthoredLayoutEdgeLabel|undefined;
    layoutNodeLabel?:(target:{nodeDisplayId:string;stage:AuthoredLabelStage})=>AuthoredLayoutNodeLabel|undefined};
export interface AuthoredStylePreparationOptions {
  invalidatedTargets?:readonly AuthoredStyleTarget[];
  /** Optional declared types enable date-range, quantity and scalar-array formatting. */
  schema?:DomainSchema;
}

const edgeProperties:readonly EdgeStyleProperty[]=['line','widthPx','color','lightness','opacity','name','direction','roleLabels'];
const nodeProperties:readonly ('shape'|'fill'|'stroke')[]=['shape','fill','stroke'];
const labelStages:readonly AuthoredLabelStage[]=['overview','detail','selected'];
export function hasAuthoredNodePaint(node:AuthoredStylesConfig['node']):boolean{
  const painted=(style?:AuthoredNodeStyle)=>!!style&&(
    style.shape!==undefined||style.fill!==undefined||style.stroke!==undefined||
    !!style.labels&&Object.values(style.labels).some(value=>value!==undefined));
  return painted(node?.defaults)||!!node?.layers?.some(item=>painted(item.style))||
    !!node?.rules?.some(item=>painted(item.style))||!!node?.displays?.some(item=>painted(item.style));
}

export function edgePaintOf(result:EdgeStyleResolution):AuthoredEdgePaint|undefined{
  if(result.status!=='resolved')return;
  const {name,roleLabels,widthPx,line,lightness,opacity}=result.style;
  return {name,roleLabels,widthPx,line,lightness,opacity,effectiveColor:result.effectiveColor,
    branchRole:result.direction.status==='resolved'?result.direction.branchRole:undefined};
}
const ordered=<T>(rules:readonly AuthoredStyleRule<T>[])=>rules.map((rule,index)=>({rule,index}))
  .sort((a,b)=>a.rule.priority-b.rule.priority||a.index-b.index).map(entry=>entry.rule);
function matches(match:AuthoredStyleMatch,layerId:string,typeId:string,fields:Record<string,unknown>):boolean{
  if(match.layerId!==undefined&&match.layerId!==layerId)return false;
  if(match.typeId!==undefined&&match.typeId!==typeId)return false;
  if(match.field&&(!Object.hasOwn(fields,match.field.fieldId)||fields[match.field.fieldId]!==match.field.equals))return false;
  return true;
}

// Keep unusual JS inputs detached too, including values from an untyped caller.
function captureName<T extends string>(value:T):T{
  return typeof value==='string'?value:structuredClone(value);
}

// Diagnostics contain detached scalar bindings. Keep one private list per
// display in diagnostic order. Only inspector reads expose issue objects.
function groupTargetIssues(issues:AuthoredDisplayIssue[]){
  const nodes=new Map<string,AuthoredDisplayIssue[]>(),edges=new Map<string,AuthoredDisplayIssue[]>();
  for(const issue of issues){
    if(issue.kind==='transition')continue;
    const node=issue.kind==='node-display';
    const index=node?nodes:edges,id=node?issue.nodeDisplayId:issue.displayId;
    if(id===undefined)continue;
    const list=index.get(id);
    if(list)list.push(issue);
    else index.set(id,[issue]);
  }
  return {nodes,edges};
}

/** Parse and index once when view/graph changes; cache each target and return isolated results. */
export function prepareAuthoredStyles(view:ViewDefinition,graph:AuthoredDisplayGraph,
  options:AuthoredStylePreparationOptions={}):PreparedAuthoredStyles{
  // The two inspectors already detach their own extension slots. Keep only
  // the view ID alongside them; a resolver never reads unrelated view data.
  const viewId=captureName(view.id);
  const inspection=inspectAuthoredStyles(view);
  if(inspection.status!=='authored')return inspection;
  const styles=inspection.config;
  const {displays,nodes,targetIssues,issues}=captureAuthoredStyleTargets(view,styles,graph);
  const diagnostics=groupTargetIssues(targetIssues);
  const snapshot=captureStyleGraph(styles,graph,nodes.values(),displays.values());
  const knownTargets=styleTargets(styles),invalidated=new Map<string,AuthoredStyleTarget>();
  for(const target of options.invalidatedTargets??[]){
    const key=authoredStyleTargetKey(target),known=knownTargets.get(key);
    if(known)invalidated.set(key,known);
  }
  const actualIssueTargets=new Set(issues.map(authoredStyleTargetKey));
  for(const issue of issues){const key=authoredStyleTargetKey(issue),known=knownTargets.get(key);if(known)invalidated.set(key,known);}
  for(const [key,target] of invalidated)if(!actualIssueTargets.has(key))issues.push({...target,reason:'requires-reattachment'});
  const stale=(target:AuthoredStyleTarget)=>invalidated.has(authoredStyleTargetKey(target));
  const edgeLayers=new Map(styles.edge?.layers?.map(layer=>[layer.layerId,layer.style])??[]);
  const nodeLayers=new Map(styles.node?.layers?.map(layer=>[layer.layerId,layer.style])??[]);
  // Labels only depend on scalar field kinds. Do not retain the source
  // schema or copy role constraints, presentation bags and validation lists.
  const fieldTypes=new Map(options.schema?.recordTypes.map(type=>[captureName(type.id),
    new Map(type.fields.map(field=>[captureName(field.id),captureName(field.dataType)]))])??[]);
  const edgeDisplays=new Map(styles.edge?.displays?.map(display=>[display.displayId,display])??[]);
  const nodeDisplays=new Map(styles.node?.displays?.map(node=>[node.nodeDisplayId,node.style])??[]);
  const edgeRules=ordered(styles.edge?.rules??[]),nodeRules=ordered(styles.node?.rules??[]);
  const edgeCache=new Map<string,EdgeStyleResolution>(),nodeCache=new Map<string,NodeStyleResolution>();
  // Style precedence and target validity depend on the display, not its label
  // stage. The three stage results remain private and are cloned on every read.
  type NodeBase=Exclude<NodeStyleResolution,{status:'resolved'}>|Omit<Extract<NodeStyleResolution,{status:'resolved'}>,'label'>;
  const nodeBases=new Map<string,NodeBase>();

  function cachedEdge(target:{displayId:string;branchId?:string}):EdgeStyleResolution{
    if(typeof target?.displayId!=='string'||!target.displayId.trim()||
      (target.branchId!==undefined&&(typeof target.branchId!=='string'||!target.branchId.trim())))throw Error('invalid edge style target');
    const key=JSON.stringify([target.displayId,target.branchId??null]);
    let result=edgeCache.get(key);
    if(!result){result=resolveEdgeUncached(target);edgeCache.set(key,result);}
    return result;
  }
  function resolveEdge(target:{displayId:string;branchId?:string}):EdgeStyleResolution{return structuredClone(cachedEdge(target));}
  function edgePaint(target:{displayId:string;branchId?:string}){return edgePaintOf(cachedEdge(target));}
  function layoutEdgeLabel(target:{displayId:string;branchId?:string}):AuthoredLayoutEdgeLabel|undefined{
    const result=cachedEdge(target);
    if(result.status!=='resolved')return;
    return {name:result.style.name,roleLabels:result.style.roleLabels};
  }
  function resolveEdgeUncached(target:{displayId:string;branchId?:string}):EdgeStyleResolution{
    const display=displays.get(target.displayId);
    if(!display)return {status:'missing-display'};
    const branch=target.branchId===undefined?undefined:display.branches.find(item=>item.id===target.branchId);
    if(target.branchId!==undefined&&!branch)return {status:'missing-branch'};
    const entity=snapshot.relations.get(display.relationId);
    if(!entity)return {status:'missing-relation'};
    const relation=branch?.semanticId?entity.semantics?.get(branch.semanticId)??entity:entity;
    const invalid=diagnostics.edges.get(display.id)?.filter(issue=>issue.kind==='relation-display'||
      (branch&&issue.branchId===branch.id));
    if(invalid?.length)return {status:'invalid-target',issues:invalid};
    const style:ResolvedEdgeStyle={},sources:Partial<Record<EdgeStyleProperty,AuthoredStyleSource>>={};
    const apply=(candidate:AuthoredEdgeStyle|undefined,source:AuthoredStyleSource)=>{
      if(!candidate)return;
      for(const key of edgeProperties){
        const value=candidate[key];if(value===undefined)continue;
        if(key==='widthPx'&&typeof candidate.widthPx==='object'){
          const mapping=candidate.widthPx,raw=Object.hasOwn(relation.fields,mapping.fieldId)?relation.fields[mapping.fieldId]:undefined;
          const valid=typeof raw==='number'&&Number.isFinite(raw);
          const t=valid?(raw<=mapping.domain[0]?0:raw>=mapping.domain[1]?1:
            (raw-mapping.domain[0])/(mapping.domain[1]-mapping.domain[0])):0;
          style.widthPx=valid?mapping.rangePx[0]+t*(mapping.rangePx[1]-mapping.rangePx[0]):mapping.fallback;
          sources.widthPx={...source,fieldId:mapping.fieldId,fallbackUsed:!valid};
        }else {
          // The validated candidates are private to this preparation. Public
          // edge results are cloned on read, including any direction extensions.
          (style as Record<string,unknown>)[key]=value;sources[key]={...source};
        }
      }
    };
    apply(styles.edge?.defaults,{level:'view'});
    if(!stale({scope:'edge-layer',layerId:display.layerId}))apply(edgeLayers.get(display.layerId),{level:'layer',id:display.layerId});
    for(const rule of edgeRules)if(matches(rule.match,display.layerId,relation.typeId,relation.fields)&&
      (!rule.match.layerId||!stale({scope:'edge-rule',ruleId:rule.id,layerId:rule.match.layerId})))apply(rule.style,{level:'rule',id:rule.id});
    const override=edgeDisplays.get(display.id);
    if(!stale({scope:'edge-display',displayId:display.id})){
      apply(override?.style,{level:'display',id:display.id});
      if(branch&&!stale({scope:'edge-branch',displayId:display.id,branchId:branch.id}))
        apply(override?.branches?.find(item=>item.branchId===branch.id)?.style,{level:'branch',id:branch.id,displayId:display.id});
    }
    const direction=resolveDirection(style.direction,relation.roles,snapshot.participants,branch?.role);
    const effectiveColor=style.color===undefined?undefined:style.lightness===undefined?style.color:colorAtLightness(style.color,style.lightness);
    return {status:'resolved',viewId,displayId:display.id,...(branch?{branchId:branch.id,role:branch.role,participantId:branch.participantId}:{}),
      layerId:display.layerId,relationId:display.relationId,style,sources,effectiveColor,direction};
  }
  function cachedNode(target:{nodeDisplayId:string;stage:AuthoredLabelStage}):NodeStyleResolution{
    if(typeof target?.nodeDisplayId!=='string'||!target.nodeDisplayId.trim())throw Error('invalid node style target');
    if(!labelStages.includes(target.stage))throw Error('invalid label stage');
    const key=JSON.stringify([target.nodeDisplayId,target.stage]);
    let result=nodeCache.get(key);
    if(!result){result=resolveNodeUncached(target);if(result.status!=='missing-node-display')nodeCache.set(key,result);}
    return result;
  }
  function resolveNode(target:{nodeDisplayId:string;stage:AuthoredLabelStage}):NodeStyleResolution{
    const result=cachedNode(target);
    if(result.status!=='resolved'||typeof result.viewId!=='string')return structuredClone(result);
    // Only inspectors read the winning specifications. Clone each stage
    // independently so shared input (including nested extensions) cannot
    // couple edits to two returned stages or change the private resolver.
    const style:AuthoredNodeStyle={...result.style};
    if(result.style.labels){
      style.labels={...result.style.labels};
      for(const stage of labelStages){
        const spec=style.labels[stage];
        if(spec!==undefined)style.labels[stage]=structuredClone(spec);
      }
    }
    const sources:Partial<Record<NodeStyleProperty,AuthoredStyleSource>>={};
    for(const [key,source] of Object.entries(result.sources))
      (sources as Record<string,AuthoredStyleSource>)[key]={...source};
    const label=result.label&&{...result.label,fields:result.label.fields.map(field=>({...field})),
      attempts:result.label.attempts.map(attempt=>({...attempt}))};
    return {...result,style,sources,...(label?{label}:{})};
  }
  function layoutNodeLabel(target:{nodeDisplayId:string;stage:AuthoredLabelStage}):AuthoredLayoutNodeLabel|undefined{
    const result=cachedNode(target);
    if(result.status!=='resolved'||!result.label)return;
    return {fields:result.label.fields.map(field=>({...field})),
      separator:result.style.labels?.[result.label.sourceStage]?.separator??' · '};
  }
  function nodePaint(target:{nodeDisplayId:string;stage:AuthoredLabelStage}):AuthoredNodePaintStage|undefined{
    const result=cachedNode(target);
    if(result.status!=='resolved')return;
    const {entityId,nodeDisplayId,style,label}=result;
    return {entityId,nodeDisplayId,style:{shape:style.shape,fill:style.fill,stroke:style.stroke},
      label:label&&{text:label.text,fields:label.fields.map(field=>({...field}))},
      separator:(label&&style.labels?.[label.sourceStage]?.separator)??' · '};
  }
  function resolveNodeUncached(target:{nodeDisplayId:string;stage:AuthoredLabelStage}):NodeStyleResolution{
    let base=nodeBases.get(target.nodeDisplayId);
    if(!base){base=resolveNodeBase(target.nodeDisplayId);if(base.status!=='missing-node-display')nodeBases.set(target.nodeDisplayId,base);}
    if(base.status!=='resolved')return base;
    const record=snapshot.records.get(base.entityId)!;
    const stages:AuthoredLabelStage[]=target.stage==='selected'?['selected','detail','overview']:
      target.stage==='detail'?['detail','overview']:['overview'];
    const sourceStage=stages.find(stage=>base.style.labels?.[stage]!==undefined);
    const label=sourceStage?resolveLabel(base.style.labels![sourceStage]!,record.fields,target.stage,sourceStage,fieldTypes.get(record.typeId)):undefined;
    return {...base,...(label?{label}:{})};
  }
  function resolveNodeBase(nodeDisplayId:string):NodeBase{
    const node=nodes.get(nodeDisplayId);
    if(!node)return {status:'missing-node-display'};
    const record=snapshot.records.get(node.entityId);
    if(!record)return {status:'missing-record'};
    const invalid=diagnostics.nodes.get(node.id);
    if(invalid)return {status:'invalid-target',issues:invalid};
    const style:AuthoredNodeStyle={},sources:Partial<Record<NodeStyleProperty,AuthoredStyleSource>>={};
    const apply=(candidate:AuthoredNodeStyle|undefined,source:AuthoredStyleSource)=>{
      if(!candidate)return;
      for(const key of nodeProperties){const value=candidate[key];if(value!==undefined){(style as Record<string,unknown>)[key]=value;sources[key]={...source};}}
      for(const stage of labelStages){
        const spec=candidate.labels?.[stage];if(spec===undefined)continue;
        style.labels??={};style.labels[stage]=spec;sources[`labels.${stage}`]={...source};
      }
    };
    apply(styles.node?.defaults,{level:'view'});
    if(!stale({scope:'node-layer',layerId:node.layerId}))apply(nodeLayers.get(node.layerId),{level:'layer',id:node.layerId});
    for(const rule of nodeRules)if(matches(rule.match,node.layerId,record.typeId,record.fields)&&
      (!rule.match.layerId||!stale({scope:'node-rule',ruleId:rule.id,layerId:rule.match.layerId})))apply(rule.style,{level:'rule',id:rule.id});
    if(!stale({scope:'node-display',nodeDisplayId:node.id}))apply(nodeDisplays.get(node.id),{level:'display',id:node.id});
    // inspectAuthoredStyles already detached every candidate. Placement
    // and paint only read scalar fields, even for repeated display styles.
    return {status:'resolved',viewId,nodeDisplayId:node.id,layerId:node.layerId,entityId:node.entityId,style,sources};
  }
  return {status:'ready',issues,invalidatedTargets:[...invalidated.values()].map(target=>({...target})),resolveEdge,resolveNode,
    hasNodePaint:hasAuthoredNodePaint(styles.node),nodePaint,edgePaint,layoutEdgeLabel,layoutNodeLabel};
}

function styleTargets(styles:AuthoredStylesConfig):Map<string,AuthoredStyleTarget>{
  const targets=new Map<string,AuthoredStyleTarget>();
  const add=(target:AuthoredStyleTarget)=>targets.set(authoredStyleTargetKey(target),target);
  for(const kind of ['edge','node'] as const){
    const scope=styles[kind];
    for(const layer of scope?.layers??[])add({scope:kind==='edge'?'edge-layer':'node-layer',layerId:layer.layerId});
    for(const rule of scope?.rules??[])if(rule.match.layerId)add({scope:kind==='edge'?'edge-rule':'node-rule',ruleId:rule.id,layerId:rule.match.layerId});
  }
  for(const display of styles.edge?.displays??[]){
    add({scope:'edge-display',displayId:display.displayId});
    for(const branch of display.branches??[])add({scope:'edge-branch',displayId:display.displayId,branchId:branch.branchId});
  }
  for(const node of styles.node?.displays??[])add({scope:'node-display',nodeDisplayId:node.nodeDisplayId});
  return targets;
}

function resolveDirection(direction:AuthoredDirection|undefined,roles:Record<string,string[]>,records:Pick<ReadonlySet<string>,'has'>,
  branchRole:string|undefined):DirectionResolution{
  if(direction===undefined)return {status:'unset'};
  if(direction==='none')return {status:'none'};
  const {fromRole,toRole}=direction,from=Object.hasOwn(roles,fromRole)?roles[fromRole]:undefined,to=Object.hasOwn(roles,toRole)?roles[toRole]:undefined;
  if(!Array.isArray(from)||!from.length||!Array.isArray(to)||!to.length)return {status:'unresolved',fromRole,toRole,reason:'unbound-role'};
  if(new Set(from).size!==from.length||new Set(to).size!==to.length)return {status:'unresolved',fromRole,toRole,reason:'ambiguous-binding'};
  if([...from,...to].some(id=>!records.has(id)))return {status:'unresolved',fromRole,toRole,reason:'missing-participant'};
  const which=branchRole===undefined?undefined:branchRole===fromRole?'from':branchRole===toRole?'to':'other';
  return {status:'resolved',fromRole,toRole,from:[...from],to:[...to],...(which?{branchRole:which}:{})};
}

function scalarLabel(value:unknown):string|undefined{
  return typeof value==='string'?value:typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value)?String(value):undefined;
}
function labelFieldValue(raw:unknown,dataType:string|undefined):string|undefined{
  if(dataType==='array'||dataType==='source-reference-list'){
    if(!Array.isArray(raw))return;
    const items=raw.map(scalarLabel);
    if(items.some(value=>value===undefined||value===''))return;
    return (items as string[]).join('、');
  }
  if(dataType==='number')return typeof raw==='number'&&Number.isFinite(raw)?String(raw):undefined;
  if(dataType==='boolean')return typeof raw==='boolean'?String(raw):undefined;
  if(dataType==='string'||dataType==='text'||dataType==='enum'||dataType==='record-reference'||dataType==='source-reference')
    return typeof raw==='string'?raw:undefined;
  if(dataType==='object')return;
  if(dataType!=='date-range'&&dataType!=='quantity')return scalarLabel(raw);
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return;
  const value=raw as Record<string,unknown>;
  if(dataType==='date-range'){
    const {start,end}=value;
    if((typeof start!=='string'&&typeof start!=='number')||typeof start!==typeof end||
      typeof start==='number'&&(!Number.isFinite(start)||!Number.isFinite(end))||
      typeof start==='string'&&(!start||!end)||start>(end as typeof start))return;
    return `${start}–${end}`;
  }
  if(dataType==='quantity'&&typeof value.value==='number'&&Number.isFinite(value.value)&&typeof value.unit==='string'&&value.unit)
    return `${value.value} ${value.unit}`;
}
function resolveLabel(spec:AuthoredLabelSpec,fields:Record<string,unknown>,stage:AuthoredLabelStage,sourceStage:AuthoredLabelStage,
  types?:ReadonlyMap<string,string>):ResolvedLabel{
  const values:ResolvedLabel['fields']=[];
  const attempts:ResolvedLabel['attempts']=[];
  for(const field of spec.fields){
    const raw=Object.hasOwn(fields,field.fieldId)?fields[field.fieldId]:undefined;
    const scalar=labelFieldValue(raw,types?.get(field.fieldId));
    const missing=scalar===undefined||scalar==='';
    const reason: 'missing'|'empty'|'unsupported'=raw===undefined||raw===null?'missing':scalar===''?'empty':'unsupported';
    const value=missing?field.fallback:scalar;
    if(value!==undefined&&value!==''){
      values.push({fieldId:field.fieldId,value,fallbackUsed:missing});
      attempts.push({fieldId:field.fieldId,status:missing?'fallback':'value',...(missing?{reason}:{}),value});
    }else attempts.push({fieldId:field.fieldId,status:'omitted',reason});
  }
  const text=values.map(item=>item.value).join(spec.separator??' · ');
  const fallbackUsed=!text&&typeof spec.fallback==='string'&&spec.fallback.length>0;
  return {text:text||spec.fallback||'',stage,sourceStage,fields:values,attempts,fallbackUsed};
}

/** Apply absolute HSL lightness to an opaque #RRGGBB colour; alpha remains a separate property. */
export function colorAtLightness(hex:string,lightness:number):string{
  if(!/^#[0-9a-fA-F]{6}$/.test(hex)||!Number.isFinite(lightness)||lightness<0||lightness>1)throw Error('invalid colour or lightness');
  const [r,g,b]=[1,3,5].map(offset=>parseInt(hex.slice(offset,offset+2),16)/255) as [number,number,number];
  const max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min,oldLightness=(max+min)/2;
  const saturation=delta===0?0:delta/(1-Math.abs(2*oldLightness-1));
  let hue=0;
  if(delta!==0){
    if(max===r)hue=60*(((g-b)/delta)%6);else if(max===g)hue=60*((b-r)/delta+2);else hue=60*((r-g)/delta+4);
    if(hue<0)hue+=360;
  }
  const c=(1-Math.abs(2*lightness-1))*saturation,x=c*(1-Math.abs((hue/60)%2-1)),m=lightness-c/2;
  const rgb=hue<60?[c,x,0]:hue<120?[x,c,0]:hue<180?[0,c,x]:hue<240?[0,x,c]:hue<300?[x,0,c]:[c,0,x];
  return '#'+rgb.map(channel=>Math.max(0,Math.min(255,Math.round((channel+m)*255))).toString(16).padStart(2,'0')).join('');
}
