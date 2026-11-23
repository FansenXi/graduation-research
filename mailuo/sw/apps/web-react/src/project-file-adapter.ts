import {browserProjectFileTarget,convertWorkspaceToCurrentProject,createEmptyProject,decodeProject,downloadPreparedProjectCopy,encodeProject,migrateProjectToCurrent,openProjectBackupDatabase,openProjectDraftDatabase,
  openProjectSession,prepareBrowserProjectDownload,readProjectBackup,replaceProjectWorkspace,saveProjectDraft,
  type BrowserProjectHandle,type OpenProject,type PreparedProjectDownload,type ProjectFileTarget,type ProjectSession} from '../../../packages/project-files/src/index.js';
import {preserveWorkspaceEdits} from '../../../packages/workspace-commands/src/index.js';
import {validateLocalSnapshotSession} from './local-snapshots.js';
import {captureLocalWorkspace,localWorkspaceMetadataPrefix,openLocalWorkspaceDb,parseWorkspace,saveLocal,selectWorkspaceView,serializeWorkspace,workspaceFromLocalSession,type SavedWorkspace,type Workspace} from './workspace.js';
import {sameWorkspaceCache} from './app-project-cache.js';

export type ProjectWorkspaceOrigin='new-v2'|'new-v3'|'standalone-v2'|'project-v2-recovery'|'imported-current-recovery';
export interface ProjectBindingDetails {sessionId:string;projectId:string;name:string;readOnly:boolean;canSave:boolean;originalSha256:string;}
export interface ProjectOpenDetails extends ProjectBindingDetails {workspaceCacheKey:string;}
export interface ProjectOpenPreparation {
  currentWorkspace:Workspace|null;currentWorkspaceRevision:number;currentEditorDraftRevision?:number;currentWorkspaceCacheKey?:string;
  nextWorkspace:SavedWorkspace;details:ProjectOpenDetails;
  importedSource?:ImportedProjectSource;
}
export interface ImportedProjectSource {projectBytes:Uint8Array;sourcePath:string;sourceKind:'workspace'|'project';}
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
const importedProjectBytesPrefix='project-import-bytes:v1:';
const preparedProjectPrefix='project-prepared-output:v1:';
const projectCacheKey=(key:string)=>/^workspace:[A-Za-z0-9-]{1,80}$/.test(key);
async function sha256(bytes:Uint8Array):Promise<string>{
  const digest=await crypto.subtle.digest('SHA-256',Uint8Array.from(bytes));
  return Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join('');
}
/** Preserve the current cache and create a separate project cache and its source digest atomically. */
export async function prepareProjectOpenCache(preparation:ProjectOpenPreparation):Promise<void>{
  const {currentWorkspace,currentWorkspaceCacheKey,nextWorkspace,details}=preparation,key=details.workspaceCacheKey;
  if(!projectCacheKey(key)||key===currentWorkspaceCacheKey||nextWorkspace.id!==details.projectId||!/^[0-9a-f]{64}$/.test(details.originalSha256))
    throw Error('invalid project cache preparation');
  const importedProject=preparation.importedSource;
  let imported: {kind:'imported-current';inputSha256:string;sourceName:string;projectName:string;sourceKind:'workspace'|'project'}|undefined;
  if(importedProject){
    const project=await decodeProject(importedProject.projectBytes),original=project.manifest.resources.find(item=>item.kind==='original'&&item.path===importedProject.sourcePath);
    if(details.readOnly||project.unverifiedResources.length||project.workspace.formatVersion!=='0.5.3'||
      project.manifest.projectId!==details.projectId||await sha256(importedProject.projectBytes)!==details.originalSha256||
      !original||typeof original.sourceName!=='string'||!nextWorkspace.exchangeState||
      JSON.stringify(nextWorkspace.exchangeState.raw)!==JSON.stringify(project.workspace))throw Error('invalid imported project cache');
    imported={kind:'imported-current',inputSha256:original.sha256,sourceName:original.sourceName,projectName:project.manifest.name,sourceKind:importedProject.sourceKind};
  }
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
        store.add({format:'mailuo-project-cache-source',version:1,projectId:details.projectId,originalSha256:details.originalSha256,readOnly:details.readOnly,...imported},projectSourcePrefix+key);
        if(importedProject)store.add(Uint8Array.from(importedProject.projectBytes),importedProjectBytesPrefix+key);
      }catch(error){tx.abort();reject(error);}
    });
  }finally{db.close();}
}
/** Restore provenance only when it still belongs to the cached workspace at this key. */
export interface ProjectRecoverySource {projectId:string;originalSha256:string;readOnly:boolean;kind:'project'|'imported-current';inputSha256?:string;sourceName?:string;projectName?:string;sourceKind?:'workspace'|'project';}
function parseProjectRecoverySource(value:unknown,workspace:unknown):ProjectRecoverySource|undefined{
  const data=value as {format?:unknown;version?:unknown;projectId?:unknown;originalSha256?:unknown;readOnly?:unknown;kind?:unknown;inputSha256?:unknown;sourceName?:unknown;projectName?:unknown;sourceKind?:unknown}|undefined;
  if(!data)return;
  if(data.format!=='mailuo-project-cache-source'||data.version!==1||typeof data.projectId!=='string'||
    typeof data.originalSha256!=='string'||!/^[0-9a-f]{64}$/.test(data.originalSha256)||
    data.readOnly!==undefined&&typeof data.readOnly!=='boolean'||!workspace||typeof workspace!=='object'||(workspace as SavedWorkspace).id!==data.projectId||
    data.kind!==undefined&&data.kind!=='imported-current'||data.kind==='imported-current'&&
    (data.readOnly!==false||typeof data.inputSha256!=='string'||!/^[0-9a-f]{64}$/.test(data.inputSha256)||
     typeof data.sourceName!=='string'||!data.sourceName||typeof data.projectName!=='string'||!data.projectName||data.sourceKind!=='workspace'&&data.sourceKind!=='project'))
    throw Error('invalid project cache source');
  return {projectId:data.projectId,originalSha256:data.originalSha256,readOnly:data.readOnly!==false,kind:data.kind==='imported-current'?'imported-current':'project',
    ...(data.kind==='imported-current'?{inputSha256:data.inputSha256 as string,sourceName:data.sourceName as string,projectName:data.projectName as string,sourceKind:data.sourceKind as 'workspace'|'project'}:{})};
}
export async function loadProjectRecoverySource(key:string):Promise<ProjectRecoverySource|undefined>{
  if(!projectCacheKey(key))return;
  const db=await openLocalWorkspaceDb();
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces');
      const workspace=store.get(key),source=store.get(projectSourcePrefix+key);
      tx.onabort=()=>reject(tx.error??Error('project cache read aborted'));
      tx.oncomplete=()=>{
        try{resolve(parseProjectRecoverySource(source.result,workspace.result));}catch(error){reject(error);}
      };
    });
  }finally{db.close();}
}

