import {parseCitations,parseSourceVersions,validateCitationResources} from '../../citation-engine/src/index.js';
import {decodeWorkspaceVersioned,type PortablePackV2,type PortablePackV3} from '../../package-io/src/index.js';
import {AUTHORED_LAYER_DEPTH_KEY,inspectAuthoredLayerDepths,ViewEditor} from '../../view-engine/src/index.js';
import {planSelectedLayerCopy,replayPublishedSelectionV1,stageSelectedLayerCopy,type CopyIdKind,type SelectedLayerCopyInput,type SelectedLayerCopyPreview} from './copy-selection.js';
import {sameValue} from './value-equality.js';
import {sourceReferenceIssues} from '../../core-model/src/source-references.js';

export type CitationCopyIdKind=CopyIdKind|'citation';
export type CitationCopyIdFactory=(kind:CitationCopyIdKind,originalId:string)=>string;
export type VersionedCopyWorkspace=PortablePackV2|PortablePackV3;
export type CitationPreservingCopyRequest=Omit<SelectedLayerCopyInput,'citations'>&{viewId:string};
export interface CitationCopyMapping {sourceCitationId:string;newCitationId:string;sourceRelationId:string;newRelationId:string;}
export type CitationPreservingCopyConflict=SelectedLayerCopyPreview['conflicts'][number]|{kind:'named-snapshot-write-not-supported'}|
  {kind:'citation-resource-not-supported';detail:string}|{kind:'source-reference-invalid';relationId:string;detail:string}|{kind:'new-layer-depth-required'|'new-layer-depth-invalid';layerId:string};
interface Allocation {kind:CitationCopyIdKind;originalId:string;id:string;}
export interface CitationPreservingCopyPlan {
  format:'mailuo-citation-preserving-copy';version:1|2;
  request:CitationPreservingCopyRequest;
  baseline:VersionedCopyWorkspace;
  allocations:Allocation[];
  nodes:SelectedLayerCopyPreview['nodes'];
  relations:SelectedLayerCopyPreview['relations'];
  citations:CitationCopyMapping[];
  excludedRelationDisplayIds:string[];
  styleEffects:SelectedLayerCopyPreview['styleEffects'];
  conflicts:CitationPreservingCopyConflict[];
  canCommit:boolean;
}
export interface CitationPreservingCopyHistory {
  format:'mailuo-citation-preserving-copy-history';version:1;
  before:VersionedCopyWorkspace;after:VersionedCopyWorkspace;plan:CitationPreservingCopyPlan;
}

/** Reject values JSON.stringify would silently erase or alter. */
function requireJson(value:unknown,path='workspace',seen=new Set<object>()):void{
  if(value===null||typeof value==='string'||typeof value==='boolean')return;
  if(typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0))return;
  if(!value||typeof value!=='object'||seen.has(value))throw Error(`${path} cannot be safely represented as JSON`);
  const proto=Object.getPrototypeOf(value);
  if(!Array.isArray(value)&&proto!==Object.prototype&&proto!==null)throw Error(`${path} is not a JSON object`);
  if(Object.getOwnPropertySymbols(value).length)throw Error(`${path} contains a symbol`);
  for(const [key,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))){
    if(Array.isArray(value)&&key==='length')continue;
    if(!descriptor.enumerable||!Object.hasOwn(descriptor,'value'))throw Error(`${path} contains an unsupported property`);
  }
  seen.add(value);
  if(Array.isArray(value)){
    for(const key of Object.keys(value))if(!/^(0|[1-9]\d*)$/.test(key)||Number(key)>=value.length)throw Error(`${path} has an unsupported array property`);
    for(let index=0;index<value.length;index++){
      if(!Object.hasOwn(value,index))throw Error(`${path} contains an array hole`);
      requireJson(value[index],`${path}[${index}]`,seen);
    }
  }else for(const [key,item] of Object.entries(value))requireJson(item,`${path}[${JSON.stringify(key)}]`,seen);
  seen.delete(value);
}

