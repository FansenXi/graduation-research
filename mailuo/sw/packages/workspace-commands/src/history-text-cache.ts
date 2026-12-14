/**
 * Keep the immutable pieces shared by consecutive serializations. Reserve
 * space for the previous pass until the new one finishes. An oversized
 * history can miss the cache without evicting all its other entries.
 */
export function historyTextCache<T extends string|Uint8Array=string>(budget:number){
  let previous=new WeakMap<object,T>(),available=budget;
  function encodePass<R>(render:(piece:(key:object,encode:()=>T)=>T)=>R):R{
    const next=new WeakMap<object,T>();
    let free=available,retained=0;
    const result=render((key,encode)=>{
      const existing=next.get(key);
      if(existing!==undefined)return existing;
      const known=previous.get(key);
      const text=known??encode();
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
  return Object.assign(encodePass,{clear(){previous=new WeakMap<object,T>();available=budget;}});
}