function assertProjectCache(record:SavedWorkspace|undefined,source:unknown,snapshot:SavedWorkspace,expectedSha256:string,projectId:string):void{
  const origin=parseProjectRecoverySource(source,record);
  if(!record||!origin)throw Error('项目来源缓存缺失，请保留工作区并重新打开原项目');
  if(origin.projectId!==projectId||origin.originalSha256!==expectedSha256||origin.readOnly||readProjectCacheMarker(record)!=='writable')
    throw Error('项目来源或只读标记不匹配，请重新打开原项目');
  const {localProjectCache:_,localSnapshotSession:sessionMarker,...body}=record as SavedWorkspace&{localProjectCache?:unknown;localSnapshotSession?:unknown};
  if(sessionMarker!==undefined&&sessionMarker!==1)throw Error('项目缓存会话标记无效');
  if(!sameWorkspaceCache(body,snapshot))throw Error('本地工作区缓存已变化，请重新操作');
}
/** Verify provenance and the exact prepared session together in one cache read transaction. */
export async function verifyProjectCache(key:string,snapshot:SavedWorkspace,expectedSha256:string,projectId:string):Promise<void>{
  if(!projectCacheKey(key)||!/^[0-9a-f]{64}$/.test(expectedSha256))throw Error('项目缓存位置或来源摘要无效');
  const db=await openLocalWorkspaceDb();
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces');
      const cached=store.get(key),source=store.get(projectSourcePrefix+key);
      tx.onabort=()=>reject(tx.error??Error('项目缓存读取中止'));
      tx.oncomplete=()=>{
        try{
          assertProjectCache(cached.result,source.result,snapshot,expectedSha256,projectId);
          resolve();
        }catch(error){reject(error);}
      };
    });
  }finally{db.close();}
}

