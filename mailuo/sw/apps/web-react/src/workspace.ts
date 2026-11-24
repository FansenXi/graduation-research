import {SchemaRegistry} from '../../../packages/schema-engine/src/index.js';
import {blankSnapshot,WorkspaceEditor} from '../../../packages/command-engine/src/index.js';
import type {AuthoredLayer,DataOrganization,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {parseResearchContextDocuments,parseResearchContextVersion,type ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import {ShardedPackReader,loadPackBundle} from '../../../packages/data-engine/src/index.js';
import {mergePresentationPolicy,resolvePresentation,type PresentationConfig} from '../../../packages/presentation-engine/src/index.js';
import {decodeZip} from '../../../packages/archive-engine/src/index.js';
import {exportPack,importPack,importWorkspaceJson,exportPackArchive,importPackArchive,decodeWorkspaceV2,decodeWorkspaceV3,decodePackArchiveV2,decodePackArchiveV3,encodePackArchiveV2,encodePackArchiveV3,migrateWorkspaceV2ToV3,type DecodedWorkspaceV2,type DecodedWorkspaceV3,type PortablePack,type PortablePackV2,type PortablePackV3} from '../../../packages/package-io/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,ViewEditor,inspectAuthoredDisplay,createAuthoredLayerWithDepth,type ViewOp,type ViewSession} from '../../../packages/view-engine/src/index.js';
import {assertIndependentViewHistory,assertPreservableJson,executeViewBatch,preserveWorkspaceEdits,stageLayerWorkspaceHistory,
  type CoordinatedLayerHistoryEntry} from '../../../packages/workspace-commands/src/index.js';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';

type ExchangeState={raw:PortablePackV2|PortablePackV3;baseline:PortablePack};
export type Workspace = {id:string;editor:WorkspaceEditor;view:ViewDefinition;viewEditor:ViewEditor;viewEditors:ViewEditor[];implicitView:boolean;presentation:PresentationConfig;organization?:DataOrganization;contexts?:ResearchContextDocument[];contextVersions?:ResearchContextDocument[];exchangeState?:ExchangeState;localSnapshotSession?:1;coordinatedLayerHistory?:CoordinatedLayerHistoryEntry[]};
export type WorkspaceViewEdit=ViewOp|'undo'|'redo';
/** Detached UI projection. Mutating editor methods are reserved for private planning copies. */
export function readWorkspaceProjection(workspace:Workspace):Workspace{
  function protect<T extends object>(value:T,allowed:readonly string[]):T{
    return new Proxy(value,{
      get(target,key){
        if(typeof key==='string'&&!allowed.includes(key)){
          if(key==='transact'||key==='undo'||key==='redo')return ()=>{throw Error('工作区投影不提供写入能力');};
          return undefined;
        }
        const result=Reflect.get(target,key,target);
        if(key==='history')return structuredClone(result);
        return typeof result==='function'?result.bind(target):result;
      },
      set(){throw Error('工作区投影不提供写入能力');},
      defineProperty(){throw Error('工作区投影不提供写入能力');},
      deleteProperty(){throw Error('工作区投影不提供写入能力');},
    });
  }
  const editor=protect(WorkspaceEditor.restoreSession(workspace.editor.exportSession()),
    ['snapshot','schema','canUndo','canRedo','history','exportSession','checkpoint']);
  const viewEditors=workspace.viewEditors.map(view=>protect(ViewEditor.restoreSession(view.exportSession()),
    ['view','canUndo','canRedo','history','exportSession']));
  const index=workspace.viewEditors.indexOf(workspace.viewEditor);
  if(index<0)throw Error('当前视图不可用');
  const viewEditor=viewEditors[index]!,view=viewEditor.view;
  return {...workspace,editor,viewEditor,viewEditors,view,
    organization:workspace.organization&&structuredClone(workspace.organization),
    contexts:workspace.contexts&&structuredClone(workspace.contexts),
    contextVersions:workspace.contextVersions&&structuredClone(workspace.contextVersions),
    exchangeState:workspace.exchangeState&&structuredClone(workspace.exchangeState),
    coordinatedLayerHistory:workspace.coordinatedLayerHistory&&structuredClone(workspace.coordinatedLayerHistory),
    presentation:workspacePresentation(editor,view)};
}
export const contextReferences=(snapshot:GraphSnapshot)=>({
  recordIds:new Set(snapshot.records.keys()),relationIds:new Set(snapshot.relations.keys()),sourceIds:new Set(snapshot.sources.keys()),
});
/** Resolve the effective presentation contract from the (already validated) schema and the view policy. */
function workspacePresentation(editor:WorkspaceEditor,view:ViewDefinition):PresentationConfig{
  return resolvePresentation(editor.schema.toJSON(),view);
}
function createWorkspace(id:string,editor:WorkspaceEditor,authoredViews:ViewDefinition[]=[],organization?:DataOrganization,contexts?:ResearchContextDocument[]):Workspace{
  const viewEditors=(authoredViews.length?authoredViews:[{id:'default',positions:{}}]).map(view=>new ViewEditor(view));
  const viewEditor=viewEditors[0]!;
  const view=viewEditor.view;
  return {id,editor,view,viewEditor,viewEditors,implicitView:authoredViews.length===0,presentation:workspacePresentation(editor,view),organization,contexts};
}
export function updateView(ws:Workspace,ops:ViewOp[]):void{executeViewBatch(ws.viewEditor,ops,undefined,ws.exchangeState?.raw.formatVersion==='0.5.3'?{authoredLayerDepth:'v3'}:{});ws.view=ws.viewEditor.view;}
export function stageWorkspaceViewEdit(ws:Workspace,edit:WorkspaceViewEdit):Workspace{
  const editor=ViewEditor.restoreSession(ws.viewEditor.exportSession());
  if(edit==='undo'||edit==='redo'){
    try{assertIndependentViewHistory(ws.editor,ws.viewEditor,ws.coordinatedLayerHistory??[],edit);}
    catch{throw Error('这一步同时修改了节点或关系与图层，请使用工作区的撤销或重做。');}
    if(!editor[edit]())return ws;
  }else{
    const graph=edit.type==='layer.move'||edit.type==='layer.remove'||edit.type==='node-display.move'||edit.type==='node-displays.position'||
      edit.type==='view.setting'&&(edit.key===AUTHORED_DISPLAY_KEY||edit.key===AUTHORED_STYLES_KEY)?ws.editor.snapshot:undefined;
    executeViewBatch(editor,[edit],graph,ws.exchangeState?.raw.formatVersion==='0.5.3'?{authoredLayerDepth:'v3'}:{});
  }
  const view=editor.view;
  return {...ws,view,viewEditor:editor,
    viewEditors:ws.viewEditors.map(previous=>previous===ws.viewEditor?editor:previous),
    presentation:workspacePresentation(ws.editor,view),
  };
}
export function stageWorkspaceGraphHistory(ws:Workspace,direction:'undo'|'redo'):Workspace{
  const staged=stageLayerWorkspaceHistory(ws.editor,ws.viewEditors,ws.coordinatedLayerHistory??[],direction);
  if(!staged)return ws;
  const activeIndex=ws.viewEditors.indexOf(ws.viewEditor);
  if(activeIndex<0)throw Error('当前视图不可用');
  const viewEditor=staged.viewEditors[activeIndex]!,view=viewEditor.view;
  const implicitView=(direction==='undo'?staged.entry?.beforeImplicitView:staged.entry?.afterImplicitView)??ws.implicitView;
  return {...ws,implicitView,editor:staged.editor,view,viewEditor,viewEditors:staged.viewEditors,
    presentation:workspacePresentation(staged.editor,view)};
}
export function selectWorkspaceView(ws:Workspace,id:string):Workspace{
  const viewEditor=ws.viewEditors.find(candidate=>candidate.view.id===id);
  if(!viewEditor||viewEditor===ws.viewEditor)return ws;
  const view=viewEditor.view;
  return {...ws,view,viewEditor,presentation:workspacePresentation(ws.editor,view)};
}

export const DEFAULT_PACK='history-of-science';
/** `?pack=` accepts safe relative pack directories. */
export function resolvePackName(raw:string|null|undefined):string|null{
  if(raw===null||raw===undefined)return null;
  const segments=raw.split('/');
  // A literal percent is a valid name. Reject only escapes that could become
  // separators, control characters or dot-only segments on further decoding.
  const safeSegment=(segment:string)=>{
    let value=segment;
    for(;;){
      if(!value||/^[. ]+$/.test(value)||/[\/\\\x00-\x1f\x7f-\x9f]/.test(value))return false;
      const decoded=value.replace(/%([0-9a-f]{2})/gi,(_,hex:string)=>String.fromCharCode(parseInt(hex,16)));
      if(decoded===value)return true;
      value=decoded;
    }
  };
  if(segments.some(segment=>!safeSegment(segment)))return null;
  try{segments.forEach(segment=>encodeURIComponent(segment));}catch{return null;}
  return raw;
}
const params=new URLSearchParams(location.search);
const workspaceParam=params.get('workspace');
const workspaceId=workspaceParam&&/^[a-zA-Z0-9-]{1,80}$/.test(workspaceParam)?workspaceParam:null;
export const packName=workspaceId?null:resolvePackName(params.get('pack'));
export function assertPackRequest():void{
  if(!workspaceId&&params.has('pack')&&!packName)throw Error('领域包路径无效，请检查路径后重试。');
}
function withRenderer(key:string,value:string):string{
  const query=new URLSearchParams();
  query.set(key,value);
  const renderer=params.get('renderer');
  if(renderer==='3d')query.set('renderer',renderer);
  return '?'+query.toString();
}
const RECENT_WORKSPACE='mailuo.recent-workspace.v1';
const WORKSPACE_METADATA_PREFIX='metadata:workspace:';
export const LOCAL_SNAPSHOT_PREFIX='local-snapshot:v1:';
export const WORKSPACE_HISTORY_PREFIX='workspace-history:v1:';
export function showWorkspaceStart(){
  return !workspaceId&&!params.has('pack')&&!params.has('resume')&&
    !params.has('renderer')&&params.get('shared-workspace')!=='1';
}
export function newWorkspaceEntry(){
  const id=crypto.randomUUID();
  return {id:`workspace:${id}`,href:withRenderer('workspace',id)};
}
export function newWorkspaceHref(){return newWorkspaceEntry().href;}
export async function resumeWorkspaceHref():Promise<string|undefined>{
  let recent:string|null=null;
  try{recent=localStorage.getItem(RECENT_WORKSPACE);}catch{/* storage unavailable */}
  const db=await openDb();
  try{
    const store=db.transaction('workspaces','readonly').objectStore('workspaces');
    const saved=(key:string)=>new Promise<boolean>((resolve,reject)=>{
      const request=store.getKey(key);
      request.onsuccess=()=>resolve(request.result!==undefined);
      request.onerror=()=>reject(request.error);
    });
    const valid=recent&&/^workspace:[A-Za-z0-9-]{1,80}$/.test(recent)?recent:undefined;
    const [hasRecent,hasLegacy]=await Promise.all([valid?saved(valid):false,saved('state')]);
    if(valid&&hasRecent)return withRenderer('workspace',valid.slice('workspace:'.length));
    if(hasLegacy)return withRenderer('resume','1');
  }finally{db.close();}
}
type SavedWorkspaceMetadata={name?:string;savedAt:number};
export interface SavedWorkspaceLink {href:string;name:string;savedAt?:number;}

export function workspaceNameFromFile(filename:string):string{
  return filename.replace(/(?:\.atlas)?\.(json|zip)$/i,'').trim()||'导入的工作区';
}

export async function listSavedWorkspaces():Promise<SavedWorkspaceLink[]>{
  const db=await openDb();
  try{
    const store=db.transaction('workspaces','readonly').objectStore('workspaces');
    const keys=await new Promise<IDBValidKey[]>((resolve,reject)=>{
      const request=store.getAllKeys();
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    const entries=keys.flatMap(key=>{
      if(typeof key!=='string'||key.startsWith(WORKSPACE_METADATA_PREFIX)||key.startsWith(LOCAL_SNAPSHOT_PREFIX))return [];
      if(key==='state')return [{key,href:withRenderer('resume','1'),fallback:'原本地工作区'}];
      if(/^workspace:[A-Za-z0-9-]{1,80}$/.test(key))return [{key,href:withRenderer('workspace',key.slice('workspace:'.length)),fallback:'未命名工作区'}];
      if(!key.startsWith('pack:'))return [];
      const pack=resolvePackName(key.slice('pack:'.length));
      return pack?[{key,href:withRenderer('pack',pack),fallback:pack===DEFAULT_PACK?'数理史公共骨架':pack==='history-seed'?'摆钟等研究专题':'已保存的领域包'}]:[];
    });
    const links=await Promise.all(entries.map(({key,href,fallback})=>new Promise<SavedWorkspaceLink>((resolve,reject)=>{
      const request=store.get(WORKSPACE_METADATA_PREFIX+key);
      request.onsuccess=()=>{
        const value=request.result as SavedWorkspaceMetadata|undefined;
        resolve({href,name:value?.name??fallback,savedAt:value?.savedAt});
      };
      request.onerror=()=>reject(request.error);
    })));
    return links.sort((a,b)=>(b.savedAt??0)-(a.savedAt??0));
  }finally{db.close();}
}
const PACK_SWITCH_LABELS:Record<string,string>={[DEFAULT_PACK]:'返回原领域包','history-seed':'打开摆钟等研究专题'};
/** Alternate shipped pack for the corpus switch; the loader itself is not limited to these ids. */
export function corpusSwitch():{href:string;label:string}|null{
  if(!packName)return null;
  const target=[DEFAULT_PACK,'history-seed'].find(id=>id!==packName);
  if(!target)return null;
  return {href:withRenderer('pack',target),label:PACK_SWITCH_LABELS[target]??target};
}
const packLoader=(id:string)=>{
  const safe=resolvePackName(id);
  if(!safe)throw Error('领域包路径无效，请检查路径后重试。');
  const base=new URL('./packs/'+safe.split('/').map(encodeURIComponent).join('/')+'/',window.location.href);
  const reads=new Map<string,Promise<string>>();
  return {text(path:string){
    const resource=resolvePackName(path);
    if(!resource)throw Error('领域包内资源路径无效。');
    const url=new URL(resource.split('/').map(encodeURIComponent).join('/'),base);
    if(url.origin!==base.origin||!url.pathname.startsWith(base.pathname))throw Error('领域包内资源路径无效。');
    const existing=reads.get(resource);if(existing)return existing;
    const pending=(async()=>{const response=await fetch(url,{redirect:'error'});
      if(!response.ok)throw Error(`领域包加载失败：${response.status}`);
      return response.text();})();
    reads.set(resource,pending);return pending;
  }};
};
const localId=workspaceId?`workspace:${workspaceId}`:'local.workspace';
export async function loadInitial(id=packName):Promise<Workspace>{
  if(!id)return createEmptyV3Workspace(localId);
  const loader=packLoader(id);
  const {manifest,schema,view,organization,contextDocuments}=await loadPackBundle(loader);
  const registry=new SchemaRegistry(schema);
  const reader=new ShardedPackReader(manifest,loader);
  const [records,relations,sources]=await Promise.all([reader.getRecords(),reader.getRelations(),reader.getSources()]);
  const refs={recordIds:new Set(records.map(record=>record.id)),relationIds:new Set(relations.map(relation=>relation.id)),sourceIds:new Set(sources.map(source=>source.id))};
  if(contextDocuments?.length)parseResearchContextDocuments(contextDocuments,refs);
  // Keep the source manifest and the exact index that the reader validated.
  // These are provenance, not the live index of the editable workspace.
  const recordIndex=JSON.parse(await loader.text(manifest.indexes.recordId));
  const pack:PortablePackV3={format:'mailuo-workspace',formatVersion:'0.5.3',id:manifest.id,schema:registry.toJSON(),records,relations,sources,views:[view],
    exchange:{format:'mailuo-exchange',version:1,domainPackSource:{format:'mailuo-domain-pack-source',version:1,path:id,manifest,recordIndex}},
    ...(organization?{organization}:{}),...(contextDocuments?.length?{contexts:contextDocuments}:{})};
  return workspaceFromExchange(await decodeWorkspaceV3(JSON.stringify(pack)));
}
const STORE='mailuo-v05-workspace';
/** The default workspace can reopen the previous local state. A sample opened explicitly has its own slot. */
const KEY=workspaceId?`workspace:${workspaceId}`:packName?`pack:${packName}`:'state';
type SemanticPolicy={granularityField?:string;rules?:{id?:string;label?:string;enterZoom?:number;exitZoom?:number;allowedTiers?:string[]}[];detailScopeField?:string;[key:string]:unknown};
const semanticPolicy=(view:ViewDefinition)=>view.semanticProjection as SemanticPolicy|undefined;
/** The current pack owns projection policy; cached workspaces may predate new policy fields. */
/** Fill newly added policy fields (labels, detail scope, presentation) without touching cached coordinates or field values. */
function upgradeViewPolicy(viewEditor:ViewEditor,currentView:ViewDefinition):boolean{
  if(viewEditor.view.id!==currentView.id)return false;
  const ops:ViewOp[]=[];
  if(viewEditor.view.contextProjection===undefined&&currentView.contextProjection!==undefined)
    ops.push({type:'view.setting',key:'contextProjection',value:currentView.contextProjection});
  const current=semanticPolicy(currentView),cached=semanticPolicy(viewEditor.view);
  if(current){
    if(!cached){ops.push({type:'view.setting',key:'semanticProjection',value:current});}
    else{
      const freshRules=current.rules??[],cachedRules=cached.rules??[];
      const needsDetail=cached.detailScopeField===undefined&&current.detailScopeField!==undefined;
      const needsLabel=cachedRules.some(rule=>!rule.label&&freshRules.some(fresh=>fresh.id===rule.id&&fresh.label));
      if(needsDetail||needsLabel){
        const merged:SemanticPolicy={...current,...cached,detailScopeField:cached.detailScopeField??current.detailScopeField};
        merged.rules=cachedRules.map(rule=>{const fresh=freshRules.find(candidate=>candidate.id===rule.id);return fresh?{...fresh,...rule,label:rule.label??fresh.label}:rule;});
        ops.push({type:'view.setting',key:'semanticProjection',value:merged});
      }
    }
  }
  const presentationMerge=mergePresentationPolicy(viewEditor.view.presentation,currentView.presentation);
  if(presentationMerge.changed)ops.push({type:'view.setting',key:'presentation',value:presentationMerge.value});
  if(!ops.length)return false;
  viewEditor.transact(ops);
  return true;
}
function readContextVersions(raw:unknown):ResearchContextDocument[]|undefined{
  if(raw===undefined)return;
  if(!Array.isArray(raw))throw Error('invalid context versions');
  const versions=raw.map(parseResearchContextVersion);
  const keys=new Set(versions.map(item=>JSON.stringify([item.context.id,item.context.version])));
  if(keys.size!==versions.length)throw Error('duplicate context version');
  return versions;
}
// Parsing an omitted claim provenance creates [], which the parser itself
// rejects on re-entry. Omission is the equivalent valid input in that case.
function contextValidationInput(items:ResearchContextDocument[]):ResearchContextDocument[]{
  return items.map(item=>{
    const copy=structuredClone(item);
    if(Array.isArray(copy.claims))for(const claim of copy.claims)if(Array.isArray(claim.provenance)&&claim.provenance.length===0)
      delete (claim as {provenance?:unknown}).provenance;
    return copy;
  });
}
export type SavedWorkspace={
  id?:string;implicitView?:boolean;
  session:ReturnType<WorkspaceEditor['exportSession']>;
  viewSession:ViewSession;otherViewSessions?:ViewSession[];activeViewIndex?:number;
  organization?:DataOrganization|null;contexts?:ResearchContextDocument[];contextVersions?:ResearchContextDocument[];
  exchangeState?:ExchangeState;
  localSnapshotSession?:1;
  coordinatedLayerHistory?:CoordinatedLayerHistoryEntry[];
};
function readCoordinatedLayerHistory(value:unknown):CoordinatedLayerHistoryEntry[]|undefined{
  if(value===undefined)return;
  if(!Array.isArray(value))throw Error('invalid joint layer history');
  const revisions=new Set<number>();
  for(const entry of value){
    if(!entry||typeof entry!=='object'||typeof entry.viewId!=='string'||!entry.viewId.trim()||
      !Number.isSafeInteger(entry.beforeGraphRevision)||entry.beforeGraphRevision<0||
      !Number.isSafeInteger(entry.afterGraphRevision)||entry.afterGraphRevision<=entry.beforeGraphRevision||
      revisions.has(entry.afterGraphRevision))throw Error('invalid joint layer history entry');
    if((entry.beforeImplicitView!==undefined||entry.afterImplicitView!==undefined)&&
      (typeof entry.beforeImplicitView!=='boolean'||typeof entry.afterImplicitView!=='boolean'))throw Error('invalid joint layer implicit view history');
    const before=new ViewEditor(entry.beforeView).view,after=new ViewEditor(entry.afterView).view;
    if(before.id!==entry.viewId||after.id!==entry.viewId)throw Error('joint layer history references a different view');
    revisions.add(entry.afterGraphRevision);
  }
  return structuredClone(value) as CoordinatedLayerHistoryEntry[];
}
let pendingSave=Promise.resolve();
/** Wait for saves already queued in this browser instance. Other tabs are checked by the snapshot transaction. */
export function waitForLocalWorkspaceSaves():Promise<void>{return pendingSave;}
export const localWorkspaceKey=KEY;
export const localWorkspaceMetadataPrefix=WORKSPACE_METADATA_PREFIX;
export function saveLocal(workspace:Workspace,key=KEY,displayName?:string):Promise<void>{
  const data:SavedWorkspace=workspace.localSnapshotSession===1?{...captureLocalWorkspace(workspace),localSnapshotSession:1}:
    workspace.exchangeState?.raw.formatVersion==='0.5.3'?captureLocalWorkspace(workspace):{
    id:workspace.id,implicitView:workspace.implicitView,
    session:workspace.editor.exportSession(),viewSession:workspace.viewEditor.exportSession(),
    organization:workspace.organization??null,contexts:workspace.contexts??[],contextVersions:workspace.contextVersions,
  };
  if(workspace.localSnapshotSession!==1&&workspace.exchangeState?.raw.formatVersion!=='0.5.3'&&workspace.exchangeState)data.exchangeState=workspace.exchangeState;
  if(workspace.localSnapshotSession!==1&&workspace.exchangeState?.raw.formatVersion!=='0.5.3'&&workspace.coordinatedLayerHistory!==undefined)data.coordinatedLayerHistory=structuredClone(workspace.coordinatedLayerHistory);
  if(workspace.localSnapshotSession!==1&&workspace.exchangeState?.raw.formatVersion!=='0.5.3'&&workspace.viewEditors.length>1){
    data.activeViewIndex=workspace.viewEditors.indexOf(workspace.viewEditor);
    data.otherViewSessions=workspace.viewEditors.filter(editor=>editor!==workspace.viewEditor).map(editor=>editor.exportSession());
  }
  const write=pendingSave.then(async()=>{
    await writeWorkspace(data,key,displayName);
    if(key.startsWith('workspace:')){
      try{localStorage.setItem(RECENT_WORKSPACE,key);}catch{/* the workspace is already saved */}
    }
  });
  pendingSave=write.catch(()=>{});
  return write;
}
async function writeWorkspace(data:SavedWorkspace,key:string,displayName?:string):Promise<void>{
  const db=await openDb();
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readwrite');
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error??Error('workspace save aborted'));
      const store=tx.objectStore('workspaces');
      const current=store.get(key);
      current.onsuccess=()=>{
        try{
          // The project marker belongs to the cache, not to an editor-provided snapshot.
          const candidate=current.result&&Object.hasOwn(current.result,'localProjectCache')?
            {...data,localProjectCache:structuredClone(current.result.localProjectCache)}:data;
          if((current.result?.exchangeState?.raw?.formatVersion==='0.5.3'||data.exchangeState?.raw?.formatVersion==='0.5.3')&&
            !exactCacheValue(current.result,candidate))throw Error('当前工作区内容只能通过统一操作历史修改');
          if(!exactCacheValue(current.result,candidate))store.put(candidate,key);
        }catch(error){reject(error);tx.abort();}
      };
      const metadataKey=WORKSPACE_METADATA_PREFIX+key;
      const metadata=store.get(metadataKey);
      metadata.onsuccess=()=>{
        try{
          const previous=metadata.result as SavedWorkspaceMetadata|undefined;
          store.put({name:displayName??previous?.name,savedAt:Date.now()} satisfies SavedWorkspaceMetadata,metadataKey);
        }catch(error){
          reject(error);
          tx.abort();
        }
      };
    });
  }finally{
    db.close();
  }
}
function exactCacheValue(a:unknown,b:unknown,seen=new WeakMap<object,object>()):boolean{
  if(Object.is(a,b))return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  if(Array.isArray(a)&&Array.isArray(b)&&a.length!==b.length)return false;
  if(!Array.isArray(a)&&(Object.getPrototypeOf(a)!==Object.prototype||Object.getPrototypeOf(b)!==Object.prototype))return false;
  const previous=seen.get(a);if(previous)return previous===b;seen.set(a,b);
  const first=Object.keys(a).sort(),second=Object.keys(b).sort();
  return first.length===second.length&&first.every((key,index)=>key===second[index]&&
    exactCacheValue((a as Record<string,unknown>)[key],(b as Record<string,unknown>)[key],seen));
}
export async function restoreLocalWithBaseline():Promise<{workspace:Workspace;baseline:unknown}|null>{
  const db=await openDb();const stored=await new Promise<unknown>((resolve,reject)=>{
    const tx=db.transaction('workspaces','readonly');const request=tx.objectStore('workspaces').get(KEY);
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  });db.close();
  if(!stored)return null;
  const value=stored as SavedWorkspace;
  if(Object.hasOwn(value,'localSnapshotSession')){
    if(value.localSnapshotSession!==1)throw Error('unsupported local snapshot session version');
    // Project origin and read-only state belong to the cache envelope, not the snapshot session.
    // Keep the untouched stored value as the baseline for the caller's protection checks.
    const {localSnapshotSession:_,localProjectCache: _projectCache,...session}=value as SavedWorkspace&{localProjectCache?:unknown};
    const {validateLocalSnapshotSession}=await import('./local-snapshots.js');
    await validateLocalSnapshotSession(session);
    return {workspace:workspaceFromLocalSession(session),baseline:structuredClone(stored)};
  }
  const viewEditor=ViewEditor.restoreSession(value.viewSession);
  const viewEditors=(value.otherViewSessions??[]).map(session=>ViewEditor.restoreSession(session));
  const activeIndex=value.activeViewIndex??0;
  if(!Number.isInteger(activeIndex)||activeIndex<0||activeIndex>viewEditors.length)throw Error('invalid saved view index');
  viewEditors.splice(activeIndex,0,viewEditor);
  const editor=WorkspaceEditor.restoreSession(value.session);
  let organization=value.organization??undefined;
  let contexts:ResearchContextDocument[]|undefined;
  const legacyPack=packName??(!workspaceId&&value.id===undefined?DEFAULT_PACK:null);
  if(legacyPack&&!value.exchangeState){
    try{
      const bundle=await loadPackBundle(packLoader(legacyPack));
      upgradeViewPolicy(viewEditor,bundle.view);
      if(value.organization===undefined)organization=bundle.organization;
      if(value.contexts===undefined&&bundle.contextDocuments?.length){
        contexts=parseResearchContextDocuments(bundle.contextDocuments,contextReferences(editor.snapshot));
      }
    }catch{/* offline cache keeps working without data organisation/contexts */}
  }
  const view=viewEditor.view;
  if(value.contexts!==undefined)contexts=parseResearchContextDocuments(contextValidationInput(value.contexts),contextReferences(editor.snapshot));
  const workspace:Workspace={id:value.id??legacyPack??'local.workspace',implicitView:value.implicitView??false,
    editor,view,viewEditor,viewEditors,presentation:workspacePresentation(editor,view),organization,contexts,
    contextVersions:readContextVersions(value.contextVersions===undefined?undefined:contextValidationInput(value.contextVersions)),exchangeState:value.exchangeState,
    coordinatedLayerHistory:readCoordinatedLayerHistory(value.coordinatedLayerHistory)};
  if(workspace.exchangeState)await materializeWorkspace(workspace);
  return {workspace,baseline:structuredClone(stored)};
}
export async function restoreLocal():Promise<Workspace|null>{return (await restoreLocalWithBaseline())?.workspace??null;}
export function openLocalWorkspaceDb():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{
  const request=indexedDB.open(STORE,1);
  request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('workspaces'))request.result.createObjectStore('workspaces');};
  request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
});}
const openDb=openLocalWorkspaceDb;
export function serializeWorkspace(ws:Workspace){
  const views=ws.implicitView&&!ws.viewEditor.canUndo?[]:ws.viewEditors.map(editor=>editor.view);
  return {...exportPack(ws.id,ws.editor.snapshot,ws.editor.schema,views,ws.contexts??[]),organization:ws.organization,contextVersions:ws.contextVersions};
}
function checkLocalSessionValue(value:unknown,path:string,ancestors=new Set<object>()):void{
  if(value===undefined||value===null||['string','boolean','number'].includes(typeof value))return;
  if(typeof value!=='object')throw Error(`unsupported local session value: ${path}`);
  if(ancestors.has(value))throw Error(`cyclic local session value: ${path}`);
  if(!Array.isArray(value)&&Object.getPrototypeOf(value)!==Object.prototype)throw Error(`unsupported local session object: ${path}`);
  if(Object.getOwnPropertySymbols(value).length)throw Error(`unsupported local session symbol: ${path}`);
  ancestors.add(value);
  for(const [key,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))){
    if(Array.isArray(value)&&key==='length')continue;
    if(!descriptor.enumerable||!('value' in descriptor))throw Error(`unsupported local session property: ${path}[${JSON.stringify(key)}]`);
    checkLocalSessionValue(descriptor.value,`${path}[${JSON.stringify(key)}]`,ancestors);
  }
  ancestors.delete(value);
}
/** Capture a self-contained, independent session, including every view's undo/redo history. */
export function captureLocalWorkspace(ws:Workspace):SavedWorkspace{
  const activeViewIndex=ws.viewEditors.indexOf(ws.viewEditor);
  if(activeViewIndex<0||ws.viewEditors.filter(editor=>editor===ws.viewEditor).length!==1)throw Error('invalid active view');
  const data:SavedWorkspace={id:ws.id,implicitView:ws.implicitView,
    session:ws.editor.exportSession(),viewSession:ws.viewEditor.exportSession(),
    otherViewSessions:ws.viewEditors.filter(editor=>editor!==ws.viewEditor).map(editor=>editor.exportSession()),activeViewIndex};
  if(ws.organization!==undefined)data.organization=ws.organization;
  if(ws.contexts!==undefined)data.contexts=ws.contexts;
  if(ws.contextVersions!==undefined)data.contextVersions=ws.contextVersions;
  if(ws.exchangeState!==undefined)data.exchangeState=ws.exchangeState;
  if(ws.coordinatedLayerHistory!==undefined)data.coordinatedLayerHistory=ws.coordinatedLayerHistory;
  checkLocalSessionValue(data,'session');
  return structuredClone(data);
}
/** Rehydrate a captured session without fetching or upgrading a built-in pack. */
export function workspaceFromLocalSession(value:SavedWorkspace):Workspace{
  if(typeof value.id!=='string'||!value.id.trim()||typeof value.implicitView!=='boolean')throw Error('invalid local workspace identity');
  const viewEditor=ViewEditor.restoreSession(value.viewSession);
  const viewEditors=(value.otherViewSessions??[]).map(session=>ViewEditor.restoreSession(session));
  const activeIndex=value.activeViewIndex??0;
  if(!Number.isInteger(activeIndex)||activeIndex<0||activeIndex>viewEditors.length)throw Error('invalid saved view index');
  viewEditors.splice(activeIndex,0,viewEditor);
  if(new Set(viewEditors.map(editor=>editor.view.id)).size!==viewEditors.length)throw Error('duplicate saved view id');
  const editor=WorkspaceEditor.restoreSession(value.session),view=viewEditor.view;
  // The context parser emits [] for an omitted claim provenance, but rejects
  // that same [] as input. Validate the equivalent omitted form and retain the
  // exact captured session, including opaque fields and optional properties.
  if(value.contexts!==undefined)parseResearchContextDocuments(contextValidationInput(value.contexts),contextReferences(editor.snapshot));
  if(value.contextVersions!==undefined)readContextVersions(contextValidationInput(value.contextVersions));
  const contexts=structuredClone(value.contexts),contextVersions=structuredClone(value.contextVersions);
  return {id:value.id,implicitView:value.implicitView,editor,view,viewEditor,viewEditors,
    presentation:workspacePresentation(editor,view),organization:value.organization??undefined,contexts,
    contextVersions,exchangeState:value.exchangeState,localSnapshotSession:1,
    coordinatedLayerHistory:readCoordinatedLayerHistory(value.coordinatedLayerHistory)};
}
function workspaceFromImported(imported:ReturnType<typeof importPack>):Workspace{
  let contexts:ResearchContextDocument[]|undefined;
  if(imported.contexts?.length){
    const snapshot=imported.editor.snapshot;
    const refs={recordIds:new Set(snapshot.records.keys()),relationIds:new Set(snapshot.relations.keys()),sourceIds:new Set(snapshot.sources.keys())};
    contexts=parseResearchContextDocuments(imported.contexts,refs);
  }
  return {...createWorkspace(imported.id,imported.editor,imported.views,imported.organization,contexts),
    contextVersions:readContextVersions(imported.contextVersions)};
}
function workspaceFromExchange(exchange:DecodedWorkspaceV2|DecodedWorkspaceV3):Workspace{
  const ws=workspaceFromImported({...exchange,id:exchange.raw.id});
  const baseline=structuredClone(serializeWorkspace(ws));
  return {...ws,exchangeState:{raw:exchange.raw,baseline}};
}
export async function parseWorkspace(textValue:string,defaultId=localId):Promise<Workspace>{
  const format=JSON.parse(textValue);
  if(format?.format==='mailuo-workspace'&&format.formatVersion==='0.5.2'){
    return workspaceFromExchange(await decodeWorkspaceV2(textValue));
  }
  if(format?.format==='mailuo-workspace'&&format.formatVersion==='0.5.3'){
    return workspaceFromExchange(await decodeWorkspaceV3(textValue));
  }
  return workspaceFromImported(importWorkspaceJson(textValue,defaultId));
}

