const STORE='backups',FORMAT='mailuo-project-backup';
interface BackupRecord {format:typeof FORMAT;version:1;sha256:string;bytes:Uint8Array;}
async function digest(bytes:Uint8Array):Promise<string>{
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',Uint8Array.from(bytes)))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}
/** Dedicated immutable backup store, separate from draft slots. */
export function openProjectBackupDatabase(name='mailuo-project-backups-v1'):Promise<IDBDatabase>{
  if(typeof name!=='string'||!name||name.length>512)throw Error('invalid project backup database name');
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(name,1);let blocked=false;
    request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains(STORE))request.result.createObjectStore(STORE);};
    request.onsuccess=()=>{
      if(blocked){request.result.close();return;}
      if(!request.result.objectStoreNames.contains(STORE)){request.result.close();reject(Error('project backup store is unavailable'));return;}
      resolve(request.result);
    };
    request.onerror=()=>reject(request.error??Error('cannot open project backup store'));
    request.onblocked=()=>{blocked=true;reject(Error('project backup store upgrade is blocked'));};
  });
}
export async function readProjectBackup(db:IDBDatabase,id:string):Promise<Uint8Array>{
  if(typeof id!=='string'||!/^backup:[0-9a-f-]{36}$/i.test(id))throw Error('invalid project backup id');
  const raw=await new Promise<unknown>((resolve,reject)=>{
    const tx=db.transaction(STORE,'readonly'),request=tx.objectStore(STORE).get(id);
    tx.oncomplete=()=>resolve(request.result);tx.onabort=()=>reject(tx.error??Error('project backup read aborted'));
  });
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('project backup not found');
  const entry=raw as BackupRecord;
  if(entry.format!==FORMAT||entry.version!==1||typeof entry.sha256!=='string'||!/^[0-9a-f]{64}$/.test(entry.sha256)||!(entry.bytes instanceof Uint8Array))throw Error('invalid project backup');
  const bytes=Uint8Array.from(entry.bytes);if(await digest(bytes)!==entry.sha256)throw Error('project backup checksum mismatch');
  return bytes;
}
export async function saveProjectBackup(db:IDBDatabase,bytes:Uint8Array,expectedSha256:string):Promise<string>{
  const snapshot=Uint8Array.from(bytes),sha256=await digest(snapshot);
  if(sha256!==expectedSha256)throw Error('project backup does not match source');
  const id='backup:'+crypto.randomUUID();
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).add({format:FORMAT,version:1,sha256,bytes:snapshot} satisfies BackupRecord,id);
    tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??Error('project backup save aborted'));
  });
  const restored=await readProjectBackup(db,id);
  if(await digest(restored)!==expectedSha256)throw Error(`project backup verification failed: ${id}`);
  return id;
}
