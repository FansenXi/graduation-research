import type {AuthoredArrangement} from '../../../packages/spatial-engine/src/authored-arrangement.js';
import {rememberEdit} from './recent-session.js';
import {CommitWorkspaceText,confirmsEditGroup,snapshotSha256} from './commit-workspace';
import {browserProjectFileTarget,openProjectBackupDatabase,readProjectBackup,ProjectSourceChangedError,ProjectWriteError} from '../../../packages/project-files/src/index.js';
import type {HistoryAction} from '../../../packages/workspace-commands/src/index.js';
import {isDirectLayerEdit} from '../../../packages/workspace-commands/src/layer-intent.js';
import {relationCandidatesFor} from '../../../packages/workspace-commands/src/relation-candidates.js';
import {sameOrderedJson,sameValue} from '../../../packages/workspace-commands/src/value-equality.js';
import {trackFileChanges,trackProjectCopy,type ProjectCopyState,type FileWriteIssue} from './project-copy-state.js';
import type {ProjectPickerHandle} from './project-file-adapter.js';
import {readExchange,createProjectWorkspaceReader,planWorkspaceLink,planWorkspaceNode,expectedRecordCreation,selectWorkspaceView,workspaceRecord,workspaceRelation,workspaceSource,type Workspace,type RecordCreationIntent} from './workspace.js';
import {ProjectClient,ProjectResultUnknown,ProjectHistoryNotCommitted,ProjectPlanResultUnknown,ProjectPlanExpired,submittedPlan,usesDirectCommit,type RemoteProjectSnapshot,type RemoteHistoryRequest,type RemoteCommitResult} from './project-client.js';
import type {CutClipboardSelection,CutPastePreview,CutPasteTarget} from '../../../packages/workspace-commands/src/cut-clipboard.js';
import type {LiveStyleAnchor,LiveStyleIntent,LiveStyleOperation} from '../../../packages/workspace-commands/src/live-style-intent.js';
import type {LiveContextPin} from './live-context-pin.js';
import type {CitationPreservingCopyPlan,CitationPreservingCopyRequest} from '../../../packages/workspace-commands/src/copy-citation-transaction.js';
import type {NodeDisplayDeletionPreview} from '../../../packages/workspace-commands/src/node-display-deletion.js';
import type {NodeDeletionBatchPreview,NodeDeletionPreview,ParticipantImpact} from '../../../packages/workspace-commands/src/index.js';
import type {GraphProjection,RecordEntity,RelationEntity,TypeDefinition,RelationTypeDefinition,FieldDefinition} from '../../../packages/core-model/src/index.js';
import type {RelationDeletionPreview} from '../../../packages/workspace-commands/src/relation-deletion.js';
import type {RecordFusionOperation,RecordFusionPreview} from '../../../packages/workspace-commands/src/record-fusion.js';
import type {ContextIntent} from '../../../packages/workspace-commands/src/context-intent-plan.js';
import type {ContextRestoreMappingGroup} from '../../../packages/workspace-commands/src/index.js';
import {canvasNodeRequestIds,type CanvasNodeCreationInput} from '../../../packages/workspace-commands/src/canvas-node-create.js';
import {canvasLinkRequestIds,type CanvasLinkIntent} from '../../../packages/workspace-commands/src/canvas-link.js';
import {checkAuthoredDisplay,inspectAuthoredLayerDepths,inspectAuthoredLayerSpaces} from '../../../packages/view-engine/src/index.js';
import {authoredLayerLayoutMode} from '../../../packages/view-engine/src/authored-layer-layout.js';
import type {previewNodeDisplayMove,NodeDisplayMoveOp} from '../../../packages/view-engine/src/index.js';
import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay} from '../../../packages/core-model/src/index.js';
import type {LayerEditorAction} from './AuthoredLayerEditor.js';
import type {SchemaTypeRemovalPreview} from '../../../packages/workspace-commands/src/schema-type-removal.js';
import type {SchemaStyleImpact} from '../../../packages/workspace-commands/src/schema-style-impact.js';
import type {FieldLiteratureIntent} from '../../../packages/workspace-commands/src/source-authoring.js';

export type ProjectCopyPreview=Omit<CitationPreservingCopyPlan,'baseline'|'allocations'|'request'> & {previewId:string;revision:number;requestId:string;request:CitationPreservingCopyRequest};
type DeletionTicket={previewId:string;revision:number;requestId:string;intent:{kind:string;request:unknown}};
export type ProjectDisplayDeletionPreview=Omit<NodeDisplayDeletionPreview,'baseline'|'operations'|'intent'>&DeletionTicket;
export type ProjectRecordsDeletionPreview=Omit<NodeDeletionBatchPreview,'baseline'|'operation'>&DeletionTicket;
export type ProjectRecordDeletionPreview=Omit<NodeDeletionPreview,'baseline'|'operation'>&DeletionTicket;
export type ProjectRelationDeletionPreview=Omit<RelationDeletionPreview,'baseline'|'candidate'|'changes'|'operation'>&DeletionTicket;
export type ProjectParticipantPreview={previewId:string;revision:number;requestId:string;intent:{draft:RelationEntity;choices:Record<string,string>};impacts:ParticipantImpact[];ready:boolean;resolveOnCommit?:true};
type CanvasNodePlan={revision:number;requestId:string;intent:{viewId:string;input:CanvasNodeCreationInput};record:RecordEntity;recordId:string;displayId:string;layerId:string;typeId:string};
export type ProjectCanvasNodePreview=CanvasNodePlan & ({previewId:string;direct?:false}|{direct:true;expectedWorkspaceSha256:string});
export type ProjectInitialLayer={previewId:string;revision:number;config:AuthoredDisplayConfig};
type LayerPlan={revision:number;requestId:string;intent:{viewId:string;initialPreviewId?:string;groupId?:string;action:LayerEditorAction};requiresConfirmation:{id:string;name:string}[]};
type ReviewedLayerPlan=LayerPlan&{previewId:string;direct?:false};
export type ProjectLayerActionPreview=ReviewedLayerPlan|LayerPlan&{direct:true};
type RecordCreationPlan={revision:number;requestId:string;intent:RecordCreationIntent;record:RecordEntity;typeId:string;layerId?:string};
export type ProjectRecordCreationPreview=RecordCreationPlan & ({previewId:string;direct?:false}|{direct:true;expectedWorkspaceSha256:string});
type RecordCreationExpected={record:RecordEntity;layerId?:string;displayId?:string};
export type ProjectRelationCreationIntent={viewId:string;draft:RelationEntity;defaultType:boolean;layerId?:string;bindings:Record<string,string>;canvas?:{layerId:string;sourceRecordId:string;targetRecordId:string;sourceDisplayId:string;targetDisplayId:string}};
export type ProjectRelationCreationPreview={previewId:string;revision:number;requestId:string;intent:ProjectRelationCreationIntent;typeId:string;relation:RelationEntity};
export type ProjectPositionOffsetIntent={viewId:string;items:{node:AuthoredViewNodeDisplay;position:{x:number;y:number}}[];delta:{x:number;y:number};groupId?:string};
export type ProjectPositionOffsetPreview={revision:number;requestId:string;intent:ProjectPositionOffsetIntent;positions:{id:string;position:{x:number;y:number}}[];requiresConfirmation:{id:string;name:string}[];unchanged?:boolean}&
  ({previewId:string;direct?:false}|{direct:true;expectedWorkspaceSha256:string});
export type ProjectDisplayMovePreview={previewId:string;revision:number;requestId:string;intent:{viewId:string;operation:NodeDisplayMoveOp};move:ReturnType<typeof previewNodeDisplayMove>;requiresConfirmation:{id:string;name:string}[];unchanged?:boolean};
export type ProjectLayerRemovalSummary={nodes:number;relations:number;branches:number;transitions:number;affectedLayers:string[];removedStyleRules:number};
export type SchemaAuthoringIntent={mode:'remove';target:'record'|'relation';id:string;expectedVersion:number}|{next:TypeDefinition;drop:string[];defaults:Record<string,unknown>;disableReminder:boolean}|{mode:'publish';target:'record'|'relation';value:TypeDefinition|RelationTypeDefinition|Omit<TypeDefinition,'id'>};
export type ProjectSchemaMigrationPreview={previewId:string;revision:number;requestId:string;intent:SchemaAuthoringIntent;typeId?:string;removal?:SchemaTypeRemovalPreview};
export type ProjectInstanceImportPreview={previewId:string;revision:number;requestId:string;intent:{content:unknown};counts:{records:number;relations:number;sources:number}};
export type FieldIntent={groupId:string;edits:{kind:'record'|'relation'|'source';id:string;field:string;op:'set'|'remove'|'add-source'|'remove-source';value?:unknown;typeId?:string;definition?:FieldDefinition}[]};
export type ProjectFieldIntentPreview={previewId:string;revision:number;requestId:string;intent:FieldIntent};
export type SourceAuthoringIntent={kind:'field-literature';value:FieldLiteratureIntent}|{kind:'source-import';value:{jsonl:string}}|{kind:'source-save';value:{id?:string;title:string;locator:'url'|'uri'|'archive_id';location:string}};
type SourceCreationRequest={requestId:string;intent:{kind:'source-save';value:{title:string;locator:'uri';location:string}}};
export type ProjectSourceAuthoringPreview={previewId:string;revision:number;requestId:string;intent:SourceAuthoringIntent;summary:{sourceId?:string;created?:boolean;sourceIds:string[];count?:number}};
export type ProjectLiveStylePreview={unchanged:true;revision:number}|{unchanged:false;previewId:string;revision:number;requestId:string;intent:{style:LiveStyleIntent;groupId:string}};
export type ProjectCheckpointInfo={id:string;name:string;revision:number;createdAt:string|null};
export type ProjectCheckpointPreview={id:string;revision:number;snapshot:ProjectCheckpointInfo;changes:{resource:string;change:'added'|'removed'|'changed';added?:string[];removed?:string[];updated?:string[];reordered?:boolean}[]};
export type ProjectContextPreview={unchanged:boolean;revision:number;requestId:string;previewId?:string;intent?:{context:ContextIntent;groupId?:string;before?:unknown};summary:{kind:'save';changed:boolean}|{kind:'restore';canCommit:boolean;blockers:string[];mappingGroups:ContextRestoreMappingGroup[];previewSha256:string}|{kind:'pin';before:unknown}|{kind:'layout';changed:boolean}};
type CanvasLinkPlan={revision:number;requiresDetails:false;intent:CanvasLinkIntent;requestId:string};
export type ProjectCanvasLinkPreview={revision:number;requiresDetails:true;roles:Record<string,string[]>}|(CanvasLinkPlan&({previewId:string;direct?:false}|{direct:true;expectedWorkspaceSha256:string}));
type RelationReferenceIntent={viewId:string;relationId:string;layerId:string;bindings:Record<string,string>;canvas?:{sourceDisplayId:string;targetDisplayId:string}};
type ProjectRelationReferencePreview={previewId:string;revision:number;requestId:string;intent:RelationReferenceIntent};
export type ProjectFusionPreview=Omit<RecordFusionPreview,'baseline'|'candidate'|'changes'>&{previewId:string;revision:number;requestId:string;intent:RecordFusionOperation;appearance?:{shape?:string;fill?:string;stroke?:string}};

