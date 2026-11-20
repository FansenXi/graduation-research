import type {EditOperation} from '../../../packages/command-engine/src/index.js';
import {parseWorkspace,type Workspace} from './workspace.js';

export type Checkpoint={name:string;revision:number};
export type SharedWorkspaceState={revision:number;workspace:Workspace;checkpoints:Checkpoint[]};
export type RestorePreview={revision:number;checkpoint:Checkpoint;resources:string[]};

const endpoint='/__mailuo/workspace-store';
export const usesSharedWorkspace=()=>new URLSearchParams(window.location.search).get('shared-workspace')==='1';

async function request(init?:RequestInit){
  const response=await fetch(endpoint,{...init,cache:'no-store',mode:'same-origin'});
  if(!response.headers.get('Content-Type')?.includes('application/json')){
    throw Error('当前服务没有配置共享工作区');
  }
  const result=await response.json();
  if(!response.ok||!result.ok)throw Error(result.error??'无法访问共享工作区');
  return result;
}

export async function readSharedWorkspace():Promise<SharedWorkspaceState>{
  const {revision,workspace,checkpoints}=await request();
  if(!Number.isSafeInteger(revision)||revision<0)throw Error('共享工作区返回的版号无效');
  if(!Array.isArray(checkpoints))throw Error('共享工作区返回的快照目录无效');
  return {revision:Number(revision),workspace:await parseWorkspace(JSON.stringify(workspace)),checkpoints};
}

function submit(body:Record<string,unknown>){
  return request({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
}

export async function saveSharedRelation(expectedRevision:number,operation:Extract<EditOperation,{type:'relation.upsert'}>){
  const result=await submit({expectedRevision,requestId:crypto.randomUUID(),operations:[operation]});
  return result.revision as number;
}

export async function createSharedCheckpoint(expectedRevision:number,name:string):Promise<SharedWorkspaceState>{
  await submit({action:'checkpoint',expectedRevision,requestId:crypto.randomUUID(),name});
  return readSharedWorkspace();
}

export function previewSharedRestore(expectedRevision:number,name:string):Promise<RestorePreview>{
  return submit({action:'preview-restore',expectedRevision,name});
}

export async function restoreSharedCheckpoint(preview:RestorePreview):Promise<SharedWorkspaceState>{
  await submit({action:'restore',expectedRevision:preview.revision,requestId:crypto.randomUUID(),name:preview.checkpoint.name});
  return readSharedWorkspace();
}
