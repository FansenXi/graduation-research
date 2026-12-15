import type {DataOrganization, GraphSnapshot, ViewDefinition} from '../../../packages/core-model/src/index.js';
import {hasFrozenJsonProof} from '../../../packages/core-model/src/json-data.ts';
import {parseResearchContextDocuments, type ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import {createFrozenWorkspaceProjectionReaderV3,decodeWorkspaceProjectionV3, type PortablePackV3} from '../../../packages/package-io/src/index.js';
import {captureWorkspaceSnapshot,type CommitWorkspaceText} from './commit-workspace';
import type {RemoteCommitResult,RemoteProjectSnapshot} from './project-client';
import {resolvePresentation, type PresentationConfig} from '../../../packages/presentation-engine/src/index.js';
import {SchemaRegistry} from '../../../packages/schema-engine/src/index.js';
import {canvasNodeRequestIds,planCanvasNodeIntent,type CanvasNodeCreationInput} from '../../../packages/workspace-commands/src/canvas-node-create.js';
import {planDirectCanvasLink,type CanvasLinkIntent} from '../../../packages/workspace-commands/src/canvas-link.js';
import {sameOrderedJson} from '../../../packages/workspace-commands/src/value-equality.js';
import {inspectAuthoredDisplay,type ViewOp} from '../../../packages/view-engine/src/index.js';

interface GraphProjection {
  readonly snapshot: GraphSnapshot;
  readonly schema: SchemaRegistry;
  /** Independent lookup maps over immutable rows, only on sealed projections. */
  panelSnapshot?:()=>GraphSnapshot;
}

interface ViewProjection {
  readonly view: ViewDefinition;
}

/** The current service snapshot and its display projections. Selecting a view is local to the editor window. */
export interface Workspace {
  readonly id: string;
  readonly exchangeState: {readonly raw: PortablePackV3};
  readonly editor: GraphProjection;
  readonly view: ViewDefinition;
  readonly viewEditor: ViewProjection;
  readonly viewEditors: ViewProjection[];
  readonly implicitView: boolean;
  readonly presentation: PresentationConfig;
  readonly organization?: DataOrganization;
  readonly contexts?: ResearchContextDocument[];
  readonly contextVersions?: ResearchContextDocument[];
}

export type WorkspaceViewEdit = ViewOp | 'undo' | 'redo';

type ExchangeState=Workspace['exchangeState'];
const sealedSources=new WeakMap<ExchangeState,{document:PortablePackV3;getter:()=>PortablePackV3}>();

// Only the service's verified tree can be shared. Keep the original
// editable exchange API, but detach once, before the first public read.
function sealedExchange(document:PortablePackV3):ExchangeState{
  if(!hasFrozenJsonProof(document))throw Error('项目投影缺少不可变工作区。');
  const state={
    get raw(){
      if(sealedSources.has(state)){
        document=structuredClone(document);
        sealedSources.delete(state);
      }
      return document;
    },
    set raw(value:PortablePackV3){
      sealedSources.delete(state);
      document=value;
    },
  };
  sealedSources.set(state,{document,getter:Object.getOwnPropertyDescriptor(state,'raw')!.get!});
  return state;
}

/** Once raw has escaped, all checks must see that local copy, including
 * edits made through any view selection sharing this exchange state. */
export function readExchange(state:ExchangeState):Readonly<PortablePackV3>;
export function readExchange(state:ExchangeState|undefined):Readonly<PortablePackV3>|undefined;
export function readExchange(state:ExchangeState|undefined){
  if(!state)return;
  const source=sealedSources.get(state);
  return source&&Object.getOwnPropertyDescriptor(state,'raw')?.get===source.getter?source.document:state.raw;
}

// The projection already owns a detached graph. Keep the lookup scoped to
// that exact editor so that changing views is free and older revisions can
// be collected. Neither callers nor plan results receive its mutable maps.
const projectionData = new WeakMap<GraphProjection, Pick<Awaited<ReturnType<typeof decodeWorkspaceProjectionV3>>, 'snapshot' | 'schema'>>();
function privateGraph(workspace: Workspace) {
  return projectionData.get(workspace.editor)?.snapshot ?? workspace.editor.snapshot;
}
export function workspaceRecord(workspace: Workspace | null | undefined, id: string) {
  const row = workspace && privateGraph(workspace).records.get(id);
  return row ? structuredClone(row) : undefined;
}
export function workspaceRelation(workspace: Workspace | null | undefined, id: string) {
  const row = workspace && privateGraph(workspace).relations.get(id);
  return row ? structuredClone(row) : undefined;
}
export function workspaceSource(workspace: Workspace | null | undefined, id: string) {
  const row = workspace && privateGraph(workspace).sources.get(id);
  return row ? structuredClone(row) : undefined;
}
export function workspaceHas(workspace: Workspace | null | undefined, kind: 'records' | 'relations' | 'sources', id: string) {
  return !!workspace && privateGraph(workspace)[kind].has(id);
}
function planningEditor(workspace: Workspace) {
  const data = projectionData.get(workspace.editor);
  return data ? {snapshot: data.snapshot, schema: new SchemaRegistry(data.schema)} : workspace.editor;
}
export function planWorkspaceNode(workspace: Workspace, input: CanvasNodeCreationInput, requestId: string) {
  return planCanvasNodeIntent(planningEditor(workspace), workspace.view, input, canvasNodeRequestIds(requestId));
}
export interface RecordCreationIntent {viewId:string;recordId:string;typeId?:string;fields:Record<string,unknown>;name:string;layerId?:string;anchorId?:string;}
/** Predict only the identities and record that the service must publish. */
export function expectedRecordCreation(workspace: Workspace, intent: RecordCreationIntent, requestId: string) {
  const editor=planningEditor(workspace),graph=editor.snapshot;
  if(workspace.view.id!==intent.viewId||graph.records.has(intent.recordId))throw Error('工作区已变化，请重新操作。');
  const existing=intent.typeId?editor.schema.getRecordType(intent.typeId):undefined;
  if(intent.typeId&&!existing)throw Error('所选类型已不存在，请重新选择。');
  const typeId=existing?.id??`record.default.${requestId}`;
  const record={id:intent.recordId,typeId,schemaVersion:existing?.version??1,
    fields:existing?structuredClone(intent.fields):{name:intent.name.trim()||'未命名节点'}};
  const inspected=inspectAuthoredDisplay(workspace.view);
  if(inspected.status==='occupied')throw Error('图层字段包含无法识别的数据。');
  const initialize=inspected.status==='absent'&&graph.records.size===0&&graph.relations.size===0;
  const layerId=initialize?`layer:${requestId}`:inspected.status==='authored'?intent.layerId:undefined;
  if(inspected.status==='authored'&&!layerId)throw Error('请先创建一个图层。');
  return {record,...(layerId?{layerId,displayId:`node-display:${requestId}`}:{})};
}
export function planWorkspaceLink(workspace: Workspace, intent: CanvasLinkIntent, requestId: string) {
  return planDirectCanvasLink(planningEditor(workspace), workspace.view, intent, readExchange(workspace.exchangeState).mailuoEditorPreferences, requestId);
}

export function contextReferences(snapshot: GraphSnapshot) {
  return {
    recordIds: new Set(snapshot.records.keys()),
    relationIds: new Set(snapshot.relations.keys()),
    sourceIds: new Set(snapshot.sources.keys()),
  };
}

/** The parser supplies form defaults. Keep extra fields on the editor copy as well,
 * including nested section and membership metadata, so a rename preserves them. */
function retainContextExtensions(parsed: unknown, raw: unknown): void {
  if (!parsed || !raw || typeof parsed !== 'object' || typeof raw !== 'object') return;
  if (Array.isArray(parsed)) {
    // Parsing preserves the order of object lists. Only lists of primitive IDs are deduplicated.
    if (Array.isArray(raw)) parsed.forEach((item, i) => retainContextExtensions(item, raw[i]));
    return;
  }
  for (const [key, value] of Object.entries(raw)) {
    if (Object.hasOwn(parsed, key)) retainContextExtensions((parsed as Record<string, unknown>)[key], value);
    else Object.defineProperty(parsed, key, {value: structuredClone(value), enumerable: true, writable: true, configurable: true});
  }
}

/** The service compares complete versions. Send unedited documents verbatim,
 * without materialising editor defaults or losing extension fields. */
export function contextSaveProposal(workspace: Workspace, edited: ResearchContextDocument): unknown[] {
  const documents = structuredClone(readExchange(workspace.exchangeState).contexts ?? []);
  const index = workspace.contexts?.findIndex(item => item.context.id === edited.context.id) ?? -1;
  documents[index < 0 ? documents.length : index] = structuredClone(edited);
  parseResearchContextDocuments(documents, contextReferences(privateGraph(workspace)));
  return documents;
}

export function showWorkspaceStart() {
  return !new URLSearchParams(location.search).get('project-session');
}

/** Decode the server's current-format document without retaining a mutable domain editor or browser history. */
export async function parseWorkspace(text: string): Promise<Workspace> {
  return workspaceFromProjection(await decodeWorkspaceProjectionV3(text),false);
}

function workspaceFromProjection(decoded:Awaited<ReturnType<typeof decodeWorkspaceProjectionV3>>,sealed:boolean):Workspace{
  const {snapshot:graph,schema} = decoded;
  const editor: GraphProjection = {
    get snapshot() { return structuredClone(graph); },
    get schema() { return new SchemaRegistry(schema); },
  };
  if(sealed)editor.panelSnapshot=()=>({revision:graph.revision,records:new Map(graph.records),
    relations:new Map(graph.relations),sources:new Map(graph.sources)});
  projectionData.set(editor, {snapshot: graph, schema});
  const views = decoded.views.length ? decoded.views : [{id: 'default', positions: {}}];
  const viewEditors = views.map(view => ({view}));
  const viewEditor = viewEditors[0]!;
  // The decoder parsed these detached resources while checking their graph
  // references; keep those results instead of parsing them a second time.
  const contexts = decoded.validatedContexts?.length ? decoded.validatedContexts : undefined;
  retainContextExtensions(contexts, decoded.contexts);
  const contextVersions = decoded.validatedContextVersions;
  return {
    id: decoded.id,
    editor,
    view: viewEditor.view,
    viewEditor,
    viewEditors,
    implicitView: !decoded.views.length,
    presentation: resolvePresentation(schema, viewEditor.view),
    organization: decoded.organization,
    contexts,
    contextVersions,
    exchangeState: sealed?sealedExchange(decoded.raw):{raw:decoded.raw},
  };
}

// Only handles sealed at the service boundary can be carried forward. No
// view, context, mutable exchange document or history is kept in this index.
const publishedGraphs=new WeakMap<GraphProjection,string>();
export function isPublishedGraph(editor:GraphProjection):boolean{
  return publishedGraphs.has(editor);
}
function sameRows(a:ReadonlyMap<string,unknown>,b:ReadonlyMap<string,unknown>){
  if(a.size!==b.size)return false;
  const rows=b.values();
  for(const row of a.values())if(!sameOrderedJson(row,rows.next().value))return false;
  return true;
}

/** Always validate and detach the complete response. A verified view-only
 * delta may keep a previous editor if every private graph row is identical,
 * including row order, opaque fields and their key order. */
export async function parseProjectWorkspace(text:string,prior?:Workspace):Promise<Workspace>{
  return publishProjectWorkspace(await parseWorkspace(text),prior);
}

function publishProjectWorkspace(workspace:Workspace,prior?:Workspace):Workspace{
  const previous=prior?.editor;
  if(previous&&publishedGraphs.get(previous)===workspace.id){
    const before=projectionData.get(previous),after=projectionData.get(workspace.editor)!;
    if(before&&before.snapshot.revision===after.snapshot.revision&&sameOrderedJson(before.schema,after.schema)&&
      sameRows(before.snapshot.records,after.snapshot.records)&&sameRows(before.snapshot.relations,after.snapshot.relations)&&
      sameRows(before.snapshot.sources,after.snapshot.sources))return {...workspace,editor:previous};
  }
  publishedGraphs.set(Object.freeze(workspace.editor),workspace.id);
  return workspace;
}

/** One session owns one validation pass. Only an immutable transport body
 * created from the exact verified bytes can share rows across revisions.
 * Full replies and read repairs retain their ordinary text boundary. */
export function createProjectWorkspaceReader(){
  const project=createFrozenWorkspaceProjectionReaderV3();
  async function read({text,workspace}:{text:string;workspace?:RemoteProjectSnapshot['workspace']},prior?:Workspace){
    if(!workspace)return parseProjectWorkspace(text,prior);
    const decoded=await project(workspace);
    const result=workspaceFromProjection({...decoded,raw:workspace as unknown as PortablePackV3},true);
    return publishProjectWorkspace(result,prior);
  }
  return {
    async open(source:RemoteProjectSnapshot){
      const {snapshot,input}=captureWorkspaceSnapshot(source);
      return {snapshot,workspace:await read(input)};
    },
    consume(reply:RemoteCommitResult,body:CommitWorkspaceText,prior?:Workspace){
      return read(body.consume(reply),prior);
    }
  };
}

export function selectWorkspaceView(workspace: Workspace, id: string): Workspace {
  const selected = workspace.viewEditors.find(candidate => candidate.view.id === id);
  if (!selected || selected === workspace.viewEditor) return workspace;
  // A published editor is sealed and its decoded schema is held privately.
  // The schema has already passed the same registry checks used by its public
  // getter. Unsealed editors still resolve through that getter, which callers
  // may have replaced, and every presentation remains a fresh result.
  const schema = publishedGraphs.has(workspace.editor) ? projectionData.get(workspace.editor)?.schema : undefined;
  return {
    ...workspace,
    viewEditor: selected,
    view: selected.view,
    presentation: resolvePresentation(schema ?? workspace.editor.schema.toJSON(), selected.view),
  };
}

export async function materializeWorkspace(workspace: Workspace): Promise<PortablePackV3> {
  return structuredClone(readExchange(workspace.exchangeState));
}

export function captureWorkspaceProjection(workspace: Workspace) {
  return {
    formatVersion: readExchange(workspace.exchangeState).formatVersion,
    view: structuredClone(workspace.view),
    graph: workspace.editor.snapshot,
    schema: workspace.editor.schema.toJSON(),
    presentation: structuredClone(workspace.presentation),
  };
}
