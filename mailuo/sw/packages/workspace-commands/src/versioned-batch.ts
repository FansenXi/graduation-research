import {type PortablePackV3,decodeWorkspaceV2,decodeWorkspaceV3,importWorkspaceJson} from '../../package-io/src/index.js';
import {prepareWorkspaceBatch,type PreparedWorkspace,previewRelationReconnect,stageRelationReconnect,publicRelationReconnectPreview,
  undoRelationReconnect,redoRelationReconnect,assertPreservableJson} from './index.js';
import {citationOperationRegistry,prepareCitationBatchV2} from '../../citation-engine/src/index.js';
import {previewRelationLayerDeletion,stageRelationLayerDeletion,publicRelationLayerDeletionPreview,
  undoRelationLayerDeletion,redoRelationLayerDeletion} from './relation-layer-deletion.js';
import {sameValue} from './value-equality.js';
import {checkJsonData} from './json-data.js';
import {consumeHistoryBatchSource} from './workspace-history.js';
import {validateWorkspaceJson} from './workspace-validation.js';
import {previewRelationDeletion,publicRelationDeletionPreview} from './relation-deletion.js';
import {previewRecordFusion,publicRecordFusionPreview,prepareRecordSeparation} from './record-fusion.js';
import {planViewCollection} from './view-collection.js';
import {topicCommands,viewCollectionCommands} from './registry.js';
import {applyBranchCopy} from './branch-copy.js';
import {applyBranchTransfer} from './branch-transfer.js';
import {applyTopicEdit} from './topic-edit.js';
import {applyTopicOutline} from './topic-outline.js';
import {applyTopicExtract} from './topic-extract.js';
import {prepareSchemaTypeRemoval,type SchemaTypeRemovalPreview} from './schema-type-removal.js';
import {previewContextVersionRestore} from './fusion-context.js';

// Values come from a JSON boundary and are validated before any operation is committed.
type JsonObject=Record<string,any>;
const own=(value:object,key:PropertyKey)=>Object.hasOwn(value,key);
const object=(value:unknown):value is JsonObject=>value!==null&&typeof value==='object'&&!Array.isArray(value);

export interface VersionedWorkspaceBatchResult {
  workspace:Record<string,unknown>;changes:unknown[];blocked?:boolean;
  movePreviews?:unknown[];viewEditPreviews?:unknown[];deletionPreviews?:unknown[];structuralPreviews?:unknown[];relationDeletionPreviews?:unknown[];reconnectPreviews?:unknown[];history?:unknown;
  fusionPreviews?:unknown[];
  typeRemovalPreview?:SchemaTypeRemovalPreview;
}

// Internal receipt for an immediately consumed private batch. This is not
// a validation API for persisted, user-supplied or subsequently mutated data.
// A receipt is consumed once and never keeps a returned object alive.
const validatedOutputs=new WeakSet<VersionedWorkspaceBatchResult>();
export function validatedBatchOutput(result:VersionedWorkspaceBatchResult):boolean{
  return validatedOutputs.delete(result);
}

/** The snapshot session extension is owned by the browser snapshot writer. */
export function assertGenericWritePreservesSnapshot(workspace:unknown):void{
  const marker=object(workspace)?workspace.mailuoLocalSnapshot:undefined;
  if(object(marker)&&marker.format==='mailuo-local-snapshot-session')
    throw Error('named snapshot cannot be written by the generic CLI; import and restore it in the browser');
}

function strictJsonText(value:unknown,label:string):string{
  checkJsonData(value,label,new Set(),true);
  let text;
  try{text=JSON.stringify(value);}catch(error){throw Error(`${label} is not a JSON value: ${error instanceof Error?error.message:String(error)}`);}
  if(typeof text!=='string')throw Error(`${label} contains values that cannot be preserved as JSON`);
  return text;
}
// The round-trip check already produced an independent copy. Preserve it
// for the transaction instead of cloning the same input again before await.
export function captureJson<T>(value:T,label:string):{text:string;captured:T}{
  const text=strictJsonText(value,label);
  const captured=JSON.parse(text);
  if(!sameValue(captured,value))throw Error(`${label} contains values that cannot be preserved as JSON`);
  return {text,captured};
}

/** Reject JS values which stringify would otherwise silently change. */
export function requireJsonValue(value:unknown,label='workspace'):string{
  return captureJson(value,label).text;
}
/** V2 is JSON, so reject JS values which stringify would otherwise silently change. */
export async function validateWorkspaceV2Value(workspace:unknown){
  const text=requireJsonValue(workspace);
  return decodeWorkspaceV2(text);
}

