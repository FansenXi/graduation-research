import {assertSemanticIds} from '../../core-model/src/relation-semantics.js';
export {prepareBranchTransfer,type BranchTransfer,type BranchTransferData} from './branch-transfer.js';
export type {TopicOutline} from './topic-outline.js';
export type {TopicExtract} from './topic-extract.js';
import {WorkspaceEditor,stageGraphTransaction, type EditOperation, type TransactionResult} from '../../command-engine/src/index.js';
import type {AuthoredStyleMatch,GraphSnapshot, RecordEntity, RelationEntity, SourceEntity, TypeDefinition, RelationTypeDefinition, ViewDefinition} from '../../core-model/src/index.js';
import {SchemaRegistry} from '../../schema-engine/src/index.js';
import {type PortablePackV3,decodeWorkspaceV2,decodeWorkspaceV3,importWorkspaceJson} from '../../package-io/src/index.js';
import {AUTHORED_STYLES_KEY,AUTHORED_DISPLAY_KEY,ViewEditor,stageWorkspaceView,applyAuthoredStyleEdit,applyAuthoredNodeRuleEdit,assertViewEditOperationOrder,inspectAuthoredStyles,isViewMoveOperation,planNodeDisplayMoves,type AuthoredDisplayGraph,type AuthoredStyleEdit,type NodeDisplayMoveConflict,type NodeDisplayMoveOp,type NodeDisplayMovePreview,type NodeDisplayMoveRelationSummary,type NodeDisplayMoveTransitionEffect,type ViewOp} from '../../view-engine/src/index.js';
import {synchronizeSemanticViews} from './semantic-display-edits.js';
import {replayPrefixForPlanning} from '../../view-engine/src/planning.js';
import {parseResearchContextDocuments,parseResearchContextVersion,type ResearchContextDocument,type ContextReferenceContext} from '../../context-engine/src/index.js';
import {contextUpsertCommand,graphCommandRegistry,hasCommand,nodeDeletionCommand,nodeDeletionBatchCommand,pendingRelationUpdateCommand,relationLayerDeletionCommand,relationLayerRestoreCommand,relationReconnectCommand,relationReconnectRestoreCommand,viewCommandRegistry,viewEditCommand,viewStyleClearCommand,viewStyleSetCommand,viewNodeRuleSetCommand,viewNodeRuleRemoveCommand} from './registry.js';
import {topicCommands,topicExtractCommand,viewCollectionCommands} from './registry.js';
import {sameValue as same} from './value-equality.js';
import {checkJsonData} from './json-data.js';
import {indexWorkspaceGraph} from './workspace-index.js';
import {validateWorkspaceJson} from './workspace-validation.js';
import {schemaTypeRemovalCommand} from './registry.js';
import {relationDisplayRemoveCommand,relationDeleteWithDisplaysCommand,recordFusionCommand,recordSeparationCommand,contextVersionRestoreCommand} from './registry.js';
export {previewRelationDeletion,publicRelationDeletionPreview} from './relation-deletion.js';
export {analyzeSelectedDisplays} from './selection-facts.js';
export type {RelationDeletionOperation,RelationDeletionPreview,RelationDeletionBlocker} from './relation-deletion.js';
import {assertDeletionReferences} from './deletion-references.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';
import {planRecordSeparationRemoval} from './record-separation.js';
import {planNodeDeletion,planNodeDeletionFromImported,publicNodeDeletionPreview,type NodeDeletionOperation,type NodeDeletionPreview} from './node-deletion.js';
export type {NodeDeletionOperation,NodeDeletionPreview,NodeDeletionBlocker,NodeDeletionRelation,NodeDeletionView,NodeDeletionCitation,NodeDeletionFieldReference,NodeDeletionSource} from './node-deletion.js';
export {prepareRelationDraft,type DraftValue,type RelationDraftDifference,type RelationDraftChoice,type RelationDraftPlan} from './relation-draft.js';
export {preserveWorkspaceEdits} from './preserve-workspace.js';
export type {HistoryAction,WorkspaceSession,HistoryRequest,PreparedHistoryAction,HistoryCommitResult,WorkspaceHistoryCheckpoint,WorkspaceHistoryCheckpointReader,WorkspaceHistoryInspection,WorkspaceHistoryStore,WorkspaceHistoryApi} from './history-contract.js';
export {createWorkspaceHistoryApi,createInMemoryWorkspaceHistoryStore,digestHistoryRequest,digestHistoryCheckpoint,diagnoseCheckpointCitationResources,inspectWorkspaceHistorySession,verifyWorkspaceHistoryTransition} from './workspace-history.js';
import {prepareVersionedBatch,type VersionedWorkspaceBatchResult} from './versioned-batch.js';
export {previewRecordFusion,publicRecordFusionPreview,prepareRecordSeparation} from './record-fusion.js';
export {previewContextVersionRestore} from './fusion-context.js';
export type {RestoreContextVersionOperation,ContextRemap,ContextRestoreMappingGroup} from './fusion-context.js';
export {describeFusionRecord} from './fusion-alias.js';
export type {RecordFusionOperation,RecordFusionPreview,FusionBlocker,FusionFieldValue,FusionFieldOrigin,FusionFieldSource,FusionFieldImpact,FusionSeparationEffect,FusionSeparationImpact} from './record-fusion.js';
export type {VersionedWorkspaceBatchResult} from './versioned-batch.js';
export {previewRelationLayerDeletion,stageRelationLayerDeletion,publicRelationLayerDeletionPreview,undoRelationLayerDeletion,redoRelationLayerDeletion} from './relation-layer-deletion.js';
export type {RelationLayerDeletionOperation,RelationLayerDeletionPreview,RelationLayerDeletionHistory,RelationLayerDeletionBlocker,RelationLayerDeletionRetention} from './relation-layer-deletion.js';
export {previewRelationReconnect,stageRelationReconnect,undoRelationReconnect,redoRelationReconnect,publicRelationReconnectPreview} from './relation-reconnect.js';
export type {RelationReconnectOperation,RelationReconnectPreview,RelationReconnectHistory,RelationReconnectEndpoint,RelationReconnectBlocker} from './relation-reconnect.js';
export {planWorkspaceSelectionCopy,commitWorkspaceSelectionCopy,restoreWorkspaceSelectionCopy} from './copy-citation-transaction.js';
export type {CitationCopyIdKind,CitationCopyIdFactory,VersionedCopyWorkspace,CitationCopyMapping,CitationPreservingCopyConflict,CitationPreservingCopyRequest,
  CitationPreservingCopyPlan,CitationPreservingCopyHistory} from './copy-citation-transaction.js';
export {CutClipboardController} from './cut-clipboard.js';
export type {CutWorkspaceVersion,CutClipboardSelection,CutPasteTarget,CutPastePreview,CutPasteNodePreview,CutPasteConflict,CutPasteRelationEffect,CutPasteStage} from './cut-clipboard.js';
export {defaultNodeOperations,defaultRelationOperations,type DefaultNodeInput,type DefaultRelationInput} from './default-authoring.js';
export {stageLayerAuthoring,stageCoordinatedLayerHistory,stageLayerWorkspaceHistory,assertIndependentViewHistory,
  type LayerCreationInput,type LayerCreationDisplay,type CoordinatedLayerHistoryEntry} from './layer-authoring.js';
export {planCanvasLink,canCompleteCanvasLink,type CanvasLinkInput} from './canvas-link.js';
export {allocateIdentityMap,rewriteDeclaredInstanceFields,rewriteRelationParticipants,type ScopedIdFactory,type DeclaredReferenceMaps} from './identity-mapping.js';
export {planInstanceImport,verifyInstanceImportPlan,type InstanceImportPlan,type InstanceIdentityKind,type InstanceIdFactory} from './instance-import.js';
export {planRelationParticipantEdit,assertNoNewInvalidRelationBranches,type ParticipantImpact,type ParticipantEditPlan} from './relation-participant-edit.js';
import {assertNoNewInvalidRelationBranches} from './relation-participant-edit.js';
import {planStructuralViewChange,StructuralDependencyError,workspaceStartingViews} from './structural-view-plan.js';
export {planStructuralViewChange,StructuralDependencyError} from './structural-view-plan.js';
export type {StructuralDependencyImpact} from './structural-view-plan.js';
export {planSelectedLayerCopy,stageSelectedLayerCopy,type CopyIdFactory,type CopyIdKind,type SelectedLayerCopyInput,
  type SelectedLayerCopyPreview,type SelectedLayerCopyStyleEffects,type SelectedLayerCopyOptions} from './copy-selection.js';

