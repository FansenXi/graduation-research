import {decodePackArchiveV2,decodePackArchiveV3,decodeWorkspaceVersioned,encodePackArchiveV2,encodePackArchiveV3,type PortablePack,type PortablePackV2,type PortablePackV3} from '../../../packages/package-io/src/index.js';
import {decodeZip} from '../../../packages/archive-engine/src/index.js';
import {preserveWorkspaceEdits} from '../../../packages/workspace-commands/src/index.js';
import {captureLocalWorkspace,localWorkspaceKey,localWorkspaceMetadataPrefix,LOCAL_SNAPSHOT_PREFIX,
  newWorkspaceEntry,openLocalWorkspaceDb,serializeWorkspace,waitForLocalWorkspaceSaves,
  workspaceFromLocalSession,type SavedWorkspace,type Workspace} from './workspace.js';

/**
 * Browser-only named snapshots use the existing IndexedDB store. The portable
 * session extension is present only on an explicit snapshot export.
 */
const EXTENSION='mailuoLocalSnapshot';
type Encoded = ['u']|['n']|['b',boolean]|['s',string]|['d',number|string]|['h']|
  ['a',Encoded[]]|['o',[string,Encoded][]]|['z',[string,Encoded][]];
interface SnapshotRecord {
  format:'mailuo-local-snapshot';version:1;id:string;slot:string;name:string;createdAt:string;
  workspace:PortablePackV2|PortablePackV3;session:Encoded;sha256:string;
}
export interface LocalSnapshotInfo {id:string;name:string;createdAt:string;}
export interface SnapshotChange {
  resource:string;change:'added'|'removed'|'changed';added?:string[];removed?:string[];updated?:string[];reordered?:boolean;
}
export interface LocalSnapshotPreview {snapshot:LocalSnapshotInfo;changes:SnapshotChange[];token:object;}
export interface LocalSnapshotRestore {workspace:Workspace;slot:string;href:string;name:string;recovery:LocalSnapshotInfo;}

const isObject=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function snapshotName(value:string):string{
  if(typeof value!=='string'||!value.trim()||value.trim().length>120||/[\x00-\x1f\x7f]/.test(value))throw Error('快照名称须为 1–120 个可见字符');
  return value.trim();
}
function checkSlot(slot:string):string{
  if(typeof slot!=='string'||!slot||slot.length>1024||slot.startsWith(LOCAL_SNAPSHOT_PREFIX)||slot.startsWith(localWorkspaceMetadataPrefix))
    throw Error('invalid workspace slot');
  return slot;
}
function snapshotKey(slot:string,id:string):string{
  if(!/^[0-9a-f-]{36}$/i.test(id))throw Error('invalid local snapshot id');
  return LOCAL_SNAPSHOT_PREFIX+encodeURIComponent(checkSlot(slot))+':'+id;
}
function info(record:SnapshotRecord):LocalSnapshotInfo{return {id:record.id,name:record.name,createdAt:record.createdAt};}

