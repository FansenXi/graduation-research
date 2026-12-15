// One active document per Node store process. When the verified graph is
// small enough, lend space to the three byte caches *before* keeping a
// second set of optional UTF-16 blocks. Never evict the graph to do so.
const mib=1024*1024;
export const historyGraphLimit=64*mib;
export const normalHistorySpace=Object.freeze({canonical:10*mib,ordered:8*mib,anchor:12*mib});
export const largeHistorySpace=Object.freeze({canonical:14*mib,ordered:12*mib,anchor:16*mib});
export type HistorySpace=typeof normalHistorySpace;
const size=(space:HistorySpace)=>space.canonical+space.ordered+space.anchor;
export const historyCacheReserve=size(largeHistorySpace)-size(normalHistorySpace);

export function canExpandHistoryCache(available:number,wireSize:number){
  return available>=historyCacheReserve&&wireSize>normalHistorySpace.ordered;
}

// Each new edit needs the canonical fragments, while only one in sixteen
// ordinary generations writes an anchor. Once a whole image no longer fits
// the anchor cache, keep its compressed form and give the difference to
// the encoders. Reserve one MiB for fragment indexes and short-lived tails.
export function planHistorySpace(available:number,wireSize:number):HistorySpace{
  if(wireSize<=largeHistorySpace.canonical-mib)
    return canExpandHistoryCache(available,wireSize)?largeHistorySpace:normalHistorySpace;
  const extra=Math.max(0,Math.min(historyCacheReserve,Math.floor(available/mib)*mib));
  const total=size(normalHistorySpace)+extra;
  const anchor=Math.min(6*mib,Math.max(4*mib,total-34*mib));
  const desired=Math.max(20*mib,Math.ceil(wireSize/mib)*mib+mib);
  const canonical=Math.min(total-anchor-4*mib,desired);
  return Object.freeze({canonical,ordered:total-anchor-canonical,anchor});
}
export function borrowedHistorySpace(space:HistorySpace){
  return size(space)-size(normalHistorySpace);
}