export interface ProjectServiceHost {
  workspace:Workspace|null; revision:number; draftRevision:number; cacheKey:string; sessionId?:string;
  pendingDraft:boolean; readOnly:boolean;
  selectionKey?:()=>string;
  editArrangement?:(workspace:Workspace,unplacedLayer?:string)=>AuthoredArrangement|undefined;
  adoptRemote:(client:ProjectClient,snapshot:RemoteProjectSnapshot,name:string,expected:ProjectChoice)=>Promise<void>;
  outcome:(outcome:'committed'|'unknown')=>void;
}
export type ProjectChoice=Readonly<{generation:number;mutation:number;revision:number;draftRevision:number;cacheKey:string;sessionId?:string;workspaceId?:string}>;
type SourceBinding={handle:ProjectPickerHandle;sha256:string;issue?:FileWriteIssue;backup?:string;written?:boolean};
export interface ProjectFileState {
  name:string;fileName?:string;sessionId:string;canSave:boolean;readOnly:boolean;originalSha256:string;
  issue?:FileWriteIssue;written:boolean;detached?:boolean;visibilityOnly?:true;
}
export interface ProjectHistoryState {key:string;workspaceId:string;revision:number;canUndo:boolean;canRedo:boolean;}
export interface ProjectServiceView {hasWorkspace:boolean;revision:number;pendingDraft:boolean;}
type DesiredField={field:string;present:boolean;value:unknown};
type RecoveryTarget={kind:'record'|'relation'|'source';id:string;field?:string;fields?:readonly string[];desired?:readonly DesiredField[]}|{kind:'layer-name';id:string;viewId:string;blocked?:boolean;desired?:string}|{kind:'style';operation:LiveStyleOperation;before:unknown;anchor:LiveStyleAnchor;invalid?:boolean;effectiveBefore?:unknown}|{kind:'context-pin';pin:LiveContextPin;before:unknown}|{kind:'node-position';viewId:string;recordId:string;displayId?:string;blocked?:boolean;axes:readonly {axis:'x'|'y';desired?:number}[]}|{kind:'batch-position';viewId:string;axis:'x'|'y';blocked?:boolean;items:readonly {id:string;entityId:string;layerId:string;desired?:number}[]}|{kind:'context';id:string;inputs?:readonly {value:string;previous?:string}[]};
export class ProjectEditOutcomeError extends Error {
  constructor(readonly outcome:'committed'|'unknown',readonly originating=false){
    super(outcome==='committed'?'操作已提交，但界面尚未同步。请先重新读取项目并检查操作历史，暂勿重复操作。':'操作结果尚未确认。请先重新读取项目并检查操作历史，暂勿重复操作。');
    this.name='ProjectEditOutcomeError';
  }
}
export function projectEditFailureMessage(error:unknown,fallback:string):string{return error instanceof ProjectEditOutcomeError?error.message:fallback;}

