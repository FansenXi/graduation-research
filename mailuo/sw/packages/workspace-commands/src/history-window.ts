import {transformHistoryStacks} from './history-stacks.js';

// Keep a live undo tail. Older rows already belong to the verified, frozen
// journal image. The window owns only an array of references to those rows.
// The *first* live entry supplies their exact decoding anchor, including
// preferences that may differ from the current workspace.
type JsonRecord=Record<string,unknown>;
type LiveEntry={before:JsonRecord};
type Check<Entry>={index:number;entry:Entry};
type Prefix<Entry>={rows:JsonRecord[];anchor:JsonRecord;checks:Check<Entry>[]};
const page=64;

export function createHistoryWindow<Entry extends LiveEntry>(verified:WeakSet<Entry>){
  const prefixes=new WeakMap<Entry[],Prefix<Entry>>();
  function prefix(tail:Entry[]){
    const prior=prefixes.get(tail);
    if(prior&&prior.anchor!==tail[0]?.before)throw Error('history window anchor changed');
    return prior;
  }
  function attach(tail:Entry[],rows:JsonRecord[],checks:Check<Entry>[]){
    if(rows.length)prefixes.set(tail,{rows,anchor:tail[0]!.before,checks});
    return tail;
  }
  function trim(tail:Entry[],packed:JsonRecord[]){
    const prior=prefix(tail),offset=prior?.rows.length??0;
    if(packed.length!==offset+tail.length)throw Error('history window length changed');
    if(tail.length<2*page)return tail;
    // A checkpoint (even in a displaced redo branch) needs its complete
    // entry on every verification. Keep just these exceptions, in order.
    const end=tail.length-page,checks=prior?.checks.slice()??[];
    for(let i=0;i<end;i++){
      const entry=tail[i]!;
      if(!verified.has(entry))checks.push({index:offset+i,entry});
    }
    return attach(tail.slice(end),packed.slice(0,offset+end),checks);
  }
  function restore(tail:Entry[],prior:Prefix<Entry>,start:number){
    const data={workspace:prior.anchor,past:prior.rows.slice(start),future:[]};
    const decoded=transformHistoryStacks(data,false).past as Entry[];
    // These rows came only from the private reversible encoder after full
    // validation. Public imports always replay their actions independently.
    let check=prior.checks.length-1;
    for(let i=decoded.length-1;i>=0;i--){
      const original=prior.checks[check];
      if(original?.index===i+start){decoded[i]=original.entry;check--;}
      else verified.add(decoded[i]!);
    }
    return decoded.concat(tail);
  }
  function fork(tail:Entry[],pop:boolean){
    const prior=prefix(tail);
    if(!prior)return tail.slice();
    // Refill before popping the last live entry, so the anchor is never
    // lost across undo or cancellation of a focused edit.
    if(pop&&tail.length===1){
      const start=Math.max(0,prior.rows.length-page);
      return attach(restore(tail,prior,start),prior.rows.slice(0,start),prior.checks.filter(item=>item.index<start));
    }
    const next=tail.slice();
    prefixes.set(next,prior);
    return next;
  }
  return {
    trim,fork,
    checks(tail:Entry[]){return prefix(tail)?.checks;},
    storage(tail:Entry[]){
      const prior=prefix(tail);
      return prior?256+8*prior.rows.length:0;
    },
    expand(tail:Entry[]){
      const prior=prefix(tail);
      return prior?restore(tail,prior,0):tail;
    },
    pack(tail:Entry[],packed:JsonRecord[]){
      const prior=prefix(tail);
      return prior?prior.rows.concat(packed):packed;
    },
    samePrefix(a:Entry[],b:Entry[]){
      const left=prefix(a),right=prefix(b);
      if(left===right)return true;
      // Separate replays at a page boundary produce distinct arrays but
      // must retain exactly the same immutable rows in the same order.
      return !!left&&!!right&&left.rows.length===right.rows.length&&left.rows.every((row,i)=>row===right.rows[i])&&
        left.checks.length===right.checks.length&&left.checks.every((item,i)=>item===right.checks[i]);
    },
  };
}
