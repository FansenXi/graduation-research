type HistoryRoots={
  workspace:object;
  receipts:readonly unknown[];
  past:readonly {before:object;after:object}[];
  future:readonly {before:object;after:object}[];
};
interface HistoryFootprintOptions {
  exclusiveRootArrays?:boolean;
  extraRoots?:(state:HistoryRoots)=>readonly unknown[]|undefined;
}

/** An upper bound for a private, immutable JSON history graph. Count each
 * object once, and charge arrays for *all* their reference slots.
 *
 * A publication starts with its predecessor's entire charge. Only identical
 * subtrees can then be skipped. Deleted subtrees are not deducted:
 * another path may still retain it. If the bound stops fitting, measure the
 * actual graph afresh before making the admission decision.
 */
export function createHistoryFootprint({exclusiveRootArrays=false,extraRoots}:HistoryFootprintOptions={}){
  const arrayCharge=(array:readonly unknown[])=>64+8*array.length;
  const sizes=new WeakMap<HistoryRoots,number>();
  function measure(state:HistoryRoots,limit:number,base?:HistoryRoots,used=0){
    const seen=new WeakSet<object>();
    if(base){
      // The private store can prove ownership of the three containers.
      // Release only their own slots, never the entries. For general graphs
      // even a replaced array may still be reachable via another property.
      if(exclusiveRootArrays)for(const key of ['past','future','receipts'] as const){
        if(state[key]!==base[key])used-=arrayCharge(base[key]);
      }
      // The tail moves between stacks during undo/redo. These snapshots are
      // already accounted for even though their path through the graph changes.
      seen.add(base.workspace);
      for(const stack of [base.past,base.future]){
        const last=stack.at(-1);
        if(last){seen.add(last.before);seen.add(last.after);}
      }
    }
    function visit(value:unknown,previous?:unknown):void{
      if(typeof value==='string'){used+=16+2*value.length;return;}
      if(!value||typeof value!=='object'||value===previous||seen.has(value))return;
      seen.add(value);
      if(Array.isArray(value)){
        used+=arrayCharge(value);
        const old=Array.isArray(previous)?previous:undefined;
        for(let i=0;i<value.length&&used<=limit;i++)visit(value[i],old?.[i]);
      }else{
        used+=64;
        const old=previous&&typeof previous==='object'?previous as Record<string,unknown>:undefined;
        for(const key of Object.keys(value)){
          if(used>limit)break;
          used+=32+2*key.length;
          visit((value as Record<string,unknown>)[key],old&&Object.hasOwn(old,key)?old[key]:undefined);
        }
      }
    }
    visit(state,base);
    // Deferred history can still hold complete checkpoint entries outside
    // the live stacks. Include those roots with the same object accounting.
    if(extraRoots&&used<=limit)visit(extraRoots(state),base&&extraRoots(base));
    return used;
  }
  function fits(state:HistoryRoots,limit:number,base?:HistoryRoots):boolean{
    const prior=base&&sizes.get(base);
    const bound=sizes.get(state)??(prior!==undefined&&prior<limit?measure(state,limit,base,prior):Infinity);
    const bytes=bound<=limit?bound:measure(state,limit);
    if(!(bytes<=limit))return false;
    sizes.set(state,bytes);
    return true;
  }
  // Optional accelerators may use the space left by this conservative
  // estimate. Do not repeat the full traversal to admit a second copy.
  return Object.assign(fits,{remaining(state:HistoryRoots,limit:number){return limit-(sizes.get(state)??Infinity);}});
}
