import {assertSemanticIds,hasAllSemantics} from '../../core-model/src/relation-semantics.js';
import {checkTopicParents} from './topic-integrity.js';
import {declaredSourceIds} from '../../core-model/src/source-references.js';
import type {AuthoredDisplayConfig,AuthoredLayerTransition,AuthoredRelationBranch,FieldDefinition,GraphSnapshot,RelationEntity,ViewDefinition} from '../../core-model/src/index.js';

export const AUTHORED_DISPLAY_KEY='authoredDisplay';
export const AUTHORED_DISPLAY_FORMAT='mailuo-authored-display';
export type AuthoredDisplayInspection=
  |{status:'absent'}
  |{status:'occupied';value:unknown}
  |{status:'authored';config:AuthoredDisplayConfig};
export type AuthoredDisplayIssueReason=
  |'layer-missing'|'record-missing'|'relation-missing'|'node-display-missing'|'node-display-mismatch'
  |'node-layer-missing'|'display-layer-missing'|'relation-display-layer-mismatch'
  |'role-missing'|'role-invalid'|'participant-removed'|'ambiguous-participant'
  |'semantic-missing'|'transition-same-layer'|'transition-duplicate';
export interface AuthoredDisplayIssue {
  kind:'node-display'|'relation-display'|'branch'|'transition';
  reason:AuthoredDisplayIssueReason;
  nodeDisplayId?:string;displayId?:string;branchId?:string;layerId?:string;
  entityId?:string;relationId?:string;role?:string;participantId?:string;
  transitionId?:string;transitionSide?:'upper'|'lower';
}
export type AuthoredDisplayGraph=Pick<GraphSnapshot,'records'|'relations'>;

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
export const isAuthoredDisplayMarker=(value:unknown):value is Record<string,unknown>=>
  object(value)&&value.format===AUTHORED_DISPLAY_FORMAT&&value.version===1;
function fieldObject(value:unknown,label:string):Record<string,unknown>{
  if(!object(value))throw Error(`${label} must be an object`);
  return value;
}
function id(value:unknown,label:string):asserts value is string{
  if(typeof value!=='string'||!value.trim())throw Error(`${label} must be a non-empty string`);
}
function array(value:unknown,label:string):unknown[]{
  if(!Array.isArray(value))throw Error(`${label} must be an array`);
  return value;
}
function unique(set:Set<string>,value:string,label:string):void{
  if(set.has(value))throw Error(`duplicate ${label} ${value}`);
  set.add(value);
}

