import type {ProjectSession} from './session.js';

export interface PreparedProjectDownload {
  readonly blob:Blob;
  readonly filename:string;
  readonly revision:number;
  readonly binding:'unbound-download';
}
const owners=new WeakMap<PreparedProjectDownload,ProjectSession>();

/** Build a validated copy for a subsequent user-initiated download. */
export async function prepareBrowserProjectDownload(session:ProjectSession,filename:string):Promise<PreparedProjectDownload>{
  if(typeof filename!=='string'||!filename.trim()||filename.length>255||/[\\/\x00-\x1f\x7f]/.test(filename))throw Error('invalid download filename');
  const copy=await session.exportCopy();
  const prepared=Object.freeze({blob:new Blob([Uint8Array.from(copy.bytes)],{type:'application/zip'}),filename,revision:copy.revision,binding:'unbound-download' as const});
  owners.set(prepared,session);return prepared;
}
/** Trigger from a user action; the browser determines where or whether it is saved. */
export function downloadPreparedProjectCopy(session:ProjectSession,prepared:PreparedProjectDownload):{status:'download-requested';binding:'unbound-download';revision:number}{
  if(owners.get(prepared)!==session)throw Error('invalid prepared project download');
  if(session.read().revision!==prepared.revision)throw Error('project draft changed since download was prepared');
  const url=URL.createObjectURL(prepared.blob),anchor=document.createElement('a');
  try{
    anchor.href=url;anchor.download=prepared.filename;anchor.style.display='none';document.body.appendChild(anchor);anchor.click();anchor.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),60000);
  }catch(error){anchor.remove();URL.revokeObjectURL(url);throw error;}
  return {status:'download-requested',binding:'unbound-download',revision:prepared.revision};
}
