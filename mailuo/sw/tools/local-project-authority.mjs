import {committedWorkspace,workspaceDigest} from './commit-workspace.mjs';
import {randomUUID, createHash} from 'node:crypto';
import {mkdir, readFile, writeFile, rename} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {createEmptyProject,decodeProject,encodeProject,projectOpeningView,replaceEditedProjectWorkspace,replaceProjectWorkspace,convertWorkspaceToCurrentProject} from '../dist/project-files/src/project-codec.js';
import {HistoryBaselineChanged,activeEditBaselineForSession,digestWorkspaceSession,createWorkspaceHistoryApi,digestHistoryRequest} from '../dist/workspace-commands/src/workspace-history.js';
import {sameOrderedJson,sameValue} from '../dist/workspace-commands/src/value-equality.js';
import {retainTopicParents} from '../dist/view-engine/src/topic-integrity.js';
import {planWorkspaceSelectionCopy} from '../dist/workspace-commands/src/copy-citation-transaction.js';
import {requireJsonValue} from '../dist/workspace-commands/src/versioned-batch.js';
import {CutPasteHistoryController} from '../dist/workspace-commands/src/cut-paste-history.js';
import {SchemaRegistry} from '../dist/schema-engine/src/index.js';
import {WorkspaceEditor} from '../dist/command-engine/src/index.js';
import {decodeWorkspaceV3} from '../dist/package-io/src/index.js';
import {inspectAuthoredDisplay,inspectAuthoredStyles,inspectAuthoredLayerDepths,inspectAuthoredLayerSpaces,createAuthoredLayerWithDepth,createInitialAuthoredLayer,ensureAuthoredLayerSpaces,planAuthoredLayerRemoval,planNodeDisplayOffset,previewNodeDisplayMove,setAuthoredLayerSpace} from '../dist/view-engine/src/index.js';
import {relationDisplayBindings} from '../dist/view-engine/src/relation-display-bindings.js';
import {synchronizeSemanticDisplay} from '../dist/view-engine/src/semantic-display.js';
import {relationEndpointUniquenessKey} from '../dist/core-model/src/relation-semantics.js';
import {IncrementalLayout} from '../dist/layout-engine/src/index.js';
import {prepareVersionedWorkspaceBatch} from '../dist/workspace-commands/src/versioned-batch.js';
import {previewNodeDeletionBatchV3,previewNodeDeletionV3,planRelationParticipantEdit,planInstanceImport,defaultNodeOperations,defaultRelationOperations} from '../dist/workspace-commands/src/index.js';
import {workspaceStartingViews} from '../dist/workspace-commands/src/structural-view-plan.js';
import {isDirectLayerEdit} from '../dist/workspace-commands/src/layer-intent.js';
import {planLiveStyle} from '../dist/workspace-commands/src/live-style-intent.js';
import {planContextIntent} from '../dist/workspace-commands/src/context-intent-plan.js';
import {planSchemaStyleCleanup,schemaStyleImpact} from '../dist/workspace-commands/src/schema-style-impact.js';
import {inspectLiveContextPin} from '../dist/workspace-commands/src/live-context-pin.js';
import {previewNodeDisplayDeletion} from '../dist/workspace-commands/src/node-display-deletion.js';
import {prepareRelationDeletionForHistory} from '../dist/workspace-commands/src/relation-deletion.js';
import {relationCandidatesFor} from '../dist/workspace-commands/src/relation-candidates.js';
import {canCompleteCanvasLink,planCanvasLink,planDirectCanvasLink} from '../dist/workspace-commands/src/canvas-link.js';
import {planNewLayerDisplay} from '../dist/workspace-commands/src/layer-authoring.js';
import {canvasNodeRequestIds,planCanvasNodeIntent} from '../dist/workspace-commands/src/canvas-node-create.js';
import {previewRecordFusion,publicRecordFusionPreview} from '../dist/workspace-commands/src/record-fusion.js';
import {prepareAuthoredStyles,resolvePresentation,resolveRecordLabel} from '../dist/presentation-engine/src/index.js';
import {HistoryReadBeforePublishError,createNodeWorkspaceHistoryStore} from './workspace-history-node-store.mjs';
import {createProjectCheckpoints} from './project-checkpoints.mjs';
import {planFieldIntent,planSourceSave} from './field-intent-plan.mjs';
import {planFieldLiterature,planSourceImport} from '../dist/workspace-commands/src/source-authoring.js';
import {relationContext} from './project-client/relation-context.mjs';
import {planChangeSet,changeSummary} from './project-change-set.mjs';
import {plannedReceiptKinds} from './project-operation-routes.mjs';
import {assertManualLayerPositions,assignNewManualLayerPositions,authoredLayerLayoutMode,authoredLayerModeOf,automaticLayerConfirmation,planAuthoredLayerLayout} from '../dist/view-engine/src/authored-layer-layout.js';
import {inspectAuthoredLayerGeometry,prepareAuthoredLayerPositions,deriveAuthoredLayerPlan,parseSpatialConfig,parseVisuals} from '../dist/spatial-engine/src/index.js';
import {uuid,projectSessionIds,readSessionSource,sessionListing,listingFailure,coldProjectListings} from './project-directory.mjs';

export {projectSessionIds};
const confirmationKinds=new Set(['position-offset','display-move','cut','layer-action']);
const workspaceBoundModes=new Set(['direct-canvas-node','direct-canvas-link','direct-position-offset','direct-record-creation','direct-source-creation','direct-layer-edit']);
const encoder = new TextEncoder();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const clone = value => structuredClone(value);
const serviceCapabilities=()=>({directFieldIntent:true,directCanvasNode:true,directRecordCreation:true,directSourceCreation:true,directLayerEdit:true,directCanvasLink:true,directPositionOffset:true,directPositionOffsetFreeze:true});
// Only the local HTTP adapter can pass these symbols. Every workspace given to
// authorityReply comes directly from this authority's history API, which has
// already validated and deeply frozen it. The adapter immediately serializes
// the result; ordinary authority callers retain detached, mutable replies.
export const httpWorkspaceReply=Symbol('http workspace reply');
export const httpWorkspaceDeltaReply=Symbol('http workspace delta reply');
function authorityReply(current,result,format){
  const http=format===httpWorkspaceReply||format===httpWorkspaceDeltaReply;
  const encoding=format===httpWorkspaceDeltaReply?'delta-v1':format===httpWorkspaceReply?undefined:format;
  return committedWorkspace(current,result,encoding,http?value=>value:undefined);
}

// Confirm only this writer's most recent group. A snapshot or a replay
// cannot prove that the calling client owns the top of the undo stack.
function continuingGroup(api,result,action){
  if(action?.kind!=='edit'||!action.groupId||action.cancelGroup||result.receipt.replayed)return;
  const {session}=result;
  try{
    if(activeEditBaselineForSession(api,session,action.groupId,session.revision))
      return {activeEditGroupId:action.groupId};
  }catch{
    // Publication has already succeeded. If the baseline cannot be
    // restored, let the next preview surface the exact validation error.
  }
}
// Layer editor bindings choose concrete displays for some or all participants.
// A role belongs to one assertion, but its chosen endpoint carries every
// assertion in the pair. Never infer a binding for an omitted participant.
function bindLayerRelation(config,display,relation){
  if(!relation||!config.layers.some(l=>l.id===display.layerId)||config.relationDisplays.some(d=>d.id===display.id))
    throw Error('关系或图层已变化，请重新选择。');
  if(!Array.isArray(display.branches)||!display.branches.length)throw Error('请为要显示的角色选择已有节点。');
  for(const branch of display.branches){
    const binding=branch.semanticId===undefined?relation:relation.mailuoSemantics?.items.find(item=>item.id===branch.semanticId);
    if(!binding||!Object.hasOwn(binding.roles,branch.role)||!binding.roles[branch.role].includes(branch.participantId)||
      !config.nodeDisplays.some(n=>n.id===branch.nodeDisplayId&&n.entityId===branch.participantId&&n.layerId===display.layerId))
      throw Error('请为每个关系角色选择同一图层内匹配的节点。');
  }
  if(relationEndpointUniquenessKey(relation)?.startsWith('["binary"')){
    const ends=d=>[...new Set(d.branches.map(b=>b.nodeDisplayId))].sort();
    const selected=ends(display);
    if(config.relationDisplays.some(d=>d.layerId===display.layerId&&d.relationId===display.relationId&&sameValue(ends(d),selected)))
      throw Error('这些节点之间已显示这条关系。');
  }
  return synchronizeSemanticDisplay(display,relation,relation);
}
function withInitialLayerDepths(before,config){
  if(before.status==='authored')return config;
  let working={...config,layers:[]};
  for(const layer of config.layers)working=Object.hasOwn(layer,'mailuoLayerDepth')
    ?{...working,layers:[...working.layers,layer]}:createAuthoredLayerWithDepth(working,layer);
  return {...config,layers:working.layers};
}

function lockMissingLayerSpaces(config,prepared,targetLayerId){
  const spaces=inspectAuthoredLayerSpaces(config).spaces;
  const plan=deriveAuthoredLayerPlan(config,prepared.layout,prepared.unitScale,undefined,id=>spaces.get(id));
  // The median extent and cross-layer anchors couple every populated layer, including hidden ones.
  // An empty layer has no placement to preserve unless it is receiving a moved display.
  const affected=new Set(config.nodeDisplays.map(node=>node.layerId));
  if(targetLayerId)affected.add(targetLayerId);
  const transforms=new Map();
  for(const [id,{scale,originX,originY}] of plan.transforms){
    if(!affected.has(id))continue;
    // A centred bounding box can yield -0, which cannot round-trip through JSON.
    transforms.set(id,{scale,originX:originX===0?0:originX,originY:originY===0?0:originY});
  }
  return ensureAuthoredLayerSpaces(config,transforms);
}

// Only a missing transform or a requested automatic point depends on the
// solver. A conversion to automatic placement discards the target's points.
// Manual moves need the target plane, even when other layers are automatic.
async function readLayerGeometry(decoded,view,config,{positionsFor,lockFor,arrangement}){
  const input={view,snapshot:decoded.snapshot,schema:decoded.schema.toJSON()};
  const {spaces,issues}=inspectAuthoredLayerSpaces(config);
  const pinned=lockFor===undefined||(spaces.has(lockFor)&&config.nodeDisplays.every(node=>spaces.has(node.layerId)));
  const wanted=new Set(positionsFor);
  const requested=config.nodeDisplays.filter(node=>wanted.has(node.layerId));
  if(!issues.length&&pinned&&requested.every(node=>node.position)&&
      config.layers.every(layer=>!wanted.has(layer.id)||authoredLayerModeOf(config,layer.id)==='manual')){
    // No placement can depend on text or styles once the requested
    // coordinates and transforms are fixed. Still check the full view.
    if(inspectAuthoredLayerGeometry(input).status!=='authored')throw Error('图层排布不可用');
    return {config,positions:new Map(requested.map(node=>[node.id,node.position]))};
  }
  const prepared=await prepareAuthoredLayerPositions(input,arrangement);
  if(prepared.status!=='authored')throw Error('图层排布不可用');
  return {config:lockFor===undefined?config:lockMissingLayerSpaces(config,prepared,lockFor),
    positions:prepared.layout.nodePositions};
}
// A connected project needs its identity and access mode, not a second
// workspace plus all attachments. Reopen only the original, verified source
// when an export has to preserve those attachments.
function sourceReader(directory,sha256){
  return async()=>{
    const bytes=await readFile(join(directory,'source.mlproj'));
    if(hash(bytes)!==sha256)throw Error('项目来源校验失败');
    return decodeProject(bytes);
  };
}
function bindProject(directory,project,metadata,sha256,store){
  const {projectId,name,defaultViewId}=project.manifest;
  return {directory,manifest:{projectId,name,defaultViewId},documentId:project.workspace.id,
    readOnly:project.unverifiedResources.length>0,loadProject:sourceReader(directory,sha256),metadata,store};
}
function editingSession(binding){
  return {...binding,currentRevision:0,clients:new Map(),cuts:new Map(),unchanged:new Map(),previews:new Map(),queue:Promise.resolve()};
}
// Staging has no publication or user-visible side effects. A previous
// verified generation can save the first read, never the final CAS or
// no-op check. If staging fails, check for a concurrent writer's receipt
// before reporting a stale error. Never retry a publication here.
async function prepareCommit(session,{workspaceId,expectedRevision,requestId},stage){
  const candidate=session.store.commitCandidate(workspaceId,expectedRevision,requestId);
  if(!candidate)return stage();
  try{return await stage(candidate);}
  catch(error){
    const verified=await session.store.inspectReceipt(requestId);
    if(verified.recorded||verified.external)return stage(verified);
    if(verified.digest!==candidate.digest)throw Error('操作预览已失效，请重新预览',{cause:error});
    throw error;
  }
}
// An unchanged edit reserves a request ID in this session without writing
// a history generation. Only the original generic action can replay it.
function unchangedReceipt(session,requestId,digest){
  const prior=session.unchanged.get(requestId);
  if(prior&&prior.digest!==digest)throw Error('history request ID was reused with different content');
  return prior;
}
function assertUnrecorded(stored){
  if(stored.recorded)
    throw Error(stored.untrusted?'历史请求结果未知，未重复执行':'history request ID was reused with different content');
}
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function requireAction(action) {
  if (!action || !['edit','undo','redo'].includes(action.kind)) throw Error('不支持的项目操作');
  if(action.kind==='edit')for(const operation of action.operations??[])if(operation?.type==='view.edit'){
    for(const edit of operation.operations??[]){
      if(['node-displays.position','node-display.move','node-displays.move'].includes(edit?.type))throw Error('请使用节点移动预览及确认入口');
      if(edit?.type==='layer.visibility.set'||edit?.type==='view.setting'&&edit.key==='authoredDisplay')throw Error('请使用图层操作预览及确认入口');
    }
  }
}
// Only called with a session issued by this authority's history API. The
// document has passed the complete versioned decode and is deeply frozen.
// Build transient indexes for this one preview. A command that needs a
// mutable editor gets its own detached instance. Nothing is cached by ID.
function projectSession(current){
  const {workspace}=current;
  if(workspace.format!=='mailuo-workspace'||workspace.formatVersion!=='0.5.3'||!Object.isFrozen(workspace))
    throw Error('当前会话需要已验证的工作区');
  const index=rows=>new Map(rows.map(item=>[item.id,item]));
  let graph,registry,editor;
  return {
    views:workspace.views,
    get snapshot(){return graph??={records:index(workspace.records),relations:index(workspace.relations),
      sources:index(workspace.sources),revision:0};},
    get schema(){return registry??=SchemaRegistry.fromWorkspace(workspace.schema);},
    get editor(){return editor??=new WorkspaceEditor(this.snapshot,this.schema,{allowIncompleteRelations:true});},
  };
}
function clearCancelledPinFocus(session,clientId,action){
  if(action.kind!=='edit'||!action.cancelGroup||!session.pinBaselines)return;
  for(const key of session.pinBaselines.keys()){
    const [owner,group]=JSON.parse(key);
    if(owner===clientId&&group===action.groupId)session.pinBaselines.delete(key);
  }
}
// An author can abandon a preview without advancing the revision. Keep the
// latest of each workflow per client, including its separate initial-layer seed.
function workflowKey(preview){
  // The schema editor compares removal previews for several types before
  // choosing one. A review for a different type does not supersede it.
  if(preview.kind==='schema-migration'&&preview.intent.mode==='remove')
    return JSON.stringify([preview.kind,preview.intent.target,preview.intent.id]);
  return preview.kind;
}
function registerPreview(session,id,preview){
  for(const [key,item] of session.previews)
    if(item.revision!==preview.revision||item.clientId===preview.clientId&&workflowKey(item)===workflowKey(preview))
      session.previews.delete(key);
  session.previews.set(id,preview);
}

