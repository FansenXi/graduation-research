// Storage-only representation. Keep the exact session digest, including
// extension key order. Default store handles expose the public v2 session.
import {createHash} from 'node:crypto';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {compactImageForStore,compactWireBytesForStore,compactWirePartsForStore,copyCompactWireForStore} from '../dist/workspace-commands/src/workspace-history.js';
import {parseExactJson} from '../dist/package-io/src/index.js';
import {transformHistoryStacks} from '../dist/workspace-commands/src/history-stacks.js';
import {diffJson,applyJsonDelta} from './history-json-delta.mjs';
import {snapshotPrefix} from './history-anchor.mjs';
import {BLOCK_VERSION,packSnapshotBlocks,singleBlockLimit,snapshotBlocks,unpackSnapshotBlocks} from './history-snapshot-blocks.mjs';

export const SNAPSHOT_INTERVAL=16;
export const compactHeader='{"format":"mailuo-workspace-history-session","version":3,';
const FORMAT='mailuo-history-journal', VERSION=1;
export const hashBytes=bytes=>createHash('sha256').update(bytes).digest('hex');
const encode=value=>Buffer.from(JSON.stringify(value)+'\n');
const isRecord=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const validDigest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function check(ok){if(!ok)throw Error('history journal checksum or chain mismatch');}

// Compact sessions already carry both history stacks as reversible changes.
// For public v2 hosts, apply the same storage transform only at the boundary.
function transformEnvelope(envelope,pack){
  if(envelope?.version===3)return envelope;
  check(envelope?.version===2);
  return {...envelope,state:transformHistoryStacks(envelope.state,pack,false)};
}
export function packRecord(record){
  const envelope=JSON.parse(record.serialized);
  if(![2,3].includes(envelope.version)||JSON.stringify(envelope)!==record.serialized)return {};
  return {image:{...record,serialized:transformEnvelope(envelope,true)}};
}
function unpack(image){
  check(isRecord(image));
  return {...image,serialized:JSON.stringify(transformEnvelope(image.serialized,false))};
}

// A packed v3 image embeds exactly the already-serialized session as JSON.
// Both packing and unpacking copy the record's other fields unchanged.
// A public v2 reader can expand that same image, so account those separately.
export function historyFootprint(record,image){
  return measure(record,image,Buffer.byteLength(JSON.stringify({...record,serialized:null})));
}
function measure(record,image,metadataBytes){
  const wireBytes=compactWireBytesForStore(record.serialized);
  const sessionBytes=wireBytes??Buffer.byteLength(record.serialized);
  if(!image)return metadataBytes+sessionBytes;
  const identical=image.serialized.version===3&&(wireBytes!==undefined||record.serialized.startsWith(compactHeader));
  const imageBytes=identical?metadataBytes-'null'.length+sessionBytes:Buffer.byteLength(JSON.stringify(image));
  return metadataBytes+sessionBytes+imageBytes;
}

// The disk record and its checkpoint list are private to the store. A
// publication either keeps this list or appends a fresh item. Migration
// creates new items and a cold read parses a new tree. Never memoize caller
// objects, the mutable copies returned by inspect(), or the byte checksum.
export function createStoreHistoryFootprint(externalBytes){
  const checkpointSizes=new WeakMap();
  return (record,image)=>{
    const items=record.checkpoints;
    const receipts=externalBytes?.(record.externalReceipts);
    if((!items.length&&receipts===undefined)||Object.hasOwn(Object.prototype,'toJSON')||Object.hasOwn(Array.prototype,'toJSON'))
      return historyFootprint(record,image);
    let bytes=items.length?checkpointSizes.get(items):0;
    if(bytes===undefined){
      bytes=items.length-1; // separators inside the empty brackets counted below
      for(const item of items){
        let size=checkpointSizes.get(item);
        if(size===undefined){
          size=Buffer.byteLength(JSON.stringify(item));
          checkpointSizes.set(item,size);
        }
        bytes+=size;
      }
      checkpointSizes.set(items,bytes);
    }
    const header={...record,serialized:null,checkpoints:[]};
    if(receipts!==undefined)header.externalReceipts=[];
    const metadata=bytes+(receipts??0)+Buffer.byteLength(JSON.stringify(header));
    return measure(record,image,metadata);
  };
}

