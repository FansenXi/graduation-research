// Storage-only representation. Keep the exact session digest, including
// extension key order. Default store handles expose the public v2 session.
import {createHash} from 'node:crypto';
import {compactImageForStore} from '../dist/workspace-commands/src/workspace-history.js';
import {parseExactJson} from '../dist/package-io/src/index.js';
import {transformHistoryStacks} from '../dist/workspace-commands/src/history-stacks.js';
import {diffJson,applyJsonDelta} from './history-json-delta.mjs';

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
  const metadataBytes=Buffer.byteLength(JSON.stringify({...record,serialized:null}));
  const sessionBytes=Buffer.byteLength(record.serialized);
  if(!image)return metadataBytes+sessionBytes;
  const identical=image.serialized.version===3&&record.serialized.startsWith(compactHeader);
  const imageBytes=identical?metadataBytes-'null'.length+sessionBytes:Buffer.byteLength(JSON.stringify(image));
  return metadataBytes+sessionBytes+imageBytes;
}

function file(body){
  // The nonempty journal header always owns the first keys. Append the
  // lowercase hex checksum to those exact bytes without encoding the image twice.
  const bytes=Buffer.from(JSON.stringify(body));
  const trailer=Buffer.from(',"checksum":"'+hashBytes(bytes)+'"}\n');
  return Buffer.concat([bytes.subarray(0,-1),trailer]);
}
function parse(bytes){
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
  catch{throw Error('history store is not valid UTF-8');}
  return parseExactJson(text,'node history generation');
}

// File number, not document revision, defines the snapshot period. A named
// checkpoint or a migration is already a self-contained anchor.
export function writeFrame(record,previous,inspection){
  const {sequence}=record;
  const compact=inspection&&compactImageForStore(record.serialized);
  const packed=compact?{image:{...record,serialized:compact}}:inspection?packRecord(record):{};
  let bytes,parents=[];
  if(!previous||!packed.image){
    bytes=encode(record);
  }else{
    const common={format:FORMAT,version:VERSION,sequence,sessionDigest:inspection.digest};
    if(sequence%SNAPSHOT_INTERVAL===0||!previous.image){
      bytes=file({...common,kind:'snapshot',image:packed.image});
    }else{
      parents=previous.chain;
      const delta=diffJson(previous.image,packed.image);
      bytes=file({...common,kind:'delta',parent:parents.at(-1).digest,delta});
    }
  }
  const chain=[...parents,{sequence,digest:hashBytes(bytes)}];
  return {...packed,bytes,chain};
}

// Pin a single directory listing. Verify every byte dependency even when
// keeping the materialized tip in memory. A replaced base cannot be hidden
// by an unchanged tail, timestamp or byte length.
export async function readFrame(sequence,read,cached){
  const tip=await read(sequence);
  const hash=hashBytes(tip);
  if(cached?.record.sequence===sequence&&hash===cached.chain.at(-1).digest){
    // Cached dependencies are independent hashes. Read in bounded groups
    // to limit open handles and release buffers as each digest finishes.
    const parents=cached.chain.slice(0,-1);
    for(let i=0;i<parents.length;i+=4){
      const batch=await Promise.allSettled(parents.slice(i,i+4).map(async item=>
        check(hashBytes(await read(item.sequence))===item.digest)));
      for(const item of batch)if(item.status==='rejected')throw item.reason;
    }
    return cached;
  }
  const frames=[],chain=[];
  let frame=parse(tip),number=sequence;
  chain.push({sequence,digest:hash});
  while(frame?.format===FORMAT){
    const {checksum,...body}=frame;
    check(frame.version===VERSION&&frame.sequence===number&&validDigest(frame.sessionDigest)&&
      checksum===hashBytes(JSON.stringify(body)));
    if(frame.kind==='snapshot')break;
    check(frame.kind==='delta'&&validDigest(frame.parent)&&number%SNAPSHOT_INTERVAL!==0&&frames.length<SNAPSHOT_INTERVAL-1);
    frames.push(frame);
    const bytes=await read(--number),digest=hashBytes(bytes);
    check(digest===frame.parent);
    chain.unshift({sequence:number,digest});
    frame=parse(bytes);
  }
  if(frame?.format!==FORMAT&&!frames.length)return {record:frame,chain};
  check(frame?.sequence===number);
  let image;
  if(frame.format===FORMAT){
    image=frame.image;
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
