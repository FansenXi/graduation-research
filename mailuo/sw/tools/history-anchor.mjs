import {matchesFileBytes} from './file-digest.mjs';

const limit=12*1024*1024,quantum=256*1024;
const writable=new WeakSet();
export const anchorCandidate=size=>size>=1024*1024&&size<=limit;

// Only the private store writer allocates reusable storage. A cold file
// read can be used as a comparison image but never as a writable buffer.
export function allocateSnapshot(size,previous){
  if(!anchorCandidate(size))return;
  const capacity=Math.ceil(size/quantum)*quantum;
  const bytes=previous?.take(size,capacity)??Buffer.allocUnsafe(capacity).subarray(0,size);
  writable.add(bytes);
  return bytes;
}

/** One private chain entry owns the exact published image. During a file
 * comparison it remains read-only, including across every awaited read. */
export function verifiedAnchor(item,bytes){
  if(!anchorCandidate(item.size)||bytes?.length!==item.size||bytes.buffer.byteLength>limit)return;
  let readers=0;
  return {
    item,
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