/** Graph edits reuse the command engine and do not define a new package format. */
export type GraphOperation = Extract<EditOperation,{type:keyof typeof graphCommandRegistry}>;
export type GraphDeletion = Extract<GraphOperation,{type:'record.delete'|'relation.delete'}>;
export type GraphKind = 'record'|'relation'|'source'|'record-type'|'relation-type';
export type GraphValue = RecordEntity|RelationEntity|SourceEntity|TypeDefinition|RelationTypeDefinition;
export type PresentValue = {present:false}|{present:true;value:GraphValue};
export interface GraphChange {kind:GraphKind;id:string;before:PresentValue;after:PresentValue;}
export interface ViewChange {kind:'view';id:string;before:{present:false}|{present:true;value:ViewDefinition};after:{present:true;value:ViewDefinition};}
export interface ContextChange {kind:'context';id:string;before:{present:false}|{present:true;value:ResearchContextDocument};after:{present:true;value:ResearchContextDocument};versionsAdded:ResearchContextDocument[];}
export interface CitationDeletionChange {kind:'citation';id:string;before:{present:true;value:Record<string,unknown>};after:{present:false};}
export interface SeparationDeletionChange {kind:'record-separation';id:string;before:{present:true;value:unknown};after:{present:true;value:unknown};}
export type WorkspaceChange = GraphChange|ViewChange|ContextChange|CitationDeletionChange|SeparationDeletionChange;
export type ViewEditOperation = {type:'view.edit';viewId:string;operations:ViewOp[]};
export type ViewStyleSetOperation = {type:'view.style.set';viewId:string;kind?:'edge'|'node';target:AuthoredStyleEdit['target'];property:string;value:unknown};
export type ViewStyleClearOperation = {type:'view.style.clear';viewId:string;kind?:'edge'|'node';target:AuthoredStyleEdit['target'];property:string};
export type ViewNodeRuleSetOperation = {type:'view.style.rule.set';viewId:string;kind:'node';ruleId:string;priority:number;match:AuthoredStyleMatch};
export type ViewNodeRuleRemoveOperation = {type:'view.style.rule.remove';viewId:string;kind:'node';ruleId:string};
export type ContextUpsertOperation = {type:'context.upsert';document:ResearchContextDocument;expectedVersion?:number};
type OrdinaryWorkspaceOperation = GraphOperation|ViewEditOperation|ViewStyleSetOperation|ViewStyleClearOperation|ViewNodeRuleSetOperation|ViewNodeRuleRemoveOperation|ContextUpsertOperation;
export interface PendingRelationUpdateOperation {type:'relation.pending.update';id:string;expectedRevision?:number;roles?:Record<string,string[]>;fields?:Record<string,unknown>;}
export interface NodeDeletionBatchOperation {type:'record.delete-linked.batch';items:{id:string;expectedRevision?:number}[];}
export type WorkspaceOperation = OrdinaryWorkspaceOperation|NodeDeletionOperation|NodeDeletionBatchOperation|PendingRelationUpdateOperation;
export interface WorkspaceViewEditMoveNode {
  operationIndex:number;
  nodeDisplayId:string;
  beforeLayerId:string;
  afterLayerId:string;
}
export interface WorkspaceViewEditMoveOperation {
  /** Index in the original view.edit.operations array. */
  operationIndex:number;
  type:'node-display.move'|'node-displays.move';
  nodeDisplayIds:string[];
  nodes:WorkspaceViewEditMoveNode[];
}
/**
 * Authoritative preview of one view.edit. It is produced by one plan over every move in the
 * operation, so its conflicts and canCommit describe the complete transaction, not one node.
 */
export interface WorkspaceViewEditPreview {
  viewId:string;
  operations:WorkspaceViewEditMoveOperation[];
  nodeDisplayIds:string[];
  relations:NodeDisplayMoveRelationSummary[];
  transitions:NodeDisplayMoveTransitionEffect[];
  conflicts:NodeDisplayMoveConflict[];
  canCommit:boolean;
}
export interface PreparedWorkspace {workspace:Record<string,unknown>;changes:WorkspaceChange[];/** Informational per-node previews; use viewEditPreviews.canCommit for a view.edit verdict. */movePreviews?:NodeDisplayMovePreview[];viewEditPreviews?:WorkspaceViewEditPreview[];deletionPreviews?:ReturnType<typeof publicNodeDeletionPreview>[];structuralPreviews?:{viewId:string;removed:string[];bindings:unknown[];blockers:string[]}[];blocked?:true;}
export interface PreparedContextCommit {contexts:ResearchContextDocument[];contextVersions:ResearchContextDocument[];}

export const workspaceCommandContractVersion=1;
export const workspaceCommandRegistry={...graphCommandRegistry,...topicCommands,'view.edit':viewEditCommand,'view.style.set':viewStyleSetCommand,
  'view.style.clear':viewStyleClearCommand,'view.style.rule.set':viewNodeRuleSetCommand,'view.style.rule.remove':viewNodeRuleRemoveCommand,
  'context.upsert':contextUpsertCommand,'record.delete-linked':nodeDeletionCommand};
export const workspaceV2CommandRegistry={...workspaceCommandRegistry,'topic.extract':topicExtractCommand,'relation.layer.delete':relationLayerDeletionCommand,'relation.layer.restore':relationLayerRestoreCommand,
  'relation.branch.reconnect':relationReconnectCommand,'relation.branch.restore':relationReconnectRestoreCommand};
export const workspaceV3CommandRegistry={...workspaceV2CommandRegistry,'relation.pending.update':pendingRelationUpdateCommand,
  'schema.type.remove':schemaTypeRemovalCommand,
  'record.delete-linked.batch':nodeDeletionBatchCommand,'relation.display.remove':relationDisplayRemoveCommand,
  'relation.delete-with-displays':relationDeleteWithDisplaysCommand,'record.fuse':recordFusionCommand,'record.separation.set':recordSeparationCommand,
  'context.version.restore':contextVersionRestoreCommand,...viewCollectionCommands};

function validateKeys(op:Record<string,unknown>,where:string,command:typeof viewEditCommand):void{
  for(const key of Object.keys(op)){
    if(!Object.hasOwn(command.input.properties,key))throw Error(`${where}.${key} is not supported`);
  }
}

function object(value:unknown,where:string):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error(`${where} must be an object`);
  return value as Record<string,unknown>;
}
function nonempty(value:unknown,where:string):void{
  if(typeof value!=='string'||!value.trim())throw Error(`${where} must be a nonempty string`);
}
function integer(value:unknown,where:string,minimum:number):void{
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<minimum)throw Error(`${where} must be an integer >= ${minimum}`);
}
function fields(value:unknown,where:string,required:boolean):void{
  if(value===undefined&&!required)return;
  if(!Array.isArray(value))throw Error(`${where} must be an array`);
  value.forEach((entry,index)=>{
    const field=object(entry,`${where}[${index}]`);
    nonempty(field.id,`${where}[${index}].id`);
    nonempty(field.dataType,`${where}[${index}].dataType`);
  });
}
function schemaType(value:unknown,where:string,relation:boolean):void{
  const definition=object(value,where);
  nonempty(definition.id,`${where}.id`);
  integer(definition.version,`${where}.version`,1);
  fields(definition.fields,`${where}.fields`,!relation);
  if(relation){
    const roles=object(definition.roles,`${where}.roles`);
    for(const [id,raw] of Object.entries(roles)){
      const role=object(raw,`${where}.roles.${id}`);
      integer(role.min,`${where}.roles.${id}.min`,0);
      if(role.max!==undefined)integer(role.max,`${where}.roles.${id}.max`,0);
      if(role.allowedTypes!==undefined){
        if(!Array.isArray(role.allowedTypes))throw Error(`${where}.roles.${id}.allowedTypes must be an array`);
        role.allowedTypes.forEach((type,index)=>nonempty(type,`${where}.roles.${id}.allowedTypes[${index}]`));
      }
    }
  }
}

