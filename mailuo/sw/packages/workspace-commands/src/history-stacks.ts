import {applyJsonDelta,diffJson} from './history-json-delta.js';

// Ordered reversible changes, independent of the current command registry.
// Both sides are needed: a preference can differ from the adjacent version.
// The two stacks have opposite directions. A grouped edit may temporarily
// retain the redo branch that cancellation will restore.
type JsonRecord=Record<string,unknown>;
const record=(value:unknown):value is JsonRecord=>!!value&&typeof value==='object'&&!Array.isArray(value);
function check(ok:unknown):asserts ok{if(!ok)throw Error('invalid compact history stack');}
type EncodedEntries=WeakMap<object,{past:boolean;anchor:WeakRef<object>|undefined;value:JsonRecord}>;

// Share only private data from exact JSON or validated batches. Key order matters for
// the exact bytes used by CAS, including for extensions and nested arrays.
export function shareJson(base:unknown,next:unknown):unknown{
  if(Object.is(base,next))return base;
  if(Array.isArray(base)&&Array.isArray(next)){
    let identical=base.length===next.length;
    const result=next.map((item,index)=>{
      const shared=shareJson(base[index],item);
      if(!Object.is(shared,base[index]))identical=false;
      return shared;
    });
    return identical?base:result;
  }
  if(!record(base)||!record(next))return next;
  const keys=Object.keys(base),after=Object.keys(next);
  let identical=keys.length===after.length;
  const result={...next};
  for(let i=0;i<after.length;i++){
    const key=after[i];
    if(Object.hasOwn(base,key))result[key]=shareJson(base[key],next[key]);
    if(keys[i]!==key||!Object.is(result[key],base[key]))identical=false;
  }
  return identical?base:result;
}

// Updates often carry the entire row, including long fields and citations.
// A batch may edit a row several times or remove it. Only reuse identical
// subtrees of the final row. Never substitute the whole normalized result.
function rowSharing(workspace:JsonRecord,batch:boolean){
  const indexes=batch?new Map<unknown[],Map<string,JsonRecord>>():undefined;
  return (op:JsonRecord)=>{
    const table=op.type==='record.upsert'?workspace.records:op.type==='source.upsert'?workspace.sources:
      op.type==='relation.upsert'?workspace.relations:op.type==='context.upsert'?workspace.contexts:undefined;
    const key=op.type==='context.upsert'?'document':'value',value=op[key];
    if(!Array.isArray(table)||!record(value)||typeof value.id!=='string')return op;
    let base;
    if(!indexes)base=table.find(row=>record(row)&&row.id===value.id);
    else{
      let index=indexes.get(table);
      if(!index){
        index=new Map();
        for(const row of table)if(record(row)&&typeof row.id==='string')index.set(row.id,row);
        indexes.set(table,index);
      }
      base=index.get(value.id);
    }
    return base?{...op,[key]:shareJson(base,value)}:op;
  };
}

// A view edit may carry the complete display configuration as its value.
// Its exact form can differ from the normalized post-edit view. Save that
// difference too, including the key order and intermediate settings.
export function mapActionValues(action:unknown,workspace:JsonRecord,transform:(base:unknown,value:unknown)=>unknown,shareRows=false):unknown{
  const views=workspace.views;
  if(!record(action)||action.kind!=='edit'||!Array.isArray(action.operations)||!shareRows&&!Array.isArray(views))return action;
  const share=shareRows?rowSharing(workspace,action.operations.length>1):undefined;
  return {...action,operations:action.operations.map((op:unknown)=>{
    if(!record(op))return op;
    if(op.type!=='view.edit')return share?share(op):op;
    if(!Array.isArray(views)||!Array.isArray(op.operations))return op;
    const view=views.find((value:unknown)=>record(value)&&value.id===op.viewId);
    return {...op,operations:op.operations.map((change:unknown)=>{
      if(!record(change)||change.type!=='view.setting'||change.key!=='authoredDisplay'||!Object.hasOwn(change,'value'))return change;
      return {...change,value:transform(view?.authoredDisplay,change.value)};
    })};
  })};
}

function transformStack(stack:unknown,anchor:JsonRecord,past:boolean,pack:boolean,compactActions:boolean,entries?:EncodedEntries,depth=0):JsonRecord[]{
  check(depth<=100&&Array.isArray(stack));
  const result=new Array<JsonRecord>(stack.length);
  const near=past?'after':'before',far=past?'before':'after';
  const transform=pack?diffJson:applyJsonDelta;
  for(let i=stack.length-1;i>=0;i--){
    const entry:unknown=stack[i];
    check(record(entry));
    // The adjacent workspace usually is the entry's own endpoint. The
    // private entry already holds it, so no WeakRef is needed in that case.
    const cached=entries?.get(entry);
    if(cached&&cached.past===past&&(cached.anchor?cached.anchor.deref():entry[near])===anchor){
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
    if(compactActions)converted.action=mapActionValues(entry.action,expanded.after,
      (base,value)=>!pack&&record(value)?value:transform(base,value),!pack);
    if(entry.displacedFuture!==undefined)
      converted.displacedFuture=transformStack(entry.displacedFuture,expanded.before,false,pack,compactActions,entries,depth+1);
    if(record(entry.action)&&entry.action.kind==='copy-selection'){
      const copy=entry.copyHistory;
      check(record(copy));
      const snapshot=(base:unknown,value:unknown)=>!pack&&record(value)?value:transform(base,value);
      converted.copyHistory={...copy,before:snapshot(expanded.before,copy.before),after:snapshot(expanded.after,copy.after)};
    }
    entries?.set(entry,{past,anchor:entry[near]===anchor?undefined:new WeakRef(anchor),value:converted});
    result[i]=converted;
    anchor=past?expanded.before:expanded.after;
  }
  return result;
}

function stacks(state:unknown,pack:boolean,compactActions:boolean,entries?:EncodedEntries):JsonRecord&{past:JsonRecord[];future:JsonRecord[]}{
  check(record(state)&&record(state.workspace));
  return {...state,past:transformStack(state.past,state.workspace,true,pack,compactActions,entries),
    future:transformStack(state.future,state.workspace,false,pack,compactActions,entries)};
}

export function transformHistoryStacks(state:unknown,pack:boolean,compactActions=true):JsonRecord{
  return stacks(state,pack,compactActions);
}

// Each owner must keep both the validated entries and the resulting deltas
// private and immutable. File transforms and caller-owned JSON use no index.
export function createPrivateHistoryPacker(){
  const entries:EncodedEntries=new WeakMap();
  return (state:unknown)=>stacks(state,true,true,entries);
}