/** One owner of the live history session and the project file binding. UI supplies intents, never file snapshots. */
export class ProjectService {
   #remote?:{client:ProjectClient;reader:ReturnType<typeof createProjectWorkspaceReader>;snapshot:RemoteProjectSnapshot;directFields:boolean;directNodes:boolean;directRecords:boolean;directSources:boolean;directLayers:boolean;directLinks:boolean;directOffsets:boolean;directOffsetFreeze:boolean;name:string;openedFromFile:boolean;sourceName?:string;copyName?:string;fileName?:string;sourceChanges?:ReturnType<typeof trackFileChanges>;copy?:ReturnType<typeof trackProjectCopy>;file?:SourceBinding;pending?:{expectedRevision:number;requestId:string;action:HistoryAction};pendingPlan?:{path:string;request:unknown};cut?:{selection:CutClipboardSelection;preview?:object};invalidation?:Promise<void>;invalidationError?:unknown};
   #directLayerPlans=new WeakMap<ProjectLayerActionPreview,{plan:LayerPlan;expectedWorkspaceSha256:string;
     snapshot:RemoteProjectSnapshot;workspace:Workspace;choice:ProjectChoice;ownsInput?:()=>boolean}>();
   #directRecordPlans=new WeakMap<ProjectRecordCreationPreview,{request:{direct:true;expectedRevision:number;requestId:string;expectedWorkspaceSha256:string;intent:RecordCreationIntent;expected:RecordCreationExpected};
     publicPlan:ProjectRecordCreationPreview;snapshot:RemoteProjectSnapshot;workspace:Workspace;choice:ProjectChoice;ownsInput?:()=>boolean}>();
   #directCanvasPlans=new WeakMap<ProjectCanvasNodePreview,{request:{direct:true;expectedRevision:number;requestId:string;expectedWorkspaceSha256:string;intent:CanvasNodePlan['intent']};
     publicPlan:ProjectCanvasNodePreview;snapshot:RemoteProjectSnapshot;workspace:Workspace;choice:ProjectChoice;ownsInput?:()=>boolean}>();
   #directLinkPlans=new WeakMap<ProjectCanvasLinkPreview,{request:{direct:true;expectedRevision:number;requestId:string;expectedWorkspaceSha256:string;intent:CanvasLinkIntent};
     publicPlan:ProjectCanvasLinkPreview;snapshot:RemoteProjectSnapshot;workspace:Workspace;choice:ProjectChoice;ownsInput:()=>boolean}>();
   #directOffsetPlans=new WeakMap<ProjectPositionOffsetPreview,{request:{direct:true;expectedRevision:number;requestId:string;expectedWorkspaceSha256:string;intent:ProjectPositionOffsetIntent};
     publicPlan:ProjectPositionOffsetPreview;snapshot:RemoteProjectSnapshot;workspace:Workspace;choice:ProjectChoice;ownsInput?:()=>boolean}>();
   #fileGeneration=0;
   #mutation=0;
   #editing=false;
   #cutUncertain=false;
   #cutUncertainOwner?:string;
  #host:()=>ProjectServiceHost;
  constructor(host:()=>ProjectServiceHost){this.#host=host;}
  #assertEditOutcome(){
    if(this.#remote?.pending||this.#remote?.pendingPlan)throw new ProjectEditOutcomeError('unknown');
  }
  requireResolvedGroupForRevert(groupId:string):void{
    void groupId;this.#assertEditOutcome();
  }
  requireResolvedEditForRevert(targets:readonly {kind:'record'|'relation'|'source';id:string;field:string}[]):void{
    void targets;this.#assertEditOutcome();
  }
  view():ProjectServiceView {const h=this.#host();return {hasWorkspace:!!h.workspace,revision:h.revision,pendingDraft:h.pendingDraft};}
  requestedCopy():ProjectCopyState|undefined {
    const remote=this.#remote;
    if(!remote?.copy||!this.isActive())return;
    return remote.copy(remote.snapshot.workspace,this.#host().pendingDraft||this.hasUnconfirmedEdit(),remote.copyName!==remote.name);
  }
  fileState():ProjectFileState|undefined {
    const remote=this.#remote;
    if(!remote)return;
    const {name,fileName,file,snapshot,client}=remote;
    const visibilityOnly=remote.sourceName===name&&!file?.issue&&!this.hasUnconfirmedEdit()&&
      !this.#host().pendingDraft&&remote.sourceChanges?.(snapshot.workspace)==='visibility';
    return {name,fileName,sessionId:client.sessionId,...(visibilityOnly?{visibilityOnly:true}:{}),
      ...(remote.openedFromFile&&!remote.sourceChanges&&!file?{detached:true}:{}),canSave:!!file&&!file.issue&&!snapshot.readOnly,
      readOnly:snapshot.readOnly,originalSha256:file?.sha256??'',issue:file?.issue,written:!!file?.written};
  }
  async renameProject(name:string):Promise<void>{
    const remote=this.#remote;
    if(!remote||!this.isActive())throw Error('项目会话已切换');
    if(this.#editing||remote.pending||remote.pendingPlan)throw Error('请先处理尚未确认的修改');
    this.#mutation++;
    const previousName=remote.name;
    const result=await remote.client.post<{name:string}>('rename-project',{name,expectedName:previousName});
    if(this.#remote!==remote)throw Error('项目会话已切换');
    remote.name=result.name;remote.snapshot={...remote.snapshot,name:result.name};
    if(result.name!==previousName)rememberEdit(remote.snapshot.projectId,remote.client.sessionId,remote.snapshot.revision);
  }
  hasUnconfirmedEdit():boolean {return this.#editing||!!this.#remote?.pending||!!this.#remote?.pendingPlan;}
  hasBackup():boolean{return !!this.#remote?.file?.backup;}
  isActive():boolean {return !!this.#remote&&this.#host().sessionId===this.#remote.client.sessionId;}
  isDirty():boolean {
    const host=this.#host(),remote=this.#remote;
    return !!host.workspace&&(!remote||host.pendingDraft||!!remote.pending||!!remote.pendingPlan||
      !!remote.file?.issue||remote.sourceName!==remote.name||remote.sourceChanges?.(remote.snapshot.workspace)!=='same');
  }
  isReady():boolean{return !!this.#remote;}
  choice():ProjectChoice {const h=this.#host();return Object.freeze({generation:this.#fileGeneration,mutation:this.#mutation,revision:h.revision,draftRevision:h.draftRevision,
    cacheKey:h.cacheKey,sessionId:h.sessionId,workspaceId:h.workspace?.id});}
  #workspaceCurrent(choice:ProjectChoice,h:ProjectServiceHost):boolean {
    return !this.#editing&&this.#fileGeneration===choice.generation&&this.#mutation===choice.mutation&&h.revision===choice.revision&&
      h.cacheKey===choice.cacheKey&&h.sessionId===choice.sessionId&&h.workspace?.id===choice.workspaceId;
  }
  choiceCurrent(choice:ProjectChoice,requireNoDraft=false):boolean {
    const h=this.#host();
    return this.#workspaceCurrent(choice,h)&&h.draftRevision===choice.draftRevision&&(!requireNoDraft||!h.pendingDraft);
  }
  // Draft revisions also advance on the next keystroke. Only an active
  // queued input may finish its own preview through that change. Standalone
  // previews still require exactly the draft that started the operation.
  #previewCurrent(choice:ProjectChoice,revision:number,ownsInput?:()=>boolean):boolean {
    if(!ownsInput)return this.choiceCurrent(choice);
    const remote=this.#remote,host=this.#host();
    return !!remote&&remote.snapshot.revision===revision&&!host.readOnly&&!remote.pending&&!remote.pendingPlan&&
      this.#workspaceCurrent(choice,host)&&ownsInput();
  }
  #check(choice:ProjectChoice,requireNoDraft=false):ProjectServiceHost {
    if(!this.choiceCurrent(choice,requireNoDraft))throw Error('工作区在准备文件时发生变化，请重试');
    return this.#host();
  }
  historyState():ProjectHistoryState|undefined {const remote=this.#remote;if(!remote)return;const s=remote.snapshot;return {key:`remote:${remote.client.sessionId}`,workspaceId:s.projectId,revision:s.revision,canUndo:s.canUndo,canRedo:s.canRedo};}
  async hasNewRevision():Promise<boolean>{
    const remote=this.#remote;if(!remote)throw Error('项目服务尚未连接');
    const revision=await remote.client.revision();
    if(this.#remote!==remote)throw Error('项目会话已变化');
    return revision!==remote.snapshot.revision;
  }
  async bindRemote(client:ProjectClient,snapshot:RemoteProjectSnapshot,name:string,expected?:ProjectChoice):Promise<Workspace>{
    const reader=createProjectWorkspaceReader();
    const {snapshot:captured,workspace:parsed}=await reader.open(snapshot);
    const workspace=captured.defaultViewId?selectWorkspaceView(parsed,captured.defaultViewId):parsed;
    // Decoding can yield long enough for the user to enter more text. Do
    // the final check immediately before replacing this session's binding.
    if(expected){this.#assertEditOutcome();this.#check(expected,true);}
    // The service revision can outlive this page. Resuming does not write the
    // source file, so a later revision remains unsaved after a page reload.
    this.#remote={client,reader,snapshot:captured,name,openedFromFile:snapshot.openedFromFile===true,directFields:snapshot.capabilities?.directFieldIntent===true,directNodes:snapshot.capabilities?.directCanvasNode===true,directRecords:snapshot.capabilities?.directRecordCreation===true,directSources:snapshot.capabilities?.directSourceCreation===true,directLayers:snapshot.capabilities?.directLayerEdit===true,directLinks:snapshot.capabilities?.directCanvasLink===true,directOffsets:snapshot.capabilities?.directPositionOffset===true,directOffsetFreeze:snapshot.capabilities?.directPositionOffsetFreeze===true};
    const pending=client.pending();
    if(pending){if(pending.path==='commit')this.#remote.pending=pending.request as RemoteHistoryRequest;
      else if(/^commit-[a-z][a-z0-9-]*$/.test(pending.path))this.#remote.pendingPlan={path:pending.path,request:pending.request};
      else throw Error('待核对的请求类型无法识别，请保留当前数据。');}
    this.#cutUncertain=false;this.#fileGeneration++;
    return workspace;
  }
  async bindRemoteFile(sessionId:string,handle:ProjectPickerHandle|undefined,bytes:Uint8Array,fileName?:string):Promise<void>{
    const remote=this.#remote;if(!remote||remote.client.sessionId!==sessionId)throw Error('项目已切换，无法绑定文件');
    remote.sourceChanges=trackFileChanges(remote.snapshot.workspace);remote.sourceName=remote.name;remote.copy=undefined;remote.file=undefined;
    if(!handle){remote.fileName=fileName;return;}
    const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',Uint8Array.from(bytes)))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
    if(this.#remote!==remote)throw Error('项目已切换，无法绑定文件');
    remote.file={handle,sha256};remote.fileName=fileName;
  }
  async #commitRemotePlan(path:string,input:unknown,revision:number,verify?:(workspace:Workspace)=>void):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    const remote=this.#remote,host=this.#host(),current=host.workspace;
    if(!remote||!current||host.readOnly||this.#editing||remote.pending||remote.pendingPlan||remote.snapshot.revision!==revision)throw Error('工作区已变化，请重新预览。');
    this.#editing=true;this.#mutation++;
    const encoded=new CommitWorkspaceText('projection'),{client}=remote;
    let received=false,published=false;
    try{
      const result=await client.commitPlan(path,input,remote.snapshot,encoded);
      received=true;published=result.status==='committed';
      const workspace=selectWorkspaceView(await remote.reader.consume(result,encoded,graphCandidate(current,remote.snapshot,result)),current.view.id);
      if(this.#remote!==remote)throw Error('项目会话已变化');
      verify?.(workspace);
      client.acknowledge(path,submittedPlan(encoded,client,path,input),encoded);
      remote.snapshot=result;remote.name=result.name;
      if(published)rememberEdit(result.projectId,client.sessionId,result.revision);
      return {state:this.historyState()!,workspace};
    }catch(error){
      const request=error instanceof ProjectPlanResultUnknown?error.request:submittedPlan(encoded,client,path,input);
      if(error instanceof ProjectPlanExpired&&!received)client.acknowledge(path,request,encoded);
      if(error instanceof ProjectPlanResultUnknown||received){
        remote.pendingPlan={path,request};
        const outcome=published?'committed':'unknown';
        this.#host().outcome(outcome);
        throw new ProjectEditOutcomeError(outcome,true);
      }
      throw error;
    }
    finally{this.#editing=false;}
  }
  async previewCopy(request:CitationPreservingCopyRequest):Promise<ProjectCopyPreview>{
    const remote=this.#remote,host=this.#host();
    if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    const result=await remote.client.post<Omit<ProjectCopyPreview,'request'|'requestId'>>('preview-copy',{expectedRevision:remote.snapshot.revision,requestId,request});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新预览。');
    return {...result,request:structuredClone(request),requestId};
  }
  async commitCopy(preview:ProjectCopyPreview):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    const input={previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,request:preview.request};
    return this.#commitRemotePlan('commit-copy',input,preview.revision);
  }
  async previewDeletion(kind:'display',intent:unknown):Promise<ProjectDisplayDeletionPreview>;
  async previewDeletion(kind:'records',intent:unknown):Promise<ProjectRecordsDeletionPreview>;
  async previewDeletion(kind:'record',intent:unknown):Promise<ProjectRecordDeletionPreview>;
  async previewDeletion(kind:'relation',intent:unknown):Promise<ProjectRelationDeletionPreview>;
  async previewDeletion(kind:'display'|'records'|'record'|'relation',intent:unknown):Promise<ProjectDisplayDeletionPreview|ProjectRecordsDeletionPreview|ProjectRecordDeletionPreview|ProjectRelationDeletionPreview>{
    const remote=this.#remote,host=this.#host();if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    const result=await remote.client.post<Omit<ProjectDisplayDeletionPreview,'requestId'>|Omit<ProjectRecordsDeletionPreview,'requestId'>|Omit<ProjectRecordDeletionPreview,'requestId'>|Omit<ProjectRelationDeletionPreview,'requestId'>>('preview-deletion',
      {kind,intent,requestId,expectedRevision:remote.snapshot.revision});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新预览。');
    return {...result,requestId};
  }
  async commitDeletion(preview:DeletionTicket):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    const input={previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent};
    return this.#commitRemotePlan('commit-deletion',input,preview.revision);
  }
  async previewParticipants(draft:RelationEntity,choices:Record<string,string>={}):Promise<ProjectParticipantPreview>{
    const remote=this.#remote,host=this.#host();if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    const result=await remote.client.post<Omit<ProjectParticipantPreview,'requestId'>>('preview-participants',
      {intent:{draft,choices},requestId,expectedRevision:remote.snapshot.revision});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新预览。');
    return {...result,requestId};
  }
  async commitParticipants(preview:ProjectParticipantPreview,resolutions?:Record<string,string>):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    if(!preview.ready&&(!preview.resolveOnCommit||!resolutions))throw Error('请先处理预览中的问题。');
    return this.#commitRemotePlan('commit-participants',{previewId:preview.previewId,expectedRevision:preview.revision,
      requestId:preview.requestId,intent:preview.intent,...(resolutions?{resolutions}:{})},preview.revision);
  }
  // Geometry is read only when an edit must turn an automatic placement
  // into a reviewed, manual layout. Do not copy it into the commit request.
  #arrangement(viewId:string,unplacedLayer?:string){
    const host=this.#host();
    return host.workspace?.view.id===viewId?host.editArrangement?.(host.workspace,unplacedLayer):undefined;
  }
  async previewCanvasNode(viewId:string,input:CanvasNodeCreationInput,expectedRevision:number,ownsInput?:()=>boolean):Promise<ProjectCanvasNodePreview>{
    const remote=this.#remote,choice=this.choice(),current=this.#host().workspace;
    if(!remote||remote.snapshot.revision!==expectedRevision)throw Error('画布已变化，请重新选择位置。');
    const requestId=crypto.randomUUID();
    const arrangement=input.target.kind==='existing'?this.#arrangement(viewId,input.target.layerId):undefined;
    if(!arrangement&&remote.directNodes&&remote.snapshot.capabilities?.directCanvasNode===true&&globalThis.crypto?.subtle){
      if(!current||this.#host().readOnly||current.view.id!==viewId||!matchesSnapshot(current,remote.snapshot)||ownsInput&&!ownsInput())throw Error('画布已变化，请重新选择位置。');
      const snapshot=remote.snapshot,intent=structuredClone({viewId,input});
      const plan=planWorkspaceNode(current,intent.input,requestId);
      const record=plan.input.graphOperations.find(operation=>operation.type==='record.upsert');
      if(!record||record.type!=='record.upsert')throw Error('节点计划无效');
      const expectedWorkspaceSha256=await snapshotSha256(snapshot);
      if(this.#remote!==remote||remote.snapshot!==snapshot||this.#host().workspace!==current||this.#host().readOnly||
        !this.choiceCurrent(choice)||!matchesSnapshot(current,snapshot)||ownsInput&&!ownsInput())
        throw Error('画布已变化，请重新选择位置。');
      const preview:ProjectCanvasNodePreview={direct:true,revision:expectedRevision,requestId,intent,record:record.value,
        recordId:plan.recordId,displayId:plan.displayId,layerId:plan.layerId,typeId:plan.typeId,expectedWorkspaceSha256};
      this.#directCanvasPlans.set(preview,{request:{direct:true,expectedRevision,requestId,expectedWorkspaceSha256,intent:structuredClone(intent)},
        publicPlan:structuredClone(preview),snapshot,workspace:current,choice,ownsInput});
      return preview;
    }
    const preview=await remote.client.post<Omit<CanvasNodePlan,'requestId'>&{previewId:string}>('preview-canvas-node',{expectedRevision,requestId,intent:{viewId,input},...(arrangement&&{arrangement})});
    if(this.#remote!==remote||this.#host().readOnly||!this.choiceCurrent(choice)||ownsInput&&!ownsInput())throw Error('画布已变化，请重新选择位置。');
    return {...preview,requestId};
  }
  async previewInitialLayer(viewId:string,projection:GraphProjection):Promise<ProjectInitialLayer>{
    const remote=this.#remote,choice=this.choice();if(!remote)throw Error('项目服务尚未连接');
    const result=await remote.client.post<ProjectInitialLayer>('preview-initial-layer',{expectedRevision:remote.snapshot.revision,viewId,projection});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新打开图层编辑。');
    return result;
  }
  async previewLayerAction(viewId:string,initialPreviewId:string|undefined,action:LayerEditorAction,groupId?:string,ownsInput?:()=>boolean):Promise<ProjectLayerActionPreview>{
    const remote=this.#remote,choice=this.choice();if(!remote)throw Error('项目服务尚未连接');
    const requestId=crypto.randomUUID(),expectedRevision=remote.snapshot.revision;
    const intent={viewId,...(initialPreviewId?{initialPreviewId}:{}),...(groupId?{groupId}:{}),action};
    const {snapshot}=remote,{workspace}=this.#host();
    // New uninitialized views still need the authority's initial layer plan.
    // Confirmation, deletion and layout choices always use the reviewed path.
    if(remote.directLayers&&snapshot.capabilities?.directLayerEdit===true&&globalThis.crypto?.subtle&&
        workspace?.view.id===viewId&&Object.hasOwn(workspace.view,'authoredDisplay')&&isDirectLayerEdit(intent)){
      if(this.#host().readOnly||remote.pending||remote.pendingPlan||!matchesSnapshot(workspace,snapshot)||
        !this.#previewCurrent(choice,expectedRevision,ownsInput))throw Error('工作区已变化，请重新操作。');
      const preview:ProjectLayerActionPreview={direct:true,revision:expectedRevision,requestId,intent:structuredClone(intent),requiresConfirmation:[]};
      const expectedWorkspaceSha256=await snapshotSha256(snapshot);
      if(this.#remote!==remote||remote.snapshot!==snapshot||this.#host().workspace!==workspace||
        !this.#previewCurrent(choice,expectedRevision,ownsInput))throw Error('工作区已变化，请重新操作。');
      this.#directLayerPlans.set(preview,{plan:structuredClone(preview),expectedWorkspaceSha256,snapshot,workspace,choice,ownsInput});
      return preview;
    }
    const arrangement=action.type==='set-layout'?this.#arrangement(viewId):undefined;
    const preview=await remote.client.post<Omit<ReviewedLayerPlan,'requestId'>>('preview-layer-action',{expectedRevision,requestId,intent,...(arrangement&&{arrangement})});
    if(this.#remote!==remote||preview.revision!==expectedRevision||remote.snapshot.revision!==expectedRevision||
        !this.#previewCurrent(choice,preview.revision,ownsInput))throw Error('工作区已变化，请重新操作。');
    return {...preview,requestId};
  }
  async previewSchemaMigration(intent:ProjectSchemaMigrationPreview['intent']):Promise<ProjectSchemaMigrationPreview>{
    const remote=this.#remote,choice=this.choice();if(!remote)throw Error('项目服务尚未连接');
    const requestId=crypto.randomUUID();
    const preview=await remote.client.post<Omit<ProjectSchemaMigrationPreview,'requestId'>>('preview-schema-migration',{expectedRevision:remote.snapshot.revision,requestId,intent});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新检查影响。');
    return {...preview,requestId};
  }
  async previewRecordCreation(intent:RecordCreationIntent,ownsInput?:()=>boolean):Promise<ProjectRecordCreationPreview>{
    const remote=this.#remote,choice=this.choice(),current=this.#host().workspace;if(!remote)throw Error('项目服务尚未连接');
    const requestId=crypto.randomUUID();
    if(remote.directRecords&&remote.snapshot.capabilities?.directRecordCreation===true&&globalThis.crypto?.subtle){
      if(!current||this.#host().readOnly||remote.pending||remote.pendingPlan||!matchesSnapshot(current,remote.snapshot)||ownsInput&&!ownsInput())
        throw Error('工作区已变化，请重新操作。');
      const snapshot=remote.snapshot,capturedIntent=structuredClone(intent),expected=expectedRecordCreation(current,capturedIntent,requestId);
      const expectedWorkspaceSha256=await snapshotSha256(snapshot);
      if(this.#remote!==remote||remote.snapshot!==snapshot||this.#host().workspace!==current||this.#host().readOnly||
        !this.choiceCurrent(choice)||!matchesSnapshot(current,snapshot)||ownsInput&&!ownsInput())throw Error('工作区已变化，请重新操作。');
      const preview:ProjectRecordCreationPreview={direct:true,revision:snapshot.revision,requestId,intent:capturedIntent,
        record:expected.record,typeId:expected.record.typeId,...(expected.layerId?{layerId:expected.layerId}:{}),expectedWorkspaceSha256};
      this.#directRecordPlans.set(preview,{request:{direct:true,expectedRevision:snapshot.revision,requestId,expectedWorkspaceSha256,
        intent:structuredClone(capturedIntent),expected:structuredClone(expected)},publicPlan:structuredClone(preview),snapshot,workspace:current,choice,ownsInput});
      return preview;
    }
    if(ownsInput&&!ownsInput())throw Error('工作区已变化，请重新操作。');
    const preview=await remote.client.post<Omit<RecordCreationPlan,'requestId'>&{previewId:string}>('preview-record-creation',{expectedRevision:remote.snapshot.revision,requestId,intent});
    if(this.#remote!==remote||!this.choiceCurrent(choice)||ownsInput&&!ownsInput())throw Error('工作区已变化，请重新操作。');
    return {...preview,requestId};
  }
  // The canvas needs a verified baseline even if no relation matches.
  // Derive its candidates from that exact read, so a second request cannot
  // serve a different set of relations from the one the user will confirm.
  async verifiedCanvasTarget(source:string,target:string){
    const choice=this.choice();
    const baseline=await this.verifiedSnapshot();
    if(!this.choiceCurrent(choice)||!Array.isArray(baseline.relations))throw Error('工作区已变化，请重新选择。');
    const candidates=relationCandidatesFor(baseline.relations,[source,target],true);
    return {baseline,candidates};
  }
  async relationCandidates(participants:string[],canvas:boolean):Promise<RelationEntity[]>{
    const remote=this.#remote,choice=this.choice();if(!remote)throw Error('项目服务尚未连接');
    const result=await remote.client.post<RelationEntity[]>('relation-candidates',{expectedRevision:remote.snapshot.revision,participants,canvas});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新选择。');
    return result;
  }
  async commitRecordCreation(preview:ProjectRecordCreationPreview){
    if(preview.direct===true){
      const captured=this.#directRecordPlans.get(preview),remote=this.#remote;
      if(!captured||!sameValue(preview,captured.publicPlan)||!remote||remote.snapshot!==captured.snapshot||
        this.#host().workspace!==captured.workspace||!this.choiceCurrent(captured.choice)||!matchesSnapshot(captured.workspace,captured.snapshot)||
        captured.ownsInput&&!captured.ownsInput())throw Error('工作区已变化，请重新操作。');
      return this.#commitRemotePlan('commit-record-creation',captured.request,preview.revision,
        workspace=>verifyDirectRecordCreation(workspace,captured.request));
    }
    return this.#commitRemotePlan('commit-record-creation',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  async previewRelationCreation(intent:ProjectRelationCreationIntent):Promise<ProjectRelationCreationPreview>{
    const remote=this.#remote,choice=this.choice();if(!remote)throw Error('项目服务尚未连接');
    const requestId=crypto.randomUUID();
    const preview=await remote.client.post<Omit<ProjectRelationCreationPreview,'requestId'>>('preview-relation-creation',{expectedRevision:remote.snapshot.revision,requestId,intent});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新操作。');
    return {...preview,requestId};
  }
  async commitRelationCreation(preview:ProjectRelationCreationPreview){
    return this.#commitRemotePlan('commit-relation-creation',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  async previewPositionOffset(intent:ProjectPositionOffsetIntent,ownsInput?:()=>boolean):Promise<ProjectPositionOffsetPreview>{
    const remote=this.#remote,choice=this.choice();if(!remote)throw Error('项目服务尚未连接');
    const requestId=crypto.randomUUID();
    const current=this.#host().workspace,snapshot=remote.snapshot;
    if(remote.directOffsets&&snapshot.capabilities?.directPositionOffset===true&&globalThis.crypto?.subtle){
      if(!current||this.#host().readOnly||!this.#previewCurrent(choice,snapshot.revision,ownsInput)||!matchesPositionSnapshot(current,snapshot))
        throw Error('工作区已变化，请重新移动。');
      const captured=structuredClone(intent),positions=directPositionTargets(current,captured,remote.directOffsetFreeze&&snapshot.capabilities?.directPositionOffsetFreeze===true);
      if(positions){
        const expectedWorkspaceSha256=await snapshotSha256(snapshot);
        if(this.#remote!==remote||remote.snapshot!==snapshot||this.#host().workspace!==current||this.#host().readOnly||
          !this.#previewCurrent(choice,snapshot.revision,ownsInput)||!matchesPositionSnapshot(current,snapshot))
          throw Error('工作区已变化，请重新移动。');
        const preview:ProjectPositionOffsetPreview={direct:true,revision:snapshot.revision,requestId,intent:captured,positions,requiresConfirmation:[],expectedWorkspaceSha256};
        this.#directOffsetPlans.set(preview,{request:{direct:true,expectedRevision:snapshot.revision,requestId,expectedWorkspaceSha256,intent:structuredClone(captured)},
          publicPlan:structuredClone(preview),snapshot,workspace:current,choice,ownsInput});
        return preview;
      }
    }
    const arrangement=this.#arrangement(intent.viewId);
    const preview=await remote.client.post<Omit<Extract<ProjectPositionOffsetPreview,{previewId:string}>,'requestId'>>('preview-position-offset',{expectedRevision:remote.snapshot.revision,requestId,intent,...(arrangement&&{arrangement})});
    if(this.#remote!==remote||!this.#previewCurrent(choice,preview.revision,ownsInput))throw Error('工作区已变化，请重新移动。');
    return {...preview,requestId};
  }
  async commitPositionOffset(preview:ProjectPositionOffsetPreview,confirmManualLayout=false){
    if(preview.direct===true){
      const captured=this.#directOffsetPlans.get(preview),remote=this.#remote;
      if(!captured||!sameValue(preview,captured.publicPlan)||!remote||remote.snapshot!==captured.snapshot||
        this.#host().workspace!==captured.workspace||this.#host().readOnly||!this.#previewCurrent(captured.choice,preview.revision,captured.ownsInput)||
        !matchesPositionSnapshot(captured.workspace,captured.snapshot))throw Error('工作区已变化，请重新移动。');
      return this.#commitRemotePlan('commit-position-offset',captured.request,preview.revision,workspace=>{
        verifyDirectPositionOffset(workspace,captured.request.intent);
        const host=this.#host(),choice=captured.choice;
        if(this.#remote!==remote||remote.snapshot!==captured.snapshot||host.workspace!==captured.workspace||host.readOnly||
          host.sessionId!==choice.sessionId||host.cacheKey!==choice.cacheKey||host.revision!==choice.revision||
          (captured.ownsInput?!captured.ownsInput():host.draftRevision!==choice.draftRevision)||!matchesPositionSnapshot(captured.workspace,captured.snapshot))
          throw Error('项目或输入已变化，请保留输入并核对结果。');
      });
    }
    return this.#commitRemotePlan('commit-position-offset',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent,confirmManualLayout},preview.revision);
  }
  async previewDisplayMove(viewId:string,operation:NodeDisplayMoveOp):Promise<ProjectDisplayMovePreview>{
    const remote=this.#remote,choice=this.choice();if(!remote)throw Error('项目服务尚未连接');
    const requestId=crypto.randomUUID(),intent={viewId,operation};
    const arrangement=this.#arrangement(viewId);
    const preview=await remote.client.post<Omit<ProjectDisplayMovePreview,'requestId'>>('preview-display-move',{expectedRevision:remote.snapshot.revision,requestId,intent,...(arrangement&&{arrangement})});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新预览移动。');
    return {...preview,requestId};
  }
  async commitDisplayMove(preview:ProjectDisplayMovePreview,confirmManualLayout=false){
    return this.#commitRemotePlan('commit-display-move',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent,confirmManualLayout},preview.revision);
  }
  async schemaImpact(typeId:string,removed:string[]):Promise<{impacts:SchemaStyleImpact[];uninspectable:string[]}>{
    const remote=this.#remote,choice=this.choice();if(!remote)throw Error('项目服务尚未连接');
    const result=await remote.client.post<{impacts:SchemaStyleImpact[];uninspectable:string[]}>('schema-impact',{expectedRevision:remote.snapshot.revision,typeId,removed});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新检查影响。');
    return result;
  }
  async commitSchemaMigration(preview:ProjectSchemaMigrationPreview){
    return this.#commitRemotePlan('commit-schema-migration',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  async commitLayerVisibility(viewId:string,action:Extract<LayerEditorAction,{type:'visibility'}>){
    const remote=this.#remote;if(!remote)throw Error('项目服务尚未连接');
    const expectedRevision=remote.snapshot.revision;
    return this.#commitRemotePlan('commit-layer-visibility',{expectedRevision,requestId:crypto.randomUUID(),intent:{viewId,action}},expectedRevision);
  }
  async commitLayerAction(preview:ProjectLayerActionPreview,confirmManualLayout=false){
    const captured=this.#directLayerPlans.get(preview);
    if(captured||preview.direct===true){
      if(!captured||confirmManualLayout||!sameValue(preview,captured.plan)||this.#remote?.snapshot!==captured.snapshot||
        this.#host().workspace!==captured.workspace||!matchesSnapshot(captured.workspace,captured.snapshot)||
        !this.#previewCurrent(captured.choice,captured.plan.revision,captured.ownsInput))throw Error('工作区已变化，请重新操作。');
      const {intent,requestId,revision}=captured.plan;
      return this.#commitRemotePlan('commit-layer-action',{direct:true,expectedRevision:revision,requestId,
        expectedWorkspaceSha256:captured.expectedWorkspaceSha256,intent},revision,workspace=>verifyDirectLayerEdit(workspace,intent));
    }
    return this.#commitRemotePlan('commit-layer-action',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent,confirmManualLayout},preview.revision);
  }
  async previewViewAction(input:{kind:'remove-layer';viewId:string;layerId:string;config:unknown}|{kind:'move-display';viewId:string;operation:unknown}):Promise<{blockers?:string[];removal?:ProjectLayerRemovalSummary;move?:ReturnType<typeof previewNodeDisplayMove>}>{
    const remote=this.#remote,choice=this.choice();if(!remote)throw Error('项目服务尚未连接');
    const result=await remote.client.post<{blockers?:string[];removal?:ProjectLayerRemovalSummary;move?:ReturnType<typeof previewNodeDisplayMove>}>('preview-view-action',{...input,expectedRevision:remote.snapshot.revision});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新预览。');
    return result;
  }
  async commitCanvasNode(preview:ProjectCanvasNodePreview):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    if(preview.direct===true){
      const captured=this.#directCanvasPlans.get(preview),remote=this.#remote;
      if(!captured||!sameValue(preview,captured.publicPlan)||!remote||remote.snapshot!==captured.snapshot||
        this.#host().workspace!==captured.workspace||!this.choiceCurrent(captured.choice)||!matchesSnapshot(captured.workspace,captured.snapshot)||
        captured.ownsInput&&!captured.ownsInput())
        throw Error('画布已变化，请重新选择位置。');
      const expected=captured.publicPlan;
      return this.#commitRemotePlan('commit-canvas-node',captured.request,preview.revision,
        workspace=>verifyDirectCanvasNode(workspace,captured.request,expected));
    }
    return this.#commitRemotePlan('commit-canvas-node',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  async previewInstanceImport(content:unknown):Promise<ProjectInstanceImportPreview>{
    const remote=this.#remote,host=this.#host();if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    const result=await remote.client.post<Omit<ProjectInstanceImportPreview,'requestId'>>('preview-instance-import',
      {intent:{content},requestId,expectedRevision:remote.snapshot.revision});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新预览。');
    return {...result,requestId};
  }
  /** Accepted field values need no user decision. Only opt in on a
   * connection that negotiated the operation and still advertises it. */
  async publishFieldInput(intent:FieldIntent,ownsInput?:()=>boolean){
    const remote=this.#remote;
    if(ownsInput&&!ownsInput())throw Error('工作区已变化，请重新操作。');
    if(ownsInput&&remote?.directFields&&remote.snapshot.capabilities?.directFieldIntent===true){
      const expectedRevision=remote.snapshot.revision;
      return this.#commitRemotePlan('commit-field-intent',
        {expectedRevision,requestId:crypto.randomUUID(),intent,direct:true},expectedRevision);
    }
    const preview=await this.previewFieldIntent(intent,ownsInput);
    if(ownsInput&&!ownsInput())throw Error('工作区已变化，请重新操作。');
    return this.commitFieldIntent(preview);
  }
  async previewFieldIntent(intent:FieldIntent,ownsInput?:()=>boolean):Promise<ProjectFieldIntentPreview>{
    const remote=this.#remote,host=this.#host();if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    const result=await remote.client.post<Omit<ProjectFieldIntentPreview,'requestId'>>('preview-field-intent',{intent,requestId,expectedRevision:remote.snapshot.revision});
    if(this.#remote!==remote||!this.#previewCurrent(choice,result.revision,ownsInput))throw Error('工作区已变化，请重新操作。');
    return {...result,requestId};
  }
  async commitFieldIntent(preview:ProjectFieldIntentPreview):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    return this.#commitRemotePlan('commit-field-intent',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  /** The form can allocate a new ID locally. Keep the request private so
   * changing a draft or supplying a different ID cannot redirect the write. */
  async prepareSourceCreation(title:string,location:string){
    const remote=this.#remote,choice=this.choice(),current=this.#host().workspace;
    if(!remote||!current||this.#host().readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const intent:SourceCreationRequest['intent']={kind:'source-save',value:{title,locator:'uri',location}};
    if(!remote.directSources||remote.snapshot.capabilities?.directSourceCreation!==true||!globalThis.crypto?.subtle){
      const preview=await this.previewSourceAuthoring(intent);
      const id=preview.summary.sourceId;if(!id)throw Error('来源身份不可用');
      return Object.freeze({id,commit:()=>this.commitSourceAuthoring(preview)});
    }
    const snapshot=remote.snapshot,requestId=crypto.randomUUID();
    const expectedWorkspaceSha256=await snapshotSha256(snapshot);
    const request={direct:true,expectedRevision:snapshot.revision,requestId,expectedWorkspaceSha256,intent};
    return Object.freeze({id:`source:${requestId}`,commit:async()=>{
      if(this.#remote!==remote||remote.snapshot!==snapshot||this.#host().workspace!==current||
        !this.choiceCurrent(choice)||!matchesSnapshot(current,snapshot))throw Error('工作区已变化，请重新操作。');
      return this.#commitRemotePlan('commit-source-authoring',request,snapshot.revision,
        workspace=>verifyDirectSourceCreation(workspace,request));
    }});
  }
  async previewSourceAuthoring(intent:SourceAuthoringIntent):Promise<ProjectSourceAuthoringPreview>{
    const remote=this.#remote,host=this.#host();if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    const result=await remote.client.post<Omit<ProjectSourceAuthoringPreview,'requestId'>>('preview-source-authoring',{intent,requestId,expectedRevision:remote.snapshot.revision});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('工作区已变化，请重新操作。');
    return {...result,requestId};
  }
  async commitSourceAuthoring(preview:ProjectSourceAuthoringPreview):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    return this.#commitRemotePlan('commit-source-authoring',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  async commitInstanceImport(preview:ProjectInstanceImportPreview):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    return this.#commitRemotePlan('commit-instance-import',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  async previewLiveStyle(intent:LiveStyleIntent,groupId:string,ownsInput:()=>boolean):Promise<ProjectLiveStylePreview>{
    const remote=this.#remote,host=this.#host();if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    const result=await remote.client.post<{unchanged:true;revision:number}|Omit<Extract<ProjectLiveStylePreview,{unchanged:false}>,'requestId'>>('preview-live-style',
      {intent,groupId,requestId,expectedRevision:remote.snapshot.revision});
    // A later queued style input may advance the draft revision while the
    // authority verifies this exact property. Keep the full workspace fence.
    const current=this.#host();
    if(this.#remote!==remote||!this.#workspaceCurrent(choice,current)||current.readOnly||remote.pending||remote.pendingPlan||
      current.workspace?.view.id!==intent.operation.viewId||result.revision!==remote.snapshot.revision||!ownsInput())
      throw Error('工作区已变化，请重新操作。');
    return result.unchanged?result:{...result,requestId};
  }
  async commitLiveStyle(preview:Extract<ProjectLiveStylePreview,{unchanged:false}>):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    return this.#commitRemotePlan('commit-live-style',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  async previewContext(intent:ContextIntent,groupId?:string,before?:unknown,ownsInput?:()=>boolean):Promise<ProjectContextPreview>{
    const remote=this.#remote,host=this.#host();if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    const result=await remote.client.post<Omit<ProjectContextPreview,'requestId'>>('preview-context',
      {intent,...(groupId?{groupId}:{}),...(before!==undefined?{before}:{}),requestId,expectedRevision:remote.snapshot.revision});
    if(this.#remote!==remote||!this.#previewCurrent(choice,result.revision,ownsInput))throw Error('工作区已变化，请重新预览。');
    return {...result,requestId};
  }
  async commitContext(preview:ProjectContextPreview):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    if(!preview.previewId||!preview.intent||preview.unchanged)throw Error('专题预览不可提交');
    return this.#commitRemotePlan('commit-context',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  async previewCanvasLink(intent:CanvasLinkIntent,automatic?:{ownsInput:()=>boolean}):Promise<ProjectCanvasLinkPreview>{
    const remote=this.#remote,host=this.#host();if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    if(automatic&&remote.directLinks&&remote.snapshot.capabilities?.directCanvasLink===true&&globalThis.crypto?.subtle&&!host.pendingDraft){
      const current=host.workspace,snapshot=remote.snapshot;
      if(!matchesSnapshot(current,snapshot)||!automatic.ownsInput())throw Error('项目或选择已变化，请重新选择两端。');
      const captured=structuredClone(intent);
      const plan=planWorkspaceLink(current,captured,requestId);
      if(plan){
        const expectedWorkspaceSha256=await snapshotSha256(snapshot);
        if(this.#remote!==remote||remote.snapshot!==snapshot||this.#host().workspace!==current||this.#host().readOnly||
          !this.choiceCurrent(choice,true)||!matchesSnapshot(current,snapshot)||!automatic.ownsInput())
          throw Error('项目或选择已变化，请重新选择两端。');
        const preview:ProjectCanvasLinkPreview={revision:snapshot.revision,requiresDetails:false,direct:true,requestId,intent:captured,expectedWorkspaceSha256};
        this.#directLinkPlans.set(preview,{request:{direct:true,expectedRevision:snapshot.revision,requestId,expectedWorkspaceSha256,intent:structuredClone(captured)},
          publicPlan:structuredClone(preview),snapshot,workspace:current,choice,ownsInput:automatic.ownsInput});
        return preview;
      }
    }
    const result=await remote.client.post<{revision:number;requiresDetails:true;roles:Record<string,string[]>}|{revision:number;requiresDetails:false;previewId:string;intent:CanvasLinkIntent}>('preview-canvas-link',
      {intent,requestId,expectedRevision:remote.snapshot.revision});
    if(this.#remote!==remote||!this.choiceCurrent(choice)||automatic&&!automatic.ownsInput())throw Error('项目或选择已变化，请重新选择两端。');
    return result.requiresDetails?result:{...result,requestId};
  }
  async commitCanvasLink(preview:Extract<ProjectCanvasLinkPreview,{requiresDetails:false}>):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    if(preview.direct===true){
      const captured=this.#directLinkPlans.get(preview),remote=this.#remote;
      if(!captured||!sameValue(preview,captured.publicPlan)||!remote||remote.snapshot!==captured.snapshot||
        this.#host().workspace!==captured.workspace||this.#host().readOnly||!this.choiceCurrent(captured.choice,true)||
        !matchesSnapshot(captured.workspace,captured.snapshot)||!captured.ownsInput())
        throw Error('项目或选择已变化，请重新选择两端。');
      return this.#commitRemotePlan('commit-canvas-link',captured.request,preview.revision,workspace=>{
        verifyDirectCanvasLink(workspace,captured.request);
        const host=this.#host(),choice=captured.choice;
        if(this.#remote!==remote||remote.snapshot!==captured.snapshot||host.workspace!==captured.workspace||host.readOnly||host.pendingDraft||
          host.sessionId!==choice.sessionId||host.cacheKey!==choice.cacheKey||host.revision!==choice.revision||host.draftRevision!==choice.draftRevision||
          !matchesSnapshot(captured.workspace,captured.snapshot)||!captured.ownsInput())
          throw Error('项目或输入已变化，请保留输入并核对结果。');
      });
    }
    const input={previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent};
    return this.#commitRemotePlan('commit-canvas-link',input,preview.revision);
  }
  async previewRelationReference(intent:RelationReferenceIntent):Promise<ProjectRelationReferencePreview>{
    const remote=this.#remote,host=this.#host();if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    const result=await remote.client.post<Omit<ProjectRelationReferencePreview,'requestId'>>('preview-relation-reference',
      {intent,requestId,expectedRevision:remote.snapshot.revision});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('项目或选择已变化，请重新选择关系。');
    return {...result,requestId};
  }
  async commitRelationReference(preview:ProjectRelationReferencePreview):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    return this.#commitRemotePlan('commit-relation-reference',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  async previewFusion(intent:RecordFusionOperation):Promise<ProjectFusionPreview>{
    const remote=this.#remote,host=this.#host();if(!remote||!host.workspace||host.readOnly||remote.pending||remote.pendingPlan)throw Error('当前项目尚未准备好');
    const choice=this.choice(),requestId=crypto.randomUUID();
    const result=await remote.client.post<Omit<ProjectFusionPreview,'requestId'>>('preview-fusion',
      {intent,requestId,expectedRevision:remote.snapshot.revision});
    if(this.#remote!==remote||!this.choiceCurrent(choice))throw Error('项目或选择已变化，请重新比较。');
    return {...result,requestId};
  }
  async commitFusion(preview:ProjectFusionPreview):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    return this.#commitRemotePlan('commit-fusion',{previewId:preview.previewId,expectedRevision:preview.revision,requestId:preview.requestId,intent:preview.intent},preview.revision);
  }
  cutSelection(){
    return this.#remote?.cut?.selection??null;
  }
  #invalidateRemoteCut(path:string){const remote=this.#remote;if(!remote)return;remote.invalidation=(remote.invalidation??Promise.resolve()).then(async()=>{await remote.client.post(path,{});}).catch(error=>{remote.invalidationError=error;});}
  async #waitRemoteInvalidation(){const remote=this.#remote;if(!remote)return;await remote.invalidation;if(remote.invalidationError)throw Error('无法确认剪切状态，请恢复连接后重试。');}
  cancelCutPreview(){if(this.#remote?.cut)delete this.#remote.cut.preview;this.#invalidateRemoteCut('cancel-cut-preview');}
  cancelCut(){if(this.#cutUncertain)throw Error('粘贴结果尚未确认，请重新打开项目。');if(this.#remote){this.#remote.cut=undefined;this.#invalidateRemoteCut('cancel-cut');}}
  async markCut(viewId:string,displayIds:readonly string[],selectionKey:string){
    if(this.#remote){
      const remote=this.#remote,host=this.#host(),choice=this.choice();
      await this.#waitRemoteInvalidation();
      if(remote.pending||remote.pendingPlan)throw new ProjectEditOutcomeError('unknown');
      if(!host.workspace||host.readOnly||host.workspace.view.id!==viewId||host.selectionKey?.()!==selectionKey||!matchesSnapshot(host.workspace,remote.snapshot))throw Error('项目或选择已变化，请重新剪切。');
      const selection=await remote.client.post<CutClipboardSelection>('mark-cut',{expectedRevision:remote.snapshot.revision,viewId,displayIds});
      if(!this.choiceCurrent(choice)||this.#host().selectionKey?.()!==selectionKey)throw Error('项目或选择已变化，请重新剪切。');
      remote.cut={selection};return selection;
    }
    throw Error('项目服务尚未连接');
  }
  async previewCut(viewId:string,targets:readonly CutPasteTarget[],removeTransitions:readonly string[]=[]):Promise<CutPastePreview>{
    if(this.#remote){
      const remote=this.#remote,host=this.#host(),choice=this.choice(),requestId=crypto.randomUUID();
      await this.#waitRemoteInvalidation();
      if(!remote.cut||!host.workspace||host.workspace.view.id!==viewId)throw Error('请先剪切节点显示。');
      if(remote.pending||remote.pendingPlan)throw new ProjectEditOutcomeError('unknown');
      const result=await remote.client.post<Omit<CutPastePreview,'token'>&{previewId:string;revision:number;intent:unknown}>('preview-cut',
        {expectedRevision:remote.snapshot.revision,requestId,targetViewId:viewId,targets,removeTransitions});
      if(!this.choiceCurrent(choice)||this.#remote!==remote)throw Error('工作区已变化，请重新预览。');
      const token={previewId:result.previewId,expectedRevision:result.revision,requestId,intent:result.intent};remote.cut.preview=token;
      return {...result,token};
    }
    throw Error('项目服务尚未连接');
  }
  async confirmCut(viewId:string,preview:CutPastePreview,selectionKey:string,confirmManualLayout=false):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    if(this.#remote){
      const remote=this.#remote,host=this.#host(),current=host.workspace,cut=remote.cut;
      await this.#waitRemoteInvalidation();
      if(!cut||!current||current.view.id!==viewId||cut.preview!==preview.token||host.selectionKey?.()!==selectionKey)throw Error('工作区或选择已变化，请重新预览；剪切标记仍然保留。');
      if(remote.pending||remote.pendingPlan)throw new ProjectEditOutcomeError('unknown');
      try{
        const result=await this.#commitRemotePlan('commit-cut',{...preview.token,confirmManualLayout},remote.snapshot.revision);remote.cut=undefined;return result;
      }catch(error){if(error instanceof ProjectEditOutcomeError)this.#cutUncertain=true;throw error;}
    }
    throw Error('项目服务尚未连接');
  }
  #checkpointClient(){
    const remote=this.#remote,host=this.#host();
    if(!remote||!host.workspace||host.pendingDraft||remote.pending||remote.pendingPlan)throw Error('请先处理当前输入');
    return remote;
  }
  async listCheckpoints(){return this.#checkpointClient().client.get<ProjectCheckpointInfo[]>('checkpoints');}
  async createCheckpoint(name:string){const remote=this.#checkpointClient();return remote.client.post<ProjectCheckpointInfo>('checkpoint-create',
    {expectedRevision:remote.snapshot.revision,requestId:crypto.randomUUID(),name});}
  async importCheckpoint(input:Uint8Array){
    this.#checkpointClient();const {client,snapshot}=await ProjectClient.open(input);
    return {href:`?project-session=${encodeURIComponent(client.sessionId)}`,name:snapshot.name};
  }
  async exportCheckpoint(id:string,expectedRevision?:number){return this.#checkpointClient().client.postBytes('checkpoint-export',{id,...(expectedRevision===undefined?{}:{expectedRevision})});}
  async previewCheckpoint(id:string){const remote=this.#checkpointClient();return remote.client.post<ProjectCheckpointPreview>('checkpoint-preview',{id,expectedRevision:remote.snapshot.revision});}
  async restoreCheckpoint(preview:ProjectCheckpointPreview){
    const remote=this.#checkpointClient(),result=await remote.client.post<{sessionId:string;name:string}>('checkpoint-restore',{id:preview.id,expectedRevision:preview.revision});
    return {href:`?project-session=${encodeURIComponent(result.sessionId)}`,name:result.name};
  }
  async syncCurrent(key=this.#host().cacheKey):Promise<void>{
    this.#assertEditOutcome();
    const h=this.#host();if(!h.workspace||h.cacheKey!==key)throw Error('工作区已切换，请重新操作');
    if(!this.#remote)throw Error('项目服务尚未连接');
    if(this.#remote.pending||this.#remote.pendingPlan)throw new ProjectEditOutcomeError('unknown');
    if(!matchesSnapshot(h.workspace,this.#remote.snapshot))throw Error('工作区与项目服务不一致，请保留输入');
  }
  async activateHistory():Promise<ProjectHistoryState>{
    const host=this.#host(),workspace=host.workspace,key=host.cacheKey;
    if(!workspace||host.readOnly)throw Error('当前工作区不能使用统一操作历史');
    if(this.#remote){
      if(!matchesSnapshot(workspace,this.#remote.snapshot))throw Error('工作区与项目服务不一致，请保留输入');
      return this.historyState()!;
    }
    throw Error('请连接本机项目服务');
  }
  /** The prior receipt can confirm this exact focus. The next write still
   * checks its revision, focus owner and target set at the authority. */
  async canCancelGroup(groupId:string):Promise<boolean>{
    this.#assertEditOutcome();
    if(this.#remote){
      if(confirmsEditGroup(this.#remote.snapshot,groupId))return true;
      try{await this.#remote.client.preview({expectedRevision:this.#remote.snapshot.revision,requestId:crypto.randomUUID(),action:{kind:'edit',groupId,cancelGroup:true,operations:[]}});return true;}
      catch(error){if(error instanceof Error&&error.message==='history group is no longer current')return false;throw error;}
    }
    throw Error('项目服务尚未连接');
  }
  async edit(action:HistoryAction,canCommit?:()=>boolean):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    if(this.#remote){
      const remote=this.#remote,host=this.#host(),current=host.workspace;
      if(remote.pending||remote.pendingPlan)throw new ProjectEditOutcomeError('unknown');
      if(!current||host.readOnly||this.#editing||!matchesSnapshot(current,remote.snapshot))throw Error('工作区与项目服务不一致，请保留输入');
      if(canCommit&&!canCommit())throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
      this.#editing=true;this.#mutation++;
      let received:RemoteHistoryRequest|undefined,published=false;
      try{
        const encoded=new CommitWorkspaceText('projection');
        const {request,result}=await remote.client.commitAction(action,remote.snapshot,encoded);
        received=request;published=result.status==='committed';
        const workspace=selectWorkspaceView(await remote.reader.consume(result,encoded,graphCandidate(current,remote.snapshot,result)),current.view.id);
        if(this.#remote!==remote)throw Error('项目会话已变化');
        remote.client.acknowledge('commit',request,encoded);remote.snapshot=result;remote.name=result.name;
        if(published)rememberEdit(result.projectId,remote.client.sessionId,result.revision);
        return {state:this.historyState()!,workspace};
      }catch(error){
        const pending=error instanceof ProjectResultUnknown?error.request:received;
        if(pending){
          remote.pending=pending;
          const outcome=published?'committed':'unknown';
          this.#host().outcome(outcome);
          throw new ProjectEditOutcomeError(outcome,true);
        }
        throw error;
      }
      finally{this.#editing=false;}
    }
    throw Error('项目服务尚未连接');
  }
  async verifiedSnapshot():Promise<Readonly<Record<string,unknown>>>{
    if(this.#remote){
      const remote=this.#remote,host=this.#host(),current=host.workspace;
      if(remote.pending||remote.pendingPlan)throw new ProjectEditOutcomeError('unknown');
      if(!current||host.readOnly||!matchesSnapshot(current,remote.snapshot))throw Error('工作区已变化，请重新预览');
      const before=await remote.client.snapshot();
      if(before.revision!==remote.snapshot.revision||!sameValue(before.workspace,remote.snapshot.workspace))throw Error('工作区已变化，请重新预览');
      if(this.#remote!==remote)throw Error('项目会话已变化');
      return structuredClone(before.workspace);
    }
    throw Error('项目服务尚未连接');
  }
  /** Adopt a verified current history pair only while this exact client remains unchanged. */
  async refreshCurrent(canAdopt:()=>boolean):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    if(this.#remote){
      const remote=this.#remote,current=this.#host().workspace,choice=this.choice();
      if(!current||this.#editing||remote.pending||remote.pendingPlan||!canAdopt())throw Error('请先处理尚未生效的输入，草稿仍然保留。');
      const snapshot=await remote.client.snapshot();
      if(this.#remote!==remote||!this.choiceCurrent(choice,true)||!canAdopt())throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
      const captured=await remote.reader.open(snapshot);
      const workspace=selectWorkspaceView(captured.workspace,current.view.id);
      if(this.#remote!==remote||!this.choiceCurrent(choice,true)||!canAdopt())throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
      remote.snapshot=captured.snapshot;remote.name=captured.snapshot.name;return {state:this.historyState()!,workspace};
    }
    throw Error('项目服务尚未连接');
  }
  /** Resolve only this host's interrupted request while preserving the caller's unchanged draft. */
  async recoverEditOutcome(canAdopt:()=>boolean,targets:readonly RecoveryTarget[]=[],activeBlockedSourceFields:readonly {id:string;field:string;desired?:DesiredField}[]=[],activeBlockedEntities:readonly {kind:'record'|'relation';id:string;fields:readonly string[];desired?:readonly DesiredField[]}[]=[]):Promise<{state:ProjectHistoryState;workspace:Workspace;outcome:'committed'|'not-committed';focusContinues:boolean;previewExpired?:boolean;superseded?:boolean}>{
    if(this.#remote){
      const remote=this.#remote,current=this.#host().workspace,pending=remote.pending,plan=remote.pendingPlan,client=remote.client;
      if(!current||this.#editing||!pending&&!plan||!canAdopt())throw Error('项目或输入已变化，草稿仍然保留。');
      this.#editing=true;
      try{
        let result:RemoteCommitResult;
        try{result=pending?await client.commit(pending):await client.commitPlan(plan!.path,plan!.request);}
        catch(error){
          if(pending&&error instanceof ProjectHistoryNotCommitted){
            if(error.projectId!==remote.snapshot.projectId)throw Error('无法核对原项目，请保留输入。');
            const latest=await client.snapshot();
            if(latest.projectId!==error.projectId||latest.revision<error.revision)throw Error('无法核对原修订，请保留输入。');
            // Run all the same draft and session checks as an unchanged
            // reply. Only acknowledge after the new workspace is valid.
            result={...latest,status:'unchanged'};
          }else{
            if(!(error instanceof ProjectPlanExpired)||!plan)throw error;
            const fresh=client.resumedPending?await client.freshClient():client;
            const snapshot=await fresh.snapshot();
            if(this.#remote!==remote||!canAdopt())throw Error('项目或输入已变化，草稿仍然保留。');
            const captured=await remote.reader.open(snapshot);
            const workspace=selectWorkspaceView(captured.workspace,current.view.id);
            if(this.#remote!==remote||!canAdopt())throw Error('项目或输入已变化，草稿仍然保留。');
            client.acknowledge(plan.path,plan.request);
            remote.client=fresh;remote.snapshot=captured.snapshot;remote.name=captured.snapshot.name;remote.pendingPlan=undefined;
            return {state:this.historyState()!,workspace,outcome:'not-committed',focusContinues:false,previewExpired:
              !usesDirectCommit(plan.path,(plan.request as {direct?:boolean}).direct===true)};
          }
        }
        if(this.#remote!==remote||!canAdopt())throw Error('项目或输入已变化，草稿仍然保留。');
        const later=result.status==='committed'?result.receipt?.committedRevision!==result.revision:result.revision!==(pending?.expectedRevision??(plan!.request as {expectedRevision?:number}).expectedRevision);
        const directNode=plan?.path==='commit-canvas-node'&&(plan.request as {direct?:boolean}).direct===true;
        const directRecord=plan?.path==='commit-record-creation'&&(plan.request as {direct?:boolean}).direct===true;
        const directLink=plan?.path==='commit-canvas-link'&&(plan.request as {direct?:boolean}).direct===true;
        const directSource=plan?.path==='commit-source-authoring'&&(plan.request as {direct?:boolean}).direct===true;
        const directOffset=plan?.path==='commit-position-offset'&&(plan.request as {direct?:boolean}).direct===true;
        if(later&&(targets.length||activeBlockedSourceFields.length||activeBlockedEntities.length||directNode||directRecord||directLink||directSource||directOffset))throw Error('其他操作已修改工作区，请保留输入并检查冲突。');
        const captured=await remote.reader.open(result);
        const workspace=selectWorkspaceView(captured.workspace,current.view.id);
        if(!later&&result.status==='committed'&&directNode)
          verifyDirectCanvasNode(workspace,plan.request as {requestId:string;intent:CanvasNodePlan['intent']});
        if(!later&&result.status==='committed'&&directRecord)
          verifyDirectRecordCreation(workspace,plan.request as {intent:RecordCreationIntent;expected:RecordCreationExpected});
        if(!later&&result.status==='committed'&&directLink)
          verifyDirectCanvasLink(workspace,plan.request as {requestId:string;intent:CanvasLinkIntent});
        if(!later&&result.status==='committed'&&directSource)
          verifyDirectSourceCreation(workspace,plan.request as SourceCreationRequest);
        if(!later&&result.status==='committed'&&directOffset)
          verifyDirectPositionOffset(workspace,(plan.request as {intent:ProjectPositionOffsetIntent}).intent);
        const fresh=client.resumedPending?await client.freshClient():client;
        if(fresh!==client){const checked=await fresh.snapshot();if(checked.revision!==result.revision||!sameValue(checked.workspace,result.workspace))throw Error('项目再次发生变化，请保留输入并重新核对。');}
        if(this.#remote!==remote||!canAdopt())throw Error('项目或输入已变化，草稿仍然保留。');
        const fieldPlan=plan?.path==='commit-field-intent'?(plan.request as {intent?:FieldIntent}):undefined;
        const offsetPlan=directOffset?plan?.request as {intent?:ProjectPositionOffsetIntent}:undefined;
        const focusContinues=!client.resumedPending&&result.status==='committed'&&!later&&(!!pending&&pending.action.kind==='edit'&&!!pending.action.groupId&&!pending.action.cancelGroup||!!fieldPlan?.intent?.groupId||!!offsetPlan?.intent?.groupId);
        client.acknowledge(pending?'commit':plan!.path,pending??plan!.request);
        remote.client=fresh;remote.snapshot=captured.snapshot;remote.name=captured.snapshot.name;remote.pending=undefined;remote.pendingPlan=undefined;
        if(plan?.path==='commit-cut'){remote.cut=undefined;this.#cutUncertain=false;this.#cutUncertainOwner=undefined;}
        if(result.status==='committed')rememberEdit(result.projectId,fresh.sessionId,later?undefined:result.revision);
        return {state:this.historyState()!,workspace,outcome:result.status==='committed'?'committed':'not-committed',focusContinues,
          ...(later&&result.status==='committed'?{superseded:true}:{})};
      }finally{this.#editing=false;}
    }
    throw Error('项目服务尚未连接');
  }
  async open(bytes:Uint8Array,handle:ProjectPickerHandle|undefined,choice:ProjectChoice,fileName?:string):Promise<void>{
    if(this.#remote){
      this.#assertEditOutcome();this.#check(choice,true);
      const {client,snapshot}=await ProjectClient.open(bytes,fileName);
      this.#check(choice,true);
      await this.#host().adoptRemote(client,snapshot,snapshot.name,choice);
      await this.bindRemoteFile(client.sessionId,handle,bytes,fileName);
      return;
    }
    throw Error('请先连接本机项目服务');
  }
  /** Read the current source into an independent session. Recheck the choice
   * before and after file I/O, just as for the platform file picker. */
  async reopenSource(choice:ProjectChoice):Promise<void>{
    this.#assertEditOutcome();
    this.#check(choice,true);
    const file=this.#remote?.file;
    if(!file||!this.isActive())throw Error('请重新选择项目文件。');
    let source:File;
    try{source=await file.handle.getFile();}
    catch(error){
      if(error instanceof DOMException&&error.name==='NotFoundError'){
        file.issue='missing';
        throw Error('找不到原文件，请重新选择文件。');
      }
      throw Error('无法读取原文件，请检查文件权限或重新选择文件。');
    }
    await this.open(new Uint8Array(await source.arrayBuffer()),file.handle,choice,source.name);
  }
  requestWritePermission():Promise<boolean>{
    const file=this.#remote?.file;
    if(file&&!file.issue&&this.isActive())return file.handle.requestPermission?file.handle.requestPermission({mode:'readwrite'}).then(result=>result==='granted'):Promise.resolve(true);
    return Promise.resolve(false);
  }
  async save(choice:ProjectChoice,permission:Promise<boolean>):Promise<{saved:boolean;reason?:'changed'|'unconfirmed';backup?:string}>{
    if(this.#remote){
      const remote=this.#remote,file=remote.file;
      if(!file||file.issue||!this.isActive()||remote.snapshot.readOnly)throw Error('无法直接写回原文件，请下载项目副本');
      if(!await permission)throw Error('未获得文件写入权限，请下载项目副本');
      const host=this.#check(choice,true);
      if(remote.pending||remote.pendingPlan||!host.workspace||!matchesSnapshot(host.workspace,remote.snapshot))throw Error('项目状态尚未确认，请先检查输入');
      const snapshot=remote.snapshot;
      const output=await remote.client.export(snapshot.revision);
      const outputSha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',Uint8Array.from(output.bytes)))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
      this.#check(choice,true);
      const db=await openProjectBackupDatabase();
      try{
        const target=browserProjectFileTarget(file.handle,db);this.#check(choice,true);
        const result=await target.replaceWithChecks!(file.sha256,output.bytes);
        if(result.backup)file.backup=result.backup;
        if(result.status==='conflict'){
          file.issue=result.actual===null?'missing':'changed';
          throw new ProjectSourceChangedError(file.sha256,result.actual,result.backup);
        }
        file.sha256=outputSha;file.written=true;
        if(this.#remote!==remote||remote.file!==file)return {saved:false,reason:'unconfirmed',backup:result.backup};
        remote.sourceChanges=trackFileChanges(snapshot.workspace);remote.sourceName=snapshot.name;
        return this.choiceCurrent(choice,true)&&remote.snapshot.revision===output.revision?{saved:true,backup:result.backup}:{saved:false,reason:'changed',backup:result.backup};
      }catch(error){
        if(error instanceof ProjectWriteError){
          if(error.backup)file.backup=error.backup;
          if(error.outcome==='unknown')file.issue='unknown';
        }
        throw error;
      }
      finally{db.close();}
    }
    throw Error('项目服务尚未连接');
  }
  async download(choice:ProjectChoice,filename:string):Promise<void>{
    if(this.#remote){
      const remote=this.#remote,h=this.#check(choice,true);
      if(remote.pending||remote.pendingPlan||!h.workspace||!matchesSnapshot(h.workspace,remote.snapshot))throw Error('项目状态尚未确认，请先检查输入');
      const snapshot=remote.snapshot;
      const output=await remote.client.export(snapshot.revision);
      this.#check(choice,true);
      if(remote!==this.#remote||remote.snapshot.revision!==output.revision)throw Error('工作区在准备文件时发生变化，请重试');
      const url=URL.createObjectURL(new Blob([output.bytes.slice().buffer as ArrayBuffer],{type:'application/octet-stream'}));
      const anchor=document.createElement('a');anchor.href=url;anchor.download=filename;
      try{
        anchor.click();
        // A browser download is only a request. Never advance the original file's clean revision.
        remote.copy=trackProjectCopy(filename,snapshot.workspace);remote.copyName=remote.name;
      }finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
      return;
    }
    throw Error('项目服务尚未连接');
  }
  async downloadBackup(filename:string):Promise<void>{
    if(this.#remote){
      const file=this.#remote.file,backup=file?.backup;
      if(!backup||!this.isActive())throw Error('原文件备份不可用');
      const db=await openProjectBackupDatabase();let bytes:Uint8Array;
      try{bytes=await readProjectBackup(db,backup);}finally{db.close();}
      if(this.#remote?.file!==file||!this.isActive())throw Error('原文件已切换，请重新选择备份。');
      const url=URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer],{type:'application/octet-stream'}));
      const anchor=document.createElement('a');anchor.href=url;anchor.download=filename;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return;
    }
    throw Error('项目服务尚未连接');
  }
  dispose():void{this.#remote=undefined;this.#cutUncertain=false;this.#fileGeneration++;}

}


// A changed collection needs a fresh graph. Structural sharing from a
// verified delta is a cheap filter only, never the equality proof.
function graphCandidate(current:Workspace,base:RemoteProjectSnapshot,next:RemoteProjectSnapshot){
  const a=base.workspace,b=next.workspace;
  return a.records===b.records&&a.relations===b.relations&&a.sources===b.sources&&a.schema===b.schema?current:undefined;
}

// Read only from the just-decoded response. Validate in place, and never
// retain the borrowed configuration beyond this synchronous check.
function committedDisplay(workspace:Workspace,viewId:string){
  const view=workspace.viewEditors.find(item=>item.view.id===viewId)?.view;
  return view&&Object.hasOwn(view,'authoredDisplay')&&checkAuthoredDisplay(view.authoredDisplay)?view.authoredDisplay:undefined;
}

// This preflight reads only the existing projection and selected nodes. The
// authority repeats all planning and decides whether a direct edit is legal.
function matchesPositionSnapshot(workspace:Workspace,snapshot:RemoteProjectSnapshot):boolean{
  return sameOrderedJson(readExchange(workspace.exchangeState),snapshot.workspace);
}
function directPositionTargets(workspace:Workspace,intent:ProjectPositionOffsetIntent,allowFreeze=false):{id:string;position:{x:number;y:number}}[]|undefined{
  const {viewId,items,delta,groupId}=intent??{};
  if(typeof viewId!=='string'||!viewId.trim()||!Array.isArray(items)||!items.length||
    groupId!==undefined&&(typeof groupId!=='string'||!groupId.trim())||!delta||!Number.isFinite(delta.x)||!Number.isFinite(delta.y)||
    delta.x===0&&delta.y===0||!sameValue(delta,{x:delta.x,y:delta.y})||
    !sameValue(intent,{viewId,items,delta,...(Object.hasOwn(intent,'groupId')?{groupId}:{})}))return;
  const view=readExchange(workspace.exchangeState).views.find(item=>item.id===viewId);
  if(!view||!checkAuthoredDisplay(view.authoredDisplay))return;
  const config=view.authoredDisplay,spaces=inspectAuthoredLayerSpaces(config);
  if(spaces.issues.length||inspectAuthoredLayerDepths(config).issues.length)return;
  const needsFreeze=config.nodeDisplays.some(node=>!spaces.spaces.has(node.layerId));
  if(needsFreeze&&(!allowFreeze||config.nodeDisplays.some(node=>!node.position)))return;
  const byId=new Map(config.nodeDisplays.map(node=>[node.id,node])),byLayer=new Map<string,AuthoredViewNodeDisplay[]>();
  for(const node of config.nodeDisplays){const group=byLayer.get(node.layerId)??[];group.push(node);byLayer.set(node.layerId,group);}
  if(needsFreeze)for(const [id,nodes] of byLayer){
    const layer=config.layers.find(item=>item.id===id);
    if(!layer||authoredLayerLayoutMode(layer,nodes)!=='manual')return;
  }
  const selected=new Set<string>(),groups=new Map<string,{id:string;position:{x:number;y:number}}[]>();
  for(const item of items){
    const node=byId.get(item?.node?.id),point=item?.position;
    if(!node||selected.has(node.id)||!sameValue(node,item.node)||!point||!Number.isFinite(point.x)||!Number.isFinite(point.y)||
      !sameValue(item,{node:item.node,position:point}))return;
    const x=point.x+delta.x,y=point.y+delta.y;if(!Number.isFinite(x)||!Number.isFinite(y))return;
    selected.add(node.id);const group=groups.get(node.layerId)??[];group.push({id:node.id,position:{x,y}});groups.set(node.layerId,group);
  }
  for(const id of groups.keys()){
    const layer=config.layers.find(item=>item.id===id);
    if(!layer||authoredLayerLayoutMode(layer,byLayer.get(id))!=='manual')return;
  }
  return [...groups.values()].flat();
}

function verifyDirectLayerEdit(workspace:Workspace,{viewId,action}:LayerPlan['intent']):void{
  const config=committedDisplay(workspace,viewId);
  if(action.type==='add-node'){
    const {id,entityId,layerId}=action.display;
    const node=config?.nodeDisplays.find(item=>item.id===id);
    if(node&&node.entityId===entityId&&node.layerId===layerId)return;
  }else if(action.type==='add-layer'||action.type==='rename-layer'){
    const layer=config?.layers.find(item=>item.id===action.id);
    if(layer&&layer.name===action.name&&(action.type==='rename-layer'||
      layer.visible&&layer.mailuoLayoutMode===(action.autoLayout?'auto':'manual')))return;
  }
  throw Error('已提交图层无法核对，请保留输入。');
}

function verifyDirectPositionOffset(workspace:Workspace,intent:ProjectPositionOffsetIntent):void{
  const config=committedDisplay(workspace,intent.viewId);
  if(!config)throw Error('已提交坐标无法核对，请保留输入。');
  for(const item of intent.items){
    const expected={...item.node,fixed:true,position:{...item.node.position,x:item.position.x+intent.delta.x,y:item.position.y+intent.delta.y}};
    const actual=config.nodeDisplays.find(node=>node.id===item.node.id);
    if(!sameValue(actual,expected))throw Error('已提交坐标无法核对，请保留输入。');
  }
}
function verifyDirectSourceCreation(workspace:Workspace,request:SourceCreationRequest){
  const source=workspaceSource(workspace,`source:${request.requestId}`),{title,location}=request.intent.value;
  if(!source||source.title!==title.trim()||source.uri!==location.trim()||source.reviewStatus!=='unverified')
    throw Error('已提交来源无法核对，请保留输入。');
}

function verifyDirectRecordCreation(workspace:Workspace,request:{intent:RecordCreationIntent;expected:RecordCreationExpected}):void{
  const {intent,expected}=request,record=workspaceRecord(workspace,intent.recordId);
  const config=committedDisplay(workspace,intent.viewId),nodes=config?.nodeDisplays.filter(node=>node.entityId===intent.recordId)??[];
  if(!record||record.id!==expected.record.id||record.typeId!==expected.record.typeId||record.schemaVersion!==expected.record.schemaVersion||
    !sameValue(record.fields,expected.record.fields)||expected.layerId&&
    (nodes.length!==1||nodes[0]?.id!==expected.displayId||nodes[0]?.layerId!==expected.layerId)||
    !expected.layerId&&nodes.length!==0)throw Error('已提交节点无法核对，请保留输入。');
}

function verifyDirectCanvasNode(workspace:Workspace,request:{requestId:string;intent:CanvasNodePlan['intent']},expected?:CanvasNodePlan):void{
  const ids=canvasNodeRequestIds(request.requestId),recordId=ids('record'),displayId=ids('node-display');
  const target=request.intent.input.target,layerId=target.kind==='initial'?ids('layer'):target.layerId;
  const record=workspaceRecord(workspace,recordId),config=committedDisplay(workspace,request.intent.viewId);
  const node=config?.nodeDisplays.find(item=>item.id===displayId);
  if(!record||record.fields.name!==(request.intent.input.name.trim()||'未命名节点')||!node||node.entityId!==recordId||
    node.layerId!==layerId||node.fixed!==true||!sameValue(node.position,request.intent.input.position)||
    expected&&(expected.recordId!==recordId||expected.displayId!==displayId||expected.layerId!==layerId||
      record.typeId!==expected.typeId||!sameValue(record.fields,expected.record.fields)))
    throw Error('已提交节点无法核对，请保留输入。');
}

function verifyDirectCanvasLink(workspace:Workspace,request:{requestId:string;intent:CanvasLinkIntent}):void{
  const ids=canvasLinkRequestIds(request.requestId),intent=request.intent;
  const config=committedDisplay(workspace,intent.viewId);
  const source=config?.nodeDisplays.find(node=>node.id===intent.sourceDisplayId),target=config?.nodeDisplays.find(node=>node.id===intent.targetDisplayId);
  const typeId=intent.selection.kind==='type'?intent.selection.id:ids.typeId;
  const type=workspace.editor.schema.getRelationType(typeId),relation=workspaceRelation(workspace,ids.relationId);
  const display=config?.relationDisplays.find(item=>item.id===ids.displayId);
  const branches=source&&target?[{id:ids.sourceBranchId,role:'source',participantId:source.entityId,nodeDisplayId:source.id},
    {id:ids.targetBranchId,role:'target',participantId:target.entityId,nodeDisplayId:target.id}]:undefined;
  const preferences=readExchange(workspace.exchangeState).mailuoEditorPreferences as {defaultCanvasRelationTypeId?:unknown}|undefined;
  if(!source||!target||source.id===target.id||source.entityId===target.entityId||source.layerId!==target.layerId||!type||!relation||
    relation.typeId!==typeId||relation.schemaVersion!==type.version||!sameValue(relation.roles,{source:[source.entityId],target:[target.entityId]})||
    !sameValue(relation.fields,{})||!display||display.relationId!==ids.relationId||display.layerId!==source.layerId||!sameValue(display.branches,branches)||
    preferences?.defaultCanvasRelationTypeId!==typeId)
    throw Error('已提交关系无法核对，请保留输入。');
}

// Comparing JSON never mutates the document. Keep this check synchronous:
// yielding between checking the write lock and reserving it allows two
// same-turn history commands to both submit the previous revision.
function matchesSnapshot(workspace:Workspace,snapshot:RemoteProjectSnapshot):boolean{
  return sameValue(readExchange(workspace.exchangeState),snapshot.workspace);
}
