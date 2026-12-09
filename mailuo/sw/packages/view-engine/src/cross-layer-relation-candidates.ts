import type {AuthoredDisplayConfig,AuthoredRelationBranch,DisplayTarget,GraphSnapshot,RelationEntity} from '../../core-model/src/index.js';
import type {SchemaRegistry} from '../../schema-engine/src/index.js';
import {sourceReferenceKind} from '../../core-model/src/source-references.js';
import {parseCitation,parseSourceVersions,resolveCitationEvidence} from '../../citation-engine/src/index.js';
import {parseAuthoredDisplay} from './authored-display.js';

/**
 * Callers must obtain the graph, schema, citation index and source versions from
 * one consistent workspace snapshot and provide a complete citation index when
 * available. Their interfaces do not carry a shared revision, so this query
 * cannot detect stale, mixed-revision or incomplete inputs.
 */
export interface CrossLayerRelationQuery {
  viewId:string;
  config:AuthoredDisplayConfig;
  /** The caller supplies the graph and schema from the same workspace revision. */
  graph:Pick<GraphSnapshot,'records'|'relations'|'sources'>;
  schema:Pick<SchemaRegistry,'validateRelation'|'getRelationType'>;
  nodeDisplayId:string;
  /** Enable only when graph and schema belong to the same validated V3 workspace. */
  allowIncompleteRelations?:boolean;
  /** Complete citation index if known. Omission means unknown, not an empty index. */
  citationIndex?:readonly unknown[];
  /** Source versions to check citation locators. Omission leaves locators unchecked. */
  sourceVersions?:readonly unknown[];
  invalidatedTargets?:readonly DisplayTarget[];
  sessionRevealedLayerIds?:ReadonlySet<string>;
  sessionHiddenLayerIds?:ReadonlySet<string>;
  visibleNodeDisplayIds?:ReadonlySet<string>;
  visibleRelationDisplayIds?:ReadonlySet<string>;
}
export interface CrossLayerEndpoint {
  nodeDisplayId:string;entityId:string;layerId:string;
  branches:{branchId:string;role:string;participantId:string}[];
}
export type CrossLayerLocatorCheck={state:'not-checked'|'invalid'|'verified'|'needs-relocation'|'unavailable';reason:string};
export interface CrossLayerEvidence {
  index:{state:'provided'}|{state:'not-provided'|'invalid';reason:string};
  /** Raw citation references remain unchanged; verified concerns the locator, not the historical claim. */
  citations:{reference:unknown;locatorCheck:CrossLayerLocatorCheck}[]|null;
}
export interface CrossLayerRelationCandidate {
  viewId:string;relationDisplayId:string;relationDisplayLayerId:string;
  /** Full current historical relation, including all roles and fields. */
  relation:RelationEntity;
  from:CrossLayerEndpoint;to:CrossLayerEndpoint;
  visibility:{from:boolean;relationDisplay:boolean;to:boolean};
  evidence:CrossLayerEvidence;
}
export interface CrossLayerRelationIssue {
  kind:'node-display'|'relation-display'|'branch';reason:string;
  nodeDisplayId?:string;displayId?:string;branchId?:string;relationId?:string;detail?:string;
}
export interface CrossLayerRelationResult {candidates:CrossLayerRelationCandidate[];issues:CrossLayerRelationIssue[];}

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const id=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const message=(error:unknown)=>error instanceof Error?error.message:String(error);

/**
 * Identify concrete displays participating in the same relation on different layers.
 * This is not a historical binary assertion, a semantic enter/exit mapping, or a
 * navigation choice. Incomplete relations follow the supplied current schema; no
 * permanent storage rule is imposed on future explicitly represented drafts.
 * Hidden displays remain candidates with separate effective visibility flags.
 */
