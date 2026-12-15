import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';

// Large checks need a digest, not a second copy of the serialized file.
// One scratch buffer may survive between reads. Overlapping calls always
// have distinct storage.
const chunkBytes=512*1024;
let spare;
// SHA-256 can take longer than filling the next half of the scratch
// buffer. Keep one read outstanding on this descriptor, in file order.
async function digestFile(file,buffer){
  const hash=createHash('sha256'),size=buffer.length/2;
  let here=buffer.subarray(0,size),next=buffer.subarray(size);
  let {bytesRead}=await file.read(here,0,size,null);
  while(bytesRead){
    const pending=file.read(next,0,size,null);
    // Never return scratch space to the pool while I/O can still write it.
    try{hash.update(bytesRead===size?here:here.subarray(0,bytesRead));}
    finally{({bytesRead}=await pending);}
    const prior=here;here=next;next=prior;
  }
  return hash.digest('hex');
}
async function scanFile(path,expected){
  const file=await open(path,'r');
  let buffer;
  try{
    buffer=spare??Buffer.allocUnsafe(chunkBytes);spare=undefined;
    if(expected===undefined)return await digestFile(file,buffer);
    let offset=0,matches=true;
    for(;;){
      const {bytesRead}=await file.read(buffer,0,buffer.length,null);
      if(!bytesRead)return matches&&offset===expected.length;
      const end=offset+bytesRead;
      matches=matches&&end<=expected.length&&buffer.compare(expected,offset,end,0,bytesRead)===0;
      offset=end;
    }
  }finally{
    spare??=buffer;
    await file.close();
  }
}
// A trusted prior size selects a read strategy only. Always read through EOF,
// even on a short read. Small files still use the caller's whole-file path.
export function largeFileDigest(path,previousBytes){
  if(previousBytes>=2*chunkBytes)return scanFile(path);
}

// The caller owns a private, previously verified buffer until resolution.
// A mismatch still drains the read through EOF (and propagates I/O errors).
export function matchesFileBytes(path,expected){
  return scanFile(path,expected);
}