/** Check untrusted JSON before calling WorkspaceEditor; its TypeScript union is not a runtime parser. */
export function parseGraphOperations(raw:unknown):GraphOperation[]{
  if(!Array.isArray(raw)||raw.length===0)throw Error('operations must be a nonempty array');
  return raw.map((item,index)=>parseGraphOperation(item,`operations[${index}]`));
}
function parseGraphOperation(item:unknown,where:string):GraphOperation{
  const op=object(item,where);
  if(!hasCommand(graphCommandRegistry,op.type))throw Error(`${where}.type is not supported`);
  validateKeys(op,where,graphCommandRegistry[op.type]);
  if(op.type==='record.delete'||op.type==='relation.delete'){
    nonempty(op.id,`${where}.id`);
    if(op.expectedRevision!==undefined)integer(op.expectedRevision,`${where}.expectedRevision`,0);
    return structuredClone(op) as GraphDeletion;
  }
  if(op.type==='relation.semantic.remove'||op.type==='relation.semantic.upsert'){
    nonempty(op.relationId,`${where}.relationId`);
    if(op.expectedRevision!==undefined)integer(op.expectedRevision,`${where}.expectedRevision`,0);
    if(op.type==='relation.semantic.remove'){
      nonempty(op.semanticId,`${where}.semanticId`);
      return structuredClone(op) as GraphOperation;
    }
  }
  const value=object(op.value,`${where}.value`);
  if(op.type==='schema.publish'||op.type==='schema.relation.publish'){
    schemaType(value,`${where}.value`,op.type==='schema.relation.publish');
    return structuredClone(op) as GraphOperation;
  }
  if(op.type==='schema.migrate'){
    for(const key of Object.keys(value))if(!['next','rename','drop','defaults'].includes(key))throw Error(`${where}.value.${key} is not supported`);
    schemaType(value.next,`${where}.value.next`,false);
    if(value.rename!==undefined){
      const rename=object(value.rename,`${where}.value.rename`);
      for(const [from,to] of Object.entries(rename)){
        nonempty(from,`${where}.value.rename key`);nonempty(to,`${where}.value.rename.${from}`);
      }
    }
    if(value.drop!==undefined){
      if(!Array.isArray(value.drop))throw Error(`${where}.value.drop must be an array`);
      value.drop.forEach((id,index)=>nonempty(id,`${where}.value.drop[${index}]`));
    }
    if(value.defaults!==undefined)object(value.defaults,`${where}.value.defaults`);
    return structuredClone(op) as GraphOperation;
  }
  nonempty(value.id,`${where}.value.id`);
  if(op.type!=='source.upsert'){
    if(op.type==='relation.semantic.upsert'){
      for(const key of Object.keys(value))if(!['id','relationTypeId','schemaVersion','roles','fields','sourceIds'].includes(key))
        throw Error(`${where}.value.${key} is not supported`);
      nonempty(value.relationTypeId,`${where}.value.relationTypeId`);
      if(value.sourceIds!==undefined){
        if(!Array.isArray(value.sourceIds)||new Set(value.sourceIds).size!==value.sourceIds.length)
          throw Error(`${where}.value.sourceIds must be a list of distinct IDs`);
        value.sourceIds.forEach((id,index)=>nonempty(id,`${where}.value.sourceIds[${index}]`));
      }
    }else nonempty(value.typeId,`${where}.value.typeId`);
    integer(value.schemaVersion,`${where}.value.schemaVersion`,1);
    object(value.fields,`${where}.value.fields`);
    if(op.expectedRevision!==undefined)integer(op.expectedRevision,`${where}.expectedRevision`,0);
  }
  if(op.type==='relation.upsert'||op.type==='relation.semantic.upsert'){
    const roles=object(value.roles,`${where}.value.roles`);
    for(const [role,ids] of Object.entries(roles)){
      if(!Array.isArray(ids))throw Error(`${where}.value.roles.${role} must be an array`);
      ids.forEach((id,i)=>nonempty(id,`${where}.value.roles.${role}[${i}]`));
      if(new Set(ids).size!==ids.length)throw Error(`${where}.value.roles.${role} 含重复记录`);
    }
  }
  return structuredClone(op) as GraphOperation;
}

/** Call this on the live GUI editor to keep its existing history and validation behavior. */
export function executeGraphBatch(editor:WorkspaceEditor,raw:unknown):TransactionResult{
  return editor.transact(parseGraphOperations(raw));
}

function parseViewOperations(raw:unknown,where:string,history=false):ViewOp[]{
  if(!Array.isArray(raw)||!raw.length)throw Error(`${where} must be a nonempty array`);
  return raw.map((item,index)=>{
    const location=`${where}[${index}]`,op=object(item,location);
    if(!hasCommand(viewCommandRegistry,op.type))throw Error(`${location}.type is not supported`);
    validateKeys(op,location,viewCommandRegistry[op.type]);
    if(op.type==='view.setting'){
      nonempty(op.key,`${location}.key`);
      if(op.key==='id'||op.key==='positions'||op.key==='__proto__')throw Error(`${location}.key is reserved`);
      if(!Object.hasOwn(op,'value'))throw Error(`${location}.value is required`);
    }else if(op.type==='node-displays.move'){
      if(!Array.isArray(op.items)||op.items.some(item=>!item||typeof item!=='object'||Array.isArray(item)||(item as {type?:unknown}).type!=='node-display.move'))
        throw Error(`${location}.items must contain node-display.move operations`);
      const items=parseViewOperations(op.items,`${location}.items`);
      if(items.some(item=>item.type!=='node-display.move')||new Set(items.map(item=>(item as {id:string}).id)).size!==items.length)
        throw Error(`${location}.items must contain distinct node-display.move operations`);
    }else if(op.type==='node-displays.position'){
      nonempty(op.layerId,`${location}.layerId`);
      if(!Array.isArray(op.items)||!op.items.length)throw Error(`${location}.items must be a nonempty array`);
      const seen=new Set<string>();
      op.items.forEach((value,index)=>{
        const path=`${location}.items[${index}]`,item=object(value,path);
        if(Object.keys(item).some(key=>key!=='id'&&key!=='position'))throw Error(`${path} has an unsupported field`);
        nonempty(item.id,`${path}.id`);
        if(seen.has(item.id as string))throw Error(`${path}.id is duplicated`);seen.add(item.id as string);
        if(item.position!==null){
          const position=object(item.position,`${path}.position`);
          if(Object.keys(position).some(key=>key!=='x'&&key!=='y'))throw Error(`${path}.position has an unsupported field`);
          for(const coordinate of ['x','y'])if(typeof position[coordinate]!=='number'||!Number.isFinite(position[coordinate]))
            throw Error(`${path}.position.${coordinate} must be finite`);
        }
      });
    }else{
      nonempty(op.id,`${location}.id`);
      if(op.id==='__proto__')throw Error(`${location}.id is reserved`);
      if(op.type==='node-display.add'){
        nonempty(op.layerId,`${location}.layerId`);
        nonempty(op.recordId,`${location}.recordId`);
        if(op.position!==undefined){
          const path=`${location}.position`,position=object(op.position,path);
          if(Object.keys(position).some(key=>key!=='x'&&key!=='y'))throw Error(`${path} has an unsupported field`);
          for(const axis of ['x','y'])if(typeof position[axis]!=='number'||!Number.isFinite(position[axis]))
            throw Error(`${path}.${axis} must be finite`);
        }
      }
      if(op.type==='relation-display.semantics.set'){
        nonempty(op.relationId,`${location}.relationId`);
        if(op.semanticIds!==null)assertSemanticIds(op.semanticIds);
      }
      if(op.type==='relation-display.add'){
        if(op.semanticIds!==undefined)assertSemanticIds(op.semanticIds);
        nonempty(op.layerId,`${location}.layerId`);
        nonempty(op.relationId,`${location}.relationId`);
        if(!Array.isArray(op.branches)||!op.branches.length)throw Error(`${location}.branches must be a nonempty array`);
        const keys=['id','role','nodeDisplayId'];
        op.branches.forEach((value,index)=>{
          const path=`${location}.branches[${index}]`,branch=object(value,path);
          if(Object.keys(branch).some(key=>!keys.includes(key)))throw Error(`${path} has an unsupported field`);
          for(const key of keys)nonempty(branch[key],`${path}.${key}`);
        });
      }
      if(op.type==='layer-transition.add'){
        nonempty(op.upperNodeDisplayId,`${location}.upperNodeDisplayId`);
        nonempty(op.lowerNodeDisplayId,`${location}.lowerNodeDisplayId`);
      }
      if(op.type==='layer.visibility.set'&&typeof op.visible!=='boolean')throw Error(`${location}.visible must be a boolean`);
      if(op.type==='layer.move')integer(op.index,`${location}.index`,0);
      if(op.type==='layer.depth.set'&&(typeof op.depth!=='number'||!Number.isFinite(op.depth)||Object.is(op.depth,-0)))throw Error(`${location}.depth must be a finite JSON-preserving number`);
      if(op.type==='position.set'||op.type==='node-display.move')for(const coordinate of ['x','y'])
        if(typeof op[coordinate]!=='number'||!Number.isFinite(op[coordinate]))throw Error(`${location}.${coordinate} must be finite`);
      if(op.type==='node-display.move'){
        nonempty(op.targetLayerId,`${location}.targetLayerId`);
        if(op.expectedEntityId!==undefined)nonempty(op.expectedEntityId,`${location}.expectedEntityId`);
        if(op.duplicate!==undefined&&op.duplicate!=='keep-both')throw Error(`${location}.duplicate must be keep-both`);
        if(op.removeTransitions!==undefined){
          if(!Array.isArray(op.removeTransitions))throw Error(`${location}.removeTransitions must be an array`);
          op.removeTransitions.forEach((id,i)=>nonempty(id,`${location}.removeTransitions[${i}]`));
          if(new Set(op.removeTransitions).size!==op.removeTransitions.length)throw Error(`${location}.removeTransitions contains duplicates`);
        }
      }
    }
    // Only the private history path owns the captured operations. Public
    // callers are always detached, even when passing a previous preview.
    if(history&&op.type==='view.setting')return op as ViewOp;
    return structuredClone(op) as ViewOp;
  });
}

type ViewTransaction=Pick<ViewEditor,'view'|'transact'>;

/** Authored display edits additionally need the current graph for reference validation. */
export function executeViewBatch(editor:ViewTransaction,rawOps:unknown,graph?:AuthoredDisplayGraph,
  options:{authoredLayerDepth?:'v3';deferRelationLayerMismatch?:boolean}={}):void{
  editor.transact(parseViewOperations(rawOps,'operations'),graph,options);
}

