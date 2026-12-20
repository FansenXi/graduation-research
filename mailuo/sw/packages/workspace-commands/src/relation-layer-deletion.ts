import {decodeWorkspaceVersioned,type PortablePackV2,type PortablePackV3} from '../../package-io/src/index.js';
import {AUTHORED_DISPLAY_KEY,ViewEditor,inspectAuthoredDisplay} from '../../view-engine/src/index.js';
import {declaredSourceIds} from '../../core-model/src/source-references.js';
import {assertDeletionReferences} from './deletion-references.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';
import {sameValue} from './value-equality.js';
import {planStructuralViewChange} from './structural-view-plan.js';

type Workspace=PortablePackV2|PortablePackV3;
export interface RelationLayerDeletionOperation {
  type:'relation.layer.delete';viewId:string;displayId:string;expectedRelationRevision:number;expectedPreviewSha256?:string;
}
export interface RelationLayerDeletionBlocker {kind:string;message:string;resource?:string;}
export interface RelationLayerDeletionRetention {kind:'display'|'unscoped-view'|'resource';viewId?:string;viewLabel?:string;
  displayId?:string;layerId?:string;layerLabel?:string;resource?:string;}
export interface RelationLayerDeletionPreview {
  format:'mailuo-relation-layer-deletion-preview';version:1;operation:RelationLayerDeletionOperation;baseline:Workspace;candidate:Workspace;
  previewSha256:string;mode:'delete-relation'|'remove-layer-displays'|'unavailable';relationId?:string;relationLabel?:string;
  viewId?:string;viewLabel?:string;layerId?:string;layerLabel?:string;displayIds:string[];
  branches:{displayId:string;branchId:string;role:string;participantId:string;nodeDisplayId:string}[];
  endpoints:{id:string;label:string}[];citations:{citationId:string;action:'remove'|'retain';sourceIds:string[]}[];
  preservedSources:{id:string;label:string}[];retainedBy:RelationLayerDeletionRetention[];blockers:RelationLayerDeletionBlocker[];canCommit:boolean;
}
export interface RelationLayerDeletionHistory {
  format:'mailuo-relation-layer-deletion-history';version:1;before:Workspace;after:Workspace;operation:RelationLayerDeletionOperation;
}

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const label=(value:unknown,id:string)=>text(value)?value:id;
function requireJson(value:unknown,path='value',seen=new Set<object>()):void{
  if(value===null||typeof value==='string'||typeof value==='boolean')return;
  if(typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0))return;
  if(!value||typeof value!=='object'||seen.has(value))throw Error(`${path} is not a preservable JSON value`);
  const proto=Object.getPrototypeOf(value);
  if(!Array.isArray(value)&&proto!==Object.prototype&&proto!==null)throw Error(`${path} is not a JSON object`);
  if(Object.getOwnPropertySymbols(value).length)throw Error(`${path} contains a symbol`);
  for(const [key,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))){
    if(Array.isArray(value)&&key==='length')continue;
    if(!descriptor.enumerable||!Object.hasOwn(descriptor,'value'))throw Error(`${path} has a non-data property`);
  }
  seen.add(value);
  if(Array.isArray(value)){
    for(const key of Object.keys(value))if(!/^(0|[1-9]\d*)$/.test(key)||Number(key)>=value.length)throw Error(`${path} has an unsupported array property`);
    for(let i=0;i<value.length;i++){if(!Object.hasOwn(value,String(i)))throw Error(`${path} has an array hole`);requireJson(value[i],`${path}[${i}]`,seen);}
  }else for(const [key,item] of Object.entries(value))requireJson(item,`${path}.${key}`,seen);
  seen.delete(value);
}
function validOperation(value:unknown):asserts value is RelationLayerDeletionOperation{
  requireJson(value,'operation');
  if(!object(value)||value.type!=='relation.layer.delete'||
    Object.keys(value).some(key=>!['type','viewId','displayId','expectedRelationRevision','expectedPreviewSha256'].includes(key))||
    !text(value.viewId)||!text(value.displayId)||!Number.isSafeInteger(value.expectedRelationRevision)||Number(value.expectedRelationRevision)<0||
    value.expectedPreviewSha256!==undefined&&(typeof value.expectedPreviewSha256!=='string'||!/^[0-9a-f]{64}$/.test(value.expectedPreviewSha256)))
    throw Error('invalid relation layer deletion operation');
}
function citationSources(citation:Record<string,unknown>):string[]{
  return [...new Set([citation.locator,citation.originalLocator,...(Array.isArray(citation.history)?citation.history:[])]
    .flatMap(locator=>object(locator)&&text(locator.sourceId)?[locator.sourceId]:[]))];
}
const relationDisplayKeys=new Set(['id','relationId','layerId','branches','mailuoVisibleSemanticIds']);
const relationBranchKeys=new Set(['id','role','nodeDisplayId','participantId','semanticId']);
const edgeDisplayKeys=new Set(['displayId','style','branches']);
const edgeBranchKeys=new Set(['branchId','style']);
const edgeStyleKeys=new Set(['line','widthPx','color','lightness','opacity','name','direction','roleLabels']);
const widthMappingKeys=new Set(['fieldId','domain','rangePx','fallback']);
/**
 * Deleting a relation display also drops its authored edge style block. Unknown
 * extension data inside either object would be destroyed by that removal, so it
 * must be surfaced as a blocker instead of silently discarded.
 */
