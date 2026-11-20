import type {AuthoredDisplayConfig,AuthoredRelationBranch,GraphSnapshot,ViewDefinition} from '../../core-model/src/index.js';

export const AUTHORED_DISPLAY_KEY='authoredDisplay';
export const AUTHORED_DISPLAY_FORMAT='mailuo-authored-display';
export type AuthoredDisplayInspection=
  |{status:'absent'}
  |{status:'occupied';value:unknown}
  |{status:'authored';config:AuthoredDisplayConfig};
export type AuthoredDisplayIssueReason=
  |'layer-missing'|'record-missing'|'relation-missing'|'node-display-missing'|'node-display-mismatch'
  |'node-layer-missing'|'display-layer-missing'|'role-missing'|'role-invalid'|'participant-removed'|'ambiguous-participant';
export interface AuthoredDisplayIssue {
  kind:'node-display'|'relation-display'|'branch';
  reason:AuthoredDisplayIssueReason;
  nodeDisplayId?:string;displayId?:string;branchId?:string;layerId?:string;
  entityId?:string;relationId?:string;role?:string;participantId?:string;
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
export function parseAuthoredDisplay(value:unknown):AuthoredDisplayConfig|undefined {
  if(!isAuthoredDisplayMarker(value))return;
  const layers=array(value.layers,'authoredDisplay.layers');
  const nodeDisplays=array(value.nodeDisplays,'authoredDisplay.nodeDisplays');
  const relationDisplays=array(value.relationDisplays,'authoredDisplay.relationDisplays');
  const layerIds=new Set<string>(),nodeIds=new Set<string>(),displayIds=new Set<string>();
  layers.forEach((raw,index)=>{
    const label=`authoredDisplay.layers[${index}]`,layer=fieldObject(raw,label);
    id(layer.id,`${label}.id`);id(layer.name,`${label}.name`);
    if(typeof layer.visible!=='boolean')throw Error(`${label}.visible must be a boolean`);
    unique(layerIds,layer.id,'layer');
  });
  nodeDisplays.forEach((raw,index)=>{
    const label=`authoredDisplay.nodeDisplays[${index}]`,node=fieldObject(raw,label);
    id(node.id,`${label}.id`);id(node.entityId,`${label}.entityId`);id(node.layerId,`${label}.layerId`);
    unique(nodeIds,node.id,'node display');
    if(node.position!==undefined){
      const position=fieldObject(node.position,`${label}.position`);
      if(!Number.isFinite(position.x)||!Number.isFinite(position.y))throw Error(`${label}.position must have finite x and y`);
    }
    if(node.fixed!==undefined&&typeof node.fixed!=='boolean')throw Error(`${label}.fixed must be a boolean`);
    if(node.fixed===true&&node.position===undefined)throw Error(`${label}.fixed requires a position`);
  });
  relationDisplays.forEach((raw,index)=>{
    const label=`authoredDisplay.relationDisplays[${index}]`,display=fieldObject(raw,label);
    id(display.id,`${label}.id`);id(display.relationId,`${label}.relationId`);id(display.layerId,`${label}.layerId`);
    unique(displayIds,display.id,'relation display');
    const branchIds=new Set<string>();
    array(display.branches,`${label}.branches`).forEach((item,branchIndex)=>{
      const branchLabel=`${label}.branches[${branchIndex}]`,branch=fieldObject(item,branchLabel);
      id(branch.id,`${branchLabel}.id`);id(branch.role,`${branchLabel}.role`);
      id(branch.participantId,`${branchLabel}.participantId`);id(branch.nodeDisplayId,`${branchLabel}.nodeDisplayId`);
      unique(branchIds,branch.id,`branch in ${display.id}`);
    });
  });
  // Never rebuild the author's object: additional fields, nulls and array order survive untouched.
  return structuredClone(value) as unknown as AuthoredDisplayConfig;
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
  return {config:{...config,layers:config.layers.filter(layer=>layer.id!==layerId),
    nodeDisplays:config.nodeDisplays.filter(node=>!nodes.has(node.id)),relationDisplays},
    removedNodeDisplays,removedRelationDisplays,removedBranches};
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
    for(const branch of display.branches){
      const reference={kind:'branch' as const,displayId:display.id,branchId:branch.id,relationId:display.relationId,
        role:branch.role,participantId:branch.participantId,nodeDisplayId:branch.nodeDisplayId};
      const node=nodes.get(branch.nodeDisplayId);
      if(!layers.has(display.layerId))issues.push({...reference,reason:'display-layer-missing',layerId:display.layerId});
      if(!node)issues.push({...reference,reason:'node-display-missing'});
      else {
        if(node.entityId!==branch.participantId)issues.push({...reference,reason:'node-display-mismatch',entityId:node.entityId});
        if(!layers.has(node.layerId))issues.push({...reference,reason:'node-layer-missing',layerId:node.layerId});
      }
      if(graph&&!graph.records.has(branch.participantId))issues.push({...reference,reason:'record-missing'});
      if(graph&&!relation)issues.push({...reference,reason:'relation-missing'});
      if(!relation)continue;
      const roleIssue=relationRoleIssue(relation.roles,branch);
      if(roleIssue)issues.push({...reference,reason:roleIssue});
    }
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

const issueKey=(issue:AuthoredDisplayIssue)=>JSON.stringify([issue.kind,issue.reason,issue.nodeDisplayId??null,
  issue.displayId??null,issue.branchId??null,issue.layerId??null,issue.entityId??null,issue.relationId??null,
  issue.role??null,issue.participantId??null]);
/** Existing dangling references stay diagnosable; a transaction may not introduce new ones. */
export function introducedAuthoredDisplayIssues(previous:AuthoredDisplayConfig|undefined,next:AuthoredDisplayConfig,
  graph?:AuthoredDisplayGraph):AuthoredDisplayIssue[]{
  const prior=new Set(previous?diagnoseAuthoredDisplay(previous,graph).map(issueKey):[]);
  return diagnoseAuthoredDisplay(next,graph).filter(issue=>!prior.has(issueKey(issue)));
}