/** Only this exact marker is interpreted. Unknown or future values stay opaque. */
export function checkAuthoredDisplay(value:unknown):value is AuthoredDisplayConfig {
  if(!isAuthoredDisplayMarker(value))return false;
  const layers=array(value.layers,'authoredDisplay.layers');
  const nodeDisplays=array(value.nodeDisplays,'authoredDisplay.nodeDisplays');
  const relationDisplays=array(value.relationDisplays,'authoredDisplay.relationDisplays');
  const layerIds=new Set<string>(),nodeIds=new Set<string>(),displayIds=new Set<string>();
  layers.forEach((raw,index)=>{
    const label=`authoredDisplay.layers[${index}]`,layer=fieldObject(raw,label);
    id(layer.id,`${label}.id`);id(layer.name,`${label}.name`);
    if(typeof layer.visible!=='boolean')throw Error(`${label}.visible must be a boolean`);
    if(layer.mailuoLayoutMode!==undefined&&layer.mailuoLayoutMode!=='auto'&&layer.mailuoLayoutMode!=='manual')
      throw Error(`${label}.mailuoLayoutMode must be auto or manual`);
    unique(layerIds,layer.id,'layer');
  });
  let hasParents=false;
  nodeDisplays.forEach((raw,index)=>{
    const label=`authoredDisplay.nodeDisplays[${index}]`,node=fieldObject(raw,label);
    id(node.id,`${label}.id`);id(node.entityId,`${label}.entityId`);id(node.layerId,`${label}.layerId`);
    unique(nodeIds,node.id,'node display');
    if(node.position!==undefined){
      const position=fieldObject(node.position,`${label}.position`);
      if(!Number.isFinite(position.x)||!Number.isFinite(position.y))throw Error(`${label}.position must have finite x and y`);
    }
    if(node.fixed!==undefined&&typeof node.fixed!=='boolean')throw Error(`${label}.fixed must be a boolean`);
    if(node.mailuoParentDisplayId!==undefined){
      id(node.mailuoParentDisplayId,`${label}.mailuoParentDisplayId`);
      hasParents=true;
    }
    if(node.mailuoTopicSide!==undefined&&node.mailuoTopicSide!=='left'&&node.mailuoTopicSide!=='right')
      throw Error(`${label}.mailuoTopicSide must be left or right`);
    if(node.mailuoCollapsed!==undefined&&typeof node.mailuoCollapsed!=='boolean')
      throw Error(`${label}.mailuoCollapsed must be a boolean`);
    // Legacy projects may contain a fixed flag before positions were materialized. Keep that state
    // readable so manual -> auto can ask for confirmation instead of silently deleting it.
  });
  if(hasParents)checkTopicParents(nodeDisplays as AuthoredDisplayConfig['nodeDisplays']);
  relationDisplays.forEach((raw,index)=>{
    const label=`authoredDisplay.relationDisplays[${index}]`,display=fieldObject(raw,label);
    id(display.id,`${label}.id`);id(display.relationId,`${label}.relationId`);id(display.layerId,`${label}.layerId`);
    unique(displayIds,display.id,'relation display');
    if(display.mailuoVisibleSemanticIds!==undefined)assertSemanticIds(display.mailuoVisibleSemanticIds);
    const branchIds=new Set<string>();
    array(display.branches,`${label}.branches`).forEach((item,branchIndex)=>{
      const branchLabel=`${label}.branches[${branchIndex}]`,branch=fieldObject(item,branchLabel);
      id(branch.id,`${branchLabel}.id`);id(branch.role,`${branchLabel}.role`);
      id(branch.participantId,`${branchLabel}.participantId`);id(branch.nodeDisplayId,`${branchLabel}.nodeDisplayId`);
      if(branch.semanticId!==undefined)id(branch.semanticId,`${branchLabel}.semanticId`);
      unique(branchIds,branch.id,`branch in ${display.id}`);
    });
  });
  if(value.transitions!==undefined){
    const transitionIds=new Set<string>();
    array(value.transitions,'authoredDisplay.transitions').forEach((raw,index)=>{
      const label=`authoredDisplay.transitions[${index}]`,transition=fieldObject(raw,label);
      id(transition.id,`${label}.id`);
      id(transition.upperNodeDisplayId,`${label}.upperNodeDisplayId`);
      id(transition.lowerNodeDisplayId,`${label}.lowerNodeDisplayId`);
      unique(transitionIds,transition.id,'transition');
    });
  }
  return true;
}

/** Borrow a checked display for synchronous reads only. Do not mutate or
 * retain it across callbacks. inspectAuthoredDisplay returns an owned copy. */
export function readAuthoredDisplay(view:ViewDefinition):AuthoredDisplayConfig|undefined{
  if(!Object.hasOwn(view,AUTHORED_DISPLAY_KEY))return;
  const value=view[AUTHORED_DISPLAY_KEY];
  return checkAuthoredDisplay(value)?value:undefined;
}

/** Public inspection owns a copy. A validation pass only checks the shape. */
export function parseAuthoredDisplay(value:unknown):AuthoredDisplayConfig|undefined {
  if(!checkAuthoredDisplay(value))return;
  // Never rebuild the author's object: additional fields, nulls and array order survive untouched.
  return structuredClone(value);
}

/** Report an occupied unknown extension explicitly so callers cannot mistake it for an empty slot. */
export function inspectAuthoredDisplay(view:ViewDefinition):AuthoredDisplayInspection {
  if(!Object.hasOwn(view,AUTHORED_DISPLAY_KEY))return {status:'absent'};
  const value=view[AUTHORED_DISPLAY_KEY],config=parseAuthoredDisplay(value);
  return config?{status:'authored',config}:{status:'occupied',value:structuredClone(value)};
}

export function moveAuthoredLayer(config:AuthoredDisplayConfig,layerId:string,index:number):AuthoredDisplayConfig {
  const current=config.layers.findIndex(layer=>layer.id===layerId);
  if(current<0)throw Error(`unknown layer ${layerId}`);
  if(!Number.isInteger(index)||index<0||index>=config.layers.length)throw Error('invalid layer order');
  if(current===index)return config;
  const layers=config.layers.slice();
  const [layer]=layers.splice(current,1);
  layers.splice(index,0,layer!);
  return {...config,layers};
}

