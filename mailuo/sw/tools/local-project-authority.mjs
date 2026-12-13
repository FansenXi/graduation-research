import {randomUUID, createHash} from 'node:crypto';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {createEmptyProject,decodeProject,encodeProject,projectOpeningView,replaceEditedProjectWorkspace,replaceProjectWorkspace,convertWorkspaceToCurrentProject} from '../dist/project-files/src/project-codec.js';
import {createWorkspaceHistoryApi,digestHistoryRequest} from '../dist/workspace-commands/src/workspace-history.js';
import {sameValue} from '../dist/workspace-commands/src/value-equality.js';
import {planWorkspaceSelectionCopy} from '../dist/workspace-commands/src/copy-citation-transaction.js';
import {requireJsonValue} from '../dist/workspace-commands/src/versioned-batch.js';
import {CutPasteHistoryController} from '../dist/workspace-commands/src/cut-paste-history.js';
import {decodeWorkspaceV3} from '../dist/package-io/src/index.js';
import {inspectAuthoredDisplay,inspectAuthoredStyles,inspectAuthoredLayerSpaces,createAuthoredLayerWithDepth,createInitialAuthoredLayer,ensureAuthoredLayerSpaces,planAuthoredLayerRemoval,planNodeDisplayOffset,previewNodeDisplayMove,setAuthoredLayerSpace,ViewEditor} from '../dist/view-engine/src/index.js';
import {synchronizeSemanticDisplay} from '../dist/view-engine/src/semantic-display.js';
import {relationEndpointUniquenessKey} from '../dist/core-model/src/relation-semantics.js';
import {IncrementalLayout} from '../dist/layout-engine/src/index.js';
import {prepareVersionedWorkspaceBatch} from '../dist/workspace-commands/src/versioned-batch.js';
import {previewNodeDeletionBatchV3,previewNodeDeletionV3,planRelationParticipantEdit,planInstanceImport,defaultNodeOperations,defaultRelationOperations} from '../dist/workspace-commands/src/index.js';
import {workspaceStartingViews} from '../dist/workspace-commands/src/structural-view-plan.js';
import {planLiveStyle} from '../dist/workspace-commands/src/live-style-intent.js';
import {planContextIntent} from '../dist/workspace-commands/src/context-intent-plan.js';
import {planSchemaStyleCleanup,schemaStyleImpact} from '../dist/workspace-commands/src/schema-style-impact.js';
import {inspectLiveContextPin} from '../dist/workspace-commands/src/live-context-pin.js';
import {previewNodeDisplayDeletion} from '../dist/workspace-commands/src/node-display-deletion.js';
import {previewRelationDeletion} from '../dist/workspace-commands/src/relation-deletion.js';
import {canCompleteCanvasLink,planCanvasLink} from '../dist/workspace-commands/src/canvas-link.js';
import {stageLayerAuthoring} from '../dist/workspace-commands/src/layer-authoring.js';
import {planCanvasNodeCreation} from '../dist/workspace-commands/src/canvas-node-create.js';
import {previewRecordFusion,publicRecordFusionPreview} from '../dist/workspace-commands/src/record-fusion.js';
import {prepareAuthoredStyles,resolvePresentation,resolveRecordLabel} from '../dist/presentation-engine/src/index.js';
import {createNodeWorkspaceHistoryStore} from './workspace-history-node-store.mjs';
import {createProjectCheckpoints} from './project-checkpoints.mjs';
import {planFieldIntent,planSourceSave} from './field-intent-plan.mjs';
import {planFieldLiterature,planSourceImport} from '../dist/workspace-commands/src/source-authoring.js';
import {plannedReceiptKinds} from './project-operation-routes.mjs';
import {assignNewManualLayerPositions,authoredLayerModeOf,planAuthoredLayerLayout} from '../dist/view-engine/src/authored-layer-layout.js';
import {prepareAuthoredSpatial,deriveAuthoredLayerPlan,parseSpatialConfig} from '../dist/spatial-engine/src/index.js';

const encoder = new TextEncoder();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const clone = value => structuredClone(value);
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
const utcTime=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
function sessionMetadata(metadata,bytes){
  if(!metadata||![1,2].includes(metadata.version)||metadata.sha256!==hash(bytes))throw Error('项目来源校验失败');
  if(metadata.version===1)return {createdAt:null,source:{kind:'unknown'}};
  const source=metadata.source;
  if(!utcTime(metadata.createdAt)||!source||!['new','file','checkpoint','unknown'].includes(source.kind)||
    source.kind==='checkpoint'&&(!uuid.test(source.parentSessionId)||typeof source.checkpointId!=='string'||!source.checkpointId||!Number.isSafeInteger(source.sourceRevision)||source.sourceRevision<0))
    throw Error('项目会话元数据无效');
  return {createdAt:metadata.createdAt,source:clone(source)};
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
      if(edit?.type==='view.setting'&&edit.key==='authoredDisplay')throw Error('请使用图层操作预览及确认入口');
    }
  }
}
function clearCancelledPinFocus(session,clientId,action){
  if(action.kind!=='edit'||!action.cancelGroup||!session.pinBaselines)return;
  for(const key of session.pinBaselines.keys()){
    const [owner,group]=JSON.parse(key);
    if(owner===clientId&&group===action.groupId)session.pinBaselines.delete(key);
  }
}
export class ProjectOutcomeUnknown extends Error {
  constructor() { super('操作结果尚未确认，请恢复连接后核对原请求'); this.name='ProjectOutcomeUnknown'; }
}

