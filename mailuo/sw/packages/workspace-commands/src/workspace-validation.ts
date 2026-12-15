import {createHistoryPrefixIndex,type HistoryPrefix} from './history-hash-prefix.js';
import {historyGraphLimit,normalHistorySpace} from './history-cache-space.js';
import {tryBackgroundHash,type HashInput} from './history-hash-thread.js';
import {maxWireParts,type WireRanges} from './history-wire-parts.js';
import {assertFrozenJsonData} from '../../package-io/src/json-data.js';
import {decodeWorkspaceVersioned,validateFrozenWorkspaceV3,validateWorkspaceV3Json,importWorkspaceJson} from '../../package-io/src/index.js';

// Node can hash UTF-8 directly without allocating a second full copy of a
// session. Small and medium inputs use the built-in implementation; large
// inputs stay on the asynchronous Web Crypto path to bound main-thread work.
// Browsers and older Node releases keep the same Web Crypto implementation.
type NativeHash={copy():NativeHash;update(value:string|Uint8Array):NativeHash;digest(encoding:'hex'):string};
type NativeCrypto={createHash(algorithm:'sha256'):NativeHash};
const host=(globalThis as {process?:{versions?:{node?:string};getBuiltinModule?:(id:string)=>unknown}}).process;
const nativeCrypto=host?.versions?.node&&typeof host.getBuiltinModule==='function'?
  host.getBuiltinModule('node:crypto') as NativeCrypto:undefined;
const maxSynchronousHashLength=1024*1024;
// When native publishing already owns the input in fragments it can hash
// those bytes in place. Still bound synchronous work for oversized images.
const maxFragmentBytes=16*1024*1024;
// An admitted compact store already budgets a session and its image.
// Keep their private ordered and canonical encodings fragmented up to
// that admission ceiling. Public byte inputs keep their capture policy.
const privateStreamLimit=historyGraphLimit/2;
const nativeBuffer=nativeCrypto&&host?.getBuiltinModule?(host.getBuiltinModule('node:buffer') as {Buffer?:{byteLength(text:string):number}})?.Buffer:undefined;
// Keep large digests on Web Crypto. The native host can measure and
// encode its segments directly into one contiguous input without first
// allocating a second full JavaScript string.
export function historyWireLimit(){
  // The writer budgets UTF-16 code units. Check the actual byte count
  // separately before selecting the bounded native hashing path.
  return globalThis.crypto?.subtle&&nativeCrypto?.createHash&&nativeBuffer?.byteLength?privateStreamLimit:0;
}
// A compact publication often differs in just the ends of a few blocks.
// Encoding every unchanged multilingual block twice (byteLength + update)
// can take longer than SHA-256. Keep one weak generation by exact string
// value. The frozen parts array already owns the keys. The byte buffers
// never leave this module or become a substitute for hashing the new order.
// The byte budget can run out before the end of a long document. Even
// then the measured length of an immutable string is reusable. Reserve
// space for both indexes while changing generations. Only the frozen
// parts own the strings. A partial retained index drops these keys.
const lengthIndexReserve=2*maxWireParts*128;
type WireBlocks={encoded:Map<string,Uint8Array>;lengths?:Map<string,number>;size:number};
let wireByteBudget=normalHistorySpace.ordered;
let previousParts:WeakRef<readonly string[]>|undefined;
let fallbackParts:WeakRef<WireRanges>|undefined;
let previousEncoding=new WeakMap<WireRanges,WireBlocks>();

export function resizeHistoryWireCache(next:number){
  if(next<wireByteBudget){
    // A partial index can share buffers with the complete one. Retire both
    // references together. In-flight hashing still owns its exact input.
    previousEncoding=new WeakMap();
    previousParts=undefined;
    fallbackParts=undefined;
  }
  wireByteBudget=next;
}