// The action is private to the preview. Reuse its immutable plan if still
// available, without pinning a whole history while the user is deciding.
// The history API revalidates the exact baseline, and the store verifies CAS.
const preparedActions=new WeakMap();
async function bindPreviewBaseline(api,current,action,prepared){
  // A pending participant review has no complete history action yet.
  // Bind it to the same exact baseline as an already prepared preview.
  preparedActions.set(action,{digest:await digestWorkspaceSession(api,current),
    live:new WeakRef({current,prepared})});
}
async function preparePreview(api,current,requestId,action){
  const prepared=await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId,action});
  // Keep the digest even if GC discards both objects. Replanning against a
  // different baseline with the same revision would silently apply stale edits.
  await bindPreviewBaseline(api,current,action,prepared);
  return prepared.changes;
}

function resolveParticipantReview(current,preview,resolutions){
  const keys=preview.choiceKeys;
  if(!keys||!resolutions||typeof resolutions!=='object'||Array.isArray(resolutions)||
     Object.keys(resolutions).length!==keys.length||
     keys.some(key=>!Object.hasOwn(resolutions,key)||typeof resolutions[key]!=='string'||!resolutions[key]))
    throw Error('请为每一处受影响的分支选择显示位置或暂不显示。');
  // The original draft is fixed by the ticket. Resolve only the choices
  // exposed by its impact review, against that same authoritative workspace.
  const plan=planRelationParticipantEdit(current.workspace,preview.intent.draft,resolutions);
  if(!plan.ready)throw Error('请先处理预览中的问题');
  return {kind:'edit',operations:plan.operations};
}

function fieldFocus(clientId,intent){
  const targets=JSON.stringify((intent.edits??[]).map(item=>[item.kind,item.id,item.field]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
  return {key:JSON.stringify([clientId,intent.groupId]),targets};
}

// Both preview and direct submission resolve a focus group against the same
// verified session, including its original baseline and target set.
async function planFieldAction(session,clientId,api,current,input){
  const intent=clone(input.intent);requireJsonValue(intent,'field intent');
  if(typeof input.requestId!=='string'||!input.requestId.trim()||typeof intent.groupId!=='string'||!intent.groupId.trim())throw Error('字段请求身份无效');
  let basis=current.workspace;
  const fieldGroup=fieldFocus(clientId,intent);
  const focus=activeEditBaselineForSession(api,current,intent.groupId,current.revision);
  if(focus){
    if(session.fieldGroups?.get(fieldGroup.key)!==fieldGroup.targets)throw Error('字段焦点目标已变化，请重新输入。');
    basis=focus;
  }
  return {intent,action:{kind:'edit',groupId:intent.groupId,operations:planFieldIntent(basis,intent)},fieldGroup};
}

// Both the interactive preview and a direct visibility change use the
// authoritative view, including the same position and layer validations.
async function planLayerAction(session,clientId,current,intent,arrangement){
  const decoded=projectSession(current);
  const view=workspaceStartingViews(decoded.views).find(item=>item.id===intent.viewId);
  if(!view)throw Error('视图已不存在');
  const inspected=inspectAuthoredDisplay(view);
  if(inspected.status==='occupied')throw Error('图层字段包含无法识别的数据。');
  const initial=inspected.status==='absent'?session.previews.get(intent.initialPreviewId):undefined;
  if(inspected.status==='absent'&&(!initial||initial.kind!=='initial-layer'||initial.clientId!==clientId||initial.revision!==current.revision||initial.viewId!==view.id))throw Error('图层初始预览已失效，请重新打开。');
  const before=inspected.status==='authored'?inspected.config:initial.config,action=intent.action;
  if(!before||!action)throw Error('图层操作无效');
  const requiresConfirmation=action.type==='set-layout'&&action.mode==='auto'
    ?automaticLayerConfirmation(before,action.id):[];
  const plan=edit=>({historyAction:{kind:'edit',...(intent.groupId?{groupId:intent.groupId}:{}),
    operations:[{type:'view.edit',viewId:view.id,operations:[edit]}]},requiresConfirmation});
  let next;
  if(action.type==='add-layer'){
    if(!action.name.trim()||before.layers.some(layer=>layer.id===action.id))throw Error('图层名称或身份无效。');
    if(action.autoLayout!==undefined&&typeof action.autoLayout!=='boolean')throw Error('图层排布选择无效。');
    next={...before,layers:[...before.layers,{id:action.id,name:action.name,visible:true,mailuoLayoutMode:action.autoLayout===false?'manual':'auto'}]};
  }else if(action.type==='set-layout'){
    if(action.mode!=='auto'&&action.mode!=='manual')throw Error('图层排布选择无效。');
    const {config,positions}=await readLayerGeometry(decoded,view,before,{
      positionsFor:action.mode==='manual'?[action.id]:[],lockFor:action.id,arrangement});
    next=planAuthoredLayerLayout(config,action.id,action.mode,positions);
  }else if(action.type==='visibility'){
    if(typeof action.visible!=='boolean'||!before.layers.some(layer=>layer.id===action.id))throw Error('图层已不存在。');
    // Relative operations require the current stored view as their base.
    // Initial drafts and focus groups use the full replacement below.
    if(inspected.status==='authored'&&!intent.groupId){
      assertManualLayerPositions(before);
      return plan({type:'layer.visibility.set',id:action.id,visible:action.visible});
    }
    next={...before,layers:before.layers.map(layer=>layer.id===action.id?{...layer,visible:action.visible}:layer)};
  }else if(action.type==='rename-layer'){
    if(typeof action.name!=='string'||!action.name.trim()||!before.layers.some(layer=>layer.id===action.id))throw Error('图层名称或身份无效。');
    next={...before,layers:before.layers.map(layer=>layer.id===action.id?{...layer,name:action.name}:layer)};
  }else if(action.type==='add-node'){
    if(!before.layers.some(layer=>layer.id===action.display.layerId)||!decoded.snapshot.records.has(action.display.entityId)||before.nodeDisplays.some(item=>item.id===action.display.id))throw Error('节点或图层已变化，请重新选择。');
    next={...before,nodeDisplays:[...before.nodeDisplays,action.display]};
  }else if(action.type==='remove-node'){
    const node=before.nodeDisplays.find(item=>item.id===action.id&&item.entityId===action.entityId);
    if(!node)throw Error('节点显示已变化，请重新选择。');
    if(before.relationDisplays.some(display=>display.branches.some(branch=>branch.nodeDisplayId===node.id))||before.transitions?.some(route=>route.upperNodeDisplayId===node.id||route.lowerNodeDisplayId===node.id))throw Error('请先移除引用此显示的关系或层间对应。');
    next={...before,nodeDisplays:retainTopicParents(before.nodeDisplays.filter(item=>item.id!==node.id))};
  }else if(action.type==='add-relation'){
    const display=bindLayerRelation(before,action.display,decoded.snapshot.relations.get(action.display.relationId));
    next={...before,relationDisplays:[...before.relationDisplays,display]};
  }else if(action.type==='remove-branch'){
    const display=before.relationDisplays.find(item=>item.id===action.displayId);
    if(!display||!display.branches.some(branch=>branch.id===action.branchId))throw Error('关系分支已变化，请重新选择。');
    const relation=decoded.snapshot.relations.get(display.relationId);
    if(relation?.mailuoSemantics?.items.length>1)throw Error('多语义关系不能单独移除一条分支，请编辑语义或移除整处显示。');
    const branches=display.branches.filter(branch=>branch.id!==action.branchId);
    next={...before,relationDisplays:before.relationDisplays.flatMap(item=>item.id!==display.id?[item]:branches.length?[{...item,branches}]:[])};
  }else if(action.type==='transitions'){
    if(!sameValue(before.transitions??[],action.before))throw Error('层间对应已变化，请重新选择。');
    next={...before,transitions:action.after};
  }else if(action.type==='remove-layer'){
    if(!sameValue(before,action.expected))throw Error('图层或影响内容已变化，请重新预览。');
    next=planAuthoredLayerRemoval(before,action.id).config;
  }else throw Error('不支持的图层操作');
  const oldIds=new Set(inspected.status==='authored'?inspected.config.layers.map(layer=>layer.id):[]);
  let working={...next,layers:next.layers.filter(layer=>oldIds.has(layer.id))};
  for(const layer of next.layers)if(!oldIds.has(layer.id)){
    working=Object.hasOwn(layer,'mailuoLayerDepth')?{...working,layers:[...working.layers,layer]}:createAuthoredLayerWithDepth(working,layer);
    // decodeWorkspaceV3 has already checked raw.formatVersion. New manual
    // layers start in the same units used for picking on their empty plane.
    // Automatic layouts keep their adaptive scale until switched to manual.
    if(authoredLayerModeOf(working,layer.id)==='manual'&&!Object.hasOwn(layer,'mailuoLayerSpace'))
      working=setAuthoredLayerSpace(working,{type:'layer.space.set',id:layer.id,scale:parseSpatialConfig(view).unitScale,originX:0,originY:0});
  }
  const byId=new Map(working.layers.map(layer=>[layer.id,layer]));
  next={...next,layers:next.layers.map(layer=>byId.get(layer.id))};
  next=assignNewManualLayerPositions(before,next);
  return plan({type:'view.setting',key:'authoredDisplay',value:next});
}

function captureVisibility(input){
  const request=clone(input),{expectedRevision,requestId,intent}=request??{};
  const viewId=intent?.viewId,{id,visible}=intent?.action??{};
  if(typeof viewId!=='string'||!viewId.trim()||typeof id!=='string'||!id.trim()||typeof visible!=='boolean'||
    !sameValue(request,{expectedRevision,requestId,intent:{viewId,action:{type:'visibility',id,visible}}}))
    throw Error('显隐操作只能更改一个已有图层的可见性。');
  return request;
}

// Bind the request to an exact workspace and request UUID. Each command
// additionally checks its own intent and permitted edits.
function captureWorkspaceRequest(input){
  const request=clone(input),{expectedRevision,requestId,expectedWorkspaceSha256,intent}=request??{};
  const exact={direct:true,expectedRevision,requestId,expectedWorkspaceSha256,intent};
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||typeof requestId!=='string'||!uuid.test(requestId)||
    typeof expectedWorkspaceSha256!=='string'||!/^[a-f0-9]{64}$/.test(expectedWorkspaceSha256)||
    !intent||typeof intent!=='object'||Array.isArray(intent)||!sameValue(request,exact))
    throw Error('直接提交请求无效');
  requireJsonValue(request,'direct workspace request');
  return request;
}

// Only the new-source form has no choice or existing identity to resolve.
// Import, field references and existing-source edits keep their own plans.
function captureDirectSourceCreation(input){
  const request=captureWorkspaceRequest(input),{intent}=request;
  const {title,locator,location}=intent.value??{};
  if(!sameValue(intent,{kind:'source-save',value:{title,locator,location}}))
    throw Error('来源创建请求无效');
  return request;
}

// A node request carries only the picked point. Entity identities are
// derived by the service from the request UUID, never supplied by the caller.
function captureDirectCanvasNode(input){
  const request=captureWorkspaceRequest(input),{intent}=request;
  const {viewId,input:node}=intent??{},target=node?.target,position=node?.position;
  const picked=target?.kind==='initial'?{kind:'initial'}:target?.kind==='existing'?
    {kind:'existing',layerId:target.layerId,visible:target.visible,...(Object.hasOwn(target,'revealed')?{revealed:target.revealed}:{})}:undefined;
  const exact={viewId,input:{target:picked,position:{x:position?.x,y:position?.y},name:node?.name}};
  if(typeof viewId!=='string'||!viewId.trim()||typeof node?.name!=='string'||!picked||
    target.kind==='existing'&&Object.hasOwn(target,'revealed')&&typeof target.revealed!=='boolean'||!sameValue(intent,exact))
    throw Error('画布节点直接提交请求无效');
  return request;
}

function captureDirectCanvasLink(input){
  const request=captureWorkspaceRequest(input),intent=request.intent;
  const {viewId,sourceDisplayId,targetDisplayId,selection}=intent;
  const picked=selection?.kind==='type'?{kind:'type',id:selection.id}:selection?.kind==='new'?{kind:'new'}:undefined;
  if(![viewId,sourceDisplayId,targetDisplayId].every(value=>typeof value==='string'&&value.trim())||!picked||
    picked.kind==='type'&&(typeof picked.id!=='string'||!picked.id.trim())||
    !sameValue(intent,{viewId,sourceDisplayId,targetDisplayId,selection:picked}))
    throw Error('画布连线直接提交请求无效');
  return request;
}

function captureDirectPositionOffset(input){
  const request=captureWorkspaceRequest(input),intent=request.intent,{viewId,items,delta,groupId}=intent;
  const exact={viewId,items,delta,...(Object.hasOwn(intent,'groupId')?{groupId}:{})};
  if(typeof viewId!=='string'||!viewId.trim()||!Array.isArray(items)||!items.length||
    groupId!==undefined&&(typeof groupId!=='string'||!groupId.trim())||
    !delta||!Number.isFinite(delta.x)||!Number.isFinite(delta.y)||delta.x===0&&delta.y===0||
    !sameValue(delta,{x:delta.x,y:delta.y})||!sameValue(intent,exact)||
    items.some(item=>!item||!item.node||typeof item.node.id!=='string'||!item.node.id.trim()||
      !item.position||!Number.isFinite(item.position.x)||!Number.isFinite(item.position.y)||!sameValue(item,{node:item.node,position:item.position})))
    throw Error('坐标直接提交请求无效');
  return request;
}


// A form may supply an entity ID, but never a history operation or generated
// display ID. Bind the expected effect to the request and check it against
// the authority's own plan before publishing.
function captureDirectRecordCreation(input){
  const request=clone(input),{expectedRevision,requestId,expectedWorkspaceSha256,intent,expected}=request??{};
  const {viewId,recordId,typeId,fields,name,layerId,anchorId}=intent??{};
  const exactIntent={viewId,recordId,...(Object.hasOwn(intent??{},'typeId')?{typeId}:{}),fields,name,
    ...(Object.hasOwn(intent??{},'layerId')?{layerId}:{}),...(Object.hasOwn(intent??{},'anchorId')?{anchorId}:{})};
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||typeof requestId!=='string'||!uuid.test(requestId)||
    typeof expectedWorkspaceSha256!=='string'||!/^[a-f0-9]{64}$/.test(expectedWorkspaceSha256)||
    ![viewId,recordId].every(value=>typeof value==='string'&&value.trim())||typeof name!=='string'||
    !fields||typeof fields!=='object'||Array.isArray(fields)||
    [typeId,layerId,anchorId].some(value=>value!==undefined&&(typeof value!=='string'||!value.trim()))||
    !expected||typeof expected!=='object'||Array.isArray(expected)||!sameValue(intent,exactIntent)||
    !sameValue(request,{direct:true,expectedRevision,requestId,expectedWorkspaceSha256,intent,expected}))
    throw Error('节点创建直接提交请求无效');
  requireJsonValue(request,'direct record creation request');
  return request;
}

