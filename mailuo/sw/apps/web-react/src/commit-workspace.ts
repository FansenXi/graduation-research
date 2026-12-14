import {applyJsonDelta} from '../../../packages/workspace-commands/src/history-json-delta.ts';
import type {RemoteCommitResult,RemoteProjectSnapshot} from './project-client';

interface DeltaReply extends Omit<RemoteCommitResult,'workspace'> {
  workspaceDelta:{version:number;baseRevision:number;changes:unknown;sha256:string};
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

// A single call owns this handoff. Never attach the document text to the
// long-lived service snapshot. Only a verified delta hands off its bytes.
export class CommitWorkspaceText {
  #encoded?:{reply:RemoteCommitResult;text:string};
  capture(reply:RemoteCommitResult,text:string){this.#encoded={reply,text};}
  take(reply:RemoteCommitResult):string{
    const encoded=this.#encoded;
    this.#encoded=undefined;
    return encoded?.reply===reply?encoded.text:JSON.stringify(reply.workspace);
  }
}

async function reconstruct(base:RemoteProjectSnapshot,delta:DeltaReply['workspaceDelta']){
  if(!delta||delta.version!==1||delta.baseRevision!==base.revision||
    typeof delta.sha256!=='string'||!/^[a-f0-9]{64}$/.test(delta.sha256))return;
  const data=applyJsonDelta(base.workspace,delta.changes);
  if(!data||typeof data!=='object'||Array.isArray(data))return;
  const text=JSON.stringify(data);
  if(await workspaceSha256(text)===delta.sha256)
    return {workspace:data as RemoteProjectSnapshot['workspace'],text};
}

// The only base is the client's last server snapshot, never an editable UI
// object. A recovered request has no assumed base and asks for a full reply.
// ProjectService still decodes and validates the result before acknowledging it.
export async function readCommitReply(value:RemoteCommitResult|DeltaReply,request:unknown,
  base:RemoteProjectSnapshot|undefined,refresh:()=>Promise<RemoteProjectSnapshot>,
  encoded?:CommitWorkspaceText):Promise<RemoteCommitResult>{
  if(!('workspaceDelta' in value))return value;
  const {workspaceDelta,...result}=value;
  const expected=request as {requestId?:string;expectedRevision?:number};
  if(!base||'workspace' in result||result.status!=='committed'||result.projectId!==base.projectId||
    expected.expectedRevision!==base.revision||result.revision!==base.revision+1||
    !result.receipt||result.receipt.replayed!==false||result.receipt.requestId!==expected.requestId||
    result.receipt.committedRevision!==result.revision)throw Error('提交回执与本次编辑不符。');
  let verified;
  try{verified=await reconstruct(base,workspaceDelta);}catch{/* Retrieve a complete, authoritative snapshot below. */}
  if(verified){
    const reply={...result,workspace:verified.workspace};
    encoded?.capture(reply,verified.text);
    return reply;
  }
  // A failed comparison is a read repair only. Never resubmit the mutation.
  // If a newer edit intervened, preserve the pending receipt for recovery.
  const current=await refresh();
  if(current.projectId!==base.projectId||current.revision!==result.revision)
    throw Error('项目版本已变化，请核对本次提交。');
  return {...current,status:result.status,receipt:result.receipt};
}
