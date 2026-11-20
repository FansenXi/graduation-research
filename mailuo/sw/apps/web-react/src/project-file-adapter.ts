import {browserProjectFileTarget,createEmptyProject,decodeProject,downloadPreparedProjectCopy,encodeProject,openProjectBackupDatabase,openProjectDraftDatabase,
  openProjectSession,prepareBrowserProjectDownload,readProjectBackup,replaceProjectWorkspace,saveProjectDraft,
  type BrowserProjectHandle,type OpenProject,type PreparedProjectDownload,type ProjectFileTarget,type ProjectSession} from '../../../packages/project-files/src/index.js';
import {preserveWorkspaceEdits} from '../../../packages/workspace-commands/src/index.js';
import {validateLocalSnapshotSession} from './local-snapshots.js';
import {captureLocalWorkspace,localWorkspaceMetadataPrefix,openLocalWorkspaceDb,parseWorkspace,saveLocal,selectWorkspaceView,serializeWorkspace,workspaceFromLocalSession,type SavedWorkspace,type Workspace} from './workspace.js';

export type ProjectWorkspaceOrigin='new-v2'|'standalone-v2'|'project-v2-recovery';
export interface ProjectBindingDetails {sessionId:string;projectId:string;name:string;readOnly:boolean;canSave:boolean;originalSha256:string;}
export interface ProjectOpenDetails extends ProjectBindingDetails {workspaceCacheKey:string;}
export interface ProjectOpenPreparation {
  currentWorkspace:Workspace|null;currentWorkspaceRevision:number;currentEditorDraftRevision?:number;currentWorkspaceCacheKey?:string;
  nextWorkspace:SavedWorkspace;details:ProjectOpenDetails;
}
export function markProjectWorkspaceCache(snapshot:SavedWorkspace,readOnly:boolean):SavedWorkspace{
  return {...snapshot,localProjectCache:{format:'mailuo-project-cache',version:1,readOnly}} as SavedWorkspace;
}
export function readProjectCacheMarker(value:unknown):'absent'|'read-only'|'writable'|'invalid'{
  if(!value||typeof value!=='object'||!Object.hasOwn(value,'localProjectCache'))return 'absent';
  const marker=(value as {localProjectCache?:unknown}).localProjectCache;
  if(!marker||typeof marker!=='object'||Array.isArray(marker))return 'invalid';
  const item=marker as Record<string,unknown>;
  if(item.format!=='mailuo-project-cache'||item.version!==1||typeof item.readOnly!=='boolean')return 'invalid';
  return item.readOnly?'read-only':'writable';
}
export interface ProjectPickerHandle extends BrowserProjectHandle {
  getFile():Promise<File>;
  requestPermission?(options:{mode:'readwrite'}):Promise<PermissionState>;
}

// The parser materializes omitted claim provenance as []; the on-disk parser
// represents that same absence by omitting the field.
function projectWorkspaceJson(value:unknown):Uint8Array{
  const raw=JSON.parse(JSON.stringify(value)) as Record<string,unknown>;
  for(const key of ['contexts','contextVersions']){
    const documents=raw[key];if(!Array.isArray(documents))continue;
    for(const document of documents){
      if(!document||typeof document!=='object'||!Array.isArray(document.claims))continue;
      for(const claim of document.claims)if(claim&&typeof claim==='object'&&Array.isArray(claim.provenance)&&claim.provenance.length===0)delete claim.provenance;
    }
  }
  return new TextEncoder().encode(JSON.stringify(raw));
}
function fallbackSource(bytes:Uint8Array):ProjectFileTarget{
  const original=Uint8Array.from(bytes);
  return {read:async()=>Uint8Array.from(original),createNew:async()=>{throw Error('请选择下载项目副本');}};
}

