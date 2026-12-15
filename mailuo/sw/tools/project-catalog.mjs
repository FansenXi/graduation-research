import {Worker} from 'node:worker_threads';
import {join} from 'node:path';
import {readFile,readdir,stat} from 'node:fs/promises';
import {matchesCatalogHistory} from './workspace-history-node-store.mjs';
import {largeFileDigest} from './file-digest.mjs';
import {hashBytes} from './history-journal.mjs';
import {coldProjectListings} from './project-directory.mjs';

// Spinning up a JS isolate is more expensive than checking a few small
// files. Size is only a scheduling hint. Both paths reopen and validate
// the full source, metadata, directory and history before returning a row.
async function smallBatch(root,ids){
  let files=64,bytes=64*1024;
  try{
    for(const id of ids){
      const dir=join(root,id),history=join(dir,'history');
      const entries=await readdir(history,{withFileTypes:true});
      files-=entries.length+2;
      if(files<0||entries.some(entry=>!entry.isFile()))return false;
      const paths=[join(dir,'source.mlproj'),join(dir,'session.json'),...entries.map(entry=>join(history,entry.name))];
      for(const info of await Promise.all(paths.map(path=>stat(path))))bytes-=info.size;
      if(bytes<0)return false;
    }
    return true;
  }catch{return false;}
}

async function coldRows(root,ids){
  if(await smallBatch(root,ids))return coldProjectListings(root,ids);
  // The worker owns no client handles, write queues or long-lived project
  // graphs. Release the isolate before the next directory scan can start.
  return new Promise((resolve,reject)=>{
    // --input-type describes the parent's stdin or eval source. This
    // worker always runs a module file, even in a scripted embedding.
    const execArgv=process.execArgv.some(arg=>arg==='--input-type'||arg.startsWith('--input-type='))?[]:undefined;
    const task=new Worker(new URL('./project-catalog-worker.mjs',import.meta.url),{workerData:{root,ids},execArgv});
    let rows;
    task.once('message',value=>{rows=value;});
    task.once('error',reject);
    task.once('exit',code=>code===0&&rows?resolve(rows):reject(Error('项目列表读取失败')));
  });
}

const fileHash=(path,previousBytes)=>largeFileDigest(path,previousBytes)??readFile(path).then(hashBytes);
async function unchanged(root,entry){
  const dir=join(root,entry.item.sessionId);
  try{
    return await fileHash(join(dir,'session.json'),entry.metadataSize)===entry.metadata&&
      await fileHash(join(dir,'source.mlproj'),entry.sourceSize)===entry.source&&
      await matchesCatalogHistory(join(dir,'history'),entry.chain);
  }catch{return false;}
}

export function createProjectCatalog(root){
  // Store only detached listings and checksums, never a source or workspace.
  const cache=new Map();
  let tail=Promise.resolve();
  async function scan(ids){
    const hits=[],missing=[];
    for(const id of ids){
      const previous=cache.get(id);
      if(previous&&await unchanged(root,previous))hits.push(structuredClone(previous));
      else{cache.delete(id);missing.push(id);}
    }
    if(missing.length){
      for(const row of await coldRows(root,missing)){
        hits.push(row);
        if(!row.chain||JSON.stringify(row).length>16384)continue;
        if(cache.size>=64)cache.delete(cache.keys().next().value);
        cache.set(row.item.sessionId,structuredClone(row));
      }
    }
    return hits;
  }
  return {
    read(ids){
      // An in-flight result may predate a caller's last edit. Queue a
      // fresh verification, including after an earlier read failed.
      const next=tail.then(()=>scan(ids));
      tail=next.then(()=>{},()=>{});
      return next;
    }
  };
}
