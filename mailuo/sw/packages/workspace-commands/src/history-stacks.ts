import {applyJsonDelta,diffJson} from './history-json-delta.js';

// Ordered reversible changes, independent of the current command registry.
// Both sides are needed: a preference can differ from the adjacent version.
// The two stacks have opposite directions. A grouped edit may temporarily
// retain the redo branch that cancellation will restore.
type JsonRecord=Record<string,unknown>;
const record=(value:unknown):value is JsonRecord=>!!value&&typeof value==='object'&&!Array.isArray(value);
function check(ok:unknown):asserts ok{if(!ok)throw Error('invalid compact history stack');}
const encodedEntries=new WeakMap<object,{past:boolean;compactActions:boolean;anchor:WeakRef<object>;value:JsonRecord}>();

// A view edit may carry the complete display configuration as its value.
// Its exact form can differ from the normalized post-edit view. Save that
// difference too, including the key order and intermediate settings.
export function mapDisplayValues(action:unknown,workspace:JsonRecord,transform:(base:unknown,value:unknown)=>unknown):unknown{
  const views=workspace.views;
  if(!record(action)||action.kind!=='edit'||!Array.isArray(action.operations)||!Array.isArray(views))return action;
  return {...action,operations:action.operations.map((op:unknown)=>{
    if(!record(op)||op.type!=='view.edit'||!Array.isArray(op.operations))return op;
    const view=views.find((value:unknown)=>record(value)&&value.id===op.viewId);
    return {...op,operations:op.operations.map((change:unknown)=>{
      if(!record(change)||change.type!=='view.setting'||change.key!=='authoredDisplay'||!Object.hasOwn(change,'value'))return change;
      return {...change,value:transform(view?.authoredDisplay,change.value)};
    })};
  })};
}

function transformStack(stack:unknown,anchor:JsonRecord,past:boolean,pack:boolean,compactActions:boolean,depth=0):JsonRecord[]{
  check(depth<=100&&Array.isArray(stack));
  const result=new Array<JsonRecord>(stack.length);
  const near=past?'after':'before',far=past?'before':'after';
  const transform=pack?diffJson:applyJsonDelta;
  for(let i=stack.length-1;i>=0;i--){
    const entry:unknown=stack[i];
    check(record(entry));
    const cached=pack&&encodedEntries.get(entry);
    if(cached&&cached.past===past&&cached.compactActions===compactActions&&cached.anchor.deref()===anchor){
      const next=entry[far];check(record(next));
      result[i]=cached.value;anchor=next;continue;
    }
    const converted={...entry};
    converted[near]=transform(anchor,entry[near]);
    converted[far]=transform(pack?entry[near]:converted[near],entry[far]);
    const expanded=pack?entry:converted;
    check(record(expanded.before)&&record(expanded.after));
    // Earlier snapshots carry complete display objects. Only the compact
    // session codec encodes action values, leaving v2 journal anchors stable.
    if(compactActions)converted.action=mapDisplayValues(entry.action,expanded.after,
      (base,value)=>!pack&&record(value)?value:transform(base,value));
    if(entry.displacedFuture!==undefined)
      converted.displacedFuture=transformStack(entry.displacedFuture,expanded.before,false,pack,compactActions,depth+1);
    if(record(entry.action)&&entry.action.kind==='copy-selection'){
      const copy=entry.copyHistory;
      check(record(copy));
      const snapshot=(base:unknown,value:unknown)=>!pack&&record(value)?value:transform(base,value);
      converted.copyHistory={...copy,before:snapshot(expanded.before,copy.before),after:snapshot(expanded.after,copy.after)};
    }
    if(pack)encodedEntries.set(entry,{past,compactActions,anchor:new WeakRef(anchor),value:converted});
    result[i]=converted;
    anchor=past?expanded.before:expanded.after;
  }
  return result;
}

export function transformHistoryStacks(state:unknown,pack:boolean,compactActions=true):JsonRecord{
  check(record(state)&&record(state.workspace));
  return {...state,past:transformStack(state.past,state.workspace,true,pack,compactActions),
    future:transformStack(state.future,state.workspace,false,pack,compactActions)};
}