function opaqueRemovedRelationData(styles:unknown,selected:readonly object[]):string[]{
  const paths:string[]=[],unknown=(value:Record<string,unknown>,allowed:ReadonlySet<string>,path:string)=>{
    for(const key of Object.keys(value))if(!allowed.has(key))paths.push(`${path}.${key}`);
  };
  for(const display of selected.map(item=>item as Record<string,unknown>)){
    unknown(display,relationDisplayKeys,`relationDisplay ${display.id}`);
    for(const [index,branch] of (Array.isArray(display.branches)?display.branches:[]).entries()){
      if(!object(branch))continue;
      unknown(branch,relationBranchKeys,`relationDisplay ${display.id}.branches[${index}]`);
    }
  }
  const edge=object(styles)&&object(styles.edge)?styles.edge:undefined;
  const displays=Array.isArray(edge?.displays)?edge.displays:[];
  const ids=new Set(selected.map(item=>(item as Record<string,unknown>).id));
  for(const [index,display] of displays.entries()){
    if(!object(display)||!ids.has(display.displayId))continue;
    const path=`authoredStyles.edge.displays[${index}]`;
    unknown(display,edgeDisplayKeys,path);
    if(object(display.style)){
      unknown(display.style,edgeStyleKeys,`${path}.style`);
      if(object(display.style.widthPx))unknown(display.style.widthPx,widthMappingKeys,`${path}.style.widthPx`);
    }
    for(const [branchIndex,branch] of (Array.isArray(display.branches)?display.branches:[]).entries()){
      if(!object(branch))continue;
      const branchPath=`${path}.branches[${branchIndex}]`;
      unknown(branch,edgeBranchKeys,branchPath);
      if(object(branch.style)){
        unknown(branch.style,edgeStyleKeys,`${branchPath}.style`);
        if(object(branch.style.widthPx))unknown(branch.style.widthPx,widthMappingKeys,`${branchPath}.style.widthPx`);
      }
    }
  }
  return paths;
}

