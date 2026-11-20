import {ProjectSession,restoreProjectDraft,type ProjectDraftRecord,type ProjectSessionOptions} from './session.js';

const STORE='drafts',FORMAT='mailuo-project-draft-cache';
interface StoredDraft {format:typeof FORMAT;version:1;cacheRevision:number;record:ProjectDraftRecord;}
function slotKey(slot:string):string{
  if(typeof slot!=='string'||!slot||slot.length>512||/[\x00-\x1f\x7f]/.test(slot))throw Error('invalid project draft slot');
  return slot;
}
function validStored(value:unknown):value is StoredDraft{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const row=value as StoredDraft;
  return row.format===FORMAT&&row.version===1&&Number.isSafeInteger(row.cacheRevision)&&row.cacheRevision>=0&&!!row.record;
}

/** Open a dedicated local draft database; it does not change the workspace database. */
export function openProjectDraftDatabase(name='mailuo-project-drafts-v1'):Promise<IDBDatabase>{
  if(typeof name!=='string'||!name||name.length>512)throw Error('invalid project draft database name');
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(name,1);let blocked=false;
    request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains(STORE))request.result.createObjectStore(STORE);};
    request.onsuccess=()=>{
      if(blocked){request.result.close();return;}
      if(!request.result.objectStoreNames.contains(STORE)){request.result.close();reject(Error('project draft store is unavailable'));return;}
      resolve(request.result);
    };
    request.onerror=()=>reject(request.error??Error('cannot open project draft store'));
    request.onblocked=()=>{blocked=true;reject(Error('project draft store upgrade is blocked'));};
  });
}

/** Atomically save a draft only if the caller still owns the observed cache revision. */
export async function saveProjectDraft(db:IDBDatabase,slot:string,session:ProjectSession,expectedCacheRevision:number|null):Promise<{cacheRevision:number;draftRevision:number}>{
  const key=slotKey(slot),record=await session.exportDraft();
  if(expectedCacheRevision!==null&&(!Number.isSafeInteger(expectedCacheRevision)||expectedCacheRevision<0))throw Error('invalid expected draft cache revision');
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE,'readwrite'),store=tx.objectStore(STORE),read=store.get(key);
    let failure:unknown,nextRevision=-1;
    read.onsuccess=()=>{
      try{
        const current:unknown=read.result;
        if(current!==undefined&&!validStored(current))throw Error('unsupported project draft cache entry');
        if(current===undefined?expectedCacheRevision!==null:current.cacheRevision!==expectedCacheRevision)
          throw Error('project draft cache changed');
        nextRevision=current===undefined?0:current.cacheRevision+1;
        if(!Number.isSafeInteger(nextRevision))throw Error('project draft cache revision limit reached');
        store.put({format:FORMAT,version:1,cacheRevision:nextRevision,record} satisfies StoredDraft,key);
      }catch(error){failure=error;tx.abort();}
    };
    tx.oncomplete=()=>resolve({cacheRevision:nextRevision,draftRevision:record.revision});
    tx.onabort=()=>reject(failure??tx.error??Error('project draft save aborted'));
  });
}

/** Restore after interruption only after verifying both checksums and the codec. */
export async function loadProjectDraft(db:IDBDatabase,slot:string,options:ProjectSessionOptions):Promise<{cacheRevision:number;session:ProjectSession}|null>{
  const key=slotKey(slot);
  const raw=await new Promise<unknown>((resolve,reject)=>{
    const tx=db.transaction(STORE,'readonly'),request=tx.objectStore(STORE).get(key);
    tx.oncomplete=()=>resolve(request.result);
    request.onerror=()=>reject(request.error??Error('project draft read failed'));
    tx.onabort=()=>reject(tx.error??Error('project draft read aborted'));
  });
  if(raw===undefined)return null;
  if(!validStored(raw))throw Error('unsupported project draft cache entry');
  return {cacheRevision:raw.cacheRevision,session:await restoreProjectDraft(raw.record,options)};
}
