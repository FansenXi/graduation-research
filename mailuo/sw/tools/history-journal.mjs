// Storage-only representation. The public history, digests and restore API
// still use the exact v2 session, including the order of all extension keys.
import {createHash} from 'node:crypto';
import {parseExactJson} from '../dist/package-io/src/index.js';
import {historyStorageView} from '../dist/workspace-commands/src/workspace-history.js';
import {diffJson,applyJsonDelta} from './history-json-delta.mjs';

export const SNAPSHOT_INTERVAL=16;
const FORMAT='mailuo-history-journal', VERSION=1;
export const hashBytes=bytes=>createHash('sha256').update(bytes).digest('hex');
const encode=value=>Buffer.from(JSON.stringify(value)+'\n');
const isRecord=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const validDigest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function check(ok){if(!ok)throw Error('history journal checksum or chain mismatch');}

// A snapshot needs the current workspace only once. Walk each stack from
// the top. Store the near side relative to its neighbour (preferences can
// differ), then the far side relative to the near one. This also covers the
// redo branch temporarily held by a grouped edit. Actions are retained as
// issued. Reopening never runs an old command against a newer rule set.
const cachedEntries=new WeakMap();
function transformStack(stack,anchor,past,pack,depth=0){
  check(depth<=100&&Array.isArray(stack));
  const result=new Array(stack.length);
  const near=past?'after':'before',far=past?'before':'after';
  const transform=pack?diffJson:applyJsonDelta;
  for(let i=stack.length-1;i>=0;i--){
    const entry=stack[i];
    check(isRecord(entry));
    const cached=pack&&cachedEntries.get(entry);
    if(cached&&cached.past===past&&cached.anchor.deref()===anchor){
      result[i]=cached.value;anchor=entry[far];continue;
    }
    const converted={...entry};
    converted[near]=transform(anchor,entry[near]);
    converted[far]=transform(pack?entry[near]:converted[near],entry[far]);
    const expanded=pack?entry:converted;
    check(isRecord(expanded.before)&&isRecord(expanded.after));
    if(entry.displacedFuture!==undefined)
      converted.displacedFuture=transformStack(entry.displacedFuture,expanded.before,false,pack,depth+1);
    if(pack)cachedEntries.set(entry,{past,anchor:new WeakRef(anchor),value:converted});
    result[i]=converted;
    anchor=expanded[far];
  }
  return result;
}

function transformEnvelope(envelope,pack){
  const state=envelope?.state;
  check(isRecord(state)&&isRecord(state.workspace)&&envelope.version===2);
  return {...envelope,state:{...state,
    past:transformStack(state.past,state.workspace,true,pack),
    future:transformStack(state.future,state.workspace,false,pack)}};
}

// Called only on a verified record. The optional handle is held by the
// bounded tip cache; the engine itself has a weak reference to it.
export function packRecord(record){
  const view=historyStorageView(record.serialized);
  const envelope=view?.envelope??JSON.parse(record.serialized);
  if(envelope.version!==2||(!view?.envelope&&JSON.stringify(envelope)!==record.serialized))return {};
  return {capture:view?.capture,image:{...record,serialized:transformEnvelope(envelope,true)}};
}

function unpack(image){
  check(isRecord(image));
  return {...image,serialized:JSON.stringify(transformEnvelope(image.serialized,false))};
}

function file(body){
  return encode({...body,checksum:hashBytes(JSON.stringify(body))});
}
function parse(bytes){
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
  catch{throw Error('history store is not valid UTF-8');}
  return parseExactJson(text,'node history generation');
}

// File number, not document revision, defines the snapshot period. A named
// checkpoint or a migration is already a self-contained v2 anchor.
export function writeFrame(record,previous,inspection){
  const {sequence}=record;
  const packed=inspection?packRecord(record):{};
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
    for(const item of cached.chain.slice(0,-1))
      check(hashBytes(await read(item.sequence))===item.digest);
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