const styleScopes=['view','layer','rule','display','branch','node-display'] as const;
const styleTargetFields=['layerId','ruleId','displayId','branchId','nodeDisplayId'] as const;
function parseStyleTarget(raw:unknown,where:string):AuthoredStyleEdit['target']{
  const target=object(raw,where);
  if(typeof target.scope!=='string'||!(styleScopes as readonly string[]).includes(target.scope))
    throw Error(`${where}.scope must be one of ${styleScopes.join('|')}`);
  for(const key of Object.keys(target)){
    if(key!=='scope'&&!(styleTargetFields as readonly string[]).includes(key))throw Error(`${where}.${key} is not supported`);
  }
  for(const key of styleTargetFields)if(target[key]!==undefined)nonempty(target[key],`${where}.${key}`);
  return structuredClone(target) as unknown as AuthoredStyleEdit['target'];
}
function parseStyleOperation(op:Record<string,unknown>,where:string,clear:boolean):ViewStyleSetOperation|ViewStyleClearOperation{
  validateKeys(op,where,clear?viewStyleClearCommand:viewStyleSetCommand);
  nonempty(op.viewId,`${where}.viewId`);
  if(op.kind!==undefined&&op.kind!=='edge'&&op.kind!=='node')throw Error(`${where}.kind must be edge or node`);
  const target=parseStyleTarget(op.target,`${where}.target`);
  nonempty(op.property,`${where}.property`);
  if(!clear&&!Object.hasOwn(op,'value'))throw Error(`${where}.value is required`);
  return structuredClone(clear?{type:'view.style.clear',viewId:op.viewId,kind:op.kind,target,property:op.property}
    :{type:'view.style.set',viewId:op.viewId,kind:op.kind,target,property:op.property,value:op.value}) as ViewStyleSetOperation|ViewStyleClearOperation;
}
/** Shared by the workspace batch and the CLI: one property set/clear keeps every other style value intact. */
export function applyViewStyleOperation(editor:ViewTransaction,op:ViewStyleSetOperation|ViewStyleClearOperation,graph?:AuthoredDisplayGraph):void{
  const view=editor.view,before=inspectAuthoredStyles(view),clear=op.type==='view.style.clear';
  const next=applyAuthoredStyleEdit(view,{...(op.kind?{kind:op.kind}:{}),clear,target:op.target,property:op.property,
    ...(clear?{}:{value:op.value})});
  if(before.status==='authored'&&same(before.config,next))return;
  editor.transact([{type:'view.setting',key:AUTHORED_STYLES_KEY,value:next}],graph);
}
/** Selector changes retain the rule's style and use the same view transaction checks. */
export function applyViewNodeRuleOperation(editor:ViewTransaction,op:ViewNodeRuleSetOperation|ViewNodeRuleRemoveOperation,graph?:AuthoredDisplayGraph):void{
  const view=editor.view,before=inspectAuthoredStyles(view);
  const next=applyAuthoredNodeRuleEdit(view,op.type==='view.style.rule.set'
    ?{action:'set',ruleId:op.ruleId,priority:op.priority,match:op.match}
    :{action:'remove',ruleId:op.ruleId});
  if(before.status==='authored'&&same(before.config,next))return;
  editor.transact([{type:'view.setting',key:AUTHORED_STYLES_KEY,value:next}],graph);
}

function parseWorkspaceOperations(raw:unknown,history:boolean):OrdinaryWorkspaceOperation[]{
  if(!Array.isArray(raw)||!raw.length)throw Error('operations must be a nonempty array');
  return raw.map((item,index)=>{
    const where=`operations[${index}]`,op=object(item,where);
    if(op.type==='context.upsert'){
      validateKeys(op,where,contextUpsertCommand);
      parseResearchContextVersion(op.document);
      if(op.expectedVersion!==undefined&&(typeof op.expectedVersion!=='number'||!Number.isFinite(op.expectedVersion)||op.expectedVersion<0||op.expectedVersion>Number.MAX_SAFE_INTEGER))
        throw Error(`${where}.expectedVersion must be a nonnegative finite version`);
      return structuredClone(op) as ContextUpsertOperation;
    }
    if(op.type==='view.style.set'||op.type==='view.style.clear')
      return parseStyleOperation(op,where,op.type==='view.style.clear');
    if(op.type==='view.style.rule.set'||op.type==='view.style.rule.remove'){
      const set=op.type==='view.style.rule.set';
      validateKeys(op,where,set?viewNodeRuleSetCommand:viewNodeRuleRemoveCommand);
      nonempty(op.viewId,`${where}.viewId`);nonempty(op.ruleId,`${where}.ruleId`);
      if(op.kind!=='node')throw Error(`${where}.kind must be node`);
      if(set){
        if(typeof op.priority!=='number'||!Number.isSafeInteger(op.priority))throw Error(`${where}.priority must be a safe integer`);
        object(op.match,`${where}.match`);
      }
      return structuredClone(op) as ViewNodeRuleSetOperation|ViewNodeRuleRemoveOperation;
    }
    if(op.type!=='view.edit')return parseGraphOperation(op,where);
    validateKeys(op,where,viewEditCommand);
    nonempty(op.viewId,`${where}.viewId`);
    return {type:'view.edit',viewId:op.viewId as string,operations:parseViewOperations(op.operations,`${where}.operations`,history)};
  });
}

/** Optional properties returned by context parsers may be undefined; JSON omits them. */
const sameContext=(left:unknown,right:unknown)=>same(left,right,true);

function documents(raw:unknown,where:string):ResearchContextDocument[]{
  if(!Array.isArray(raw))throw Error(`${where} must be an array`);
  for(const document of raw)parseResearchContextVersion(document);
  return structuredClone(raw) as ResearchContextDocument[];
}
const contextKey=(document:ResearchContextDocument)=>JSON.stringify([document.context.id,document.context.version]);

/** Preserve every archived entry in order and reject conflicting content for the same version. */
function mergeContextSnapshots(before:ResearchContextDocument[],after:ResearchContextDocument[],archives:ResearchContextDocument[]):ResearchContextDocument[]{
  const beforeById=new Map<string,ResearchContextDocument>();
  for(const document of before){
    if(beforeById.has(document.context.id))throw Error(`duplicate context id ${document.context.id}`);
    beforeById.set(document.context.id,document);
  }
  const afterById=new Map<string,ResearchContextDocument>();
  for(const document of after){
    if(afterById.has(document.context.id))throw Error(`duplicate context id ${document.context.id}`);
    afterById.set(document.context.id,document);
  }
  const versions=new Map<string,ResearchContextDocument>();
  function remember(document:ResearchContextDocument):boolean{
    const key=contextKey(document),existing=versions.get(key);
    if(existing&&!sameContext(existing,document))throw Error(`conflicting context version ${document.context.id}@${document.context.version}`);
    if(existing)return false;
    versions.set(key,document);return true;
  }
  for(const document of archives)remember(document);
  // Check all active identities too, including unchanged documents.
  for(const document of before)remember(document);
  for(const document of after)remember(document);
  const affected=new Set([...beforeById.keys(),...afterById.keys()].filter(id=>!sameContext(beforeById.get(id),afterById.get(id))));
  const result=structuredClone(archives);
  const stored=new Set(archives.map(contextKey));
  for(const document of [...before,...after]){
    const key=contextKey(document);
    if(affected.has(document.context.id)&&!stored.has(key)){
      result.push(structuredClone(document));stored.add(key);
    }
  }
  return result;
}

/** Validate a GUI's proposed full document set without changing its undo/redo state. */
export function prepareContextCommit(proposed:unknown,current:unknown,archived:unknown,refs:ContextReferenceContext):PreparedContextCommit{
  const next=documents(proposed,'proposed contexts');
  const previous=documents(current,'current contexts');
  const versions=documents(archived,'context versions');
  parseResearchContextDocuments(next,refs);
  return {contexts:next,contextVersions:mergeContextSnapshots(previous,next,versions)};
}
function value(snapshot:GraphSnapshot,schema:ReturnType<WorkspaceEditor['schema']['toJSON']>,kind:GraphKind,id:string):PresentValue{
  const entry=kind==='record'?snapshot.records.get(id):kind==='relation'?snapshot.relations.get(id):kind==='source'?snapshot.sources.get(id):
    kind==='record-type'?schema.recordTypes.find(item=>item.id===id):schema.relationTypes.find(item=>item.id===id);
  return entry===undefined?{present:false}:{present:true,value:structuredClone(entry)};
}

/** Replace only changed type definitions, preserving unrelated schema data and array order. */
function updateTypes(original:unknown,definitions:(TypeDefinition|RelationTypeDefinition)[],changed:Set<string>):unknown[]{
  if(!Array.isArray(original))throw Error('workspace schema types must be an array');
  const lastIndex=new Map<string,number>();
  original.forEach((item,index)=>{if(item&&typeof item==='object'&&typeof item.id==='string')lastIndex.set(item.id,index);});
  const byId=new Map(definitions.map(item=>[item.id,item]));
  const result=original.map((item,index)=>{
    const id=item&&typeof item==='object'?item.id:undefined;
    return typeof id==='string'&&changed.has(id)&&lastIndex.get(id)===index?structuredClone(byId.get(id)!):item;
  });
  for(const definition of definitions)if(changed.has(definition.id)&&!lastIndex.has(definition.id))result.push(structuredClone(definition));
  return result;
}

