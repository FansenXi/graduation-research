import {applyJsonDelta,diffJson} from './history-json-delta.js';

// Ordered reversible changes, independent of the current command registry.
// Both sides are needed: a preference can differ from the adjacent version.
// The two stacks have opposite directions. A grouped edit may temporarily
// retain the redo branch that cancellation will restore.
type JsonRecord=Record<string,unknown>;
const record=(value:unknown):value is JsonRecord=>!!value&&typeof value==='object'&&!Array.isArray(value);
function check(ok:unknown):asserts ok{if(!ok)throw Error('invalid compact history stack');}
const encodedEntries=new WeakMap<object,{past:boolean;anchor:WeakRef<object>;value:JsonRecord}>();

function transformStack(stack:unknown,anchor:JsonRecord,past:boolean,pack:boolean,depth=0):JsonRecord[]{
  check(depth<=100&&Array.isArray(stack));
  const result=new Array<JsonRecord>(stack.length);
  const near=past?'after':'before',far=past?'before':'after';
  const transform=pack?diffJson:applyJsonDelta;
  for(let i=stack.length-1;i>=0;i--){
    const entry:unknown=stack[i];
    check(record(entry));
    const cached=pack&&encodedEntries.get(entry);
    if(cached&&cached.past===past&&cached.anchor.deref()===anchor){
      const next=entry[far];check(record(next));
      result[i]=cached.value;anchor=next;continue;
    }
    const converted={...entry};
    converted[near]=transform(anchor,entry[near]);
    converted[far]=transform(pack?entry[near]:converted[near],entry[far]);
    const expanded=pack?entry:converted;
    check(record(expanded.before)&&record(expanded.after));
    if(entry.displacedFuture!==undefined)
      converted.displacedFuture=transformStack(entry.displacedFuture,expanded.before,false,pack,depth+1);
    if(entry.copyHistory!==undefined){
      const copy=entry.copyHistory;
      check(record(copy));
      converted.copyHistory={...copy,before:transform(expanded.before,copy.before),after:transform(expanded.after,copy.after)};
    }
    if(pack)encodedEntries.set(entry,{past,anchor:new WeakRef(anchor),value:converted});
    result[i]=converted;
    anchor=past?expanded.before:expanded.after;
  }
  return result;
}

export function transformHistoryStacks(state:unknown,pack:boolean):JsonRecord{
  check(record(state)&&record(state.workspace));
  return {...state,past:transformStack(state.past,state.workspace,true,pack),
    future:transformStack(state.future,state.workspace,false,pack)};
}
