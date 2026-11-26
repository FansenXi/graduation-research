import {decodeProject,downloadPreparedProjectCopy,migrateProjectToCurrent,prepareBrowserProjectDownload,ProjectSourceChangedError,ProjectWriteError} from '../../../packages/project-files/src/index.js';
import {createWorkspaceHistoryApi,digestHistoryRequest,type HistoryAction,type HistoryRequest,type WorkspaceHistoryApi,type WorkspaceSession} from '../../../packages/workspace-commands/src/index.js';
import {inspectTrustedWorkspaceHistorySession} from '../../../packages/workspace-commands/src/workspace-history.js';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';
import {executeGraphBatch} from '../../../packages/workspace-commands/src/index.js';
import {WorkspaceEditor,type EditOperation} from '../../../packages/command-engine/src/index.js';
import {ViewEditor,type ViewOp} from '../../../packages/view-engine/src/index.js';
import {captureWorkspaceCache,createWorkspaceCache,sameWorkspaceCache,saveWorkspaceCache,workspaceCacheMatches} from './app-project-cache.js';
import {BrowserProjectBinding,captureProjectWorkspace,createImportedProjectCache,createProjectFromWorkspace,loadImportedProjectBytes,markProjectWorkspaceCache,prepareProjectOpenCache,readProjectCacheMarker,recoverImportedProjectSelection,recoverProjectCopy,registerPreparedProjectOutput,validateProjectWorkspace,verifyProjectCache,type ImportedProjectSource,type ProjectOpenDetails,type ProjectOpenPreparation,type ProjectPickerHandle,type ProjectWorkspaceOrigin} from './project-file-adapter.js';
import {createLocalSnapshot,exportLocalSnapshot,importLocalSnapshot,listLocalSnapshots,previewLocalSnapshotRestore,restoreLocalSnapshot,type LocalSnapshotPreview} from './local-snapshots.js';
import {createBrowserWorkspaceHistoryStore} from './workspace-history-store.js';
import {materializeWorkspace,selectWorkspaceView,updateView,workspaceFromLocalSession,type SavedWorkspace,type Workspace} from './workspace.js';
import {CutPasteHistoryController} from '../../../packages/workspace-commands/src/cut-paste-history.js';
import type {CutPastePreview,CutPasteTarget} from '../../../packages/workspace-commands/src/cut-clipboard.js';
import {confirmWorkspaceHistoryCache,readWorkspaceHistoryCache,type WorkspaceHistoryCacheRecord} from './workspace-history-cache.js';
import {mergeLiveInput} from './live-input-coordinator.js';
import {applyLiveStyle,desiredLiveStyle,inspectLiveStyle,liveStyleKey,mergeLiveStyle,type LiveStyleAnchor,type LiveStyleOperation} from './live-style-intent.js';
import {inspectLiveContextPin,projectLiveContextPin,type LiveContextPin} from './live-context-pin.js';