/** Deletion is one workspace operation spanning graph, all views and direct references. */
function deletionInput(plan:NodeDeletionPreview):Record<string,unknown>{
  const workspace=structuredClone(plan.baseline),ids=new Set(plan.citations.map(item=>item.citationId));
  if(ids.size&&Array.isArray(workspace.citations))workspace.citations=workspace.citations.filter(item=>{
    if(!item||typeof item!=='object'||Array.isArray(item))return true;
    const id=(item as Record<string,unknown>).id;return typeof id!=='string'||!ids.has(id);
  });
  return workspace;
}
function appendDeletedCitations(prepared:PreparedWorkspace,plan:NodeDeletionPreview):PreparedWorkspace{
  for(const item of plan.citations)prepared.changes.push({kind:'citation',id:item.citationId,before:{present:true,value:structuredClone(item.citation)},after:{present:false}});
  return prepared;
}
export function previewNodeDeletion(base:unknown,operation:NodeDeletionOperation):NodeDeletionPreview{
  const plan=planNodeDeletion(base,operation);
  if(plan.canCommit){
    try{prepareWorkspaceBatch(deletionInput(plan),plan.operations);}
    catch(error){plan.blockers.push({kind:'resource-reference',message:error instanceof Error?error.message:String(error)});plan.canCommit=false;}
  }
  return plan;
}

export interface NodeDeletionHistory {format:'mailuo-node-deletion-history';version:1;before:Record<string,unknown>;after:Record<string,unknown>;}
/** Recheck the entire preview baseline before committing; no caller-owned state is mutated. */
export function stageNodeDeletion(base:unknown,preview:NodeDeletionPreview){
  if(!same(base,preview.baseline))throw Error('workspace changed since deletion preview');
  const plan=previewNodeDeletion(base,preview.operation);
  if(!plan.canCommit)throw Error(`deletion has unresolved conflicts: ${JSON.stringify(plan.blockers)}`);
  const prepared=appendDeletedCitations(prepareWorkspaceBatch(deletionInput(plan),plan.operations),plan);
  const history:NodeDeletionHistory={format:'mailuo-node-deletion-history',version:1,before:structuredClone(plan.baseline),after:structuredClone(prepared.workspace)};
  return {...prepared,history};
}
export function assertPreservableJson(value:unknown,path='$',seen=new Set<object>()):void{
  checkJsonData(value,path,seen,false);
}
/** V2 must be validated in its actual format before any legacy command projection. */
export async function previewNodeDeletionV2(base:unknown,operation:NodeDeletionOperation):Promise<NodeDeletionPreview>{
  assertPreservableJson(base);
  const text=JSON.stringify(base);
  if(typeof text!=='string')throw Error('invalid V2 workspace');
  const {raw}=await decodeWorkspaceV2(text);
  if(!same(base,raw))throw Error('V2 workspace contains non-JSON values');
  const plan=previewNodeDeletion({...raw,formatVersion:'0.5.1'},operation);
  plan.baseline=structuredClone(raw) as unknown as Record<string,unknown>;
  return plan;
}
export async function stageNodeDeletionV2(base:unknown,preview:NodeDeletionPreview){
  if(!same(base,preview.baseline))throw Error('workspace changed since deletion preview');
  const plan=await previewNodeDeletionV2(base,preview.operation);
  if(!plan.canCommit)throw Error(`deletion has unresolved conflicts: ${JSON.stringify(plan.blockers)}`);
  const prepared=appendDeletedCitations(prepareWorkspaceBatch({...deletionInput(plan),formatVersion:'0.5.1'},plan.operations),plan);
  prepared.workspace.formatVersion='0.5.2';
  await decodeWorkspaceV2(JSON.stringify(prepared.workspace));
  const history:NodeDeletionHistory={format:'mailuo-node-deletion-history',version:1,before:structuredClone(plan.baseline),after:structuredClone(prepared.workspace)};
  return {...prepared,history};
}
/** V3 allows only the missing required roles explicitly declared by its completion marker. */
export async function previewNodeDeletionV3(base:unknown,operation:NodeDeletionOperation):Promise<NodeDeletionPreview>{
  assertPreservableJson(base);
  const text=JSON.stringify(base);if(typeof text!=='string')throw Error('invalid V3 workspace');
  const decoded=await decodeWorkspaceV3(text);
  if(!same(base,decoded.raw))throw Error('V3 workspace contains non-JSON values');
  const plan=planNodeDeletionFromImported(decoded.raw as unknown as Record<string,unknown>,operation,decoded,true);
  if(plan.canCommit){
    try{prepareWorkspaceOperations(deletionInput(plan),plan.operations,{},decoded);}
    catch(error){plan.blockers.push({kind:'resource-reference',message:error instanceof Error?error.message:String(error)});plan.canCommit=false;}
  }
  return plan;
}
export async function stageNodeDeletionV3(base:unknown,preview:NodeDeletionPreview){
  if(!same(base,preview.baseline))throw Error('workspace changed since deletion preview');
  const plan=await previewNodeDeletionV3(base,preview.operation);
  if(!plan.canCommit)throw Error(`deletion has unresolved conflicts: ${JSON.stringify(plan.blockers)}`);
  const decoded=await decodeWorkspaceV3(JSON.stringify(plan.baseline));
  const prepared=appendDeletedCitations(prepareWorkspaceOperations(deletionInput(plan),plan.operations,{},decoded),plan);
  await decodeWorkspaceV3(JSON.stringify(prepared.workspace));
  const history:NodeDeletionHistory={format:'mailuo-node-deletion-history',version:1,before:structuredClone(plan.baseline),after:structuredClone(prepared.workspace)};
  return {...prepared,history};
}

export interface NodeDeletionBatchPreview {
  operation:NodeDeletionBatchOperation;
  /** Effects are listed in the order used to construct the complete candidate. */
  deletions:ReturnType<typeof publicNodeDeletionPreview>[];
  /** Remaining selections and their reasons if no safe deletion order can be found. */
  blockedDeletions:ReturnType<typeof publicNodeDeletionPreview>[];
  canCommit:boolean;
  /** Private baseline for stale-preview checking; not sent by the CLI. */
  baseline:Record<string,unknown>;
}

async function prepareNodeDeletionBatchV3(base:unknown,operation:NodeDeletionBatchOperation){
  assertPreservableJson(base);assertPreservableJson(operation,'operation');
  const decoded=await decodeWorkspaceV3(JSON.stringify(base));
  if(!same(base,decoded.raw))throw Error('V3 workspace contains non-JSON values');
  const marker=decoded.raw.mailuoLocalSnapshot;
  if(marker&&typeof marker==='object'&&!Array.isArray(marker)&&(marker as Record<string,unknown>).format==='mailuo-local-snapshot-session')
    throw Error('named snapshot must be restored by the browser before editing');
  if(!operation||operation.type!=='record.delete-linked.batch'||Object.keys(operation).some(key=>!['type','items'].includes(key))||
    !Array.isArray(operation.items)||!operation.items.length)throw Error('invalid node deletion batch');
  const ids=new Set<string>(),records=decoded.editor.snapshot.records;
  for(const item of operation.items){
    if(!item||typeof item!=='object'||Array.isArray(item)||typeof item.id!=='string'||!item.id.trim()||
      Object.keys(item).some(key=>!['id','expectedRevision'].includes(key)))throw Error('invalid node deletion batch item');
    if(ids.has(item.id))throw Error(`duplicate node deletion ${item.id}`);ids.add(item.id);
    if(item.expectedRevision!==undefined&&(!Number.isSafeInteger(item.expectedRevision)||item.expectedRevision<0))throw Error('invalid expected record revision');
    const record=records.get(item.id);
    if(!record)throw Error(`missing record ${item.id}`);
    if(item.expectedRevision!==undefined&&(record.revision??0)!==item.expectedRevision)throw Error('stale record revision');
  }
  const baseline=structuredClone(decoded.raw) as unknown as Record<string,unknown>;
  let workspace=structuredClone(baseline);
  const remaining=operation.items.map(item=>item.id),deletions:NodeDeletionBatchPreview['deletions']=[];
  const changes=new Map<string,WorkspaceChange>();
  while(remaining.length){
    const blocked:NodeDeletionBatchPreview['blockedDeletions']=[];
    let advanced=false;
    for(const [index,id] of remaining.entries()){
      // Revisions were checked together against the original baseline. Earlier deletions may
      // legitimately update another selected record's optional references and revision.
      const plan=await previewNodeDeletionV3(workspace,{type:'record.delete-linked',id});
      if(!plan.canCommit){blocked.push(publicNodeDeletionPreview(plan));continue;}
      const staged=await stageNodeDeletionV3(workspace,plan);
      workspace=staged.workspace;deletions.push(publicNodeDeletionPreview(plan));remaining.splice(index,1);
      for(const change of staged.changes){
        const key=JSON.stringify([change.kind,change.id]),first=changes.get(key);
        changes.set(key,first?{...first,after:structuredClone(change.after)} as WorkspaceChange:structuredClone(change));
      }
      advanced=true;break;
    }
    if(!advanced)return {plan:{operation:structuredClone(operation),deletions,blockedDeletions:blocked,canCommit:false,baseline},workspace,changes:[...changes.values()]};
  }
  return {plan:{operation:structuredClone(operation),deletions,blockedDeletions:[],canCommit:true,baseline},workspace,changes:[...changes.values()]};
}