function file(body){return checksummed(Buffer.from(JSON.stringify(body)));}
function checksummed(bytes){
  // The nonempty journal header always owns the first keys. Append the
  // lowercase hex checksum to those exact bytes without encoding the image twice.
  const trailer=Buffer.from(',"checksum":"'+hashBytes(bytes)+'"}\n');
  return Buffer.concat([bytes.subarray(0,-1),trailer]);
}
function parse(bytes){
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
  catch{throw Error('history store is not valid UTF-8');}
  return parseExactJson(text,'node history generation');
}

// Periodic anchors dominate the bytes written by long-lived sessions.
// Keep small and very large anchors plain to bound synchronous codec work.
// The checksum covers the stored form. The session digest still verifies
// the exact result of applying every descendant to the unpacked image.
const PACKED_VERSION=2,MIN_IMAGE=64*1024;
// A repeated marker can occur in opaque metadata. Locate the member in the
// root object while respecting quoted strings, escapes, arrays and objects.
function rootMember(text,marker){
  let depth=0,quoted=false,escaped=false;
  // Large opaque metadata may precede the session. Limit additional
  // synchronous scanning; the ordinary serializer remains the fallback.
  const limit=Math.min(text.length,8*1024);
  for(let i=0;i<limit;i++){
    const code=text.charCodeAt(i);
    if(quoted){
      if(escaped)escaped=false;
      else if(code===92)escaped=true;
      else if(code===34)quoted=false;
    }else if(code===34){
      if(depth===1&&text.startsWith(marker,i))return i;
      quoted=true;
    }else if(code===123||code===91)depth++;
    else if(code===125||code===93)depth--;
  }
  return -1;
}
function snapshotParts(image,serialized){
  if(serialized===undefined||Object.hasOwn(Object.prototype,'toJSON')||Object.hasOwn(Array.prototype,'toJSON')||typeof image.toJSON==='function')
    return;
  // Preserve unknown metadata and its original order, even if an extension
  // contains another member named "serialized".
  const skeleton=JSON.stringify({...image,serialized:null});
  const marker='"serialized":null';
  let index=skeleton.indexOf(marker);
  if(index!==skeleton.lastIndexOf(marker))index=rootMember(skeleton,marker);
  if(index<0)return;
  return {before:skeleton.slice(0,index)+'"serialized":',after:skeleton.slice(index+marker.length)};
}
const trailerLength=Buffer.byteLength(',"checksum":""}\n')+64;
function snapshotContent(image,serialized){
  const parts=snapshotParts(image,serialized);
  const before=Buffer.from(parts?.before??''),after=Buffer.from(parts?.after??'');
  const text=parts?serialized:JSON.stringify(image);
  const wireBytes=parts&&compactWireBytesForStore(serialized);
  return {before,after,text,wireBytes,length:wireBytes??Buffer.byteLength(text)};
}
function streamContent({before,after,length,text,wireBytes}){
  const size=before.length+length+after.length;
  if(wireBytes&&size>singleBlockLimit)
    return snapshotBlocks(size,before,compactWirePartsForStore(text),after);
}
function snapshotSource(common,content,allocate,stream){
  const {before,after,length,text,wireBytes}=content;
  const header=Buffer.from(JSON.stringify({...common,kind:'snapshot'}).slice(0,-1)+',"image":');
  const start=header.length+before.length,end=start+length;
  const bodyLength=end+after.length;
  const total=bodyLength+trailerLength;
  const owned=bodyLength-header.length>singleBlockLimit?allocate?.(total):undefined;
  function materialize(){
    const frame=owned??Buffer.allocUnsafe(total);
    header.copy(frame);
    before.copy(frame,header.length);
    if(wireBytes===undefined||!copyCompactWireForStore(text,frame.subarray(start,end))){
      if(frame.write(text,start,length)!==length)throw Error('incomplete snapshot image');
    }
    after.copy(frame,end);
    return frame;
  }
  if(stream&&!owned){
    const bytes=streamContent(content);
    if(bytes)return {common,bytes,bodyLength,allocate,materialize};
  }
  const frame=materialize();
  return {common,frame,bodyLength,bytes:frame.subarray(header.length,bodyLength),allocate:owned?undefined:allocate};
}
function snapshotFile({common,frame,bodyLength,bytes}){
  if(bytes.length>=MIN_IMAGE&&bytes.length<=singleBlockLimit){
    const packed=deflateRawSync(bytes,{level:1});
    if(4*Math.ceil(packed.length/3)+128<bytes.length){
      return {bytes:file({...common,version:PACKED_VERSION,kind:'snapshot',codec:'deflate-raw',
        rawLength:bytes.length,data:packed.toString('base64')})};
    }
  }
  return sealSnapshot(frame,bodyLength);
}
function sealSnapshot(frame,bodyLength){
  // The body checksum and file digest cover the exact same image. Only
  // their endings differ, so fork the SHA-256 state before the closing brace.
  const hash=createHash('sha256').update(frame.subarray(0,bodyLength));
  const checksum=hash.copy().update('}').digest('hex');
  const trailer=Buffer.from(',"checksum":"'+checksum+'"}\n');
  if(trailer.copy(frame,bodyLength)!==trailerLength)throw Error('incomplete snapshot checksum');
  return {bytes:snapshotPrefix(frame,bodyLength+trailerLength),digest:hash.update(trailer).digest('hex')};
}
function readSnapshot(frame){
  if(frame.version===VERSION)return frame.image;
  if(frame.version===BLOCK_VERSION)return parse(unpackSnapshotBlocks(frame));
  const {codec,rawLength,data}=frame;
  check(frame.version===PACKED_VERSION&&codec==='deflate-raw'&&!Object.hasOwn(frame,'image')&&
    Number.isSafeInteger(rawLength)&&rawLength>=MIN_IMAGE&&rawLength<=singleBlockLimit&&
    typeof data==='string'&&data.length>0&&data.length<rawLength);
  const bytes=Buffer.from(data,'base64');
  check(bytes.toString('base64')===data);
  const {buffer,engine}=inflateRawSync(bytes,{maxOutputLength:rawLength,info:true});
  check(engine.bytesWritten===bytes.length&&buffer.length===rawLength);
  return parse(buffer);
}

