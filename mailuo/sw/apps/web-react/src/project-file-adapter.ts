import {browserProjectFileTarget,decodeProject,downloadPreparedProjectCopy,encodeProject,openProjectBackupDatabase,openProjectDraftDatabase,
  openProjectSession,prepareBrowserProjectDownload,readProjectBackup,replaceProjectWorkspace,saveProjectDraft,
  type BrowserProjectHandle,type OpenProject,type PreparedProjectDownload,type ProjectFileTarget,type ProjectSession} from '../../../packages/project-files/src/index.js';
import {preserveWorkspaceEdits} from '../../../packages/workspace-commands/src/index.js';
import {validateLocalSnapshotSession} from './local-snapshots.js';
import {captureLocalWorkspace,parseWorkspace,selectWorkspaceView,serializeWorkspace,workspaceFromLocalSession,type SavedWorkspace,type Workspace} from './workspace.js';

export interface ProjectOpenDetails {sessionId:string;name:string;readOnly:boolean;canSave:boolean;}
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

/** Owns one open file and its independent project cache. */
export class BrowserProjectBinding {
  readonly sessionId=crypto.randomUUID();
  readonly readOnly:boolean;
  readonly canSave:boolean;
  readonly name:string;
  readonly workspace:Workspace;
  private draftCacheRevision:number|null=null;
  private constructor(private readonly original:OpenProject,private readonly session:ProjectSession,
    workspace:Workspace,private readonly handle?:ProjectPickerHandle,private readonly backupDb?:IDBDatabase,private readonly draftDb?:IDBDatabase){
    this.workspace=workspace;this.name=original.manifest.name;
    this.readOnly=original.unverifiedResources.length>0;this.canSave=!!handle&&!!backupDb&&!!draftDb&&!this.readOnly;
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
  details():ProjectOpenDetails{return {sessionId:this.sessionId,name:this.name,readOnly:this.readOnly,canSave:this.canSave};}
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