/** The store owns the document and history; a client owns only its focus groups. */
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

  async open(bytes) {return this.#open(bytes,{kind:'file'});}

  async #open(bytes,source) {
    const input = Uint8Array.from(bytes);
    const project = await decodeProject(input);
    if (project.workspace.formatVersion !== '0.5.3') throw Error('需要当前格式的项目');
    const sessionId = randomUUID();
    const directory = join(this.#root, sessionId);
    await mkdir(this.#root, {recursive:true});
    await mkdir(directory);
    await writeFile(join(directory, 'source.mlproj'), input, {flag:'wx'});
    const metadata = {version:2, projectId:project.manifest.projectId, sha256:hash(input),createdAt:new Date().toISOString(),source};
    await writeFile(join(directory, 'session.json'), JSON.stringify(metadata), {flag:'wx'});
    const store = createNodeWorkspaceHistoryStore(join(directory, 'history'));
    const api = createWorkspaceHistoryApi(store);
    await api.startWorkspaceSession(metadata.projectId, project.workspace);
    this.#sessions.set(sessionId, {project,store,metadata,currentRevision:0,clients:new Map(),cuts:new Map(),unchanged:new Map(),previews:new Map(),queue:Promise.resolve()});
    return this.connect(sessionId);
  }

  async #session(sessionId) {
    if (typeof sessionId !== 'string' || !uuid.test(sessionId)) throw Error('项目会话不存在');
    const cached = this.#sessions.get(sessionId);
    if (cached) return cached;
    const directory = join(this.#root, sessionId);
    const [bytes, metadataText] = await Promise.all([
      readFile(join(directory, 'source.mlproj')), readFile(join(directory, 'session.json'), 'utf8'),
    ]);
    const metadata = JSON.parse(metadataText);
    const sessionInfo=sessionMetadata(metadata,bytes);
    const project = await decodeProject(bytes);
    if (metadata.projectId !== project.manifest.projectId || project.workspace.formatVersion !== '0.5.3')
      throw Error('项目身份不一致');
    const store = createNodeWorkspaceHistoryStore(join(directory, 'history'));
    const current=await createWorkspaceHistoryApi(store).loadWorkspaceSession(metadata.projectId);
    const session = {project,store,metadata:sessionInfo,currentRevision:current.revision,clients:new Map(),cuts:new Map(),unchanged:new Map(),previews:new Map(),queue:Promise.resolve()};
    // Concurrent resumes must share one queue and client registry.
    if (this.#sessions.has(sessionId)) return this.#sessions.get(sessionId);
    this.#sessions.set(sessionId, session);
    return session;
  }

  async connect(sessionId) {
    const session = await this.#session(sessionId);
    const clientId = randomUUID();
    const api = createWorkspaceHistoryApi({...session.store,
      compareAndSwap:async input=>{
        const result=await session.store.compareAndSwap(session.external ? {...input, external:session.external} : input);
        if(result.status==='committed')session.currentRevision=Math.max(session.currentRevision,result.committedRevision);
        return result;
      }});
    session.clients.set(clientId, api);
    return {sessionId,clientId,name:session.project.manifest.name,...await this.snapshot(sessionId, clientId)};
  }

  async list(){
    let entries;try{entries=await readdir(this.#root,{withFileTypes:true});}catch(error){if(error?.code==='ENOENT')return [];throw error;}
    const result=[];
    for(const entry of entries){
      if(!entry.isDirectory()||!uuid.test(entry.name))continue;
      try{const session=await this.#session(entry.name),current=await session.store.inspect();
        result.push({sessionId:entry.name,projectId:session.project.manifest.projectId,name:session.project.manifest.name,
          revision:current.inspection.revision,canUndo:current.inspection.canUndo,canRedo:current.inspection.canRedo,
          createdAt:session.metadata.createdAt??null,source:session.metadata.source??{kind:'unknown'},
          checkpoints:current.record.checkpoints.map(({id,name,revision,createdAt})=>({id,name,revision,createdAt:current.record.version===1?null:createdAt??null}))});}
      catch{result.push({sessionId:entry.name,error:'项目会话暂时无法读取，原数据仍保留'});}
    }
    return result;
  }

  async #client(sessionId, clientId) {
    const session = await this.#session(sessionId);
    const api = session.clients.get(clientId);
    if (!api) throw Error('项目客户端不存在，请重新连接');
    return {session, api};
  }

  async snapshot(sessionId, clientId) {
    const {session, api} = await this.#client(sessionId, clientId);
    const current = await api.loadWorkspaceSession(session.project.manifest.projectId);
    session.currentRevision=Math.max(session.currentRevision,current.revision);
    const opening=session.project.manifest.defaultViewId&&projectOpeningView(session.project,current.workspace);
    return {projectId:current.workspaceId,name:session.project.manifest.name, revision:current.revision, workspace:clone(current.workspace),
      ...(opening?{defaultViewId:opening}:{}),
      canUndo:current.canUndo, canRedo:current.canRedo, readOnly:session.project.unverifiedResources.length > 0};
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
    return this.#enqueue(session,()=>createProjectCheckpoints(session).create(input));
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
    const next = session.queue.then(work);
    session.queue = next.catch(() => {});
    return next;
  }

  async preview(sessionId, clientId, input) {
    const {session, api} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      requireAction(input.action);
      const current = await api.loadWorkspaceSession(session.project.manifest.projectId);
      if (current.revision !== input.expectedRevision) throw Error('工作区已变化，请重新预览');
      const request = {workspaceId:current.workspaceId, expectedRevision:input.expectedRevision,
        requestId:input.requestId, action:clone(input.action)};
      const prepared = await api.prepareHistoryAction(current, request);
      return {revision:current.revision, changes:clone(prepared.changes)};
    });
  }

  async commit(sessionId, clientId, input) {
    const {session, api} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      requireAction(input.action);
      if (session.project.unverifiedResources.length) throw Error('项目包含尚未验证的资源，当前为只读');
      const current = await api.loadWorkspaceSession(session.project.manifest.projectId);
      const request = {workspaceId:current.workspaceId, expectedRevision:input.expectedRevision,
        requestId:input.requestId, action:clone(input.action)};
      const digest = await digestHistoryRequest(request);
      const unchanged = session.unchanged.get(request.requestId);
      if (unchanged) {
        if (unchanged.digest !== digest) throw Error('history request ID was reused with different content');
        return {status:'unchanged', evaluatedRevision:unchanged.revision, ...await this.snapshot(sessionId, clientId)};
      }
      let prepared;
      try { prepared = await api.prepareHistoryAction(current, request); }
      catch (error) {
        if (error instanceof Error && error.message === 'history action made no change' && current.revision === input.expectedRevision) {
          session.unchanged.set(request.requestId, {digest, revision:current.revision});
          return {status:'unchanged', evaluatedRevision:current.revision, ...await this.snapshot(sessionId, clientId)};
        }
        throw error;
      }
      // The existing upsert engine advances a record revision even when its
      // complete value is unchanged. Validate the request first, then avoid a
      // publication only when the current store still matches that baseline.
      const action = request.action;
      const operation = action?.kind === 'edit' && !action.cancelGroup && action.operations?.length === 1 ? action.operations[0] : undefined;
      if (operation?.type === 'record.upsert' && operation.value && typeof operation.value.id === 'string') {
        const existing = current.workspace.records?.find(record => record.id === operation.value.id);
        const authority = await session.store.inspect();
        const recorded = authority.inspection.receipts.some(receipt => receipt.requestId === request.requestId);
        if (!recorded && authority.inspection.revision === current.revision && sameValue(authority.inspection.workspace, current.workspace) &&
            existing && sameValue(existing, operation.value)) {
          session.unchanged.set(request.requestId, {digest, revision:current.revision});
          return {status:'unchanged', evaluatedRevision:current.revision, ...await this.snapshot(sessionId, clientId)};
        }
      }
      let result;
      try { result = await api.commitHistoryAction(current, prepared); }
      catch (error) {
        let proof;
        try { proof = await session.store.inspect(); } catch { throw new ProjectOutcomeUnknown(); }
        const receipt = proof.inspection.receipts.find(item=>item.requestId===request.requestId);
        if (!receipt) throw error;
        if (proof.inspection.untrustedRequestIds.includes(request.requestId)) throw new ProjectOutcomeUnknown();
        if (receipt.requestDigest !== digest) throw Error('history request ID was reused with different content');
        try {
          clearCancelledPinFocus(session,clientId,request.action);if(receipt.committedRevision===proof.inspection.revision)session.fieldGroups?.clear();
          session.previews.clear();return {status:'committed',receipt:{requestId:request.requestId,committedRevision:receipt.committedRevision,replayed:true},
            ...await this.snapshot(sessionId, clientId)};
        } catch { throw new ProjectOutcomeUnknown(); }
      }
      clearCancelledPinFocus(session,clientId,request.action);if(!result.receipt.replayed)session.fieldGroups?.clear();
      session.previews.clear();return {status:'committed', receipt:result.receipt,projectId:result.session.workspaceId,name:session.project.manifest.name,
        revision:result.session.revision, workspace:clone(result.session.workspace),
        canUndo:result.session.canUndo, canRedo:result.session.canRedo, readOnly:false};
    });
  }

  async previewCopy(sessionId, clientId, input) {
    const {session, api} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      if (session.project.unverifiedResources.length) throw Error('项目包含尚未验证的资源，当前为只读');
      const current = await api.loadWorkspaceSession(session.project.manifest.projectId);
      if (current.revision !== input.expectedRevision) throw Error('工作区已变化，请重新预览');
      if (typeof input.requestId !== 'string' || !input.requestId.trim()) throw Error('请求身份无效');
      const request = clone(input.request);
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace)),view=decoded.views.find(item=>item.id===request.viewId);
      const inspected=view&&inspectAuthoredDisplay(view);
      if(!inspected||inspected.status!=='authored')throw Error('当前图层不可用');
      let config=inspected.config;
      const targets=request.targets.map(target=>{
        if(!target.newLayer||Object.hasOwn(target.newLayer,'mailuoLayerDepth'))return target;
        config=createAuthoredLayerWithDepth(config,target.newLayer);
        return {...target,newLayer:config.layers.find(layer=>layer.id===target.newLayer.id)};
      });
      const plan = await planWorkspaceSelectionCopy(current.workspace, {...request,targets}, kind=>`${kind}:${randomUUID()}`);
      if (plan.canCommit) await api.prepareHistoryAction(current, {workspaceId:current.workspaceId,
        expectedRevision:current.revision,requestId:input.requestId,action:{kind:'copy-selection',plan}});
      const previewId = randomUUID();
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='copy')session.previews.delete(id);
      session.previews.set(previewId, {kind:'copy',clientId,revision:current.revision,requestId:input.requestId,request,plan,canCommit:plan.canCommit});
      const {baseline,allocations,request:ignored,...summary} = plan;
      return {previewId,revision:current.revision,...clone(summary)};
    });
  }

  async previewDeletion(sessionId, clientId, input) {
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      let plan,operations,summary;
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
        plan=await previewRelationDeletion(current.workspace,input.intent);
        const {baseline,candidate,changes,operation,...rest}=plan;
        operations=[{...operation,expectedPreviewSha256:plan.previewSha256}];summary=rest;
      }else throw Error('不支持的删除预览');
      const canCommit=summary.canCommit!==false;
      const action={kind:'edit',operations};
      if(canCommit)await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID(),intent={kind:input.kind,request:clone(input.intent)};
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='deletion')session.previews.delete(id);
      session.previews.set(previewId,{kind:'deletion',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit});
      return {previewId,revision:current.revision,intent,...clone(summary)};
    });
  }

  async previewParticipants(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      requireJsonValue(input.intent,'participant intent');
      const {draft,choices={}}=input.intent??{};
      const previous=current.workspace.relations.find(item=>item.id===draft?.id);
      if(!previous||(previous.revision??0)!==(draft.revision??0))throw Error('关系已变化，请保留输入并重新选择');
      const plan=planRelationParticipantEdit(current.workspace,draft,choices);
      const action={kind:'edit',operations:plan.operations};
      if(plan.ready)await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID(),intent=clone(input.intent);
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='participants')session.previews.delete(id);
      session.previews.set(previewId,{kind:'participants',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:plan.ready});
      return {previewId,revision:current.revision,intent,impacts:clone(plan.impacts),ready:plan.ready};
    });
  }

  async previewContext(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('专题请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'context intent');
      if(!intent||!['save','restore','pin','layout'].includes(intent.kind))throw Error('专题操作无效');
      if(intent.kind==='layout'&&input.groupId!==undefined)throw Error('专题布局不能合并输入焦点');
      let focusWorkspace;
      if(input.groupId&&intent.kind==='save'){
        if(typeof input.groupId!=='string')throw Error('专题焦点身份无效');
        try{
          await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:randomUUID(),action:{kind:'edit',groupId:input.groupId,cancelGroup:true,operations:[]}});
          focusWorkspace=JSON.parse(api.serializeWorkspaceSession(current)).state.past.at(-1)?.before;
        }catch(error){if(error?.message!=='history group is no longer current')throw error;}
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
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID(),boundIntent={context:intent,...(input.groupId?{groupId:input.groupId}:{}),...(intent.kind==='pin'?{before:clone(input.before)}:{})};
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='context')session.previews.delete(id);
      session.previews.set(previewId,{kind:'context',clientId,revision:current.revision,requestId:input.requestId,intent:boundIntent,action,canCommit:true,pinKey});
      return {unchanged:false,previewId,revision:current.revision,intent:boundIntent,summary};
    });
  }

  async previewLiveStyle(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览');
      if(typeof input.requestId!=='string'||!input.requestId.trim()||typeof input.groupId!=='string'||!input.groupId.trim())throw Error('样式输入身份无效');
      const intent={style:clone(input.intent),groupId:input.groupId};requireJsonValue(intent,'style intent');
      const plan=planLiveStyle(current.workspace,intent.style);
      if(plan.unchanged)return {unchanged:true,revision:current.revision};
      const action={kind:'edit',groupId:intent.groupId,operations:plan.operations};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='live-style')session.previews.delete(id);
      session.previews.set(previewId,{kind:'live-style',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {unchanged:false,previewId,revision:current.revision,intent};
    });
  }

  async previewInstanceImport(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'instance import intent');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace)),plan=planInstanceImport(decoded.editor,intent.content);
      const action={kind:'edit',operations:plan.operations};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='instance-import')session.previews.delete(id);
      session.previews.set(previewId,{kind:'instance-import',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent,counts:clone(plan.counts)};
    });
  }

  async previewFieldIntent(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作。');
      const intent=clone(input.intent);requireJsonValue(intent,'field intent');
      if(typeof input.requestId!=='string'||!input.requestId.trim()||typeof intent.groupId!=='string'||!intent.groupId.trim())throw Error('字段请求身份无效');
      let basis=current.workspace;
      const targets=JSON.stringify((intent.edits??[]).map(item=>[item.kind,item.id,item.field]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
      const key=JSON.stringify([clientId,intent.groupId]);
      try{
        await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:randomUUID(),action:{kind:'edit',groupId:intent.groupId,cancelGroup:true,operations:[]}});
        if(session.fieldGroups?.get(key)!==targets)throw Error('字段焦点目标已变化，请重新输入。');
        basis=JSON.parse(api.serializeWorkspaceSession(current)).state.past.at(-1).before;
      }catch(error){if(error?.message!=='history group is no longer current')throw error;}
      const action={kind:'edit',groupId:intent.groupId,operations:planFieldIntent(basis,intent)};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();session.previews.set(previewId,{kind:'field-intent',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true,fieldGroup:{key,targets}});
      return {previewId,revision:current.revision,intent};
    });
  }

  async previewSourceAuthoring(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作。');
      const intent=clone(input.intent);requireJsonValue(intent,'source authoring intent');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const plan=intent?.kind==='field-literature'?planFieldLiterature(current.workspace,intent.value,intent.value?.action?.kind==='create'?`source:${randomUUID()}`:undefined):
        intent?.kind==='source-import'?planSourceImport(current.workspace,intent.value):
        intent?.kind==='source-save'?planSourceSave(current.workspace,intent.value,`source:${randomUUID()}`):undefined;
      if(!plan)throw Error('来源操作无效');
      const action={kind:'edit',operations:plan.operations};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();session.previews.set(previewId,{kind:'source-authoring',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent,summary:clone(plan.summary)};
    });
  }

  async previewPositionOffset(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新移动。');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'position offset');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace)),view=workspaceStartingViews(decoded.views).find(item=>item.id===intent.viewId);
      const inspection=view&&inspectAuthoredDisplay(view);
      if(!view||inspection?.status!=='authored'||!Array.isArray(intent.items)||!intent.items.length)throw Error('节点显示不可用');
      const prepared=await prepareAuthoredSpatial({view,snapshot:decoded.editor.snapshot,schema:decoded.editor.schema.toJSON()});
      if(prepared.status!=='authored')throw Error('图层排布不可用');
      const positions=new Map(),groups=new Map();
      for(const item of intent.items){
        const id=item?.nodeDisplayId??item?.node?.id,node=inspection.config.nodeDisplays.find(entry=>entry.id===id);
        if(!node||item.node&&!sameValue(node,item.node))throw Error('选中节点的位置已变化，请重新输入');
        const point=item.position??prepared.layout.nodePositions.get(node.id);if(!point)throw Error('节点的当前排布不可用');
        positions.set(node.id,point);const ids=groups.get(node.layerId)??[];ids.push(node.id);groups.set(node.layerId,ids);
      }
      if(!intent.delta||!Number.isFinite(intent.delta.x)||!Number.isFinite(intent.delta.y))throw Error('位移无效');
      if(intent.delta.x===0&&intent.delta.y===0)return {revision:current.revision,intent,positions:[],unchanged:true,requiresConfirmation:[]};
      let next=lockMissingLayerSpaces(inspection.config,prepared);const requiresConfirmation=[];
      for(const [layerId,ids] of groups){
        const layer=next.layers.find(item=>item.id===layerId);
        if(!layer)throw Error('图层已不存在');
        if(authoredLayerModeOf(next,layer.id)==='auto'){
          for(const id of ids)if(!sameValue(positions.get(id),prepared.layout.nodePositions.get(id)))throw Error('节点的当前排布已变化，请重新移动');
          requiresConfirmation.push({id:layer.id,name:layer.name});
          next=planAuthoredLayerLayout(next,layerId,'manual',prepared.layout.nodePositions);
        }
      }
      const targetPositions=[];
      for(const [layerId,ids] of groups){
        const op=planNodeDisplayOffset(view,ids,positions,intent.delta);
        const changed=new Map(op.items.map(item=>[item.id,item.position]));
        next={...next,nodeDisplays:next.nodeDisplays.map(node=>changed.has(node.id)?{...node,fixed:true,position:{...node.position,...changed.get(node.id)}}:node)};
        targetPositions.push(...op.items);
      }
      const action={kind:'edit',...(intent.groupId?{groupId:intent.groupId}:{}),operations:[{type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:next}]}]};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();session.previews.set(previewId,{kind:'position-offset',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true,requiresConfirmation});
      return {previewId,revision:current.revision,intent,positions:targetPositions,requiresConfirmation};
    });
  }

  async previewDisplayMove(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览移动');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'display move');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace)),view=workspaceStartingViews(decoded.views).find(item=>item.id===intent.viewId);
      if(!view||!intent.operation||intent.operation.type!=='node-display.move')throw Error('移动输入无效');
      const inspected=inspectAuthoredDisplay(view);if(inspected.status!=='authored')throw Error('图层不可用');
      const op=intent.operation,move=previewNodeDisplayMove(view,decoded.editor.snapshot,op);
      const layer=inspected.config.layers.find(item=>item.id===op.targetLayerId);if(!layer)throw Error('目标图层不存在');
      const prepared=await prepareAuthoredSpatial({view,snapshot:decoded.editor.snapshot,schema:decoded.editor.schema.toJSON()});
      if(prepared.status!=='authored')throw Error('图层排布不可用');
      const source=inspected.config.nodeDisplays.find(item=>item.id===op.id),point=source&&prepared.layout.nodePositions.get(source.id);
      if(move.canCommit&&source?.layerId===op.targetLayerId&&point&&point.x===op.x&&point.y===op.y)
        return {revision:current.revision,intent,move,requiresConfirmation:[],unchanged:true};
      const required=authoredLayerModeOf(inspected.config,layer.id)==='auto'?[{id:layer.id,name:layer.name}]:[];
      const edits=[];
      const spaced=lockMissingLayerSpaces(inspected.config,prepared,op.targetLayerId);
      const setting=required.length?planAuthoredLayerLayout(spaced,layer.id,'manual',prepared.layout.nodePositions):spaced;
      if(required.length||!sameValue(setting,inspected.config))
        edits.push({type:'view.setting',key:'authoredDisplay',value:setting});
      edits.push(op);
      const action={kind:'edit',operations:[{type:'view.edit',viewId:view.id,operations:edits}]};
      if(move.canCommit)await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();session.previews.set(previewId,{kind:'display-move',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:move.canCommit,requiresConfirmation:required});
      return {previewId,revision:current.revision,intent,move,requiresConfirmation:required};
    });
  }

  async previewRelationCreation(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作。');
      const intent=clone(input.intent);requireJsonValue(intent,'relation creation');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace));
      const view=workspaceStartingViews(decoded.views).find(item=>item.id===intent.viewId),draft=intent.draft;
      if(!view||!draft||typeof draft.id!=='string'||!draft.roles)throw Error('关系输入无效');
      const typeId=intent.defaultType?`relation.default.${randomUUID()}`:draft.typeId;
      const graphOperations=intent.defaultType?defaultRelationOperations(decoded.editor,{relationId:draft.id,typeId,sourceId:draft.roles.source?.[0],targetId:draft.roles.target?.[0]}):[{type:'relation.upsert',value:draft}];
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
        const staged=stageLayerAuthoring(decoded.editor,new ViewEditor(view),{graphOperations,display:{kind:'relation',id:`relation-display:${randomUUID()}`,relationId:relation.id,layerId,branches}});
        const result=inspectAuthoredDisplay(staged.viewEditor.view);if(result.status!=='authored')throw Error('关系显示不可用');
        if(canvas)operations.push({type:'project.preference.canvas-link-type',typeId:relation.typeId});
        operations.push({type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:result.config}]});
      }
      const action={kind:'edit',operations};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();session.previews.set(previewId,{kind:'relation-creation',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent,typeId,relation};
    });
  }

  async relationCandidates(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新选择。');
      if(!Array.isArray(input.participants)||input.participants.some(id=>typeof id!=='string'))throw Error('参与者无效');
      const wanted=[...input.participants].sort();
      if(input.canvas&&(wanted.length!==2||wanted[0]===wanted[1]))return [];
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace));
      return [...decoded.editor.snapshot.relations.values()].filter(relation=>{
        const entries=Object.values(relation.roles).flat();
        return sameValue((input.canvas?[...new Set(entries)]:entries).sort(),wanted);
      });
    });
  }

  async previewRecordCreation(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作。');
      const intent=clone(input.intent);requireJsonValue(intent,'record creation');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace)),view=workspaceStartingViews(decoded.views).find(item=>item.id===intent.viewId);
      if(!view||typeof intent.recordId!=='string'||!intent.recordId.trim()||!intent.fields||typeof intent.fields!=='object'||Array.isArray(intent.fields))throw Error('节点创建输入无效');
      const graph=decoded.editor.snapshot,existing=intent.typeId?decoded.editor.schema.getRecordType(intent.typeId):undefined;
      if(intent.typeId&&!existing)throw Error('所选类型已不存在，请重新选择。');
      const typeId=existing?.id??`record.default.${randomUUID()}`;
      const graphOperations=existing?[{type:'record.upsert',value:{id:intent.recordId,typeId,schemaVersion:existing.version,fields:intent.fields}}]:
        defaultNodeOperations(decoded.editor,{recordId:intent.recordId,typeId,name:typeof intent.name==='string'?intent.name:''});
      const inspected=inspectAuthoredDisplay(view);
      if(inspected.status==='occupied')throw Error('图层字段包含无法识别的数据。');
      const initialize=inspected.status==='absent'&&graph.records.size===0&&graph.relations.size===0;
      const initialConfig=initialize?createInitialAuthoredLayer(view,graph,{nodes:[],edges:[]},kind=>`${kind}:${randomUUID()}`):undefined;
      let operations=[...graphOperations],layerId;
      if(inspected.status==='authored'||initialConfig){
        layerId=initialConfig?.layers[0]?.id??intent.layerId;
        if(!layerId)throw Error('请先创建一个图层。');
        const staged=stageLayerAuthoring(decoded.editor,new ViewEditor(view),{graphOperations,initialConfig,
          display:{kind:'node',id:`node-display:${randomUUID()}`,recordId:intent.recordId,layerId}});
        const result=inspectAuthoredDisplay(staged.viewEditor.view);if(result.status!=='authored')throw Error('图层显示不可用');
        const oldIds=new Set(inspected.status==='authored'?inspected.config.layers.map(layer=>layer.id):[]);
        let working={...result.config,layers:result.config.layers.filter(layer=>oldIds.has(layer.id))};
        for(const layer of result.config.layers)if(!oldIds.has(layer.id))working=Object.hasOwn(layer,'mailuoLayerDepth')?{...working,layers:[...working.layers,layer]}:createAuthoredLayerWithDepth(working,layer);
        const byId=new Map(working.layers.map(layer=>[layer.id,layer]));
        const rawConfig={...result.config,layers:result.config.layers.map(layer=>byId.get(layer.id))};
        const baseline=inspected.status==='authored'?inspected.config:initialConfig??rawConfig;
        const config=assignNewManualLayerPositions(baseline,rawConfig);
        operations.push({type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:config}]});
      }else if(view.semanticProjection!==undefined&&decoded.views.length){
        const projection={nodes:[{renderId:`record:${intent.recordId}`,entityId:intent.recordId,kind:'record'}],edges:[]};
        const updated=new IncrementalLayout().compute(projection,view,{anchorId:intent.anchorId});
        operations.push({type:'view.edit',viewId:view.id,operations:[{type:'position.set',id:intent.recordId,...updated.positions[intent.recordId]}]});
      }
      const action={kind:'edit',operations};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();session.previews.set(previewId,{kind:'record-creation',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent,typeId,...(layerId?{layerId}:{}),record:graphOperations.find(op=>op.type==='record.upsert').value};
    });
  }

  async schemaImpact(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新检查影响。');
      if(typeof input.typeId!=='string'||!Array.isArray(input.removed)||input.removed.some(item=>typeof item!=='string'))throw Error('类型影响请求无效');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace));
      if(!decoded.editor.schema.getRecordType(input.typeId))throw Error('该类型已不存在');
      return schemaStyleImpact(decoded.views,decoded.editor.snapshot.records,input.typeId,input.removed);
    });
  }

  async previewSchemaMigration(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新检查影响。');
      const intent=clone(input.intent);requireJsonValue(intent,'schema migration');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace));
      if(intent.mode==='remove'){
        if(Object.keys(intent).some(key=>!['mode','target','id','expectedVersion'].includes(key)))throw Error('类型删除请求无效。');
        const {target,id,expectedVersion}=intent;
        const clear=target==='relation'&&current.workspace.mailuoEditorPreferences?.defaultCanvasRelationTypeId===id;
        const action={kind:'edit',operations:[{type:'schema.type.remove',target,id,expectedVersion,...(clear?{clearCanvasDefault:true}:{})}]};
        const {typeRemovalPreview:removal}=await prepareVersionedWorkspaceBatch(current.workspace,action.operations,{preview:true});
        const previewId=randomUUID();
        if(removal.canCommit)session.previews.set(previewId,{kind:'schema-migration',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
        return {previewId,revision:current.revision,intent,removal};
      }
      if(intent.mode==='publish'){
        if(!['record','relation'].includes(intent.target)||!intent.value||typeof intent.value!=='object'||Array.isArray(intent.value))throw Error('类型输入无效');
        const id=intent.value.id??`${intent.target}.${randomUUID()}`,value={...intent.value,id};
        if(typeof id!=='string'||!id.trim()||(intent.target==='record'?decoded.editor.schema.getRecordType(id):decoded.editor.schema.getRelationType(id)))throw Error('类型身份无效或已存在');
        const action={kind:'edit',operations:[{type:intent.target==='record'?'schema.publish':'schema.relation.publish',value}]};
        await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
        const previewId=randomUUID();session.previews.set(previewId,{kind:'schema-migration',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
        return {previewId,revision:current.revision,intent,typeId:id};
      }
      const existing=decoded.editor.schema.getRecordType(intent.next?.id);
      if(!existing||intent.next.version!==existing.version+1||!Array.isArray(intent.drop))throw Error('类型已变化，请重新选择。');
      const impact=intent.drop.length?schemaStyleImpact(decoded.views,decoded.editor.snapshot.records,existing.id,intent.drop):{impacts:[],uninspectable:[]};
      if(impact.uninspectable.length)throw Error('部分视图的样式无法检查');
      const cleanup=intent.drop.length?planSchemaStyleCleanup(decoded.views,decoded.editor.snapshot.records,decoded.editor.schema.listRecordTypes(),existing.id,intent.drop):[];
      const operations=[{type:'schema.migrate',value:{next:intent.next,drop:intent.drop,defaults:intent.defaults}},...cleanup];
      if(intent.disableReminder)operations.push({type:'project.preference.schema-drop-reminder',disabled:true});
      const action={kind:'edit',operations};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();session.previews.set(previewId,{kind:'schema-migration',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent,impact};
    });
  }

  async previewInitialLayer(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新打开图层编辑。');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace)),view=workspaceStartingViews(decoded.views).find(item=>item.id===input.viewId);
      if(!view||inspectAuthoredDisplay(view).status!=='absent')throw Error('视图已经具有图层，请重新打开。');
      const projection=clone(input.projection);requireJsonValue(projection,'visible projection');
      if(!Array.isArray(projection?.nodes)||!Array.isArray(projection?.edges))throw Error('画布投影无效');
      const recordsByRender=new Map(projection.nodes.filter(node=>node.kind==='record'&&node.entityId).map(node=>[node.renderId,node.entityId]));
      for(const edge of projection.edges){
        const relation=decoded.editor.snapshot.relations.get(edge.relationId);if(!relation)throw Error('投影关系已不存在');
        const participants=new Set(Object.values(relation.roles).flat());
        for(const renderId of [edge.source,edge.target]){const id=recordsByRender.get(renderId);if(id&&!participants.has(id))throw Error('投影端点与关系参与者不一致');}
      }
      const config=createInitialAuthoredLayer(view,decoded.editor.snapshot,projection,kind=>`${kind}:${randomUUID()}`);
      const previewId=randomUUID();session.previews.set(previewId,{kind:'initial-layer',clientId,revision:current.revision,viewId:view.id,config});
      return {previewId,revision:current.revision,config};
    });
  }

  async previewLayerAction(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作。');
      const intent=clone(input.intent);requireJsonValue(intent,'layer action');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace));
      const view=workspaceStartingViews(decoded.views).find(item=>item.id===intent.viewId);
      if(!view)throw Error('视图已不存在');
      const inspected=inspectAuthoredDisplay(view);
      if(inspected.status==='occupied')throw Error('图层字段包含无法识别的数据。');
      const initial=inspected.status==='absent'?session.previews.get(intent.initialPreviewId):undefined;
      if(inspected.status==='absent'&&(!initial||initial.kind!=='initial-layer'||initial.clientId!==clientId||initial.revision!==current.revision||initial.viewId!==view.id))throw Error('图层初始预览已失效，请重新打开。');
      const before=inspected.status==='authored'?inspected.config:initial.config,action=intent.action;
      if(!before||!action)throw Error('图层操作无效');
      const targetLayer=action.type==='set-layout'?before.layers.find(layer=>layer.id===action.id):undefined;
      const targetNodes=targetLayer?before.nodeDisplays.filter(node=>node.layerId===targetLayer.id):[];
      // Confirmation is about the state this action actually deletes, not the legacy mode label:
      // a fixed-only node and a stale position on an explicit auto layer are authored state too.
      const removesAuthorLayoutState=action.type==='set-layout'&&action.mode==='auto'&&
        targetNodes.some(node=>node.position!==undefined||node.fixed===true);
      const requiresConfirmation=removesAuthorLayoutState&&targetLayer?[{id:targetLayer.id,name:targetLayer.name}]:[];
      let next=clone(before);
      if(action.type==='add-layer'){
        if(!action.name.trim()||before.layers.some(layer=>layer.id===action.id))throw Error('图层名称或身份无效。');
        if(action.autoLayout!==undefined&&typeof action.autoLayout!=='boolean')throw Error('图层排布选择无效。');
        next={...before,layers:[...before.layers,{id:action.id,name:action.name,visible:true,mailuoLayoutMode:action.autoLayout===false?'manual':'auto'}]};
      }else if(action.type==='set-layout'){
        if(action.mode!=='auto'&&action.mode!=='manual')throw Error('图层排布选择无效。');
        const prepared=await prepareAuthoredSpatial({view,snapshot:decoded.editor.snapshot,schema:decoded.editor.schema.toJSON()});
        if(prepared.status!=='authored')throw Error('图层排布不可用。');
        next=planAuthoredLayerLayout(lockMissingLayerSpaces(before,prepared,action.id),action.id,action.mode,prepared.layout.nodePositions);
      }else if(action.type==='visibility'){
        if(typeof action.visible!=='boolean'||!before.layers.some(layer=>layer.id===action.id))throw Error('图层已不存在。');
        next={...before,layers:before.layers.map(layer=>layer.id===action.id?{...layer,visible:action.visible}:layer)};
      }else if(action.type==='rename-layer'){
        if(typeof action.name!=='string'||!action.name.trim()||!before.layers.some(layer=>layer.id===action.id))throw Error('图层名称或身份无效。');
        next={...before,layers:before.layers.map(layer=>layer.id===action.id?{...layer,name:action.name}:layer)};
      }else if(action.type==='add-node'){
        if(!before.layers.some(layer=>layer.id===action.display.layerId)||!decoded.editor.snapshot.records.has(action.display.entityId)||before.nodeDisplays.some(item=>item.id===action.display.id))throw Error('节点或图层已变化，请重新选择。');
        next={...before,nodeDisplays:[...before.nodeDisplays,action.display]};
      }else if(action.type==='remove-node'){
        const node=before.nodeDisplays.find(item=>item.id===action.id&&item.entityId===action.entityId);
        if(!node)throw Error('节点显示已变化，请重新选择。');
        if(before.relationDisplays.some(display=>display.branches.some(branch=>branch.nodeDisplayId===node.id))||before.transitions?.some(route=>route.upperNodeDisplayId===node.id||route.lowerNodeDisplayId===node.id))throw Error('请先移除引用此显示的关系或层间对应。');
        next={...before,nodeDisplays:before.nodeDisplays.filter(item=>item.id!==node.id)};
      }else if(action.type==='add-relation'){
        const display=bindLayerRelation(before,action.display,decoded.editor.snapshot.relations.get(action.display.relationId));
        next={...before,relationDisplays:[...before.relationDisplays,display]};
      }else if(action.type==='remove-branch'){
        const display=before.relationDisplays.find(item=>item.id===action.displayId);
        if(!display||!display.branches.some(branch=>branch.id===action.branchId))throw Error('关系分支已变化，请重新选择。');
        const relation=decoded.editor.snapshot.relations.get(display.relationId);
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
      const historyAction={kind:'edit',...(intent.groupId?{groupId:intent.groupId}:{}),operations:[{type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:next}]}]};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action:historyAction});
      const previewId=randomUUID();session.previews.set(previewId,{kind:'layer-action',clientId,revision:current.revision,requestId:input.requestId,intent,action:historyAction,canCommit:true,requiresConfirmation});
      return {previewId,revision:current.revision,intent,requiresConfirmation};
    });
  }

  async previewViewAction(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新预览。');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace));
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
      return {move:plan.movePreviews?.[0]??previewNodeDisplayMove(view,decoded.editor.snapshot,operation)};
    });
  }

  async previewCanvasNode(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
    if(current.revision!==input.expectedRevision)throw Error('画布已变化，请重新选择位置。');
    const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace));
    const view=workspaceStartingViews(decoded.views).find(item=>item.id===input.intent?.viewId);
    if(!view)throw Error('当前视图已不存在');
    const plan=planCanvasNodeCreation(decoded.editor,new ViewEditor(view),input.intent.input);
    const preview=await this.#previewLayerCreation(sessionId,clientId,{expectedRevision:input.expectedRevision,requestId:input.requestId,intent:{viewId:view.id,input:plan.input}});
    const stored=session.previews.get(preview.previewId);if(!stored)throw Error('画布已变化，请重新选择位置。');stored.kind='canvas-node';stored.intent=clone(input.intent);
    const record=plan.input.graphOperations.find(op=>op.type==='record.upsert').value;
    return {previewId:preview.previewId,revision:preview.revision,intent:clone(input.intent),record,recordId:plan.recordId,displayId:plan.displayId,layerId:plan.layerId,typeId:plan.typeId};
  }

  async #previewLayerCreation(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新操作');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'layer creation intent');
      if(!intent||typeof intent.viewId!=='string'||!intent.input)throw Error('创建内容无效');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace));
      const view=workspaceStartingViews(decoded.views).find(item=>item.id===intent.viewId);
      if(!view)throw Error('当前视图已不存在');
      const before=inspectAuthoredDisplay(view);
      const staged=stageLayerAuthoring(decoded.editor,new ViewEditor(view),intent.input);
      const result=inspectAuthoredDisplay(staged.viewEditor.view);
      if(result.status!=='authored'||before.status==='occupied')throw Error('图层显示不可用');
      const oldIds=new Set(before.status==='authored'?before.config.layers.map(layer=>layer.id):[]);
      let working={...result.config,layers:result.config.layers.filter(layer=>oldIds.has(layer.id))};
      for(const layer of result.config.layers)if(!oldIds.has(layer.id))
        working=Object.hasOwn(layer,'mailuoLayerDepth')?{...working,layers:[...working.layers,layer]}:createAuthoredLayerWithDepth(working,layer);
      const byId=new Map(working.layers.map(layer=>[layer.id,layer]));
      let config={...result.config,layers:result.config.layers.map(layer=>byId.get(layer.id))};
      // Older manual layers can lack a persisted space. Capture the pre-edit
      // transform, while it still matches the plane the author actually clicked.
      if(before.status==='authored'&&intent.input.display.kind==='node'){
        const layerId=intent.input.display.layerId,layer=before.config.layers.find(l=>l.id===layerId);
        if(layer&&!Object.hasOwn(layer,'mailuoLayerSpace')&&
          authoredLayerModeOf(before.config,layerId)==='manual'){
          const prepared=await prepareAuthoredSpatial({view,snapshot:decoded.editor.snapshot,schema:decoded.editor.schema.toJSON()});
          if(prepared.status!=='authored')throw Error('图层排布不可用。');
          config={...config,layers:lockMissingLayerSpaces(before.config,prepared,layerId).layers};
        }
      }
      const action={kind:'edit',operations:[...intent.input.graphOperations,
        ...(intent.defaultCanvasTypeId?[{type:'project.preference.canvas-link-type',typeId:intent.defaultCanvasTypeId}]:[]),
        {type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:config}]}]};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='layer-creation')session.previews.delete(id);
      session.previews.set(previewId,{kind:'layer-creation',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent};
    });
  }

  async previewCanvasLink(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新选择两端');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'canvas link intent');
      if(!intent||typeof intent.viewId!=='string'||typeof intent.sourceDisplayId!=='string'||typeof intent.targetDisplayId!=='string'||
        !intent.selection||!['type','new'].includes(intent.selection.kind)||
        intent.selection.kind==='type'&&(typeof intent.selection.id!=='string'||!intent.selection.id.trim()))throw Error('连线选择无效');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace)),view=decoded.views.find(item=>item.id===intent.viewId);
      if(!view)throw Error('当前视图已不存在');
      const display=inspectAuthoredDisplay(view);if(display.status!=='authored')throw Error('当前视图没有可编辑图层');
      const source=display.config.nodeDisplays.find(node=>node.id===intent.sourceDisplayId),target=display.config.nodeDisplays.find(node=>node.id===intent.targetDisplayId);
      if(!source||!target||source.id===target.id||source.entityId===target.entityId)throw Error('请选择两个不同对象的具体显示');
      const sourceRecord=decoded.editor.snapshot.records.get(source.entityId),targetRecord=decoded.editor.snapshot.records.get(target.entityId);
      if(!sourceRecord||!targetRecord)throw Error('所选对象已不存在');
      const existing=intent.selection.kind==='type'?decoded.editor.schema.getRelationType(intent.selection.id):undefined;
      if(intent.selection.kind==='type'&&!existing)throw Error('所选关系类型已不存在，请重新选择');
      const accepts=(role,record)=>{const rule=existing?.roles[role];return !!rule&&(rule.max===undefined||rule.max>=1)&&(!rule.allowedTypes?.length||rule.allowedTypes.includes(record.typeId));};
      if(existing&&!canCompleteCanvasLink(decoded.editor,existing,source.entityId,target.entityId,`relation:${randomUUID()}`))
        return {revision:current.revision,requiresDetails:true,roles:{...(accepts('source',sourceRecord)?{source:[source.entityId]}:{}),...(accepts('target',targetRecord)?{target:[target.entityId]}:{})}};
      const typeId=existing?.id??`relation.default.${randomUUID()}`;
      const planned=planCanvasLink(decoded.editor,view,{sourceDisplayId:source.id,targetDisplayId:target.id,typeId,
        relationId:`user-relation:${randomUUID()}`,displayId:`relation-display:${randomUUID()}`,sourceBranchId:`branch:${randomUUID()}`,targetBranchId:`branch:${randomUUID()}`});
      const staged=stageLayerAuthoring(decoded.editor,new ViewEditor(view),planned);
      const action={kind:'edit',operations:[...staged.operations.slice(0,-1),{type:'project.preference.canvas-link-type',typeId},staged.operations.at(-1)]};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='canvas')session.previews.delete(id);
      session.previews.set(previewId,{kind:'canvas',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {revision:current.revision,requiresDetails:false,previewId,intent};
    });
  }

  async previewRelationReference(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      if(current.revision!==input.expectedRevision)throw Error('工作区已变化，请重新选择关系');
      if(typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份无效');
      const intent=clone(input.intent);requireJsonValue(intent,'relation reference intent');
      if(!intent||typeof intent.viewId!=='string'||typeof intent.relationId!=='string'||typeof intent.layerId!=='string'||
        !intent.bindings||typeof intent.bindings!=='object'||Array.isArray(intent.bindings))throw Error('关系引用选择无效');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace)),view=decoded.views.find(item=>item.id===intent.viewId);
      const inspected=view&&inspectAuthoredDisplay(view),relation=decoded.editor.snapshot.relations.get(intent.relationId);
      if(!view||!relation||!inspected||inspected.status!=='authored')throw Error('视图或关系已变化，请重新选择');
      const config=inspected.config,layer=config.layers.find(item=>item.id===intent.layerId);
      if(!layer||!intent.canvas&&!layer.visible)throw Error('目标图层已变化，请重新选择');
      if(intent.canvas&&(!intent.canvas.sourceDisplayId||!intent.canvas.targetDisplayId))throw Error('请选择具体端点显示');
      const branches=Object.entries(relation.roles).flatMap(([role,ids])=>ids.map((participantId,index)=>{
        const matches=config.nodeDisplays.filter(node=>(intent.canvas||node.layerId===intent.layerId)&&node.entityId===participantId);
        const chosen=intent.canvas?[intent.canvas.sourceDisplayId,intent.canvas.targetDisplayId].find(id=>matches.some(node=>node.id===id)):
          matches.length===1?matches[0].id:intent.bindings[JSON.stringify([role,index])];
        if(!chosen||!matches.some(node=>node.id===chosen))throw Error('请选择每个参与者的具体显示');
        return {id:`branch:${randomUUID()}`,role,participantId,nodeDisplayId:chosen};
      }));
      if(relationEndpointUniquenessKey(relation)?.startsWith('["binary"')&&
        config.relationDisplays.some(item=>item.layerId===intent.layerId&&item.relationId===relation.id))
        throw Error('这条关系已显示在当前图层，请直接选择关系查看或添加语义。');
      const display=synchronizeSemanticDisplay({id:`relation-display:${randomUUID()}`,relationId:relation.id,layerId:intent.layerId,branches},relation,relation);
      const action={kind:'edit',operations:[{type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:{...config,relationDisplays:[...config.relationDisplays,display]}}]}]};
      await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='relation-reference')session.previews.delete(id);
      session.previews.set(previewId,{kind:'relation-reference',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:true});
      return {previewId,revision:current.revision,intent};
    });
  }

  async previewFusion(sessionId,clientId,input){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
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
      if(plan.canCommit)await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      const previewId=randomUUID();
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='fusion')session.previews.delete(id);
      session.previews.set(previewId,{kind:'fusion',clientId,revision:current.revision,requestId:input.requestId,intent,action,canCommit:plan.canCommit});
      return {...publicRecordFusionPreview(plan),...(appearance?{appearance}:{}),previewId,revision:current.revision,intent};
    });
  }

  async #commitPlanned(sessionId,clientId,input,kind){
    const {session,api}=await this.#client(sessionId,clientId);
    return this.#enqueue(session,async()=>{
      if(session.project.unverifiedResources.length)throw Error('项目包含尚未验证的资源，当前为只读');
      const current=await api.loadWorkspaceSession(session.project.manifest.projectId);
      const receiptKind=plannedReceiptKinds[kind];if(!receiptKind)throw Error('不支持的计划操作');
      const confirmationKinds=new Set(['position-offset','display-move','cut','layer-action']);
      const externalAction=kind==='copy'?{kind:receiptKind,request:clone(input.request)}:
        {kind:receiptKind,intent:clone(input.intent),...(confirmationKinds.has(kind)?{confirmManualLayout:input.confirmManualLayout===true}:{})};
      const externalRequest={workspaceId:current.workspaceId,expectedRevision:input.expectedRevision,requestId:input.requestId,action:externalAction};
      requireJsonValue(externalRequest,'planned request');
      if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||typeof input.requestId!=='string'||!input.requestId.trim())throw Error('请求身份或修订无效');
      const digest=hash(canonical(externalRequest)),stored=await session.store.inspect();
      const prior=(stored.record.externalReceipts??[]).find(item=>item.requestId===input.requestId);
      if(prior){
        if(prior.digest!==digest)throw Error('history request ID was reused with different content');
        const priorPlan=session.previews.get(input.previewId);
        if(kind==='field-intent'&&priorPlan?.fieldGroup&&prior.committedRevision===current.revision){session.fieldGroups??=new Map();session.fieldGroups.set(priorPlan.fieldGroup.key,priorPlan.fieldGroup.targets);}
        if(kind==='context'&&priorPlan?.pinKey&&prior.committedRevision===current.revision)
          session.pinBaselines.set(priorPlan.pinKey,inspectLiveContextPin(current.workspace,priorPlan.intent.context.pin));
        return {status:'committed',receipt:{requestId:input.requestId,committedRevision:prior.committedRevision,replayed:true},...await this.snapshot(sessionId,clientId)};
      }
      if(stored.inspection.receipts.some(item=>item.requestId===input.requestId))
        throw Error(stored.inspection.untrustedRequestIds.includes(input.requestId)?'历史请求结果未知，未重复执行':'history request ID was reused with different content');
      const preview=session.previews.get(input.previewId),matches=kind==='copy'?sameValue(preview?.request,input.request):sameValue(preview?.intent,input.intent);
      if(!preview||preview.kind!==kind||preview.clientId!==clientId||preview.revision!==input.expectedRevision||preview.requestId!==input.requestId||
        !matches||current.revision!==preview.revision||kind==='cut'&&session.cuts.get(clientId)!==preview.controller)
        throw Error('操作预览已失效，请重新预览');
      if(!preview.canCommit)throw Error('请先处理预览中的问题');
      if(confirmationKinds.has(kind)&&preview.requiresConfirmation?.length&&input.confirmManualLayout!==true)
        throw Error(kind==='layer-action'?'启用自动排布会删除作者坐标，请先确认。':'移动节点后，本图层将转为手动排布。请先确认。');
      let history;
      if(kind!=='cut'){
        const action=kind==='copy'?{kind:'copy-selection',plan:preview.plan}:preview.action;
        history=await api.prepareHistoryAction(current,{workspaceId:current.workspaceId,expectedRevision:current.revision,requestId:input.requestId,action});
      }
      session.external={requestId:input.requestId,digest};let result;
      try{
        result=kind==='cut'?await preview.controller.commit({sessionKey:sessionId,session:current,preview:preview.preview,targetViewId:preview.intent.targetViewId}):
          await api.commitHistoryAction(current,history);
      }catch(error){
        let proof;try{proof=await session.store.inspect();}catch{throw new ProjectOutcomeUnknown();}
        const committed=(proof.record.externalReceipts??[]).find(item=>item.requestId===input.requestId);
        if(!committed)throw error;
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
      return {status:'committed',receipt:result.receipt,projectId:result.session.workspaceId,name:session.project.manifest.name,revision:result.session.revision,
        workspace:clone(result.session.workspace),canUndo:result.session.canUndo,canRedo:result.session.canRedo,readOnly:false};
    });
  }

  async commitDeletion(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'deletion');}

  async commitParticipants(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'participants');}

  async commitCanvasNode(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'canvas-node');}
  async commitLayerAction(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'layer-action');}
  async commitRecordCreation(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'record-creation');}
  async commitRelationCreation(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'relation-creation');}
  async commitPositionOffset(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'position-offset');}
  async commitDisplayMove(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'display-move');}
  async commitSchemaMigration(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'schema-migration');}

  async commitInstanceImport(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'instance-import');}

  async commitLiveStyle(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'live-style');}

  async commitContext(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'context');}
  async commitFieldIntent(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'field-intent');}
  async commitSourceAuthoring(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'source-authoring');}

  async commitCanvasLink(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'canvas');}
  async commitRelationReference(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'relation-reference');}
  async commitFusion(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'fusion');}

  async commitCopy(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'copy');}

  async markCut(sessionId, clientId, input) {
    const {session, api} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      if (session.project.unverifiedResources.length) throw Error('项目包含尚未验证的资源，当前为只读');
      const current = await api.loadWorkspaceSession(session.project.manifest.projectId);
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
      const current = await api.loadWorkspaceSession(session.project.manifest.projectId);
      if (current.revision !== input.expectedRevision) throw Error('工作区已变化，请重新预览');
      const intent = {selection:controller.selection,targets:clone(input.targets),
        ...(input.targetViewId===undefined?{}:{targetViewId:input.targetViewId}),
        ...(input.removeTransitions===undefined?{}:{removeTransitions:clone(input.removeTransitions)})};
      if(!Array.isArray(intent.targets)||intent.targets.some(target=>!target||typeof target.targetLayerId!=='string'))throw Error('目标位置无效');
      const decoded=await decodeWorkspaceV3(JSON.stringify(current.workspace));
      const targetViewId=intent.targetViewId??intent.selection.viewId,targetView=decoded.views.find(view=>view.id===targetViewId);
      const inspected=targetView&&inspectAuthoredDisplay(targetView);if(!targetView||inspected?.status!=='authored')throw Error('目标图层不可用');
      const prepared=await prepareAuthoredSpatial({view:targetView,snapshot:decoded.editor.snapshot,schema:decoded.editor.schema.toJSON()});if(prepared.status!=='authored')throw Error('目标图层排布不可用');
      const required=[];let config=inspected.config;
      for(const layerId of new Set(intent.targets.map(target=>target.targetLayerId))){
        const layer=config.layers.find(item=>item.id===layerId);if(!layer)throw Error('目标图层已不存在');
        if(authoredLayerModeOf(config,layer.id)!=='auto')continue;
        const changed=intent.targets.some(target=>{
          if(target.targetLayerId!==layerId)return false;
          const node=config.nodeDisplays.find(item=>item.id===target.id),point=node&&prepared.layout.nodePositions.get(node.id);
          return intent.selection.viewId!==targetViewId||!node||node.layerId!==layerId||!point||point.x!==target.x||point.y!==target.y;
        });
        if(changed){required.push({id:layer.id,name:layer.name});config=planAuthoredLayerLayout(config,layerId,'manual',prepared.layout.nodePositions);}
      }
      const preludeOperations=required.length?[{type:'view.edit',viewId:targetView.id,operations:[{type:'view.setting',key:'authoredDisplay',value:config}]}]:[];
      const preview = await controller.preview({sessionKey:sessionId,session:current,requestId:input.requestId,
        targets:intent.targets,targetViewId:intent.targetViewId,removeTransitions:intent.removeTransitions,preludeOperations});
      const previewId = randomUUID();
      for(const [id,item] of session.previews)if(item.revision!==current.revision||item.clientId===clientId&&item.kind==='cut')session.previews.delete(id);
      session.previews.set(previewId,{kind:'cut',clientId,revision:current.revision,requestId:input.requestId,intent,preview,controller,canCommit:preview.canCommit,requiresConfirmation:required});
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

  async commitCut(sessionId,clientId,input){return this.#commitPlanned(sessionId,clientId,input,'cut');}

  async export(sessionId, clientId, expectedRevision) {
    const {session, api} = await this.#client(sessionId, clientId);
    return this.#enqueue(session, async () => {
      const current = await api.loadWorkspaceSession(session.project.manifest.projectId);
      if (current.revision !== expectedRevision) throw Error('工作区已变化，请重新保存');
      if (session.project.unverifiedResources.length) return {revision:current.revision, bytes:Uint8Array.from(session.project.originalBytes)};
      const document = await replaceEditedProjectWorkspace(session.project,current.workspace);
      return {revision:current.revision, bytes:await encodeProject(document)};
    });
  }
}