// Every value is tagged, so arbitrary user objects cannot collide with a marker.
// Unlike JSON.stringify this preserves undefined, sparse slots and special numbers.
function encode(value:unknown,path='$',seen=new Set<object>()):Encoded{
  if(value===undefined)return ['u'];
  if(value===null)return ['n'];
  if(typeof value==='boolean')return ['b',value];
  if(typeof value==='string')return ['s',value];
  if(typeof value==='number')return ['d',Number.isNaN(value)?'NaN':value===Infinity?'Infinity':value===-Infinity?'-Infinity':Object.is(value,-0)?'-0':value];
  if(typeof value!=='object')throw Error(`unsupported session value at ${path}`);
  if(seen.has(value))throw Error(`cyclic session value at ${path}`);
  const proto=Object.getPrototypeOf(value);
  if(!Array.isArray(value)&&proto!==Object.prototype&&proto!==null)throw Error(`unsupported session object at ${path}`);
  if(Object.getOwnPropertySymbols(value).length)throw Error(`unsupported session symbol at ${path}`);
  seen.add(value);
  let result:Encoded;
  if(Array.isArray(value)){
    for(const key of Object.keys(value))if(!/^(0|[1-9]\d*)$/.test(key)||Number(key)>=value.length)throw Error(`unsupported session array property at ${path}[${JSON.stringify(key)}]`);
    const items:Encoded[]=[];
    for(let i=0;i<value.length;i++)items.push(Object.hasOwn(value,i)?encode(value[i],`${path}[${i}]`,seen):['h']);
    result=['a',items];
  }else{
    const entries=Object.entries(value).map(([key,item]):[string,Encoded]=>[key,encode(item,`${path}[${JSON.stringify(key)}]`,seen)]);
    result=[proto===null?'z':'o',entries];
  }
  seen.delete(value);return result;
}
function decode(value:unknown,path='$'):unknown{
  if(!Array.isArray(value)||typeof value[0]!=='string')throw Error(`invalid snapshot session at ${path}`);
  const [tag,data]=value;
  if((tag==='u'||tag==='n'||tag==='h')&&value.length===1)return tag==='u'?undefined:tag==='n'?null:HOLE;
  if(value.length!==2)throw Error(`invalid snapshot session at ${path}`);
  if(tag==='b'&&typeof data==='boolean'||tag==='s'&&typeof data==='string')return data;
  if(tag==='d'){
    if(typeof data==='number'&&Number.isFinite(data)&&!Object.is(data,-0))return data;
    if(data==='NaN')return NaN;if(data==='Infinity')return Infinity;if(data==='-Infinity')return -Infinity;if(data==='-0')return -0;
  }
  if(tag==='a'&&Array.isArray(data)){
    const result:unknown[]=[];
    for(let i=0;i<data.length;i++){const item=decode(data[i],`${path}[${i}]`);if(item===HOLE)result.length++;else result.push(item);}
    return result;
  }
  if((tag==='o'||tag==='z')&&Array.isArray(data)){
    const result:Record<string,unknown>=tag==='z'?Object.create(null):{};
    const keys=new Set<string>();
    for(const entry of data){
      if(!Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string'||keys.has(entry[0]))throw Error(`invalid snapshot session object at ${path}`);
      keys.add(entry[0]);const item=decode(entry[1],`${path}[${JSON.stringify(entry[0])}]`);
      if(item===HOLE)throw Error(`invalid snapshot session hole at ${path}`);
      Object.defineProperty(result,entry[0],{value:item,enumerable:true,writable:true,configurable:true});
    }
    return result;
  }
  throw Error(`invalid snapshot session at ${path}`);
}
const HOLE=Symbol('array hole');
const equal=(a:unknown,b:unknown)=>JSON.stringify(encode(a))===JSON.stringify(encode(b));

/** Fail instead of letting JSON serialization erase a live resource. */
function requireJson(value:unknown,path:string,seen=new Set<object>()):void{
  if(value===null||typeof value==='string'||typeof value==='boolean')return;
  if(typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0))return;
  if(typeof value!=='object'||seen.has(value))throw Error(`${path} cannot be represented in a portable workspace`);
  const proto=Object.getPrototypeOf(value);
  if(!Array.isArray(value)&&proto!==Object.prototype&&proto!==null)throw Error(`${path} is not a JSON object`);
  if(Object.getOwnPropertySymbols(value).length)throw Error(`${path} contains a symbol`);
  seen.add(value);
  if(Array.isArray(value)){
    for(const key of Object.keys(value))if(!/^(0|[1-9]\d*)$/.test(key)||Number(key)>=value.length)throw Error(`${path} contains an array property`);
    for(let i=0;i<value.length;i++){if(!Object.hasOwn(value,i))throw Error(`${path}[${i}] is missing`);requireJson(value[i],`${path}[${i}]`,seen);}
  }else for(const [key,item] of Object.entries(value))requireJson(item,`${path}[${JSON.stringify(key)}]`,seen);
  seen.delete(value);
}
// Context parsing deliberately materializes optional fields as undefined.
// Their complete JS form stays in the tagged session; the V2 projection omits
// these object properties just as the existing workspace writer does.
function contextProjection(value:unknown,path:string,seen=new Set<object>()):unknown{
  if(value&&typeof value==='object'){
    if(seen.has(value))throw Error(`${path} contains a cycle`);
    seen.add(value);
  }
  if(Array.isArray(value)){
    const output=value.map((item,index)=>contextProjection(item,`${path}[${index}]`,seen));
    seen.delete(value);return output;
  }
  if(value&&typeof value==='object'){
    const proto=Object.getPrototypeOf(value);
    if(proto!==Object.prototype&&proto!==null)throw Error(`${path} is not a JSON object`);
    const output:Record<string,unknown>={};
    for(const [key,item] of Object.entries(value))if(item!==undefined&&
      !(key==='provenance'&&/\["claims"\]\[\d+\]$/.test(path)&&Array.isArray(item)&&item.length===0))
      Object.defineProperty(output,key,{value:contextProjection(item,`${path}[${JSON.stringify(key)}]`,seen),enumerable:true,writable:true,configurable:true});
    seen.delete(value);return output;
  }
  return value;
}
function jsonProjection(value:PortablePack):PortablePack{
  const copy={...value};
  // These optional properties are introduced by serializeWorkspace itself.
  if(copy.organization===undefined)delete copy.organization;
  if(copy.contextVersions===undefined)delete copy.contextVersions;
  if(copy.contexts!==undefined)copy.contexts=contextProjection(copy.contexts,'workspace.contexts') as unknown[];
  if(copy.contextVersions!==undefined)copy.contextVersions=contextProjection(copy.contextVersions,'workspace.contextVersions') as unknown[];
  requireJson(copy,'workspace');return copy;
}
async function portableFromSession(session:SavedWorkspace):Promise<PortablePackV2|PortablePackV3>{
  const ws=workspaceFromLocalSession(session);
  if(!equal(captureLocalWorkspace(ws),session))throw Error('snapshot session contains state that cannot be restored without loss');
  const current=jsonProjection(serializeWorkspace(ws));
  let raw:PortablePackV2|PortablePackV3;
  if(ws.exchangeState){
    requireJson(ws.exchangeState.raw,'workspace');
    raw=preserveWorkspaceEdits(ws.exchangeState.raw,jsonProjection(ws.exchangeState.baseline),current);
  }else raw={...current,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  requireJson(raw,'workspace');
  return (await decodeWorkspaceVersioned(JSON.stringify(raw))).raw;
}
/** Recheck the full session and every V2 source checksum when reopening a restored slot. */
export async function validateLocalSnapshotSession(session:SavedWorkspace):Promise<void>{
  await portableFromSession(session);
}
async function digest(name:string,createdAt:string,workspace:PortablePackV2|PortablePackV3,session:Encoded):Promise<string>{
  const bytes=new TextEncoder().encode(JSON.stringify({name,createdAt,workspace,session}));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function makeRecord(slot:string,name:string,session:SavedWorkspace,createdAt=new Date().toISOString()):Promise<SnapshotRecord>{
  const id=crypto.randomUUID(),encoded=encode(session),workspace=await portableFromSession(session);
  return {format:'mailuo-local-snapshot',version:1,id,slot:checkSlot(slot),name:snapshotName(name),createdAt,
    workspace,session:encoded,sha256:await digest(name,createdAt,workspace,encoded)};
}
async function validateRecord(raw:unknown,slot:string,id:string):Promise<{record:SnapshotRecord;session:SavedWorkspace}>{
  if(!isObject(raw)||raw.format!=='mailuo-local-snapshot'||raw.version!==1||raw.id!==id||raw.slot!==slot||
    typeof raw.name!=='string'||typeof raw.createdAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(raw.createdAt)||
    typeof raw.sha256!=='string'||!/^[0-9a-f]{64}$/.test(raw.sha256))throw Error('invalid local snapshot metadata');
  for(const key of Object.keys(raw))if(!['format','version','id','slot','name','createdAt','workspace','session','sha256'].includes(key))
    throw Error(`unsupported local snapshot field: ${key}`);
  const record=raw as unknown as SnapshotRecord;
  if(snapshotName(record.name)!==record.name)throw Error('invalid local snapshot name');
  if(Number.isNaN(Date.parse(record.createdAt))||new Date(record.createdAt).toISOString()!==record.createdAt)throw Error('invalid local snapshot timestamp');
  requireJson(record.workspace,'snapshot.workspace');requireJson(record.session,'snapshot.session');
  const workspace=(await decodeWorkspaceVersioned(JSON.stringify(record.workspace))).raw;
  if(await digest(record.name,record.createdAt,workspace,record.session)!==record.sha256)throw Error('local snapshot checksum mismatch');
  const decoded=decode(record.session);
  if(!isObject(decoded)||!equal(encode(decoded),record.session))throw Error('invalid local snapshot session');
  const session=decoded as unknown as SavedWorkspace;
  if(!equal(await portableFromSession(session),workspace))throw Error('snapshot workspace and session do not match');
  return {record,session};
}

async function readKey(key:string):Promise<unknown>{
  const db=await openLocalWorkspaceDb();
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('workspaces','readonly'),request=tx.objectStore('workspaces').get(key);
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  });}finally{db.close();}
}
async function addRecord(record:SnapshotRecord):Promise<void>{
  const db=await openLocalWorkspaceDb();
  try{await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction('workspaces','readwrite');tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??Error('snapshot save aborted'));
    tx.objectStore('workspaces').add(record,snapshotKey(record.slot,record.id));
  });}finally{db.close();}
}
export async function createLocalSnapshot(workspace:Workspace,name:string,slot=localWorkspaceKey):Promise<LocalSnapshotInfo>{
  const session=captureLocalWorkspace(workspace),record=await makeRecord(slot,snapshotName(name),session);
  await addRecord(record);return info(record);
}
export async function listLocalSnapshots(slot=localWorkspaceKey):Promise<LocalSnapshotInfo[]>{
  const prefix=LOCAL_SNAPSHOT_PREFIX+encodeURIComponent(checkSlot(slot))+':',db=await openLocalWorkspaceDb();
  try{
    const rows=await new Promise<{key:IDBValidKey;value:unknown}[]>((resolve,reject)=>{
      const result:{key:IDBValidKey;value:unknown}[]=[],tx=db.transaction('workspaces','readonly');
      const request=tx.objectStore('workspaces').openCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'));
      request.onsuccess=()=>{const cursor=request.result;if(!cursor){resolve(result);return;}result.push({key:cursor.key,value:cursor.value});cursor.continue();};
      request.onerror=()=>reject(request.error);
    });
    const validated=await Promise.all(rows.map(async row=>{
      const id=String(row.key).slice(prefix.length);
      snapshotKey(slot,id);return info((await validateRecord(row.value,slot,id)).record);
    }));
    return validated.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
  }finally{db.close();}
}

