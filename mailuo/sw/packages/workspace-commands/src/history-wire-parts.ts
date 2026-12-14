// Ordered JSON and the canonical payload checksum are different byte streams.
// The ordered stream can reuse complete string blocks. Only the two edges
// of a span need copying, so a small slice never owns a previous envelope.
const blockSize=16*1024;
// Bound the block index alongside the separate text length limit.
export const maxWireParts=512;

export function createWireParts(source:string,previous:readonly string[]|undefined){
  const parts:string[]=[],pending:string[]=[];
  let size=0,index=0,offset=0;
  function flush(){
    if(!size)return;
    // A single slice may keep the entire old string alive. Join two
    // nonempty pieces to materialize that edge independently.
    if(pending.length===1&&size>1){
      const value=pending[0]!;
      pending[0]=value.slice(0,1);pending.push(value.slice(1));
    }
    parts.push(pending.join(''));
    pending.length=0;size=0;
  }
  function append(text:string,edge=false){
    if(!text)return;
    // A newly serialized large row already owns its storage.
    if(!edge&&text.length>=blockSize){flush();parts.push(text);return;}
    pending.push(text);size+=text.length;
    if(size>=blockSize)flush();
  }
  function span(start:number,end:number){
    if(!previous){
      // A verified cold predecessor has only a flat string. Do not split
      // the two code units of a Unicode scalar between UTF-8 updates.
      while(start<end){
        let next=Math.min(start+blockSize,end);
        if(next<end&&(source.charCodeAt(next-1)&0xfc00)===0xd800)next++;
        append(source.slice(start,next),true);start=next;
      }
      return;
    }
    if(start<offset){index=0;offset=0;}
    while(offset<end){
      const part=previous[index]!,next=offset+part.length;
      if(start<=offset&&next<=end)append(part);
      else if(start<next)append(part.slice(Math.max(0,start-offset),end-offset),true);
      if(next>end)return;
      index++;offset=next;
    }
  }
  function finish(limit:number){
    flush();
    const length=parts.reduce((sum,part)=>sum+part.length,0);
    if(length<blockSize||length>limit||parts.length>maxWireParts)return {text:parts.join('')};
    let text='';
    for(let i=0;i<parts.length;i++)text+=parts[i]!;
    return {text,parts:Object.freeze(parts)};
  }
  return {append,span,finish};
}