/** Preview the whole selection without exposing or publishing intermediate workspace states. */
export async function previewNodeDeletionBatchV3(base:unknown,operation:NodeDeletionBatchOperation):Promise<NodeDeletionBatchPreview>{
  assertPreservableJson(base);assertPreservableJson(operation,'operation');
  const capturedBase=structuredClone(base),capturedOperation=structuredClone(operation);
  const result=await prepareNodeDeletionBatchV3(capturedBase,capturedOperation);
  if(!same(base,capturedBase)||!same(operation,capturedOperation))throw Error('workspace or deletion request changed during preview');
  return result.plan;
}

/** A batch is committed only after the complete preview still matches its original baseline. */
export async function stageNodeDeletionBatchV3(base:unknown,preview:NodeDeletionBatchPreview){
  assertPreservableJson(base);assertPreservableJson(preview,'preview');
  const capturedBase=structuredClone(base),capturedPreview=structuredClone(preview);
  if(!same(capturedBase,capturedPreview.baseline))throw Error('workspace changed since deletion preview');
  const prepared=await prepareNodeDeletionBatchV3(capturedBase,capturedPreview.operation);
  if(!same(capturedPreview,prepared.plan))throw Error('deletion preview changed');
  if(!same(base,capturedBase)||!same(preview,capturedPreview))throw Error('workspace or deletion preview changed during preparation');
  if(!prepared.plan.canCommit)throw Error(`deletion has unresolved conflicts: ${JSON.stringify(prepared.plan.blockedDeletions)}`);
  const history:NodeDeletionHistory={format:'mailuo-node-deletion-history',version:1,
    before:structuredClone(prepared.plan.baseline),after:structuredClone(prepared.workspace)};
  return {workspace:prepared.workspace,changes:prepared.changes,history};
}

/** Edit the preserved relation and remove its marker only when every required role is complete. */
export async function updatePendingRelationV3(base:unknown,operation:PendingRelationUpdateOperation){
  assertPreservableJson(base);assertPreservableJson(operation,'operation');
  const decoded=await decodeWorkspaceV3(JSON.stringify(base));
  if(!same(base,decoded.raw))throw Error('V3 workspace contains non-JSON values');
  const marker=decoded.raw.mailuoLocalSnapshot;
  if(marker&&typeof marker==='object'&&!Array.isArray(marker)&&(marker as Record<string,unknown>).format==='mailuo-local-snapshot-session')
    throw Error('named snapshot must be restored by the browser before editing');
  if(!operation||operation.type!=='relation.pending.update'||typeof operation.id!=='string'||!operation.id.trim()||
    Object.keys(operation).some(key=>!['type','id','expectedRevision','roles','fields'].includes(key)))throw Error('invalid pending relation operation');
  if(operation.expectedRevision!==undefined&&(!Number.isSafeInteger(operation.expectedRevision)||operation.expectedRevision<0))throw Error('invalid expected relation revision');
  if(operation.roles===undefined&&operation.fields===undefined)throw Error('supply roles or fields to update');
  if(operation.roles!==undefined)object(operation.roles,'pending relation roles');
  if(operation.fields!==undefined)object(operation.fields,'pending relation fields');
  const snapshot=decoded.editor.snapshot,old=snapshot.relations.get(operation.id);
  if(!old?.mailuoRelationCompletion)throw Error('relation is not incomplete');
  if(operation.expectedRevision!==undefined&&(old.revision??0)!==operation.expectedRevision)throw Error('stale relation revision');
  const type=decoded.editor.schema.getRelationType(old.typeId);if(!type)throw Error('missing relation type');
  const roles=structuredClone({...old.roles,...operation.roles});
  const fields=structuredClone({...old.fields,...operation.fields});
  const next={...structuredClone(old),roles,fields};
  const missing=Object.entries(type.roles).flatMap(([role,rule])=>{
    const participants=roles[role];if(participants!==undefined&&!Array.isArray(participants))throw Error(`invalid participants for ${role}`);
    const actual=participants?.length??0;return actual<rule.min?[{role,minimum:rule.min,actual}]:[];
  });
  const previous=new Map(old.mailuoRelationCompletion.missing.map(item=>[item.role,item.actual]));
  if(missing.some(item=>!previous.has(item.role)||item.actual<previous.get(item.role)!))
    throw Error('repair cannot create additional missing roles');
  if(missing.length)next.mailuoRelationCompletion={format:'mailuo-relation-completion',version:1,status:'incomplete',missing};
  else delete next.mailuoRelationCompletion;
  const graphOp={type:'relation.upsert',expectedRevision:old.revision??0,value:next};
  const prepared=prepareWorkspaceOperations(decoded.raw as unknown as Record<string,unknown>,[graphOp],{},decoded);
  await decodeWorkspaceV3(JSON.stringify(prepared.workspace));
  const history:NodeDeletionHistory={format:'mailuo-node-deletion-history',version:1,
    before:structuredClone(decoded.raw) as unknown as Record<string,unknown>,after:structuredClone(prepared.workspace)};
  return {...prepared,history};
}
/** Both entry points give the same transaction code a detached, validated document. */
export function prepareVersionedWorkspaceBatch(workspace:unknown,operations:unknown,options:{preview?:boolean}={}):Promise<VersionedWorkspaceBatchResult>{
  return prepareVersionedBatch(workspace,operations,options,stageDecodedWorkspaceBatchV3);
}

/** Validate and dispatch one V3 workspace transaction without downgrading its graph. */
export async function prepareWorkspaceBatchV3(base:unknown,raw:unknown,options:{preview?:boolean}={}):Promise<PreparedWorkspace>{
  assertPreservableJson(base);assertPreservableJson(raw,'operations');
  const decoded=await decodeWorkspaceV3(JSON.stringify(base));
  if(!same(base,decoded.raw))throw Error('V3 workspace contains non-JSON values');
  const prepared=await stageDecodedWorkspaceBatchV3(decoded.raw,raw,options);
  if(!prepared.blocked)await validateWorkspaceJson(JSON.stringify(prepared.workspace),'0.5.3');
  return prepared;
}
// Both publication boundaries validate the final V3 data, including any
// metadata retained after this graph/view stage. This result is still private.
async function stageDecodedWorkspaceBatchV3(document:PortablePackV3,raw:unknown,
  options:{preview?:boolean},history=false):Promise<PreparedWorkspace>{
  if(!Array.isArray(raw)||!raw.length)throw Error('operations must be a nonempty array');
  const special=raw.some(item=>item&&typeof item==='object'&&!Array.isArray(item)&&
    (item.type==='record.delete-linked'||item.type==='record.delete-linked.batch'||item.type==='relation.pending.update'));
  if(special){
    if(raw.length!==1)throw Error('this operation must be the only operation in its transaction');
    const op=object(raw[0],'operations[0]');
    if(op.type==='record.delete-linked'){
      const plan=await previewNodeDeletionV3(document,op as unknown as NodeDeletionOperation),summary=publicNodeDeletionPreview(plan);
      if(!plan.canCommit){
        if(options.preview)return {workspace:structuredClone(document) as unknown as Record<string,unknown>,changes:[],deletionPreviews:[summary],blocked:true};
        throw Error(`deletion has unresolved conflicts: ${JSON.stringify(plan.blockers)}`);
      }
      const result=await stageNodeDeletionV3(document,plan);return {...result,deletionPreviews:[summary]};
    }
    if(op.type==='record.delete-linked.batch'){
      const plan=await previewNodeDeletionBatchV3(document,op as unknown as NodeDeletionBatchOperation);
      const summaries=[...plan.deletions,...plan.blockedDeletions];
      if(!plan.canCommit){
        if(options.preview)return {workspace:structuredClone(document) as unknown as Record<string,unknown>,changes:[],deletionPreviews:summaries,blocked:true};
        throw Error(`deletion has unresolved conflicts: ${JSON.stringify(plan.blockedDeletions)}`);
      }
      const result=await stageNodeDeletionBatchV3(document,plan);return {...result,deletionPreviews:summaries};
    }
    return updatePendingRelationV3(document,op as unknown as PendingRelationUpdateOperation);
  }
  const marker=document.mailuoLocalSnapshot;
  if(!options.preview&&marker&&typeof marker==='object'&&!Array.isArray(marker)&&(marker as Record<string,unknown>).format==='mailuo-local-snapshot-session')
    throw Error('named snapshot must be restored by the browser before editing');
  const prepared=prepareWorkspaceOperations(document as unknown as Record<string,unknown>,raw,options,transactionInput(document),history);
  if(!prepared.blocked){
    const structuralPreviews:NonNullable<PreparedWorkspace['structuralPreviews']>=[];
    const viewIds=new Set<string>(raw.flatMap(item=>item&&typeof item==='object'&&item.type==='view.edit'&&typeof item.viewId==='string'?[item.viewId]:[]));
    for(const viewId of viewIds){
      const plan=planStructuralViewChange(document as unknown as Record<string,unknown>,prepared.workspace,viewId);
      if(!plan.removed.length&&!plan.bindings.length)continue;
      structuralPreviews.push({viewId,removed:plan.removed,bindings:plan.bindings,blockers:plan.blockers});
      if(plan.blockers.length){
        if(options.preview)return {workspace:structuredClone(document) as unknown as Record<string,unknown>,changes:[],structuralPreviews,blocked:true};
        throw new StructuralDependencyError(plan,'视图结构变更存在无法安全处理的依赖：');
      }
      const change=prepared.changes.find(item=>item.kind==='view'&&item.id===viewId);
      const view=(prepared.workspace.views as ViewDefinition[]).find(item=>item.id===viewId);
      if(change?.kind==='view'&&view)change.after={present:true,value:history?view:structuredClone(view)};
    }
    if(structuralPreviews.length)prepared.structuralPreviews=structuralPreviews;
    const relationIds=new Set(raw.flatMap(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.type==='relation.upsert'&&
      item.value&&typeof item.value==='object'&&typeof item.value.id==='string'?[item.value.id as string]:[]));
    if(relationIds.size)assertNoNewInvalidRelationBranches(document,prepared.workspace,relationIds);
  }
  return prepared;
}
/** A deletion history can be handed to a unified history owner and safely serialized. */
export function undoNodeDeletion(current:unknown,history:NodeDeletionHistory){
  if(history?.format!=='mailuo-node-deletion-history'||history.version!==1||!same(current,history.after))throw Error('workspace changed since deletion; cannot undo');
  return structuredClone(history.before);
}
export function redoNodeDeletion(current:unknown,history:NodeDeletionHistory){
  if(history?.format!=='mailuo-node-deletion-history'||history.version!==1||!same(current,history.before))throw Error('workspace changed since undo; cannot redo');
  return structuredClone(history.after);
}