export function queryCrossLayerRelationCandidates(input:CrossLayerRelationQuery):CrossLayerRelationResult {
  if(!input||!id(input.viewId)||!id(input.nodeDisplayId))throw Error('viewId and nodeDisplayId must be non-empty');
  const config=parseAuthoredDisplay(input.config);
  if(!config)throw Error('config must be a supported authored display');
  const graph=input.graph;
  if(!graph||!graph.records||typeof graph.records.get!=='function'||!graph.relations||typeof graph.relations.get!=='function'||
    !graph.sources||typeof graph.sources.get!=='function')throw Error('graph must contain record, relation and source maps');
  if(!input.schema||typeof input.schema.validateRelation!=='function'||typeof input.schema.getRelationType!=='function')
    throw Error('current relation schema is required');
  if(input.allowIncompleteRelations!==undefined&&typeof input.allowIncompleteRelations!=='boolean')
    throw Error('allowIncompleteRelations must be a boolean');
  for(const [name,set] of [['sessionRevealedLayerIds',input.sessionRevealedLayerIds],['sessionHiddenLayerIds',input.sessionHiddenLayerIds],
    ['visibleNodeDisplayIds',input.visibleNodeDisplayIds],['visibleRelationDisplayIds',input.visibleRelationDisplayIds]] as const)
    if(set!==undefined&&(!set||typeof set.has!=='function'))throw Error(`${name} must be a set`);
  if(input.invalidatedTargets!==undefined&&!Array.isArray(input.invalidatedTargets))throw Error('invalidatedTargets must be an array');
  const invalidatedDisplays=new Set<string>(),invalidatedBranches=new Set<string>();
  for(const target of input.invalidatedTargets??[]){
    if(!target||!id(target.displayId)||(target.branchId!==undefined&&!id(target.branchId)))throw Error('invalidated target requires display and optional branch IDs');
    if(target.branchId===undefined)invalidatedDisplays.add(target.displayId);
    else invalidatedBranches.add(JSON.stringify([target.displayId,target.branchId]));
  }
  const layers=new Map(config.layers.map(layer=>[layer.id,layer]));
  const nodes=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  const issues:CrossLayerRelationIssue[]=[],candidates:CrossLayerRelationCandidate[]=[];
  const source=nodes.get(input.nodeDisplayId);
  if(!source)return {candidates,issues:[{kind:'node-display',reason:'node-display-missing',nodeDisplayId:input.nodeDisplayId}]};
  if(!layers.has(source.layerId))return {candidates,issues:[{kind:'node-display',reason:'layer-missing',nodeDisplayId:source.id}]};
  const visibleLayer=(layerId:string)=>{
    const layer=layers.get(layerId);
    return !!layer&&(layer.visible||(input.sessionRevealedLayerIds?.has(layerId)??false))&&!(input.sessionHiddenLayerIds?.has(layerId)??false);
  };
  const visibleNode=(node:{id:string;layerId:string})=>visibleLayer(node.layerId)&&(input.visibleNodeDisplayIds?.has(node.id)??true);
  const evidenceIndex=inspectCitationIndex(input.citationIndex);
  const versions=inspectSourceVersions(input.sourceVersions);

  for(const display of config.relationDisplays){
    if(!display.branches.some(branch=>branch.nodeDisplayId===source.id))continue;
    const ref={kind:'relation-display' as const,displayId:display.id,relationId:display.relationId};
    if(!layers.has(display.layerId)){issues.push({...ref,reason:'layer-missing'});continue;}
    if(invalidatedDisplays.has(display.id)){issues.push({...ref,reason:'requires-reattachment'});continue;}
    const relation=graph.relations.get(display.relationId);
    if(!relation){issues.push({...ref,reason:'relation-missing'});continue;}
    const invalidRelation=relationIssue(relation,display.relationId,graph,input.schema,input.allowIncompleteRelations===true);
    if(invalidRelation){issues.push({...ref,...invalidRelation});continue;}
    const groups=new Map<string,{node:typeof source;branches:CrossLayerEndpoint['branches']}>();
    for(const branch of display.branches){
      const branchRef={kind:'branch' as const,displayId:display.id,branchId:branch.id,relationId:display.relationId,nodeDisplayId:branch.nodeDisplayId};
      const node=nodes.get(branch.nodeDisplayId);
      const reason=invalidatedBranches.has(JSON.stringify([display.id,branch.id]))?'requires-reattachment':
        branchIssue(branch,node,relation,graph,layers,display.layerId);
      if(reason){issues.push({...branchRef,reason});continue;}
      const validNode=node!;
      let group=groups.get(validNode.id);
      if(!group){group={node:validNode,branches:[]};groups.set(validNode.id,group);}
      group.branches.push({branchId:branch.id,role:branch.role,participantId:branch.participantId});
    }
    const from=groups.get(source.id);
    if(!from)continue;
    const endpoint=(group:typeof from):CrossLayerEndpoint=>({nodeDisplayId:group.node.id,entityId:group.node.entityId,
      layerId:group.node.layerId,branches:structuredClone(group.branches)});
    for(const to of groups.values()){
      if(to.node.layerId===source.layerId)continue;
      candidates.push({viewId:input.viewId,relationDisplayId:display.id,relationDisplayLayerId:display.layerId,
        relation:structuredClone(relation),from:endpoint(from),to:endpoint(to),
        visibility:{from:visibleNode(from.node),relationDisplay:visibleLayer(display.layerId)&&
          (input.visibleRelationDisplayIds?.has(display.id)??true),to:visibleNode(to.node)},
        evidence:relationEvidence(evidenceIndex,versions,relation.id,graph)});
    }
  }
  return {candidates,issues};
}