// Both workflows run the same complete transaction planner. Direct requests
// use IDs derived from their request UUID so they can be verified on recovery.
function planRecordCreationAction(current,intent,createId){
  requireJsonValue(intent,'record creation');
  const decoded=projectSession(current),view=workspaceStartingViews(decoded.views).find(item=>item.id===intent?.viewId);
  if(!view||typeof intent.recordId!=='string'||!intent.recordId.trim()||!intent.fields||typeof intent.fields!=='object'||Array.isArray(intent.fields))throw Error('节点创建输入无效');
  const graph=decoded.snapshot,existing=intent.typeId?decoded.schema.getRecordType(intent.typeId):undefined;
  if(graph.records.has(intent.recordId))throw Error('节点标识已存在，请重新操作。');
  if(intent.typeId&&!existing)throw Error('所选类型已不存在，请重新选择。');
  const typeId=existing?.id??createId('type');
  const graphOperations=existing?[{type:'record.upsert',value:{id:intent.recordId,typeId,schemaVersion:existing.version,fields:intent.fields}}]:
    defaultNodeOperations(decoded,{recordId:intent.recordId,typeId,name:typeof intent.name==='string'?intent.name:''});
  const inspected=inspectAuthoredDisplay(view);
  if(inspected.status==='occupied')throw Error('图层字段包含无法识别的数据。');
  const initialize=inspected.status==='absent'&&graph.records.size===0&&graph.relations.size===0;
  const initialConfig=initialize?createInitialAuthoredLayer(view,graph,{nodes:[],edges:[]},createId):undefined;
  let operations=[...graphOperations],layerId,displayId;
  if(inspected.status==='authored'||initialConfig){
    layerId=initialConfig?.layers[0]?.id??intent.layerId;
    if(!layerId)throw Error('请先创建一个图层。');
    displayId=createId('node-display');
    const created=planNewLayerDisplay(graph,view,{graphOperations,initialConfig,
      display:{kind:'node',id:displayId,recordId:intent.recordId,layerId}});
    const rawConfig=withInitialLayerDepths(inspected,created);
    const baseline=inspected.status==='authored'?inspected.config:initialConfig??rawConfig;
    const config=assignNewManualLayerPositions(baseline,rawConfig);
    operations.push({type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:config}]});
  }else if(view.semanticProjection!==undefined&&decoded.views.length){
    const projection={nodes:[{renderId:`record:${intent.recordId}`,entityId:intent.recordId,kind:'record'}],edges:[]};
    const updated=new IncrementalLayout().compute(projection,view,{anchorId:intent.anchorId});
    operations.push({type:'view.edit',viewId:view.id,operations:[{type:'position.set',id:intent.recordId,...updated.positions[intent.recordId]}]});
  }
  const record=graphOperations.find(op=>op.type==='record.upsert').value;
  return {action:{kind:'edit',operations},record,typeId,...(layerId?{layerId,displayId}:{})};
}

// A picked point in an established view only appends one display. Keep the
// full setting when this edit also initializes layers or their coordinate
// systems. On legacy mixed layouts a new position can make a layer manual,
// where the add command would require positions for all its older nodes.
function canvasNodeViewOperation(before,created,config,display){
  if(before.status==='authored'&&config===created&&display.kind==='node'&&display.position&&display.fixed===true){
    const unplaced=new Set(config.nodeDisplays.filter(node=>!node.position).map(node=>node.layerId));
    if(!config.layers.some(layer=>unplaced.has(layer.id)&&authoredLayerModeOf(config,layer.id)==='manual')&&
       !inspectAuthoredLayerDepths(config).issues.length&&!inspectAuthoredLayerSpaces(config).issues.length){
      const {id,recordId,layerId,position}=display;
      return {type:'node-display.add',id,recordId,layerId,position};
    }
  }
  return {type:'view.setting',key:'authoredDisplay',value:config};
}

// Preview and direct publication share all graph, layer-space and position
// planning. The supplied factory is private to the trusted request path.
async function planCanvasNodeAction(current,intent,createId,arrangement){
  const decoded=projectSession(current);
  const view=workspaceStartingViews(decoded.views).find(item=>item.id===intent?.viewId);
  if(!view)throw Error('当前视图已不存在');
  const plan=planCanvasNodeIntent(decoded,view,intent.input,createId);
  const before=inspectAuthoredDisplay(view);
  const created=planNewLayerDisplay(decoded.snapshot,view,plan.input);
  let config=withInitialLayerDepths(before,created);
  // Older manual layers can lack a persisted space. Capture the pre-edit
  // transform, while it still matches the plane the author actually clicked.
  if(before.status==='authored'&&plan.input.display.kind==='node'){
    const layerId=plan.input.display.layerId,layer=before.config.layers.find(l=>l.id===layerId);
    if(layer&&!Object.hasOwn(layer,'mailuoLayerSpace')&&authoredLayerModeOf(before.config,layerId)==='manual'){
      const prepared=await prepareAuthoredLayerPositions({view,snapshot:decoded.snapshot,schema:decoded.schema.toJSON()},arrangement);
      if(prepared.status!=='authored')throw Error('图层排布不可用。');
      config={...config,layers:lockMissingLayerSpaces(before.config,prepared,layerId).layers};
    }
  }
  const operation=canvasNodeViewOperation(before,created,config,plan.input.display);
  const action={kind:'edit',operations:[...plan.input.graphOperations,
    {type:'view.edit',viewId:view.id,operations:[operation]}]};
  const record=plan.input.graphOperations.find(op=>op.type==='record.upsert').value;
  return {action,record,recordId:plan.recordId,displayId:plan.displayId,layerId:plan.layerId,typeId:plan.typeId};
}

export class ProjectHistoryAdvanced extends Error {
  constructor({workspaceId,requestId,expectedRevision},revision){
    super('history request workspace or revision is invalid');
    this.proof={projectId:workspaceId,requestId,expectedRevision,revision};
  }
}

export class ProjectOutcomeUnknown extends Error {
  constructor() { super('操作结果尚未确认，请恢复连接后核对原请求'); this.name='ProjectOutcomeUnknown'; }
}

/** The store owns the document and history; a client owns only its focus groups. */
// Preview and direct offset publication must use the same checked plan.

export function offsetMatchesFocus(focus,viewId,config,operations){
  const before=focus.views.find(view=>view.id===viewId)?.authoredDisplay;
  if(!before||!Array.isArray(before.nodeDisplays))return false;
  const oldNodes=before.nodeDisplays,newNodes=config.nodeDisplays;
  // Keep the nodeDisplays key in place. Its order affects serialized history too.
  if(oldNodes.length!==newNodes.length||!sameOrderedJson({...before,nodeDisplays:null},{...config,nodeDisplays:null}))return false;
  const targets=new Map(operations.flatMap(op=>op.items.map(item=>[item.id,item.position])));
  for(let i=0;i<oldNodes.length;i++){
    const old=oldNodes[i],node=newNodes[i];if(old.id!==node.id)return false;
    const point=targets.get(node.id);
    const moved=value=>point?{...value,fixed:true,position:{...value.position,...point}}:value;
    if(!sameOrderedJson(moved(old),moved(node)))return false;
  }
  return true;
}

async function planPositionOffset(api,current,intent,arrangement){
  const decoded=projectSession(current),view=workspaceStartingViews(decoded.views).find(item=>item.id===intent.viewId);
  const inspection=view&&inspectAuthoredDisplay(view);
  if(!view||inspection?.status!=='authored'||!Array.isArray(intent.items)||!intent.items.length)throw Error('节点显示不可用');
  const {config}=inspection,byId=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  const positions=new Map(),groups=new Map();
  for(const item of intent.items){
    const node=byId.get(item?.nodeDisplayId??item?.node?.id);
    if(!node||item.node&&!sameValue(node,item.node))throw Error('选中节点的位置已变化，请重新输入');
    positions.set(node.id,item.position);
    const ids=groups.get(node.layerId)??[];ids.push(node.id);groups.set(node.layerId,ids);
  }
  // A manual drag supplies the positions already on screen. Only automatic
  // placement, a missing point or a missing layer transform requires ELK.
  const spaces=inspectAuthoredLayerSpaces(config);
  const nodesByLayer=new Map();
  for(const node of config.nodeDisplays){
    const nodes=nodesByLayer.get(node.layerId)??[];
    nodes.push(node);nodesByLayer.set(node.layerId,nodes);
  }
  const modes=new Map(config.layers.map(layer=>[layer.id,authoredLayerLayoutMode(layer,nodesByLayer.get(layer.id))]));
  const needsLayout=spaces.issues.length>0||config.nodeDisplays.some(node=>!spaces.spaces.has(node.layerId))||
    [...groups.keys()].some(id=>modes.get(id)!=='manual')||[...positions.values()].some(point=>point==null);
  let prepared;
  if(needsLayout){
    prepared=await prepareAuthoredLayerPositions({view,snapshot:decoded.snapshot,schema:decoded.schema.toJSON()},arrangement);
    if(prepared.status!=='authored')throw Error('图层排布不可用');
  }else{
    parseSpatialConfig(view);parseVisuals(view);resolvePresentation(decoded.schema.toJSON(),view);
  }
  for(const [id,point] of positions){
    const currentPoint=point??prepared.layout.nodePositions.get(id);
    if(!currentPoint)throw Error('节点的当前排布不可用');
    positions.set(id,currentPoint);
  }
  if(!intent.delta||!Number.isFinite(intent.delta.x)||!Number.isFinite(intent.delta.y))throw Error('位移无效');
  if(intent.delta.x===0&&intent.delta.y===0)return {intent,positions:[],unchanged:true,requiresConfirmation:[]};
  let next=prepared?lockMissingLayerSpaces(config,prepared):config;const requiresConfirmation=[];
  for(const [layerId,ids] of groups){
    const layer=next.layers.find(item=>item.id===layerId);
    if(!layer)throw Error('图层已不存在');
    if(modes.get(layer.id)==='auto'){
      for(const id of ids)if(!sameValue(positions.get(id),prepared.layout.nodePositions.get(id)))throw Error('节点的当前排布已变化，请重新移动');
      requiresConfirmation.push({id:layer.id,name:layer.name});
      next=planAuthoredLayerLayout(next,layerId,'manual',prepared.layout.nodePositions);
    }
  }
  // The small position operation preserves opaque point metadata and display
  // order. A full setting is still required when layout, spaces, mode or
  // existing depth diagnostics can change the semantics of the edit.
  // A first manual edit may need to pin adaptive spaces. It can still be
  // submitted directly when all populated layers already have authored
  // positions: the same planner freezes them without changing layout mode.
  const directSafe=!requiresConfirmation.length&&!inspectAuthoredLayerDepths(config).issues.length&&
    (!prepared||spaces.issues.length===0&&config.nodeDisplays.every(node=>node.position)&&
      [...nodesByLayer.keys()].every(id=>modes.get(id)==='manual'));
  let granular=!prepared&&directSafe;
  const targetPositions=[],viewOperations=[];
  for(const [layerId,ids] of groups){
    const op=planNodeDisplayOffset(view,ids,positions,intent.delta);
    viewOperations.push(op);
    targetPositions.push(...op.items);
  }
  // Grouped edits replay against the focus baseline, not the last result.
  // Retain the full setting if earlier input also changed a layer transform,
  // layout mode, or any display outside the current selection.
  const focus=granular&&intent.groupId?activeEditBaselineForSession(api,current,intent.groupId,current.revision):undefined;
  if(focus&&!offsetMatchesFocus(focus,view.id,config,viewOperations))granular=false;
  if(!granular)for(const op of viewOperations){
    const changed=new Map(op.items.map(item=>[item.id,item.position]));
    next={...next,nodeDisplays:next.nodeDisplays.map(node=>changed.has(node.id)?{...node,fixed:true,position:{...node.position,...changed.get(node.id)}}:node)};
  }
  const action={kind:'edit',...(intent.groupId?{groupId:intent.groupId}:{}),operations:[{type:'view.edit',viewId:view.id,operations:
    granular?viewOperations:[{type:'view.setting',key:'authoredDisplay',value:next}]}]};
  return {intent,action,positions:targetPositions,requiresConfirmation,directSafe};
}

