// A private publication may reuse the SHA-256 state through complete groups
// of unchanged past entries. Compare the preceding bytes (including any
// active group or redo stack) exactly. Never own a group's backing buffer.
type Part=Uint8Array|number;
export interface HistoryPrefix {start:number;end:number;headBytes:number;}
type Saved<Hash>={head:Uint8Array;parts:(WeakRef<Uint8Array>|number)[];hash:Hash};
const maxHead=4096,maxItems=512;
export const historyPrefixBudget=96*1024;

function sameHead(a:Uint8Array,b:Uint8Array){
  if(a.length!==b.length)return false;
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
  return true;
}

function sameGroups(saved:Saved<unknown>['parts'],parts:readonly Part[],start:number){
  for(let i=0;i<saved.length;i++){
    const prior=saved[i]!;
    if((typeof prior==='number'?prior:prior.deref())!==parts[start+i])return false;
  }
  return true;
}

// All group buffers supplied to an index must belong exclusively to one
// immutable canonical encoder. The public byte hashing path has no index.
export function createHistoryPrefixIndex<Hash>(){
  // A single undo followed by redo can alternate two different headers.
  const recent:Saved<Hash>[]=[];
  return (parts:readonly Part[],{start,end,headBytes}:HistoryPrefix)=>{
    const count=end-start;
    if(!count||count>maxItems||headBytes>maxHead)return;
    const head=new Uint8Array(headBytes);
    let offset=0;
    for(let i=0;i<start;i++){
      const part=parts[i]!;
      if(typeof part==='number')head[offset++]=part;
      else{head.set(part,offset);offset+=part.length;}
    }
    if(offset!==headBytes)throw Error('incomplete canonical history prefix');
    const index=recent.findIndex(saved=>saved.parts.length<=count&&sameHead(head,saved.head)&&sameGroups(saved.parts,parts,start));
    const match=index<0?undefined:recent.splice(index,1)[0];
    const resume=match?start+match.parts.length:0;
    if(match&&resume===end)recent.unshift(match);
    return {
      resume,hash:match?.hash,saveAt:resume===end?-1:end,
      save(hash:Hash){
        const refs=parts.slice(start,end).map(part=>typeof part==='number'?part:new WeakRef(part));
        recent.unshift({head,parts:refs,hash});
        if(recent.length>2)recent.pop();
      },
    };
  };
}