export async function parseWorkspaceArchive(bytes:Uint8Array):Promise<Workspace>{
  const manifest=decodeZip(bytes)['manifest.json'];
  if(manifest&&JSON.parse(manifest)?.version===2){
    return workspaceFromExchange(await decodePackArchiveV2(bytes));
  }
  if(manifest&&JSON.parse(manifest)?.version===3){
    return workspaceFromExchange(await decodePackArchiveV3(bytes));
  }
  return workspaceFromImported(importPackArchive(bytes));
}
/** Materialize and validate one session before it is exported or projected. */
export async function materializeWorkspace(ws:Workspace):Promise<PortablePack|PortablePackV2|PortablePackV3>{
  const current=serializeWorkspace(ws);
  const exchange=ws.exchangeState;
  if(!exchange){importPack(current);return current;}
  for(const key of ['schema','records','relations','sources','views'] as const)assertPreservableJson(current[key],`workspace.${key}`);
  if(current.organization!==undefined)assertPreservableJson(current.organization,'workspace.organization');
  const raw=preserveWorkspaceEdits(exchange.raw,exchange.baseline,current);
  assertPreservableJson(raw,'workspace');
  return raw.formatVersion==='0.5.3'?(await decodeWorkspaceV3(JSON.stringify(raw))).raw:(await decodeWorkspaceV2(JSON.stringify(raw))).raw;
}
/** Captures graph, view, version and evidence from one frozen session. */
export async function captureWorkspaceProjection(ws:Workspace):Promise<{formatVersion:'0.5.1'|'0.5.2'|'0.5.3';view:ViewDefinition;graph:GraphSnapshot;presentation:PresentationConfig;workspace:PortablePack|PortablePackV2|PortablePackV3}>{
  const frozen=workspaceFromLocalSession(captureLocalWorkspace(ws));
  const raw=await materializeWorkspace(frozen);
  return {formatVersion:raw.formatVersion,view:frozen.viewEditor.view,graph:frozen.editor.snapshot,presentation:structuredClone(frozen.presentation),workspace:raw};
}
export interface NewWorkspaceLayerPlan {token:object;operation:ViewOp;}
const newLayerPlans=new WeakMap<object,{baseline:SavedWorkspace;operation:ViewOp}>();
/** Plan against the whole current session; no existing layer moves. */
export function planNewWorkspaceLayer(ws:Workspace,layer:AuthoredLayer,options:{spacing?:number}={}):NewWorkspaceLayerPlan{
  if(ws.exchangeState?.raw.formatVersion!=='0.5.3')throw Error('新图层的独立深度需要先创建 V3 工作区副本');
  const display=inspectAuthoredDisplay(ws.viewEditor.view);
  if(display.status==='occupied')throw Error('图层字段已被其他数据占用');
  const config=display.status==='authored'?display.config:{format:'mailuo-authored-display' as const,version:1 as const,layers:[],nodeDisplays:[],relationDisplays:[]};
  const operation:ViewOp={type:'view.setting',key:AUTHORED_DISPLAY_KEY,value:createAuthoredLayerWithDepth(config,layer,options)};
  const token={};newLayerPlans.set(token,{baseline:captureLocalWorkspace(ws),operation:structuredClone(operation)});
  return {token,operation:structuredClone(operation)};
}
/** Stage only if graph, all views and evidence still match the planned session. */
export function stageNewWorkspaceLayer(ws:Workspace,plan:NewWorkspaceLayerPlan):Workspace{
  const saved=plan?.token&&newLayerPlans.get(plan.token);
  if(!saved||!sameValue(saved.baseline,captureLocalWorkspace(ws)))throw Error('工作区已变化，请重新规划图层');
  return stageWorkspaceViewEdit(ws,structuredClone(saved.operation));
}
/** Create a new V3 workspace; importing old data always uses a separate migration. */
export async function createEmptyV3Workspace(id:string):Promise<Workspace>{
  if(typeof id!=='string'||!id.trim())throw Error('工作区需要有效标识');
  const raw:PortablePackV3={format:'mailuo-workspace',formatVersion:'0.5.3',id,
    schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],sources:[],views:[],exchange:{format:'mailuo-exchange',version:1}};
  return workspaceFromExchange(await decodeWorkspaceV3(JSON.stringify(raw)));
}
/** Migrate a separate V2 copy; legacy extension collisions abort without changing the source. */
export async function createV3WorkspaceCopy(ws:Workspace,id:string):Promise<Workspace>{
  if(typeof id!=='string'||!id.trim())throw Error('工作区副本需要名称');
  const raw=await materializeWorkspace(ws);
  if(raw.formatVersion!=='0.5.2')throw Error('请先创建 V2 工作区副本，再迁移到 V3');
  const migrated=await migrateWorkspaceV2ToV3({...raw,id});
  return workspaceFromExchange(await decodeWorkspaceV3(JSON.stringify(migrated)));
}
export async function encodeWorkspaceArchive(ws:Workspace):Promise<Uint8Array>{
  const current=await materializeWorkspace(ws);
  return current.formatVersion==='0.5.3'?encodePackArchiveV3(current):current.formatVersion==='0.5.2'?encodePackArchiveV2(current):exportPackArchive(current);
}
export async function downloadWorkspaceArchive(ws:Workspace){
  const archive=await encodeWorkspaceArchive(ws);
  const safeCopy=new Uint8Array(archive.length);safeCopy.set(archive);const blob=new Blob([safeCopy.buffer],{type:'application/zip'});
  const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download='mailuo-workspace.atlas.zip';anchor.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),2000);
}
