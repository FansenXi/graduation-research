import {sameWorkspaceCache} from './app-project-cache.js';
import {readProjectCacheMarker} from './project-file-adapter.js';
import {localWorkspaceMetadataPrefix,openLocalWorkspaceDb,WORKSPACE_HISTORY_PREFIX,type SavedWorkspace} from './workspace.js';

export interface WorkspaceHistoryCacheRecord {
  readonly format:'mailuo-workspace-history-cache';
  readonly version:1;
  readonly revision:number;
  readonly serialized:string;
  /** The exact workspace value published with this history revision. */
  readonly workspace:SavedWorkspace;
}
export interface WorkspaceHistoryCacheValue {readonly revision:number;readonly serialized:string;}

function historyKey(key:string):string{
  if(typeof key!=='string'||!key.trim())throw Error('工作区缓存位置无效');
  return WORKSPACE_HISTORY_PREFIX+key;
}
function validateValue(value:WorkspaceHistoryCacheValue):void{
  if(!value||!Number.isSafeInteger(value.revision)||value.revision<0||typeof value.serialized!=='string'||!value.serialized)
    throw Error('操作历史缓存无效');
}
function validateRecord(value:unknown):asserts value is WorkspaceHistoryCacheRecord{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('操作历史缓存无效');
  const record=value as WorkspaceHistoryCacheRecord;
  if(record.format!=='mailuo-workspace-history-cache'||record.version!==1||!record.workspace||typeof record.workspace!=='object')
    throw Error('操作历史缓存无效');
  validateValue(record);
}
function assertWritable(before:unknown,after:unknown):void{
  const previous=readProjectCacheMarker(before),next=readProjectCacheMarker(after);
  if(previous==='invalid'||previous==='read-only')throw Error('当前项目为只读，无法修改操作历史');
  if(previous!==next)throw Error('项目只读状态发生变化，请重新打开');
}

/** Read both values from one IndexedDB transaction. */
export async function readWorkspaceHistoryCache(key:string):Promise<{workspace:unknown;history:unknown}>{
  const id=historyKey(key),db=await openLocalWorkspaceDb();
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces');
      const workspace=store.get(key),history=store.get(id);
      tx.oncomplete=()=>resolve({workspace:workspace.result,history:history.result});
      tx.onabort=()=>reject(tx.error??Error('操作历史缓存读取中止'));
    });
  }finally{db.close();}
}

/** Recheck an inspected pair atomically before returning a replay or conflict. */
export async function confirmWorkspaceHistoryCache(key:string,expected:WorkspaceHistoryCacheRecord):Promise<boolean>{
  validateRecord(expected);
  const id=historyKey(key),baseline=structuredClone(expected),db=await openLocalWorkspaceDb();
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces');
      const workspace=store.get(key),history=store.get(id);
      tx.oncomplete=()=>resolve(sameWorkspaceCache(workspace.result,baseline.workspace)&&sameWorkspaceCache(history.result,baseline));
      tx.onabort=()=>reject(tx.error??Error('操作历史缓存检查中止'));
    });
  }finally{db.close();}
}

/** Atomically migrate only the exact pair previously read from this host's store. */
export async function migrateWorkspaceHistoryCache(key:string,expectedHistory:WorkspaceHistoryCacheRecord,
  serialized:string,stillCurrent:()=>boolean=()=>true):Promise<boolean>{
  validateRecord(expectedHistory);validateValue({revision:expectedHistory.revision,serialized});
  const id=historyKey(key),backupId='workspace-history-migration-backup:v1:'+encodeURIComponent(key)+':'+crypto.randomUUID(),expected=structuredClone(expectedHistory),db=await openLocalWorkspaceDb();
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces'),workspace=store.get(key),history=store.get(id);let count=0,changed=false,failure:unknown;
    const check=()=>{if(++count!==2)return;try{
      if(!stillCurrent())throw Error('工作区在迁移操作历史时发生变化');
      if(!sameWorkspaceCache(workspace.result,expected.workspace)||!sameWorkspaceCache(history.result,expected))return;
      const marker=readProjectCacheMarker(workspace.result);if(marker==='invalid')throw Error('项目缓存状态无效');
      store.add({format:'mailuo-workspace-history-migration-backup',version:1,history:expected},backupId);
      store.put({...expected,serialized},id);changed=true;
    }catch(error){failure=error;tx.abort();}};
    workspace.onsuccess=check;history.onsuccess=check;tx.oncomplete=()=>resolve(changed);tx.onabort=()=>reject(failure??tx.error??Error('操作历史迁移中止'));
  });}finally{db.close();}
}

