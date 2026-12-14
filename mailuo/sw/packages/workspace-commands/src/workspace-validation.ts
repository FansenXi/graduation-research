import {decodeWorkspaceVersioned,validateWorkspaceV3Json,importWorkspaceJson} from '../../package-io/src/index.js';

export async function digest(value:string|Uint8Array<ArrayBuffer>):Promise<string>{
  const bytes=await crypto.subtle.digest('SHA-256',typeof value==='string'?new TextEncoder().encode(value):value);
  return [...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}

// Only a successful decode of the same serialized workspace is reusable.
// Keep the existing history limit shared with the final batch checks. A
// caller needing an editor always decodes its own fresh input. JavaScript
// callers still check their descriptors before crossing the JSON boundary.
const validatedWorkspaces=new Set<string>();
const maxValidatedWorkspaces=256;
export async function validateWorkspaceJson(text:string,version:unknown):Promise<void>{
  const decoder=version==='0.5.1'?'legacy':version==='0.5.3'?'v3':'versioned';
  // Plain batch callers may run without Web Crypto. In that case decode
  // every time. History receipts still always require their own digest.
  const key=globalThis.crypto?.subtle?decoder+':'+await digest(text):undefined;
  if(key&&validatedWorkspaces.has(key))return;
  if(decoder==='legacy')importWorkspaceJson(text,'local.workspace');
  else if(decoder==='v3')await validateWorkspaceV3Json(text);
  else await decodeWorkspaceVersioned(text);
  if(!key)return;
  validatedWorkspaces.add(key);
  if(validatedWorkspaces.size>maxValidatedWorkspaces)validatedWorkspaces.delete(validatedWorkspaces.values().next().value!);
}
