import {preserveTopicSides} from '../../view-engine/src/topic-sides.js';
import {retainTopicParents} from '../../view-engine/src/topic-integrity.js';
import type {ViewDefinition} from '../../core-model/src/index.js';
import {declaredSourceIds} from '../../core-model/src/source-references.js';
import {readFieldSources} from '../../core-model/src/field-sources.js';
import {importWorkspaceJson} from '../../package-io/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,inspectAuthoredDisplay} from '../../view-engine/src/index.js';
import {parseResearchContextDocuments} from '../../context-engine/src/index.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';
import {planRecordSeparationRemoval} from './record-separation.js';
import {planStructuralViewChange} from './structural-view-plan.js';
import {sameValue} from './value-equality.js';

export interface NodeDeletionOperation {type:'record.delete-linked';id:string;expectedRevision?:number;}
export type NodeDeletionBlocker =
  | {kind:'role-cardinality';relationId:string;role:string;minimum:number;remaining:number}
  | {kind:'citation-target';citationId:string}
  | {kind:'citation-identity';citationId:string;message:string}
  | {kind:'field-reference';ownerKind:'record'|'relation';ownerId:string;fieldId:string}
  | {kind:'ambiguous-relation-shape';relationId:string}
  | {kind:'opaque-resource';resource:string}
  | {kind:'resource-reference';message:string};
export interface NodeDeletionRelation {
  relationId:string;label:string;action:'delete'|'update'|'ambiguous';removedRoles:string[];remainingParticipantIds:string[];
  remainingParticipants:{id:string;label:string}[];
}
export interface NodeDeletionView {
  viewId:string;label:string;nodeDisplayIds:string[];
  nodes:{id:string;layerId:string;layerName:string}[];
  branches:{displayId:string;branchId:string;layerId:string;layerName:string}[];
  transitionIds:string[];
}
export interface NodeDeletionCitation {citationId:string;target:{kind:'record'|'relation';id:string};sourceIds:string[];citation:Record<string,unknown>;}
export interface NodeDeletionFieldReference {ownerKind:'record'|'relation';ownerId:string;fieldId:string;}
export interface NodeDeletionSource {id:string;label:string;}
export interface NodeDeletionPreview {
  operation:NodeDeletionOperation;recordId:string;recordLabel:string;
  relations:NodeDeletionRelation[];relatedNodes:{id:string;label:string}[];views:NodeDeletionView[];
  citations:NodeDeletionCitation[];fieldReferences:NodeDeletionFieldReference[];preservedSources:NodeDeletionSource[];missingSourceIds:string[];blockers:NodeDeletionBlocker[];canCommit:boolean;
  separationPairs:string[][];
  fieldSources:{fieldId:string;sourceIds:string[]}[];
  /** Private baseline for a staged commit; never needed in a CLI preview. */
  baseline:Record<string,unknown>;
  operations:unknown[];
}

function isObject(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v);}
function label(value:unknown,fallback:string):string{return typeof value==='string'&&value.trim()?value:fallback;}

/** Build a plan without touching input, histories, sources or citations. */
export function planNodeDeletion(input:unknown,operation:NodeDeletionOperation):NodeDeletionPreview{
  if(!isObject(input)||input.format!=='mailuo-workspace')throw Error('expected a mailuo-workspace');
  if(input.formatVersion!=='0.5.1')throw Error('node deletion planner requires a validated 0.5.1 workspace');
  const imported=importWorkspaceJson(JSON.stringify(input),'node-deletion');
  return planNodeDeletionFromImported(input,operation,imported,false);
}