/** Retain a subset only when the whole ordered stream exceeds the store's
 * remaining allowance. Prefer blocks that also own a reusable UTF-8 encoding.
 * The new map shares their buffers, but must not hold any discarded strings. */
export function retainHistoryWire(parts:readonly string[],budget:number):WireRanges|undefined{
  let free=budget-256-128*parts.length;
  if(!Number.isSafeInteger(free)||free<=0||previousParts?.deref()!==parts)return;
  const source=previousEncoding.get(parts);
  if(!source)return;
  const ranges:(string|number)[]=parts.map(text=>text.length);
  const encoded=new Map<string,Uint8Array>();
  let size=0,kept=0;
  for(const multibyte of [true,false]){
    for(let i=0;i<parts.length;i++){
      const text=parts[i]!,cost=text.length*2;
      if(cost>free)continue;
      const block=source.encoded.get(text);
      if(!!block!==multibyte)continue;
      ranges[i]=text;free-=cost;kept++;
      if(block&&!encoded.has(text)){
        encoded.set(text,block);
        size+=block.buffer.byteLength+256;
      }
    }
  }
  if(!kept)return;
  Object.freeze(ranges);
  previousEncoding.set(ranges,{encoded,size});
  fallbackParts=new WeakRef(ranges);
  return ranges;
}

function wireInput(parts:readonly string[],byteLength:(text:string)=>number,share:boolean){
  const remember=Object.isFrozen(parts)&&parts.length<=maxWireParts;
  const prior=remember?(previousParts?.deref()??fallbackParts?.deref()):undefined;
  const known=prior&&previousEncoding.get(prior);
  const encoded=new Map<string,Uint8Array>(),input:(string|Uint8Array)[]=[];
  const lengths=remember&&wireByteBudget>=lengthIndexReserve?new Map<string,number>():undefined;
  // Reserve space for the entire previous pass while issuing new buffers.
  // The worker can still own the previous bytes even after a concurrent
  // session has advanced the weak cache. Reuse hits but do not add another
  // generation of private byte buffers until the worker releases its input.
  const allowance=wireByteBudget-(lengths?lengthIndexReserve:0);
  let free=tryBackgroundHash.busy()?0:allowance-(known?.size??0),size=0,bytes=0;
  const encoder=new TextEncoder();
  for(let i=0;i<parts.length;i++){
    const text=parts[i]!;
    let block=encoded.get(text)??known?.encoded.get(text);
    const length=block?.byteLength??known?.lengths?.get(text)??byteLength(text);
    if(remember&&length!==text.length&&length>=1024&&length+256<=free&&
        (!block||share&&!(block.buffer instanceof SharedArrayBuffer))){
      let data:Uint8Array;
      if(share){
        // Write once into private storage. Neither the worker nor snapshots
        // can transfer or detach a block needed by another publication.
        data=new Uint8Array(new SharedArrayBuffer(length));
        if(block)data.set(block);
        else{
          const {read,written}=encoder.encodeInto(text,data);
          if(read!==text.length||written!==length)throw Error('incomplete history block');
        }
      }else data=encoder.encode(text);
      const cost=data.buffer.byteLength+256;
      if(cost<=free){block=data;free-=cost;}
    }
    if(block&&!encoded.has(text)){
      encoded.set(text,block);
      size+=block.buffer.byteLength+256;
    }
    if(!block&&text.length>=1024)lengths?.set(text,length);
    input.push(block??text);
    bytes+=length;
  }
  if(remember){
    previousParts=new WeakRef(parts);
    fallbackParts=undefined;
    previousEncoding=new WeakMap([[parts,{encoded,lengths,size}]]);
  }
  return {input,bytes};
}