function frameHeader(sequence,inspection){
  return {format:FORMAT,version:VERSION,sequence,sessionDigest:inspection.digest};
}
function completeFrame(sequence,packed,{bytes,digest},parents=[]){
  const chain=[...parents,{sequence,digest:digest??hashBytes(bytes),size:bytes.byteLength}];
  return {...packed,bytes,chain};
}
// File number, not document revision, defines the snapshot period. A named
// checkpoint or a migration is already a self-contained anchor.
// A checkpoint can supply the already verified envelope of the unchanged
// compact session. Publish it as a self-contained snapshot with no parents.
function planFrame(record,previous,inspection,checkpointEnvelope,allocate,stream=false){
  const {sequence}=record;
  const compact=inspection&&(checkpointEnvelope??compactImageForStore(record.serialized));
  const packed=compact?{image:{...record,serialized:compact}}:inspection?packRecord(record):{};
  const finish=(result,parents)=>completeFrame(sequence,packed,result,parents);
  if(!packed.image||!previous&&!checkpointEnvelope){
    return {ready:finish({bytes:encode(record)})};
  }
  const common=frameHeader(sequence,inspection);
  if(checkpointEnvelope||sequence%SNAPSHOT_INTERVAL===0||!previous?.image){
    const content=snapshotContent(packed.image,compact?record.serialized:undefined);
    return {source:snapshotSource(common,content,allocate,stream),finish};
  }
  const delta=diffJson(previous.image,packed.image);
  const bytes=file({...common,kind:'delta',parent:previous.chain.at(-1).digest,delta});
  return {ready:finish({bytes},previous.chain)};
}

export function writeFrame(record,previous,inspection,checkpointEnvelope,allocate){
  const {ready,source,finish}=planFrame(record,previous,inspection,checkpointEnvelope,allocate);
  return ready??finish(snapshotFile(source));
}

// Only the compact Node store opts in to asynchronous snapshot encoding.
// The synchronous writer and older standalone tools keep their byte format.
export async function prepareStoreFrame(record,previous,inspection,checkpointEnvelope,allocate){
  const {ready,source,finish}=planFrame(record,previous,inspection,checkpointEnvelope,allocate,true);
  if(ready)return ready;
  if(source.bytes.length<=singleBlockLimit)return finish(snapshotFile(source));
  const packed=await packSnapshotBlocks(source.common,source.frame,source.bytes,trailerLength,source.allocate);
  return finish(sealSnapshot(packed?.frame??source.frame??source.materialize(),packed?.end??source.bodyLength));
}

