/** Shared operation-history boundary; implementations must validate commands with the workspace registry. */
export type HistoryAction =
  | {readonly kind:'edit';readonly operations:readonly unknown[]}
  | {readonly kind:'undo'}
  | {readonly kind:'redo'};

export interface WorkspaceSession {
  readonly workspaceId:string;
  readonly revision:number;
  readonly workspace:Readonly<Record<string,unknown>>;
  readonly canUndo:boolean;
  readonly canRedo:boolean;
}

export interface HistoryRequest {
  readonly workspaceId:string;
  readonly expectedRevision:number;
  readonly requestId:string;
  readonly action:HistoryAction;
}

/** A prepared action is inspected for display; the implementation must verify its complete baseline at commit. */
export interface PreparedHistoryAction {
  readonly workspaceId:string;
  readonly baseRevision:number;
  readonly requestId:string;
  readonly action:HistoryAction;
  readonly changes:readonly unknown[];
}

export interface WorkspaceHistoryApi {
  startWorkspaceSession(workspaceId:string,workspace:unknown):Promise<WorkspaceSession>;
  prepareHistoryAction(session:WorkspaceSession,request:HistoryRequest):Promise<PreparedHistoryAction>;
  commitHistoryAction(session:WorkspaceSession,prepared:PreparedHistoryAction):Promise<WorkspaceSession>;
  serializeWorkspaceSession(session:WorkspaceSession):string;
  restoreWorkspaceSession(serialized:string):Promise<WorkspaceSession>;
}
