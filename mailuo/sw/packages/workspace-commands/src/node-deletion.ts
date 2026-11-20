import type {AuthoredStylesConfig,ViewDefinition} from '../../core-model/src/index.js';
import {importWorkspaceJson} from '../../package-io/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,inspectAuthoredDisplay,inspectAuthoredStyles} from '../../view-engine/src/index.js';
import {parseResearchContextDocuments} from '../../context-engine/src/index.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';

export interface NodeDeletionOperation {type:'record.delete-linked';id:string;expectedRevision?:number;}
export type NodeDeletionBlocker =
  | {kind:'role-cardinality';relationId:string;role:string;minimum:number;remaining:number}
  | {kind:'citation-target';citationId:string}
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
export interface NodeDeletionPreview {
  operation:NodeDeletionOperation;recordId:string;recordLabel:string;
  relations:NodeDeletionRelation[];relatedNodes:{id:string;label:string}[];views:NodeDeletionView[];blockers:NodeDeletionBlocker[];canCommit:boolean;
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
  for(const owner of graph.records.values()){
    if(owner.id===record.id)continue;
    for(const field of schema.getRecordType(owner.typeId)?.fields??[])if(field.dataType==='record-reference'&&owner.fields[field.id]===record.id)
      blockers.push({kind:'field-reference',ownerKind:'record',ownerId:owner.id,fieldId:field.id});
  }
  for(const owner of graph.relations.values())if(!deletedRelationIds.has(owner.id))for(const field of schema.getRelationType(owner.typeId)?.fields??[])
    if(field.dataType==='record-reference'&&owner.fields[field.id]===record.id)
      blockers.push({kind:'field-reference',ownerKind:'relation',ownerId:owner.id,fieldId:field.id});
  if(input.citations!==undefined&&!Array.isArray(input.citations))throw Error('workspace.citations must be an array');
  for(const citation of input.citations??[])if(isObject(citation)&&isObject(citation.target)&&
    (citation.target.kind==='record'&&citation.target.id===record.id||citation.target.kind==='relation'&&typeof citation.target.id==='string'&&deletedRelationIds.has(citation.target.id)))
      blockers.push({kind:'citation-target',citationId:label(citation.id,'unknown')});
  if(input.contexts!==undefined){
    try{parseResearchContextDocuments(input.contexts,{recordIds:new Set([...graph.records.keys()].filter(id=>id!==record.id)),
      relationIds:new Set([...graph.relations.keys()].filter(id=>!deletedRelationIds.has(id))),sourceIds:new Set(graph.sources.keys())});}
    catch(error){blockers.push({kind:'resource-reference',message:`研究语境仍有引用。${error instanceof Error?error.message:String(error)}`});}
  }
  const affectedEntityIds=new Set([record.id,...deletedRelationIds]);
  const nonBranchIds=new Set(affectedEntityIds),allBranchIds=new Set<string>();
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
        edits.push({type:'view.setting',key:AUTHORED_DISPLAY_KEY,value:{...config,nodeDisplays:config.nodeDisplays.filter(node=>!removedIds.has(node.id)),
          relationDisplays:nextDisplays,...(transitions?{transitions}:{})}});
        const styles=inspectAuthoredStyles(view);
        const removedBranchKeys=new Set(branches.map(item=>JSON.stringify([item.displayId,item.branchId])));
        if(styles.status==='authored'){
          const old=styles.config,next:AuthoredStylesConfig={...old,
            ...(old.node?{node:{...old.node,...(old.node.displays?{displays:old.node.displays.filter(item=>!removedIds.has(item.nodeDisplayId))}:{})}}:{}),
            ...(old.edge?{edge:{...old.edge,...(old.edge.displays?{displays:old.edge.displays.filter(item=>!removedDisplays.has(item.displayId)).map(item=>({...item,...(item.branches?{
              branches:item.branches.filter(branch=>!removedBranchKeys.has(JSON.stringify([item.displayId,branch.branchId])))
            }:{})}))}:{})}}:{})};
          if(JSON.stringify(old)!==JSON.stringify(next))edits.push({type:'view.setting',key:AUTHORED_STYLES_KEY,value:next});
        }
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
  candidate.records=(candidate.records as {id:string}[]).filter(item=>item.id!==record.id);
  const updates=new Map<string,unknown>();
  for(const raw of graphOps)if(isObject(raw)&&raw.type==='relation.upsert'&&isObject(raw.value)&&typeof raw.value.id==='string')
    updates.set(raw.value.id,raw.value);
  candidate.relations=(candidate.relations as {id:string}[]).filter(item=>!deletedRelationIds.has(item.id)).map(item=>updates.get(item.id)??item);
  if(Array.isArray(candidate.views))candidate.views=candidate.views.map(item=>isObject(item)&&typeof item.id==='string'?plannedViews.get(item.id)??item:item);
  for(const resource of opaqueDeletionReferences(input,candidate,affectedEntityIds,removedIdsByView,allBranchIds,nonBranchIds,record.id))
    blockers.push({kind:'opaque-resource',resource});
  graphOps.push({type:'record.delete',id:record.id,...(operation.expectedRevision!==undefined?{expectedRevision:operation.expectedRevision}:{})});
  const relatedNodes=[...new Map(relations.flatMap(relation=>relation.remainingParticipants).map(item=>[item.id,item])).values()];
  return {operation:structuredClone(operation),recordId:record.id,recordLabel:label(record.fields.name,record.id),relations,relatedNodes,views:affectedViews,
    blockers,canCommit:!blockers.length,baseline:structuredClone(input),operations:[...graphOps,...viewOps]};
}

export function publicNodeDeletionPreview(plan:NodeDeletionPreview){
  const {baseline:_,operations:__,...summary}=plan;return structuredClone(summary);
}