async function validatedWorkspace(workspace:VersionedCopyWorkspace){
  requireJson(workspace);
  const decoded=await decodeWorkspaceVersioned(JSON.stringify(workspace));
  let versions:ReturnType<typeof parseSourceVersions>,citations:ReturnType<typeof parseCitations>;
  try{
    versions=parseSourceVersions(decoded.raw.sourceVersions??[],'workspace.sourceVersions');
    citations=parseCitations(decoded.raw.citations??[],'workspace.citations');
  }catch(error){
    const citationResourceConflict:CitationPreservingCopyConflict={kind:'citation-resource-not-supported',
      detail:error instanceof Error?error.message:String(error)};
    return {...decoded,citations:[] as ReturnType<typeof parseCitations>,citationResourceConflict};
  }
  const graph=decoded.editor.snapshot;
  validateCitationResources({recordIds:new Set(graph.records.keys()),relationIds:new Set(graph.relations.keys()),
    sourceIds:new Set(graph.sources.keys())},versions,citations);
  return {...decoded,citations,citationResourceConflict:undefined};
}

function isNamedSnapshot(workspace:VersionedCopyWorkspace):boolean{
  const marker=workspace?.mailuoLocalSnapshot;
  return !!marker&&typeof marker==='object'&&!Array.isArray(marker)&&
    (marker as {format?:unknown}).format==='mailuo-local-snapshot-session';
}

/** Unrecognized data can still contain identity references; reserve exact strings and keys. */
export function reservedWorkspaceStrings(value:unknown,result=new Set<string>()):Set<string>{
  if(typeof value==='string')result.add(value);
  else if(Array.isArray(value))for(const item of value)reservedWorkspaceStrings(item,result);
  else if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)){
    result.add(key);reservedWorkspaceStrings(item,result);
  }
  return result;
}

/**
 * Plan a same-workspace copy with the complete versioned citation resources.
 * Legacy callers keep their existing citation guard; only this transaction
 * can plan copied citations and publish them together with graph and view.
 */