export function planAuthoredLayerRemoval(config:AuthoredDisplayConfig,layerId:string){
  if(!config.layers.some(layer=>layer.id===layerId))throw Error(`unknown layer ${layerId}`);
  const removedNodeDisplays=config.nodeDisplays.filter(node=>node.layerId===layerId);
  const nodes=new Set(removedNodeDisplays.map(node=>node.id));
  const removedTransitions=config.transitions?.filter(route=>nodes.has(route.upperNodeDisplayId)||nodes.has(route.lowerNodeDisplayId))??[];
  const removedRelationDisplays:typeof config.relationDisplays[number][]=[];
  const removedBranches:{displayId:string;branchId:string;layerId:string}[]=[];
  const relationDisplays=config.relationDisplays.flatMap(display=>{
    const branches=display.branches.filter(branch=>!nodes.has(branch.nodeDisplayId));
    if(display.layerId===layerId||(!branches.length&&display.branches.length)){
      removedRelationDisplays.push(display);
      return [];
    }
    if(branches.length===display.branches.length)return [display];
    for(const branch of display.branches)if(nodes.has(branch.nodeDisplayId)){
      removedBranches.push({displayId:display.id,branchId:branch.id,layerId:display.layerId});
    }
    return [{...display,branches}];
  });
  const transitions=config.transitions?.filter(route=>!nodes.has(route.upperNodeDisplayId)&&!nodes.has(route.lowerNodeDisplayId));
  return {config:{...config,layers:config.layers.filter(layer=>layer.id!==layerId),
    nodeDisplays:config.nodeDisplays.filter(node=>!nodes.has(node.id)),relationDisplays,
    ...(transitions?{transitions}:{})},
    removedNodeDisplays,removedRelationDisplays,removedBranches,removedTransitions};
}

/**
 * One direction rule shared by reading routes and authoredLayerDestinations. The transition endpoint
 * is semantic: starting at the upper display enters the lower layer, starting at the lower display
 * exits to the upper layer. Layer array order, sort order, screen distance and relation direction
 * must never decide navigation direction.
 */
export function resolveAuthoredTransitionDirection(transition:AuthoredLayerTransition,nodeDisplayId:string):
  {targetNodeDisplayId:string;direction:'enter'|'exit'}|undefined {
  if(transition.upperNodeDisplayId===nodeDisplayId)return {targetNodeDisplayId:transition.lowerNodeDisplayId,direction:'enter'};
  if(transition.lowerNodeDisplayId===nodeDisplayId)return {targetNodeDisplayId:transition.upperNodeDisplayId,direction:'exit'};
  return undefined;
}

/** Transition IDs whose unordered endpoint pair also appears on another transition. */
export function authoredTransitionDuplicateIds(config:AuthoredDisplayConfig):ReadonlySet<string>{
  const groups=new Map<string,string[]>();
  for(const route of config.transitions??[]){
    const pair=JSON.stringify([route.upperNodeDisplayId,route.lowerNodeDisplayId].sort());
    const ids=groups.get(pair);
    if(ids)ids.push(route.id);else groups.set(pair,[route.id]);
  }
  const duplicates=new Set<string>();
  for(const ids of groups.values())if(ids.length>1)for(const id of ids)duplicates.add(id);
  return duplicates;
}

export function authoredLayerDestinations(config:AuthoredDisplayConfig,nodeDisplayId:string,direction:'enter'|'exit'){
  const nodes=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  const layers=new Map(config.layers.map(layer=>[layer.id,layer]));
  const source=nodes.get(nodeDisplayId);
  if(!source||!layers.has(source.layerId))return [];
  const seen=new Set<string>(),duplicates=authoredTransitionDuplicateIds(config);
  return (config.transitions??[]).flatMap(route=>{
    if(duplicates.has(route.id))return [];
    const resolved=resolveAuthoredTransitionDirection(route,nodeDisplayId);
    if(!resolved||resolved.direction!==direction)return [];
    const node=nodes.get(resolved.targetNodeDisplayId);
    const layer=node&&layers.get(node.layerId);
    if(!node||!layer||node.layerId===source.layerId||seen.has(node.id))return [];
    seen.add(node.id);
    return [{route,node,layer}];
  });
}