/** Establish a history boundary only if the exact workspace is still current. */
export async function createWorkspaceHistoryCache(key:string,expectedWorkspace:SavedWorkspace,
  value:WorkspaceHistoryCacheValue,stillCurrent:()=>boolean=()=>true):Promise<WorkspaceHistoryCacheRecord>{
  validateValue(value);
  const id=historyKey(key),expected=structuredClone(expectedWorkspace),db=await openLocalWorkspaceDb();
  try{
    let output:WorkspaceHistoryCacheRecord|undefined;
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces');
      const workspace=store.get(key),history=store.get(id);let ready=0,failure:unknown;
      const apply=()=>{
        if(++ready!==2)return;
        try{
          if(!stillCurrent())throw Error('工作区在准备历史时发生变化');
          if(!sameWorkspaceCache(workspace.result,expected))throw Error('本地工作区已被其他标签页修改');
          if(history.result!==undefined)throw Error('工作区已有操作历史，请先恢复');
          assertWritable(workspace.result,expected);
          output={format:'mailuo-workspace-history-cache',version:1,revision:value.revision,serialized:value.serialized,
            workspace:structuredClone(expected)};
          store.add(output,id);
        }catch(error){failure=error;tx.abort();}
      };
      workspace.onsuccess=apply;history.onsuccess=apply;
      tx.oncomplete=()=>resolve();tx.onabort=()=>reject(failure??tx.error??Error('操作历史缓存创建中止'));
    });
    if(!output)throw Error('操作历史缓存未创建');
    return structuredClone(output);
  }finally{db.close();}
}

/** Compare both the prior history and workspace, then publish both or neither. */
export async function publishWorkspaceHistoryCache(key:string,expectedHistory:WorkspaceHistoryCacheRecord,
  nextWorkspace:SavedWorkspace,value:WorkspaceHistoryCacheValue,stillCurrent:()=>boolean=()=>true):Promise<WorkspaceHistoryCacheRecord>{
  validateRecord(expectedHistory);validateValue(value);
  if(value.revision!==expectedHistory.revision+1)throw Error('操作历史修订号不连续');
  const id=historyKey(key),expected=structuredClone(expectedHistory),next=structuredClone(nextWorkspace),db=await openLocalWorkspaceDb();
  try{
    let output:WorkspaceHistoryCacheRecord|undefined;
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces');
      const workspace=store.get(key),history=store.get(id),metadata=store.get(localWorkspaceMetadataPrefix+key);
      let ready=0,failure:unknown;
      const apply=()=>{
        if(++ready!==3)return;
        try{
          if(!stillCurrent())throw Error('工作区在保存操作历史期间发生变化');
          if(!sameWorkspaceCache(history.result,expected)||!sameWorkspaceCache(workspace.result,expected.workspace))
            throw Error('本地工作区或操作历史已被其他标签页修改');
          assertWritable(workspace.result,next);
          if(next.id!==expected.workspace.id)throw Error('操作历史不能更换工作区身份');
          output={format:'mailuo-workspace-history-cache',version:1,revision:value.revision,serialized:value.serialized,
            workspace:structuredClone(next)};
          const oldMetadata=metadata.result&&typeof metadata.result==='object'&&!Array.isArray(metadata.result)?metadata.result:{};
          store.put(next,key);store.put(output,id);
          store.put({...oldMetadata,savedAt:Date.now()},localWorkspaceMetadataPrefix+key);
        }catch(error){failure=error;tx.abort();}
      };
      workspace.onsuccess=apply;history.onsuccess=apply;metadata.onsuccess=apply;
      tx.oncomplete=()=>resolve();tx.onabort=()=>reject(failure??tx.error??Error('操作历史缓存写入中止'));
    });
    if(!output)throw Error('操作历史缓存未写入');
    return structuredClone(output);
  }finally{db.close();}
}
