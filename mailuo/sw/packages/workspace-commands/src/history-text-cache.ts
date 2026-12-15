/**
 * Keep the immutable pieces shared by consecutive serializations. Reserve
 * space for the previous pass until the new one finishes. An oversized
 * history can miss the cache without evicting all its other entries.
 */
export function historyTextCache<T extends string|Uint8Array=string>(budget:number){
  let previous=new WeakMap<object,T>(),available=budget;
  function encodePass<R>(render:(piece:(key:object,encode:(key:object)=>T)=>T)=>R):R{
    const next=new WeakMap<object,T>();
    let free=available,retained=0;
    const result=render((key,encode)=>{
      const existing=next.get(key);
      if(existing!==undefined)return existing;
      const known=previous.get(key);
      const text=known??encode(key);
      // Account for the view and backing buffer as well as the UTF-8 bytes.
      const bytes=typeof text==='string'?2*text.length+64:text.buffer.byteLength+192;
      if(known===undefined){
        if(bytes>free)return text;
        free-=bytes;
      }
      retained+=bytes;
      next.set(key,text);
      return text;
    });
    previous=next;
    available=budget-retained;
    return result;
  }
  // A reopened document has a different set of private object identities.
  // Release the old weak entries before budgeting its initial encoding.
  function clear(){previous=new WeakMap<object,T>();available=budget;}
  function resize(next:number){
    if(next===budget)return;
    const used=budget-available;
    budget=next;
    if(used>next)clear();
    else available=next-used;
  }
  return Object.assign(encodePass,{clear,resize});
}

// Completed groups share separators and one backing buffer. Keep just
// the previous index for each fixed stack. It must not own any row, or
// leave the bytes reachable after the corresponding array is collected.
// Cover long stacks without allocating a larger identity table or a
// canonical hash checkpoint for every receipt. A power-of-two group of
// 128 covers 32,768 rows within the same index. Rows beyond the index
// and the last incomplete group still use individual byte views.
export const rowsPerGroup=128;
// At most three stacks, two passes and 256 identities per stack.
// Allow 64 bytes per identity and reserve the remainder for the tables.
const maxGroups=256;
export const groupIndexBudget=128*1024;
type Rows=readonly unknown[];
export function createHistoryGroupIndex(){
  let prior:WeakRef<Rows>|undefined,identities=new WeakMap<Rows,object[]>();
  return (rows:Rows):object[]=>{
    const old=prior?.deref(),keys=old&&identities.get(old);
    const count=Math.min(maxGroups,Math.floor(rows.length/rowsPerGroup));
    const result=new Array<object>(count);
    for(let i=0;i<count;i++){
      let token=keys?.[i];
      if(old&&token){
        const end=(i+1)*rowsPerGroup;
        for(let j=i*rowsPerGroup;j<end;j++){
          if(old[j]!==rows[j]){token=undefined;break;}
        }
      }
      result[i]=token??{};
    }
    prior=new WeakRef(rows);
    identities=new WeakMap([[rows,result]]);
    return result;
  };
}