function itemKey(resource:string,value:unknown):string|undefined{
  if(!isObject(value))return;
  if(resource==='contextVersions'&&isObject(value.context)&&typeof value.context.id==='string')
    return JSON.stringify([value.context.id,value.context.version]);
  if(resource==='contexts'&&isObject(value.context)&&typeof value.context.id==='string')return value.context.id;
  if(resource==='sourceVersions'&&typeof value.sourceId==='string'&&typeof value.versionId==='string')
    return JSON.stringify([value.sourceId,value.versionId]);
  return typeof value.id==='string'?value.id:undefined;
}
function collectionChange(resource:string,before:unknown,after:unknown):Partial<SnapshotChange>{
  if(!Array.isArray(before)||!Array.isArray(after))return {};
  function index(items:unknown[]):Map<string,unknown>|undefined{
    const result=new Map<string,unknown>();
    for(const item of items){const key=itemKey(resource,item);if(key===undefined||result.has(key))return;result.set(key,item);}
    return result;
  }
  const previous=index(before),next=index(after);
  if(!previous||!next)return {};
  const added=[...next.keys()].filter(key=>!previous.has(key));
  const removed=[...previous.keys()].filter(key=>!next.has(key));
  const updated=[...next.keys()].filter(key=>previous.has(key)&&!equal(previous.get(key),next.get(key)));
  const oldOrder=[...previous.keys()].filter(key=>next.has(key)),newOrder=[...next.keys()].filter(key=>previous.has(key));
  return {added,removed,updated,reordered:!equal(oldOrder,newOrder)};
}
function workspaceChanges(before:PortablePackV2|PortablePackV3,after:PortablePackV2|PortablePackV3,previous:SavedWorkspace,next:SavedWorkspace):SnapshotChange[]{
  const resources=['id','schema','records','relations','sources','views','contexts','contextVersions','sourceVersions','citations','organization','exchange'];
  const collections=new Set(['records','relations','sources','views','contexts','contextVersions','sourceVersions','citations']);
  const all=new Set([...resources,...Object.keys(before),...Object.keys(after)]);
  all.delete('format');
  const result:SnapshotChange[]=[];
  for(const resource of all){
    const had=Object.hasOwn(before,resource),has=Object.hasOwn(after,resource);
    if(had===has&&(!had||equal(before[resource],after[resource])))continue;
    const change:SnapshotChange={resource,change:!had?'added':!has?'removed':'changed'};
    if(had&&has&&collections.has(resource))Object.assign(change,collectionChange(resource,before[resource],after[resource]));
    result.push(change);
  }
  if(!equal(previous.session,next.session))result.push({resource:'editing.session',change:'changed'});
  if(!equal([previous.viewSession,previous.otherViewSessions,previous.activeViewIndex,previous.implicitView],
    [next.viewSession,next.otherViewSessions,next.activeViewIndex,next.implicitView]))result.push({resource:'view.sessions',change:'changed'});
  return result;
}