const projectSourcePrefix='project-cache-source:v1:';
const projectCacheKey=(key:string)=>/^workspace:[A-Za-z0-9-]{1,80}$/.test(key);
/** Preserve the current cache and create a separate project cache and its source digest atomically. */
export async function prepareProjectOpenCache(preparation:ProjectOpenPreparation):Promise<void>{
  const {currentWorkspace,currentWorkspaceCacheKey,nextWorkspace,details}=preparation,key=details.workspaceCacheKey;
  if(!projectCacheKey(key)||key===currentWorkspaceCacheKey||nextWorkspace.id!==details.projectId||!/^[0-9a-f]{64}$/.test(details.originalSha256))
    throw Error('invalid project cache preparation');
  if(currentWorkspace){
    if(!currentWorkspaceCacheKey)throw Error('current workspace cache key is required');
    await saveLocal(currentWorkspace,currentWorkspaceCacheKey);
  }
  const db=await openLocalWorkspaceDb();
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces');
      tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??Error('project cache creation aborted'));
      try{
        store.add(markProjectWorkspaceCache(nextWorkspace,details.readOnly),key);
        store.add({name:details.name,savedAt:Date.now()},localWorkspaceMetadataPrefix+key);
        store.add({format:'mailuo-project-cache-source',version:1,projectId:details.projectId,originalSha256:details.originalSha256,readOnly:details.readOnly},projectSourcePrefix+key);
      }catch(error){tx.abort();reject(error);}
    });
  }finally{db.close();}
}
/** Restore provenance only when it still belongs to the cached workspace at this key. */
export async function loadProjectRecoverySource(key:string):Promise<{projectId:string;originalSha256:string;readOnly:boolean}|undefined>{
  if(!projectCacheKey(key))return;
  const db=await openLocalWorkspaceDb();
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces');
      const workspace=store.get(key),source=store.get(projectSourcePrefix+key);
      tx.onabort=()=>reject(tx.error??Error('project cache read aborted'));
      tx.oncomplete=()=>{
        const data=source.result as {format?:unknown;version?:unknown;projectId?:unknown;originalSha256?:unknown;readOnly?:unknown}|undefined;
        if(!data){resolve(undefined);return;}
        if(data.format!=='mailuo-project-cache-source'||data.version!==1||typeof data.projectId!=='string'||
          typeof data.originalSha256!=='string'||!/^[0-9a-f]{64}$/.test(data.originalSha256)||
          data.readOnly!==undefined&&typeof data.readOnly!=='boolean'||workspace.result?.id!==data.projectId){
          reject(Error('invalid project cache source'));return;
        }
        resolve({projectId:data.projectId,originalSha256:data.originalSha256,readOnly:data.readOnly!==false});
      };
    });
  }finally{db.close();}
}

