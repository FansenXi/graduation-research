import type {DataOrganization, GraphSnapshot, ViewDefinition} from '../../../packages/core-model/src/index.js';
import {parseResearchContextDocuments, type ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import {decodeWorkspaceProjectionV3, type PortablePackV3} from '../../../packages/package-io/src/index.js';
import {resolvePresentation, type PresentationConfig} from '../../../packages/presentation-engine/src/index.js';
import {SchemaRegistry} from '../../../packages/schema-engine/src/index.js';
import type {ViewOp} from '../../../packages/view-engine/src/index.js';

interface GraphProjection {
  readonly snapshot: GraphSnapshot;
  readonly schema: SchemaRegistry;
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
  const documents = structuredClone(workspace.exchangeState.raw.contexts ?? []);
  const index = workspace.contexts?.findIndex(item => item.context.id === edited.context.id) ?? -1;
  documents[index < 0 ? documents.length : index] = structuredClone(edited);
  parseResearchContextDocuments(documents, contextReferences(workspace.editor.snapshot));
  return documents;
}

export function showWorkspaceStart() {
  return !new URLSearchParams(location.search).get('project-session');
}

/** Decode the server's current-format document without retaining a mutable domain editor or browser history. */
export async function parseWorkspace(text: string): Promise<Workspace> {
  const decoded = await decodeWorkspaceProjectionV3(text);
  const {snapshot:graph,schema} = decoded;
  const editor: GraphProjection = {
    get snapshot() { return structuredClone(graph); },
    get schema() { return new SchemaRegistry(schema); },
  };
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
    exchangeState: {raw: decoded.raw},
  };
}

export function selectWorkspaceView(workspace: Workspace, id: string): Workspace {
  const selected = workspace.viewEditors.find(candidate => candidate.view.id === id);
  if (!selected || selected === workspace.viewEditor) return workspace;
  return {
    ...workspace,
    viewEditor: selected,
    view: selected.view,
    presentation: resolvePresentation(workspace.editor.schema.toJSON(), selected.view),
  };
}

export async function materializeWorkspace(workspace: Workspace): Promise<PortablePackV3> {
  return structuredClone(workspace.exchangeState.raw);
}

export function captureWorkspaceProjection(workspace: Workspace) {
  return {
    formatVersion: workspace.exchangeState.raw.formatVersion,
    view: structuredClone(workspace.view),
    graph: workspace.editor.snapshot,
    schema: workspace.editor.schema.toJSON(),
    presentation: structuredClone(workspace.presentation),
  };
}
