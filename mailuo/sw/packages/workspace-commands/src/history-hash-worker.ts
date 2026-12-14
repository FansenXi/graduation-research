import type {HashMessage} from './history-hash-thread.js';

// Node-only module, loaded from the built core. Messages carry no path,
// store, workspace or writer. Buffer views are read-only in both isolates.
interface Port {
  on(event:'message',listener:(message:HashMessage)=>void):void;
  postMessage(value:unknown):void;
}
interface Hash {update(value:string|Uint8Array):void;digest(encoding:'hex'):string;}
const host=(globalThis as typeof globalThis&{process:{getBuiltinModule:(id:string)=>unknown}}).process;
const {parentPort}=host.getBuiltinModule('node:worker_threads') as {parentPort:Port};
const {createHash}=host.getBuiltinModule('node:crypto') as {createHash:(name:'sha256')=>Hash};
parentPort.on('message',({id,parts})=>{
  const hash=createHash('sha256');
  for(const block of parts)hash.update(block);
  parentPort.postMessage({id,value:hash.digest('hex')});
});
parentPort.postMessage('ready');