interface PreviewState {
  slot:string;key:string;record:SnapshotRecord;target:SavedWorkspace;live:SavedWorkspace;
  expectedStored:unknown;expectedMetadata:unknown;expectedRecord:unknown;
  expectedSource:unknown;expectedBytes:unknown;expectedOutputKeys:IDBValidKey[];expectedOutputs:unknown[];
  projectMarker?:unknown;
}
const previews=new WeakMap<object,PreviewState>();
const restoring=new WeakSet<object>();
const projectSourcePrefix='project-cache-source:v1:',importedBytesPrefix='project-import-bytes:v1:',preparedOutputPrefix='project-prepared-output:v1:';
const outputRange=(slot:string)=>IDBKeyRange.bound(preparedOutputPrefix+slot+':',preparedOutputPrefix+slot+':\uffff');
function sameBytes(a:unknown,b:unknown):boolean{
  if(a===undefined||b===undefined)return a===b;
  return a instanceof Uint8Array&&b instanceof Uint8Array&&a.length===b.length&&a.every((value,index)=>value===b[index]);
}
async function readBaseline(slot:string,key:string):Promise<[unknown,unknown,unknown,unknown,unknown,IDBValidKey[],unknown[]]>{
  const db=await openLocalWorkspaceDb();
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('workspaces','readonly'),store=tx.objectStore('workspaces');
    const saved=store.get(slot),target=store.get(key),metadata=store.get(localWorkspaceMetadataPrefix+slot),source=store.get(projectSourcePrefix+slot),bytes=store.get(importedBytesPrefix+slot);
    const outputKeys=store.getAllKeys(outputRange(slot)),outputs=store.getAll(outputRange(slot));
    tx.oncomplete=()=>resolve([saved.result,target.result,metadata.result,source.result,bytes.result,outputKeys.result,outputs.result]);tx.onabort=()=>reject(tx.error??Error('snapshot preview aborted'));
  });}finally{db.close();}
}
export async function previewLocalSnapshotRestore(workspace:Workspace,id:string,slot=localWorkspaceKey):Promise<LocalSnapshotPreview>{
  const live=captureLocalWorkspace(workspace),key=snapshotKey(slot,id);
  await waitForLocalWorkspaceSaves();
  const liveWorkspace=await portableFromSession(live),[stored,raw,metadata,source,bytes,outputKeys,outputs]=await readBaseline(slot,key);
  if(raw===undefined)throw Error('local snapshot not found');
  const {record,session}=await validateRecord(raw,slot,id),token={};
  let projectMarker:unknown;
  if(isObject(stored)&&Object.hasOwn(stored,'localProjectCache')&&stored.id===session.id){
    const marker=stored.localProjectCache;
    if(!isObject(marker)||marker.format!=='mailuo-project-cache'||marker.version!==1||typeof marker.readOnly!=='boolean'||
      !isObject(source)||source.format!=='mailuo-project-cache-source'||source.version!==1||source.projectId!==session.id||
      source.readOnly!==marker.readOnly||typeof source.originalSha256!=='string'||!/^[0-9a-f]{64}$/.test(source.originalSha256)||
      source.kind!==undefined&&source.kind!=='imported-current')throw Error('项目来源或只读标记无效，无法安全恢复快照');
    if(source.kind==='imported-current'){
      if(source.readOnly!==false||typeof source.inputSha256!=='string'||!/^[0-9a-f]{64}$/.test(source.inputSha256)||
        typeof source.sourceName!=='string'||!source.sourceName||typeof source.projectName!=='string'||!source.projectName||
        source.sourceKind!=='workspace'&&source.sourceKind!=='project')throw Error('导入项目来源无效，无法安全恢复快照');
      if(bytes!==undefined){
        if(!(bytes instanceof Uint8Array))throw Error('导入项目原文件缓存无效');
        const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',Uint8Array.from(bytes)))].map(value=>value.toString(16).padStart(2,'0')).join('');
        if(digest!==source.originalSha256)throw Error('导入项目原文件缓存摘要不匹配');
      }
    }else if(bytes!==undefined)throw Error('项目原文件缓存与来源不匹配');
    for(let index=0;index<outputKeys.length;index++){
      const output=outputs[index],outputKey=outputKeys[index];
      if(typeof outputKey!=='string'||!isObject(output)||output.format!=='mailuo-prepared-project-output'||output.version!==1||
        output.cacheKey!==slot||output.projectId!==session.id||output.originalSha256!==source.originalSha256||
        typeof output.outputSha256!=='string'||!/^[0-9a-f]{64}$/.test(output.outputSha256)||
        outputKey!==preparedOutputPrefix+slot+':'+output.outputSha256)throw Error('已准备项目记录损坏或来源不匹配');
    }
    projectMarker=structuredClone(marker);
  }
  previews.set(token,{slot,key,record,target:session,live,expectedStored:stored,expectedMetadata:metadata,expectedRecord:raw,
    expectedSource:source,expectedBytes:bytes,expectedOutputKeys:outputKeys,expectedOutputs:outputs,...(projectMarker?{projectMarker}:{})});
  return {snapshot:info(record),changes:workspaceChanges(liveWorkspace,record.workspace,live,session),token};
}