// An upsert describes the known record/relationship fields. Unknown sibling fields
// and the provenance payload remain attached unless the caller supplies a value.
function retainMissing(original:any,next:any):any{
  if(!object(original)||!object(next))return next;
  const result={...next};
  for(const [key,value] of Object.entries(original)){
    if(!own(next,key))Object.defineProperty(result,key,{value:structuredClone(value),enumerable:true,writable:true,configurable:true});
    else if(object(value)&&object(next[key]))result[key]=retainMissing(value,next[key]);
  }
  return result;
}
function retainUnknownFields(original:any,next:any,known:Set<string>):any{
  if(!object(original)||!object(next))return next;
  const result={...next};
  for(const [key,value] of Object.entries(original)){
    if(known.has(key))continue;
    if(!own(next,key))Object.defineProperty(result,key,{value:structuredClone(value),enumerable:true,writable:true,configurable:true});
    else if(object(value)&&object(next[key]))result[key]=retainMissing(value,next[key]);
  }
  return result;
}
const recordKeys=new Set(['id','typeId','schemaVersion','fields','roles','revision']);
const recordKeysWithFieldSources=new Set([...recordKeys].filter(key=>key!=='roles').concat(['mailuoFieldSources','mailuoNote']));
const typeKeys=new Set(['id','version','label','fields','roles']);
const fieldKeys=new Set(['id','label','dataType','required','defaultValue','validation','presentation']);
const validationKeys=new Set(['min','max','minLength','maxLength','choices']);
const presentationKeys=new Set(['editorId','rendererId','group','order']);
function retainType(original:any,next:any):any{
  if(!object(original)||!object(next))return next;
  const result=retainUnknownFields(original,next,typeKeys);
  if(Array.isArray(original.fields)&&Array.isArray(result.fields)){
    const old=new Map<string,any>(original.fields.filter(object).map(item=>[item.id,item]));
    result.fields=result.fields.map((field:any)=>{
      const previous=old.get(field?.id),retained=retainUnknownFields(previous,field,fieldKeys);
      for(const [name,keys] of [['validation',validationKeys],['presentation',presentationKeys]] as const){
        if(object(previous?.[name])&&!object(retained?.[name])){
          const lost=Object.keys(previous[name]).filter(key=>!keys.has(key));
          if(lost.length)throw Error(`schema field ${field.id}.${name} contains opaque data that cannot be preserved: ${lost.join(', ')}`);
        }
      }
      if(object(previous?.validation)&&object(retained?.validation))retained.validation=retainUnknownFields(previous.validation,retained.validation,validationKeys);
      if(object(previous?.presentation)&&object(retained?.presentation))retained.presentation=retainUnknownFields(previous.presentation,retained.presentation,presentationKeys);
      return retained;
    });
  }
  if(object(original.roles)&&object(result.roles)){
    result.roles={...result.roles};
    for(const [role,value] of Object.entries(result.roles))
      result.roles[role]=retainUnknownFields(original.roles[role],value,new Set(['min','max','allowedTypes','label']));
  }
  return result;
}
const contextDocumentKeys=new Set(['format','formatVersion','context','sections','memberships','claims','anchors','paths','views','episodes']);
const contextKeys=new Set(['id','typeId','label','description','scope','focusRecordIds','activityRecordIds','claimIds','sourceIds','sectionIds','pathIds','anchorIds','viewIds','macroAnchorIds','status','author','version','createdAt','updatedAt','revisionHistory','provenance','coverageGaps']);
const contextEntryKeys={
  sections:new Set(['id','contextId','typeId','label','description','order','parentSectionId','membershipIds','pathIds','coverageGaps']),
  memberships:new Set(['id','contextId','sectionId','subject','role','reason','order','status','provenance','addedBy','addedAt']),
  claims:new Set(['id','contextId','subjectIds','activityIds','statement','evidence','interpretation','reviewStatus','author','createdAt','provenance']),
  anchors:new Set(['id','contextId','subject','macroRecordId','basis','relationIds','reason','weight','status','provenance']),
  paths:new Set(['id','contextId','label','steps','order','provenance']),
  views:new Set(['id','contextId','label','level','visibleSectionIds','visibleMembershipIds','layoutHints']),
  episodes:new Set(['id','sectionId','label','question','membershipIds','claimIds']),
};
function retainContext(original:any,next:any):any{
  if(!object(original)||!object(next))return next;
  const result=retainUnknownFields(original,next,contextDocumentKeys);
  result.context=retainUnknownFields(original.context,result.context,contextKeys);
  if(object(original.context?.scope)&&object(result.context?.scope))
    result.context.scope=retainUnknownFields(original.context.scope,result.context.scope,new Set(['timeRange','regions','keywords']));
  if(Array.isArray(original.context?.revisionHistory)&&Array.isArray(result.context?.revisionHistory)){
    const old=new Map(original.context.revisionHistory.filter(object).map((item:any)=>[item.revision,item]));
    result.context.revisionHistory=result.context.revisionHistory.map((item:any)=>
      retainUnknownFields(old.get(item?.revision),item,new Set(['revision','author','at','summary','ops'])));
  }
  for(const [key,known] of Object.entries(contextEntryKeys)){
    if(!Array.isArray(original[key])||!Array.isArray(result[key]))continue;
    const old=new Map(original[key].filter(object).map(item=>[item.id,item]));
    result[key]=result[key].map(item=>{
      const previous=old.get(item?.id),retained=retainUnknownFields(previous,item,known);
      if(object(previous?.subject)&&object(retained?.subject))retained.subject=retainUnknownFields(previous.subject,retained.subject,new Set(['kind','id']));
      if(object(previous?.evidence)&&object(retained?.evidence))retained.evidence=retainUnknownFields(previous.evidence,retained.evidence,new Set(['sourceIds','relationIds','note']));
      return retained;
    });
  }
  return result;
}
function retainOperationData(workspace:JsonObject,operations:unknown):unknown{
  if(!Array.isArray(operations))return operations;
  // Own the operation wrappers, but do not recopy potentially large authored
  // display settings. The input here is the detached JSON transaction.
  const operationsCopy=operations.map(op=>object(op)?{...op}:op);
  const maps=Object.fromEntries(['records','relations','sources'].map(key=>[key,new Map(workspace[key].map((item:any)=>[item.id,item]))]));
  const types={records:new Map(workspace.schema.recordTypes.map((item:any)=>[item.id,item])),relations:new Map(workspace.schema.relationTypes.map((item:any)=>[item.id,item]))};
  const contexts=new Map((workspace.contexts??[]).map((item:any)=>[item.context?.id,item]));
  for(const op of operationsCopy){
    if(!object(op))continue;
    // Future shared delete commands must not inherit the deleted object's metadata
    // if the same ID is subsequently created in this transaction.
    if(op.type==='record.delete'&&typeof op.id==='string'){maps.records.delete(op.id);continue;}
    if(op.type==='relation.delete'&&typeof op.id==='string'){maps.relations.delete(op.id);continue;}
    const key=op.type==='record.upsert'?'records':op.type==='relation.upsert'?'relations':op.type==='source.upsert'?'sources':undefined;
    if(key&&object(op.value)){
      const old:any=maps[key].get(op.value.id);
      op.value={...op.value};
      if(old){
        if(key==='records')for(const extension of ['mailuoFieldSources','mailuoNote'])
          if(!own(op.value,extension)&&own(old,extension))op.value[extension]=structuredClone(old[extension]);
        op.value=key==='sources'?retainMissing(old,op.value):retainUnknownFields(old,op.value,key==='records'?recordKeysWithFieldSources:recordKeys);
      }
      maps[key].set(op.value.id,op.value);
    }else if((op.type==='schema.publish'||op.type==='schema.relation.publish')&&object(op.value)){
      const map=op.type==='schema.publish'?types.records:types.relations;
      op.value=retainType(map.get(op.value.id),op.value);map.set(op.value.id,op.value);
    }else if(op.type==='schema.migrate'&&object(op.value)&&object(op.value.next)){
      op.value={...op.value,next:retainType(types.records.get(op.value.next.id),op.value.next)};
      types.records.set(op.value.next.id,op.value.next);
    }else if(op.type==='context.upsert'&&object(op.document)){
      const id=op.document.context?.id;
      op.document=retainContext(contexts.get(id),op.document);contexts.set(id,op.document);
    }
  }
  return operationsCopy;
}
// A renamed layer or a synchronized semantic display can replace a view while
// retaining every legacy position. Only an actual replacement needs a second
// validation before writing back metadata from the original coordinates.
function planPositionMetadata(before:JsonObject,prepared:any,operations:unknown):(()=>void)|undefined{
  if(before.views===prepared.workspace.views)return;
  const originals=new Map<string,any>((before.views??[]).map((view:any)=>[view.id,view]));
  const removed=new Set();
  if(Array.isArray(operations))for(const batch of operations){
    if(batch?.type!=='view.edit'||!Array.isArray(batch.operations))continue;
    for(const op of batch.operations)if(op?.type==='position.remove')removed.add(JSON.stringify([batch.viewId,op.id]));
  }
  const updates:{view:JsonObject;old:JsonObject;keys:string[]}[]=[];
  for(const view of prepared.workspace.views??[]){
    const old=originals.get(view.id);
    if(!old||old.positions===view.positions||!object(old.positions)||!object(view.positions))continue;
    const keys=Object.keys(view.positions).filter(id=>view.positions[id]!==old.positions[id]&&
      object(view.positions[id])&&object(old.positions[id])&&(!removed.size||!removed.has(JSON.stringify([view.id,id]))));
    if(keys.length)updates.push({view,old,keys});
  }
  if(!updates.length)return;
  return ()=>{
    const known=new Set(['x','y']);
    for(const {view,old,keys} of updates){
      for(const id of keys)view.positions[id]=retainUnknownFields(old.positions[id],view.positions[id],known);
      const change=prepared.changes.find((item:any)=>item.kind==='view'&&item.id===view.id);
      if(change?.after?.present&&change.after.value!==view)change.after.value=structuredClone(view);
    }
  };
}
function guardCitationReferences(before:JsonObject,after:JsonObject,deletionPreviews:any[]=[]):void{
  const sets=(workspace:JsonObject,key:string)=>new Set((workspace[key]??[]).map((item:any)=>item?.id));
  const sourcesBefore=sets(before,'sources'),sourcesAfter=sets(after,'sources');
  const recordsBefore=sets(before,'records'),recordsAfter=sets(after,'records');
  const relationsBefore=sets(before,'relations'),relationsAfter=sets(after,'relations');
  const cleaned=new Map<string,any>(deletionPreviews.flatMap(preview=>(preview.citations??[]).map((item:any)=>[item.citationId,item.target])));
  const remainingCitations=sets(after,'citations');
  for(const [index,version] of (before.sourceVersions??[]).entries()){
    const id=version?.sourceId;
    if(typeof id==='string'&&sourcesBefore.has(id)&&!sourcesAfter.has(id))throw Error(`workspace.sourceVersions[${index}] refers to removed source ${id}`);
  }
  for(const [index,citation] of (before.citations??[]).entries()){
    const target=citation?.target;
    const removed=target?.kind==='record'&&recordsBefore.has(target.id)&&!recordsAfter.has(target.id)||
      target?.kind==='relation'&&relationsBefore.has(target.id)&&!relationsAfter.has(target.id);
    if(removed){
      const expected=cleaned.get(citation?.id);
      if(!expected||expected.kind!==target.kind||expected.id!==target.id||remainingCitations.has(citation.id))
        throw Error(`workspace.citations[${index}] targets removed ${target.kind} ${target.id}`);
    }
    const locators=[citation?.locator,citation?.originalLocator,...(Array.isArray(citation?.history)?citation.history:[])];
    for(const locator of locators)if(typeof locator?.sourceId==='string'&&sourcesBefore.has(locator.sourceId)&&!sourcesAfter.has(locator.sourceId))
      throw Error(`workspace.citations[${index}] refers to removed source ${locator.sourceId}`);
  }
}

