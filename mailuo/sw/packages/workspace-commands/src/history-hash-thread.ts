// Keep the Node adapter optional. Browser hosts and runtimes without the
// native modules never open a worker or receive a shared buffer.
export type HashInput=readonly (string|Uint8Array)[];
export interface HashMessage {id:number;parts:HashInput;phase?:'prefix'|'suffix';}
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
  pending?:{id:number;phase?:HashMessage['phase'];resolve:(result:string|undefined)=>void};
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
      const job=active.pending,reply=message as {id?:unknown;value?:unknown;phase?:unknown}|null;
      if(!job||job.phase==='prefix'||reply?.id!==job.id||reply.phase!==job.phase||
         typeof reply.value!=='string'||!/^[0-9a-f]{64}$/.test(reply.value)){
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
  function dispatch(parts:HashInput,prefix:boolean){
    if(disabled)return;
    const active=current;
    if(!active){warm();return;}
    if(!active.ready||active.pending)return;
    const id=++sequence;
    const result=new Promise<string|undefined>(resolve=>{
      active.pending={id,phase:prefix?'prefix':undefined,resolve};
      clearTimeout(active.timer);
      active.timer=setTimeout(()=>close(active,true),deadlineMs);
      try{
        active.worker.ref();
        active.worker.postMessage(prefix?{id,parts,phase:'prefix'}:{id,parts});
      }catch{close(active,true);}
    });
    return {id,active,result};
  }
  function tryHash(parts:HashInput){
    return dispatch(parts,false)?.result;
  }
  // The ordered envelope ends with the canonical checksum. Start reading
  // the preceding bytes while that checksum is computed. A prefix has no
  // usable digest, and its deadline covers both messages together.
  function begin(parts:HashInput){
    const job=dispatch(parts,true);
    if(!job)return;
    const {active,id,result}=job;
    let ended=false;
    return {
      finish(suffix:string){
        if(ended)throw Error('history digest already closed');
        ended=true;
        if(current===active&&active.pending?.id===id){
          active.pending.phase='suffix';
          try{active.worker.postMessage({id,parts:[suffix],phase:'suffix'});}
          catch{close(active,true);}
        }
        return result;
      },
      cancel(){
        if(ended)return;
        ended=true;
        if(current===active&&active.pending?.id===id)close(active,false);
      },
    };
  }
  // Checked before encoding large strings. Dispatch still checks ownership
  // again, including when a host hook re-enters during preparation.
  const available=()=>!!current?.ready&&!current.pending;
  const busy=()=>!!current?.pending;
  return Object.assign(tryHash,{warm,begin,available,busy});
}

type Host={execArgv?:string[];versions?:{node?:string};getBuiltinModule?:(name:string)=>unknown};
const host=(globalThis as {process?:Host}).process;
export const tryBackgroundHash=createHistoryHashThread(()=>{
  const threads=host?.getBuiltinModule?.('node:worker_threads') as NativeThreads;
  const execArgv=host?.execArgv?.some(arg=>arg==='--input-type'||arg.startsWith('--input-type='))?[]:undefined;
  const file='./history-hash-worker.js';
  return new threads.Worker(new URL(file,import.meta.url),{execArgv});
});
