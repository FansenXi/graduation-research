const key=(projectId:string)=>'mailuo.last-edited-session.v1:'+projectId;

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
}
