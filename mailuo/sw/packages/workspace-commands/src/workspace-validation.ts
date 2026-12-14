import {assertFrozenJsonData} from '../../package-io/src/json-data.js';
import {decodeWorkspaceVersioned,validateFrozenWorkspaceV3,validateWorkspaceV3Json,importWorkspaceJson} from '../../package-io/src/index.js';

// Node can hash UTF-8 directly without allocating a second full copy of a
// session. Small and medium inputs use the built-in implementation; large
// inputs stay on the asynchronous Web Crypto path to bound main-thread work.
// Browsers and older Node releases keep the same Web Crypto implementation.
type NativeHash={update(value:string|Uint8Array):NativeHash;digest(encoding:'hex'):string};
type NativeCrypto={createHash(algorithm:'sha256'):NativeHash};
const host=(globalThis as {process?:{versions?:{node?:string};getBuiltinModule?:(id:string)=>unknown}}).process;
const nativeCrypto=host?.versions?.node&&typeof host.getBuiltinModule==='function'?
  host.getBuiltinModule('node:crypto') as NativeCrypto:undefined;
const maxSynchronousHashLength=1024*1024;
// When native publishing already owns the input in fragments it can hash
// those bytes in place. Still bound synchronous work for oversized images.
const maxFragmentBytes=8*1024*1024;
const nativeBuffer=nativeCrypto&&host?.getBuiltinModule?(host.getBuiltinModule('node:buffer') as {Buffer?:{byteLength(text:string):number}})?.Buffer:undefined;
// Keep large digests on Web Crypto. The native host can measure and
// encode its segments directly into one contiguous input without first
// allocating a second full JavaScript string.
export function historyWireLimit(){
  return globalThis.crypto?.subtle&&nativeCrypto?.createHash&&nativeBuffer?.byteLength?4*maxSynchronousHashLength:0;
}
export async function digestHistoryWire(parts:readonly string[]){
  if(!nativeBuffer||!nativeCrypto||!historyWireLimit()){
    const data=new TextEncoder().encode(parts.join(''));
    return {bytes:data.length,value:await digest(data)};
  }
  let bytes=0;
  for(let i=0;i<parts.length;i++)bytes+=nativeBuffer.byteLength(parts[i]!);
  if(bytes<=maxFragmentBytes){
    const hash=nativeCrypto.createHash('sha256');
    for(let i=0;i<parts.length;i++)hash.update(parts[i]!);
    return {bytes,value:hash.digest('hex')};
  }
  const encoded=new Uint8Array(bytes),encoder=new TextEncoder();
  let offset=0;
  for(let i=0;i<parts.length;i++)offset+=encoder.encodeInto(parts[i]!,encoded.subarray(offset)).written;
  return {bytes,value:await digest(encoded)};
}
export async function digest(value:string|Uint8Array<ArrayBuffer>):Promise<string>{
  if(globalThis.crypto?.subtle&&nativeCrypto&&typeof nativeCrypto.createHash==='function'&&value.length<=maxSynchronousHashLength)
    return nativeCrypto.createHash('sha256').update(value).digest('hex');
  const bytes=await crypto.subtle.digest('SHA-256',typeof value==='string'?new TextEncoder().encode(value):value);
  return [...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}

// Canonical history is already split into immutable UTF-8 fragments. Feed
// bounded batches to Node's synchronous hash instead of making a second full
// image. Other hosts retain the existing contiguous Web Crypto input.
export async function digestHistoryParts(parts:readonly (Uint8Array|number)[],length:number):Promise<string>{
  if(globalThis.crypto?.subtle&&nativeCrypto&&typeof nativeCrypto.createHash==='function'&&length<=maxFragmentBytes){
    const hash=nativeCrypto.createHash('sha256');
    const buffer=new Uint8Array(Math.min(length,64*1024));
    let used=0;
    const flush=()=>{if(used){hash.update(buffer.subarray(0,used));used=0;}};
    for(let i=0;i<parts.length;i++){
      const part=parts[i]!;
      if(typeof part==='number'){
        if(used===buffer.length)flush();
        buffer[used++]=part;
      }else if(part.length>=buffer.length){
        flush();hash.update(part);
      }else{
        if(used+part.length>buffer.length)flush();
        buffer.set(part,used);used+=part.length;
      }
    }
    flush();
    return hash.digest('hex');
  }
  const bytes=new Uint8Array(length);
  let offset=0;
  for(let i=0;i<parts.length;i++){
    const part=parts[i]!;
    if(typeof part==='number')bytes[offset++]=part;
    else{bytes.set(part,offset);offset+=part.byteLength;}
  }
  return digest(bytes);
}

// Only a successful decode of the same serialized workspace is reusable.
// Keep the existing history limit shared with the final batch checks. A
// caller needing an editor always decodes its own fresh input. JavaScript
// callers still check their descriptors before crossing the JSON boundary.
const validatedWorkspaces=new Set<string>();
const maxValidatedWorkspaces=256;

// The reply size check uses JS string length; its SHA-256 uses UTF-8 bytes.
// Retain neither the document text nor a strong reference to the workspace.
// One proof per immutable root can survive undo and redo with that same root.
type WorkspaceFingerprint=Readonly<{sha256:string;length:number}>;
const fingerprints=new WeakMap<object,WorkspaceFingerprint>();
export function checkedWorkspaceFingerprint(workspace:object):WorkspaceFingerprint|undefined{
  if('toJSON' in Object.prototype||'toJSON' in Array.prototype)return;
  return fingerprints.get(workspace);
}

export function validateWorkspaceJson(text:string,version:unknown):Promise<void>{
  return validateWorkspace(text,version);
}

// Reuse the same byte identity as file validation. The frozen value belongs
// to the history batch and is always paired with its own encoded bytes.
export async function validateHistoryWorkspaceV3(value:object):Promise<void>{
  assertFrozenJsonData(value);
  await validateWorkspace(JSON.stringify(value),'0.5.3',value);
}

async function validateWorkspace(text:string,version:unknown,owned?:object):Promise<void>{
  const decoder=version==='0.5.1'?'legacy':version==='0.5.3'?'v3':'versioned';
  // Plain batch callers may run without Web Crypto. In that case decode
  // every time. History receipts still always require their own digest.
  const sha256=globalThis.crypto?.subtle?await digest(text):undefined;
  const key=sha256&&decoder+':'+sha256;
  if(!key||!validatedWorkspaces.has(key)){
    if(decoder==='legacy')importWorkspaceJson(text,'local.workspace');
    else if(owned)await validateFrozenWorkspaceV3(owned);
    else if(decoder==='v3')await validateWorkspaceV3Json(text);
    else await decodeWorkspaceVersioned(text);
    if(!key)return;
    validatedWorkspaces.add(key);
    if(validatedWorkspaces.size>maxValidatedWorkspaces)validatedWorkspaces.delete(validatedWorkspaces.values().next().value!);
  }
  if(owned&&sha256)fingerprints.set(owned,Object.freeze({sha256,length:text.length}));
}
