import {captureLocalWorkspace,localWorkspaceMetadataPrefix,openLocalWorkspaceDb,WORKSPACE_HISTORY_PREFIX,type SavedWorkspace,type Workspace} from './workspace.js';

const originPrefix='workspace-origin:v1:';
type NewWorkspaceOrigin={format:'mailuo-new-workspace';version:1;workspaceId:string;kind:'new-v2'|'new-v3'};

/** Structured-cloned session values retain undefined, sparse arrays and signed zero. */
function equal(a:unknown,b:unknown,seen=new WeakMap<object,object>()):boolean{
  if(Object.is(a,b))return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  if(Array.isArray(a)&&Array.isArray(b)&&a.length!==b.length)return false;
  if(!Array.isArray(a)&&(Object.getPrototypeOf(a)!==Object.prototype||Object.getPrototypeOf(b)!==Object.prototype))return false;
  const previous=seen.get(a);if(previous)return previous===b;seen.set(a,b);
  const first=Object.keys(a).sort(),second=Object.keys(b).sort();
  return first.length===second.length&&first.every((key,index)=>key===second[index]&&
    equal((a as Record<string,unknown>)[key],(b as Record<string,unknown>)[key],seen));
}
/** Shared comparison for atomic cache and operation-history publication. */
export const sameWorkspaceCache=equal;
export function captureWorkspaceCache(workspace:Workspace):SavedWorkspace{
  const snapshot=captureLocalWorkspace(workspace);
  return workspace.localSnapshotSession===1?{...snapshot,localSnapshotSession:1}:snapshot;
}
/** Transactionally fail if another tab changed the exact stored workspace. */
export async function saveWorkspaceCache(snapshot:SavedWorkspace,key:string,expected:unknown,stillCurrent:()=>boolean=()=>true):Promise<SavedWorkspace>{
  const data=structuredClone(snapshot),db=await openLocalWorkspaceDb();
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces');
      const current=store.get(key),metadata=store.get(localWorkspaceMetadataPrefix+key);let checked=0,error:unknown;
      const apply=()=>{
        if(++checked!==2)return;
        if(!stillCurrent()){error=Error('工作区在保存期间发生变化，请重试');tx.abort();return;}
        if(!equal(current.result,expected)){error=Error('本地工作区已被其他标签页修改，请保留当前页面并另存副本');tx.abort();return;}
        if((current.result?.exchangeState?.raw?.formatVersion==='0.5.3'||data.exchangeState?.raw?.formatVersion==='0.5.3')&&!equal(current.result,data)){
          error=Error('当前工作区内容只能通过统一操作历史修改');tx.abort();return;
        }
        if(!equal(current.result,data)){
          store.put(data,key);store.put({name:metadata.result?.name,savedAt:Date.now()},localWorkspaceMetadataPrefix+key);
        }
      };
      current.onsuccess=apply;metadata.onsuccess=apply;
      tx.oncomplete=()=>resolve();tx.onabort=()=>reject(error??tx.error??Error('工作区缓存写入中止'));
    });
    return structuredClone(data);
  }finally{db.close();}
}
/** Create a new cache without replacing an existing workspace or provenance record. */
export async function createWorkspaceCache(snapshot:SavedWorkspace,key:string,options:{name?:string;newV2?:boolean;newV3?:boolean}={}):Promise<SavedWorkspace>{
  const data=structuredClone(snapshot);
  if(typeof data.id!=='string'||!data.id||options.newV2&&data.exchangeState||options.newV3&&data.exchangeState?.raw.formatVersion!=='0.5.3'||options.newV2&&options.newV3)throw Error('invalid new workspace cache');
  const workspaceId=data.id;
  const db=await openLocalWorkspaceDb();
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces');
      tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??Error('工作区缓存创建中止'));
      const history=store.get(WORKSPACE_HISTORY_PREFIX+key);
      history.onsuccess=()=>{
        try{
          if(history.result!==undefined)throw Error('工作区已有操作历史，无法新建缓存');
          store.add(data,key);
          store.add({name:options.name,savedAt:Date.now()},localWorkspaceMetadataPrefix+key);
          if(options.newV2||options.newV3){
            const origin:NewWorkspaceOrigin={format:'mailuo-new-workspace',version:1,workspaceId,kind:options.newV3?'new-v3':'new-v2'};
            store.add(origin,originPrefix+key);
          }
        }catch(error){tx.abort();reject(error);}
      };
    });
    return structuredClone(data);
  }finally{db.close();}
}
export async function loadNewWorkspaceOrigin(key:string,workspace:Workspace):Promise<'new-v2'|'new-v3'|undefined>{
  const db=await openLocalWorkspaceDb();
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces');
      const source=store.get(originPrefix+key),saved=store.get(key);
      tx.onabort=()=>reject(tx.error??Error('工作区来源读取中止'));
      tx.oncomplete=()=>{
        const value=source.result as Partial<NewWorkspaceOrigin>|undefined;
        const valid=value?.format==='mailuo-new-workspace'&&value.version===1&&value.workspaceId===workspace.id&&saved.result?.id===workspace.id;
        resolve(valid&&value.kind==='new-v2'&&!workspace.exchangeState?'new-v2':
          valid&&value.kind==='new-v3'&&workspace.exchangeState?.raw.formatVersion==='0.5.3'?'new-v3':undefined);
      };
    });
  }finally{db.close();}
}
export async function workspaceCacheMatches(key:string,expected:unknown):Promise<boolean>{
  const db=await openLocalWorkspaceDb();
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('workspaces','readonly'),request=tx.objectStore('workspaces').get(key);
    tx.oncomplete=()=>resolve(equal(request.result,expected));tx.onabort=()=>reject(tx.error??Error('工作区缓存读取中止'));
  });}finally{db.close();}
}