/** Preview removes only authored displays of the selected relation in this one view and layer. */
export async function previewRelationLayerDeletion(input:unknown,operation:RelationLayerDeletionOperation):Promise<RelationLayerDeletionPreview>{
  requireJson(input,'workspace');validOperation(operation);
  const captured=structuredClone(input),op=structuredClone(operation);
  const decoded=await decodeWorkspaceVersioned(JSON.stringify(captured)),raw=decoded.raw;
  const reviewed={type:op.type,viewId:op.viewId,displayId:op.displayId,expectedRelationRevision:op.expectedRelationRevision};
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['mailuo-relation-layer-deletion-preview',1,captured,reviewed])));
  const previewSha256=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  if(!sameValue(input,captured)||!sameValue(operation,op))throw Error('relation deletion preview is stale: input changed');
  const plan:RelationLayerDeletionPreview={format:'mailuo-relation-layer-deletion-preview',version:1,operation:op,baseline:raw,
    candidate:structuredClone(raw),previewSha256,mode:'unavailable',displayIds:[],branches:[],endpoints:[],citations:[],
    preservedSources:[],retainedBy:[],blockers:[],canCommit:false};
  const block=(kind:string,message:string)=>{plan.blockers.push({kind,message});return plan;};
  if(op.expectedPreviewSha256!==undefined&&op.expectedPreviewSha256!==previewSha256)
    return block('stale-preview','workspace or operation changed since preview');
  const snapshot=decoded.editor.snapshot,view=decoded.views.find(item=>item.id===op.viewId);
  if(!view)return block('view-missing','view does not exist');
  const inspected=inspectAuthoredDisplay(view);
  if(inspected.status!=='authored')return block('view-unsupported','view has no editable authored displays');
  const selected=inspected.config.relationDisplays.find(item=>item.id===op.displayId);
  if(!selected)return block('display-missing','relation display does not exist');
  const relation=snapshot.relations.get(selected.relationId);
  if(!relation)return block('relation-missing','relation does not exist');
  if((relation.revision??0)!==op.expectedRelationRevision)return block('stale-revision','relation revision changed');
  if(!inspected.config.layers.some(item=>item.id===selected.layerId))return block('layer-missing','relation display layer does not exist');
  const selectedDisplays=inspected.config.relationDisplays.filter(item=>item.relationId===relation.id&&item.layerId===selected.layerId);
  const displayIds=new Set(selectedDisplays.map(item=>item.id));
  plan.relationId=relation.id;plan.relationLabel=label(relation.fields.alias,relation.typeId);
  plan.viewId=view.id;plan.viewLabel=label(view.label,view.id);plan.layerId=selected.layerId;
  plan.layerLabel=label(inspected.config.layers.find(item=>item.id===selected.layerId)?.name,selected.layerId);
  plan.displayIds=[...displayIds];
  plan.branches=selectedDisplays.flatMap(display=>display.branches.map(branch=>({displayId:display.id,branchId:branch.id,
    role:branch.role,participantId:branch.participantId,nodeDisplayId:branch.nodeDisplayId})));
  plan.endpoints=[...new Set(Object.values(relation.roles).flat())].map(id=>({id,label:label(snapshot.records.get(id)?.fields.name,id)}));
  const marker=raw.mailuoLocalSnapshot;
  if(object(marker)&&marker.format==='mailuo-local-snapshot-session')plan.blockers.push({kind:'named-snapshot',message:'restore named snapshot before editing'});
  for(const other of decoded.views){
    const otherConfig=inspectAuthoredDisplay(other);
    if(otherConfig.status!=='authored'){
      if(other.id!==view.id)plan.retainedBy.push({kind:'unscoped-view',viewId:other.id,viewLabel:label(other.label,other.id)});
      continue;
    }
    for(const display of otherConfig.config.relationDisplays)if(display.relationId===relation.id&&
      (other.id!==view.id||!displayIds.has(display.id)))
      plan.retainedBy.push({kind:'display',viewId:other.id,viewLabel:label(other.label,other.id),displayId:display.id,layerId:display.layerId,
        layerLabel:label(otherConfig.config.layers.find(layer=>layer.id===display.layerId)?.name,display.layerId)});
  }
  const candidate=structuredClone(raw),nextConfig={...inspected.config,
    relationDisplays:inspected.config.relationDisplays.filter(item=>!displayIds.has(item.id))};
  const edits:{type:'view.setting';key:string;value:unknown}[]=[{type:'view.setting',key:AUTHORED_DISPLAY_KEY,value:nextConfig}];
  const viewEditor=new ViewEditor(view);viewEditor.transact(edits,snapshot);
  candidate.views=candidate.views.map(item=>item.id===view.id?viewEditor.view:item);
  const structural=planStructuralViewChange(raw as unknown as Record<string,unknown>,candidate as unknown as Record<string,unknown>,view.id);
  for(const message of structural.blockers)plan.blockers.push({kind:'opaque-resource',message,resource:message});
  const removedOpaque=opaqueRemovedRelationData((view as unknown as Record<string,unknown>).authoredStyles,selectedDisplays);
  for(const path of removedOpaque)plan.blockers.push({kind:'opaque-resource',
    message:`removing this relation would discard unknown data at ${path}`,resource:path});
  const branchIds=new Set(plan.branches.map(item=>item.branchId));
  const scopedIds=new Map([[view.id,new Set([...displayIds,...branchIds])]]);
  for(const resource of opaqueDeletionReferences(raw as unknown as Record<string,unknown>,candidate as unknown as Record<string,unknown>,
    new Set(),scopedIds,branchIds,displayIds,''))
    plan.blockers.push({kind:'opaque-resource',message:'a remaining resource refers to a removed display or branch',resource});

  const rawCitations=Array.isArray(raw.citations)?raw.citations:[],counts=new Map<string,number>();
  for(const item of rawCitations)if(object(item)&&text(item.id))counts.set(item.id,(counts.get(item.id)??0)+1);
  const directIndices=new Set(rawCitations.flatMap((item,index)=>
    object(item)&&object(item.target)&&item.target.kind==='relation'&&item.target.id===relation.id?[index]:[]));
  const direct=rawCitations.filter((_,index)=>directIndices.has(index)) as Record<string,unknown>[];
  const relatedIds=new Set(direct.flatMap(item=>text(item.id)?[item.id]:[]));
  const hypothetical=structuredClone(candidate);
  hypothetical.relations=hypothetical.relations.filter(item=>item.id!==relation.id);
  if(Array.isArray(hypothetical.citations))hypothetical.citations=hypothetical.citations.filter((_,index)=>!directIndices.has(index));
  const withoutRelation={...snapshot,relations:new Map(snapshot.relations)};withoutRelation.relations.delete(relation.id);
  try{assertDeletionReferences(hypothetical as unknown as Record<string,unknown>,withoutRelation,[{type:'relation.delete',id:relation.id}]);}
  catch(error){plan.retainedBy.push({kind:'resource',resource:error instanceof Error?error.message:String(error)});}
  for(const resource of opaqueDeletionReferences(raw as unknown as Record<string,unknown>,hypothetical as unknown as Record<string,unknown>,
    new Set([relation.id]),new Map(),new Set(),new Set([relation.id,...relatedIds]),'',relatedIds))
    plan.retainedBy.push({kind:'resource',resource});
  plan.mode=plan.retainedBy.length?'remove-layer-displays':'delete-relation';
  plan.citations=direct.map(item=>({citationId:text(item.id)?item.id:'unknown',action:plan.mode==='delete-relation'?'remove':'retain',sourceIds:citationSources(item)}));
  for(const item of direct)if(!text(item.id)||counts.get(item.id)!==1)
    plan.blockers.push({kind:'citation-identity',message:'a direct citation lacks a unique identity'});
  if(plan.mode==='delete-relation'){
    try{decoded.editor.transact([{type:'relation.delete',id:relation.id,expectedRevision:op.expectedRelationRevision}]);}
    catch(error){plan.blockers.push({kind:'graph-reference',message:error instanceof Error?error.message:String(error)});}
    candidate.relations=hypothetical.relations;
    if(Array.isArray(candidate.citations))candidate.citations=hypothetical.citations;
  }
  const sources=new Set(plan.citations.flatMap(item=>item.sourceIds));
  for(const id of declaredSourceIds(relation.fields,decoded.editor.schema.getRelationType(relation.typeId)?.fields??[]))sources.add(id);
  plan.preservedSources=[...sources].map(id=>({id,label:snapshot.sources.has(id)?label(snapshot.sources.get(id)?.title,id):`找不到来源：${id}`}));
  plan.candidate=candidate;plan.canCommit=!plan.blockers.length;return plan;
}

