const prefix='mailuo.last-edited-session.v1:';
const key=(projectId:string)=>prefix+projectId;
const channel='mailuo.recent-edit.v1';
let sender:BroadcastChannel|undefined;

/** This browser's last confirmed edit, not a timestamp or a comparison
 * with an external file. Never promote a session just because it opened. */
export function lastEditedSession(projectId:string){
  try{return localStorage.getItem(key(projectId));}catch{return null;}
}

export function rememberEdit(projectId:string,sessionId:string){
  if(!projectId||!sessionId)return;
  try{
    // A single pointer per project. Avoid repeated writes as the author types.
    if(lastEditedSession(projectId)!==sessionId)localStorage.setItem(key(projectId),sessionId);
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
  const changed=(event:StorageEvent)=>{if(event.key?.startsWith(prefix))onSwitch();};
  window.addEventListener('storage',changed);
  return ()=>{receiver?.close();window.removeEventListener('storage',changed);};
}