export {prepareVersionedWorkspaceBatch} from './index.js';
type PrepareV3=(raw:PortablePackV3,operations:unknown,
  options:{preview?:boolean},history:boolean)=>Promise<PreparedWorkspace>;

/** Capture inputs before asynchronous validation and never return a stale transaction. */
export async function prepareVersionedBatch(workspace:unknown,operations:unknown,options:{preview?:boolean},prepareV3:PrepareV3):Promise<VersionedWorkspaceBatchResult>{
  const privateSource=consumeHistoryBatchSource(workspace,operations);
  const {text:workspaceText,captured:capturedWorkspace}=privateSource
    ?{text:undefined,captured:workspace}:captureJson(workspace,'workspace');
  // A one-shot history source also authenticates its private operation
  // array by identity. It was already captured as JSON and deeply frozen.
  const {text:operationsText,captured:capturedOperations}=privateSource
    ?{text:undefined,captured:operations}:captureJson(operations,'operations');
  const {text:optionsText,captured:capturedOptions}=captureJson(options,'options');
  const result=await prepareCapturedWorkspaceBatch(capturedWorkspace,capturedOperations,capturedOptions,workspaceText,prepareV3,privateSource);
  // Compare the exact source again, including unknown metadata key order.
  // The original captures already resolved JSON round-trip fidelity.
  if((!privateSource&&(strictJsonText(workspace,'workspace')!==workspaceText||!sameValue(workspace,capturedWorkspace)||
    strictJsonText(operations,'operations')!==operationsText||!sameValue(operations,capturedOperations)))||
    strictJsonText(options,'options')!==optionsText||!sameValue(options,capturedOptions))
    throw Error('workspace transaction input changed during preparation');
  return result;
}