async function buildCopyPlan(workspace:VersionedCopyWorkspace,request:CitationPreservingCopyRequest,
  createId:CitationCopyIdFactory,publishedVersion:1|2=2):Promise<{plan:CitationPreservingCopyPlan;graphPlan:SelectedLayerCopyPreview}>{
  if(!request||typeof request!=='object'||Array.isArray(request)||typeof request.viewId!=='string'||!request.viewId.trim())
    throw Error('copy request requires a view ID');
  for(const key of Object.keys(request))if(!['viewId','selectedNodeDisplayIds','targets','recordLabels','resolutions','relationTargetLayers'].includes(key))
    throw Error(`unsupported copy request field: ${key}`);
  if(typeof createId!=='function')throw Error('copy ID factory is required');
  requireJson(workspace);
  requireJson(request,'copy request');
  const capturedWorkspace=structuredClone(workspace),capturedRequest=structuredClone(request);
  const decoded=await validatedWorkspace(capturedWorkspace),view=decoded.views.find(item=>item.id===capturedRequest.viewId);
  if(!view)throw Error(`view ${capturedRequest.viewId} not found`);
  const reserved=reservedWorkspaceStrings(decoded.raw);
  if(Array.isArray(capturedRequest.targets))for(const target of capturedRequest.targets){
    const id=target?.newLayer?.id;
    if(typeof id==='string'){
      if(reserved.has(id))throw Error('invalid or duplicate target layer ID (reserved)');
      reserved.add(id);
    }
  }
  const allocations:Allocation[]=[];
  const allocate=(kind:CitationCopyIdKind,originalId:string)=>{
    const id=createId(kind,originalId);
    if(typeof id!=='string'||!id.trim())throw Error(`invalid ${kind} ID`);
    if(reserved.has(id))throw Error(`duplicate ${kind} ID (reserved) ${id}`);
    reserved.add(id);
    allocations.push({kind,originalId,id});return id;
  };
  const {viewId:_,...copyInput}=capturedRequest;
  // The versioned plan owns and validates the complete citation index. Passing
  // an empty index here is safe only because commit below appends every mapped
  // citation and revalidates all resources before returning a new workspace.
  const planner=publishedVersion===1?replayPublishedSelectionV1:planSelectedLayerCopy;
  const graphPlan=planner(view,decoded.editor.snapshot,{...copyInput,citations:[]},allocate,
    {allowIncompleteRelationCopy:decoded.raw.formatVersion==='0.5.3'});
  const usedCitationIds=new Set(decoded.citations.map(item=>item.id));
  const citations:CitationCopyMapping[]=[];
  for(const relation of graphPlan.relations){
    for(const citation of decoded.citations){
      if(citation.target.kind!=='relation'||citation.target.id!==relation.sourceRelationId)continue;
      const newCitationId=allocate('citation',citation.id);
      if(usedCitationIds.has(newCitationId))throw Error(`duplicate citation ID ${newCitationId}`);
      usedCitationIds.add(newCitationId);
      citations.push({sourceCitationId:citation.id,newCitationId,sourceRelationId:relation.sourceRelationId,
        newRelationId:relation.newRelationId});
    }
  }
  const depthConflicts:CitationPreservingCopyConflict[]=[];
  if(decoded.raw.formatVersion==='0.5.3')for(const target of capturedRequest.targets){
    const layer=target.newLayer;if(!layer)continue;
    if(!Object.hasOwn(layer,AUTHORED_LAYER_DEPTH_KEY))depthConflicts.push({kind:'new-layer-depth-required',layerId:layer.id});
    else if(inspectAuthoredLayerDepths({format:'mailuo-authored-display',version:1,layers:[layer],nodeDisplays:[],relationDisplays:[]}).issues.length)
      depthConflicts.push({kind:'new-layer-depth-invalid',layerId:layer.id});
  }
  const graph=decoded.editor.snapshot;
  const sourceConflicts:CitationPreservingCopyConflict[]=graphPlan.relations.flatMap(item=>{
    const relation=graph.relations.get(item.sourceRelationId);
    if(!relation)return [];
    const type=decoded.editor.schema.getRelationType(relation.typeId);
    return sourceReferenceIssues(relation.fields,type?.fields??[],graph.sources)
      .map(detail=>({kind:'source-reference-invalid' as const,relationId:relation.id,detail}));
  });
  const conflicts:CitationPreservingCopyConflict[]=[...graphPlan.conflicts,...depthConflicts,...sourceConflicts,
    ...(decoded.citationResourceConflict?[decoded.citationResourceConflict]:[]),
    ...(isNamedSnapshot(decoded.raw)?[{kind:'named-snapshot-write-not-supported' as const}]:[])];
  requireJson(workspace);requireJson(request,'copy request');
  if(!sameValue(workspace,capturedWorkspace)||!sameValue(request,capturedRequest))throw Error('copy preview is stale: input changed');
  const plan:CitationPreservingCopyPlan=structuredClone({format:'mailuo-citation-preserving-copy',version:publishedVersion,
    request:capturedRequest,baseline:decoded.raw,allocations,
    nodes:graphPlan.nodes,relations:graphPlan.relations,citations,excludedRelationDisplayIds:graphPlan.excludedRelationDisplayIds,
    styleEffects:graphPlan.styleEffects,
    conflicts,canCommit:!conflicts.length&&graphPlan.canCommit});
  return {plan,graphPlan};
}

export async function planWorkspaceSelectionCopy(workspace:VersionedCopyWorkspace,request:CitationPreservingCopyRequest,
  createId:CitationCopyIdFactory):Promise<CitationPreservingCopyPlan>{
  return (await buildCopyPlan(workspace,request,createId)).plan;
}

/** Recompute an untrusted preview with the same IDs before making any change. */
async function verifyPlan(workspace:VersionedCopyWorkspace,plan:CitationPreservingCopyPlan,allowLegacyHistory=false){
  if(!plan||plan.format!=='mailuo-citation-preserving-copy'||(plan.version!==2&&!(allowLegacyHistory&&plan.version===1))||!Array.isArray(plan.allocations))
    throw Error('invalid copy preview');
  if(!sameValue(workspace,plan.baseline))throw Error('copy preview is stale: workspace changed');
  let index=0;
  const replay:CitationCopyIdFactory=(kind,originalId)=>{
    const allocation=plan.allocations[index++];
    if(!allocation||allocation.kind!==kind||allocation.originalId!==originalId)throw Error('copy preview allocation changed');
    return allocation.id;
  };
  const {plan:expected,graphPlan}=await buildCopyPlan(workspace,plan.request,replay,plan.version);
  const {styleEffects:_,...legacyExpected}=expected;
  const matches= sameValue(expected,plan)||allowLegacyHistory&&!Object.hasOwn(plan,'styleEffects')&&sameValue(legacyExpected,plan);
  if(index!==plan.allocations.length||!matches)throw Error('copy preview plan changed');
  if(!expected.canCommit||expected.conflicts.length)throw Error('copy preview has unresolved conflicts');
  return {verified:expected,graphPlan};
}

