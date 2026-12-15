// Storage format 3. Compress four equal byte ranges independently on the
// native pool. A UTF-8 scalar can straddle two ranges: decode only after
// reassembling the original byte sequence.
import {brotliCompress,brotliDecompressSync,constants,createBrotliCompress} from 'node:zlib';
import {finished} from 'node:stream/promises';
import {addAbortSignal} from 'node:stream';
import {promisify} from 'node:util';

export const BLOCK_VERSION=3;
export const singleBlockLimit=4*1024*1024;
const maxBytes=32*1024*1024,count=4,codec='brotli';
const canPack=size=>Number.isSafeInteger(size)&&size>singleBlockLimit&&size<=maxBytes;
const encodedLength=size=>4*Math.ceil(size/3);
const compress=promisify(brotliCompress);
const options={chunkSize:256*1024,params:{[constants.BROTLI_PARAM_QUALITY]:0}};
let busy=false,waitingBytes=0;
const available=size=>!busy&&canPack(size)&&size<=maxBytes-waitingBytes;

// A lane owns just one input chunk. The write callback releases its bytes
// before the next fill, including on backpressure. Bound the output even if
// a particular range is incompressible.
async function compressRange(blocks,start,length,signal){
  const chunk=Buffer.allocUnsafe(Math.min(length,options.chunkSize));
  const stream=createBrotliCompress(options),output=[];
  const done=finished(stream,{cleanup:true});
  // On abort a codec can close without calling the current write callback.
  // Each lane owns its input until close and never lends that memory out.
  let rejectWrite;
  void done.catch(error=>rejectWrite?.(error));
  if(signal)addAbortSignal(signal,stream);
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
      if(left){
        await new Promise((resolve,reject)=>{
          rejectWrite=reject;
          stream.write(data,error=>error?reject(error):resolve());
        });
        rejectWrite=undefined;
      }else stream.end(data);
    }
    await done;
    return output.length===1?output[0]:Buffer.concat(output,total);
  }finally{
    stream.destroy();
    await done.catch(()=>{});
  }
}

// Uncached text can be the entire image (for example, Base64 data). Feed
// ASCII slices straight into the lane. Bound non-ASCII slices so even a
// byte range starting inside a Unicode scalar needs only a small scratch
// buffer. The four compressors may consume their ranges in any order.
// Most ordered fragments fit in a single 64 Ki code-unit block. Share
// one bounded scratch area across all four lanes for split scalars.
const maxTextUnits=64*1024;
function textBlock(text,length,partial){
  return {length,copy(target,offset,start,end){
    const count=end-start;
    if(length===text.length){
      if(target.write(text.slice(start,end),offset,count,'ascii')!==count)throw Error('incomplete ASCII block');
    }else if(count===length){
      if(target.write(text,offset,count,'utf8')!==count)throw Error('incomplete UTF-8 block');
    }else{
      partial(text,length,target,offset,start,end);
    }
  }};
}
function appendText(blocks,text,partial,bytes=Buffer.byteLength(text)){
  if(text.length<=maxTextUnits||bytes===text.length){
    blocks.push(textBlock(text,bytes,partial));
    return;
  }
  for(let start=0;start<text.length;){
    let end=Math.min(start+maxTextUnits,text.length);
    if(end<text.length&&(text.charCodeAt(end-1)&0xfc00)===0xd800)end--;
    const chunk=text.slice(start,end);
    blocks.push(textBlock(chunk,Buffer.byteLength(chunk),partial));
    start=end;
  }
}

export function snapshotBlocks(length,before,parts,after){
  if(!parts||!available(length))return;
  const blocks=[before];
  // A slice through a multi-byte character cannot use String.slice on
  // byte offsets. All fills are synchronous; the asynchronous streams own
  // their own chunks and never receive this scratch allocation.
  let scratch;
  function partial(text,length,target,offset,start,end){
    scratch??=Buffer.allocUnsafe(maxTextUnits*3);
    if(scratch.write(text,0,length,'utf8')!==length||
       scratch.copy(target,offset,start,end)!==end-start)throw Error('incomplete UTF-8 range');
  }
  for(const part of parts){
    if(typeof part==='string')appendText(blocks,part,partial);
    else if(typeof part.copy==='function')blocks.push(part);
    else appendText(blocks,part.text,partial,part.length);
  }
  blocks.push(after);
  if(blocks.reduce((n,block)=>n+block.length,0)!==length)throw Error('incomplete history wire image');
  return {length,blocks};
}

// Only one group can own native compression buffers at a time. Another
// store can proceed with the plain image. Even a failed group must
// drain all its readers before the original allocation can be reused.
// A local edit can supply the header after validation. The Brotli inputs
// contain only the image. No output allocation is taken from a previous
// generation until that validation succeeds.
export async function packSnapshotBlocks(common,frame,image,trailerLength,allocate,signal){
  const rawLength=image.length;
  if(!available(rawLength)||signal?.aborted)return;
  busy=true;
  let waiting=false;
  try{
    const size=Math.ceil(rawLength/count);
    const results=await Promise.allSettled(Array.from({length:count},async(_,i)=>{
      if(image.blocks)return compressRange(image.blocks,i*size,Math.min(size,rawLength-i*size),signal);
      const input=image.subarray(i*size,(i+1)*size);
      return compress(input,{...options,maxOutputLength:input.length+1024});
    }));
    if(signal?.aborted||results.some(r=>r.status==='rejected'))return;
    // One completed group can wait for its proof without occupying the
    // compression lanes. Reserve actual backing stores, including slack.
    // A second group keeps the lanes until it finishes or aborts.
    if(typeof common==='function'&&!waitingBytes){
      waitingBytes=results.reduce((n,r)=>n+r.value.buffer.byteLength,0);
      waiting=true;
      busy=false;
    }
    const fields=typeof common==='function'?await common():common;
    if(!fields)return;
    const header=JSON.stringify({...fields,version:BLOCK_VERSION,kind:'snapshot',codec,rawLength}).slice(0,-1)+',"data":["';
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
  }finally{
    if(waiting)waitingBytes=0;
    else busy=false;
  }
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