/**
 * The callback reads the current in-memory session synchronously inside the
 * same transaction that rechecks both stored records and creates the result.
 */
export async function restoreLocalSnapshot(preview:LocalSnapshotPreview,getCurrentWorkspace:()=>Workspace):Promise<LocalSnapshotRestore>{
  const state=previews.get(preview.token);
  if(!state)throw Error('snapshot preview is invalid or already used');
  if(restoring.has(preview.token))throw Error('snapshot restore is already in progress');
  restoring.add(preview.token);
  try{
    const recovery=await makeRecord(state.slot,('恢复前 · '+state.record.name).slice(0,120),state.live);
    const entry=newWorkspaceEntry(),name=(state.record.name+'（恢复）').slice(0,120);
    const restored=workspaceFromLocalSession(state.target);
    await waitForLocalWorkspaceSaves();
    const db=await openLocalWorkspaceDb();
    try{
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction('workspaces','readwrite'),store=tx.objectStore('workspaces');
        let error:unknown,checked=0;
        const saved=store.get(state.slot),target=store.get(state.key),metadata=store.get(localWorkspaceMetadataPrefix+state.slot),
          source=store.get(projectSourcePrefix+state.slot),bytes=store.get(importedBytesPrefix+state.slot),
          outputKeys=store.getAllKeys(outputRange(state.slot)),outputs=store.getAll(outputRange(state.slot));
        const check=()=>{
          if(++checked!==7)return;
          try{
            if(!equal(saved.result,state.expectedStored))throw Error('stored workspace changed since snapshot preview');
            if(!equal(metadata.result,state.expectedMetadata))throw Error('stored workspace metadata changed since snapshot preview');
            if(!equal(target.result,state.expectedRecord))throw Error('local snapshot changed since preview');
            if(!equal(source.result,state.expectedSource)||!sameBytes(bytes.result,state.expectedBytes)||
              !equal(outputKeys.result,state.expectedOutputKeys)||!equal(outputs.result,state.expectedOutputs))
              throw Error('project provenance changed since snapshot preview');
            if(!equal(captureLocalWorkspace(getCurrentWorkspace()),state.live))throw Error('current workspace changed since snapshot preview');
            store.add(recovery,snapshotKey(state.slot,recovery.id));
            store.add({...state.target,localSnapshotSession:1,...(state.projectMarker?{localProjectCache:state.projectMarker}:{})},entry.id);
            store.add({name,savedAt:Date.now()},localWorkspaceMetadataPrefix+entry.id);
            if(state.projectMarker){
              store.add(source.result,projectSourcePrefix+entry.id);
              if(bytes.result!==undefined)store.add(bytes.result,importedBytesPrefix+entry.id);
              for(const output of outputs.result as Record<string,unknown>[])store.add({...output,cacheKey:entry.id},preparedOutputPrefix+entry.id+':'+output.outputSha256);
            }
          }catch(cause){error=cause;tx.abort();}
        };
        saved.onsuccess=check;target.onsuccess=check;metadata.onsuccess=check;source.onsuccess=check;bytes.onsuccess=check;outputKeys.onsuccess=check;outputs.onsuccess=check;
        tx.oncomplete=()=>resolve();tx.onabort=()=>reject(error??tx.error??Error('snapshot restore aborted'));
      });
    }finally{db.close();}
    previews.delete(preview.token);
    return {workspace:restored,slot:entry.id,href:entry.href,name,recovery:info(recovery)};
  }finally{restoring.delete(preview.token);}
}

