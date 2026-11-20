import {saveProjectBackup} from './backup-indexeddb.js';
import {ProjectWriteError,type ProjectFileTarget} from './session.js';

interface BrowserWritable {
  write(data:Uint8Array<ArrayBuffer>):Promise<void>;
  close():Promise<void>;
  abort():Promise<void>;
}
export interface BrowserProjectHandle {
  getFile():Promise<Blob>;
  createWritable(options?:{keepExistingData?:boolean;mode?:'exclusive'}):Promise<BrowserWritable>;
}
async function digest(bytes:Uint8Array):Promise<string>{
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',Uint8Array.from(bytes)))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}

/** Browser writeback checks repeatedly and keeps an IndexedDB backup, but is not CAS. */
export function browserProjectFileTarget(handle:BrowserProjectHandle,backupDb:IDBDatabase):ProjectFileTarget{
  async function read():Promise<Uint8Array|null>{
    try{return new Uint8Array(await (await handle.getFile()).arrayBuffer());}
    catch(error){if(error instanceof DOMException&&error.name==='NotFoundError')return null;throw error;}
  }
  return {
    read,
    async createNew(){throw Error('browser file handle cannot guarantee an exclusive new target; download a new copy');},
    async replaceWithChecks(expected,bytes){
      let backup:string|undefined,writer:BrowserWritable|undefined,closeAttempted=false;
      const desired=await digest(bytes);
      const current=async()=>{const data=await read();return {data,hash:data===null?null:await digest(data)};};
      try{
        let observed=await current();
        if(observed.hash!==expected)return {status:'conflict',actual:observed.hash};
        backup=await saveProjectBackup(backupDb,observed.data!,expected);
        observed=await current();
        if(observed.hash!==expected)return {status:'conflict',actual:observed.hash,backup};
        writer=await handle.createWritable({keepExistingData:false,mode:'exclusive'});
        await writer.write(Uint8Array.from(bytes));
        observed=await current();
        if(observed.hash!==expected){await writer.abort();writer=undefined;return {status:'conflict',actual:observed.hash,backup};}
        closeAttempted=true;await writer.close();writer=undefined;
        const written=await current();
        if(written.hash!==desired)throw Error('project save outcome is uncertain after close');
        return {status:'saved',backup};
      }catch(error){
        let abortError='';
        if(writer)try{await writer.abort();}catch(cause){abortError=`; abort failed: ${cause instanceof Error?cause.message:String(cause)}`;}
        throw new ProjectWriteError(`project save failed: ${error instanceof Error?error.message:String(error)}${backup?`; backup preserved as ${backup}`:''}${abortError}`,
          {cause:error,...(backup?{backup}:{}),outcome:closeAttempted||!!abortError?'unknown':'not-committed'});
      }
    },
  };
}