export interface ProjectServiceHost {
  workspace:Workspace|null; revision:number; draftRevision:number; cacheKey:string; sessionId?:string;
  origin?:ProjectWorkspaceOrigin; digest?:string; pendingDraft:boolean; readOnly:boolean;
  expectedWorkspace:(key:string)=>SavedWorkspace|undefined;
  selectionKey?:()=>string;
  stillCurrent:(key:string)=>boolean;
  stillRevision:(key:string,revision:number)=>boolean;
  published:(key:string,workspace:SavedWorkspace)=>void;
  prepareOpen:(preparation:ProjectOpenPreparation)=>Promise<void>;
  prepareWrite:(preparation:{workspace:Workspace;revision:number;draftRevision:number;cacheKey:string;sessionId?:string;digest:string})=>Promise<void>;
  adoptOpen:(workspace:Workspace,details:ProjectOpenDetails)=>void;
}
export type ProjectChoice=Readonly<{generation:number;mutation:number;revision:number;draftRevision:number;cacheKey:string;sessionId?:string;workspaceId?:string;digest?:string;origin?:ProjectWorkspaceOrigin}>;
export interface ProjectFileState {name:string;sessionId:string;canSave:boolean;readOnly:boolean;originalSha256:string;}
export interface ProjectHistoryState {key:string;workspaceId:string;revision:number;canUndo:boolean;canRedo:boolean;}
export interface ProjectServiceView {hasWorkspace:boolean;revision:number;pendingDraft:boolean;origin?:ProjectWorkspaceOrigin;digest?:string;}
type ProjectHistoryBinding={key:string;api:WorkspaceHistoryApi;session:WorkspaceSession};
type EditReceiptInspection={kind:'absent'|'committed';record:WorkspaceHistoryCacheRecord;committedRevision?:number};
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
   #file?:BrowserProjectBinding;
   #fileGeneration=0;
   #cleanRevision?:number;
   #backup?:string;
   #history?:ProjectHistoryBinding;
   #pendingHistory?:{key:string;id:string;promise:Promise<ProjectHistoryState>};
   #cacheQueue:Promise<void>=Promise.resolve();
   #mutation=0;
   #editing=false;
   #editGuard?:()=>boolean;
   #editOutcome?:{owner:string;outcome:'committed'|'unknown';request:HistoryRequest;before:Readonly<Record<string,unknown>>;cancelExpected?:Readonly<Record<string,unknown>>;blockedSourceFields:readonly {id:string;field:string;present:boolean;value:unknown}[];blockedRecords:readonly {kind:'record'|'relation';id:string;value:Record<string,unknown>;fields:readonly string[];properties:readonly string[]}[]};
   #cut?:{key:string;sessionId?:string;viewId:string;controller:CutPasteHistoryController};
   #cutUncertain=false;
   #cutUncertainOwner?:string;
   #cutGuard?:{key:string;sessionId?:string;viewId:string;selectionKey:string};
  #host:()=>ProjectServiceHost;
  constructor(host:()=>ProjectServiceHost){this.#host=host;}
  #outcomeOwner(){const h=this.#host();return JSON.stringify([h.cacheKey,h.sessionId]);}
  #assertEditOutcome(){
    if(!this.#editOutcome)return;
    if(this.#editOutcome.owner!==this.#outcomeOwner()){this.#editOutcome=undefined;return;}
    throw new ProjectEditOutcomeError(this.#editOutcome.outcome);
  }
  requireResolvedGroupForRevert(groupId:string):void{
    const pending=this.#editOutcome;if(!pending||pending.owner!==this.#outcomeOwner())return;
    if(pending.request.action.kind==='edit'&&pending.request.action.groupId===groupId)throw new ProjectEditOutcomeError(pending.outcome);
  }
  requireResolvedEditForRevert(targets:readonly {kind:'record'|'relation'|'source';id:string;field:string}[]):void{
    const pending=this.#editOutcome;if(!pending||pending.owner!==this.#outcomeOwner())return;
    const operations=pending.request.action.kind==='edit'?pending.request.action.operations:[];
    for(const target of targets){
    const items=pending.before[target.kind==='record'?'records':target.kind==='relation'?'relations':'sources'];
      const original=Array.isArray(items)?items.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {id?:unknown}).id===target.id) as Record<string,unknown>|undefined:undefined;
      const op=operations.find(item=>item&&typeof item==='object'&&'type' in item&&item.type===`${target.kind}.upsert`&&'value' in item&&(item.value as {id?:unknown}).id===target.id) as {value:Record<string,unknown>}|undefined;
      if(!original||!op)continue;
      const before=target.kind!=='source'?original.fields as Record<string,unknown>:original,after=target.kind!=='source'?op.value.fields as Record<string,unknown>:op.value;
      if(!before||!after||Object.hasOwn(before,target.field)!==Object.hasOwn(after,target.field)||!sameValue(before[target.field],after[target.field]))
        throw new ProjectEditOutcomeError(pending.outcome);
    }
  }
  #recordEditOutcome(owner:string,outcome:'committed'|'unknown',request:HistoryRequest,before:Readonly<Record<string,unknown>>,cancelExpected?:Readonly<Record<string,unknown>>):never{
    this.#editOutcome={owner,outcome,request:structuredClone(request),before:structuredClone(before),cancelExpected:cancelExpected&&structuredClone(cancelExpected),blockedSourceFields:[],blockedRecords:[]};throw new ProjectEditOutcomeError(outcome,true);
  }
  // Later blocked edits retain their own baselines and never acquire the original receipt.
  #rememberBlockedDrafts(action:HistoryAction):void{
    const pending=this.#editOutcome;
    if(!pending||pending.owner!==this.#outcomeOwner()||action.kind!=='edit')return;
    const sources=pending.before.sources;if(!Array.isArray(sources))return;
    const fields=[...pending.blockedSourceFields],records=[...pending.blockedRecords];
    for(const operation of action.operations){
      if(operation&&typeof operation==='object'&&'type' in operation&&(operation.type==='record.upsert'||operation.type==='relation.upsert')&&'value' in operation){
        const kind=operation.type==='record.upsert'?'record' as const:'relation' as const,value=operation.value as {id?:unknown},id=value.id,originals=pending.before[kind==='record'?'records':'relations'];
        const original=Array.isArray(originals)?originals.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {id?:unknown}).id===id) as Record<string,unknown>|undefined:undefined;
        const next=operation.value as Record<string,unknown>,beforeFields=original?.fields,afterFields=next.fields;
        if(typeof id==='string'&&original&&beforeFields&&typeof beforeFields==='object'&&!Array.isArray(beforeFields)&&afterFields&&typeof afterFields==='object'&&!Array.isArray(afterFields)){
          const before=beforeFields as Record<string,unknown>,after=afterFields as Record<string,unknown>,changed=(a:Record<string,unknown>,b:Record<string,unknown>,key:string)=>Object.hasOwn(a,key)!==Object.hasOwn(b,key)||!sameValue(a[key],b[key]);
          const fieldIds=[...new Set([...Object.keys(before),...Object.keys(after)])].filter(key=>changed(before,after,key));
          const properties=[...new Set([...Object.keys(original),...Object.keys(next)])].filter(key=>!['id','revision','typeId','schemaVersion','fields'].includes(key)&&changed(original,next,key));
          const prior=records.findIndex(item=>item.kind===kind&&item.id===id);
          if(prior<0&&(fieldIds.length||properties.length))records.push({kind,id,value:structuredClone(original),fields:fieldIds,properties});
          else if(prior>=0){const old=records[prior]!;records[prior]={...old,fields:[...new Set([...old.fields,...fieldIds])],properties:[...new Set([...old.properties,...properties])]};}
        }
      }
      if(!operation||typeof operation!=='object'||!('type' in operation)||operation.type!=='source.upsert'||!('value' in operation))continue;
      const value=operation.value as Record<string,unknown>;if(typeof value.id!=='string')continue;
      const original=sources.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {id?:unknown}).id===value.id) as Record<string,unknown>|undefined;
      if(!original)continue;
      for(const field of new Set([...Object.keys(original),...Object.keys(value)])){
        if(field==='id'||sameValue(original[field],value[field])&&Object.hasOwn(original,field)===Object.hasOwn(value,field))continue;
        if(!fields.some(item=>item.id===value.id&&item.field===field))fields.push({id:value.id,field,present:Object.hasOwn(original,field),value:structuredClone(original[field])});
      }
    }
    if(!sameValue(fields,pending.blockedSourceFields)||!sameValue(records,pending.blockedRecords))this.#editOutcome={...pending,blockedSourceFields:fields,blockedRecords:records};
  }
  async #inspectEditReceipt(binding:ProjectHistoryBinding,request:HistoryRequest):Promise<EditReceiptInspection>{
    const pair=await readWorkspaceHistoryCache(binding.key),saved=pair.workspace as SavedWorkspace|undefined,
      record=pair.history as WorkspaceHistoryCacheRecord|undefined;
    if(!saved||!record||record.format!=='mailuo-workspace-history-cache'||record.version!==1||!sameValue(saved,record.workspace))
      throw Error('无法确认工作区与历史配对');
    const inspection=await inspectTrustedWorkspaceHistorySession(record.serialized);
    if(inspection.workspaceId!==request.workspaceId||record.revision!==inspection.revision||
      !sameValue(await materializeWorkspace(workspaceFromLocalSession(saved)),inspection.workspace)||
      !await confirmWorkspaceHistoryCache(binding.key,record))throw Error('无法确认工作区与历史配对');
    const receipt=inspection.receipts.find(item=>item.requestId===request.requestId);
    if(!receipt)return {kind:'absent' as const,record};
    if(inspection.untrustedRequestIds.includes(request.requestId)||receipt.requestDigest!==await digestHistoryRequest(request))
      throw Error('请求回执无法认证');
    return {kind:'committed' as const,record,committedRevision:receipt.committedRevision};
  }
  static async createImportedWorkspace(key:string,workspace:Workspace,projectBytes:Uint8Array|undefined,name:string):Promise<void>{
    if(projectBytes)await createImportedProjectCache(key,workspace,projectBytes);
    else await createWorkspaceCache(captureWorkspaceCache(workspace),key,{name});
  }
  view():ProjectServiceView {const h=this.#host();return {hasWorkspace:!!h.workspace,revision:h.revision,pendingDraft:h.pendingDraft,origin:h.origin,digest:h.digest};}
  fileState():ProjectFileState|undefined {return this.#file?this.#file.details():undefined;}
  hasBackup():boolean{return !!this.#backup;}
  isActive():boolean {const h=this.#host();return !!this.#file&&h.sessionId===this.#file.sessionId;}
  isDirty():boolean {const h=this.#host();return !!h.workspace&&(h.pendingDraft||!this.isActive()||this.#cleanRevision===undefined||h.revision!==this.#cleanRevision);}
  isReady():boolean{return this.#cleanRevision!==undefined;}
  observeOpenedWorkspace():boolean {
    const h=this.#host(),f=this.#file;
    if(!f||!h.workspace||this.#cleanRevision!==undefined||h.sessionId!==f.sessionId)return false;
    if(!sameWorkspaceCache(captureProjectWorkspace(h.workspace),captureProjectWorkspace(f.workspace)))return false;
    this.#cleanRevision=h.revision;return true;
  }
  choice():ProjectChoice {const h=this.#host();return Object.freeze({generation:this.#fileGeneration,mutation:this.#mutation,revision:h.revision,draftRevision:h.draftRevision,
    cacheKey:h.cacheKey,sessionId:h.sessionId,workspaceId:h.workspace?.id,digest:h.digest,origin:h.origin});}
  choiceCurrent(choice:ProjectChoice,requireNoDraft=false):boolean {
    const h=this.#host();return !this.#editing&&this.#fileGeneration===choice.generation&&this.#mutation===choice.mutation&&h.revision===choice.revision&&h.draftRevision===choice.draftRevision&&
      h.cacheKey===choice.cacheKey&&h.sessionId===choice.sessionId&&h.workspace?.id===choice.workspaceId&&h.digest===choice.digest&&
      h.origin===choice.origin&&(!requireNoDraft||!h.pendingDraft);
  }
  #check(choice:ProjectChoice,requireNoDraft=false):ProjectServiceHost {
    if(!this.choiceCurrent(choice,requireNoDraft))throw Error('工作区在准备文件时发生变化，请重试');
    return this.#host();
  }
  historyState():ProjectHistoryState|undefined {const h=this.#history;return h?{key:h.key,workspaceId:h.session.workspaceId,revision:h.session.revision,canUndo:h.session.canUndo,canRedo:h.session.canRedo}:undefined;}
  cutSelection(){
    const h=this.#host(),cut=this.#cut;
    if(this.#cutUncertainOwner&&this.#cutUncertainOwner!==JSON.stringify([h.cacheKey,h.sessionId])){this.#cutUncertain=false;this.#cutUncertainOwner=undefined;}
    if(cut&&(cut.key!==h.cacheKey||cut.sessionId!==h.sessionId||!h.workspace)){this.#cut=undefined;return null;}
    return cut?.controller.selection??null;
  }
  cancelCutPreview(){this.#cut?.controller.cancelPaste();}
  cancelCut(){if(this.#cutUncertain)throw Error('粘贴结果尚未确认，请重新打开项目。');this.#cut?.controller.cancel();this.#cut=undefined;}
  async #cutContext(viewId:string){
    this.#assertEditOutcome();
    const host=this.#host(),binding=this.#history,current=host.workspace,choice=this.choice();
    if(this.#cutUncertain)throw Error('粘贴结果尚未确认，请重新打开项目。');
    if(!current||host.readOnly||!binding||binding.key!==host.cacheKey||binding.session.workspaceId!==current.id||this.#editing)
      throw Error('当前项目尚未准备好，请稍后重试。');
    if(current.view.id!==viewId)throw Error('当前视图已变化，请重新操作。');
    const session=binding.session;
    if(!sameValue(await materializeWorkspace(current),session.workspace)||!await workspaceCacheMatches(choice.cacheKey,host.expectedWorkspace(choice.cacheKey))||
      !this.choiceCurrent(choice)||this.#history!==binding||binding.session!==session)
      throw Error('工作区已变化，请重新剪切或预览。');
    return {host,binding,current,choice,session,sessionKey:JSON.stringify([choice.cacheKey,choice.sessionId])};
  }
  async markCut(viewId:string,displayIds:readonly string[],selectionKey:string){
    const context=await this.#cutContext(viewId),controller=new CutPasteHistoryController(context.binding.api);
    if(this.#host().selectionKey?.()!==selectionKey)throw Error('选择已变化，请重新剪切。');
    const selection=await controller.cut({sessionKey:context.sessionKey,session:context.session,projectId:context.current.id,viewId,displayIds});
    if(!this.choiceCurrent(context.choice)||this.#history!==context.binding||context.binding.session!==context.session||this.#host().workspace?.view.id!==viewId||this.#host().selectionKey?.()!==selectionKey||
      !await workspaceCacheMatches(context.choice.cacheKey,this.#host().expectedWorkspace(context.choice.cacheKey)))
      throw Error('项目或选择已变化，请重新剪切。');
    if(!this.choiceCurrent(context.choice)||this.#host().selectionKey?.()!==selectionKey||this.#host().workspace?.view.id!==viewId)
      throw Error('项目或选择已变化，请重新剪切。');
    this.#cut={key:context.choice.cacheKey,sessionId:context.choice.sessionId,viewId,controller};return selection;
  }
  async previewCut(viewId:string,targets:readonly CutPasteTarget[],removeTransitions:readonly string[]=[]):Promise<CutPastePreview>{
    const context=await this.#cutContext(viewId),cut=this.#cut;
    if(!cut||cut.key!==context.choice.cacheKey||cut.sessionId!==context.choice.sessionId)throw Error('请先剪切节点显示。');
    let result:CutPastePreview;
    try{result=await cut.controller.preview({sessionKey:context.sessionKey,session:context.session,targetViewId:viewId,targets,removeTransitions,requestId:crypto.randomUUID()});}
    catch(error){
      if(error instanceof Error&&error.message.includes('history action made no change'))throw Error('位置没有变化，请调整位移或目标图层。');
      if(error instanceof Error&&/cut selection changed|cut record changed|selected display is missing/i.test(error.message))throw Error('剪切的节点或显示已变化，请重新剪切。');
      throw error;
    }
    if(!this.choiceCurrent(context.choice)||this.#history!==context.binding||context.binding.session!==context.session||this.#host().workspace?.view.id!==viewId||
      !await workspaceCacheMatches(context.choice.cacheKey,this.#host().expectedWorkspace(context.choice.cacheKey)))
      throw Error('工作区已变化，请重新预览。');
    if(!this.choiceCurrent(context.choice)||this.#history!==context.binding||context.binding.session!==context.session||this.#host().workspace?.view.id!==viewId)
      throw Error('工作区已变化，请重新预览。');
    return result;
  }
  async confirmCut(viewId:string,preview:CutPastePreview,selectionKey:string):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    const context=await this.#cutContext(viewId),cut=this.#cut;
    if(!cut||cut.key!==context.choice.cacheKey||cut.sessionId!==context.choice.sessionId)
      throw Error('剪切标记已变化，请重新剪切。');
    if(this.#host().selectionKey?.()!==selectionKey)throw Error('选择已变化，请重新预览。');
    this.#cutGuard={key:context.choice.cacheKey,sessionId:context.choice.sessionId,viewId,selectionKey};
    this.#editing=true;this.#mutation++;
    try{
      let result;
      try{result=await cut.controller.commit({sessionKey:context.sessionKey,session:context.session,targetViewId:viewId,preview});}
      catch(error){
        if(error instanceof Error&&error.message.includes('结果暂时无法确认')){this.#cutUncertain=true;this.#cutUncertainOwner=context.sessionKey;throw error;}
        if(error instanceof Error&&/stale|changed|变化|其他标签页/i.test(error.message))throw Error('工作区或选择已变化，请重新预览；剪切标记仍然保留。');
        throw Error('粘贴未完成，原内容和剪切标记仍然保留，请检查后重试。');
      }
      context.binding.session=result.session;this.#cut=undefined;
      let saved:SavedWorkspace|undefined;
      try{
        saved=this.#host().expectedWorkspace(context.choice.cacheKey);
        if(!saved||!sameValue(await materializeWorkspace(workspaceFromLocalSession(saved)),result.session.workspace)){
          const pair=await readWorkspaceHistoryCache(context.choice.cacheKey);
          saved=pair.workspace as SavedWorkspace|undefined;
          if(!saved||!sameValue(await materializeWorkspace(workspaceFromLocalSession(saved)),result.session.workspace))throw Error('缓存不一致');
          this.#host().published(context.choice.cacheKey,saved);
        }
      }catch{
        this.#cutUncertain=true;this.#cutUncertainOwner=context.sessionKey;
        throw Error('粘贴已提交，但界面尚未同步，请重新打开项目检查操作历史。');
      }
      return {state:this.historyState()!,workspace:selectWorkspaceView(workspaceFromLocalSession(saved),viewId)};
    }finally{this.#cutGuard=undefined;this.#editing=false;}
  }
  waitForCache():Promise<void>{return this.#cacheQueue;}
  createWorkspace(workspace:Workspace,key:string,options:{name?:string;newV2?:boolean;newV3?:boolean}={}):Promise<SavedWorkspace>{
    const h=this.#host();
    if(key===h.cacheKey&&h.expectedWorkspace(key)!==undefined)throw Error('不能覆盖当前工作区');
    return createWorkspaceCache(captureWorkspaceCache(workspace),key,options);
  }
  async importWorkspace(key:string,workspace:Workspace,projectBytes:Uint8Array|undefined,name:string):Promise<void>{
    if(key===this.#host().cacheKey)throw Error('不能覆盖当前工作区');
    await ProjectService.createImportedWorkspace(key,workspace,projectBytes,name);
  }
  prepareOpenCache(preparation:ProjectOpenPreparation):Promise<void>{return prepareProjectOpenCache(preparation);}
  async #checkpointWorkspace():Promise<{workspace:Workspace;choice:ProjectChoice}>{
    const h=this.#host();if(!h.workspace||h.readOnly||h.pendingDraft)throw Error('请先保存或放弃编辑草稿');
    const choice=this.choice();await this.syncCurrent(choice.cacheKey);this.#check(choice,true);
    if(h.workspace.exchangeState?.raw.formatVersion==='0.5.3'&&(!this.#history||this.#history.key!==choice.cacheKey||
      !sameValue(await materializeWorkspace(h.workspace),this.#history.session.workspace)))throw Error('工作区与操作历史不一致，请保留输入并恢复工作区');
    this.#check(choice,true);return {workspace:h.workspace,choice};
  }
  async listCheckpoints(){const {choice}=await this.#checkpointWorkspace();return listLocalSnapshots(choice.cacheKey);}
  async createCheckpoint(name:string){const {workspace,choice}=await this.#checkpointWorkspace();const result=await createLocalSnapshot(workspace,name,choice.cacheKey);this.#check(choice,true);return result;}
  async importCheckpoint(input:string|Uint8Array){const {choice}=await this.#checkpointWorkspace();const result=await importLocalSnapshot(input,choice.cacheKey);this.#check(choice,true);return result;}
  async exportCheckpoint(id:string){const {choice}=await this.#checkpointWorkspace();const result=await exportLocalSnapshot(id,'archive',choice.cacheKey);this.#check(choice,true);return result;}
  async previewCheckpoint(id:string){const {workspace,choice}=await this.#checkpointWorkspace();const result=await previewLocalSnapshotRestore(workspace,id,choice.cacheKey);this.#check(choice,true);return result;}
  async restoreCheckpoint(preview:LocalSnapshotPreview){
    const {choice}=await this.#checkpointWorkspace();const result=await restoreLocalSnapshot(preview,()=>{
      const h=this.#check(choice,true);if(!h.workspace)throw Error('当前工作区不可用');return h.workspace;
    });
    return {href:result.href,name:result.name};
  }
  syncCurrent(key=this.#host().cacheKey):Promise<void>{
    try{this.#assertEditOutcome();}catch(error){return Promise.reject(error);}
    const h=this.#host();if(!h.workspace||h.cacheKey!==key)return Promise.reject(Error('工作区已切换，请重新操作'));
    return this.#sync(h.workspace,key,h.revision);
  }
  syncLegacy(workspace:Workspace,key:string):Promise<void>{
    if(workspace.exchangeState?.raw.formatVersion==='0.5.3'||this.#host().expectedWorkspace(key)?.exchangeState?.raw.formatVersion==='0.5.3')
      return Promise.reject(Error('当前工作区内容只能通过统一操作历史修改'));
    return this.#sync(workspace,key,this.#host().revision);
  }
  async editLegacy(operations:EditOperation[],viewOperations:ViewOp[]=[]):Promise<Workspace>{
    const h=this.#host(),current=h.workspace;
    if(!current||h.readOnly||current.exchangeState?.raw.formatVersion==='0.5.3')throw Error('当前工作区不能使用旧编辑路径');
    const editor=WorkspaceEditor.restoreSession(current.editor.exportSession());
    const viewEditors=current.viewEditors.map(view=>ViewEditor.restoreSession(view.exportSession()));
    const index=current.viewEditors.indexOf(current.viewEditor);if(index<0)throw Error('当前视图不可用');
    const viewEditor=viewEditors[index]!,next:Workspace={...current,editor,viewEditor,viewEditors,view:viewEditor.view};
    executeGraphBatch(editor,operations);if(viewOperations.length)updateView(next,viewOperations);
    await this.syncLegacy(next,h.cacheKey);return next;
  }
  #sync(workspace:Workspace,key:string,revision:number):Promise<void>{
    const baseline=this.#host().expectedWorkspace(key),marker=readProjectCacheMarker(baseline);
    const captured=captureWorkspaceCache(workspace),candidate=marker==='writable'||marker==='read-only'?markProjectWorkspaceCache(captured,marker==='read-only'):captured;
    const operation=this.#cacheQueue.then(async()=>{
      const expected=this.#host().expectedWorkspace(key);if(!expected)throw Error('当前工作区缓存尚未准备好');
      let snapshot=candidate;
      if(workspace.exchangeState?.raw.formatVersion==='0.5.3'){
        const raw=await materializeWorkspace(workspace),stored=await materializeWorkspace(workspaceFromLocalSession(expected));
        if(!sameValue(raw,stored)||this.#history?.key===key&&!sameValue(stored,this.#history.session.workspace))
          throw Error('工作区与操作历史不一致，请保留输入并恢复工作区');
        // View selection is UI state. A synchronization never republishes a modified content snapshot.
        snapshot=expected;
      }
      const saved=await saveWorkspaceCache(snapshot,key,expected,()=>this.#host().stillRevision(key,revision));
      this.#host().published(key,saved);
      if(key.startsWith('workspace:'))try{localStorage.setItem('mailuo.recent-workspace.v1',key);}catch{/* Cache is already committed. */}
    });
    this.#cacheQueue=operation.catch(()=>{});return operation;
  }
  async activateHistory():Promise<ProjectHistoryState>{
    const host=this.#host(),workspace=host.workspace,key=host.cacheKey;
    if(!workspace||host.readOnly)throw Error('当前工作区不能使用统一操作历史');
    if(this.#history?.key===key&&this.#history.session.workspaceId===workspace.id){
      if(!sameValue(await materializeWorkspace(workspace),this.#history.session.workspace))throw Error('工作区与操作历史不一致，请保留输入并恢复工作区');
      return this.historyState()!;
    }
    if(this.#pendingHistory?.key===key&&this.#pendingHistory.id===workspace.id)return this.#pendingHistory.promise;
    const task=(async()=>{
      await this.waitForCache();
      const api=createWorkspaceHistoryApi(createBrowserWorkspaceHistoryStore({key,
        expectedWorkspace:()=>this.#host().expectedWorkspace(key),stillCurrent:()=>{
          const h=this.#host(),guard=this.#cutGuard;
          return h.stillCurrent(key)&&(!guard||guard.key===key&&guard.sessionId===h.sessionId&&guard.viewId===h.workspace?.view.id&&guard.selectionKey===h.selectionKey?.())&&(!this.#editGuard||this.#editGuard());
        },
        onPublish:saved=>this.#host().published(key,saved)}));
      let session:WorkspaceSession;
      try{session=await api.loadWorkspaceSession(workspace.id);}
      catch(error){
        if(!(error instanceof Error)||!error.message.includes('history workspace is unavailable'))throw error;
        const baseline=this.#host().expectedWorkspace(key);
        if(!baseline||!sameValue(await materializeWorkspace(workspace),await materializeWorkspace(workspaceFromLocalSession(baseline))))
          throw Error('工作区与缓存基线不一致，请保留输入并恢复工作区');
        try{session=await api.startWorkspaceSession(workspace.id,await materializeWorkspace(workspace));}
        catch(createError){
          // A concurrent tab may have established the same boundary. Loading
          // validates its pairing; any changed content is rejected below.
          try{session=await api.loadWorkspaceSession(workspace.id);}catch{throw createError;}
        }
      }
      if(!this.#host().stillCurrent(key)||this.#host().workspace?.id!==workspace.id)throw Error('工作区已切换，请重新操作');
      if(!sameValue(await materializeWorkspace(this.#host().workspace!),session.workspace))throw Error('工作区与操作历史不一致，请保留输入并恢复工作区');
      this.#history={key,api,session};return this.historyState()!;
    })();
    this.#pendingHistory={key,id:workspace.id,promise:task};
    try{return await task;}finally{if(this.#pendingHistory?.promise===task)this.#pendingHistory=undefined;}
  }
  /** Ask the history owner whether this exact focus is still the active top entry. */
  async canCancelGroup(groupId:string):Promise<boolean>{
    this.#assertEditOutcome();
    const binding=this.#history,host=this.#host();
    if(!binding||!host.workspace||host.readOnly||binding.key!==host.cacheKey||binding.session.workspaceId!==host.workspace.id)
      throw Error('当前工作区操作历史尚未准备好');
    try{
      await binding.api.prepareHistoryAction(binding.session,{workspaceId:binding.session.workspaceId,expectedRevision:binding.session.revision,requestId:crypto.randomUUID(),action:{kind:'edit',groupId,cancelGroup:true,operations:[]}});
      return true;
    }catch(error){if(error instanceof Error&&error.message==='history group is no longer current')return false;throw error;}
  }
  async edit(action:HistoryAction,canCommit?:()=>boolean):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    this.#rememberBlockedDrafts(action);
    this.#assertEditOutcome();
    if(this.#cutUncertain)throw Error('粘贴结果尚未确认，请重新打开项目。');
    const host=this.#host(),binding=this.#history,current=host.workspace;
    if(!current||host.readOnly||!binding||binding.key!==host.cacheKey||binding.session.workspaceId!==current.id)
      throw Error('当前工作区操作历史尚未准备好');
    if(this.#editing)throw Error('请等待当前工作区操作完成');
    if(canCommit&&!canCommit())throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
    this.#editing=true;this.#editGuard=canCommit;this.#mutation++;
    try{
      if(!sameValue(await materializeWorkspace(current),binding.session.workspace))throw Error('工作区包含尚未纳入统一历史的修改，请保留草稿并重新打开');
      const before=structuredClone(binding.session.workspace);
      const request={workspaceId:current.id,expectedRevision:binding.session.revision,requestId:crypto.randomUUID(),action};
      const plan=await binding.api.prepareHistoryAction(binding.session,request);
      // A prepared cancel has already passed the history owner's group checks.
      // Capture its host-owned pre-group snapshot for post-publication verification.
      const history=action.kind==='edit'&&action.cancelGroup?JSON.parse(binding.api.serializeWorkspaceSession(binding.session)) as {state?:{past?:{before?:Readonly<Record<string,unknown>>}[]}}:undefined;
      const cancelExpected=history?.state?.past?.at(-1)?.before;
      if(action.kind==='edit'&&action.cancelGroup&&!cancelExpected)throw Error('无法核对输入焦点历史，请保留输入。');
      if(canCommit&&!canCommit())throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
      const owner=this.#outcomeOwner();let session:WorkspaceSession;
      try{session=(await binding.api.commitHistoryAction(binding.session,plan)).session;}
      catch(commitError){
        let proof:EditReceiptInspection;
        try{proof=await this.#inspectEditReceipt(binding,request);}catch{this.#recordEditOutcome(owner,'unknown',request,before,cancelExpected);}
        if(proof.kind==='absent')throw commitError;
        try{session=await binding.api.restoreWorkspaceSession(proof.record.serialized);}catch{this.#recordEditOutcome(owner,'committed',request,before,cancelExpected);}
      }
      binding.session=session;
      // The transaction may succeed even if its in-memory publication callback
      // fails. Re-read the authoritative pair and repair the local baseline;
      // never present an older snapshot as the just-committed workspace.
      try{
        const pair=await readWorkspaceHistoryCache(binding.key),saved=pair.workspace as SavedWorkspace|undefined,
          history=pair.history as WorkspaceHistoryCacheRecord|undefined;
        if(!saved||!history||history.serialized!==binding.api.serializeWorkspaceSession(session)||
          !sameValue(await materializeWorkspace(workspaceFromLocalSession(saved)),session.workspace)||!this.#host().stillCurrent(binding.key))
          throw Error('已提交的工作区无法同步');
        this.#host().published(binding.key,saved);
        return {state:this.historyState()!,workspace:selectWorkspaceView(workspaceFromLocalSession(saved),current.view.id)};
      }catch{this.#recordEditOutcome(owner,'committed',request,before,cancelExpected);}
    }finally{this.#editGuard=undefined;this.#editing=false;}
  }
  async preview<T>(prepare:(workspace:Readonly<Record<string,unknown>>)=>T|Promise<T>):Promise<T>{
    this.#assertEditOutcome();
    const host=this.#host(),binding=this.#history,current=host.workspace;
    if(!current||host.readOnly||!binding||binding.key!==host.cacheKey||binding.session.workspaceId!==current.id)
      throw Error('当前工作区操作历史尚未准备好');
    const session=binding.session,choice=this.choice();
    if(!sameValue(await materializeWorkspace(current),session.workspace)||!await workspaceCacheMatches(choice.cacheKey,host.expectedWorkspace(choice.cacheKey)))
      throw Error('工作区已变化，请重新预览');
    const result=await prepare(structuredClone(session.workspace));
    if(this.#history!==binding||binding.session!==session||!this.choiceCurrent(choice)||
      !await workspaceCacheMatches(choice.cacheKey,this.#host().expectedWorkspace(choice.cacheKey)))
      throw Error('工作区已变化，请重新预览');
    return result;
  }
  /** Adopt a verified current history pair only while this exact client remains unchanged. */
  async refreshCurrent(canAdopt:()=>boolean):Promise<{state:ProjectHistoryState;workspace:Workspace}>{
    const host=this.#host(),binding=this.#history,current=host.workspace,choice=this.choice();
    if(this.#cutUncertain)throw Error('操作结果尚未确认，请重新打开项目检查历史。');
    if(!current||host.readOnly||!binding||binding.key!==choice.cacheKey||binding.session.workspaceId!==current.id||this.#editing)
      throw Error('当前项目尚未准备好，请稍后重试。');
    const allowed=()=>this.choiceCurrent(choice,true)&&this.#history===binding&&canAdopt();
    if(!allowed())throw Error('请先处理尚未生效的输入，草稿仍然保留。');
    await this.waitForCache();
    if(!allowed())throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
    let session:WorkspaceSession;
    try{session=await binding.api.loadWorkspaceSession(current.id);}
    catch(error){if(error instanceof Error&&error.message==='history workspace is unavailable')throw Error('项目操作历史不可用，请保留输入并重新打开项目。');throw error;}
    const pair=await readWorkspaceHistoryCache(choice.cacheKey);
    const record=pair.history as WorkspaceHistoryCacheRecord|undefined,saved=pair.workspace as SavedWorkspace|undefined;
    if(!record||!saved||record.serialized!==binding.api.serializeWorkspaceSession(session)||record.revision!==session.revision||
      !sameValue(record.workspace,saved)||!sameValue(await materializeWorkspace(workspaceFromLocalSession(saved)),session.workspace))
      throw Error('项目或操作历史在读取时发生变化，请重新刷新。');
    const expected=host.expectedWorkspace(choice.cacheKey),oldMarker=readProjectCacheMarker(expected),newMarker=readProjectCacheMarker(saved);
    if(!expected||oldMarker==='invalid'||newMarker==='invalid'||newMarker==='read-only'||oldMarker!==newMarker)
      throw Error('项目权限或来源已变化，请保留输入并重新打开项目。');
    if(!await confirmWorkspaceHistoryCache(choice.cacheKey,record)||!allowed())
      throw Error('项目或输入再次发生变化，草稿仍然保留，请重新刷新。');
    const workspace=selectWorkspaceView(workspaceFromLocalSession(saved),current.view.id);
    if(!allowed())throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
    this.#host().published(choice.cacheKey,saved);binding.session=session;this.#editOutcome=undefined;
    return {state:this.historyState()!,workspace};
  }
  /** Resolve only this host's interrupted request while preserving the caller's unchanged draft. */
  async recoverEditOutcome(canAdopt:()=>boolean,targets:readonly RecoveryTarget[]=[],activeBlockedSourceFields:readonly {id:string;field:string;desired?:DesiredField}[]=[],activeBlockedEntities:readonly {kind:'record'|'relation';id:string;fields:readonly string[];desired?:readonly DesiredField[]}[]=[]):Promise<{state:ProjectHistoryState;workspace:Workspace;outcome:'committed'|'not-committed';focusContinues:boolean}>{
    const host=this.#host(),binding=this.#history,current=host.workspace,choice=this.choice(),pending=this.#editOutcome;
    if(!pending||pending.owner!==this.#outcomeOwner()||!current||host.readOnly||!binding||binding.key!==choice.cacheKey||
      binding.session.workspaceId!==current.id||pending.request.workspaceId!==current.id||this.#editing||this.#cutUncertain)
      throw Error('当前项目的操作结果不可恢复，请保留输入并重新打开。');
    const allowed=()=>this.choiceCurrent(choice)&&this.#history===binding&&this.#editOutcome===pending&&canAdopt();
    if(!allowed())throw Error('项目或输入已变化，草稿仍然保留。');
    await this.waitForCache();
    if(!allowed())throw Error('项目或输入已变化，草稿仍然保留。');
    const proof=await this.#inspectEditReceipt(binding,pending.request);
    if(pending.outcome==='committed'&&proof.kind!=='committed')throw Error('已提交操作的回执暂不可确认，请保留输入。');
    const session=await binding.api.restoreWorkspaceSession(proof.record.serialized),saved=proof.record.workspace;
    const expected=host.expectedWorkspace(choice.cacheKey),oldMarker=readProjectCacheMarker(expected),newMarker=readProjectCacheMarker(saved);
    if(!expected||oldMarker==='invalid'||newMarker==='invalid'||newMarker==='read-only'||oldMarker!==newMarker)
      throw Error('项目权限或来源已变化，请保留输入。');
    if(!await confirmWorkspaceHistoryCache(choice.cacheKey,proof.record)||!allowed())
      throw Error('项目或输入再次发生变化，草稿仍然保留。');
    const workspace=selectWorkspaceView(workspaceFromLocalSession(saved),current.view.id);
    const outcome=proof.kind==='committed'?'committed':'not-committed';
    const matchesDesired=(actual:Record<string,unknown>,desired:DesiredField|undefined)=>!!desired&&Object.hasOwn(actual,desired.field)===desired.present&&sameValue(actual[desired.field],desired.value);
    const sourceBaselines=[...pending.blockedSourceFields];
    for(const active of activeBlockedSourceFields)if(!sourceBaselines.some(item=>item.id===active.id&&item.field===active.field)){
      const values=pending.before.sources,source=Array.isArray(values)?values.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {id?:unknown}).id===active.id) as Record<string,unknown>|undefined:undefined;
      if(!source)throw Error('原来源已变化，请保留输入并检查历史。');
      sourceBaselines.push({id:active.id,field:active.field,present:Object.hasOwn(source,active.field),value:structuredClone(source[active.field])});
    }
    for(const field of sourceBaselines){
      const active=activeBlockedSourceFields.find(item=>item.id===field.id&&item.field===field.field);if(!active)continue;
      const sources=session.workspace.sources;
      const source=Array.isArray(sources)?sources.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {id?:unknown}).id===field.id) as Record<string,unknown>|undefined:undefined;
      const cancelSource=outcome==='committed'&&Array.isArray(pending.cancelExpected?.sources)?pending.cancelExpected.sources.find(item=>item&&typeof item==='object'&&(item as {id?:unknown}).id===field.id) as Record<string,unknown>|undefined:undefined;
      const operation=(outcome==='committed'&&pending.request.action.kind==='edit'?pending.request.action.operations.find(item=>item&&typeof item==='object'&&'type' in item&&item.type==='source.upsert'&&'value' in item&&(item.value as {id?:unknown}).id===field.id) as {value:Record<string,unknown>}|undefined:undefined)??(cancelSource?{value:cancelSource}:undefined);
      const submitted=operation?.value,changed=!!submitted&&(!sameValue(submitted[field.field],field.value)||Object.hasOwn(submitted,field.field)!==field.present);
      const expected=changed?submitted![field.field]:field.value,present=changed?Object.hasOwn(submitted!,field.field):field.present;
      if(!source||((Object.hasOwn(source,field.field)!==present||!sameValue(source[field.field],expected))&&!matchesDesired(source,active.desired)))
        throw Error('原操作目标已被修改，请保留输入并检查历史。');
    }
    const entityBaselines=[...pending.blockedRecords];
    for(const active of activeBlockedEntities){const index=entityBaselines.findIndex(item=>item.kind===active.kind&&item.id===active.id);
      if(index>=0){const prior=entityBaselines[index]!;entityBaselines[index]={...prior,fields:[...new Set([...prior.fields,...active.fields])]};continue;}
      const values=pending.before[active.kind==='record'?'records':'relations'],original=Array.isArray(values)?values.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {id?:unknown}).id===active.id) as Record<string,unknown>|undefined:undefined;
      if(!original)throw Error('原操作目标已变化，请保留输入并检查历史。');
      entityBaselines.push({kind:active.kind,id:active.id,value:structuredClone(original),fields:active.fields,properties:[]});
    }
    for(const record of entityBaselines){
      const active=activeBlockedEntities.find(item=>item.kind===record.kind&&item.id===record.id);if(!active)continue;
      const records=session.workspace[record.kind==='record'?'records':'relations'],latest=Array.isArray(records)?records.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {id?:unknown}).id===record.id) as Record<string,unknown>|undefined:undefined;
      if(!latest||latest.typeId!==record.value.typeId||latest.schemaVersion!==record.value.schemaVersion)throw Error('原操作目标已被修改，请保留输入并检查历史。');
      const beforeFields=record.value.fields as Record<string,unknown>,latestFields=latest.fields as Record<string,unknown>;
      if(!latestFields||typeof latestFields!=='object'||Array.isArray(latestFields))throw Error('原操作目标已被修改，请保留输入并检查历史。');
      const cancelItems=pending.cancelExpected?.[record.kind==='record'?'records':'relations'],cancelValue=outcome==='committed'&&Array.isArray(cancelItems)?cancelItems.find(item=>item&&typeof item==='object'&&(item as {id?:unknown}).id===record.id) as Record<string,unknown>|undefined:undefined;
      const original=(outcome==='committed'&&pending.request.action.kind==='edit'?pending.request.action.operations.find(item=>item&&typeof item==='object'&&'type' in item&&item.type===`${record.kind}.upsert`&&'value' in item&&(item.value as {id?:unknown}).id===record.id) as {value:Record<string,unknown>}|undefined:undefined)??(cancelValue?{value:cancelValue}:undefined);
      const submitted=original?.value,submittedFields=submitted?.fields as Record<string,unknown>|undefined;
      if(record.kind==='relation'){const roles=submitted&&!sameValue(record.value.roles,submitted.roles)?submitted.roles:record.value.roles;if(!sameValue(roles,latest.roles))throw Error('关系参与者已变化，请保留输入并检查历史。');}
      const changed=(a:Record<string,unknown>,b:Record<string,unknown>,key:string)=>Object.hasOwn(a,key)!==Object.hasOwn(b,key)||!sameValue(a[key],b[key]);
      for(const id of record.fields.filter(field=>active.fields.includes(field))){
        const expected=submittedFields&&changed(beforeFields,submittedFields,id)?submittedFields:beforeFields;
        if(changed(expected,latestFields,id)&&!matchesDesired(latestFields,active.desired?.find(item=>item.field===id)))throw Error('原操作目标已被修改，请保留输入并检查历史。');
      }
      for(const key of record.properties){const expected=submitted&&changed(record.value,submitted,key)?submitted:record.value;
        if(changed(expected,latest,key))throw Error('原操作目标已被修改，请保留输入并检查历史。');}
      const definition=(raw:Readonly<Record<string,unknown>>,id:string)=>{const schema=raw.schema as Record<string,unknown>|undefined,types=schema?.[record.kind==='record'?'recordTypes':'relationTypes'];
        if(!Array.isArray(types))return undefined;const type=types.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.id===record.value.typeId),items=type?.fields;
        if(!Array.isArray(items))return undefined;const field=items.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.id===id);
        if(!field)return undefined;const copy=structuredClone(field) as Record<string,unknown>;delete copy.label;return copy;};
      if(record.fields.filter(field=>active.fields.includes(field)).some(id=>!sameValue(definition(pending.before,id),definition(session.workspace,id))))throw Error('类型定义已变化，请保留输入并检查字段或角色。');
    }
    let styleProjection:Readonly<Record<string,unknown>>=session.workspace,pinProjection:Readonly<Record<string,unknown>>=session.workspace;
    for(const target of targets){
    if(target.kind==='context-pin'){
      const actual=inspectLiveContextPin(pinProjection,target.pin),before=inspectLiveContextPin(pending.before,target.pin),edits=pending.request.action.kind==='edit'?pending.request.action.operations:[];
      const viewEdit=edits.find(value=>value&&typeof value==='object'&&'type' in value&&value.type==='view.edit'&&'viewId' in value&&value.viewId===target.pin.viewId) as {operations?:unknown[]}|undefined;
      const setting=viewEdit?.operations?.find(value=>value&&typeof value==='object'&&'type' in value&&value.type==='view.setting'&&'key' in value&&value.key==='contextLayouts') as {value?:unknown}|undefined;
      let expected=target.before;
      if(setting){expected=before;if(outcome==='committed'){
        const views=pending.before.views;if(!Array.isArray(views))throw Error('专题视图无法核对，请保留输入。');
        const original=views.find(view=>view&&typeof view==='object'&&view.id===target.pin.viewId);if(!original)throw Error('专题视图无法核对，请保留输入。');
        const submitted=inspectLiveContextPin({...pending.before,views:views.map(view=>view===original?{...view,contextLayouts:setting.value}:view)},target.pin);
        expected=sameValue(submitted,before)?target.before:submitted;
      }}else if(outcome==='committed'&&pending.cancelExpected){const cancelled=inspectLiveContextPin(pending.cancelExpected,target.pin);if(!sameValue(cancelled,before))expected=cancelled;}
      const base=target.before as {identity:unknown},raw=target.pin.axis==='x'?target.pin.rawX:target.pin.rawY,value=Number(raw);
      const desired=raw.trim()&&Number.isFinite(value)?{identity:base.identity,present:true,value}:undefined;
      if(!sameValue(actual,expected)&&!sameValue(actual,desired))throw Error('专题固定位置已被修改，请保留输入并检查冲突。');
      if(desired&&!sameValue(actual,desired))pinProjection=projectLiveContextPin(pinProjection,target.pin);
      continue;
    }
    if(target.kind==='style'){
      const actual=inspectLiveStyle(styleProjection,target.operation,target.anchor),edits=pending.request.action.kind==='edit'?pending.request.action.operations:[];
      const submitted=edits.find(value=>value&&typeof value==='object'&&'type' in value&&['view.style.set','view.style.clear','view.style.rule.set','view.style.rule.remove'].includes(String(value.type))&&liveStyleKey(value as LiveStyleOperation)===liveStyleKey(target.operation)) as LiveStyleOperation|undefined;
      let expected=target.before;
      if(submitted){expected=inspectLiveStyle(pending.before,target.operation,target.anchor);if(outcome==='committed'){
        const views=pending.before.views;if(!Array.isArray(views))throw Error('样式所在视图无法核对，请保留输入。');
        const original=views.find(view=>view&&typeof view==='object'&&view.id===submitted.viewId);if(!original)throw Error('样式所在视图无法核对，请保留输入。');
        const updated=applyLiveStyle(original as Parameters<typeof applyLiveStyle>[0],submitted);
        expected=inspectLiveStyle({...pending.before,views:views.map(view=>view===original?updated:view)},target.operation,target.anchor);
      }}else if(outcome==='committed'&&pending.cancelExpected)expected=inspectLiveStyle(pending.cancelExpected,target.operation,target.anchor);
      const desired=target.invalid?undefined:desiredLiveStyle(target.before,target.operation);
      let projected=target.operation;
      if(!sameValue(actual,expected)&&!sameValue(actual,desired)){
        if(target.invalid)throw Error('样式目标已被修改，请保留输入并检查冲突。');
        projected=mergeLiveStyle(target.operation,target.before,actual,target.effectiveBefore);
      }
      if(!target.invalid&&!sameValue(actual,desired)){
        const views=styleProjection.views;if(!Array.isArray(views))throw Error('样式所在视图无法核对，请保留输入。');
        const original=views.find(view=>view&&typeof view==='object'&&view.id===target.operation.viewId);if(!original)throw Error('样式所在视图无法核对，请保留输入。');
        const updated=applyLiveStyle(original as Parameters<typeof applyLiveStyle>[0],projected);
        styleProjection={...styleProjection,views:views.map(view=>view===original?updated:view)};
      }
      continue;
    }
    if(target.kind==='node-position'){
      const find=(raw:Readonly<Record<string,unknown>>)=>{const views=raw.views;if(!Array.isArray(views))return undefined;const view=views.find(item=>item&&typeof item==='object'&&item.id===target.viewId);
        if(!view)return undefined;if(!target.displayId)return {position:view.positions?.[target.recordId]};
        const node=view.authoredDisplay?.nodeDisplays?.find((item:{id?:unknown})=>item.id===target.displayId);return node&&node.entityId===target.recordId?node:undefined;};
      const old=find(pending.before),actual=find(session.workspace),edits=pending.request.action.kind==='edit'?pending.request.action.operations:[];
      const viewEdit=edits.find(item=>item&&typeof item==='object'&&(item as {type?:unknown;viewId?:unknown}).type==='view.edit'&&(item as {viewId?:unknown}).viewId===target.viewId) as {operations?:unknown[]}|undefined;
      let submitted:unknown;for(const operation of viewEdit?.operations??[]){if(!operation||typeof operation!=='object')continue;const op=operation as {type?:unknown;id?:unknown;x?:unknown;y?:unknown;items?:{id?:unknown;position?:unknown}[]};
        if(target.displayId&&op.type==='node-displays.position')submitted=op.items?.find(item=>item.id===target.displayId)?.position;
        else if(!target.displayId&&op.type==='position.set'&&op.id===target.recordId)submitted={x:op.x,y:op.y};}
      const cancelled=pending.cancelExpected&&find(pending.cancelExpected);if(!submitted&&cancelled)submitted=cancelled.position;
      if(!old||!actual||outcome==='committed'&&!submitted&&!cancelled&&!target.blocked||target.displayId&&old.layerId!==actual.layerId)throw Error('原节点显示已变化，请保留输入。');
      const expected=(outcome==='committed'?(submitted??old.position):old.position) as Record<string,unknown>|undefined,point=actual.position as Record<string,unknown>|undefined;
      if(!target.axes.length||target.axes.some(item=>!sameValue(point?.[item.axis],expected?.[item.axis])&&!sameValue(point?.[item.axis],item.desired)))throw Error('节点位置已被修改，请保留输入并检查历史。');
      continue;
    }
      if(target.kind==='context'){
      const find=(raw:Readonly<Record<string,unknown>>)=>{const items=raw.contexts;return Array.isArray(items)?items.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.context?.id===target.id):undefined;};
      const operations=pending.request.action.kind==='edit'?pending.request.action.operations:[];
      const operation=operations.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {type?:unknown}).type==='context.upsert'&&(item as {document?:{context?:{id?:unknown}}}).document?.context?.id===target.id) as {document?:unknown}|undefined;
      const expected=outcome==='committed'?(operation?.document??(pending.cancelExpected&&find(pending.cancelExpected))):find(pending.before),latest=find(session.workspace);
      if(!expected||!latest)throw Error('专题已被修改，请保留输入并检查历史。');
      const clean=(item:unknown)=>{const copy=structuredClone(item) as {context?:Record<string,unknown>};if(!copy?.context)throw Error('专题结构无法核对。');delete copy.context.version;delete copy.context.updatedAt;delete copy.context.createdAt;delete copy.context.revisionHistory;return copy;};
      let rebased:unknown=clean(latest);
      for(const input of target.inputs??[]){try{
        const value=JSON.parse(input.value),previous=input.previous?JSON.parse(input.previous):undefined;
        if(!previous||value?.context?.id!==target.id||previous?.context?.id!==target.id)throw Error('专题输入无法核对。');
        rebased=mergeLiveInput(clean(previous),clean(value),rebased,sameValue);
      }catch{if(!sameValue(clean(expected),clean(latest)))throw Error('专题已被修改，请保留输入并检查历史。');}}
      continue;
    }
    if(target.kind==='batch-position'){
      if(!target.items.length||new Set(target.items.map(item=>item.id)).size!==target.items.length)throw Error('位移目标无法核对，请保留输入。');
      const nodes=(raw:Readonly<Record<string,unknown>>)=>{const views=raw.views;if(!Array.isArray(views))return undefined;const view=views.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.id===target.viewId);return view?.authoredDisplay?.nodeDisplays;};
      const before=nodes(pending.before),latest=nodes(session.workspace);if(!Array.isArray(before)||!Array.isArray(latest))throw Error('位移视图已变化，请保留输入。');
      const edits=pending.request.action.kind==='edit'?pending.request.action.operations:[];const view=edits.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {type?:unknown;viewId?:unknown}).type==='view.edit'&&(item as {viewId?:unknown}).viewId===target.viewId) as {operations?:unknown[]}|undefined;
      const planned=new Map<string,{layerId:unknown;position:unknown}>();for(const edit of view?.operations??[]){if(!edit||typeof edit!=='object'||Array.isArray(edit)||(edit as {type?:unknown}).type!=='node-displays.position')continue;const op=edit as {layerId?:unknown;items?:unknown[]};for(const item of op.items??[]){if(!item||typeof item!=='object'||Array.isArray(item)||typeof (item as {id?:unknown}).id!=='string')throw Error('位移计划无法核对。');const entry=item as {id:string;position?:unknown};if(planned.has(entry.id))throw Error('位移计划无法核对。');planned.set(entry.id,{layerId:op.layerId,position:entry.position});}}
      if(!target.blocked&&planned.size!==target.items.length)throw Error('位移计划无法核对，请保留输入。');
      for(const item of target.items){const old=before.find(node=>node&&typeof node==='object'&&node.id===item.id),now=latest.find(node=>node&&typeof node==='object'&&node.id===item.id),plan=planned.get(item.id);
        if(!old||!now||!target.blocked&&!plan||old.entityId!==item.entityId||now.entityId!==item.entityId||old.layerId!==item.layerId||now.layerId!==item.layerId||plan&&plan.layerId!==item.layerId)throw Error('位移目标已变化，请保留输入。');
        const expected=(outcome==='committed'&&plan?plan.position:old.position) as Record<string,unknown>|undefined,point=now.position as Record<string,unknown>|undefined;
        if(!sameValue(point?.[target.axis],expected?.[target.axis])&&!sameValue(point?.[target.axis],item.desired))throw Error('位移目标已被修改，请保留输入并检查历史。');}
      continue;
    }
    if(target.kind==='layer-name'){
      const operations=pending.request.action.kind==='edit'?pending.request.action.operations:[];
      const viewEdit=operations.find(value=>value&&typeof value==='object'&&!Array.isArray(value)&&(value as {type?:unknown;viewId?:unknown}).type==='view.edit'&&(value as {viewId?:unknown}).viewId===target.viewId) as {operations?:unknown[]}|undefined;
      const setting=viewEdit?.operations?.find(value=>value&&typeof value==='object'&&!Array.isArray(value)&&(value as {type?:unknown;key?:unknown}).type==='view.setting'&&(value as {key?:unknown}).key==='authoredDisplay') as {value?:{layers?:unknown[]}}|undefined;
      const findLayer=(raw:Readonly<Record<string,unknown>>)=>{const views=raw.views;if(!Array.isArray(views))return undefined;
        const view=views.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.id===target.viewId),layers=view?.authoredDisplay?.layers;
        return Array.isArray(layers)?layers.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.id===target.id):undefined;};
      const submitted=(setting?.value?.layers?.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {id?:unknown}).id===target.id)??(pending.cancelExpected&&findLayer(pending.cancelExpected))) as {name?:unknown}|undefined;
      const before=findLayer(pending.before) as {name?:unknown}|undefined,after=findLayer(session.workspace) as {name?:unknown}|undefined;
      if(!before||!after||!target.blocked&&!submitted||!sameValue(outcome==='committed'&&submitted?submitted.name:before.name,after.name)&&!sameValue(target.desired,after.name))throw Error('原操作目标已被修改，请保留输入并检查历史。');
      continue;
    }
    if(target.kind==='record'&&target.fields&&!target.fields.length)throw Error('批量编辑字段无法核对，请保留输入。');
    let operation=pending.request.action.kind==='edit'?pending.request.action.operations.find(value=>{
      if(!value||typeof value!=='object'||!('type' in value)||!('value' in value))return false;
      const item=value as {type:unknown;value?:{id?:unknown}};
      return item.type===`${target.kind}.upsert`&&item.value?.id===target.id;
    }) as {value:Record<string,unknown>}|undefined:undefined;
    if(!operation&&pending.cancelExpected){const values=pending.cancelExpected[target.kind==='record'?'records':target.kind==='relation'?'relations':'sources'];const value=Array.isArray(values)?values.find(item=>item&&typeof item==='object'&&(item as {id?:unknown}).id===target.id) as Record<string,unknown>|undefined:undefined;if(value)operation={value};}
    if(!operation)throw Error('原操作目标无法核对，请保留输入。');
    if((target.kind==='record'||target.kind==='relation')&&target.fields&&typeof operation.value.typeId==='string'){
      const typeId=operation.value.typeId;
      const fieldDefinition=(raw:Readonly<Record<string,unknown>>,fieldId:string)=>{const schema=raw.schema as Record<string,unknown>|undefined,types=schema?.[target.kind==='record'?'recordTypes':'relationTypes'];
        if(!Array.isArray(types))throw Error('草稿类型定义无法核对，请保留输入。');
        const type=types.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.id===typeId),fields=type?.fields;
        if(!Array.isArray(fields))return undefined;const field=fields.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.id===fieldId);
        if(!field)return undefined;const copy=structuredClone(field) as Record<string,unknown>;delete copy.label;return copy;};
      if(target.fields.some(field=>!sameValue(fieldDefinition(binding.session.workspace,field),fieldDefinition(session.workspace,field))))
        throw Error('类型定义已变化，请保留输入并检查字段或角色。');
      if(target.kind==='relation'){
        const roles=(raw:Readonly<Record<string,unknown>>)=>{const types=(raw.schema as Record<string,unknown>|undefined)?.relationTypes;if(!Array.isArray(types))return undefined;const type=types.find(item=>item&&typeof item==='object'&&item.id===typeId);return type?.roles;};
        if(!sameValue(roles(pending.before),roles(session.workspace)))throw Error('关系角色定义已变化，请保留输入并检查字段或角色。');
      }
    }
    if(outcome==='not-committed'){
      const key=target.kind==='record'?'records':target.kind==='relation'?'relations':'sources';
      const original=binding.session.workspace[key],latest=session.workspace[key];
      if(!Array.isArray(original)||!Array.isArray(latest))throw Error('原操作目标无法核对，请保留输入。');
      const find=(items:unknown[])=>items.find(item=>!!item&&typeof item==='object'&&!Array.isArray(item)&&(item as {id?:unknown}).id===target.id);
      const oldValue=find(original) as Record<string,unknown>|undefined,newValue=find(latest) as Record<string,unknown>|undefined;
      if((target.kind==='record'||target.kind==='relation')&&target.fields){const oldFields=oldValue?.fields as Record<string,unknown>|undefined,newFields=newValue?.fields as Record<string,unknown>|undefined;
        if(!oldValue||!newValue||oldValue.typeId!==newValue.typeId||oldValue.schemaVersion!==newValue.schemaVersion||target.kind==='relation'&&!sameValue(oldValue.roles,newValue.roles)||!oldFields||!newFields||target.fields.some(field=>(Object.hasOwn(oldFields,field)!==Object.hasOwn(newFields,field)||!sameValue(oldFields[field],newFields[field]))&&!matchesDesired(newFields,target.desired?.find(item=>item.field===field))))throw Error('原操作目标已被修改，请保留输入并检查历史。');}
      else if(target.kind==='source'&&target.field){if(!oldValue||!newValue||!sameValue(oldValue[target.field],newValue[target.field])&&!matchesDesired(newValue,target.desired?.find(item=>item.field===target.field)))throw Error('原操作目标已被修改，请保留输入并检查历史。');}
      else if(!sameValue(oldValue,newValue))throw Error('原操作目标已被修改，请保留输入并检查历史。');
      if(!oldValue&&target.kind!=='source'&&typeof operation?.value.typeId==='string'){
        const typeId=operation.value.typeId,collection=target.kind==='record'?'recordTypes':'relationTypes';
        const findType=(raw:Readonly<Record<string,unknown>>)=>{const schema=raw.schema as Record<string,unknown>|undefined,items=schema?.[collection];
          if(!Array.isArray(items))throw Error('草稿类型定义无法核对，请保留输入。');
          const type=items.find(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.id===typeId);
          if(!type)return undefined;const copy=structuredClone(type) as Record<string,unknown>;delete copy.version;delete copy.label;
          if(Array.isArray(copy.fields))for(const field of copy.fields)if(field&&typeof field==='object'&&!Array.isArray(field))delete (field as Record<string,unknown>).label;
          if(copy.roles&&typeof copy.roles==='object'&&!Array.isArray(copy.roles))for(const role of Object.values(copy.roles))if(role&&typeof role==='object'&&!Array.isArray(role))delete (role as Record<string,unknown>).label;
          return copy;};
        if(!sameValue(findType(binding.session.workspace),findType(session.workspace)))throw Error('类型定义已变化，请保留输入并检查字段或角色。');
      }
    }
    if(outcome==='committed'){
      const actual=target.kind==='record'?workspace.editor.snapshot.records.get(target.id):target.kind==='relation'?workspace.editor.snapshot.relations.get(target.id):workspace.editor.snapshot.sources.get(target.id);
      if(!operation||!actual)throw Error('原操作目标已变化，请保留输入并检查历史。');
      const expectedValue=structuredClone(operation.value),actualValue=structuredClone(actual) as unknown as Record<string,unknown>;
      delete expectedValue.revision;delete actualValue.revision;
      const expectedFields=expectedValue.fields as Record<string,unknown>|undefined,actualFields=actualValue.fields as Record<string,unknown>|undefined;
      if((target.kind==='record'||target.kind==='relation')&&target.fields?(expectedValue.typeId!==actualValue.typeId||expectedValue.schemaVersion!==actualValue.schemaVersion||target.kind==='relation'&&!sameValue(expectedValue.roles,actualValue.roles)||!expectedFields||!actualFields||target.fields.some(field=>(Object.hasOwn(expectedFields,field)!==Object.hasOwn(actualFields,field)||!sameValue(expectedFields[field],actualFields[field]))&&!matchesDesired(actualFields,target.desired?.find(item=>item.field===field)))):
        target.kind==='source'&&target.field?!sameValue(expectedValue[target.field],actualValue[target.field])&&!matchesDesired(actualValue,target.desired?.find(item=>item.field===target.field)):!sameValue(expectedValue,actualValue))
        throw Error('原操作目标已被修改，请保留输入并检查历史。');
    }
    }
    if(!allowed())throw Error('项目、目标或输入已变化，草稿仍然保留。');
    this.#host().published(choice.cacheKey,saved);binding.session=session;this.#editOutcome=undefined;
    return {state:this.historyState()!,workspace,outcome,focusContinues:proof.kind==='committed'&&proof.committedRevision===session.revision&&pending.request.action.kind==='edit'&&!pending.request.action.cancelGroup};
  }
  async inspectFile(bytes:Uint8Array){return decodeProject(bytes);}
  async migrateFile(bytes:Uint8Array,sourceName:string){return migrateProjectToCurrent(bytes,{sourceName});}
  async open(bytes:Uint8Array,handle:ProjectPickerHandle|undefined,choice:ProjectChoice,importedSource?:ImportedProjectSource):Promise<void>{
    let next:BrowserProjectBinding|undefined;
    try{
      next=await BrowserProjectBinding.open(bytes,handle);const h=this.#check(choice);
      const details:ProjectOpenDetails={...next.details(),workspaceCacheKey:`workspace:${crypto.randomUUID()}`};
      await h.prepareOpen({currentWorkspace:h.workspace,currentWorkspaceRevision:choice.revision,currentEditorDraftRevision:choice.draftRevision,currentWorkspaceCacheKey:choice.cacheKey,
        nextWorkspace:captureProjectWorkspace(next.workspace),details:{...details},importedSource});
      this.#check(choice);this.#host().adoptOpen(next.workspace,details);
      const previous=this.#file;this.#file=next;next=undefined;this.#fileGeneration++;this.#cleanRevision=undefined;this.#backup=undefined;previous?.dispose();
    }finally{next?.dispose();}
  }
  requestWritePermission():Promise<boolean>{return this.#file&&this.isActive()?this.#file.requestWritePermission():Promise.resolve(false);}
  async #prepareWrite(choice:ProjectChoice,digest:string):Promise<SavedWorkspace>{
    this.#assertEditOutcome();
    const h=this.#check(choice,true),current=h.workspace;
    if(!current)throw Error('当前工作区不可用');
    if(current.exchangeState?.raw.formatVersion==='0.5.3'&&!h.readOnly){
      if(!this.#history||this.#history.key!==choice.cacheKey||this.#history.session.workspaceId!==current.id||
        !sameValue(await materializeWorkspace(current),this.#history.session.workspace))throw Error('工作区与操作历史不一致，请保留输入并恢复工作区');
    }
    const saved=h.expectedWorkspace(choice.cacheKey);
    const snapshot=current.exchangeState?.raw.formatVersion==='0.5.3'&&saved?
      captureProjectWorkspace(workspaceFromLocalSession(saved)):captureProjectWorkspace(current);
    await validateProjectWorkspace(snapshot);
    this.#check(choice,true);
    if(!sameValue(await materializeWorkspace(this.#host().workspace!),await materializeWorkspace(workspaceFromLocalSession(snapshot))))
      throw Error('工作区在准备文件时发生变化，请重试');
    await this.#host().prepareWrite({workspace:current,revision:choice.revision,draftRevision:choice.draftRevision,cacheKey:choice.cacheKey,sessionId:choice.sessionId,digest});
    this.#check(choice,true);await verifyProjectCache(choice.cacheKey,snapshot,digest,current.id);this.#check(choice,true);return snapshot;
  }
  async save(choice:ProjectChoice,permission:Promise<boolean>):Promise<{saved:boolean;reason?:'changed'|'unconfirmed';backup?:string}>{
    const file=this.#file;if(!file||!this.isActive()||!file.canSave)throw Error('无法直接写回原文件，请下载项目副本');
    if(!await permission)throw Error('未获得文件写入权限，请下载项目副本');
    if(this.#cleanRevision===undefined)throw Error('项目仍在打开，请稍后重试');
    const snapshot=await this.#prepareWrite(choice,file.originalSha256);
    if(choice.revision!==this.#cleanRevision)await file.stage(snapshot,choice.cacheKey);
    const check=async()=>{await verifyProjectCache(choice.cacheKey,snapshot,file.originalSha256,file.workspace.id);this.#check(choice,true);};
    await check();const output=await file.prepareSaveOutput();
    await registerPreparedProjectOutput(choice.cacheKey,snapshot,file.originalSha256,file.workspace.id,output.bytes);
    const finalCheck=async()=>{await check();if(!file.outputRevisionIs(output.revision))throw Error('项目内容在准备文件时发生变化，请重试');};
    try{
      await finalCheck();const result=await file.save(finalCheck);if(result.backup)this.#backup=result.backup;
      let verified=true;
      try{await verifyProjectCache(choice.cacheKey,snapshot,file.originalSha256,file.workspace.id);}catch{verified=false;}
      if(!this.choiceCurrent(choice,true))return {saved:false,reason:'changed',backup:result.backup};
      if(!verified)return {saved:false,reason:'unconfirmed',backup:result.backup};
      this.#cleanRevision=choice.revision;return {saved:true,backup:result.backup};
    }catch(error){if((error instanceof ProjectSourceChangedError||error instanceof ProjectWriteError)&&error.backup)this.#backup=error.backup;throw error;}
  }
  async download(choice:ProjectChoice,filename:string):Promise<void>{
    const file=this.#file;if(!file||!this.isActive()||this.#cleanRevision===undefined)throw Error('项目仍在打开，请稍后重试');
    if(file.readOnly&&choice.revision!==this.#cleanRevision)throw Error('项目中的命名快照尚未验证，不能写出修改');
    const snapshot=file.readOnly?undefined:await this.#prepareWrite(choice,file.originalSha256);
    if(choice.revision!==this.#cleanRevision&&snapshot)await file.stage(snapshot,choice.cacheKey);
    const prepared=await file.prepareDownload(filename);
    if(snapshot){await registerPreparedProjectOutput(choice.cacheKey,snapshot,file.originalSha256,file.workspace.id,new Uint8Array(await prepared.blob.arrayBuffer()));
      await verifyProjectCache(choice.cacheKey,snapshot,file.originalSha256,file.workspace.id);}
    this.#check(choice,true);file.download(prepared);
  }
  async downloadNew(choice:ProjectChoice,name:string,filename:string):Promise<void>{
    const h=this.#check(choice,true);if(!h.workspace||this.isActive())throw Error('当前工作区已切换，请重试');
    if(h.origin!=='new-v2'&&h.origin!=='new-v3'&&h.origin!=='standalone-v2')throw Error('无法核验原文件及附件，请保留当前缓存并重新导入原文件');
    const snapshot=captureProjectWorkspace(h.workspace);
    if(h.workspace.exchangeState?.raw.formatVersion==='0.5.3'&&(!this.#history||this.#history.key!==choice.cacheKey||!sameValue(await materializeWorkspace(h.workspace),this.#history.session.workspace)))
      throw Error('工作区与操作历史不一致，请保留输入并恢复工作区');
    const session=await createProjectFromWorkspace(snapshot,{name,origin:h.origin}),prepared=await prepareBrowserProjectDownload(session,filename);
    this.#check(choice,true);downloadPreparedProjectCopy(session,prepared);
  }
  async downloadRecovery(choice:ProjectChoice,input:Uint8Array|undefined,filenameSuffix:string):Promise<void>{
    const h=this.#check(choice,true);if(!h.workspace||!h.digest||!['project-v2-recovery','imported-current-recovery'].includes(h.origin??''))throw Error('缺少原项目的恢复信息');
    const snapshot=await this.#prepareWrite(choice,h.digest);
    const bytes=input?(h.origin==='imported-current-recovery'?await recoverImportedProjectSelection(h.cacheKey,input,h.digest):input):
      h.origin==='imported-current-recovery'?await loadImportedProjectBytes(h.cacheKey,h.digest):undefined;
    if(!bytes)throw Error('请选择原项目文件');
    const restored=await recoverProjectCopy(snapshot,bytes,h.digest,h.cacheKey);
    const filename=`${restored.name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'-').trim().slice(0,180)||'项目'}${filenameSuffix}.mlproj`;
    const prepared=await prepareBrowserProjectDownload(restored.session,filename);
    await registerPreparedProjectOutput(h.cacheKey,snapshot,h.digest,h.workspace.id,new Uint8Array(await prepared.blob.arrayBuffer()));
    await verifyProjectCache(h.cacheKey,snapshot,h.digest,h.workspace.id);this.#check(choice,true);downloadPreparedProjectCopy(restored.session,prepared);
  }
  async downloadBackup(filename:string):Promise<void>{
    const file=this.#file;if(!file||!this.#backup||!this.isActive())throw Error('原文件备份不可用');
    const {session,prepared}=await file.prepareBackupDownload(this.#backup,filename);downloadPreparedProjectCopy(session,prepared);
  }
  dispose():void{this.#file?.dispose();this.#file=undefined;this.#history=undefined;this.#cut=undefined;this.#cutUncertain=false;this.#fileGeneration++;this.#cleanRevision=undefined;}
}