function relationIssue(relation:RelationEntity,key:string,graph:CrossLayerRelationQuery['graph'],schema:CrossLayerRelationQuery['schema'],allowIncomplete:boolean):
  {reason:string;detail?:string}|undefined {
  if(!object(relation)||relation.id!==key||!id(relation.typeId)||!object(relation.roles)||!object(relation.fields))
    return {reason:'relation-invalid',detail:'relation identity, roles or fields are malformed'};
  for(const [role,participants] of Object.entries(relation.roles)){
    if(!id(role)||!Array.isArray(participants)||participants.some(participant=>!id(participant)))
      return {reason:'relation-invalid',detail:`invalid participants for role ${role}`};
    if(new Set(participants).size!==participants.length)return {reason:'relation-invalid',detail:`ambiguous participants for role ${role}`};
    for(const participant of participants){
      const record=graph.records.get(participant);
      if(!record||record.id!==participant)return {reason:'relation-invalid',detail:`missing participant record ${participant}`};
    }
  }
  const type=schema.getRelationType(relation.typeId);
  if(!type)return {reason:'relation-invalid',detail:`unknown relation type ${relation.typeId}`};
  for(const field of type.fields??[]){
    // Ordinary arrays do not acquire reference semantics from their contents.
    if(sourceReferenceKind(field)==='list'){
      const sourceIds=relation.fields[field.id];
      if(sourceIds===undefined||sourceIds===null)continue;
      if(!Array.isArray(sourceIds))return {reason:'relation-invalid',detail:`invalid source-reference ${field.id}`};
      for(const [index,sourceId] of sourceIds.entries()){
        if(!id(sourceId))return {reason:'relation-invalid',detail:`invalid source-reference ${field.id}[${index}]`};
        const source=graph.sources.get(sourceId);
        if(!source||source.id!==sourceId)return {reason:'relation-invalid',detail:`missing source-reference ${field.id}[${index}]: ${sourceId}`};
      }
      continue;
    }
    if(field.dataType!=='record-reference'&&field.dataType!=='source-reference')continue;
    const value=relation.fields[field.id];
    if(value===undefined||value===null||value==='')continue;
    if(typeof value!=='string')return {reason:'relation-invalid',detail:`invalid reference ${field.id}`};
    const target=field.dataType==='source-reference'?graph.sources.get(value):graph.records.get(value);
    if(!target||target.id!==value)return {reason:'relation-invalid',detail:`missing ${field.dataType} ${field.id}: ${value}`};
  }
  try {
    const validation=schema.validateRelation(relation,graph.records,{allowIncomplete});
    if(!validation.ok)return {reason:'relation-invalid',detail:validation.errors.join('; ')};
  }catch(error){return {reason:'relation-invalid',detail:message(error)};}
  return;
}

