import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';

// Large checks need a digest, not a second copy of the serialized file.
// One scratch buffer may survive between reads. Overlapping calls always
// have distinct storage.
const chunkBytes=512*1024;
let spare;
async function scanFile(path,expected){
  const file=await open(path,'r');
  let buffer;
  try{
    buffer=spare??Buffer.allocUnsafe(chunkBytes);spare=undefined;
    const hash=expected===undefined?createHash('sha256'):undefined;
    let offset=0,matches=true;
    for(;;){
      const {bytesRead}=await file.read(buffer,0,buffer.length,null);
      if(!bytesRead)return hash?hash.digest('hex'):matches&&offset===expected.length;
      if(hash)hash.update(buffer.subarray(0,bytesRead));
      else{
        const end=offset+bytesRead;
        matches=matches&&end<=expected.length&&buffer.compare(expected,offset,end,0,bytesRead)===0;
        offset=end;
      }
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
