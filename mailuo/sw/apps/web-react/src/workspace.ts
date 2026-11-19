import {SchemaRegistry} from '../../../packages/schema-engine/src/index.js';
import {WorkspaceEditor} from '../../../packages/command-engine/src/index.js';
import type {DataOrganization,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {parseResearchContextDocuments,parseResearchContextVersion,type ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import {ShardedPackReader,loadPackBundle,webAssetLoader} from '../../../packages/data-engine/src/index.js';
import {mergePresentationPolicy,resolvePresentation,type PresentationConfig} from '../../../packages/presentation-engine/src/index.js';
import {exportPack,importPack,exportPackArchive,importPackArchive,type PortablePack} from '../../../packages/package-io/src/index.js';
import {ViewEditor,type ViewOp,type ViewSession} from '../../../packages/view-engine/src/index.js';

export type Workspace = {editor:WorkspaceEditor;view:ViewDefinition;viewEditor:ViewEditor;presentation:PresentationConfig;organization?:DataOrganization;contexts?:ResearchContextDocument[];contextVersions?:ResearchContextDocument[]};
export const contextReferences=(snapshot:GraphSnapshot)=>({
  recordIds:new Set(snapshot.records.keys()),relationIds:new Set(snapshot.relations.keys()),sourceIds:new Set(snapshot.sources.keys()),
});
/** Resolve the effective presentation contract from the (already validated) schema and the view policy. */
function workspacePresentation(editor:WorkspaceEditor,view:ViewDefinition):PresentationConfig{
  return resolvePresentation(editor.schema.toJSON(),view);
}
export function createWorkspace(editor:WorkspaceEditor, view:ViewDefinition, organization?:DataOrganization, contexts?:ResearchContextDocument[]):Workspace{
  return {editor,view:structuredClone(view),viewEditor:new ViewEditor(view),presentation:workspacePresentation(editor,view),organization,contexts};
}
export function updateView(ws:Workspace,ops:Parameters<ViewEditor['transact']>[0]):void{ws.viewEditor.transact(ops);ws.view=ws.viewEditor.view;}

export const DEFAULT_PACK='history-of-science';
const PACK_SEGMENT=/^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** `?pack=` accepts any safe relative pack directory; invalid values fall back to the default pack. */
export function resolvePackName(raw:string|null|undefined):string|null{
  if(raw===null||raw===undefined)return null;
  const value=raw.trim();
  if(!value)return null;
  const segments=value.split('/');
  if(segments.length>4)return null;
  if(segments.some(segment=>!PACK_SEGMENT.test(segment)||segment==='.'||segment==='..'))return null;
  return value;
}
export const packName=resolvePackName(new URLSearchParams(location.search).get('pack'))??DEFAULT_PACK;
export function packHref(id:string):string{
  const query=new URLSearchParams();
  if(id!==DEFAULT_PACK)query.set('pack',id);
  const renderer=new URLSearchParams(location.search).get('renderer');
  if(renderer==='2d'||renderer==='3d')query.set('renderer',renderer);
  return '?'+query.toString();
}
const PACK_SWITCH_LABELS:Record<string,string>={[DEFAULT_PACK]:'返回原领域包','history-seed':'打开摆钟等研究专题'};
/** Alternate shipped pack for the corpus switch; the loader itself is not limited to these ids. */
export function corpusSwitch():{href:string;label:string}|null{
  const target=[DEFAULT_PACK,'history-seed'].find(id=>id!==packName);
  if(!target)return null;
  return {href:packHref(target),label:PACK_SWITCH_LABELS[target]??target};
}
const BASE=new URL('./packs/'+packName+'/',window.location.href);
const defaultPackLoader=webAssetLoader(BASE.href);
export async function loadInitial(id=packName):Promise<Workspace>{
  const loader=id===packName?defaultPackLoader:webAssetLoader(new URL("./packs/"+id+"/",window.location.href).href);
  const {manifest,schema,view,organization,contextDocuments}=await loadPackBundle(loader);
  const registry=new SchemaRegistry(schema);
  const reader=new ShardedPackReader(manifest,loader);
  const [records,relations,sources]=await Promise.all([reader.getRecords(),reader.getRelations(),reader.getSources()]);
  const pack:PortablePack={format:'mailuo-workspace',formatVersion:'0.5.1',id:manifest.id,schema:registry.toJSON(),records,relations,sources,views:[view]};
  const imported=importPack(pack);
  const refs={recordIds:new Set(records.map(record=>record.id)),relationIds:new Set(relations.map(relation=>relation.id)),sourceIds:new Set(sources.map(source=>source.id))};
  const contexts=contextDocuments?.length?parseResearchContextDocuments(contextDocuments,refs):undefined;
  return createWorkspace(imported.editor,imported.views[0]!,organization,contexts);
}
const STORE='mailuo-v05-workspace';
/** Keep the pre-contract cache keys so existing local workspaces restore after the upgrade. */
const KEY=packName===DEFAULT_PACK?'state':packName;
type SemanticPolicy={granularityField?:string;rules?:{id?:string;label?:string;enterZoom?:number;exitZoom?:number;allowedTiers?:string[]}[];detailScopeField?:string;[key:string]:unknown};
const semanticPolicy=(view:ViewDefinition)=>view.semanticProjection as SemanticPolicy|undefined;
/** The current pack owns projection policy; cached workspaces may predate new policy fields. */
async function currentPackView():Promise<ViewDefinition|null>{
  try{const bundle=await loadPackBundle(defaultPackLoader);return bundle.view;}catch{return null;}
}
/** Fill newly added policy fields (labels, detail scope, presentation) without touching cached coordinates or field values. */
export async function upgradeViewPolicy(viewEditor:ViewEditor):Promise<boolean>{
  const currentView=await currentPackView();if(!currentView||viewEditor.view.id!==currentView.id)return false;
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
type SavedWorkspace={session:ReturnType<WorkspaceEditor['exportSession']>;viewSession:ViewSession;organization?:DataOrganization|null;contexts?:ResearchContextDocument[];contextVersions?:ResearchContextDocument[]};
export async function saveLocal(data:SavedWorkspace):Promise<void>{
  const db=await openDb();
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readwrite');
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error??Error('workspace save aborted'));
      tx.objectStore('workspaces').put(data,KEY);
    });
  }finally{
    db.close();
  }
}
export async function restoreLocal():Promise<Workspace|null>{
  const db=await openDb();const stored=await new Promise<unknown>((resolve,reject)=>{
    const tx=db.transaction('workspaces','readonly');const request=tx.objectStore('workspaces').get(KEY);
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  });db.close();
  if(!stored)return null;
  const value=stored as SavedWorkspace;
  const viewEditor=ViewEditor.restoreSession(value.viewSession);
  await upgradeViewPolicy(viewEditor);
  const editor=WorkspaceEditor.restoreSession(value.session);
  const view=viewEditor.view;
  let organization=value.organization??undefined;
  let contexts:ResearchContextDocument[]|undefined;
  try{
    const bundle=await loadPackBundle(defaultPackLoader);
    if(value.organization===undefined)organization=bundle.organization;
    if(value.contexts===undefined&&bundle.contextDocuments?.length){
      const snapshot=editor.snapshot;
      const refs={recordIds:new Set(snapshot.records.keys()),relationIds:new Set(snapshot.relations.keys()),sourceIds:new Set(snapshot.sources.keys())};
      contexts=parseResearchContextDocuments(bundle.contextDocuments,refs);
    }
  }catch{/* offline cache keeps working without data organisation/contexts */}
  if(value.contexts!==undefined)contexts=parseResearchContextDocuments(value.contexts,contextReferences(editor.snapshot));
  return {editor,view,viewEditor,presentation:workspacePresentation(editor,view),organization,contexts,contextVersions:readContextVersions(value.contextVersions)};
}
function openDb():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{
  const request=indexedDB.open(STORE,1);
  request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('workspaces'))request.result.createObjectStore('workspaces');};
  request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
});}
export function serializeWorkspace(ws:Workspace){return {...exportPack('local.history',ws.editor.snapshot,ws.editor.schema,[ws.view],ws.contexts??[]),organization:ws.organization,contextVersions:ws.contextVersions};}
function workspaceFromImported(imported:ReturnType<typeof importPack>):Workspace{
  const view=imported.views[0]??{id:'default',positions:{}};
  let contexts:ResearchContextDocument[]|undefined;
  if(imported.contexts?.length){
    const snapshot=imported.editor.snapshot;
    const refs={recordIds:new Set(snapshot.records.keys()),relationIds:new Set(snapshot.relations.keys()),sourceIds:new Set(snapshot.sources.keys())};
    contexts=parseResearchContextDocuments(imported.contexts,refs);
  }
  return {...createWorkspace(imported.editor,view,imported.organization,contexts),
    contextVersions:readContextVersions(imported.contextVersions)};
}
export function parseWorkspace(textValue:string):Workspace{const data=JSON.parse(textValue) as PortablePack;return workspaceFromImported(importPack(data));}
export function downloadWorkspace(ws:Workspace){const blob=new Blob([JSON.stringify(serializeWorkspace(ws),null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download='mailuo-workspace.json';link.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);}

export function parseWorkspaceArchive(bytes:Uint8Array):Workspace{
  const imported=importPackArchive(bytes);
  return workspaceFromImported(imported);
}
export function downloadWorkspaceArchive(ws:Workspace){
  const archive=exportPackArchive(serializeWorkspace(ws));
  const safeCopy=new Uint8Array(archive.length);safeCopy.set(archive);const blob=new Blob([safeCopy.buffer],{type:'application/zip'});
  const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download='mailuo-workspace.atlas.zip';anchor.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),2000);
}
