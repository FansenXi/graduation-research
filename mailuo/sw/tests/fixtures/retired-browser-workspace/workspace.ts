// In-memory fixture for the retired browser history contract. Production workspace data comes from the project service.
import {WorkspaceEditor} from '../../../packages/command-engine/src/index.js';
import type {AuthoredLayer,DataOrganization,GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {parseResearchContextDocuments,parseResearchContextVersion,type ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import {resolvePresentation,type PresentationConfig} from '../../../packages/presentation-engine/src/index.js';
import {exportPack,importPack,importWorkspaceJson,exportPackArchive,decodeWorkspaceV2,decodeWorkspaceV3,encodePackArchiveV2,encodePackArchiveV3,migrateWorkspaceV2ToV3,type DecodedWorkspaceV2,type DecodedWorkspaceV3,type PortablePack,type PortablePackV2,type PortablePackV3} from '../../../packages/package-io/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,ViewEditor,inspectAuthoredDisplay,createAuthoredLayerWithDepth,type ViewOp,type ViewSession} from '../../../packages/view-engine/src/index.js';
import {assertIndependentViewHistory,assertPreservableJson,executeViewBatch,preserveWorkspaceEdits,stageLayerWorkspaceHistory,
  type CoordinatedLayerHistoryEntry} from '../../../packages/workspace-commands/src/index.js';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';

type ExchangeState={raw:PortablePackV2|PortablePackV3;baseline:PortablePack};
export type Workspace = {id:string;editor:WorkspaceEditor;view:ViewDefinition;viewEditor:ViewEditor;viewEditors:ViewEditor[];implicitView:boolean;presentation:PresentationConfig;organization?:DataOrganization;contexts?:ResearchContextDocument[];contextVersions?:ResearchContextDocument[];exchangeState?:ExchangeState;localSnapshotSession?:1;coordinatedLayerHistory?:CoordinatedLayerHistoryEntry[]};
export type WorkspaceViewEdit=ViewOp|'undo'|'redo';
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
export async function parseWorkspace(textValue:string,defaultId='workspace:test'):Promise<Workspace>{
  const format=JSON.parse(textValue);
  if(format?.format==='mailuo-workspace'&&format.formatVersion==='0.5.2'){
    return workspaceFromExchange(await decodeWorkspaceV2(textValue));
  }
  if(format?.format==='mailuo-workspace'&&format.formatVersion==='0.5.3'){
    return workspaceFromExchange(await decodeWorkspaceV3(textValue));
  }
  return workspaceFromImported(importWorkspaceJson(textValue,defaultId));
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