function preparedRecord(key:string,projectId:string,originalSha256:string,outputSha256:string){
  return {format:'mailuo-prepared-project-output',version:1,cacheKey:key,projectId,originalSha256,outputSha256};
}
/** Record verified output bytes together with the exact writable cache and its original source. */
export async function registerPreparedProjectOutput(key:string,snapshot:SavedWorkspace,originalSha256:string,projectId:string,bytes:Uint8Array):Promise<void>{
  if(!projectCacheKey(key)||!/^[0-9a-f]{64}$/.test(originalSha256))throw Error('项目缓存位置或来源摘要无效');
  const project=await decodeProject(bytes),digest=await sha256(bytes);
  if(project.manifest.projectId!==projectId||project.workspace.formatVersion!=='0.5.3'||project.unverifiedResources.length)
    throw Error('准备的项目内容或来源无效');
  const expected=preparedRecord(key,projectId,originalSha256,digest),db=await openLocalWorkspaceDb();
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces');
      const cached=store.get(key),source=store.get(projectSourcePrefix+key),existing=store.get(preparedProjectPrefix+key+':'+digest);
      let failure:unknown;
      existing.onsuccess=()=>{
        try{
          assertProjectCache(cached.result,source.result,snapshot,originalSha256,projectId);
          if(existing.result===undefined)store.add(expected,preparedProjectPrefix+key+':'+digest);
          else if(!sameWorkspaceCache(existing.result,expected))throw Error('已准备项目记录损坏或来源不匹配');
        }catch(error){failure=error;tx.abort();}
      };
      tx.oncomplete=()=>resolve();tx.onabort=()=>reject(failure??tx.error??Error('项目副本记录写入中止'));
    });
  }finally{db.close();}
}

async function verifyRecoveryOutput(key:string,snapshot:SavedWorkspace,originalSha256:string,projectId:string,digest:string):Promise<void>{
  if(digest===originalSha256){await verifyProjectCache(key,snapshot,originalSha256,projectId);return;}
  if(!projectCacheKey(key))throw Error('项目缓存位置无效');
  const db=await openLocalWorkspaceDb();
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces');
      const cached=store.get(key),source=store.get(projectSourcePrefix+key),prepared=store.get(preparedProjectPrefix+key+':'+digest);
      tx.onabort=()=>reject(tx.error??Error('项目来源读取中止'));
      tx.oncomplete=()=>{try{
        assertProjectCache(cached.result,source.result,snapshot,originalSha256,projectId);
        if(!sameWorkspaceCache(prepared.result,preparedRecord(key,projectId,originalSha256,digest)))
          throw Error('原项目摘要不匹配，请选择打开时的原项目或本工作区已生成的项目版本');
        resolve();
      }catch(error){reject(error);}};
    });
  }finally{db.close();}
}

/** Atomically retain the converted project and its exact imported input with the new workspace. */
export async function createImportedProjectCache(key:string,workspace:Workspace,projectBytes:Uint8Array):Promise<void>{
  const project=await decodeProject(projectBytes),digest=await sha256(projectBytes);
  await prepareProjectOpenCache({currentWorkspace:null,currentWorkspaceRevision:0,nextWorkspace:captureLocalWorkspace(workspace),
    details:{sessionId:crypto.randomUUID(),projectId:project.manifest.projectId,name:project.manifest.name,
      readOnly:false,canSave:false,originalSha256:digest,workspaceCacheKey:key},
    importedSource:{projectBytes,sourcePath:'original/input',sourceKind:'workspace'}});
  try{localStorage.setItem('mailuo.recent-workspace.v1',key);}catch{/* the workspace and source are already committed */}
}