export function publicRelationLayerDeletionPreview(plan:RelationLayerDeletionPreview){
  const {baseline:_,candidate:__,...summary}=plan;return structuredClone(summary);
}
export async function stageRelationLayerDeletion(input:unknown,preview:RelationLayerDeletionPreview){
  requireJson(input,'workspace');requireJson(preview,'relation deletion preview');
  if(!sameValue(input,preview?.baseline))throw Error('relation deletion preview is stale: workspace changed');
  const captured=structuredClone(input),provided=structuredClone(preview),plan=await previewRelationLayerDeletion(captured,provided.operation);
  if(!sameValue(plan,provided))throw Error('relation deletion preview changed');
  if(!plan.canCommit||!plan.viewId||!plan.relationId)throw Error('relation deletion preview has unresolved conflicts');
  const checked=(await decodeWorkspaceVersioned(JSON.stringify(plan.candidate))).raw;
  if(!sameValue(input,captured)||!sameValue(preview,provided))throw Error('relation deletion preview is stale: input changed');
  const beforeView=plan.baseline.views.find(item=>item.id===plan.viewId),afterView=checked.views.find(item=>item.id===plan.viewId);
  const changes:unknown[]=[{kind:'view',id:plan.viewId,before:{present:true,value:structuredClone(beforeView)},after:{present:true,value:structuredClone(afterView)}}];
  if(plan.mode==='delete-relation'){
    const relation=plan.baseline.relations.find(item=>item.id===plan.relationId);
    changes.unshift({kind:'relation',id:plan.relationId,before:{present:true,value:structuredClone(relation)},after:{present:false}});
    for(const citation of plan.citations){const value=(plan.baseline.citations??[]).find(item=>object(item)&&item.id===citation.citationId);
      changes.push({kind:'citation',id:citation.citationId,before:{present:true,value:structuredClone(value)},after:{present:false}});}
  }
  const history:RelationLayerDeletionHistory={format:'mailuo-relation-layer-deletion-history',version:1,before:structuredClone(plan.baseline),
    after:structuredClone(checked),operation:structuredClone(plan.operation)};
  return {workspace:checked,changes,history};
}
async function restore(input:unknown,history:RelationLayerDeletionHistory,direction:'undo'|'redo'){
  requireJson(input,'workspace');requireJson(history,'history');
  if(!history||history.format!=='mailuo-relation-layer-deletion-history'||history.version!==1)throw Error('invalid relation deletion history');
  const captured=structuredClone(input),stored=structuredClone(history),expected=direction==='undo'?stored.after:stored.before;
  if(!sameValue(captured,expected))throw Error('relation deletion history is stale: workspace changed');
  const plan=await previewRelationLayerDeletion(stored.before,stored.operation),replay=await stageRelationLayerDeletion(stored.before,plan);
  if(!sameValue(replay.workspace,stored.after))throw Error('relation deletion history was altered');
  if(!sameValue(input,captured)||!sameValue(history,stored))throw Error('relation deletion history is stale: input changed');
  return structuredClone(direction==='undo'?stored.before:stored.after);
}
export const undoRelationLayerDeletion=(input:unknown,history:RelationLayerDeletionHistory)=>restore(input,history,'undo');
export const redoRelationLayerDeletion=(input:unknown,history:RelationLayerDeletionHistory)=>restore(input,history,'redo');