/** Stage graph, view and all copied citations on a private versioned workspace. */
async function commitCopy(workspace:VersionedCopyWorkspace,plan:CitationPreservingCopyPlan,allowLegacyHistory=false){
  requireJson(workspace);requireJson(plan,'copy preview');
  const capturedWorkspace=structuredClone(workspace),capturedPlan=structuredClone(plan);
  if(isNamedSnapshot(capturedWorkspace))throw Error('named snapshot cannot be changed by the generic transaction; restore it in the browser');
  const {verified,graphPlan}=await verifyPlan(capturedWorkspace,capturedPlan,allowLegacyHistory),decoded=await validatedWorkspace(capturedWorkspace);
  const view=decoded.views.find(item=>item.id===verified.request.viewId);
  if(!view)throw Error('copy view is unavailable');
  const staged=stageSelectedLayerCopy(decoded.editor,new ViewEditor(view),graphPlan,[],
    decoded.raw.formatVersion==='0.5.3'?{authoredLayerDepth:'v3'}:{});
  const result=structuredClone(decoded.raw),graph=staged.editor.snapshot;
  for(const relation of verified.relations){
    const copied=graph.relations.get(relation.newRelationId);
    if(!copied)throw Error('copied relation is missing');
    result.relations.push(structuredClone(copied));
  }
  result.views=result.views.map(item=>item.id===view.id?structuredClone(staged.viewEditor.view):item);
  if(verified.citations.length){
    const originals=decoded.raw.citations??[];
    result.citations=[...structuredClone(originals),...verified.citations.map(mapping=>{
      const original=originals.find(item=>!!item&&typeof item==='object'&&!Array.isArray(item)&&
        (item as {id?:unknown}).id===mapping.sourceCitationId) as Record<string,unknown>|undefined;
      if(!original||!original.target||typeof original.target!=='object'||Array.isArray(original.target))
        throw Error('source citation is missing');
      return {...structuredClone(original),id:mapping.newCitationId,
        target:{...structuredClone(original.target as Record<string,unknown>),id:mapping.newRelationId}};
    })];
  }
  const checked=await validatedWorkspace(result);
  if(checked.citationResourceConflict)throw Error('copied citation resources are not supported');
  requireJson(workspace);requireJson(plan,'copy preview');
  if(!sameValue(workspace,capturedWorkspace)||!sameValue(plan,capturedPlan))throw Error('copy preview is stale: input changed');
  const history:CitationPreservingCopyHistory={format:'mailuo-citation-preserving-copy-history',version:1,
    before:structuredClone(decoded.raw),after:structuredClone(checked.raw),plan:structuredClone(verified)};
  return {workspace:checked.raw,history};
}

export async function commitWorkspaceSelectionCopy(workspace:VersionedCopyWorkspace,plan:CitationPreservingCopyPlan){
  return commitCopy(workspace,plan);
}

/** Restore all resources as one step; reject changed or altered history. */
export async function restoreWorkspaceSelectionCopy(workspace:VersionedCopyWorkspace,history:CitationPreservingCopyHistory,
  direction:'undo'|'redo'):Promise<VersionedCopyWorkspace>{
  if(!history||history.format!=='mailuo-citation-preserving-copy-history'||history.version!==1||
    !['undo','redo'].includes(direction))throw Error('invalid copy history');
  requireJson(workspace);requireJson(history,'copy history');
  const capturedWorkspace=structuredClone(workspace),capturedHistory=structuredClone(history);
  const current=await validatedWorkspace(capturedWorkspace);
  const expected=direction==='undo'?capturedHistory.after:capturedHistory.before,target=direction==='undo'?capturedHistory.before:capturedHistory.after;
  if(!sameValue(current.raw,expected))throw Error('copy history is stale: workspace changed');
  const replay=await commitCopy(capturedHistory.before,capturedHistory.plan,true);
  if(!sameValue(replay.workspace,capturedHistory.after))throw Error('copy history does not match its preview');
  const restored=(await validatedWorkspace(structuredClone(target))).raw;
  requireJson(workspace);requireJson(history,'copy history');
  if(!sameValue(workspace,capturedWorkspace)||!sameValue(history,capturedHistory))throw Error('copy history is stale: input changed');
  return restored;
}