/** Missing or changed cached bytes never authorize a reconstructed, lossy export. */
export async function loadImportedProjectBytes(key:string,expectedSha256:string):Promise<Uint8Array>{
  const source=await loadProjectRecoverySource(key);
  if(!source||source.kind!=='imported-current'||source.originalSha256!==expectedSha256)throw Error('导入来源信息不可用，请重选导入时的原文件');
  const db=await openLocalWorkspaceDb();
  try{
    const bytes=await new Promise<unknown>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readonly'),request=tx.objectStore('workspaces').get(importedProjectBytesPrefix+key);
      tx.oncomplete=()=>resolve(request.result);tx.onabort=()=>reject(tx.error??Error('导入来源读取中止'));
    });
    if(!(bytes instanceof Uint8Array)||await sha256(bytes)!==expectedSha256)throw Error('导入原文件缓存缺失或损坏，请重选导入时的原文件');
    return bytes;
  }finally{db.close();}
}

/** Recreate the same unbound project only from the originally imported bytes. */
export async function recoverImportedProjectBytes(key:string,input:Uint8Array,expectedSha256:string):Promise<Uint8Array>{
  const source=await loadProjectRecoverySource(key);
  if(!source||source.kind!=='imported-current'||source.originalSha256!==expectedSha256||!source.inputSha256||!source.sourceName||!source.projectName||!source.sourceKind)
    throw Error('缺少导入来源的恢复信息');
  if(await sha256(input)!==source.inputSha256)throw Error('所选文件与导入时的原文件摘要不匹配');
  const project=source.sourceKind==='project'?await migrateProjectToCurrent(input,{sourceName:source.sourceName}):
    await convertWorkspaceToCurrentProject(input,{name:source.projectName,sourceName:source.sourceName});
  if(await sha256(project)!==expectedSha256)throw Error('无法重建导入时的项目，请保留当前工作区并检查原文件');
  return project;
}

/** Accept the original imported input or pass a project candidate to the full provenance check. */
export async function recoverImportedProjectSelection(key:string,input:Uint8Array,expectedSha256:string):Promise<Uint8Array>{
  const source=await loadProjectRecoverySource(key);
  if(!source||source.kind!=='imported-current'||source.originalSha256!==expectedSha256||!source.inputSha256)throw Error('缺少导入来源的恢复信息');
  if(await sha256(input)===source.inputSha256)return recoverImportedProjectBytes(key,input,expectedSha256);
  try{await decodeProject(input);}catch{throw Error('所选文件与导入时的原文件摘要不匹配，请选择原文件或已生成的项目版本');}
  return input;
}

