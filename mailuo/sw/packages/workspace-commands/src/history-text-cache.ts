/**
 * Keep the immutable pieces shared by consecutive serializations. Reserve
 * space for the previous pass until the new one finishes. An oversized
 * history can miss the cache without evicting all its other entries.
 */
export function historyTextCache(budget:number){
  let previous=new WeakMap<object,string>(),available=budget;
  return function encodePass(render:(piece:(key:object,encode:()=>string)=>string)=>string):string{
    const next=new WeakMap<object,string>();
    let free=available,retained=0;
    const result=render((key,encode)=>{
      const existing=next.get(key);
      if(existing!==undefined)return existing;
      const known=previous.get(key);
      const text=known??encode(),bytes=2*text.length+64;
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
  };
}