/** Diagnose reference state without changing the view or the historical graph. */
export function diagnoseAuthoredDisplay(config:AuthoredDisplayConfig,graph?:AuthoredDisplayGraph):AuthoredDisplayIssue[]{
  const issues:AuthoredDisplayIssue[]=[];
  const layers=new Set(config.layers.map(layer=>layer.id));
  const nodes=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  for(const node of config.nodeDisplays){
    if(!layers.has(node.layerId))issues.push({kind:'node-display',reason:'layer-missing',nodeDisplayId:node.id,layerId:node.layerId});
    if(graph&&!graph.records.has(node.entityId))issues.push({kind:'node-display',reason:'record-missing',nodeDisplayId:node.id,entityId:node.entityId});
  }
  for(const display of config.relationDisplays){
    if(!layers.has(display.layerId))issues.push({kind:'relation-display',reason:'layer-missing',displayId:display.id,layerId:display.layerId});
    const relation=graph?.relations.get(display.relationId);
    if(graph&&!relation)issues.push({kind:'relation-display',reason:'relation-missing',displayId:display.id,relationId:display.relationId});
    if(relation&&display.mailuoVisibleSemanticIds&&!hasAllSemantics(relation,display.mailuoVisibleSemanticIds))
      issues.push({kind:'relation-display',reason:'semantic-missing',displayId:display.id,relationId:display.relationId});
    for(const branch of display.branches){
      const reference={kind:'branch' as const,displayId:display.id,branchId:branch.id,relationId:display.relationId,
        role:branch.role,participantId:branch.participantId,nodeDisplayId:branch.nodeDisplayId};
      const node=nodes.get(branch.nodeDisplayId);
      if(!layers.has(display.layerId))issues.push({...reference,reason:'display-layer-missing',layerId:display.layerId});
      if(!node)issues.push({...reference,reason:'node-display-missing'});
      else {
        if(node.entityId!==branch.participantId)issues.push({...reference,reason:'node-display-mismatch',entityId:node.entityId});
        if(!layers.has(node.layerId))issues.push({...reference,reason:'node-layer-missing',layerId:node.layerId});
        // A branch may only display a node in the layer that owns the relation display. The
        // actual node layer is reported so the offending endpoint can be located.
        if(node.layerId!==display.layerId)
          issues.push({...reference,reason:'relation-display-layer-mismatch',layerId:node.layerId});
      }
      if(graph&&!graph.records.has(branch.participantId))issues.push({...reference,reason:'record-missing'});
      if(graph&&!relation)issues.push({...reference,reason:'relation-missing'});
      if(!relation)continue;
      const semantic=branch.semanticId===undefined?undefined:relation.mailuoSemantics?.items.find(item=>item.id===branch.semanticId);
      const roleIssue=branch.semanticId!==undefined&&!semantic?'role-missing':relationRoleIssue(semantic?.roles??relation.roles,branch);
      if(roleIssue)issues.push({...reference,reason:roleIssue});
    }
  }
  const duplicateTransitions=authoredTransitionDuplicateIds(config);
  for(const route of config.transitions??[]){
    const upper=nodes.get(route.upperNodeDisplayId),lower=nodes.get(route.lowerNodeDisplayId);
    const reference={kind:'transition' as const,transitionId:route.id};
    if(!upper)issues.push({...reference,reason:'node-display-missing',transitionSide:'upper',nodeDisplayId:route.upperNodeDisplayId});
    if(!lower)issues.push({...reference,reason:'node-display-missing',transitionSide:'lower',nodeDisplayId:route.lowerNodeDisplayId});
    // Both existing endpoints must still reference a real layer. Showing different records is
    // allowed; only unresolved layers and a shared layer invalidate an explicit navigation mapping.
    if(upper&&!layers.has(upper.layerId))
      issues.push({...reference,reason:'node-layer-missing',transitionSide:'upper',nodeDisplayId:upper.id,layerId:upper.layerId});
    if(lower&&!layers.has(lower.layerId))
      issues.push({...reference,reason:'node-layer-missing',transitionSide:'lower',nodeDisplayId:lower.id,layerId:lower.layerId});
    if(upper&&lower&&layers.has(upper.layerId)&&layers.has(lower.layerId)&&upper.layerId===lower.layerId)
      issues.push({...reference,reason:'transition-same-layer',layerId:upper.layerId});
    // Endpoint pairs are unordered: a navigation mapping exists in at most one direction.
    if(duplicateTransitions.has(route.id))issues.push({...reference,reason:'transition-duplicate'});
  }
  return issues;
}

