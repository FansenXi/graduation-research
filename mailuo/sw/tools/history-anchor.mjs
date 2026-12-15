import {matchesFileBytes} from './file-digest.mjs';
import {largeHistorySpace,normalHistorySpace} from '../dist/workspace-commands/src/history-cache-space.js';

const quantum=256*1024;
const writable=new WeakSet();
export const anchorCandidate=(size,limit=normalHistorySpace.anchor)=>size>=1024*1024&&size<=Math.min(limit,largeHistorySpace.anchor);

// Only the private store writer allocates reusable storage. A cold file
// read can be used as a comparison image but never as a writable buffer.
export function allocateSnapshot(size,previous,limit){
  if(!anchorCandidate(size,limit))return;
  const capacity=Math.ceil(size/quantum)*quantum;
  const bytes=previous?.take(size,capacity)??Buffer.allocUnsafe(capacity).subarray(0,size);
  writable.add(bytes);
  return bytes;
}

// A compressed image can occupy just the prefix of its original storage.
// Pass ownership to that exact slice, never to every view of the buffer.
export function snapshotPrefix(bytes,length){
  if(bytes.length===length)return bytes;
  const prefix=bytes.subarray(0,length);
  if(writable.delete(bytes))writable.add(prefix);
  return prefix;
}

/** One private chain entry owns the exact published image. During a file
 * comparison it remains read-only, including across every awaited read. */
export function verifiedAnchor(item,bytes,limit=normalHistorySpace.anchor){
  if(!anchorCandidate(item.size,limit)||bytes?.length!==item.size||bytes.buffer.byteLength>Math.min(limit,largeHistorySpace.anchor))return;
  let readers=0;
  return {
    item,capacity:bytes.buffer.byteLength,
    matches(path){
      if(!bytes)return;
      readers++;
      return matchesFileBytes(path,bytes).finally(()=>{readers--;});
    },
    take(size,capacity){
      if(readers||!bytes||!writable.has(bytes)||bytes.buffer.byteLength!==capacity)return;
      const next=Buffer.from(bytes.buffer,0,size);
      // Retire the old image before any write. Even if publication fails,
      // later checks must read the file and verify its recorded digest.
      writable.delete(bytes);
      bytes=undefined;
      return next;
    },
  };
}