function branchIssue(branch:AuthoredRelationBranch,node:{entityId:string;layerId:string}|undefined,relation:RelationEntity,
  graph:CrossLayerRelationQuery['graph'],layers:ReadonlyMap<string,unknown>,displayLayerId:string):string|undefined {
  if(!Object.hasOwn(relation.roles,branch.role))return 'role-missing';
  const participants=relation.roles[branch.role];
  if(!Array.isArray(participants))return 'role-invalid';
  const count=participants.filter(participant=>participant===branch.participantId).length;
  if(!count)return 'participant-removed';
  if(count>1)return 'ambiguous-participant';
  if(!node)return 'node-display-missing';
  if(node.entityId!==branch.participantId)return 'node-display-mismatch';
  // An ordinary relation display presents only nodes of its own layer. A display moved to
  // another layer is no longer a valid cross-layer history candidate.
  if(node.layerId!==displayLayerId)return 'relation-display-layer-mismatch';
  if(!layers.has(node.layerId))return 'node-layer-missing';
  const record=graph.records.get(branch.participantId);
  if(!record||record.id!==branch.participantId)return 'record-missing';
  return;
}

type IndexedCitation={id:string;target:{kind:'record'|'relation';id:string};raw:unknown};
type CitationIndex={state:'not-provided'|'invalid';reason:string}|{state:'provided';entries:IndexedCitation[]};
function inspectCitationIndex(raw:readonly unknown[]|undefined):CitationIndex {
  if(raw===undefined)return {state:'not-provided',reason:'citation-index-not-provided'};
  if(!Array.isArray(raw))return {state:'invalid',reason:'citation index must be an array'};
  const entries:IndexedCitation[]=[],seen=new Set<string>();
  for(const [index,item] of raw.entries()){
    if(!object(item)||!id(item.id))return {state:'invalid',reason:`citation ${index} requires an ID`};
    if(!object(item.target)||!['record','relation'].includes(String(item.target.kind))||!id(item.target.id))
      return {state:'invalid',reason:`citation ${item.id} requires a valid target`};
    if(seen.has(item.id))return {state:'invalid',reason:`duplicate citation ID ${item.id}`};
    seen.add(item.id);entries.push({id:item.id,target:{kind:item.target.kind as 'record'|'relation',id:item.target.id},raw:item});
  }
  return {state:'provided',entries};
}
type VersionIndex={state:'not-provided';reason:string}|{state:'invalid';reason:string}|{state:'provided';entries:ReturnType<typeof parseSourceVersions>};
function inspectSourceVersions(raw:readonly unknown[]|undefined):VersionIndex {
  if(raw===undefined)return {state:'not-provided',reason:'source-versions-not-provided'};
  try{return {state:'provided',entries:parseSourceVersions(raw)};}
  catch(error){return {state:'invalid',reason:`invalid source versions: ${message(error)}`};}
}
function relationEvidence(index:CitationIndex,versions:VersionIndex,relationId:string,graph:CrossLayerRelationQuery['graph']):CrossLayerEvidence {
  if(index.state!=='provided')return {index:{state:index.state,reason:index.reason},citations:null};
  return {index:{state:'provided'},citations:index.entries.filter(item=>item.target.kind==='relation'&&item.target.id===relationId).map(item=>{
    let locatorCheck:CrossLayerLocatorCheck;
    try {
      const citation=parseCitation(item.raw);
      const source=graph.sources.get(citation.locator.sourceId);
      if(!source||source.id!==citation.locator.sourceId)locatorCheck={state:'invalid',reason:'citation-source-missing'};
      else if(versions.state==='not-provided')locatorCheck={state:'not-checked',reason:versions.reason};
      else if(versions.state==='invalid')locatorCheck={state:'invalid',reason:versions.reason};
      else {
        // Check the exact bound version; do not silently substitute a newer text.
        const check=resolveCitationEvidence(citation,versions.entries,citation.locator.versionId);
        const reason=check.state==='verified'?'locator-matches-source-version':
          check.check.original.availability!=='available'?check.check.original.availability:check.check.target.highlightReason;
        locatorCheck={state:check.state,reason};
      }
    }catch(error){locatorCheck={state:'invalid',reason:message(error)};}
    return {reference:structuredClone(item.raw),locatorCheck};
  })};
}
