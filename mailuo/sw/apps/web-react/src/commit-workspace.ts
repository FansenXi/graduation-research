import {applyDetachedJsonDelta,applyJsonDelta} from '../../../packages/workspace-commands/src/history-json-delta.ts';
import {assertFrozenJsonData,hasFrozenJsonProof} from '../../../packages/core-model/src/json-data.ts';
import type {RemoteCommitResult,RemoteProjectSnapshot} from './project-client';

interface DeltaReply extends Omit<RemoteCommitResult,'workspace'> {
  workspaceDelta:{version:number;baseRevision:number;changes:unknown;sha256:string};
}
// Only a fresh, matching receipt can attest to a focus on this exact
// snapshot. No document is retained through a reload, undo or recovery.
const confirmedGroups=new WeakMap<RemoteProjectSnapshot,{id:string;revision:number;projectId:string}>();
export function confirmsEditGroup(snapshot:RemoteProjectSnapshot,id:string):boolean{
  const group=confirmedGroups.get(snapshot);
  return !!group&&group.id===id&&group.revision===snapshot.revision&&group.projectId===snapshot.projectId;
}

function rememberGroup(reply:RemoteCommitResult,request:unknown,base?:RemoteProjectSnapshot){
  const {activeEditGroupId:id,receipt}=reply;
  if(typeof id!=='string'||!id||!base||!request||typeof request!=='object')return reply;
  const expected=request as {requestId?:string;expectedRevision?:number;intent?:{groupId?:string};
    action?:{kind:string;groupId?:string;cancelGroup?:boolean}};
  const group=expected.action;
  const requested=group?(group.kind==='edit'&&!group.cancelGroup?group.groupId:undefined):expected.intent?.groupId;
  if(id===requested&&reply.projectId===base.projectId&&reply.status==='committed'&&
    reply.canUndo&&!reply.canRedo&&!reply.readOnly&&receipt?.replayed===false&&
    expected.expectedRevision===base.revision&&reply.revision===base.revision+1&&
    typeof expected.requestId==='string'&&expected.requestId&&
    receipt.requestId===expected.requestId&&receipt.committedRevision===reply.revision)
    confirmedGroups.set(reply,{id,revision:reply.revision,projectId:reply.projectId});
  return reply;
}
export function commitHeaders(base?:RemoteProjectSnapshot){
  const headers:Record<string,string>={'Content-Type':'application/json'};
  if(base&&globalThis.crypto?.subtle)headers['X-Mailuo-Workspace']='delta-v1';
  return headers;
}

/** SHA-256 of the exact UTF-8 workspace text used for server comparison. */
export async function workspaceSha256(text:string):Promise<string>{
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)));
  return Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
}

type WorkspaceData=RemoteProjectSnapshot['workspace'];
const digests=new WeakMap<WorkspaceData,string>();

// Only a digest computed from this very same immutable JSON tree can be
// carried into a subsequent direct edit. Never trust a receipt field alone.
export function snapshotSha256(snapshot:RemoteProjectSnapshot):Promise<string>{
  const known=digests.get(snapshot.workspace);
  return known?Promise.resolve(known):workspaceSha256(JSON.stringify(snapshot.workspace));
}

// Called only with a private JSON.parse result or a detached delta applied
// to a previously sealed base. A shallow freeze alone is never a proof.
function sealWorkspace(data:unknown):WorkspaceData{
  function seal(value:unknown){
    if(!value||typeof value!=='object'||hasFrozenJsonProof(value))return;
    for(const key of Object.keys(value))seal((value as Record<string,unknown>)[key]);
    Object.freeze(value);
  }
  seal(data);
  assertFrozenJsonData(data);
  return data as WorkspaceData;
}

/** Capture the opening revision without freezing the client's input. */
export function captureWorkspaceSnapshot<T extends RemoteProjectSnapshot>(snapshot:T){
  const {workspace:original,...metadata}=snapshot;
  const text=JSON.stringify(original);
  const workspace=sealWorkspace(JSON.parse(text));
  return {snapshot:{...structuredClone(metadata),workspace},input:{text,workspace}};
}

