import {sameValue} from './value-equality.js';

type ObjectValue=Record<string,unknown>;
function objectValue(value:unknown):value is ObjectValue{
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}
function jsonObject(value:object):ObjectValue{
  return JSON.parse(JSON.stringify(value)) as ObjectValue;
}
function entryKey(item:unknown,path:readonly string[]):string|undefined{
  if(!objectValue(item))return;
  if(typeof item.id==='string')return JSON.stringify(['id',item.id]);
  const context=item.context;
  if(objectValue(context)&&typeof context.id==='string'){
    return JSON.stringify(path.at(-1)==='contextVersions'?['context',context.id,context.version]:['context',context.id]);
  }
}
function index(items:readonly unknown[],path:readonly string[]):Map<string,unknown>|undefined{
  const entries=new Map<string,unknown>();
  for(const item of items){
    const key=entryKey(item,path);
    if(key===undefined||entries.has(key))return;
    entries.set(key,item);
  }
  return entries;
}
function conflict(path:readonly string[]):never{
  throw Error(`无法可靠保留 ${path.join('.')||'工作区'} 的原始内容`);
}

function applyDelta(raw:unknown,before:unknown,after:unknown,path:readonly string[]):unknown{
  if(sameValue(before,after))return raw;
  if(raw===undefined||sameValue(raw,before))return after;
  if(objectValue(raw)&&objectValue(before)&&objectValue(after)){
    const destination=new Map(Object.entries(raw));
    for(const key of new Set([...Object.keys(before),...Object.keys(after)])){
      const old=Object.hasOwn(before,key)?before[key]:undefined;
      const next=Object.hasOwn(after,key)?after[key]:undefined;
      if(sameValue(old,next))continue;
      if(!Object.hasOwn(after,key))destination.delete(key);
      else destination.set(key,applyDelta(destination.get(key),old,next,[...path,key]));
    }
    return Object.fromEntries(destination);
  }
  if(Array.isArray(raw)&&Array.isArray(before)&&Array.isArray(after)){
    const originals=index(raw,path),previous=index(before,path),current=index(after,path);
    if(!originals||!previous||!current)return conflict(path);
    if([...originals.keys()].some(key=>!previous.has(key)))return conflict(path);
    return after.map(item=>{
      const key=entryKey(item,path)!;
      return applyDelta(originals.get(key),previous.get(key),item,[...path,key]);
    });
  }
  if(sameValue(raw,after))return raw;
  return conflict(path);
}

/** Apply known editor changes to a validated raw workspace, keeping other JSON fields verbatim in value. */
export function preserveWorkspaceEdits<T extends ObjectValue>(raw:T,before:object,after:object):T{
  const baseline=jsonObject(before),current=jsonObject(after);
  const result={...applyDelta(raw,baseline,current,[]) as ObjectValue};
  if(Array.isArray(current.contextVersions)&&Array.isArray(result.contextVersions)&&
    Array.isArray(baseline.contexts)&&Array.isArray(raw.contexts)){
    const versionPath=['contextVersions'];
    const previous=index(Array.isArray(baseline.contextVersions)?baseline.contextVersions:[],versionPath);
    const originalActive=index(raw.contexts,versionPath),active=index(baseline.contexts,versionPath);
    if(previous&&originalActive&&active)result.contextVersions=result.contextVersions.map(item=>{
      const key=entryKey(item,versionPath);
      if(key===undefined||previous.has(key)||!active.has(key)||!originalActive.has(key))return item;
      return applyDelta(originalActive.get(key),active.get(key),item,[...versionPath,key]);
    });
  }
  return structuredClone(result) as T;
}