// Only a live, privately encoded successor supplies both the frozen image
// and the exact wire blocks. Start with those immutable bytes while the
// authority finishes checking the transition and its ordered digest.
// The result is a self-contained frame, never a publication or a cache pin.
export async function prepareLiveSnapshot(record,verified,allocate){
  const {sequence,serialized}=record;
  if(sequence%SNAPSHOT_INTERVAL!==0||!(compactWireBytesForStore(serialized)>singleBlockLimit))return;
  const compact=compactImageForStore(serialized);
  if(!compact)return;
  const image={...record,serialized:compact};
  const content=snapshotContent(image,serialized);
  const blocks=streamContent(content);
  if(!blocks)return;
  const header=async()=>{
    const inspection=await verified;
    if(inspection)return frameHeader(sequence,inspection);
  };
  const cancel=new AbortController();
  void verified.then(inspection=>{if(!inspection)cancel.abort();},()=>cancel.abort());
  const packed=await packSnapshotBlocks(header,undefined,blocks,trailerLength,allocate,cancel.signal);
  if(packed)return completeFrame(sequence,{image},sealSnapshot(packed.frame,packed.end));
  // Incompressible data or an interrupted lane follows the same verified
  // plain-image path as the ordinary writer, without retrying compression.
  const common=await header();
  if(!common)return;
  const {frame,bodyLength}=snapshotSource(common,content,allocate,false);
  return completeFrame(sequence,{image},sealSnapshot(frame,bodyLength));
}

// Pin a single directory listing. Verify every byte dependency even when
// keeping the materialized tip in memory. A replaced base cannot be hidden
// by an unchanged tail, timestamp or byte length.
export async function readFrame(sequence,read,cached,{cachedOnly=false,verifyLarge,matchesAnchor}={}){
  const current=cached?.record.sequence===sequence?cached.chain.at(-1):undefined;
  let tip;
  if(current){
    // A previous length only selects the I/O path. Never trust file size
    // or mtime to decide that the content is still the same.
    const matches=async item=>{
      const exact=matchesAnchor?.(item);
      if(exact!==undefined)return exact;
      const streamed=verifyLarge?.(item.sequence,item.size);
      if(streamed)return await streamed===item.digest;
      const bytes=await read(item.sequence);
      if(item===current)tip=bytes;
      return hashBytes(bytes)===item.digest;
    };
    if(await matches(current)){
      // The first parent is usually a much larger snapshot. A finished
      // delta frees its slot immediately, even while that scan is running.
      // Stop assigning work on failure, drain all outstanding reads, then
      // report the earliest failed generation in chain order.
      const parents=cached.chain.slice(0,-1);
      let next=0,failure;
      async function verifyParents(){
        while(!failure&&next<parents.length){
          const index=next++;
          try{check(await matches(parents[index]));}
          catch(error){
            if(!failure||index<failure.index)failure={index,error};
          }
        }
      }
      if(parents.length)await Promise.all(Array.from({length:Math.min(parents.length,4)},verifyParents));
      if(failure)throw failure.error;
      return cached;
    }
  }
  if(cachedOnly)return;
  // An unfamiliar tip must be parsed and hashed from the same read.
  tip??=await read(sequence);
  const hash=hashBytes(tip);
  const frames=[],chain=[];
  let frame=parse(tip),number=sequence;
  chain.push({sequence,digest:hash,size:tip.byteLength});
  while(frame?.format===FORMAT){
    const {checksum,...body}=frame;
    check((frame.version===VERSION||(frame.version===PACKED_VERSION||frame.version===BLOCK_VERSION)&&frame.kind==='snapshot')&&
      frame.sequence===number&&validDigest(frame.sessionDigest)&&
      checksum===hashBytes(JSON.stringify(body)));
    if(frame.kind==='snapshot')break;
    check(frame.kind==='delta'&&validDigest(frame.parent)&&number%SNAPSHOT_INTERVAL!==0&&frames.length<SNAPSHOT_INTERVAL-1);
    frames.push(frame);
    const bytes=await read(--number),digest=hashBytes(bytes);
    check(digest===frame.parent);
    chain.unshift({sequence:number,digest,size:bytes.byteLength});
    frame=parse(bytes);
  }
  if(frame?.format!==FORMAT&&!frames.length)return {record:frame,chain};
  check(frame?.sequence===number);
  let image;
  if(frame.format===FORMAT){
    image=readSnapshot(frame);
    check(image?.sequence===number);
  }else{
    check(typeof frame.serialized==='string');
    // This is the exact, hashed legacy anchor of the first delta.
    const envelope=parseExactJson(frame.serialized,'history journal base');
    image={...frame,serialized:transformEnvelope(envelope,true)};
  }
  for(let i=frames.length-1;i>=0;i--){
    image=applyJsonDelta(image,frames[i].delta);
    check(image?.sequence===frames[i].sequence);
  }
  const record=unpack(image);
  check(hashBytes(record.serialized)===(frames[0]??frame).sessionDigest);
  return {record,chain,image};
}