/** Standalone exchange: ordinary workspace exports never acquire this marker. */
export async function exportLocalSnapshot(id:string,format:'json'|'archive',slot=localWorkspaceKey):Promise<string|Uint8Array>{
  const raw=await readKey(snapshotKey(slot,id));
  if(raw===undefined)throw Error('local snapshot not found');
  const {record}=await validateRecord(raw,slot,id),workspace=structuredClone(record.workspace);
  if(Object.hasOwn(workspace,EXTENSION))throw Error(`workspace.${EXTENSION} is occupied by an existing resource`);
  workspace[EXTENSION]={format:'mailuo-local-snapshot-session',version:1,name:record.name,
    createdAt:record.createdAt,session:record.session,sha256:record.sha256};
  if(format==='archive')return workspace.formatVersion==='0.5.3'?encodePackArchiveV3(workspace):encodePackArchiveV2(workspace);
  if(format!=='json')throw Error('unsupported snapshot export format');
  requireJson(workspace,'workspace');
  const text=JSON.stringify(workspace);await decodeWorkspaceVersioned(text);return text;
}
/** Import a standalone session into the current slot under a new snapshot ID. */
export async function importLocalSnapshot(input:string|Uint8Array,slot=localWorkspaceKey):Promise<LocalSnapshotInfo>{
  checkSlot(slot);
  let decoded;
  if(typeof input==='string')decoded=await decodeWorkspaceVersioned(input);
  else{
    const manifest=decodeZip(input)['manifest.json'];
    decoded=manifest&&JSON.parse(manifest)?.version===3?await decodePackArchiveV3(input):await decodePackArchiveV2(input);
  }
  const workspace=structuredClone(decoded.raw);
  const extension=workspace[EXTENSION];
  if(!isObject(extension)||extension.format!=='mailuo-local-snapshot-session'||extension.version!==1)
    throw Error(`workspace.${EXTENSION} is not a supported snapshot session`);
  for(const key of Object.keys(extension))if(!['format','version','name','createdAt','session','sha256'].includes(key))
    throw Error(`unsupported workspace.${EXTENSION} field: ${key}`);
  delete workspace[EXTENSION];
  const id=crypto.randomUUID(),record={
    format:'mailuo-local-snapshot',version:1,id,slot,name:extension.name,createdAt:extension.createdAt,
    workspace,session:extension.session,sha256:extension.sha256,
  };
  const checked=await validateRecord(record,slot,id);await addRecord(checked.record);return info(checked.record);
}