/** Prepare an isolated workspace transaction while preserving unrelated resources. */
export function prepareWorkspaceBatch(base:unknown,raw:unknown,options:{preview?:boolean}={}):PreparedWorkspace{
  const input=object(base,'workspace');
  if(input.format!=='mailuo-workspace')throw Error('workspace must be a mailuo-workspace JSON object');
  if(Array.isArray(raw)&&raw.some(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.type==='record.delete-linked')){
    if(input.formatVersion!=='0.5.1')throw Error('record.delete-linked requires a validated 0.5.1 workspace or the V2 adapter');
    if(raw.length!==1)throw Error('record.delete-linked must be the only operation in its transaction');
    const operation=object(raw[0],'operations[0]') as unknown as NodeDeletionOperation;
    const plan=previewNodeDeletion(input,operation),summary=publicNodeDeletionPreview(plan);
    if(!plan.canCommit){
      if(options.preview)return {workspace:structuredClone(input),changes:[],deletionPreviews:[summary],blocked:true};
      throw Error(`deletion has unresolved conflicts: ${JSON.stringify(plan.blockers)}`);
    }
    const prepared=stageNodeDeletion(input,plan);
    return {...prepared,deletionPreviews:[summary]};
  }
  return prepareWorkspaceOperations(input,raw,options);
}
type ViewEditMoveSource={operationIndex:number;type:'node-display.move'|'node-displays.move';op:NodeDisplayMoveOp};

/** Flatten both move command shapes while retaining the source operation index for the preview. */
function viewEditMoveSources(operations:readonly ViewOp[]):ViewEditMoveSource[]{
  const sources:ViewEditMoveSource[]=[];
  operations.forEach((operation,operationIndex)=>{
    if(operation.type==='node-display.move')sources.push({operationIndex,type:operation.type,op:operation});
    else if(operation.type==='node-displays.move')for(const op of operation.items)
      sources.push({operationIndex,type:operation.type,op});
  });
  return sources;
}

/**
 * Plan against the exact ViewDefinition that ViewEditor.transact() reaches before its first move.
 * The prefix is replayed through an isolated ViewEditor with the same graph and options, so every
 * allowed authoredDisplay edit (not only view.setting) is reflected in the planning base.
 */
function authoredViewBeforeFirstMove(target:ViewTransaction,operations:readonly ViewOp[],graph?:AuthoredDisplayGraph,
  options:{authoredLayerDepth?:'v3';deferRelationLayerMismatch?:boolean}={}):ViewDefinition{
  const firstMove=operations.findIndex(isViewMoveOperation);
  if(firstMove<=0)return target.view;
  // The enclosing transaction diagnoses the complete final state; replaying domain diagnosis at
  // this intermediate point would reject a setting that the following moves can still repair.
  return replayPrefixForPlanning(target.view,operations.slice(0,firstMove),graph,options);
}

function workspaceViewEditPreview(viewId:string,sources:readonly ViewEditMoveSource[],plan:ReturnType<typeof planNodeDisplayMoves>):WorkspaceViewEditPreview{
  const previews=new Map(plan.previews.map(preview=>[preview.operation.id,preview]));
  const operations:WorkspaceViewEditMoveOperation[]=[];
  let cursor=0;
  while(cursor<sources.length){
    const first=sources[cursor],group:ViewEditMoveSource[]=[];
    while(cursor<sources.length&&sources[cursor].operationIndex===first.operationIndex)group.push(sources[cursor++]);
    operations.push({operationIndex:first.operationIndex,type:first.type,nodeDisplayIds:group.map(source=>source.op.id),
      nodes:group.map(source=>{const preview=previews.get(source.op.id);
        if(!preview)throw Error(`node display ${source.op.id} was not present in the move plan`);
        return {operationIndex:source.operationIndex,nodeDisplayId:source.op.id,beforeLayerId:preview.sourceLayerId,afterLayerId:preview.targetLayerId};})});
  }
  return {viewId,operations,nodeDisplayIds:sources.map(source=>source.op.id),relations:plan.relations,
    transitions:plan.transitions,conflicts:plan.conflicts,canCommit:plan.canCommit};
}

// V3 sources are detached or recursively frozen, and already decoded.
// Stage on these indexes, without a second editor or an independent undo log.
type TransactionInput={views:ViewDefinition[]}&({editor:WorkspaceEditor}|{snapshot:GraphSnapshot;schema:SchemaRegistry});
function transactionInput(document:PortablePackV3):TransactionInput{
  const snapshot=indexWorkspaceGraph(document);
  return {views:document.views,snapshot,get schema(){return SchemaRegistry.fromWorkspace(document.schema);}};
}