// Rebuild the byte stream into storage owned by the caller. No view of a
// cached block escapes, even if the caller provided a Buffer subclass.
export function copyHistoryWire(parts:readonly string[],target:Uint8Array){
  const output=new Uint8Array(target.buffer,target.byteOffset,target.byteLength);
  const cache=previousEncoding.get(parts)?.encoded,encoder=new TextEncoder();
  let offset=0;
  for(let i=0;i<parts.length;i++){
    const text=parts[i]!,block=cache?.get(text);
    if(block){
      output.set(block,offset);offset+=block.byteLength;
    }else{
      const {read,written}=encoder.encodeInto(text,output.subarray(offset));
      if(read!==text.length)throw Error('incomplete history block');
      offset+=written;
    }
  }
  if(offset!==output.byteLength)throw Error('history wire length mismatch');
}

// Give a snapshot writer immutable text or a bounded copy operation. A
// background compression must keep its own exact inputs even when another
// publication replaces the byte index. Never hand out a cached byte view.
export function snapshotWireParts(parts:readonly string[]){
  const cache=previousEncoding.get(parts);
  return parts.map(text=>{
    const block=cache?.encoded.get(text);
    if(!block){
      const length=cache?.lengths?.get(text);
      return length===undefined?text:Object.freeze({text,length});
    }
    return Object.freeze({
      length:block.length,
      copy(target:Uint8Array,offset:number,start:number,end:number){
        const output=new Uint8Array(target.buffer,target.byteOffset,target.byteLength);
        output.set(block.subarray(start,end),offset);
      },
    });
  });
}

function hashWireInput(input:HashInput){
  const hash=nativeCrypto!.createHash('sha256');
  for(let i=0;i<input.length;i++)hash.update(input[i]!);
  return hash.digest('hex');
}

// Scheduling is private to compact publications. For small streams the
// cost of sharing the input outweighed the reduction in disk wait time.
const backgroundWireUnits=2*1024*1024;
export function canBeginHistoryWire(units:number){
  if(units<backgroundWireUnits||units>historyWireLimit()||typeof SharedArrayBuffer!=='function')return false;
  tryBackgroundHash.warm();
  return tryBackgroundHash.available();
}
export function reopenedWireBytes(text:string){
  if(!nativeBuffer||text.length<backgroundWireUnits||text.length>historyWireLimit())return;
  const bytes=nativeBuffer.byteLength(text);
  if(bytes<=privateStreamLimit)return bytes;
}

// The reader already compared the entire local encoding with the stored
// session. Prepare the private byte blocks once, without dispatching a hash
// or placing any document content in an idle worker.
export function primeHistoryWire(parts:readonly string[]){
  if(!nativeBuffer||!historyWireLimit()||!Object.isFrozen(parts)||parts.length>maxWireParts)return;
  const share=typeof SharedArrayBuffer==='function';
  if(share)tryBackgroundHash.warm();
  wireInput(parts,nativeBuffer.byteLength,share);
}

// A private v3 envelope closes with one quoted 64-character SHA-256 and
// a brace. The cold worker, a competing publication or an interrupted job
// must all produce the same ordered digest from the captured bytes.
const checksumTailBytes=64+3;
export function beginHistoryWire(prefix:readonly string[]){
  if(!nativeBuffer||!nativeCrypto||!Object.isFrozen(prefix)||prefix.length>=maxWireParts||
     !canBeginHistoryWire(prefix.reduce((n,s)=>n+s.length,0)))return;
  const {input,bytes}=wireInput(prefix,nativeBuffer.byteLength,true);
  if(bytes+checksumTailBytes>privateStreamLimit)return;
  const job=tryBackgroundHash.begin(input);
  if(!job)return;
  let ended=false;
  return {
    cancel(){ended=true;job.cancel();},
    finish(parts:readonly string[]){
      if(ended)throw Error('history digest already closed');
      const tail=parts[prefix.length];
      if(!Object.isFrozen(parts)||parts.length!==prefix.length+1||tail===undefined||
         !/^"[0-9a-f]{64}"}$/.test(tail)||prefix.some((block,i)=>block!==parts[i]))
        throw Error('invalid history digest completion');
      // Do not reinstall a generation superseded by another publication
      // or retired while waiting for the canonical checksum.
      const encoded=previousEncoding.get(prefix);
      if(encoded&&previousParts?.deref()===prefix){
        previousEncoding.set(parts,encoded);
        previousParts=new WeakRef(parts);
      }
      ended=true;
      const value=job.finish(tail).then(result=>result??hashWireInput([...input,tail]));
      return {bytes:bytes+checksumTailBytes,value};
    },
  };
}