export class LocalProjectAuthority {
  #root;
  #sessions = new Map();

  constructor(root) { this.#root = resolve(root); }

  async create(name) { return this.#open(await createEmptyProject(name),{kind:'new'}); }

  async importWorkspace(bytes,sourceName){
    if(typeof sourceName!=='string'||!sourceName.trim()||/[\\/\x00-\x1f]/.test(sourceName))throw Error('导入文件名称无效');
    const input=Uint8Array.from(bytes),name=sourceName.replace(/(?:\.atlas)?\.(json|zip)$/i,'').trim()||'导入的工作区';
    let schema;
    if(input[0]!==0x50||input[1]!==0x4b){
      const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input));
      if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&parsed.format===undefined&&Array.isArray(parsed.recordTypes)&&Array.isArray(parsed.relationTypes))schema=parsed;
    }
    if(!schema)return this.open(await convertWorkspaceToCurrentProject(input,{name,sourceName}));
    const empty=await decodeProject(await createEmptyProject(name)),workspace={...empty.workspace,schema};
    const updated=await replaceProjectWorkspace(empty,encoder.encode(JSON.stringify(workspace)));
    updated.manifest.resources.push({kind:'original',path:'original/input',sourceName,size:input.length,sha256:hash(input)});
    updated.resources.set('original/input',input);
    return this.open(await encodeProject(updated));
  }

  async open(bytes,fileName) {return this.#open(bytes,{kind:'file'},fileName);}

  async #open(bytes,source,fileName) {
    const input = Uint8Array.from(bytes);
    const project = await decodeProject(input);
    if (project.workspace.formatVersion !== '0.5.3') throw Error('需要当前格式的项目');
    const sessionId = randomUUID();
    const directory = join(this.#root, sessionId);
    await mkdir(this.#root, {recursive:true});
    await mkdir(directory);
    await writeFile(join(directory, 'source.mlproj'), input, {flag:'wx'});
    const metadata = {version:2, projectId:project.manifest.projectId, sha256:hash(input),createdAt:new Date().toISOString(),source};
    // Older exports may have a placeholder title even though the author
    // named the file. Use its basename in this session, keeping source bytes intact.
    if(source.kind==='file'&&project.manifest.name==='未命名项目'&&!project.unverifiedResources.length&&
      typeof fileName==='string'&&!/[\/\\\x00-\x1f]/.test(fileName)){
      const label=fileName.replace(/\.mlproj$/i,'').trim();
      if(label&&label.length<=180&&!/^未命名项目(?:-副本)?$/.test(label)){
        metadata.name=label;
        project.manifest.name=label;
      }
    }
    await writeFile(join(directory, 'session.json'), JSON.stringify(metadata), {flag:'wx'});
    const store = createNodeWorkspaceHistoryStore(join(directory, 'history'),{compactHistory:true});
    const api = createWorkspaceHistoryApi(store);
    await api.startWorkspaceSession(metadata.projectId, project.workspace);
    this.#sessions.set(sessionId, editingSession(bindProject(directory,project,metadata,metadata.sha256,store)));
    return this.connect(sessionId);
  }

  async #loadProject(sessionId) {
    const {directory,project,sessionInfo,metadata}=await readSessionSource(this.#root,sessionId);
    const store = createNodeWorkspaceHistoryStore(join(directory, 'history'),{compactHistory:true});
    return bindProject(directory,project,sessionInfo,metadata.sha256,store);
  }

  async connect(sessionId) {
    const binding=this.#sessions.get(sessionId)??await this.#loadProject(sessionId);
    // Concurrent resumes must share one queue and client registry.
    const session=this.#sessions.get(sessionId)??editingSession(binding);
    this.#sessions.set(sessionId,session);
    const clientId = randomUUID();
    // A connection starts as an identity only. The client gets its own
    // history API, and thus its own focus owner, when an action requires it.
    session.clients.set(clientId, undefined);
    try{return {sessionId,clientId,...await this.snapshot(sessionId, clientId)};}
    catch(error){
      session.clients.delete(clientId);
      if(!session.clients.size)this.#sessions.delete(sessionId);
      throw error;
    }
  }

  async list(catalog){
    let ids;try{ids=await projectSessionIds(this.#root);}catch(error){if(error?.code==='ENOENT')return [];throw error;}
    const known=new Map(),pending=[];
    for(const id of ids){
      try{
        const session=this.#sessions.get(id);
        // Only an exact hit on the live generation belongs on the edit
        // thread. Another process may have advanced it since connection.
        const current=await session?.store.cachedSummary();
        if(current)known.set(id,sessionListing(id,session,current));
        else pending.push(id);
      }catch{known.set(id,listingFailure(id));}
    }
    if(pending.length){
      const entries=catalog?await catalog.read(pending):await coldProjectListings(this.#root,pending);
      for(const {item} of entries)known.set(item.sessionId,item);
    }
    return ids.map(id=>known.get(id));
  }

  async #client(sessionId, clientId) {
    const session = this.#sessions.get(sessionId);
    if (!session) throw Error('项目会话不存在');
    if (!session.clients.has(clientId)) throw Error('项目客户端不存在，请重新连接');
    return {session, get api(){
      let api=session.clients.get(clientId);
      if(!api){
        api=createWorkspaceHistoryApi({...session.store,
          compareAndSwap:async input=>{
            const result=await session.store.compareAndSwap(session.external ? {...input, external:session.external} : input);
            if(result.status==='committed')session.currentRevision=Math.max(session.currentRevision,result.committedRevision);
            return result;
          }});
        session.clients.set(clientId,api);
      }
      return api;
    }};
  }

  async #readClient(sessionId,clientId){
    const {session}=await this.#client(sessionId,clientId);
    // No action is prepared or committed with this shared reader, so it can
    // never own an edit group. Client-specific APIs still own action previews.
    return {session,api:session.reader??=createWorkspaceHistoryApi(session.store)};
  }

  async renameProject(sessionId,clientId,{name,expectedName}) {
    const {session}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('只读项目无法修改名称');
      if(typeof name!=='string'||!name.trim()||name.trim().length>180)throw Error('请输入不超过 180 字的项目名称');
      if(expectedName!==session.manifest.name)throw Error('项目名称已变化，请刷新后重试');
      const path=join(session.directory,'session.json');
      const metadata=JSON.parse(await readFile(path,'utf8'));
      const next=name.trim(),temp=join(session.directory,`session-${randomUUID()}.tmp`);
      await writeFile(temp,JSON.stringify({...metadata,name:next}),{flag:'wx'});
      await rename(temp,path);
      session.manifest.name=next;session.metadata.named=true;
      return {name:next};
    });
  }

  async snapshot(sessionId, clientId) {
    const {session, api} = await this.#readClient(sessionId, clientId);
    const current = await api.loadWorkspaceSession(session.manifest.projectId);
    return this.#snapshotOf(session,current);
  }

  #snapshotOf(session,current){
    if(current.workspace.id!==session.documentId)throw Error('项目身份不一致');
    session.currentRevision=Math.max(session.currentRevision,current.revision);
    const opening=session.manifest.defaultViewId&&projectOpeningView(session,current.workspace);
    return {projectId:current.workspaceId,name:session.manifest.name, revision:current.revision, workspace:clone(current.workspace),
      ...(opening?{defaultViewId:opening}:{}),
      // Provenance survives reconnects. Browser file handles never do.
      ...(session.metadata.source?.kind==='file'?{openedFromFile:true}:{}),
      canUndo:current.canUndo, canRedo:current.canRedo, readOnly:session.readOnly,capabilities:serviceCapabilities()};
  }

  async layerTargets(sessionId,clientId,viewId){
    const {revision,readOnly,workspace}=await this.snapshot(sessionId,clientId);
    const views=workspaceStartingViews(workspace.views);
    const nameView=viewId===undefined?views[0]:views.find(view=>view.id===viewId);
    if(!nameView)throw Error('视图已不存在');
    const presentation=resolvePresentation(workspace.schema,nameView);
    const relationTypeLabels=new Map(workspace.schema.relationTypes.map(type=>[type.id,type.label]));
    return {revision,readOnly,
      records:workspace.records.map(record=>{
        const {id,typeId,fields}=record;
        const label=resolveRecordLabel(record,presentation);
        const title=typeof fields.title==='string'?fields.title.trim():'';
        return {id,typeId,name:label&&label!==id?label:title||'未命名记录'};
      }),
      relations:workspace.relations.map(({id,typeId,fields,roles})=>{
        const name=typeof fields.alias==='string'?fields.alias:relationTypeLabels.get(typeId)??'未命名关系';
        const storedName=typeof fields.name==='string'&&fields.name!==name?fields.name:undefined;
        return {id,typeId,name,roles,...(storedName!==undefined?{storedName}:{})};
      }),
      views:views.map(view=>{
        const inspected=inspectAuthoredDisplay(view);
        const viewIdentity={id:view.id,label:view.label,layerStatus:inspected.status};
        if(inspected.status!=='authored')return viewIdentity;
        const {config}=inspected;
        return {...viewIdentity,
          layers:config.layers.map(layer=>({id:layer.id,name:layer.name,visible:layer.visible,layoutMode:authoredLayerModeOf(config,layer.id)})),
          nodeDisplays:config.nodeDisplays.map(({id,entityId,layerId})=>({id,recordId:entityId,layerId})),
          relationDisplays:config.relationDisplays.map(({id,relationId,layerId})=>({id,relationId,layerId})),
          transitions:(config.transitions??[]).map(({id,upperNodeDisplayId,lowerNodeDisplayId})=>({id,upperNodeDisplayId,lowerNodeDisplayId})),
        };
      }),
    };
  }

  async revision(sessionId,clientId){
    const {session}=await this.#client(sessionId,clientId);
    return {revision:session.currentRevision};
  }

  async listCheckpoints(sessionId,clientId){
    const {session}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,()=>createProjectCheckpoints(session).list());
  }
  async createCheckpoint(sessionId,clientId,input){
    const {session}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,()=>{
      unchangedReceipt(session,input.requestId);
      return createProjectCheckpoints(session).create(input);
    });
  }
  async previewCheckpoint(sessionId,clientId,input){
    const {session}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,()=>createProjectCheckpoints(session).preview(input));
  }
  async exportCheckpoint(sessionId,clientId,input){
    const {session}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,()=>createProjectCheckpoints(session).export(input));
  }
  async restoreCheckpoint(sessionId,clientId,input){
    const {session}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const {bytes,snapshot}=await createProjectCheckpoints(session).exportWithInfo(input);
      return this.#open(bytes,{kind:'checkpoint',parentSessionId:sessionId,checkpointId:snapshot.id,sourceRevision:snapshot.revision});
    });
  }

  async #enqueue(session, work) {
    const next = session.queue.then(async()=>{
      const result=await work();
      // The first authored root supplies a useful default only for a new,
      // never explicitly named project. Failure cannot roll back an edit.
      if(session.metadata.source?.kind==='new'&&!session.metadata.named&&session.manifest.name==='未命名项目'&&result?.status==='committed'){
        try{
        const workspace=result.workspace??(result.workspaceDelta?(await (session.reader??=createWorkspaceHistoryApi(session.store)).loadWorkspaceSession(session.manifest.projectId)).workspace:undefined);
        const display=workspace?.views?.flatMap(view=>view.authoredDisplay?.nodeDisplays??[]).find(item=>!item.mailuoParentDisplayId);
        const name=workspace?.records?.find(record=>record.id===display?.entityId)?.fields?.name;
        if(typeof name==='string'&&name.trim()&&name.trim().length<=180){
            const path=join(session.directory,'session.json'),metadata=JSON.parse(await readFile(path,'utf8'));
            if(metadata.name===undefined){
              const temp=join(session.directory,`session-${randomUUID()}.tmp`);
              await writeFile(temp,JSON.stringify({...metadata,name:name.trim()}),{flag:'wx'});await rename(temp,path);
              session.manifest.name=name.trim();session.metadata.named=true;
              if('name' in result)result.name=session.manifest.name;
            }
        }
        }catch{/* The workspace edit remains committed; a later edit can retry. */}
      }
      return result;
    });
    // Keep a completion barrier, never the last response (possibly a full export).
    session.queue = next.then(() => {}, () => {});
    return next;
  }

  async relationContext(sessionId,clientId,query){
    const {revision,readOnly,workspace}=await this.snapshot(sessionId,clientId);
    return {revision,readOnly,...relationContext(workspace,query)};
  }

  async previewChangeSet(sessionId,clientId,input){
    const {expectedRevision,requestId,operations}=clone(input);
    requireJsonValue(operations,'change set');
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==expectedRevision)throw Error('工作区已变化，请重新预览');
      const action=planChangeSet(current.workspace,operations);
      requireAction(action);
      const changes=changeSummary(await preparePreview(api,current,requestId,action));
      const previewId=randomUUID();
      // The token identifies one private action. Confirmation never takes a
      // second editable payload, even after reconnecting to replay a receipt.
      registerPreview(session,previewId,{kind:'change-set',clientId,revision:expectedRevision,
        requestId,intent:{previewId},action,canCommit:true});
      return {revision:expectedRevision,previewId,changes:clone(changes)};
    });
  }

  async commitChangeSet(sessionId,clientId,input,replyFormat){
    if(Object.keys(input).some(key=>!['expectedRevision','requestId','previewId'].includes(key))||typeof input.previewId!=='string')
      throw Error('确认操作只接受修订、请求 ID 和预览 ID。');
    const {workspace,workspaceDelta,...result}=await this.#commitPlanned(sessionId,clientId,
      {...input,intent:{previewId:input.previewId}},'change-set',replyFormat);
    return result;
  }

  async preview(sessionId, clientId, input) {
    const {session, api} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      requireAction(input.action);
      const current = await api.loadWorkspaceSession(session.manifest.projectId);
      if (current.revision !== input.expectedRevision) throw Error('工作区已变化，请重新预览');
      const request = {workspaceId:current.workspaceId, expectedRevision:input.expectedRevision,
        requestId:input.requestId, action:clone(input.action)};
      const prepared = await api.prepareHistoryAction(current, request);
      return {revision:current.revision, changes:clone(prepared.changes)};
    });
  }

  async #unchangedReply(session,api,current,requestId,digest,evaluatedRevision=current.revision){
    // No compareAndSwap follows a no-op. Check the same durable request
    // namespace (including checkpoints) before accepting or replaying it.
    const stored=await session.store.inspectReceipt(requestId);
    assertUnrecorded(stored);
    if(stored.digest!==await digestWorkspaceSession(api,current))
      throw Error('history preview is stale: revision or baseline changed');
    const snapshot=this.#snapshotOf(session,current);
    session.unchanged.set(requestId,{digest,revision:evaluatedRevision});
    return {status:'unchanged',evaluatedRevision,...snapshot};
  }

  async commit(sessionId, clientId, input,replyFormat) {
    // Capture before the client lookup or the per-project queue can yield.
    const command=clone({expectedRevision:input.expectedRevision,requestId:input.requestId,action:input.action});
    const {session, api} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      requireAction(command.action);
      if (session.readOnly) throw Error('项目包含尚未验证的资源，当前为只读');
      const request={workspaceId:session.manifest.projectId,...command};
      // prepareHistoryAction validates and digests every ordinary request.
      // Only no-ops and a lost reply require an independent digest here.
      const unchanged=session.unchanged.has(request.requestId)?
        unchangedReceipt(session,request.requestId,await digestHistoryRequest(request)):undefined;
      const {current,prepared}=await prepareCommit(session,request,async hint=>{
        const current=await api.loadWorkspaceSession(request.workspaceId,hint);
        if(unchanged)return {current};
        let prepared;
        try{prepared=await api.prepareHistoryAction(current,request);}
        catch(error){
          if(error instanceof Error&&error.message==='history action made no change'&&current.revision===request.expectedRevision)
            return {current};
          // Only a durable generation past the requested revision can prove
          // that this absent request did not win. Never infer this from a
          // generic rejection, imported receipt or another operation's ID.
          if(Number.isSafeInteger(request.expectedRevision)&&request.expectedRevision>=0&&
            request.expectedRevision<current.revision&&typeof request.requestId==='string'&&request.requestId.trim()){
            const proof=await session.store.inspectReceipt(request.requestId);
            if(proof.workspaceId===request.workspaceId&&proof.revision>=current.revision&&
              !proof.recorded&&!proof.external&&!proof.untrusted)
              throw new ProjectHistoryAdvanced(request,proof.revision);
          }
          throw error;
        }
        // The upsert engine advances revisions even for identical values.
        // Stage the complete request before checking that special case.
        const action=request.action;
        const op=action.kind==='edit'&&!action.cancelGroup&&action.operations?.length===1?action.operations[0]:undefined;
        if(request.expectedRevision===current.revision&&op?.type==='record.upsert'&&op.value&&typeof op.value.id==='string'){
          const existing=current.workspace.records?.find(record=>record.id===op.value.id);
          if(existing&&sameValue(existing,op.value))return {current};
        }
        return {current,prepared};
      });
      if(!prepared)return this.#unchangedReply(session,api,current,request.requestId,
        unchanged?.digest??await digestHistoryRequest(request),unchanged?.revision);
      let result;
      try { result = await api.commitHistoryAction(current, prepared); }
      catch (error) {
        if(error instanceof HistoryReadBeforePublishError)throw error.cause;
        let proof;
        try { proof = await session.store.inspect(); } catch { throw new ProjectOutcomeUnknown(); }
        const receipt = proof.inspection.receipts.find(item=>item.requestId===request.requestId);
        if (!receipt) throw error;
        if (proof.inspection.untrustedRequestIds.includes(request.requestId)) throw new ProjectOutcomeUnknown();
        if (receipt.requestDigest !== await digestHistoryRequest(request)) throw Error('history request ID was reused with different content');
        try {
          clearCancelledPinFocus(session,clientId,request.action);if(receipt.committedRevision===proof.inspection.revision)session.fieldGroups?.clear();
          session.previews.clear();return {status:'committed',receipt:{requestId:request.requestId,committedRevision:receipt.committedRevision,replayed:true},
            ...await this.snapshot(sessionId, clientId)};
        } catch { throw new ProjectOutcomeUnknown(); }
      }
      clearCancelledPinFocus(session,clientId,request.action);if(!result.receipt.replayed)session.fieldGroups?.clear();
      session.previews.clear();return {status:'committed', receipt:result.receipt,projectId:result.session.workspaceId,name:session.manifest.name,
        revision:result.session.revision, ...authorityReply(current,result,replyFormat),...continuingGroup(api,result,request.action),
        canUndo:result.session.canUndo, canRedo:result.session.canRedo, readOnly:false,capabilities:serviceCapabilities()};
    });
  }

  async previewCopy(sessionId, clientId, input) {
    const {session, api} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      if (session.readOnly) throw Error('项目包含尚未验证的资源，当前为只读');
      const current = await api.loadWorkspaceSession(session.manifest.projectId);
      if (current.revision !== input.expectedRevision) throw Error('工作区已变化，请重新预览');
      if (typeof input.requestId !== 'string' || !input.requestId.trim()) throw Error('请求身份无效');
      const request = clone(input.request);
      const decoded=projectSession(current),view=decoded.views.find(item=>item.id===request.viewId);
      const inspected=view&&inspectAuthoredDisplay(view);
      if(!inspected||inspected.status!=='authored')throw Error('当前图层不可用');
      let config=inspected.config;
      const targets=request.targets.map(target=>{
        if(!target.newLayer||Object.hasOwn(target.newLayer,'mailuoLayerDepth'))return target;
        config=createAuthoredLayerWithDepth(config,target.newLayer);
        return {...target,newLayer:config.layers.find(layer=>layer.id===target.newLayer.id)};
      });
      const plan = await planWorkspaceSelectionCopy(current.workspace, {...request,targets}, kind=>`${kind}:${randomUUID()}`);
      const action={kind:'copy-selection',plan};
      if(plan.canCommit)await preparePreview(api,current,input.requestId,action);
      const previewId = randomUUID();
      registerPreview(session,previewId, {kind:'copy',clientId,revision:current.revision,requestId:input.requestId,request,action,canCommit:plan.canCommit});
      const {baseline,allocations,request:ignored,...summary} = plan;
      return {previewId,revision:current.revision,...clone(summary)};
    });
  }

  async previewDeletion(sessionId, clientId, input) {
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      let plan,operations,summary,action;
      if(input.kind==='display'){
        plan=await previewNodeDisplayDeletion(current.workspace,input.intent);
        const {baseline,operations:ops,intent:sourceIntent,...rest}=plan;operations=ops;summary=rest;
      }else if(input.kind==='records'){
        plan=await previewNodeDeletionBatchV3(current.workspace,input.intent);
        const {baseline,operation,...rest}=plan;operations=[operation];summary=rest;
      }else if(input.kind==='record'){
        plan=await previewNodeDeletionV3(current.workspace,input.intent);
        const {baseline,operation,...rest}=plan;operations=[operation];summary=rest;
      }else if(input.kind==='relation'){
        const result=await prepareRelationDeletionForHistory(current.workspace,input.intent,async command=>{
          action={kind:'edit',operations:[command]};
          await preparePreview(api,current,input.requestId,action);
        });
        operations=[result.command];summary=result.summary;
      }else throw Error('不支持的删除预览');
      const canCommit=summary.canCommit!==false;
      if(!action){
        action={kind:'edit',operations};
        if(canCommit)await preparePreview(api,current,input.requestId,action);
      }
      const previewId=randomUUID(),intent={kind:input.kind,request:clone(input.intent)};
      registerPreview(session,previewId,{kind:'deletion',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit});
      return {previewId,revision:current.revision,intent,...clone(summary)};
    });
  }

  async previewParticipants(sessionId,clientId,input){
    input={requestId:input.requestId,expectedRevision:input.expectedRevision,intent:clone(input.intent)};
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      requireJsonValue(input.intent,'participant intent');
      const {draft,choices={}}=input.intent??{};
      const previous=current.workspace.relations.find(item=>item.id===draft?.id);
      if(!previous||(previous.revision??0)!==(draft.revision??0))throw Error('关系已变化，请保留输入并重新选择');
      const plan=planRelationParticipantEdit(current.workspace,draft,choices);
      const action={kind:'edit',operations:plan.operations};
      if(plan.ready)await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID(),intent=input.intent;
      const choiceKeys=!plan.ready&&Object.keys(choices).length===0?
        plan.impacts.filter(item=>item.kind==='choice').map(item=>item.key):undefined;
      if(choiceKeys)await bindPreviewBaseline(api,current,action);
      registerPreview(session,previewId,{kind:'participants',clientId,revision:current.revision,requestId:input.requestId,intent,action,
        canCommit:plan.ready,choiceKeys});
      return {previewId,revision:current.revision,intent:clone(intent),impacts:clone(plan.impacts),ready:plan.ready,
        ...(choiceKeys?{resolveOnCommit:true}:{})};
    });
  }

  async previewContext(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('专题请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'context intent');
      if(!intent||!['save','restore','pin','layout'].includes(intent.kind))throw Error('专题操作无效');
      if(intent.kind==='layout'&&input.groupId!==undefined)throw Error('专题布局不能合并输入焦点');
      let focusWorkspace;
      if(input.groupId&&intent.kind==='save'){
        if(typeof input.groupId!=='string')throw Error('专题焦点身份无效');
        focusWorkspace=activeEditBaselineForSession(api,current,input.groupId,current.revision);
      }
      let pinBaseline,pinKey;
      if(intent.kind==='pin'){
        if(typeof input.groupId!=='string'||!input.groupId.trim())throw Error('专题焦点身份无效');
        const pin=intent.pin;pinKey=JSON.stringify([clientId,input.groupId,pin?.viewId,pin?.contextId,pin?.recordId,pin?.axis]);
        session.pinBaselines??=new Map();
        const actual=inspectLiveContextPin(current.workspace,pin),observed=session.pinBaselines.get(pinKey);
        if(observed===undefined&&!sameValue(actual,input.before)||observed!==undefined&&!sameValue(actual,observed))throw Error('专题固定位置已变化，请保留输入。');
        pinBaseline=actual;
      }
      const plan=await planContextIntent(current.workspace,intent,{focusWorkspace,pinBaseline}),{operations,...summary}=plan;
      if(intent.kind==='save'&&!plan.changed)return {unchanged:true,revision:current.revision,summary};
      if(intent.kind==='layout'&&!plan.changed)return {unchanged:true,revision:current.revision,summary};
      if(intent.kind==='pin'){
        const pin=intent.pin,other=inspectLiveContextPin(current.workspace,{...pin,axis:pin.axis==='x'?'y':'x'});
        const matches=(actual,value)=>actual?.present===true&&sameValue(actual.value,Number(value));
        if(matches(pinBaseline,pin.axis==='x'?pin.rawX:pin.rawY)&&other?.present===true)return {unchanged:true,revision:current.revision,summary};
      }
      if(intent.kind==='restore'&&!plan.canCommit)return {unchanged:false,revision:current.revision,summary};
      const action={kind:'edit',...(input.groupId?{groupId:input.groupId}:{}),operations};
      await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID(),boundIntent={context:intent,...(input.groupId?{groupId:input.groupId}:{}),...(intent.kind==='pin'?{before:clone(input.before)}:{})};
      registerPreview(session,previewId,{kind:'context',clientId,revision:current.revision,requestId:input.requestId,intent:boundIntent,action,canCommit:true,pinKey});
      return {unchanged:false,previewId,revision:current.revision,intent:boundIntent,summary};
    });
  }

  async previewLiveStyle(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览');
      if(typeof input.requestId!=='string'||!input.requestId.trim()||typeof input.groupId!=='string'||!input.groupId.trim())throw Error('样式输入身份无效');
      const intent={style:clone(input.intent),groupId:input.groupId};requireJsonValue(intent,'style intent');
      const plan=planLiveStyle(current.workspace,intent.style);
      if(plan.unchanged)return {unchanged:true,revision:current.revision};
      const action={kind:'edit',groupId:intent.groupId,operations:plan.operations};
      await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();
      registerPreview(session,previewId,{kind:'live-style',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {unchanged:false,previewId,revision:current.revision,intent};
    });
  }

  async previewInstanceImport(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'instance import intent');
      const decoded=projectSession(current),plan=planInstanceImport(decoded.editor,intent.content);
      const action={kind:'edit',operations:plan.operations};
      await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();
      registerPreview(session,previewId,{kind:'instance-import',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent,counts:clone(plan.counts)};
    });
  }

  async previewFieldIntent(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作。');
      const {intent,action,fieldGroup}=await planFieldAction(session,clientId,api,current,input);
      await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();registerPreview(session,previewId,{kind:'field-intent',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true,fieldGroup});
      return {previewId,revision:current.revision,intent};
    });
  }

  async previewSourceAuthoring(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作。');
      const intent=clone(input.intent);requireJsonValue(intent,'source authoring intent');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const plan=intent?.kind==='field-literature'?planFieldLiterature(current.workspace,intent.value,intent.value?.action?.kind==='create'?`source:${randomUUID()}`:undefined):
        intent?.kind==='source-import'?planSourceImport(current.workspace,intent.value):
        intent?.kind==='source-save'?planSourceSave(current.workspace,intent.value,`source:${randomUUID()}`):undefined;
      if(!plan)throw Error('来源操作无效');
      const action={kind:'edit',operations:plan.operations};
      await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();registerPreview(session,previewId,{kind:'source-authoring',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent,summary:clone(plan.summary)};
    });
  }

  async previewPositionOffset(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新移动。');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'position offset');
      const plan=await planPositionOffset(api,current,intent,input.arrangement);
      if(plan.unchanged)return {revision:current.revision,...plan};
      const {action,positions,requiresConfirmation}=plan;
      await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();registerPreview(session,previewId,{kind:'position-offset',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true,requiresConfirmation});
      return {previewId,revision:current.revision,intent,positions,requiresConfirmation};
    });
  }

  async previewDisplayMove(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览移动');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'display move');
      const decoded=projectSession(current),view=workspaceStartingViews(decoded.views).find(item=>item.id===intent.viewId);
      if(!view||!intent.operation||intent.operation.type!=='node-display.move')throw Error('移动输入无效');
      const inspected=inspectAuthoredDisplay(view);if(inspected.status!=='authored')throw Error('图层不可用');
      const op=intent.operation,move=previewNodeDisplayMove(view,decoded.snapshot,op);
      const layer=inspected.config.layers.find(item=>item.id===op.targetLayerId);if(!layer)throw Error('目标图层不存在');
      const {config:spaced,positions}=await readLayerGeometry(decoded,view,inspected.config,{positionsFor:[layer.id],lockFor:layer.id,arrangement:input.arrangement});
      const source=inspected.config.nodeDisplays.find(item=>item.id===op.id),point=source&&positions.get(source.id);
      if(move.canCommit&&source?.layerId===op.targetLayerId&&point&&point.x===op.x&&point.y===op.y)
        return {revision:current.revision,intent,move,requiresConfirmation:[],unchanged:true};
      const required=authoredLayerModeOf(inspected.config,layer.id)==='auto'?[{id:layer.id,name:layer.name}]:[];
      const edits=[];
      const setting=required.length?planAuthoredLayerLayout(spaced,layer.id,'manual',positions):spaced;
      if(required.length||!sameValue(setting,inspected.config))
        edits.push({type:'view.setting',key:'authoredDisplay',value:setting});
      edits.push(op);
      const action={kind:'edit',operations:[{type:'view.edit',viewId:view.id,operations:edits}]};
      if(move.canCommit)await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();registerPreview(session,previewId,{kind:'display-move',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:move.canCommit,requiresConfirmation:required});
      return {previewId,revision:current.revision,intent,move,requiresConfirmation:required};
    });
  }

  async previewRelationCreation(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作。');
      const intent=clone(input.intent);requireJsonValue(intent,'relation creation');
      const decoded=projectSession(current);
      const view=workspaceStartingViews(decoded.views).find(item=>item.id===intent.viewId),draft=intent.draft;
      if(!view||!draft||typeof draft.id!=='string'||!draft.roles)throw Error('关系输入无效');
      const typeId=intent.defaultType?`relation.default.${randomUUID()}`:draft.typeId;
      const graphOperations=intent.defaultType?defaultRelationOperations(decoded,{relationId:draft.id,typeId,sourceId:draft.roles.source?.[0],targetId:draft.roles.target?.[0]}):[{type:'relation.upsert',value:draft}];
      const relation=graphOperations.find(op=>op.type==='relation.upsert').value,inspection=inspectAuthoredDisplay(view);
      if(inspection.status==='occupied')throw Error('图层显示不可用');
      let operations=[...graphOperations];
      if(inspection.status==='authored'){
        const canvas=intent.canvas,layerId=canvas?.layerId??intent.layerId;
        if(!layerId||!inspection.config.layers.some(layer=>layer.id===layerId))throw Error('请选择目标图层。');
        if(canvas){const participants=Object.values(relation.roles).flat();if(!participants.includes(canvas.sourceRecordId)||!participants.includes(canvas.targetRecordId))throw Error('请将已选起点和终点都加入关系角色。');}
        const branches=Object.entries(relation.roles).flatMap(([role,ids])=>ids.map((participantId,index)=>{
          const matches=inspection.config.nodeDisplays.filter(node=>(canvas||node.layerId===layerId)&&node.entityId===participantId);
          if(!matches.length)throw Error('所选参与者不在目标图层，请先将其加入。');
          const chosen=canvas&&participantId===canvas.sourceRecordId?canvas.sourceDisplayId:canvas&&participantId===canvas.targetRecordId?canvas.targetDisplayId:intent.bindings?.[JSON.stringify([role,index])];
          const node=chosen?matches.find(item=>item.id===chosen):matches.length===1?matches[0]:undefined;
          if(!node)throw Error('请选择参与者在目标图层中的具体显示。');
          return {id:`branch:${randomUUID()}`,role,participantId,nodeDisplayId:node.id};
        }));
        const config=planNewLayerDisplay(decoded.snapshot,view,{graphOperations,display:{kind:'relation',id:`relation-display:${randomUUID()}`,relationId:relation.id,layerId,branches}});
        if(canvas)operations.push({type:'project.preference.canvas-link-type',typeId:relation.typeId});
        operations.push({type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:config}]});
      }
      const action={kind:'edit',operations};
      await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();registerPreview(session,previewId,{kind:'relation-creation',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent,typeId,relation};
    });
  }

  async relationCandidates(sessionId,clientId,input){
    const {session,api}=await this.#readClient(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新选择。');
      if(!Array.isArray(input.participants)||input.participants.some(id=>typeof id!=='string'))throw Error('参与者无效');
      const decoded=projectSession(current);
      return relationCandidatesFor([...decoded.snapshot.relations.values()],input.participants,input.canvas);
    });
  }

  async previewRecordCreation(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作。');
      const intent=clone(input.intent);
      const plan=planRecordCreationAction(current,intent,kind=>kind==='type'?`record.default.${randomUUID()}`:`${kind}:${randomUUID()}`);
      await preparePreview(api,current,input.requestId,plan.action);
      const previewId=randomUUID();registerPreview(session,previewId,{kind:'record-creation',clientId,revision:current.revision,requestId:input.requestId,intent,action:plan.action,canCommit:true});
      return {previewId,revision:current.revision,intent,typeId:plan.typeId,...(plan.layerId?{layerId:plan.layerId}:{}),record:plan.record};
    });
  }

  async schemaImpact(sessionId,clientId,input){
    const {session,api}=await this.#readClient(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新检查影响。');
      if(typeof input.typeId!=='string'||!Array.isArray(input.removed)||input.removed.some(item=>typeof item!=='string'))throw Error('类型影响请求无效');
      const decoded=projectSession(current);
      if(!decoded.schema.getRecordType(input.typeId))throw Error('该类型已不存在');
      return schemaStyleImpact(decoded.views,decoded.snapshot.records,input.typeId,input.removed);
    });
  }

  async previewSchemaMigration(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新检查影响。');
      const intent=clone(input.intent);requireJsonValue(intent,'schema migration');
      const decoded=projectSession(current);
      if(intent.mode==='remove'){
        if(Object.keys(intent).some(key=>!['mode','target','id','expectedVersion'].includes(key)))throw Error('类型删除请求无效。');
        const {target,id,expectedVersion}=intent;
        const clear=target==='relation'&&current.workspace.mailuoEditorPreferences?.defaultCanvasRelationTypeId===id;
        const action={kind:'edit',operations:[{type:'schema.type.remove',target,id,expectedVersion,...(clear?{clearCanvasDefault:true}:{})}]};
        const {typeRemovalPreview:removal}=await prepareVersionedWorkspaceBatch(current.workspace,action.operations,{preview:true});
        const previewId=randomUUID();
        if(removal.canCommit)registerPreview(session,previewId,{kind:'schema-migration',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
        return {previewId,revision:current.revision,intent,removal};
      }
      if(intent.mode==='publish'){
        if(!['record','relation'].includes(intent.target)||!intent.value||typeof intent.value!=='object'||Array.isArray(intent.value))throw Error('类型输入无效');
        const id=intent.value.id??`${intent.target}.${randomUUID()}`,value={...intent.value,id};
        if(typeof id!=='string'||!id.trim()||(intent.target==='record'?decoded.schema.getRecordType(id):decoded.schema.getRelationType(id)))throw Error('类型身份无效或已存在');
        const action={kind:'edit',operations:[{type:intent.target==='record'?'schema.publish':'schema.relation.publish',value}]};
        await preparePreview(api,current,input.requestId,action);
        const previewId=randomUUID();registerPreview(session,previewId,{kind:'schema-migration',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
        return {previewId,revision:current.revision,intent,typeId:id};
      }
      const existing=decoded.schema.getRecordType(intent.next?.id);
      if(!existing||intent.next.version!==existing.version+1||!Array.isArray(intent.drop))throw Error('类型已变化，请重新选择。');
      const impact=intent.drop.length?schemaStyleImpact(decoded.views,decoded.snapshot.records,existing.id,intent.drop):{impacts:[],uninspectable:[]};
      if(impact.uninspectable.length)throw Error('部分视图的样式无法检查');
      const cleanup=intent.drop.length?planSchemaStyleCleanup(decoded.views,decoded.snapshot.records,decoded.schema.listRecordTypes(),existing.id,intent.drop):[];
      const operations=[{type:'schema.migrate',value:{next:intent.next,drop:intent.drop,defaults:intent.defaults}},...cleanup];
      if(intent.disableReminder)operations.push({type:'project.preference.schema-drop-reminder',disabled:true});
      const action={kind:'edit',operations};
      await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();registerPreview(session,previewId,{kind:'schema-migration',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent,impact};
    });
  }

  async previewInitialLayer(sessionId,clientId,input){
    const {session,api}=await this.#readClient(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新打开图层编辑。');
      const decoded=projectSession(current),view=workspaceStartingViews(decoded.views).find(item=>item.id===input.viewId);
      if(!view||inspectAuthoredDisplay(view).status!=='absent')throw Error('视图已经具有图层，请重新打开。');
      const projection=clone(input.projection);requireJsonValue(projection,'visible projection');
      if(!Array.isArray(projection?.nodes)||!Array.isArray(projection?.edges))throw Error('画布投影无效');
      const recordsByRender=new Map(projection.nodes.filter(node=>node.kind==='record'&&node.entityId).map(node=>[node.renderId,node.entityId]));
      for(const edge of projection.edges){
        const relation=decoded.snapshot.relations.get(edge.relationId);if(!relation)throw Error('投影关系已不存在');
        const participants=new Set(Object.values(relation.roles).flat());
        for(const renderId of [edge.source,edge.target]){const id=recordsByRender.get(renderId);if(id&&!participants.has(id))throw Error('投影端点与关系参与者不一致');}
      }
      const projected=createInitialAuthoredLayer(view,decoded.snapshot,projection,kind=>`${kind}:${randomUUID()}`);
      // An explicit layer command needs a placeholder only to carry
      // existing displays. An empty projection has nothing to preserve.
      const config=projected.nodeDisplays.length?projected:{...projected,layers:[]};
      const previewId=randomUUID();registerPreview(session,previewId,{kind:'initial-layer',clientId,revision:current.revision,viewId:view.id,config});
      return {previewId,revision:current.revision,config};
    });
  }

  async previewLayerAction(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作。');
      const intent=clone(input.intent);requireJsonValue(intent,'layer action');
      const {historyAction,requiresConfirmation}=await planLayerAction(session,clientId,current,intent,input.arrangement);
      await preparePreview(api,current,input.requestId,historyAction);
      const previewId=randomUUID();registerPreview(session,previewId,{kind:'layer-action',clientId,revision:current.revision,requestId:input.requestId,intent,action:historyAction,canCommit:true,requiresConfirmation});
      return {previewId,revision:current.revision,intent,requiresConfirmation};
    });
  }

  async previewViewAction(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览。');
      const decoded=projectSession(current);
      const view=workspaceStartingViews(decoded.views).find(item=>item.id===input.viewId);
      if(!view)throw Error('当前视图已不存在');
      let operation=input.operation,removal;
      if(input.kind==='remove-layer'){
        const inspected=inspectAuthoredDisplay(view);
        if(inspected.status!=='authored'||!sameValue(inspected.config,input.config))throw Error('图层已变化，请重新预览。');
        removal=planAuthoredLayerRemoval(inspected.config,input.layerId);
        operation={type:'view.setting',key:'authoredDisplay',value:removal.config};
      }else if(input.kind!=='move-display')throw Error('不支持的视图预览');
      const plan=await prepareVersionedWorkspaceBatch(current.workspace,[{type:'view.edit',viewId:view.id,operations:[operation]}],{preview:true});
      const blockers=plan.structuralPreviews?.flatMap(item=>item.blockers??[])??[];
      if(input.kind==='remove-layer'){
        const styles=inspectAuthoredStyles(view),affectedLayers=[...new Set([...removal.removedRelationDisplays.map(item=>item.layerId),...removal.removedBranches.map(item=>item.layerId)].filter(id=>id!==input.layerId))];
        const removedStyleRules=styles.status==='authored'?['node','edge'].flatMap(kind=>styles.config[kind]?.rules?.filter(rule=>rule.match.layerId===input.layerId)??[]).length:0;
        return {blockers,removal:{nodes:removal.removedNodeDisplays.length,relations:removal.removedRelationDisplays.length,branches:removal.removedBranches.length,transitions:removal.removedTransitions.length,affectedLayers,removedStyleRules}};
      }
      if(blockers.length)throw Error(blockers.join('；'));
      return {move:plan.movePreviews?.[0]??previewNodeDisplayMove(view,decoded.snapshot,operation)};
    });
  }

  async previewCanvasNode(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('画布已变化，请重新选择位置。');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'canvas node intent');
      const plan=await planCanvasNodeAction(current,intent,undefined,input.arrangement);
      await preparePreview(api,current,input.requestId,plan.action);
      const previewId=randomUUID();
      registerPreview(session,previewId,{kind:'canvas-node',clientId,revision:current.revision,requestId:input.requestId,intent,action:plan.action,canCommit:true});
      return {previewId,revision:current.revision,intent:clone(intent),record:clone(plan.record),recordId:plan.recordId,
        displayId:plan.displayId,layerId:plan.layerId,typeId:plan.typeId};
    });
  }

  async previewCanvasLink(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新选择两端');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'canvas link intent');
      if(!intent||typeof intent.viewId!=='string'||typeof intent.sourceDisplayId!=='string'||typeof intent.targetDisplayId!=='string'||
        !intent.selection||!['type','new'].includes(intent.selection.kind)||
        intent.selection.kind==='type'&&(typeof intent.selection.id!=='string'||!intent.selection.id.trim()))throw Error('连线选择无效');
      const decoded=projectSession(current),view=decoded.views.find(item=>item.id===intent.viewId);
      if(!view)throw Error('当前视图已不存在');
      const display=inspectAuthoredDisplay(view);if(display.status!=='authored')throw Error('当前视图没有可编辑图层');
      const source=display.config.nodeDisplays.find(node=>node.id===intent.sourceDisplayId),target=display.config.nodeDisplays.find(node=>node.id===intent.targetDisplayId);
      if(!source||!target||source.id===target.id||source.entityId===target.entityId)throw Error('请选择两个不同对象的具体显示');
      const sourceRecord=decoded.snapshot.records.get(source.entityId),targetRecord=decoded.snapshot.records.get(target.entityId);
      if(!sourceRecord||!targetRecord)throw Error('所选对象已不存在');
      const existing=intent.selection.kind==='type'?decoded.schema.getRelationType(intent.selection.id):undefined;
      if(intent.selection.kind==='type'&&!existing)throw Error('所选关系类型已不存在，请重新选择');
      const accepts=(role,record)=>{const rule=existing?.roles[role];return !!rule&&(rule.max===undefined||rule.max>=1)&&(!rule.allowedTypes?.length||rule.allowedTypes.includes(record.typeId));};
      if(existing&&!canCompleteCanvasLink(decoded,existing,source.entityId,target.entityId,`relation:${randomUUID()}`))
        return {revision:current.revision,requiresDetails:true,roles:{...(accepts('source',sourceRecord)?{source:[source.entityId]}:{}),...(accepts('target',targetRecord)?{target:[target.entityId]}:{})}};
      const typeId=existing?.id??`relation.default.${randomUUID()}`;
      const planned=planCanvasLink(decoded,view,{sourceDisplayId:source.id,targetDisplayId:target.id,typeId,
        relationId:`user-relation:${randomUUID()}`,displayId:`relation-display:${randomUUID()}`,sourceBranchId:`branch:${randomUUID()}`,targetBranchId:`branch:${randomUUID()}`});
      const config=planNewLayerDisplay(decoded.snapshot,view,planned);
      const action={kind:'edit',operations:[...planned.graphOperations,{type:'project.preference.canvas-link-type',typeId},
        {type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:config}]}]};
      await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();
      registerPreview(session,previewId,{kind:'canvas',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {revision:current.revision,requiresDetails:false,previewId,intent};
    });
  }

  async previewRelationReference(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新选择关系');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'relation reference intent');
      if(!intent||typeof intent.viewId!=='string'||typeof intent.relationId!=='string'||typeof intent.layerId!=='string'||
        !intent.bindings||typeof intent.bindings!=='object'||Array.isArray(intent.bindings))throw Error('关系引用选择无效');
      const decoded=projectSession(current),view=decoded.views.find(item=>item.id===intent.viewId);
      const inspected=view&&inspectAuthoredDisplay(view),relation=decoded.snapshot.relations.get(intent.relationId);
      if(!view||!relation||!inspected||inspected.status!=='authored')throw Error('视图或关系已变化，请重新选择');
      const config=inspected.config,layer=config.layers.find(item=>item.id===intent.layerId);
      if(!layer||!intent.canvas&&!layer.visible)throw Error('目标图层已变化，请重新选择');
      if(intent.canvas&&(!intent.canvas.sourceDisplayId||!intent.canvas.targetDisplayId))throw Error('请选择具体端点显示');
      if(relationEndpointUniquenessKey(relation)?.startsWith('["binary"')&&
        config.relationDisplays.some(item=>item.layerId===intent.layerId&&item.relationId===relation.id))
        throw Error('这条关系已显示在当前图层，请直接选择关系查看或添加语义。');
      // A multi-role relation may be referenced again on the same layer,
      // including two distinct roles for the same participant. Preserve that
      // contract instead of imposing the display-add geometry constraint.
      const branches=relationDisplayBindings(config,relation,intent).map(({role,participantId,nodeDisplayId})=>{
        if(!nodeDisplayId)throw Error('请选择每个参与者的具体显示');
        return {id:`branch:${randomUUID()}`,role,participantId,nodeDisplayId};
      });
      const display=synchronizeSemanticDisplay({id:`relation-display:${randomUUID()}`,relationId:relation.id,layerId:intent.layerId,branches},relation,relation);
      const action={kind:'edit',operations:[{type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:{...config,relationDisplays:[...config.relationDisplays,display]}}]}]};
      await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();
      registerPreview(session,previewId,{kind:'relation-reference',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent};
    });
  }

  async previewFusion(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新比较');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent),plan=await previewRecordFusion(current.workspace,intent);
      let appearance;
      if(plan.canCommit){
        const decoded=await decodeWorkspaceV3(JSON.stringify(plan.candidate)),view=decoded.views.find(item=>item.id===intent.viewId);
        if(view){const styles=prepareAuthoredStyles(view,decoded.editor.snapshot,{schema:decoded.editor.schema.toJSON()});
          if(styles.status==='ready'){const resolved=styles.resolveNode({nodeDisplayId:intent.keepDisplayId,stage:'overview'});
            if(resolved.status==='resolved')appearance={...(resolved.style.shape!==undefined?{shape:resolved.style.shape}:{}),...(resolved.style.fill!==undefined?{fill:resolved.style.fill}:{}),...(resolved.style.stroke!==undefined?{stroke:resolved.style.stroke}:{})};}}
      }
      const action={kind:'edit',operations:[{...intent,expectedPreviewSha256:plan.previewSha256}]};
      if(plan.canCommit)await preparePreview(api,current,input.requestId,action);
      const previewId=randomUUID();
      registerPreview(session,previewId,{kind:'fusion',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:plan.canCommit});
      return {...publicRecordFusionPreview(plan),...(appearance?{appearance}:{}),previewId,revision:current.revision,intent};
    });
  }

  // Keep the same external digest as an explicit visibility preview + commit.
  // A lost response must replay before inspecting a possibly newer revision.
  async commitLayerVisibility(sessionId,clientId,input,replyFormat){
    return this.#commitPlanned(sessionId,clientId,captureVisibility(input),'layer-action',replyFormat,'visibility');
  }

  async #stagePlanned(session,api,clientId,input,kind,mode,stored){
    assertUnrecorded(stored);
    unchangedReceipt(session,input.requestId);
    let preview,captured;
    if(mode==='preview'){
      preview=session.previews.get(input.previewId);
      const matches=kind==='copy'?sameValue(preview?.request,input.request):sameValue(preview?.intent,input.intent);
      captured=preparedActions.get(preview?.action);
      if(!preview||preview.kind!==kind||preview.clientId!==clientId||preview.revision!==input.expectedRevision||preview.requestId!==input.requestId||
        !matches||captured&&captured.digest!==stored.digest||kind==='cut'&&session.cuts.get(clientId)!==preview.controller)
        throw Error('操作预览已失效，请重新预览');
      if(!preview.canCommit&&!(kind==='participants'&&preview.choiceKeys&&input.resolutions!==undefined))
        throw Error('请先处理预览中的问题');
      if(confirmationKinds.has(kind)&&preview.requiresConfirmation?.length&&input.confirmManualLayout!==true)
        throw Error(kind==='layer-action'?'启用自动排布会删除作者坐标，请先确认。':'移动节点后，本图层将转为手动排布。请先确认。');
    }
    if(stored.revision!==input.expectedRevision)throw Error('操作预览已失效，请重新预览');
    const live=captured?.live.deref();
    const current=live?.current??await api.loadWorkspaceSession(session.manifest.projectId,stored);
    if(!live&&(current.revision!==input.expectedRevision||await digestWorkspaceSession(api,current)!==stored.digest))
      throw Error('操作预览已失效，请重新预览');
    let history;
    if(kind!=='cut'){
      let action=preview?.action;
      if(workspaceBoundModes.has(mode)&&workspaceDigest(current.workspace)!==input.expectedWorkspaceSha256)
        throw Error('操作预览已失效，请重新预览');
      if(kind==='participants'&&input.resolutions!==undefined){
        action=resolveParticipantReview(current,preview,input.resolutions);
      }else if(mode==='visibility'||mode==='direct-layer-edit'){
        const plan=await planLayerAction(session,clientId,current,input.intent);
        if(plan.requiresConfirmation.length)throw Error('请先确认图层操作。');
        action=plan.historyAction;
      }else if(mode==='direct-field'){
        const plan=await planFieldAction(session,clientId,api,current,input);
        preview={...plan,canCommit:true};
        action=plan.action;
      }else if(mode==='direct-source-creation'){
        const plan=planSourceSave(current.workspace,input.intent.value,`source:${input.requestId}`);
        action={kind:'edit',operations:plan.operations};
      }else if(mode==='direct-record-creation'){
        const plan=planRecordCreationAction(current,input.intent,kind=>kind==='type'?`record.default.${input.requestId}`:`${kind}:${input.requestId}`);
        const expected={record:plan.record,...(plan.layerId?{layerId:plan.layerId,displayId:plan.displayId}:{})};
        if(!sameValue(expected,input.expected))throw Error('节点创建结果已变化，请重新操作。');
        preview={...plan,canCommit:true};action=plan.action;
      }else if(mode==='direct-canvas-node'){
        const plan=await planCanvasNodeAction(current,input.intent,canvasNodeRequestIds(input.requestId));
        preview={...plan,canCommit:true};action=plan.action;
      }else if(mode==='direct-canvas-link'){
        const decoded=projectSession(current),view=decoded.views.find(item=>item.id===input.intent.viewId);
        if(!view)throw Error('当前视图已不存在');
        const planned=planDirectCanvasLink(decoded,view,input.intent,current.workspace.mailuoEditorPreferences,input.requestId);
        if(!planned)throw Error('关系需要选择或补全，请重新选择两端');
        const relation=planned.graphOperations.find(op=>op.type==='relation.upsert');
        if(!relation)throw Error('连线计划无效');
        const config=planNewLayerDisplay(decoded.snapshot,view,planned);
        action={kind:'edit',operations:[...planned.graphOperations,{type:'project.preference.canvas-link-type',typeId:relation.value.typeId},
          {type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:config}]}]};
      }else if(mode==='direct-position-offset'){
        const plan=await planPositionOffset(api,current,input.intent);
        if(!plan.directSafe||plan.unchanged||plan.requiresConfirmation.length)throw Error('移动需要预览或确认，请重新操作。');
        preview={...plan,canCommit:true};action=plan.action;
      }
      history=live?.prepared;
      if(!history||history.workspaceId!==current.workspaceId||history.baseRevision!==current.revision||
        history.requestId!==input.requestId||!sameValue(history.action,action))
        history=await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
    }
    return {current,history,preview};
  }

  async #commitPlanned(sessionId,clientId,input,kind,replyFormat,mode='preview'){
    // Direct entry points already own a validated, detached input. Capture
    // a preview once so the plan, receipt and any retry see the same values.
    if(mode==='preview')input={requestId:input.requestId,expectedRevision:input.expectedRevision,
      previewId:input.previewId,confirmManualLayout:input.confirmManualLayout===true,
      ...(kind==='participants'&&input.resolutions!==undefined?{resolutions:clone(input.resolutions)}:{}),
      ...(kind==='copy'?{request:clone(input.request)}:{intent:clone(input.intent)})};
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.readOnly)throw Error('项目包含尚未验证的资源，当前为只读');
      const receiptKind=plannedReceiptKinds[kind];if(!receiptKind)throw Error('不支持的计划操作');
      const externalAction=kind==='copy'?{kind:receiptKind,request:input.request}:
        {kind:receiptKind,intent:input.intent,...(workspaceBoundModes.has(mode)?{direct:true,expectedWorkspaceSha256:input.expectedWorkspaceSha256}:{}),
          ...(kind==='participants'&&input.resolutions!==undefined?{resolutions:input.resolutions}:{}),
          ...(mode==='direct-record-creation'?{expected:input.expected}:{}),
          ...(confirmationKinds.has(kind)?{confirmManualLayout:input.confirmManualLayout===true}:{})};
      const externalRequest={workspaceId:session.manifest.projectId,expectedRevision:input.expectedRevision,requestId:input.requestId,action:externalAction};
      requireJsonValue(externalRequest,'planned request');
      if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份或修订无效');
      const digest=hash(canonical(externalRequest));
      const {stored,current,history,preview}=await prepareCommit(session,externalRequest,async hint=>{
        const stored=hint??await session.store.inspectReceipt(input.requestId);
        if(stored.workspaceId!==session.manifest.projectId||stored.documentId!==session.documentId)throw Error('项目身份不一致');
        if(stored.external)return {stored};
        const plan=await this.#stagePlanned(session,api,clientId,input,kind,mode,stored);
        return {...plan,stored};
      });
      const prior=stored.external;
      if(prior){
        if(prior.digest!==digest)throw Error('history request ID was reused with different content');
        const priorPlan=session.previews.get(input.previewId),current=await this.snapshot(sessionId,clientId);
        if(kind==='field-intent'&&prior.committedRevision===current.revision){
          const group=priorPlan?.fieldGroup??(mode==='direct-field'?fieldFocus(clientId,input.intent):undefined);
          if(group){session.fieldGroups??=new Map();session.fieldGroups.set(group.key,group.targets);}
        }
        if(kind==='context'&&priorPlan?.pinKey&&prior.committedRevision===current.revision)
          session.pinBaselines.set(priorPlan.pinKey,inspectLiveContextPin(current.workspace,priorPlan.intent.context.pin));
        return {status:'committed',receipt:{requestId:input.requestId,committedRevision:prior.committedRevision,replayed:true},...current};
      }
      session.external={requestId:input.requestId,digest};let result;
      try{
        result=kind==='cut'?await preview.controller.commit({sessionKey:sessionId,session:current,preview:preview.preview,targetViewId:preview.intent.targetViewId}):
          await api.commitHistoryAction(current,history,stored);
      }catch(error){
        if(error instanceof HistoryReadBeforePublishError)throw error.cause;
        let proof;try{proof=await session.store.inspect();}catch{throw new ProjectOutcomeUnknown();}
        const committed=(proof.record.externalReceipts??[]).find(item=>item.requestId===input.requestId);
        if(!committed){
          if(error instanceof HistoryBaselineChanged)throw Error('操作预览已失效，请重新预览',{cause:error});
          throw error;
        }
        if(committed.digest!==digest)throw Error('history request ID was reused with different content');
        try{const snapshot=await this.snapshot(sessionId,clientId);
          session.fieldGroups?.clear();
          if(kind==='field-intent'&&preview.fieldGroup&&committed.committedRevision===snapshot.revision){session.fieldGroups??=new Map();session.fieldGroups.set(preview.fieldGroup.key,preview.fieldGroup.targets);}
          if(kind==='context'&&preview.pinKey&&committed.committedRevision===snapshot.revision)session.pinBaselines.set(preview.pinKey,inspectLiveContextPin(snapshot.workspace,preview.intent.context.pin));
          session.previews.clear();if(kind==='cut')session.cuts.delete(clientId);
          return {status:'committed',receipt:{requestId:input.requestId,committedRevision:committed.committedRevision,replayed:true},...snapshot};}
        catch{throw new ProjectOutcomeUnknown();}
      }finally{session.external=undefined;}
      if(kind==='context'&&preview.pinKey)session.pinBaselines.set(preview.pinKey,inspectLiveContextPin(result.session.workspace,preview.intent.context.pin));
      session.fieldGroups?.clear();
      if(kind==='field-intent'&&preview.fieldGroup){session.fieldGroups??=new Map();session.fieldGroups.set(preview.fieldGroup.key,preview.fieldGroup.targets);}
      session.previews.clear();if(kind==='cut')session.cuts.delete(clientId);
      return {status:'committed',receipt:result.receipt,projectId:result.session.workspaceId,name:session.manifest.name,revision:result.session.revision,
        ...authorityReply(current,result,replyFormat),...continuingGroup(api,result,history?.action),
        canUndo:result.session.canUndo,canRedo:result.session.canRedo,readOnly:false,capabilities:serviceCapabilities()};
    });
  }

  async commitDeletion(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'deletion',replyFormat);}

  async commitParticipants(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'participants',replyFormat);}

  async commitCanvasNode(sessionId,clientId,input,replyFormat){
    if(input?.direct===true)return this.#commitPlanned(sessionId,clientId,captureDirectCanvasNode(input),'canvas-node',replyFormat,'direct-canvas-node');
    return this.#commitPlanned(sessionId,clientId,input,'canvas-node',replyFormat);
  }
  async commitLayerAction(sessionId,clientId,input,replyFormat){
    if(input?.direct===true){
      const request=captureWorkspaceRequest(input);
      if(!isDirectLayerEdit(request.intent))throw Error('此图层操作需要预览。');
      return this.#commitPlanned(sessionId,clientId,request,'layer-action',replyFormat,'direct-layer-edit');
    }
    return this.#commitPlanned(sessionId,clientId,input,'layer-action',replyFormat);
  }
  async commitRecordCreation(sessionId,clientId,input,replyFormat){
    if(input?.direct===true)return this.#commitPlanned(sessionId,clientId,captureDirectRecordCreation(input),'record-creation',replyFormat,'direct-record-creation');
    return this.#commitPlanned(sessionId,clientId,input,'record-creation',replyFormat);
  }
  async commitRelationCreation(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'relation-creation',replyFormat);}
  async commitPositionOffset(sessionId,clientId,input,replyFormat){
    if(input?.direct===true)return this.#commitPlanned(sessionId,clientId,captureDirectPositionOffset(input),'position-offset',replyFormat,'direct-position-offset');
    return this.#commitPlanned(sessionId,clientId,input,'position-offset',replyFormat);
  }
  async commitDisplayMove(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'display-move',replyFormat);}
  async commitSchemaMigration(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'schema-migration',replyFormat);}

  async commitInstanceImport(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'instance-import',replyFormat);}

  async commitLiveStyle(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'live-style',replyFormat);}

  async commitContext(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'context',replyFormat);}
  async commitFieldIntent(sessionId,clientId,input,replyFormat){
    if(input?.direct===true){
      const captured=clone(input);
      if(Object.hasOwn(captured,'previewId'))throw Error('直接字段提交不能同时指定预览');
      return this.#commitPlanned(sessionId,clientId,captured,'field-intent',replyFormat,'direct-field');
    }
    if(typeof input?.previewId!=='string'||!input.previewId.trim())throw Error('操作预览已失效，请重新预览');
    return this.#commitPlanned(sessionId,clientId,input,'field-intent',replyFormat);
  }
  async commitSourceAuthoring(sessionId,clientId,input,replyFormat){
    if(input?.direct===true)
      return this.#commitPlanned(sessionId,clientId,captureDirectSourceCreation(input),'source-authoring',replyFormat,'direct-source-creation');
    return this.#commitPlanned(sessionId,clientId,input,'source-authoring',replyFormat);
  }

  async commitCanvasLink(sessionId,clientId,input,replyFormat){
    if(input?.direct===true)return this.#commitPlanned(sessionId,clientId,captureDirectCanvasLink(input),'canvas',replyFormat,'direct-canvas-link');
    return this.#commitPlanned(sessionId,clientId,input,'canvas',replyFormat);
  }
  async commitRelationReference(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'relation-reference',replyFormat);}
  async commitFusion(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'fusion',replyFormat);}

  async commitCopy(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'copy',replyFormat);}

  async markCut(sessionId, clientId, input) {
    const {session, api} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      if (session.readOnly) throw Error('项目包含尚未验证的资源，当前为只读');
      const current = await api.loadWorkspaceSession(session.manifest.projectId);
      if (current.revision !== input.expectedRevision) throw Error('工作区已变化，请重新选择');
      const controller = new CutPasteHistoryController(api);
      const selection = await controller.cut({sessionKey:sessionId,session:current,projectId:current.workspaceId,
        viewId:input.viewId,displayIds:input.displayIds});
      session.cuts.set(clientId, controller);
      return selection;
    });
  }

  async previewCut(sessionId, clientId, input) {
    const {session, api} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      const controller = session.cuts.get(clientId);
      if (!controller?.selection) throw Error('请先选择要剪切的显示');
      const current = await api.loadWorkspaceSession(session.manifest.projectId);
      if (current.revision !== input.expectedRevision) throw Error('工作区已变化，请重新预览');
      const intent = {selection:controller.selection,targets:clone(input.targets),
        ...(input.targetViewId===undefined?{}:{targetViewId:input.targetViewId}),
        ...(input.removeTransitions===undefined?{}:{removeTransitions:clone(input.removeTransitions)})};
      if(!Array.isArray(intent.targets)||intent.targets.some(target=>!target||typeof target.targetLayerId!=='string'))throw Error('目标位置无效');
      const decoded=projectSession(current);
      const targetViewId=intent.targetViewId??intent.selection.viewId,targetView=decoded.views.find(view=>view.id===targetViewId);
      const inspected=targetView&&inspectAuthoredDisplay(targetView);if(!targetView||inspected?.status!=='authored')throw Error('目标图层不可用');
      const targets=new Set(intent.targets.map(target=>target.targetLayerId));
      const {positions}=await readLayerGeometry(decoded,targetView,inspected.config,{positionsFor:targets});
      const required=[];let config=inspected.config;
      for(const layerId of targets){
        const layer=config.layers.find(item=>item.id===layerId);if(!layer)throw Error('目标图层已不存在');
        if(authoredLayerModeOf(config,layer.id)!=='auto')continue;
        const changed=intent.targets.some(target=>{
          if(target.targetLayerId!==layerId)return false;
          const node=config.nodeDisplays.find(item=>item.id===target.id),point=node&&positions.get(node.id);
          return intent.selection.viewId!==targetViewId||!node||node.layerId!==layerId||!point||point.x!==target.x||point.y!==target.y;
        });
        if(changed){required.push({id:layer.id,name:layer.name});config=planAuthoredLayerLayout(config,layerId,'manual',positions);}
      }
      const preludeOperations=required.length?[{type:'view.edit',viewId:targetView.id,operations:[{type:'view.setting',key:'authoredDisplay',value:config}]}]:[];
      const preview = await controller.preview({sessionKey:sessionId,session:current,requestId:input.requestId,
        targets:intent.targets,targetViewId:intent.targetViewId,removeTransitions:intent.removeTransitions,preludeOperations});
      const previewId = randomUUID();
      registerPreview(session,previewId,{kind:'cut',clientId,revision:current.revision,requestId:input.requestId,intent,preview,controller,canCommit:preview.canCommit,requiresConfirmation:required});
      const {token,command,...summary} = preview;
      return {previewId,revision:current.revision,intent:clone(intent),...clone(summary),requiresConfirmation:required};
    });
  }

  async cancelCut(sessionId, clientId, previewOnly=false) {
    const {session} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      const controller=session.cuts.get(clientId);
      if(controller){if(previewOnly)controller.cancelPaste();else{controller.cancel();session.cuts.delete(clientId);}}
      for(const [id,item] of session.previews)if(item.kind==='cut'&&item.clientId===clientId)session.previews.delete(id);
      return {cancelled:true};
    });
  }

  async commitCut(sessionId,clientId,input,replyFormat){return this.#commitPlanned(sessionId,clientId,input,'cut',replyFormat);}

  async export(sessionId, clientId, expectedRevision) {
    const {session, api} = await this.#readClient(sessionId, clientId);
    return this.#enqueue(session, async () => {
      const current = await api.loadWorkspaceSession(session.manifest.projectId);
      if (current.revision !== expectedRevision) throw Error('工作区已变化，请重新保存');
      const project=await session.loadProject();
      if (session.readOnly) return {revision:current.revision, bytes:Uint8Array.from(project.originalBytes)};
      const document = await replaceEditedProjectWorkspace(project,current.workspace);
      document.manifest.name=session.manifest.name;
      return {revision:current.revision, bytes:await encodeProject(document)};
    });
  }
}
