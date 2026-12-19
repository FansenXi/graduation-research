const prefix='mailuo.last-edited-session.v1:';
const key=(projectId:string)=>prefix+projectId;
const channel='mailuo.recent-edit.v1';
let sender:BroadcastChannel|undefined;

/** This browser's last confirmed edit, not a timestamp or a comparison
 * with an external file. Never promote a session just because it opened. */
export function lastEditedSession(projectId:string){
  try{return localStorage.getItem(key(projectId));}catch{return null;}
}

const timePrefix='mailuo.confirmed-edit.v1:';
type EditTime={sessionId:string;revision:number;at:number};
const deferred=new Map<string,EditTime>();
let timer:ReturnType<typeof setTimeout>|undefined;
function storedEdit(projectId:string):EditTime|undefined{
  try{
    const text=localStorage.getItem(timePrefix+projectId);
    if(!text)return;
    const value:EditTime=JSON.parse(text);
    if(typeof value?.sessionId==='string'&&Number.isSafeInteger(value.revision)&&value.revision>=0&&
      Number.isSafeInteger(value.at)&&value.at>0&&value.at<=Date.now())return value;
  }catch{/* Older browsers may not allow Web Storage. */}
}

/** A client confirmation time is only useful for the matching revision.
 * Never infer an edit from a file's mtime, a read, or a project reopening. */
export function confirmedEditTime(projectId:string,sessionId:string,revision?:number){
  const stamp=storedEdit(projectId);
  return stamp&&stamp.sessionId===sessionId&&stamp.revision===revision?new Date(stamp.at).toISOString():null;
}

function flushEditTimes(){
  clearTimeout(timer);timer=undefined;
  window.removeEventListener('pagehide',flushEditTimes);
  for(const [projectId,stamp] of deferred){
    try{
      if(lastEditedSession(projectId)!==stamp.sessionId)continue;
      const previous=storedEdit(projectId);
      if(previous?.sessionId===stamp.sessionId&&(previous.revision>stamp.revision||previous.at>stamp.at))continue;
      localStorage.setItem(timePrefix+projectId,JSON.stringify(stamp));
    }catch{/* Failure here cannot change the catalog pointer or the project. */}
  }
  deferred.clear();
}

export function rememberEdit(projectId:string,sessionId:string,revision?:number){
  if(!projectId||!sessionId)return;
  try{
    // A single pointer per project. Avoid repeated writes as the author types.
    if(lastEditedSession(projectId)!==sessionId)localStorage.setItem(key(projectId),sessionId);
    // No per-keystroke timestamp writes. Flush after a pause or when leaving
    // the editor, preserving the instant of the last confirmed edit.
    if(typeof window!=='undefined'&&revision!==undefined){
      if(!deferred.size)window.addEventListener('pagehide',flushEditTimes);
      deferred.set(projectId,{sessionId,revision,at:Date.now()});
      clearTimeout(timer);timer=setTimeout(flushEditTimes,1200);
    }
  }catch{/* Catalog ordering must never affect the outcome of an edit. */}
  // Repeated edits can change the revision without changing the pointer.
  // Notify other tabs without writing to synchronous storage for each edit.
  if(typeof window!=='undefined'&&typeof window.BroadcastChannel!=='undefined'){
    try{(sender??=new BroadcastChannel(channel)).postMessage(null);}catch{/* Focus refresh is still available. */}
  }
}

export function subscribeRecentEdits(onEdit:()=>void,onSwitch:()=>void){
  let receiver:BroadcastChannel|undefined;
  try{receiver=new BroadcastChannel(channel);receiver.onmessage=onEdit;}catch{/* Browser or storage partition unavailable. */}
  const changed=(event:StorageEvent)=>{if(event.key?.startsWith(prefix))onSwitch();else if(event.key?.startsWith(timePrefix))onEdit();};
  window.addEventListener('storage',changed);
  return ()=>{receiver?.close();window.removeEventListener('storage',changed);};
}