function prepareWorkspaceOperations(input:Record<string,unknown>,raw:unknown,options:{preview?:boolean}={},
  imported?:TransactionInput,history=false):PreparedWorkspace{
  // The validated document belongs exclusively to this preparation.
  // Graph, schema and view editors replace changed rows and collections.
  const workspace=imported&&'snapshot' in imported?{...input}:structuredClone(input);
  const source:TransactionInput=imported??importWorkspaceJson(JSON.stringify(workspace),'local.workspace');
  const {views}=source;
  const operations=parseWorkspaceOperations(raw,history);
  const graphOperations=operations.filter((op):op is GraphOperation=>op.type!=='view.edit'&&op.type!=='view.style.set'&&op.type!=='view.style.clear'&&op.type!=='view.style.rule.set'&&op.type!=='view.style.rule.remove'&&op.type!=='context.upsert');
  const before='snapshot' in source?source.snapshot:source.editor.snapshot;
  const schemaChanges=graphOperations.some(op=>op.type.startsWith('schema.'));
  let beforeSchema:ReturnType<SchemaRegistry['toJSON']>={recordTypes:[],relationTypes:[]};
  let after=before,afterSchema=beforeSchema;
  if(graphOperations.length){
    // parseWorkspaceOperations already checked and captured each command.
    if('editor' in source){
      if(schemaChanges)beforeSchema=source.editor.schema.toJSON();
      source.editor.transact(graphOperations);
      after=source.editor.snapshot;
      if(schemaChanges)afterSchema=source.editor.schema.toJSON();
    }else{
      const schema=source.schema;
      if(schemaChanges)beforeSchema=schema.toJSON();
      const {draft}=stageGraphTransaction({snapshot:before,schema},graphOperations,{allowIncompleteRelations:true});
      after=draft.snapshot;
      if(schemaChanges)afterSchema=draft.schema.toJSON();
    }
  }
  const targets=new Map<string,{kind:GraphKind;id:string}>();
  for(const op of graphOperations){
    if(op.type==='relation.semantic.upsert'||op.type==='relation.semantic.remove'){
      targets.set(JSON.stringify(['relation',op.relationId]),{kind:'relation',id:op.relationId});
      continue;
    }
    const kind:GraphKind=op.type==='record.upsert'||op.type==='record.delete'?'record':op.type==='relation.upsert'||op.type==='relation.delete'?'relation':op.type==='source.upsert'?'source':
      op.type==='schema.relation.publish'?'relation-type':'record-type';
    const id=op.type==='record.delete'||op.type==='relation.delete'?op.id:op.type==='schema.migrate'?op.value.next.id:op.value.id;
    targets.set(JSON.stringify([kind,id]),{kind,id});
  }
  // A migration changes every matching record even when there is no record.upsert operation.
  if(graphOperations.some(op=>op.type==='schema.migrate'))for(const id of new Set([...before.records.keys(),...after.records.keys()]))
    if(!same(before.records.get(id),after.records.get(id)))targets.set(JSON.stringify(['record',id]),{kind:'record',id});
  const changes:WorkspaceChange[]=[],movePreviews:NodeDisplayMovePreview[]=[],viewEditPreviews:WorkspaceViewEditPreview[]=[];
  for(const {kind,id} of targets.values()){
    const previous=value(before,beforeSchema,kind,id),next=value(after,afterSchema,kind,id);
    if(!same(previous,next))changes.push({kind,id,before:previous,after:next});
  }
  if(changes.some(change=>change.kind==='record'))workspace.records=[...after.records.values()];
  if(changes.some(change=>change.kind==='relation'))workspace.relations=[...after.relations.values()];
  if(changes.some(change=>change.kind==='source'))workspace.sources=[...after.sources.values()];
  const recordTypes=new Set(changes.filter(change=>change.kind==='record-type').map(change=>change.id));
  const relationTypes=new Set(changes.filter(change=>change.kind==='relation-type').map(change=>change.id));
  if(recordTypes.size||relationTypes.size){
    const schema={...object(workspace.schema,'workspace.schema')};
    workspace.schema=schema;
    if(recordTypes.size)schema.recordTypes=updateTypes(schema.recordTypes,afterSchema.recordTypes,recordTypes);
    if(relationTypes.size)schema.relationTypes=updateTypes(schema.relationTypes,afterSchema.relationTypes,relationTypes);
  }
  const viewOperations=operations.filter((op):op is ViewEditOperation|ViewStyleSetOperation|ViewStyleClearOperation|ViewNodeRuleSetOperation|ViewNodeRuleRemoveOperation=>
    op.type==='view.edit'||op.type==='view.style.set'||op.type==='view.style.clear'||op.type==='view.style.rule.set'||op.type==='view.style.rule.remove');
  const semanticIds=new Set(graphOperations.flatMap(op=>
    op.type==='relation.semantic.upsert'||op.type==='relation.semantic.remove'?[op.relationId]:[]));
  if(semanticIds.size){
    if(viewOperations.some(op=>op.type!=='view.edit'||op.operations.some(item=>
      item.type!=='node-display.add'&&item.type!=='relation-display.add'&&
      !(item.type==='relation-display.semantics.set'&&semanticIds.has(item.relationId)))))
      throw Error('关系语义与图层显示将同步更新，请单独提交其他视图修改。');
    synchronizeSemanticViews(input,workspace,before,after,semanticIds,changes,history);
  }
  if(viewOperations.length){
    const implicit=views.length===0;
    const startingViews=workspaceStartingViews(semanticIds.size?((workspace.views as ViewDefinition[]|undefined)??views):views);
    const startingById=new Map(startingViews.map(view=>[view.id,view]));
    const viewEditors=new Map<string,ViewTransaction>();
    for(const op of viewOperations){
      const origin=startingById.get(op.viewId);
      if(!origin)throw Error(`view ${op.viewId} not found`);
      const target=viewEditors.get(op.viewId)??('snapshot' in source?stageWorkspaceView(origin):new ViewEditor(origin));
      viewEditors.set(op.viewId,target);
      if(op.type==='view.edit'){
        try{assertViewEditOperationOrder(op.operations);}
        catch(error){
          if(options.preview)return {workspace:structuredClone(input),changes:[],movePreviews,viewEditPreviews,blocked:true};
          throw error;
        }
        const moveSources=viewEditMoveSources(op.operations);
        const viewOptions:{authoredLayerDepth?:'v3';deferRelationLayerMismatch?:boolean}={
          ...(input.formatVersion==='0.5.3'?{authoredLayerDepth:'v3' as const}:{}),
          ...(moveSources.length?{deferRelationLayerMismatch:true}:{})
        };
        if(moveSources.length){
          // One plan, one final arrangement. Per-operation previews cannot decide whether the
          // batch is committable; only the complete conflict set and canCommit do.
          let plan:ReturnType<typeof planNodeDisplayMoves>;
          try{
            plan=planNodeDisplayMoves(authoredViewBeforeFirstMove(target,op.operations,after,viewOptions),after,
              moveSources.map(source=>source.op));
          }catch(error){
            if(options.preview)return {workspace:structuredClone(input),changes:[],movePreviews,viewEditPreviews,blocked:true};
            throw error;
          }
          movePreviews.push(...plan.previews);
          viewEditPreviews.push(workspaceViewEditPreview(op.viewId,moveSources,plan));
          if(!plan.canCommit){
            if(options.preview)return {workspace:structuredClone(input),changes:[],movePreviews,viewEditPreviews,blocked:true};
            throw Error(`view.edit has unresolved conflicts: ${JSON.stringify(plan.conflicts)}`);
          }
        }
        // parseWorkspaceOperations already detached and checked this exact
        // sequence. The public executeViewBatch still validates raw input.
        try{target.transact(op.operations,after,viewOptions);}
        catch(error){
          if(options.preview)return {workspace:structuredClone(input),changes:[],movePreviews,viewEditPreviews,blocked:true};
          throw error;
        }
      }
      else if(op.type==='view.style.set'||op.type==='view.style.clear')applyViewStyleOperation(target,op,after);
      else applyViewNodeRuleOperation(target,op,after);
    }
    const changedViews=new Map<string,ViewDefinition>();
    for(const [id,editor] of viewEditors){
      const previous=startingById.get(id)!;
      const next=editor.view;
      if(same(previous,next))continue;
      changedViews.set(id,next);
      // Only the history finalizer can borrow the old immutable view and
      // the privately staged result. Public batches own mutable copies.
      const existing=changes.find(change=>change.kind==='view'&&change.id===id);
      if(existing)existing.after={present:true,value:history?next:structuredClone(next)};
      else changes.push({kind:'view',id,before:implicit?{present:false}:{present:true,value:history?previous:structuredClone(previous)},
        after:{present:true,value:history?next:structuredClone(next)}});
    }
    if(changedViews.size){
      if(implicit)workspace.views=[changedViews.get('default')!];
      else workspace.views=(workspace.views as ViewDefinition[]).map(view=>changedViews.get(view.id)??view);
    }
  }
  const contextOperations=operations.filter((op):op is ContextUpsertOperation=>op.type==='context.upsert');
  if(contextOperations.length){
    const original=documents(workspace.contexts===undefined?[]:workspace.contexts,'current contexts');
    const originalVersions=documents(workspace.contextVersions===undefined?[]:workspace.contextVersions,'context versions');
    let active=structuredClone(original),versions=structuredClone(originalVersions);
    const touched=new Set<string>();
    for(const op of contextOperations){
      const document=structuredClone(op.document),id=document.context.id;
      const previous=active.find(item=>item.context.id===id);
      const actual=previous?.context.version??0;
      if(op.expectedVersion!==undefined&&op.expectedVersion!==actual)
        throw Error(`stale context version ${id}: expected ${op.expectedVersion}, actual ${actual}`);
      const next=previous?active.map(item=>item.context.id===id?document:item):[...active,document];
      versions=mergeContextSnapshots(active,next,versions);
      active=next;touched.add(id);
    }
    const refs:ContextReferenceContext={recordIds:new Set(after.records.keys()),relationIds:new Set(after.relations.keys()),sourceIds:new Set(after.sources.keys())};
    const committed=prepareContextCommit(active,active,versions,refs);
    if(!sameContext(original,committed.contexts))workspace.contexts=committed.contexts;
    if(!sameContext(originalVersions,committed.contextVersions))workspace.contextVersions=committed.contextVersions;
    const added=committed.contextVersions.slice(originalVersions.length);
    for(const id of touched){
      const previous=original.find(item=>item.context.id===id),next=committed.contexts.find(item=>item.context.id===id)!;
      const versionsAdded=added.filter(item=>item.context.id===id);
      if(!sameContext(previous,next)||versionsAdded.length)
        changes.push({kind:'context',id,before:previous?{present:true,value:structuredClone(previous)}:{present:false},
          after:{present:true,value:structuredClone(next)},versionsAdded:structuredClone(versionsAdded)});
    }
  }
  const deletes=graphOperations.filter((op):op is GraphDeletion=>op.type==='record.delete'||op.type==='relation.delete');
  if(deletes.length){
    const deletedRecords=new Set(deletes.filter(op=>op.type==='record.delete'&&!after.records.has(op.id)).map(op=>op.id));
    if(deletedRecords.size){
      const separation=planRecordSeparationRemoval(workspace.mailuoRecordSeparation,new Set(before.records.keys()),deletedRecords);
      if(separation.changed){
        const old=structuredClone(workspace.mailuoRecordSeparation);workspace.mailuoRecordSeparation=separation.value;
        changes.push({kind:'record-separation',id:'mailuoRecordSeparation',before:{present:true,value:old},after:{present:true,value:structuredClone(separation.value)}});
      }
    }
    assertDeletionReferences(workspace,after,deletes);
    for(const recordId of deletedRecords){
      const refs=opaqueDeletionReferences(input,workspace,new Set([recordId]),new Map(),new Set(),new Set([recordId]),recordId);
      if(refs.length)throw Error(`其他扩展仍引用被删除对象：${JSON.stringify(refs)}`);
    }
  }
  return {workspace,changes,...(movePreviews.length?{movePreviews}:{}),...(viewEditPreviews.length?{viewEditPreviews}:{})};
}
export {CutPasteHistoryController} from './cut-paste-history.js';
