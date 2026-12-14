/** Validate commands with the workspace registry. One confirmed action atomically publishes the full change and history entry; undo and redo restore the whole action. Previews do not publish. */
export type HistoryAction =
  | {readonly kind:'edit';readonly operations:readonly unknown[];readonly groupId?:string;readonly cancelGroup?:true}
  | {readonly kind:'copy-selection';readonly plan:unknown}
  | {readonly kind:'restore-checkpoint';readonly checkpointId:string;readonly checkpointDigest:string}
  | {readonly kind:'undo'}
  | {readonly kind:'redo'};

/** A checkpoint is resolved by the authoritative store, never supplied by a restore caller. */
export interface WorkspaceHistoryCheckpoint {
  readonly workspaceId:string;
  readonly checkpointId:string;
  readonly workspace:unknown;
  readonly digest:string;
}
export type WorkspaceHistoryCheckpointReader=(workspaceId:string,checkpointId:string)=>Promise<WorkspaceHistoryCheckpoint|undefined>;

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

/** A prepared action and its nested data are frozen for display and checked against the complete baseline at commit. */
export interface PreparedHistoryAction {
  readonly workspaceId:string;
  readonly baseRevision:number;
  readonly requestId:string;
  readonly action:HistoryAction;
  readonly changes:readonly unknown[];
}

export interface HistoryCommitResult {
  /** The current authoritative session, including edits committed after a replayed request. */
  readonly session:WorkspaceSession;
  readonly receipt:{readonly requestId:string;readonly committedRevision:number;readonly replayed:boolean};
}

export interface WorkspaceHistoryInspection extends WorkspaceSession {
  /** SHA-256 of the exact UTF-8 serialized session, for the storage comparison. */
  readonly digest:string;
  readonly receipts:readonly {readonly requestId:string;readonly requestDigest:string;readonly committedRevision:number}[];
  /** Imported receipts are retained for audit but cannot prove a local commit. */
  readonly untrustedRequestIds:readonly string[];
}

/**
 * Hosts atomically compare the revision and SHA-256 of the exact UTF-8 serialized
 * baseline, publish the new serialized session, and persist its request receipt.
 * An existing matching receipt wins over a stale baseline and returns the latest
 * serialized authority; an existing different request digest is a conflict.
 * An imported receipt cannot establish a local commit: an existing imported ID
 * returns result-unknown and must not execute again. create retains imported
 * receipts for audit, without granting them local authority.
 * The request digest is SHA-256 over the canonical, key-sorted JSON request;
 * use digestHistoryRequest to validate and calculate it. Treat the request
 * and all nested data as read-only. The host can receive the same immutable
 * request captured by planning, never a reference to the caller's draft.
 */
export interface WorkspaceHistoryStore {
  /** Opt-in internal encoding for new publications. Default remains expanded v2. */
  readonly compactHistory?:boolean;
  read(workspaceId:string):Promise<{readonly revision:number;readonly serialized:string}|undefined>;
  /**
   * Optional process-local hint from this store's inspected receipt or read.
   * Planning may reuse that exact snapshot. compareAndSwap must independently
   * read and verify the authoritative bytes and receipt at publication.
   */
  reuseRead?(workspaceId:string,hint:object,requestId?:string):{readonly revision:number;readonly serialized:string}|undefined;
  create(workspaceId:string,serialized:string):Promise<void>;
  /** Stores without checkpoints must omit this capability and reject restore requests. */
  readCheckpoint?:WorkspaceHistoryCheckpointReader;
  compareAndSwap(input:{readonly workspaceId:string;readonly expectedRevision:number;readonly expectedDigest:string;
    readonly requestId:string;readonly requestDigest:string;readonly request:HistoryRequest;readonly nextSerialized:string;
    /** Process-local focus owner; it scopes grouping, not request identity or receipt trust. */
    readonly focusOwner?:string}):Promise<
      {readonly status:'committed'|'replayed';readonly committedRevision:number;readonly currentSerialized:string}|
      {readonly status:'stale'|'request-conflict'|'result-unknown';readonly currentSerialized:string}
    >;
}

export interface WorkspaceHistoryApi {
  startWorkspaceSession(workspaceId:string,workspace:unknown):Promise<WorkspaceSession>;
  /** The optional receipt inspection selects its snapshot for one transaction. */
  loadWorkspaceSession(workspaceId:string,inspection?:object):Promise<WorkspaceSession>;
  prepareHistoryAction(session:WorkspaceSession,request:HistoryRequest):Promise<PreparedHistoryAction>;
  commitHistoryAction(session:WorkspaceSession,prepared:PreparedHistoryAction,inspection?:object):Promise<HistoryCommitResult>;
  serializeWorkspaceSession(session:WorkspaceSession):string;
  restoreWorkspaceSession(serialized:string):Promise<WorkspaceSession>;
}