// A single call owns this handoff. Never attach the document text to the
// long-lived service snapshot. A full body starts a new immutable base.
interface Handoff {reply:RemoteCommitResult;workspace:WorkspaceData;text:string;}
const bodies=new WeakMap<CommitWorkspaceText,Handoff>();
export class CommitWorkspaceText {
  readonly mode:'text'|'projection';
  constructor(mode:'text'|'projection'='text'){this.mode=mode;}
  take(reply:RemoteCommitResult):string{
    return this.consume(reply).text;
  }
  consume(reply:RemoteCommitResult):{text:string;workspace?:WorkspaceData}{
    const body=bodies.get(this);
    bodies.delete(this);
    if(body?.reply!==reply)return {text:JSON.stringify(reply.workspace)};
    const {workspace,text}=body;
    if(this.mode!=='projection')return {text};
    if(workspace!==reply.workspace)throw Error('提交后工作区内容发生变化，请重新核对。');
    return {text,workspace};
  }
}

function captureFull(value:RemoteCommitResult,body?:CommitWorkspaceText):RemoteCommitResult{
  if(body?.mode!=='projection')return value;
  const {snapshot,input}=captureWorkspaceSnapshot(value);
  bodies.set(body,{reply:snapshot,...input});
  return snapshot;
}

async function reconstruct(base:RemoteProjectSnapshot,delta:DeltaReply['workspaceDelta'],project:boolean){
  if(!delta||delta.version!==1||delta.baseRevision!==base.revision||
    typeof delta.sha256!=='string'||!/^[a-f0-9]{64}$/.test(delta.sha256))return;
  const {sha256,changes}=delta;
  const shared=project&&hasFrozenJsonProof(base.workspace);
  const data=shared?applyDetachedJsonDelta(base.workspace,changes):applyJsonDelta(base.workspace,changes);
  if(!data||typeof data!=='object'||Array.isArray(data))return;
  const text=JSON.stringify(data);
  if(!project)return await workspaceSha256(text)===sha256?{workspace:data as WorkspaceData,text}:undefined;
  const workspace=sealWorkspace(shared?data:JSON.parse(text));
  if(await workspaceSha256(text)!==sha256)return;
  digests.set(workspace,sha256);
  return {workspace,text};
}

// The only base is the client's last server snapshot, never an editable UI
// object. A recovered request has no assumed base and asks for a full reply.
// ProjectService still decodes and validates the result before acknowledging it.
export async function readCommitReply(value:RemoteCommitResult|DeltaReply,request:unknown,
  base:RemoteProjectSnapshot|undefined,refresh:()=>Promise<RemoteProjectSnapshot>,
  encoded?:CommitWorkspaceText):Promise<RemoteCommitResult>{
  if(!('workspaceDelta' in value))return rememberGroup(captureFull(value,encoded),request,base);
  const {workspaceDelta,...result}=value;
  const expected=request as {requestId?:string;expectedRevision?:number};
  if(!base||'workspace' in result||result.status!=='committed'||result.projectId!==base.projectId||
    expected.expectedRevision!==base.revision||result.revision!==base.revision+1||
    !result.receipt||result.receipt.replayed!==false||result.receipt.requestId!==expected.requestId||
    result.receipt.committedRevision!==result.revision)throw Error('提交回执与本次编辑不符。');
  let verified;
  try{verified=await reconstruct(base,workspaceDelta,encoded?.mode==='projection');}catch{/* Retrieve a complete, authoritative snapshot below. */}
  if(verified){
    const reply={...result,workspace:verified.workspace};
    if(encoded)bodies.set(encoded,{reply,...verified});
    return rememberGroup(reply,request,base);
  }
  // A failed comparison is a read repair only. Never resubmit the mutation.
  // If a newer edit intervened, preserve the pending receipt for recovery.
  const current=await refresh();
  if(current.projectId!==base.projectId||current.revision!==result.revision)
    throw Error('项目版本已变化，请核对本次提交。');
  return captureFull({...current,status:result.status,receipt:result.receipt},encoded);
}