async function prepareCapturedWorkspaceBatch(workspace:unknown,operations:unknown,options:{preview?:boolean},
  workspaceText:string|undefined,prepareV3:PrepareV3,finishHistory:ReturnType<typeof consumeHistoryBatchSource>):Promise<VersionedWorkspaceBatchResult>{
  const sourceText=()=>workspaceText??JSON.stringify(workspace);
  async function checkedOutput(value:JsonObject,version:unknown){
    if(finishHistory){
      // Check every new descriptor before structural sharing. Validate domain
      // rules on the exact snapshot which history is going to publish.
      checkJsonData(value,'workspace',new Set(),true);
      return finishHistory(value);
    }
    await validateWorkspaceJson(requireJsonValue(value),version);
    return value;
  }
  if(Array.isArray(operations)&&operations.some(op=>object(op)&&typeof op.type==='string'&&(Object.hasOwn(topicCommands,op.type)||op.type==='topic.extract'))){
    if(!object(workspace)||operations.length!==1)throw Error('主题和分支操作必须单独提交。');
    if(!options.preview)assertGenericWritePreservesSnapshot(workspace);
    if(workspaceText!==undefined)await validateWorkspaceJson(workspaceText,workspace.formatVersion);
    const op=operations[0];
    if(op.type==='branch.transfer'){
      if(!object(op.data)||!object(op.data.workspace))throw Error('跨项目复制数据无效。');
      await validateWorkspaceJson(requireJsonValue(op.data.workspace,'branch transfer source'),'0.5.3');
    }
    const next=op.type==='topic.edit'?applyTopicEdit(workspace,op):op.type==='topic.outline'?applyTopicOutline(workspace,op):
      op.type==='topic.extract'?applyTopicExtract(workspace,op):
      op.type==='branch.transfer'?applyBranchTransfer(workspace,op):applyBranchCopy(workspace,op);
    const result={workspace:await checkedOutput(next,workspace.formatVersion),changes:[{kind:op.type,viewId:op.viewId}]};
    validatedOutputs.add(result);
    return result;
  }
  if(Array.isArray(operations)&&operations.some(op=>object(op)&&typeof op.type==='string'&&Object.hasOwn(viewCollectionCommands,op.type))){
    if(operations.length!==1)throw Error('视图管理操作必须单独提交。');
    const decoded=await decodeWorkspaceV3(sourceText());
    if(!options.preview)assertGenericWritePreservesSnapshot(decoded.raw);
    const prepared=planViewCollection(decoded,operations[0]);
    await decodeWorkspaceV3(requireJsonValue(prepared.workspace));
    return prepared;
  }
  if(Array.isArray(operations)&&operations.some(op=>object(op)&&op.type==='context.version.restore')){
    if(operations.length!==1)throw Error('专题版本恢复必须单独提交。');
    const op=operations[0],plan=await previewContextVersionRestore(workspace,op);
    if(!plan.canCommit){if(options.preview)return {workspace:structuredClone(workspace) as JsonObject,changes:[],blocked:true};throw Error(plan.blockers.join('；'));}
    if(!options.preview&&!op.expectedPreviewSha256)throw Error('恢复专题版本必须先预览。');
    if(!options.preview)assertGenericWritePreservesSnapshot(workspace);
    return {workspace:plan.candidate,changes:[{kind:'context-version-restore',contextId:op.contextId,version:op.version,mappings:plan.mappings}]};
  }
  if(Array.isArray(operations)&&operations.some(op=>object(op)&&op.type==='schema.type.remove')){
    if(operations.length!==1)throw Error('删除类型必须单独提交。');
    const {raw}=await decodeWorkspaceV3(sourceText());
    if(!options.preview)assertGenericWritePreservesSnapshot(raw);
    const plan=prepareSchemaTypeRemoval(raw,operations[0]);
    if(!plan.preview.canCommit&&!options.preview)throw Error(plan.preview.blockers.join(' '));
    if(plan.preview.canCommit)await decodeWorkspaceV3(requireJsonValue(plan.workspace));
    return {workspace:plan.workspace,changes:plan.changes,typeRemovalPreview:plan.preview,...(!plan.preview.canCommit?{blocked:true}:{})};
  }
  if(Array.isArray(operations)&&operations.some(op=>object(op)&&['record.fuse','record.separation.set'].includes(op.type))){
    if(operations.length!==1)throw Error('record fusion or separation must be the only operation in its transaction');
    const op=operations[0];
    await decodeWorkspaceV3(sourceText());
    if(!options.preview)assertGenericWritePreservesSnapshot(workspace);
    if(op.type==='record.separation.set'){
      const prepared=prepareRecordSeparation(workspace,op);
      await decodeWorkspaceV3(requireJsonValue(prepared.workspace));
      return prepared;
    }
    const plan=await previewRecordFusion(workspace,op),summary=publicRecordFusionPreview(plan);
    if(!plan.canCommit){
      if(options.preview)return {workspace:structuredClone(workspace) as JsonObject,changes:[],fusionPreviews:[summary],blocked:true};
      throw Error(`record fusion preview has unresolved conflicts: ${JSON.stringify(plan.blockers)}`);
    }
    if(!options.preview&&!op.expectedPreviewSha256)throw Error('record fusion commit requires the workspace-and-operation preview digest');
    return {workspace:plan.candidate,changes:plan.changes,fusionPreviews:[summary]};
  }
  if(Array.isArray(operations)&&operations.some(op=>object(op)&&['relation.display.remove','relation.delete-with-displays'].includes(op.type))){
    if(operations.length!==1)throw Error('relation deletion must be the only operation in its transaction');
    const plan=await previewRelationDeletion(workspace,operations[0]),summary=publicRelationDeletionPreview(plan);
    if(!plan.canCommit){
      if(options.preview)return {workspace:structuredClone(workspace) as JsonObject,changes:[],relationDeletionPreviews:[summary],blocked:true};
      throw Error(`relation deletion preview has unresolved conflicts: ${JSON.stringify(plan.blockers)}`);
    }
    if(!options.preview&&!operations[0].expectedPreviewSha256)throw Error('relation deletion commit requires the workspace-and-operation preview digest');
    if(!options.preview)assertGenericWritePreservesSnapshot(workspace);
    return {workspace:plan.candidate,changes:plan.changes,relationDeletionPreviews:[summary]};
  }
  if(Array.isArray(operations)&&operations.some(op=>object(op)&&op.type==='relation.layer.restore')){
    if(operations.length!==1)throw Error('relation.layer.restore must be the only operation in its transaction');
    const op=operations[0];requireJsonValue(op,'operation');
    if(Object.keys(op).some(key=>!['type','direction','history'].includes(key))||!['undo','redo'].includes(op.direction)||!object(op.history))
      throw Error('invalid relation.layer.restore operation');
    if(!options.preview)assertGenericWritePreservesSnapshot(workspace);
    const restored=await (op.direction==='undo'?undoRelationLayerDeletion(workspace,op.history):redoRelationLayerDeletion(workspace,op.history));
    if(!options.preview)assertGenericWritePreservesSnapshot(restored);
    return {workspace:restored,changes:[{kind:'relation-layer-deletion-restore',direction:op.direction}],
      relationDeletionPreviews:[{mode:op.direction,canCommit:true}],history:structuredClone(op.history)};
  }
  if(Array.isArray(operations)&&operations.some(op=>object(op)&&op.type==='relation.layer.delete')){
    if(operations.length!==1)throw Error('relation.layer.delete must be the only operation in its transaction');
    const plan=await previewRelationLayerDeletion(workspace,operations[0]),summary=publicRelationLayerDeletionPreview(plan);
    if(!plan.canCommit){
      if(options.preview)return {workspace:structuredClone(workspace) as JsonObject,changes:[],relationDeletionPreviews:[summary],blocked:true};
      throw Error(`relation deletion preview has unresolved conflicts: ${JSON.stringify(plan.blockers)}`);
    }
    if(!options.preview&&!operations[0].expectedPreviewSha256)throw Error('relation deletion commit requires the workspace-and-operation preview digest');
    if(!options.preview)assertGenericWritePreservesSnapshot(workspace);
    const result=await stageRelationLayerDeletion(workspace,plan);return {...result,relationDeletionPreviews:[summary]};
  }
  if(Array.isArray(operations)&&operations.some(op=>object(op)&&op.type==='relation.branch.restore')){
    if(operations.length!==1)throw Error('relation.branch.restore must be the only operation in its transaction');
    const op=operations[0];requireJsonValue(op,'operation');
    if(Object.keys(op).some(key=>!['type','direction','history'].includes(key))||!['undo','redo'].includes(op.direction)||!object(op.history))
      throw Error('invalid relation.branch.restore operation');
    if(!options.preview)assertGenericWritePreservesSnapshot(workspace);
    const restored=await (op.direction==='undo'?undoRelationReconnect(workspace,op.history):redoRelationReconnect(workspace,op.history));
    if(!options.preview)assertGenericWritePreservesSnapshot(restored);
    return {workspace:restored,changes:[{kind:'relation-reconnect-restore',direction:op.direction}],
      reconnectPreviews:[{mode:op.direction,canCommit:true}],history:structuredClone(op.history)};
  }
  if(Array.isArray(operations)&&operations.some(op=>object(op)&&op.type==='relation.branch.reconnect')){
    if(operations.length!==1)throw Error('relation.branch.reconnect must be the only operation in its transaction');
    const plan=await previewRelationReconnect(workspace,operations[0]),summary=publicRelationReconnectPreview(plan);
    if(!plan.canCommit){
      if(options.preview)return {workspace:structuredClone(workspace) as JsonObject,changes:[],reconnectPreviews:[summary],blocked:true};
      throw Error(`reconnect preview has unresolved conflicts: ${JSON.stringify(plan.blockers)}`);
    }
    if(!options.preview&&!operations[0].expectedPreviewSha256)throw Error('reconnect commit requires the workspace-and-operation preview digest');
    if(!options.preview)assertGenericWritePreservesSnapshot(workspace);
    const result=await stageRelationReconnect(workspace,plan);return {...result,reconnectPreviews:[summary]};
  }
  if(!object(workspace))return prepareWorkspaceBatch(workspace,operations,options);
  if(workspace.formatVersion==='0.5.1'){
    importWorkspaceJson(sourceText(),'local.workspace');
    if(!options.preview)assertGenericWritePreservesSnapshot(workspace);
    requireJsonValue(operations,'operations');
    const prepared=prepareWorkspaceBatch(workspace,retainOperationData(workspace,operations),options);
    if(prepared.blocked)return {...prepared,workspace:structuredClone(workspace)};
    planPositionMetadata(workspace,prepared,operations)?.();
    guardCitationReferences(workspace,prepared.workspace,prepared.deletionPreviews);
    importWorkspaceJson(requireJsonValue(prepared.workspace),'local.workspace');
    return prepared;
  }
  if(workspace.formatVersion==='0.5.3'){
    // This private capture was parsed from these exact bytes. A successful
    // decode for the same bytes already establishes the complete V3 domain
    // checks, including all nested extensions and resources.
    if(workspaceText!==undefined)await validateWorkspaceJson(workspaceText,'0.5.3');
    const raw=workspace as PortablePackV3;
    if(!options.preview)assertGenericWritePreservesSnapshot(raw);
    const preferenceOps=Array.isArray(operations)?operations.filter(op=>object(op)&&op.type==='project.preference.schema-drop-reminder'):[];
    if(preferenceOps.length>1||preferenceOps.some(op=>Object.keys(op).some(key=>!['type','disabled'].includes(key))||typeof op.disabled!=='boolean'))
      throw Error('invalid schema removal reminder preference');
    const linkTypeOps=Array.isArray(operations)?operations.filter(op=>object(op)&&op.type==='project.preference.canvas-link-type'):[];
    if(linkTypeOps.length>1||linkTypeOps.some(op=>Object.keys(op).some(key=>!['type','typeId'].includes(key))||typeof op.typeId!=='string'||!op.typeId.trim()))
      throw Error('invalid canvas link type preference');
    const resourceOps=Array.isArray(operations)?operations.filter(op=>object(op)&&Object.hasOwn(citationOperationRegistry,op.type)):[];
    const otherOps=Array.isArray(operations)?operations.filter(op=>!object(op)||!Object.hasOwn(citationOperationRegistry,op.type)&&op.type!=='project.preference.schema-drop-reminder'&&op.type!=='project.preference.canvas-link-type'):operations;
    let prepared:any;
    const metadataOnly=Array.isArray(otherOps)&&otherOps.length===0&&(resourceOps.length||preferenceOps.length||linkTypeOps.length);
    if(metadataOnly){
      prepared={workspace:structuredClone(raw),changes:[]};
    }else{
      const retained=retainOperationData(raw,otherOps);
      assertPreservableJson(retained,'operations');
      prepared=await prepareV3(raw,retained,options,!!finishHistory);
    }
    if(prepared.blocked)return {...prepared,workspace:structuredClone(raw)};
    const restorePositions=planPositionMetadata(raw,prepared,operations);
    if(!metadataOnly&&(resourceOps.length||preferenceOps.length||linkTypeOps.length||restorePositions))
      await validateWorkspaceJson(JSON.stringify(prepared.workspace),'0.5.3');
    if(preferenceOps.length){
      const previous=raw.mailuoEditorPreferences;
      if(previous!==undefined&&(!object(previous)||previous.format!=='mailuo-editor-preferences'||previous.version!==1||
        previous.schemaDropReminderDisabled!==undefined&&typeof previous.schemaDropReminderDisabled!=='boolean'))
        throw Error('项目提醒设置包含无法识别的数据，不能安全修改');
      const next={...(previous??{format:'mailuo-editor-preferences',version:1}),schemaDropReminderDisabled:preferenceOps[0].disabled};
      if(!sameValue(previous,next)){prepared.workspace.mailuoEditorPreferences=next;prepared.changes.push({kind:'project-preference',key:'schemaDropReminderDisabled',before:previous??null,after:next});}
    }
    if(linkTypeOps.length){
      const previous=prepared.workspace.mailuoEditorPreferences;
      if(previous!==undefined&&(!object(previous)||previous.format!=='mailuo-editor-preferences'||previous.version!==1||
        previous.defaultCanvasRelationTypeId!==undefined&&(typeof previous.defaultCanvasRelationTypeId!=='string'||!previous.defaultCanvasRelationTypeId.trim())))
        throw Error('项目连线设置包含无法识别的数据，不能安全修改');
      const typeId=linkTypeOps[0].typeId;
      if(!prepared.workspace.schema?.relationTypes?.some((type:any)=>type.id===typeId))throw Error('默认连线关系类型不存在');
      const next={...(previous??{format:'mailuo-editor-preferences',version:1}),defaultCanvasRelationTypeId:typeId};
      if(!sameValue(previous,next)){prepared.workspace.mailuoEditorPreferences=next;prepared.changes.push({kind:'project-preference',key:'defaultCanvasRelationTypeId',before:previous??null,after:next});}
    }
    restorePositions?.();
    if(resourceOps.length){
      const result=prepareCitationBatchV2({...prepared.workspace,formatVersion:'0.5.2'},resourceOps);
      prepared.workspace={...result.workspace,formatVersion:'0.5.3'};prepared.changes.push(...result.changes);
    }
    guardCitationReferences(raw,prepared.workspace,prepared.deletionPreviews);
    // Preference, citation and position metadata updates can change the
    // previously checked result. Validate the final serialized value.
    prepared.workspace=await checkedOutput(prepared.workspace,'0.5.3');
    if(prepared.history)prepared.history.after=structuredClone(prepared.workspace);
    validatedOutputs.add(prepared);
    return prepared;
  }
  if(workspace?.formatVersion!=='0.5.2')return prepareWorkspaceBatch(workspace,operations,options);
  const {raw}=await decodeWorkspaceV2(sourceText());
  if(!options.preview)assertGenericWritePreservesSnapshot(raw);
  requireJsonValue(operations,'operations');
  const legacyProjection={...raw,formatVersion:'0.5.1'};
  const resourceOps=Array.isArray(operations)?operations.filter(op=>object(op)&&Object.hasOwn(citationOperationRegistry,op.type)):[];
  const otherOps=Array.isArray(operations)?operations.filter(op=>!object(op)||!Object.hasOwn(citationOperationRegistry,op.type)):operations;
  const prepared:any=Array.isArray(otherOps)&&otherOps.length===0&&resourceOps.length
    ?{workspace:structuredClone(legacyProjection),changes:[]}
    :prepareWorkspaceBatch(legacyProjection,retainOperationData(raw,otherOps),options);
  if(prepared.blocked)return {...prepared,workspace:structuredClone(raw)};
  prepared.workspace.formatVersion='0.5.2';
  planPositionMetadata(raw,prepared,operations)?.();
  guardCitationReferences(raw,prepared.workspace,prepared.deletionPreviews);
  if(resourceOps.length){
    const result=prepareCitationBatchV2(prepared.workspace,resourceOps);
    prepared.workspace=result.workspace;prepared.changes.push(...result.changes);
  }
  await validateWorkspaceV2Value(prepared.workspace);
  if(prepared.history){prepared.history.before=structuredClone(raw);prepared.history.after=structuredClone(prepared.workspace);}
  return prepared;
}
