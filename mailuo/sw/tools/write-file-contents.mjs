import {types} from 'node:util';

// A large, already materialized image can be sent to the filesystem in
// one request. Keep an upper bound per request for very large archives.
const minimumBytes=1024*1024,requestLimit=16*1024*1024;

/** Write from the view's first byte at the current file position. The caller
 * owns the data until resolution and handles sync, close and publication. */
export async function writeFileContents(file,contents){
  if(!types.isUint8Array(contents)||contents.byteLength<minimumBytes){
    await file.writeFile(contents,'utf8');
    return;
  }
  const total=contents.byteLength;
  for(let offset=0;offset<total;){
    const count=Math.min(requestLimit,total-offset);
    const {bytesWritten}=await file.write(contents,offset,count);
    if(!Number.isSafeInteger(bytesWritten)||bytesWritten<=0||bytesWritten>count)throw Error('incomplete file write');
    offset+=bytesWritten;
  }
}
