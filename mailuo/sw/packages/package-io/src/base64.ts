// Modern browsers can convert typed arrays directly. The fallback also
// works on runtimes without the typed-array base64 proposal.
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const codes=new TextEncoder().encode(alphabet);
const ascii=new TextDecoder();
const block=64*1024; // Full quartets, corresponding to 48 KiB of binary data.

export function decodeBase64(raw:unknown,invalid:string,nonCanonical=invalid):Uint8Array<ArrayBuffer>{
  if(typeof raw!=='string'||raw.length%4||/[^A-Za-z0-9+/=]/.test(raw))throw Error(invalid);
  const padding=raw.endsWith('==')?2:raw.endsWith('=')?1:0;
  if(raw.indexOf('=')!==(padding?raw.length-padding:-1))throw Error(invalid);
  // atob accepts unused nonzero low bits. Check them directly instead
  // of re-encoding the entire resource to establish canonical spelling.
  if(padding){
    const last=alphabet.indexOf(raw[raw.length-padding-1]);
    if(last&(padding===2?15:3))throw Error(nonCanonical);
  }
  const codec=Uint8Array as typeof Uint8Array&{fromBase64?:(text:string)=>Uint8Array<ArrayBuffer>};
  if(codec.fromBase64)return codec.fromBase64(raw);
  const bytes=new Uint8Array(raw.length/4*3-padding);
  for(let start=0,offset=0;start<raw.length;start+=block){
    const binary=atob(raw.slice(start,start+block));
    for(let i=0;i<binary.length;i++)bytes[offset++]=binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeBase64(bytes:Uint8Array):string{
  const codec=Uint8Array.prototype as Uint8Array&{toBase64?:()=>string};
  if(codec.toBase64)return codec.toBase64.call(bytes);
  const output=new Uint8Array(Math.min(Math.ceil(bytes.length/3)*4,block));
  const parts:string[]=[];
  for(let i=0;i<bytes.length;){
    let j=0;
    for(;i+2<bytes.length&&j<block;i+=3){
      const word=bytes[i]<<16|bytes[i+1]<<8|bytes[i+2];
      output[j++]=codes[word>>>18];
      output[j++]=codes[word>>>12&63];
      output[j++]=codes[word>>>6&63];
      output[j++]=codes[word&63];
    }
    if(i<bytes.length&&j<block){
      const word=bytes[i]<<16|(bytes[i+1]??0)<<8;
      output[j++]=codes[word>>>18];
      output[j++]=codes[word>>>12&63];
      output[j++]=i+1<bytes.length?codes[word>>>6&63]:61; // '='
      output[j++]=61;
      i=bytes.length;
    }
    parts.push(ascii.decode(output.subarray(0,j)));
  }
  return parts.join('');
}