function sameBytes(a:Uint8Array,b:Uint8Array):boolean{return a.length===b.length&&a.every((byte,index)=>byte===b[index]);}
function hasCompletionMarker(relations:unknown):boolean{
  return Array.isArray(relations)&&relations.some(value=>!!value&&typeof value==='object'&&Object.hasOwn(value,'mailuoRelationCompletion'));
}
async function projectWorkspace(snapshot:SavedWorkspace):Promise<{workspace:Workspace;bytes:Uint8Array}>{
  const raw=snapshot.exchangeState?.raw as unknown as Record<string,unknown>|undefined;
  if(raw&&raw.formatVersion!=='0.5.2')throw Error('当前工作区版本暂不支持生成项目副本');
  if(hasCompletionMarker(raw?.relations)||hasCompletionMarker(snapshot.session.current.relations))
    throw Error('当前工作区包含新版本关系状态，暂不支持生成项目副本');
  await validateLocalSnapshotSession(snapshot);
  const workspace=workspaceFromLocalSession(snapshot),current=serializeWorkspace(workspace);
  const portable=workspace.exchangeState?preserveWorkspaceEdits(workspace.exchangeState.raw,workspace.exchangeState.baseline,current):
    {...current,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  return {workspace,bytes:projectWorkspaceJson(portable)};
}
async function unboundSession(bytes:Uint8Array):Promise<ProjectSession>{
  return openProjectSession(bytes,{validate:async value=>{await decodeProject(value);}});
}
async function verifyWorkspaceBaseline(exchange:NonNullable<SavedWorkspace['exchangeState']>):Promise<void>{
  const source=await parseWorkspace(JSON.stringify(exchange.raw));
  if(!sameBytes(projectWorkspaceJson(exchange.baseline),projectWorkspaceJson(serializeWorkspace(source))))
    throw Error('缓存工作区基线与原始工作区不匹配');
}

/** Create a copy from a workspace whose complete provenance is known to the host. */
export async function createProjectFromWorkspace(snapshot:SavedWorkspace,options:{name:string;origin:'new-v2'|'standalone-v2'}):Promise<ProjectSession>{
  const raw=snapshot.exchangeState?.raw;
  if(raw&&(raw as {formatVersion:unknown}).formatVersion!=='0.5.2')throw Error('当前工作区版本暂不支持生成项目副本');
  if(options.origin==='new-v2'){
    if(raw)throw Error('当前工作区已有来源，请使用保留原始材料的方式导出');
  }else if(options.origin==='standalone-v2'){
    if(!raw||(!raw.exchange?.origin&&!raw.exchange?.directory))throw Error('当前工作区的原始材料未完整保留，无法生成项目副本');
  }else throw Error('请先确认工作区来源及版本');
  const {workspace,bytes}=await projectWorkspace(snapshot);
  if(snapshot.exchangeState)await verifyWorkspaceBaseline(snapshot.exchangeState);
  const empty=await decodeProject(await createEmptyProject(options.name));
  const manifest=structuredClone(empty.manifest);manifest.projectId=workspace.id;
  if(serializeWorkspace(workspace).views.some(view=>view.id===workspace.view.id))manifest.defaultViewId=workspace.view.id;
  return unboundSession(await encodeProject(await replaceProjectWorkspace({manifest,resources:empty.resources},bytes)));
}

/** Recover a copy from the exact opened project and the host's restored local workspace. */
export async function recoverProjectCopy(snapshot:SavedWorkspace,originalBytes:Uint8Array,expectedSha256:string):Promise<{session:ProjectSession;name:string}>{
  if(!/^[0-9a-f]{64}$/.test(expectedSha256))throw Error('缺少打开原项目时的摘要');
  const original=await decodeProject(originalBytes),source=await unboundSession(originalBytes);
  if(original.workspace.formatVersion!=='0.5.2')throw Error('当前项目工作区版本暂不支持恢复');
  if(source.read().sourceVersion!==expectedSha256)throw Error('原项目摘要不匹配，请选择打开时的原项目或备份');
  if(original.unverifiedResources.length)throw Error('项目中的命名快照尚未验证，无法导出修改');
  const exchange=snapshot.exchangeState;
  if(!exchange||JSON.stringify(exchange.raw)!==JSON.stringify(original.workspace))throw Error('缓存工作区与原项目不匹配');
  await verifyWorkspaceBaseline(exchange);
  const {workspace,bytes}=await projectWorkspace(snapshot);
  if(workspace.id!==original.manifest.projectId)throw Error('缓存工作区与原项目不匹配');
  const updated=await replaceProjectWorkspace(original,bytes);
  return {session:await unboundSession(await encodeProject(updated)),name:original.manifest.name};
}

/** Owns one open file and its independent project cache. */
export class BrowserProjectBinding {
  readonly sessionId=crypto.randomUUID();
  readonly readOnly:boolean;
  readonly canSave:boolean;
  readonly name:string;
  readonly workspace:Workspace;
  readonly originalSha256:string;
  private draftCacheRevision:number|null=null;
  private constructor(private readonly original:OpenProject,private readonly session:ProjectSession,
    workspace:Workspace,private readonly handle?:ProjectPickerHandle,private readonly backupDb?:IDBDatabase,private readonly draftDb?:IDBDatabase){
    this.workspace=workspace;this.name=original.manifest.name;this.originalSha256=session.read().sourceVersion;
    this.readOnly=original.unverifiedResources.length>0;this.canSave=!!handle&&!!backupDb&&!!draftDb&&!this.readOnly;
  }
  static async open(bytes:Uint8Array,handle?:ProjectPickerHandle):Promise<BrowserProjectBinding>{
    const original=await decodeProject(bytes);
    if(original.workspace.formatVersion!=='0.5.2')throw Error('unsupported project workspace version');
    const parsed=await parseWorkspace(JSON.stringify(original.workspace));
    const workspace=original.manifest.defaultViewId?selectWorkspaceView(parsed,original.manifest.defaultViewId):parsed;
    let db:IDBDatabase|undefined,drafts:IDBDatabase|undefined,source:ProjectFileTarget=fallbackSource(bytes);
    try{drafts=await openProjectDraftDatabase();}catch{/* Opening and download remain available. */}
    if(handle&&drafts)try{db=await openProjectBackupDatabase();source=browserProjectFileTarget(handle,db);}catch{/* Opening and download remain available. */}
    try{
      const session=await openProjectSession(bytes,{validate:async value=>{await decodeProject(value);},source});
      return new BrowserProjectBinding(original,session,workspace,handle,db,drafts);
    }catch(error){db?.close();drafts?.close();throw error;}
  }
  details():ProjectBindingDetails{return {sessionId:this.sessionId,projectId:this.original.manifest.projectId,name:this.name,readOnly:this.readOnly,canSave:this.canSave,originalSha256:this.originalSha256};}
  /** Call this directly from the save click, before doing asynchronous work. */
  requestWritePermission():Promise<boolean>{
    if(!this.canSave)return Promise.resolve(false);
    return this.handle?.requestPermission?this.handle.requestPermission({mode:'readwrite'}).then(result=>result==='granted'):Promise.resolve(true);
  }
  async stage(snapshot:SavedWorkspace):Promise<void>{
    if(this.readOnly)throw Error('项目中的命名快照尚未验证，当前项目只能查看');
    await validateLocalSnapshotSession(snapshot);
    const workspace=workspaceFromLocalSession(snapshot),exchange=workspace.exchangeState;
    if(workspace.id!==this.original.manifest.projectId||!exchange||exchange.raw.id!==workspace.id)throw Error('当前工作区与打开的项目不一致');
    const raw=preserveWorkspaceEdits(exchange.raw,exchange.baseline,serializeWorkspace(workspace));
    const updated=await replaceProjectWorkspace(this.original,projectWorkspaceJson(raw));
    const bytes=await encodeProject(updated);await this.session.setDraft(bytes,this.session.read().revision);
  }
  async save(){
    if(!this.canSave||!this.draftDb)throw Error('无法直接写回原文件，请下载项目副本');
    const cached=await saveProjectDraft(this.draftDb,this.sessionId,this.session,this.draftCacheRevision);
    this.draftCacheRevision=cached.cacheRevision;
    return this.session.save();
  }
  async prepareDownload(filename:string):Promise<PreparedProjectDownload>{return prepareBrowserProjectDownload(this.session,filename);}
  download(prepared:PreparedProjectDownload){return downloadPreparedProjectCopy(this.session,prepared);}
  async prepareBackupDownload(id:string,filename:string):Promise<{session:ProjectSession;prepared:PreparedProjectDownload}>{
    if(!this.backupDb)throw Error('原文件备份不可用');
    const bytes=await readProjectBackup(this.backupDb,id),session=await openProjectSession(bytes,{validate:async value=>{await decodeProject(value);}});
    return {session,prepared:await prepareBrowserProjectDownload(session,filename)};
  }
  dispose(){this.backupDb?.close();this.draftDb?.close();}
}

export function captureProjectWorkspace(workspace:Workspace):SavedWorkspace{return captureLocalWorkspace(workspace);}
