import type {EditOperation} from '../../../packages/command-engine/src/index.js';
import {parseWorkspace} from './workspace.js';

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

export async function readSharedWorkspace(){
  const {revision,workspace}=await request();
  if(!Number.isSafeInteger(revision)||revision<0)throw Error('共享工作区返回的版号无效');
  return {revision:Number(revision),workspace:parseWorkspace(JSON.stringify(workspace))};
}

export async function saveSharedRelation(expectedRevision:number,operation:Extract<EditOperation,{type:'relation.upsert'}>){
  const result=await request({
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({expectedRevision,requestId:crypto.randomUUID(),operations:[operation]}),
  });
  return result.revision as number;
}