export async function prepareHistoryWire(parts:readonly string[],units:number){
  if(!nativeBuffer||!nativeCrypto||!historyWireLimit()){
    const data=new TextEncoder().encode(parts.join(''));
    return {bytes:data.length,value:await digest(data)};
  }
  const share=units>=backgroundWireUnits&&parts.length<=maxWireParts&&Object.isFrozen(parts)&&typeof SharedArrayBuffer==='function';
  const {input,bytes}=wireInput(parts,nativeBuffer.byteLength,share);
  if(bytes<=privateStreamLimit){
    const pending=share?tryBackgroundHash(input):undefined;
    const value=pending?pending.then(result=>result??hashWireInput(input)):hashWireInput(input);
    return {bytes,value};
  }
  const encoded=new Uint8Array(bytes),encoder=new TextEncoder();
  let offset=0;
  for(const block of input){
    if(typeof block==='string')offset+=encoder.encodeInto(block,encoded.subarray(offset)).written;
    else{encoded.set(block,offset);offset+=block.byteLength;}
  }
  return {bytes,value:await digest(encoded)};
}
export async function digestHistoryWire(parts:readonly string[]){
  const {bytes,value}=await prepareHistoryWire(parts,0);
  return {bytes,value:await value};
}
export async function digest(value:string|Uint8Array<ArrayBuffer>):Promise<string>{
  if(globalThis.crypto?.subtle&&nativeCrypto&&typeof nativeCrypto.createHash==='function'&&value.length<=maxSynchronousHashLength)
    return nativeCrypto.createHash('sha256').update(value).digest('hex');
  const bytes=await crypto.subtle.digest('SHA-256',typeof value==='string'?new TextEncoder().encode(value):value);
  return [...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}

type HashParts=readonly (Uint8Array|number)[];
type PrefixIndex=ReturnType<typeof createHistoryPrefixIndex<NativeHash>>;

// One instance per immutable encoder. Its cached SHA states never cross
// into the entry point accepting mutable caller-owned byte arrays.
export function createPrivateHistoryDigest(){
  const index=createHistoryPrefixIndex<NativeHash>();
  return (parts:HashParts,length:number,prefix?:HistoryPrefix)=>hashParts(parts,length,index,prefix);
}
export function digestHistoryParts(parts:HashParts,length:number):Promise<string>{
  return hashParts(parts,length);
}

// Canonical history is already split into immutable UTF-8 fragments. Feed
// bounded batches to Node's synchronous hash instead of making a second full
// image. Other hosts retain the existing contiguous Web Crypto input.
async function hashParts(parts:HashParts,length:number,index?:PrefixIndex,prefix?:HistoryPrefix):Promise<string>{
  const limit=index?privateStreamLimit:maxFragmentBytes;
  if(globalThis.crypto?.subtle&&nativeCrypto&&typeof nativeCrypto.createHash==='function'&&length<=limit){
    const point=prefix&&length>=maxSynchronousHashLength?index?.(parts,prefix):undefined;
    const hash=point?.hash?.copy()??nativeCrypto.createHash('sha256');
    const buffer=new Uint8Array(Math.min(length,64*1024));
    let used=0;
    const flush=()=>{if(used){hash.update(buffer.subarray(0,used));used=0;}};
    for(let i=point?.resume??0;i<parts.length;i++){
      if(point&&i===point.saveAt){flush();point.save(hash.copy());}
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
