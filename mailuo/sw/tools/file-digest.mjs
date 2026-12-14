import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';

// Large checks need a digest, not a second copy of the serialized file.
// One scratch buffer may survive between reads. Overlapping calls always
// have distinct storage.
const chunkBytes=512*1024;
let spare;
async function fileDigest(path){
  const file=await open(path,'r');
  let buffer;
  try{
    buffer=spare??Buffer.allocUnsafe(chunkBytes);spare=undefined;
    const hash=createHash('sha256');
    for(;;){
      const {bytesRead}=await file.read(buffer,0,buffer.length,null);
      if(!bytesRead)return hash.digest('hex');
      hash.update(buffer.subarray(0,bytesRead));
    }
  }finally{
    spare??=buffer;
    await file.close();
  }
}
// A trusted prior size selects a read strategy only. Always read through EOF,
// even on a short read. Small files still use the caller's whole-file path.
export function largeFileDigest(path,previousBytes){
  if(previousBytes>=2*chunkBytes)return fileDigest(path);
}
