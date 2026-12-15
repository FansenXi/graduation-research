// Storage format 3. Compress four equal byte ranges independently on the
// native pool. A UTF-8 scalar can straddle two ranges: decode only after
// reassembling the original byte sequence.
import {brotliCompress,brotliDecompressSync,constants,createBrotliCompress} from 'node:zlib';
import {finished} from 'node:stream/promises';
import {promisify} from 'node:util';

export const BLOCK_VERSION=3;
export const singleBlockLimit=4*1024*1024;
const maxBytes=32*1024*1024,count=4,codec='brotli';
const canPack=size=>Number.isSafeInteger(size)&&size>singleBlockLimit&&size<=maxBytes;
const encodedLength=size=>4*Math.ceil(size/3);
const compress=promisify(brotliCompress);
const options={chunkSize:256*1024,params:{[constants.BROTLI_PARAM_QUALITY]:0}};
let busy=false;

// A lane owns just one input chunk. The write callback releases its bytes
// before the next fill, including on backpressure. Bound the output even if
// a particular range is incompressible.
async function compressRange(blocks,start,length){
  const chunk=Buffer.allocUnsafe(Math.min(length,options.chunkSize));
  const stream=createBrotliCompress(options),output=[];
  const done=finished(stream,{cleanup:true});
  void done.catch(()=>{});
  let total=0;
  stream.on('data',data=>{
    total+=data.length;
    if(total>length+1024)stream.destroy(Error('incompressible history block'));
    else output.push(data);
  });
  try{
    let i=0;
    while(start>=blocks[i].length)start-=blocks[i++].length;
    for(let left=length;left;){
      const count=Math.min(left,chunk.length);
      let offset=0;
      while(offset<count){
        const block=blocks[i],n=Math.min(block.length-start,count-offset);
        block.copy(chunk,offset,start,start+n);
        offset+=n;start+=n;
        if(start===block.length){i++;start=0;}
      }
      left-=count;
      const data=chunk.subarray(0,count);
      if(left)await new Promise((resolve,reject)=>stream.write(data,e=>e?reject(e):resolve()));
      else stream.end(data);
    }
    await done;
    return output.length===1?output[0]:Buffer.concat(output,total);
  }finally{
    stream.destroy();
    await done.catch(()=>{});
  }
}

export function snapshotBlocks(length,before,parts,after){
  if(!parts||busy||!canPack(length))return;
  const blocks=[before,...parts.map(part=>typeof part==='string'?Buffer.from(part):part),after];
  if(blocks.reduce((n,block)=>n+block.length,0)!==length)throw Error('incomplete history wire image');
  return {length,blocks};
}

// Only one group can own native compression buffers at a time. Another
// store can proceed with the plain image. Even a failed group must
// drain all its readers before the original allocation can be reused.
export async function packSnapshotBlocks(common,frame,image,trailerLength,allocate){
  const rawLength=image.length;
  if(busy||!canPack(rawLength))return;
  busy=true;
  try{
    const size=Math.ceil(rawLength/count);
    const results=await Promise.allSettled(Array.from({length:count},async(_,i)=>{
      if(image.blocks)return compressRange(image.blocks,i*size,Math.min(size,rawLength-i*size));
      const input=image.subarray(i*size,(i+1)*size);
      return compress(input,{...options,maxOutputLength:input.length+1024});
    }));
    if(results.some(r=>r.status==='rejected'))return;
    const header=JSON.stringify({...common,version:BLOCK_VERSION,kind:'snapshot',codec,rawLength}).slice(0,-1)+',"data":["';
    const dataLength=results.reduce((n,r)=>n+encodedLength(r.value.length),0);
    const length=Buffer.byteLength(header)+dataLength+3*(count-1)+2;
    if(length+trailerLength>=(frame?.length??rawLength))return;

    // An oversized plain image may be too large to retain. When only the
    // compressed image fits, encode straight into the store's smaller
    // allocation. Otherwise reuse the original prefix.
    frame=allocate?.(length+trailerLength)??frame??Buffer.allocUnsafe(length+trailerLength);
    let end=frame.write(header);
    for(let i=0;i<count;i++){
      if(i)end+=frame.write('","',end);
      end+=frame.write(results[i].value.toString('base64'),end,'ascii');
    }
    end+=frame.write('"]',end);
    if(end!==length)throw Error('incomplete history snapshot blocks');
    return {frame,end};
  }finally{busy=false;}
}

function check(valid){if(!valid)throw Error('history journal checksum or chain mismatch');}
export function unpackSnapshotBlocks(frame){
  const {data,rawLength}=frame;
  check(frame.codec===codec&&canPack(rawLength)&&Array.isArray(data)&&data.length===count&&
    !Object.hasOwn(frame,'image')&&!Object.hasOwn(frame,'delta'));
  const size=Math.ceil(rawLength/count);
  let total=0;
  for(let i=0;i<count;i++){
    const value=data[i],expected=Math.min(size,rawLength-i*size);
    check(typeof value==='string'&&value.length>0&&value.length%4===0&&value.length<=encodedLength(expected+1024));
    total+=value.length;
  }
  check(total<rawLength);
  const result=Buffer.allocUnsafe(rawLength);
  for(let i=0;i<count;i++){
    const expected=Math.min(size,rawLength-i*size),bytes=Buffer.from(data[i],'base64');
    check(bytes.length<=expected+1024&&bytes.toString('base64')===data[i]);
    const {buffer,engine}=brotliDecompressSync(bytes,{maxOutputLength:expected,info:true});
    check(engine.bytesWritten===bytes.length&&buffer.length===expected);
    buffer.copy(result,i*size);
  }
  return result;
}