/** Caller must validate the full V3 workspace before supplying its imported graph. */
export function planNodeDeletionFromImported(input:Record<string,unknown>,operation:NodeDeletionOperation,
  imported:ReturnType<typeof importWorkspaceJson>,allowIncomplete:boolean):NodeDeletionPreview{
  if(!operation||operation.type!=='record.delete-linked'||typeof operation.id!=='string'||!operation.id.trim())throw Error('invalid node deletion operation');
  if(Object.keys(operation).some(key=>!['type','id','expectedRevision'].includes(key)))throw Error('unsupported node deletion option');
  if(operation.expectedRevision!==undefined&&(!Number.isSafeInteger(operation.expectedRevision)||operation.expectedRevision<0))throw Error('invalid expected record revision');
  const {editor,views}=imported;
  const graph=editor.snapshot,schema=editor.schema,record=graph.records.get(operation.id);
  if(!record)throw Error(`missing record ${operation.id}`);
  if(operation.expectedRevision!==undefined&&(record.revision??0)!==operation.expectedRevision)throw Error('stale record revision');
  const blockers:NodeDeletionBlocker[]=[],relations:NodeDeletionRelation[]=[],graphOps:unknown[]=[],deletedRelationIds=new Set<string>();
  for(const relation of graph.relations.values()){
    const removedRoles=Object.entries(relation.roles).filter(([,ids])=>ids.includes(record.id)).map(([role])=>role);
    if(!removedRoles.length)continue;
    const roles=Object.fromEntries(Object.entries(relation.roles).map(([role,ids])=>[role,ids.filter(id=>id!==record.id)]));
    const type=schema.getRelationType(relation.typeId);
    if(!type)throw Error(`missing relation type ${relation.typeId}`);
    const definedRoles=Object.keys(type.roles),assignments=Object.values(relation.roles).reduce((count,ids)=>count+ids.length,0);
    const binary=definedRoles.length===2&&definedRoles.every(role=>(relation.roles[role]??[]).length===1);
    const action:NodeDeletionRelation['action']=binary?'delete':definedRoles.length>=3||assignments>=3?'update':'ambiguous';
    if(action==='ambiguous')blockers.push({kind:'ambiguous-relation-shape',relationId:relation.id});
    for(const role of action==='update'?removedRoles:[]){
      const min=type.roles[role]?.min;
      if(!allowIncomplete&&min!==undefined&&roles[role]!.length<min)blockers.push({kind:'role-cardinality',relationId:relation.id,role,minimum:min,remaining:roles[role]!.length});
    }
    const remainingParticipantIds=[...new Set(Object.values(roles).flat())];
    relations.push({relationId:relation.id,label:label(relation.fields.alias,relation.typeId),action,removedRoles,remainingParticipantIds,
      remainingParticipants:remainingParticipantIds.map(id=>({id,label:label(graph.records.get(id)?.fields.name,id)}))});
    if(action==='delete'){
      deletedRelationIds.add(relation.id);graphOps.push({type:'relation.delete',id:relation.id,expectedRevision:relation.revision??0});
    }else if(action==='update'){
      const value={...structuredClone(relation),roles};
      if(allowIncomplete){
        const missing=Object.entries(type.roles).flatMap(([role,rule])=>{
          const actual=roles[role]?.length??0;return actual<rule.min?[{role,minimum:rule.min,actual}]:[];
        });
        if(missing.length)value.mailuoRelationCompletion={format:'mailuo-relation-completion',version:1,status:'incomplete',missing};
        else delete value.mailuoRelationCompletion;
      }
      graphOps.push({type:'relation.upsert',expectedRevision:relation.revision??0,value});
    }
  }
  const fieldReferences:NodeDeletionFieldReference[]=[];
  for(const owner of graph.records.values()){
    if(owner.id===record.id)continue;
    const value=structuredClone(owner);let changed=false;
    for(const field of schema.getRecordType(owner.typeId)?.fields??[])if(field.dataType==='record-reference'&&owner.fields[field.id]===record.id){
      if(field.required)blockers.push({kind:'field-reference',ownerKind:'record',ownerId:owner.id,fieldId:field.id});
      else{delete value.fields[field.id];changed=true;fieldReferences.push({ownerKind:'record',ownerId:owner.id,fieldId:field.id});}
    }
    if(changed)graphOps.push({type:'record.upsert',expectedRevision:owner.revision??0,value});
  }
  for(const owner of graph.relations.values())if(!deletedRelationIds.has(owner.id)){
    const existing=graphOps.find(op=>isObject(op)&&op.type==='relation.upsert'&&isObject(op.value)&&op.value.id===owner.id);
    const value=existing&&isObject(existing)&&isObject(existing.value)?existing.value:structuredClone(owner);let changed=false;
    for(const field of schema.getRelationType(owner.typeId)?.fields??[])if(field.dataType==='record-reference'&&owner.fields[field.id]===record.id){
      if(field.required)blockers.push({kind:'field-reference',ownerKind:'relation',ownerId:owner.id,fieldId:field.id});
      else{delete (value.fields as Record<string,unknown>)[field.id];changed=true;fieldReferences.push({ownerKind:'relation',ownerId:owner.id,fieldId:field.id});}
    }
    if(changed&&!existing)graphOps.push({type:'relation.upsert',expectedRevision:owner.revision??0,value});
  }
  if(input.citations!==undefined&&!Array.isArray(input.citations))throw Error('workspace.citations must be an array');
  const rawCitations=(input.citations??[]) as unknown[],citationCounts=new Map<string,number>();
  for(const item of rawCitations)if(isObject(item)&&typeof item.id==='string')citationCounts.set(item.id,(citationCounts.get(item.id)??0)+1);
  const citations:NodeDeletionCitation[]=[],removedCitationIndexes=new Set<number>();
  for(const [index,citation] of rawCitations.entries())if(isObject(citation)&&isObject(citation.target)&&
    (citation.target.kind==='record'&&citation.target.id===record.id||citation.target.kind==='relation'&&typeof citation.target.id==='string'&&deletedRelationIds.has(citation.target.id))){
    const citationId=typeof citation.id==='string'&&citation.id.trim()?citation.id:undefined;
    if(!citationId||citationCounts.get(citationId)!==1){blockers.push({kind:'citation-identity',citationId:citationId??'unknown',message:'direct citation lacks a unique identity'});continue;}
    const locators=[citation.locator,citation.originalLocator,...(Array.isArray(citation.history)?citation.history:[])];
    const sourceIds=[...new Set(locators.flatMap(locator=>isObject(locator)&&typeof locator.sourceId==='string'?[locator.sourceId]:[]))];
    citations.push({citationId,target:structuredClone(citation.target) as NodeDeletionCitation['target'],sourceIds,citation:structuredClone(citation)});
    removedCitationIndexes.add(index);
  }
  const relevantSourceIds=new Set(citations.flatMap(item=>item.sourceIds));
  const fieldSources=record.mailuoFieldSources===undefined?[]:readFieldSources(record.mailuoFieldSources,schema.getRecordType(record.typeId)?.fields??[])?.fields;
  if(!fieldSources)blockers.push({kind:'opaque-resource',resource:'字段文献关联包含无法识别的数据'});
  for(const entry of fieldSources??[])for(const id of entry.sourceIds)relevantSourceIds.add(id);
  const collectSources=(fields:readonly {id:string;dataType:string}[],values:Record<string,unknown>)=>{
    for(const id of declaredSourceIds(values,fields))relevantSourceIds.add(id);
  };
  collectSources(schema.getRecordType(record.typeId)?.fields??[],record.fields);
  for(const effect of relations){
    const relation=graph.relations.get(effect.relationId);
    if(relation)collectSources(schema.getRelationType(relation.typeId)?.fields??[],relation.fields);
  }
  const preservedSources=[...relevantSourceIds].filter(id=>graph.sources.has(id)).map(id=>({id,label:label(graph.sources.get(id)?.title,id)}));
  const missingSourceIds=[...relevantSourceIds].filter(id=>!graph.sources.has(id));
  if(input.contexts!==undefined){
    try{parseResearchContextDocuments(input.contexts,{recordIds:new Set([...graph.records.keys()].filter(id=>id!==record.id)),
      relationIds:new Set([...graph.relations.keys()].filter(id=>!deletedRelationIds.has(id))),sourceIds:new Set(graph.sources.keys())});}
    catch(error){blockers.push({kind:'resource-reference',message:`研究语境仍有引用。${error instanceof Error?error.message:String(error)}`});}
  }
  const affectedEntityIds=new Set([record.id,...deletedRelationIds]);
  const removedCitationIds=new Set(citations.map(item=>item.citationId));
  const nonBranchIds=new Set([...affectedEntityIds,...removedCitationIds]),allBranchIds=new Set<string>();
  const removedIdsByView=new Map<string,Set<string>>();
  const plannedViews=new Map<string,ViewDefinition>();
  const viewOps:unknown[]=[],affectedViews:NodeDeletionView[]=[];
  for(const view of views){
    const inspection=inspectAuthoredDisplay(view),edits:unknown[]=[];
    const removedIds=new Set<string>(),removedDisplays=new Set<string>(),branches:NodeDeletionView['branches']=[],transitionIds:string[]=[];
    let nodes:NodeDeletionView['nodes']=[];
    if(inspection.status==='authored'){
      const config=inspection.config,layers=new Map(config.layers.map(layer=>[layer.id,layer.name]));
      nodes=config.nodeDisplays.filter(node=>node.entityId===record.id).map(node=>({id:node.id,layerId:node.layerId,layerName:layers.get(node.layerId)??node.layerId}));
      nodes.forEach(node=>removedIds.add(node.id));
      const nextDisplays=config.relationDisplays.flatMap(display=>{
        if(deletedRelationIds.has(display.relationId)){
          removedDisplays.add(display.id);
          for(const branch of display.branches)branches.push({displayId:display.id,branchId:branch.id,layerId:display.layerId,layerName:layers.get(display.layerId)??display.layerId});
          return [];
        }
        return [{...display,branches:display.branches.filter(branch=>{
        if(branch.participantId!==record.id&&!removedIds.has(branch.nodeDisplayId))return true;
        branches.push({displayId:display.id,branchId:branch.id,layerId:display.layerId,layerName:layers.get(display.layerId)??display.layerId});return false;
        })}];
      });
      const transitions=config.transitions?.filter(route=>{
        if(!removedIds.has(route.upperNodeDisplayId)&&!removedIds.has(route.lowerNodeDisplayId))return true;
        transitionIds.push(route.id);return false;
      });
      if(removedIds.size||removedDisplays.size||branches.length||transitionIds.length){
        edits.push({type:'view.setting',key:AUTHORED_DISPLAY_KEY,value:{...config,nodeDisplays:preserveTopicSides(config.nodeDisplays,retainTopicParents(config.nodeDisplays.filter(node=>!removedIds.has(node.id))),config.layers),
          relationDisplays:nextDisplays,...(transitions?{transitions}:{})}});
      }
    }
    const viewRemovedIds=new Set([...removedIds,...removedDisplays,...branches.map(item=>item.branchId),...transitionIds]);
    removedIdsByView.set(view.id,viewRemovedIds);
    for(const id of [...removedIds,...removedDisplays,...transitionIds])nonBranchIds.add(id);
    for(const branch of branches)allBranchIds.add(branch.branchId);
    if(Object.hasOwn(view.positions,record.id))edits.push({type:'position.remove',id:record.id});
    if(edits.length){
      viewOps.push({type:'view.edit',viewId:view.id,operations:edits});
      affectedViews.push({viewId:view.id,label:label(view.label,view.id),nodeDisplayIds:nodes.map(node=>node.id),nodes,branches,transitionIds});
      const next=structuredClone(view);
      for(const edit of edits){
        if(!isObject(edit))throw Error('invalid planned view edit');
        if(edit.type==='view.setting'&&typeof edit.key==='string')next[edit.key]=structuredClone(edit.value);
        else if(edit.type==='position.remove'&&typeof edit.id==='string')delete next.positions[edit.id];
        else throw Error('unsupported planned view edit');
      }
      plannedViews.set(view.id,next);
    }
  }
  // Scan the complete proposed result. The candidate never replaces the input or its history.
  const candidate=structuredClone(input);
  let separationPairs:string[][]=[];
  try{
    const planned=planRecordSeparationRemoval(input.mailuoRecordSeparation,new Set(graph.records.keys()),new Set([record.id]));
    separationPairs=planned.removed;if(planned.changed)candidate.mailuoRecordSeparation=planned.value;
  }catch(error){blockers.push({kind:'resource-reference',message:error instanceof Error?error.message:String(error)});}
  const recordUpdates=new Map<string,unknown>();
  for(const raw of graphOps)if(isObject(raw)&&raw.type==='record.upsert'&&isObject(raw.value)&&typeof raw.value.id==='string')recordUpdates.set(raw.value.id,raw.value);
  candidate.records=(candidate.records as {id:string}[]).filter(item=>item.id!==record.id).map(item=>recordUpdates.get(item.id)??item);
  if(Array.isArray(candidate.citations))candidate.citations=candidate.citations.filter((_,index)=>!removedCitationIndexes.has(index));
  const updates=new Map<string,unknown>();
  for(const raw of graphOps)if(isObject(raw)&&raw.type==='relation.upsert'&&isObject(raw.value)&&typeof raw.value.id==='string')
    updates.set(raw.value.id,raw.value);
  candidate.relations=(candidate.relations as {id:string}[]).filter(item=>!deletedRelationIds.has(item.id)).map(item=>updates.get(item.id)??item);
  if(Array.isArray(candidate.views))candidate.views=candidate.views.map(item=>isObject(item)&&typeof item.id==='string'?plannedViews.get(item.id)??item:item);
  for(const [viewId] of plannedViews){
    const plan=planStructuralViewChange(input,candidate,viewId);
    for(const message of plan.blockers)blockers.push({kind:'opaque-resource',resource:message});
    const view=(candidate.views as ViewDefinition[]).find(item=>item.id===viewId),batch=viewOps.find(item=>isObject(item)&&item.type==='view.edit'&&item.viewId===viewId);
    if(view&&isObject(batch)&&Array.isArray(batch.operations)){
      const style=batch.operations.find((item:unknown)=>isObject(item)&&item.type==='view.setting'&&item.key===AUTHORED_STYLES_KEY);
      if(style&&isObject(style))style.value=structuredClone(view[AUTHORED_STYLES_KEY]);
      else if(!sameValue(view[AUTHORED_STYLES_KEY],views.find(item=>item.id===viewId)?.[AUTHORED_STYLES_KEY]))
        batch.operations.push({type:'view.setting',key:AUTHORED_STYLES_KEY,value:structuredClone(view[AUTHORED_STYLES_KEY])});
    }
  }
  for(const resource of opaqueDeletionReferences(input,candidate,affectedEntityIds,removedIdsByView,allBranchIds,nonBranchIds,record.id,removedCitationIds))
    blockers.push({kind:'opaque-resource',resource});
  graphOps.push({type:'record.delete',id:record.id,...(operation.expectedRevision!==undefined?{expectedRevision:operation.expectedRevision}:{})});
  const relatedNodes=[...new Map(relations.flatMap(relation=>relation.remainingParticipants).map(item=>[item.id,item])).values()];
  return {operation:structuredClone(operation),recordId:record.id,recordLabel:label(record.fields.name,record.id),relations,relatedNodes,views:affectedViews,citations,fieldReferences,fieldSources:fieldSources??[],preservedSources,missingSourceIds,separationPairs,
    blockers,canCommit:!blockers.length,baseline:structuredClone(input),operations:[...graphOps,...viewOps]};
}

export function publicNodeDeletionPreview(plan:NodeDeletionPreview){
  const {baseline:_,operations:__,...summary}=plan;return structuredClone(summary);
}
