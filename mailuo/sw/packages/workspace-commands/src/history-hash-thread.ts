// Keep the Node adapter optional. Browser hosts and runtimes without the
// native modules never open a worker or receive a shared buffer.
export type HashInput=readonly (string|Uint8Array)[];
export interface HashMessage {id:number;parts:HashInput;}
interface HashWorker {
  postMessage(message:HashMessage):void;
  on(event:string,listener:(value:unknown)=>void):void;
  ref():void;
  unref():void;
  terminate():Promise<number>;
}
interface NativeThreads {Worker:new (entry:URL,options:{execArgv?:string[]})=>HashWorker;}
interface Active {
  worker:HashWorker;
  ready:boolean;
  timer?:ReturnType<typeof setTimeout>;
  pending?:{id:number;resolve:(result:string|undefined)=>void};
}

// At most one in-flight hash, with no backlog of old sessions. While the
// worker is starting, busy or unavailable the caller hashes locally. If a
// dispatched job fails, the caller still owns the same immutable input.
export function createHistoryHashThread(open:()=>HashWorker,deadlineMs=500,idleMs=30_000){
  let current:Active|undefined,disabled=false,sequence=0;
  function close(active:Active,failed:boolean){
    if(current!==active)return;
    current=undefined;
    disabled=failed;
    clearTimeout(active.timer);
    active.pending?.resolve(undefined);
    active.pending=undefined;
    void active.worker.terminate().catch(()=>{});
  }
  function idle(active:Active){
    clearTimeout(active.timer);
    active.worker.unref();
    const timer=setTimeout(()=>close(active,false),idleMs);
    (timer as unknown as {unref?:()=>void}).unref?.();
    active.timer=timer;
  }
  function start(){
    const worker=open(),active:Active={worker,ready:false};
    current=active;
    const failed=()=>close(active,true);
    worker.on('error',failed);
    worker.on('messageerror',failed);
    worker.on('exit',failed);
    worker.on('message',message=>{
      if(current!==active)return;
      if(!active.ready&&message==='ready'){active.ready=true;return;}
      const job=active.pending,reply=message as {id?:unknown;value?:unknown}|null;
      if(!job||reply?.id!==job.id||typeof reply.value!=='string'||!/^[0-9a-f]{64}$/.test(reply.value)){
        failed();return;
      }
      active.pending=undefined;
      idle(active);
      job.resolve(reply.value);
    });
    idle(active);
  }
  function warm(){
    if(current||disabled)return;
    try{start();}catch{disabled=true;}
  }
  function tryHash(parts:HashInput):Promise<string|undefined>|undefined{
    if(disabled)return;
    const active=current;
    if(!active){warm();return;}
    if(!active.ready||active.pending)return;
    const id=++sequence;
    return new Promise(resolve=>{
      active.pending={id,resolve};
      clearTimeout(active.timer);
      active.timer=setTimeout(()=>close(active,true),deadlineMs);
      try{
        active.worker.ref();
        active.worker.postMessage({id,parts});
      }catch{close(active,true);}
    });
  }
  return Object.assign(tryHash,{warm});
}

type Host={execArgv?:string[];versions?:{node?:string};getBuiltinModule?:(name:string)=>unknown};
const host=(globalThis as {process?:Host}).process;
export const tryBackgroundHash=createHistoryHashThread(()=>{
  const threads=host?.getBuiltinModule?.('node:worker_threads') as NativeThreads;
  const execArgv=host?.execArgv?.some(arg=>arg==='--input-type'||arg.startsWith('--input-type='))?[]:undefined;
  const file='./history-hash-worker.js';
  return new threads.Worker(new URL(file,import.meta.url),{execArgv});
});