function relationRoleIssue(roles:Record<string,string[]>,branch:AuthoredRelationBranch):AuthoredDisplayIssueReason|undefined {
  if(!Object.hasOwn(roles,branch.role))return 'role-missing';
  const ids=roles[branch.role];
  if(!Array.isArray(ids))return 'role-invalid';
  const count=ids.filter(id=>id===branch.participantId).length;
  return count===0?'participant-removed':count>1?'ambiguous-participant':undefined;
}

/** Historical evidence carried beside a navigation result; it never grants navigation eligibility. */
export interface AuthoredNavigationEvidence {
  relationId:string;relationTypeId:string;
  sourceIds:string[];
  citationState:'available'|'unavailable';
  citations:{id:string;status:string;sourceId?:string}[];
}
export interface AuthoredNavigationEvidenceInput {
  graph:{relations:ReadonlyMap<string,RelationEntity>;sources:ReadonlyMap<string,unknown>};
  schema:{getRelationType(id:string):{fields?:readonly FieldDefinition[]}|undefined};
  citationIndex?:readonly unknown[];
}
const evidenceSourceIds=(fields:Record<string,unknown>|undefined,type:{fields?:readonly FieldDefinition[]}|undefined)=>
  declaredSourceIds(fields??{},type?.fields??[]);
/** A route can join two displays of one record. Only distinct records can share historical context here. */
export function authoredNavigationEvidence(input:AuthoredNavigationEvidenceInput,fromEntityId:string,toEntityId:string):AuthoredNavigationEvidence[]{
  if(fromEntityId===toEntityId)return [];
  const evidence:AuthoredNavigationEvidence[]=[];
  for(const relation of input.graph.relations.values()){
    const participants=new Set(Object.values(relation.roles??{}).flat().filter((id):id is string=>typeof id==='string'));
    if(!participants.has(fromEntityId)||!participants.has(toEntityId))continue;
    const citations=(input.citationIndex??[]).map(item=>item&&typeof item==='object'&&!Array.isArray(item)
      ? item as Record<string,unknown>:undefined).filter((citation):citation is Record<string,unknown>=>{
        const target=citation?.target;
        return !!target&&typeof target==='object'&&!Array.isArray(target)&&
          (target as Record<string,unknown>).kind==='relation'&&(target as Record<string,unknown>).id===relation.id;
      }).map(citation=>{
        const locator=citation.locator&&typeof citation.locator==='object'&&!Array.isArray(citation.locator)
          ? citation.locator as Record<string,unknown>:undefined;
        return {id:typeof citation.id==='string'?citation.id:'',status:typeof citation.status==='string'?citation.status:'unknown',
          ...(typeof locator?.sourceId==='string'?{sourceId:locator.sourceId}:{})};
      }).sort((a,b)=>a.id.localeCompare(b.id));
    evidence.push({relationId:relation.id,relationTypeId:relation.typeId,
      sourceIds:evidenceSourceIds(relation.fields,input.schema.getRelationType(relation.typeId)),citationState:input.citationIndex===undefined?'unavailable':'available',citations});
  }
  return evidence.sort((a,b)=>a.relationId.localeCompare(b.relationId));
}
const issueKey=(issue:AuthoredDisplayIssue)=>JSON.stringify([issue.kind,issue.reason,issue.nodeDisplayId??null,
  issue.displayId??null,issue.branchId??null,issue.layerId??null,issue.entityId??null,issue.relationId??null,
  issue.role??null,issue.participantId??null,issue.transitionId??null,issue.transitionSide??null]);
/** Existing dangling references stay diagnosable; a transaction may not introduce new ones. */
export function introducedAuthoredDisplayIssues(previous:AuthoredDisplayConfig|undefined,next:AuthoredDisplayConfig,
  graph?:AuthoredDisplayGraph):AuthoredDisplayIssue[]{
  const prior=new Set(previous?diagnoseAuthoredDisplay(previous,graph).map(issueKey):[]);
  return diagnoseAuthoredDisplay(next,graph).filter(issue=>!prior.has(issueKey(issue)));
}
