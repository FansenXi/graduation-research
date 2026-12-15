// One active document per Node store process. When the verified graph is
// small enough, lend space to the three byte caches *before* keeping a
// second set of optional UTF-16 blocks. Never evict the graph to do so.
const mib=1024*1024;
export const historyGraphLimit=64*mib;
export const normalHistorySpace=Object.freeze({canonical:10*mib,ordered:8*mib,anchor:12*mib});
export const largeHistorySpace=Object.freeze({canonical:14*mib,ordered:12*mib,anchor:16*mib});
const size=(space:typeof normalHistorySpace)=>space.canonical+space.ordered+space.anchor;
export const historyCacheReserve=size(largeHistorySpace)-size(normalHistorySpace);

export function canExpandHistoryCache(available:number,wireSize:number){
  return available>=historyCacheReserve&&wireSize>normalHistorySpace.ordered;
}