function sameBytes(a:Uint8Array,b:Uint8Array):boolean{return a.length===b.length&&a.every((byte,index)=>byte===b[index]);}
async function projectWorkspace(snapshot:SavedWorkspace):Promise<{workspace:Workspace;bytes:Uint8Array}>{
  const raw=snapshot.exchangeState?.raw as unknown as Record<string,unknown>|undefined;
  if(raw&&raw.formatVersion!=='0.5.3')throw Error('请先将旧版工作区复制迁移到当前版本');
  await validateLocalSnapshotSession(snapshot);
  const workspace=workspaceFromLocalSession(snapshot),current=serializeWorkspace(workspace);
  const portable=workspace.exchangeState?preserveWorkspaceEdits(workspace.exchangeState.raw,workspace.exchangeState.baseline,current):
    {...current,formatVersion:'0.5.3',exchange:{format:'mailuo-exchange',version:1}};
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
/** Reject an invalid session or forged exchange baseline before publishing it to the cache. */
export async function validateProjectWorkspace(snapshot:SavedWorkspace):Promise<void>{
  if(snapshot.exchangeState)await verifyWorkspaceBaseline(snapshot.exchangeState);
  await validateLocalSnapshotSession(snapshot);
}

/** Create a copy from a workspace whose complete provenance is known to the host. */
export async function createProjectFromWorkspace(snapshot:SavedWorkspace,options:{name:string;origin:'new-v2'|'new-v3'|'standalone-v2'}):Promise<ProjectSession>{
  const raw=snapshot.exchangeState?.raw;
  if(options.origin==='new-v2'){
    if(raw)throw Error('当前工作区已有来源，请使用保留原始材料的方式导出');
  }else if(options.origin==='new-v3'){
    if(!raw||raw.formatVersion!=='0.5.3'||raw.exchange?.origin||raw.exchange?.directory)throw Error('当前工作区来源不匹配，请重新打开原项目');
  }else if(options.origin==='standalone-v2'){
    throw Error('请先从原文件复制迁移旧版工作区');
  }else throw Error('请先确认工作区来源及版本');
  const {workspace,bytes}=await projectWorkspace(snapshot);
  if(snapshot.exchangeState)await verifyWorkspaceBaseline(snapshot.exchangeState);
  const empty=await decodeProject(await createEmptyProject(options.name));
  const manifest=structuredClone(empty.manifest);manifest.projectId=workspace.id;
  if(serializeWorkspace(workspace).views.some(view=>view.id===workspace.view.id))manifest.defaultViewId=workspace.view.id;
  return unboundSession(await encodeProject(await replaceProjectWorkspace({manifest,resources:empty.resources},bytes)));
}

/** Recover a copy from the exact opened project and the host's restored local workspace. */
export async function recoverProjectCopy(snapshot:SavedWorkspace,originalBytes:Uint8Array,expectedSha256:string,key:string):Promise<{session:ProjectSession;name:string}>{
  if(!/^[0-9a-f]{64}$/.test(expectedSha256))throw Error('缺少打开原项目时的摘要');
  const original=await decodeProject(originalBytes),digest=await sha256(originalBytes);
  if(original.workspace.formatVersion!=='0.5.3')throw Error('请先从原文件复制迁移旧版项目');
  if(original.unverifiedResources.length)throw Error('项目中的命名快照尚未验证，无法导出修改');
  const exchange=snapshot.exchangeState;
  if(!exchange)throw Error('缓存工作区缺少原项目来源');
  await verifyRecoveryOutput(key,snapshot,expectedSha256,original.manifest.projectId,digest);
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
    this.readOnly=original.unverifiedResources.length>0||original.workspace.formatVersion!=='0.5.3';this.canSave=!!handle&&!!backupDb&&!!draftDb&&!this.readOnly;
  }
  static async open(bytes:Uint8Array,handle?:ProjectPickerHandle):Promise<BrowserProjectBinding>{
    const original=await decodeProject(bytes);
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
  async stage(snapshot:SavedWorkspace,key:string):Promise<void>{
    if(this.readOnly)throw Error('项目中的命名快照尚未验证，当前项目只能查看');
    await validateLocalSnapshotSession(snapshot);
    const workspace=workspaceFromLocalSession(snapshot),exchange=workspace.exchangeState;
    if(workspace.id!==this.original.manifest.projectId||!exchange||exchange.raw.id!==workspace.id)throw Error('当前工作区与打开的项目不一致');
    await verifyProjectCache(key,snapshot,this.originalSha256,this.original.manifest.projectId);
    await verifyWorkspaceBaseline(exchange);
    const {bytes}=await projectWorkspace(snapshot);
    const updated=await replaceProjectWorkspace(this.original,bytes);
    const projectBytes=await encodeProject(updated);await this.session.setDraft(projectBytes,this.session.read().revision);
  }
  async save(beforeWrite?:()=>Promise<void>){
    if(!this.canSave||!this.draftDb)throw Error('无法直接写回原文件，请下载项目副本');
    const cached=await saveProjectDraft(this.draftDb,this.sessionId,this.session,this.draftCacheRevision);
    this.draftCacheRevision=cached.cacheRevision;
    if(beforeWrite)await beforeWrite();
    return this.session.save();
  }
  async prepareDownload(filename:string):Promise<PreparedProjectDownload>{return prepareBrowserProjectDownload(this.session,filename);}
  async prepareSaveOutput(){return this.session.exportCopy();}
  outputRevisionIs(revision:number){return this.session.read().revision===revision;}
  download(prepared:PreparedProjectDownload){return downloadPreparedProjectCopy(this.session,prepared);}
  async prepareBackupDownload(id:string,filename:string):Promise<{session:ProjectSession;prepared:PreparedProjectDownload}>{
    if(!this.backupDb)throw Error('原文件备份不可用');
    const bytes=await readProjectBackup(this.backupDb,id),session=await openProjectSession(bytes,{validate:async value=>{await decodeProject(value);}});
    return {session,prepared:await prepareBrowserProjectDownload(session,filename)};
  }
  dispose(){this.backupDb?.close();this.draftDb?.close();}
}

export function captureProjectWorkspace(workspace:Workspace):SavedWorkspace{return captureLocalWorkspace(workspace);}
