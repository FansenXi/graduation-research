import {historyPrefixBudget,type HistoryPrefix} from './history-hash-prefix.js';
import {assertFrozenJsonData} from '../../core-model/src/json-data.js';
import {createCompactWriter,offsetBudget} from './history-wire.js';
import {createHistoryFootprint} from './history-footprint.js';
import {createHistoryWindow} from './history-window.js';
import {borrowedHistorySpace,normalHistorySpace,planHistorySpace,type HistorySpace} from './history-cache-space.js';
import {createHistoryGroupIndex,groupIndexBudget,historyTextCache,rowsPerGroup} from './history-text-cache.js';
import {createPrivateHistoryPacker,mapActionValues,shareJson,transformHistoryStacks} from './history-stacks.js';
import {parseExactJson,createFrozenWorkspaceValidatorV3,type PortablePackV3} from '../../package-io/src/index.js';
import {beginHistoryWire,canBeginHistoryWire,copyHistoryWire,createPrivateHistoryDigest,digest,historyWireLimit,prepareHistoryWire,primeHistoryWire,
  reopenedWireBytes,resizeHistoryWireCache,retainHistoryWire,snapshotWireParts,validateWorkspaceJson,validateHistoryWorkspaceV3} from './workspace-validation.js';
import {parseCitations,parseSourceVersions,validateCitationResources} from '../../citation-engine/src/index.js';
import {commitWorkspaceSelectionCopy,restoreWorkspaceSelectionCopy,type CitationPreservingCopyPlan,type CitationPreservingCopyHistory,
  type VersionedCopyWorkspace} from './copy-citation-transaction.js';
import {captureJson,prepareVersionedWorkspaceBatch,requireJsonValue,validatedBatchOutput} from './versioned-batch.js';
import {sameValue} from './value-equality.js';
import type {HistoryAction,HistoryCommitResult,HistoryRequest,PreparedHistoryAction,WorkspaceHistoryApi,
  WorkspaceHistoryCheckpointReader,WorkspaceHistoryInspection,WorkspaceHistoryStore,WorkspaceSession} from './history-contract.js';

type Workspace=Record<string,unknown>;
interface Entry {action:Extract<HistoryAction,{kind:'edit'|'copy-selection'|'restore-checkpoint'}>;before:Workspace;after:Workspace;copyHistory?:CitationPreservingCopyHistory;
  displacedFuture?:Entry[];}
interface StoredReceipt {requestId:string;requestDigest:string;committedRevision:number;}
interface State {workspaceId:string;revision:number;workspace:Workspace;past:Entry[];future:Entry[];receipts:StoredReceipt[];untrustedRequestIds?:string[];activeGroupId?:string;activeGroupOwner?:string;}
interface Envelope {format:'mailuo-workspace-history-session';version:2|3;state:State|Record<string,unknown>;checksum:string;}
interface CapturedSession {state:State;serialized:string;wire?:{parts:readonly string[];bytes:number};}
interface WireStream {limit:number;parts?:readonly string[];}
interface CapturedPlan {base:CapturedSession;request:HistoryRequest;requestDigest:string;edit?:State;}

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const nonempty=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const safeRevision=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>=0;
const clone=<T>(value:T):T=>structuredClone(value);
// This project preference is not a content edit. A history entry keeps its
// original snapshots and receipt, while undo/redo retain the current choice.
function withoutSchemaReminder(workspace:Workspace):Workspace{
  const preference=workspace.mailuoEditorPreferences;
  if(!object(preference)||preference.format!=='mailuo-editor-preferences'||preference.version!==1||
    typeof preference.schemaDropReminderDisabled!=='boolean')return workspace;
  const result={...workspace},rest={...preference};delete rest.schemaDropReminderDisabled;
  if(Object.keys(rest).length===2)delete result.mailuoEditorPreferences;else result.mailuoEditorPreferences=rest;
  return result;
}
function sameHistoryWorkspace(a:Workspace,b:Workspace):boolean{return a===b||sameValue(withoutSchemaReminder(a),withoutSchemaReminder(b));}
function retainSchemaReminder(target:Workspace,current:Workspace):Workspace{
  const existing=current.mailuoEditorPreferences,prior=target.mailuoEditorPreferences;
  if(existing===undefined&&prior===undefined)return target;
  const recognized=(value:unknown)=>object(value)&&value.format==='mailuo-editor-preferences'&&value.version===1;
  if(existing!==undefined&&!recognized(existing)){
    if(!sameValue(existing,prior))throw Error('项目提醒设置包含无法识别的数据，无法安全撤销或重做');
    return target;
  }
  if(prior!==undefined&&!recognized(prior))throw Error('项目提醒设置包含无法识别的数据，无法安全撤销或重做');
  const result={...target},value=object(existing)?existing.schemaDropReminderDisabled:undefined;
  if(value!==undefined&&typeof value!=='boolean')throw Error('项目提醒设置无效，无法安全撤销或重做');
  const restored:Record<string,unknown>=object(prior)?{...prior}:{format:'mailuo-editor-preferences',version:1};
  if(value===undefined)delete restored.schemaDropReminderDisabled;else restored.schemaDropReminderDisabled=value;
  if(Object.keys(restored).length===2)delete result.mailuoEditorPreferences;else result.mailuoEditorPreferences=restored;
  return result;
}
function canonicalChildren(value:unknown,encode:(child:unknown)=>string):string{
  if(Array.isArray(value))return `[${value.map(encode).join(',')}]`;
  if(object(value))return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${encode(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function canonical(value:unknown):string{return canonicalChildren(value,canonical);}

// The canonical checksum and ordered session are separate byte streams.
// The fragment allowance includes both ordered indexes, the three group
// tables, the hash checkpoints, byte views and backing buffers. Keep one weak
// generation of encoded fragments.
const groupIndexes=historyWireLimit()?new Map(['past','future','receipts'].map(name=>[name,createHistoryGroupIndex()])):undefined;
const textAllowance=(limit:number)=>(groupIndexes?limit-groupIndexBudget-historyPrefixBudget:1024*1024)-offsetBudget;
const encodeCompact=historyTextCache<Uint8Array>(textAllowance(normalHistorySpace.canonical));
const writeEnvelope=createCompactWriter(retainHistoryWire);
const packHistory=createPrivateHistoryPacker();
// Only entries with no authoritative lookup are reusable. An imported
// history always replays each command even if the exact bytes were seen.
const verifiedSnapshots=new WeakSet<Entry>();
const historyWindow=createHistoryWindow(verifiedSnapshots);
const digestCompact=createPrivateHistoryDigest();
function canonicalCompact(payload:unknown){
  return encodeCompact(reuse=>{
    const encoder=new TextEncoder(),encode=(value:unknown)=>encoder.encode(canonical(value));
    const parts:(Uint8Array|number)[]=[];
    let prefix:HistoryPrefix|undefined;
    let length=0;
    const bytes=(part:Uint8Array)=>{parts.push(part);length+=part.byteLength;};
    const punctuation=(token:string)=>{parts.push(token.charCodeAt(0));length++;};
    function append(value:unknown,depth:number,field?:string):void{
      if(Array.isArray(value)&&depth<=2){
        punctuation('[');
        // Only group complete runs in a private, deeply frozen stack.
        // An incomplete tail still reuses its individual unchanged rows.
        const group=depth===1&&field&&value.length>=rowsPerGroup&&deeplyFrozen.has(value)?groupIndexes?.get(field):undefined;
        let i=0;
        if(group){
          const keys=group(value),first=parts.length,headBytes=length;
          for(let j=0;j<keys.length;j++){
            if(i)punctuation(',');
            const start=i;
            bytes(reuse(keys[j]!,()=>{
              const items=new Array<string>(rowsPerGroup);
              for(let k=0;k<rowsPerGroup;k++)items[k]=canonical(value[start+k]);
              return encoder.encode(items.join(','));
            }));
            i+=rowsPerGroup;
          }
          if(field==='past'&&keys.length)prefix={start:first,end:parts.length,headBytes};
        }
        for(;i<value.length;i++){
          if(i)punctuation(',');
          append(value[i],depth+1);
        }
        punctuation(']');
      }else if(object(value)&&depth<2){
        punctuation('{');
        let first=true;
        for(const key of Object.keys(value).sort()){
          if(!first)punctuation(',');
          first=false;
          bytes(encoder.encode(JSON.stringify(key)));
          punctuation(':');
          append(value[key],depth+1,key);
        }
        punctuation('}');
      }else{
        bytes(object(value)&&deeplyFrozen.has(value)?reuse(value,encode):encode(value));
      }
    }
    append(payload,0);
    return {parts,length,prefix};
  });
}
/** Bind the checkpoint's exact JSON content to its owning session and opaque identity. */
export async function digestHistoryCheckpoint(workspaceId:string,checkpointId:string,workspace:unknown):Promise<string>{
  if(!nonempty(workspaceId)||!nonempty(checkpointId))throw Error('invalid checkpoint identity');
  requireJsonValue(workspace,'checkpoint workspace');
  return digest(canonical({workspaceId,checkpointId,workspace}));
}
// Only an internally validated, deeply frozen list can prove its prefix on
// the next publication. Bind its provenance as well as its receipt entries.
const verifiedReceipts=new WeakMap<readonly StoredReceipt[],string[]>();
function rememberReceiptPrefix(state:State){
  if(state.untrustedRequestIds&&deeplyFrozen.has(state.receipts)&&deeplyFrozen.has(state.untrustedRequestIds))
    verifiedReceipts.set(state.receipts,state.untrustedRequestIds);
}
// Planning, publication and replay all query the same request. A miss
// belongs to one exact, privately verified receipt list. A reload, append
// or competing session has a different list, even at the same revision.
// Keep only the last small ID, never the list, a request or a store.
let lastMissing:WeakMap<readonly StoredReceipt[],string>|undefined;
export function findHistoryReceipt(receipts:readonly StoredReceipt[],requestId:string){
  if(typeof requestId==='string'&&lastMissing?.get(receipts)===requestId)return;
  for(let i=0;i<receipts.length;i++){
    const receipt=receipts[i]!;
    if(receipt.requestId===requestId)return receipt;
  }
  if(verifiedReceipts.has(receipts)&&typeof requestId==='string'&&requestId.length<=256)
    lastMissing=new WeakMap([[receipts,requestId]]);
}
interface EnvelopeOptions {compact?:boolean;fragments?:boolean;previous?:StoredReceipt[];}
function planSessionEnvelope(state:State,{compact=false,fragments=compact,previous}:EnvelopeOptions={}){
  // This is a private state assembled from checked JSON snapshots and
  // captured requests. Validate new values at their ingress, never deep
  // clone and round-trip every historical snapshot on each keystroke.
  const complete=compact?state:expanded(state);
  const saved=complete.untrustedRequestIds?complete:{...complete,untrustedRequestIds:[]};
  validateState(saved,previous);
  const payload=compact?frozenPayload(saved):saved;
  if(compact)rememberReceiptPrefix(saved);
  const compactParts=fragments?canonicalCompact(payload):undefined;
  const body:Omit<Envelope,'checksum'>={format:'mailuo-workspace-history-session',version:compact?3:2,state:payload};
  const checksum=()=>compactParts?digestCompact(compactParts.parts,compactParts.length,compactParts.prefix):digest(canonical(payload));
  return {body,checksum};
}
async function sessionEnvelope(state:State,options?:EnvelopeOptions):Promise<Envelope>{
  const plan=planSessionEnvelope(state,options);
  return {...plan.body,checksum:await plan.checksum()};
}

// The canonical digest covers the payload. The ordered digest covers the
// exact stored JSON including that digest. Only its final field depends on
// the first pass, so the worker may process the rest in parallel.
async function prepareSuccessor(state:State,base:CapturedSession,compact?:boolean){
  const plan=planSessionEnvelope(state,{compact,previous:base.state.receipts});
  const limit=plan.body.version===3?historyWireLimit():0;
  const open=limit&&canBeginHistoryWire(base.serialized.length)?writeEnvelope.begin(plan.body,state,base,limit):undefined;
  const early=open?.prefix&&beginHistoryWire(open.prefix);
  try{
    const envelope={...plan.body,checksum:await plan.checksum()};
    const stream:WireStream|undefined=limit?{limit}:undefined;
    const image=open?.finish(envelope.checksum);
    const serialized=image?.text??writeEnvelope(envelope,state,base,undefined,stream);
    const next:CapturedSession={state,serialized};
    const parts=image?.parts??stream?.parts;
    if(parts){
      // The disk read can overlap the final ordered digest. Inspection
      // still awaits it before the store may append a transition.
      const {value,bytes}=early?.finish(parts)??await prepareHistoryWire(parts,serialized.length);
      rememberDigest(state,{serialized,value});
      next.wire={parts,bytes};
    }
    return {envelope,next};
  }finally{
    early?.cancel();
  }
}
async function serialize(state:State):Promise<string>{
  return JSON.stringify(await sessionEnvelope(state));
}
async function normalizeCurrentImport(state:State):Promise<string>{
  const saved={...state};
  saved.untrustedRequestIds=saved.receipts.map(item=>item.requestId);
  delete saved.activeGroupId;
  delete saved.activeGroupOwner;
  return serialize(saved);
}
function validateWorkspace(workspace:unknown,text=requireJsonValue(workspace)):Promise<void>{
  return validateWorkspaceJson(text,object(workspace)&&workspace.format==='mailuo-workspace'?workspace.formatVersion:undefined);
}
/** Diagnose retained citation resources without rewriting or rejecting an accepted project. */
export function diagnoseCheckpointCitationResources(workspace:unknown):{kind:'citation-resources';message:string}[]{
  if(!object(workspace))return [{kind:'citation-resources',message:'workspace is not an object'}];
  try{
    const versions=parseSourceVersions(workspace.sourceVersions??[],'workspace.sourceVersions');
    const citations=parseCitations(workspace.citations??[],'workspace.citations');
    const ids=(value:unknown)=>new Set(Array.isArray(value)?value.flatMap(item=>object(item)&&typeof item.id==='string'?[item.id]:[]):[]);
    validateCitationResources({recordIds:ids(workspace.records),relationIds:ids(workspace.relations),sourceIds:ids(workspace.sources)},versions,citations);
    return [];
  }catch(error){return [{kind:'citation-resources',message:error instanceof Error?error.message:String(error)}]}
}
const actionKeys={
  edit:['kind','operations','groupId','cancelGroup'],
  'copy-selection':['kind','plan'],
  'restore-checkpoint':['kind','checkpointId','checkpointDigest'],
  undo:['kind'],redo:['kind'],
};
const sha256Pattern=/^[a-f0-9]{64}$/;
function validateAction(value:unknown):asserts value is HistoryAction{
  if(!object(value)||typeof value.kind!=='string'||!Object.hasOwn(actionKeys,value.kind))
    throw Error('invalid history request action');
  const allowed=actionKeys[value.kind as keyof typeof actionKeys];
  for(const key in value){
    if(Object.hasOwn(value,key)&&!allowed.includes(key))throw Error('invalid history request action');
  }
  if(value.kind==='edit'&&(!Array.isArray(value.operations)||value.groupId!==undefined&&!nonempty(value.groupId)||
      value.cancelGroup!==undefined&&(value.cancelGroup!==true||!nonempty(value.groupId)||value.operations.length!==0))||value.kind==='copy-selection'&&!object(value.plan)||
    value.kind==='restore-checkpoint'&&(!nonempty(value.checkpointId)||typeof value.checkpointDigest!=='string'||!sha256Pattern.test(value.checkpointDigest)))
    throw Error('invalid history request action');
}

/** Hash the complete JSON request using the same canonical form as stored receipts. */
export async function digestHistoryRequest(request:unknown):Promise<string>{
  const active=liveRequest(request);
  if(active)return active.requestDigest;
  const {captured}=captureJson(request,'history request');
  if(!object(request)||!nonempty(request.workspaceId)||!nonempty(request.requestId)||!safeRevision(request.expectedRevision))
    throw Error('invalid history request workspace, revision or request ID');
  validateAction(request.action);
  const result=await digest(canonical(captured));
  requireJsonValue(request,'history request');
  if(!sameValue(request,captured))throw Error('history request changed during digest');
  return result;
}
function validReceipt(item:StoredReceipt){
  return object(item)&&nonempty(item.requestId)&&typeof item.requestDigest==='string'&&sha256Pattern.test(item.requestDigest)&&
    safeRevision(item.committedRevision);
}
// Receipts are dense, private arrays. Allocate their final storage once
// both when preparing the successor and when replaying the transition.
function appendReceipt(receipts:readonly StoredReceipt[],added:StoredReceipt,compact=false):StoredReceipt[]{
  const result=new Array<StoredReceipt>(receipts.length+1);
  for(let i=0;i<receipts.length;i++)result[i]=receipts[i]!;
  result[receipts.length]=added;
  // Every copied element of this private prefix is already deeply frozen.
  // Replay only compares its temporary list and never needs to freeze it.
  if(compact&&deeplyFrozen.has(receipts)){
    freeze(added);
    Object.freeze(result);deeplyFrozen.add(result);
  }
  return result;
}
function checkedAppend(state:State,previous:StoredReceipt[]){
  if(previous.length+1!==state.revision||!state.untrustedRequestIds||
    verifiedReceipts.get(previous)!==state.untrustedRequestIds)return false;
  const added=state.receipts[previous.length]!;
  if(!validReceipt(added)||added.committedRevision!==state.revision)return false;
  for(let i=0;i<previous.length;i++){
    const receipt=previous[i]!;
    if(state.receipts[i]!==receipt||receipt.requestId===added.requestId)return false;
  }
  return true;
}
function validateReceipts(state:State,previous?:StoredReceipt[]){
  if(previous&&checkedAppend(state,previous))return;
  // The length is checked first. Revision numbers must cover 1..N once
  // each, but the serialized receipts can legitimately be out of order.
  const ids=new Set<string>(),revisions=new Uint8Array(state.receipts.length);
  for(let i=0;i<state.receipts.length;i++){
    const item=state.receipts[i]!;
    if(!validReceipt(item)||item.committedRevision<1||item.committedRevision>state.revision||
      ids.has(item.requestId)||revisions[item.committedRevision-1])throw Error('invalid history session receipt');
    ids.add(item.requestId);revisions[item.committedRevision-1]=1;
  }
  if(state.untrustedRequestIds!==undefined&&(!Array.isArray(state.untrustedRequestIds)||
    new Set(state.untrustedRequestIds).size!==state.untrustedRequestIds.length||state.untrustedRequestIds.some(id=>!ids.has(id))))
    throw Error('invalid untrusted history receipts');
}
function validateState(value:unknown,previous?:StoredReceipt[]):asserts value is State{
  if(!object(value)||!nonempty(value.workspaceId)||!safeRevision(value.revision)||!object(value.workspace)||
    !Array.isArray(value.past)||!Array.isArray(value.future)||!Array.isArray(value.receipts))throw Error('invalid history session');
  const state=value as unknown as State;
  if(state.receipts.length!==state.revision)throw Error('invalid history session receipts');
  validateReceipts(state,previous);
  if((state.activeGroupId===undefined)!==(state.activeGroupOwner===undefined))throw Error('invalid active history group owner');
  if(state.activeGroupId!==undefined&&(!nonempty(state.activeGroupId)||!nonempty(state.activeGroupOwner)||state.future.length!==0||
    state.past.at(-1)?.action.kind!=='edit'||(state.past.at(-1)?.action as {groupId?:string}).groupId!==state.activeGroupId))
    throw Error('invalid active history group');
  function validateEntry(entry:Entry,depth=0){
    if(depth>100)throw Error('invalid nested history entry');
    if(!object(entry)||!object(entry.before)||!object(entry.after)||entry.before.id!==state.workspace.id||entry.after.id!==state.workspace.id)
      throw Error('invalid history entry or workspace identity');
    validateAction(entry.action);
    if(entry.action.kind!=='edit'&&entry.action.kind!=='copy-selection'&&entry.action.kind!=='restore-checkpoint')throw Error('invalid history entry action');
    if(entry.action.kind==='edit'&&entry.action.cancelGroup)throw Error('invalid grouped history entry');
    if(entry.action.kind==='copy-selection'&&!object(entry.copyHistory))throw Error('invalid copy history entry');
    if(entry.displacedFuture!==undefined){
      if(entry.action.kind!=='edit'||!entry.action.groupId||!Array.isArray(entry.displacedFuture))throw Error('invalid grouped history future');
      let cursor=entry.before;
      for(let i=entry.displacedFuture.length-1;i>=0;i--){
        const future=entry.displacedFuture[i]!;
        validateEntry(future,depth+1);if(!sameHistoryWorkspace(cursor,future.before))throw Error('invalid grouped history future baseline');cursor=future.after;
      }
    }
  }
  for(let i=0;i<state.past.length;i++)validateEntry(state.past[i]!);
  for(let i=0;i<state.future.length;i++)validateEntry(state.future[i]!);
  let cursor:Workspace|undefined;
  for(let i=0;i<state.past.length;i++){
    const entry=state.past[i]!;
    if(cursor&&!sameHistoryWorkspace(cursor,entry.before))throw Error('history entries are not contiguous');
    cursor=entry.after;
  }
  if(cursor&&!sameHistoryWorkspace(cursor,state.workspace))throw Error('history baseline changed');
  cursor=state.workspace;
  for(let i=state.future.length-1;i>=0;i--){
    const entry=state.future[i]!;
    if(!sameHistoryWorkspace(cursor,entry.before))throw Error('redo history baseline changed');
    cursor=entry.after;
  }
}
// A single weak reference reuses a live, private snapshot for an exact
// byte-for-byte baseline. Reading storage, verifying public imports and
// resolving authoritative checkpoints are never memoized. A closed session
// cannot keep the project (or a second copy of its JSON) alive here.
let recent:WeakRef<CapturedSession>|undefined;
// The Node store owns at most one bounded, verified generation. Keep only a
// weak handle here. Unrelated sessions must never keep that generation alive.
let retained:WeakRef<CapturedSession>|undefined;
// Do not expose writable history state or permit an arbitrary cache seed.
// Input JSON has no aliases. applyAction makes fresh past and future arrays
// (including any displaced redo branch), and a publication appends receipts
// into a new array. No successor points at the old root containers.
const withinBudget=createHistoryFootprint({
  exclusiveRootArrays:true,extraRoots:state=>historyWindow.checks(state.past as Entry[]),
});
const pins=new WeakMap<object,CapturedSession>();
const pinnedImages=new WeakMap<CapturedSession,WeakRef<Readonly<Envelope>>>();
const partialBlocks=new WeakMap<object,object>();
const pinSpaces=new WeakMap<object,HistorySpace>();

/** The store switches all three allowances when replacing its single
 * verified generation. Stale tokens cannot reclaim that reservation. */
export function activateHistoryCache(pin?:object){
  const space=pin&&pins.get(pin)===retained?.deref()?pinSpaces.get(pin):undefined;
  return configureByteCaches(space??normalHistorySpace);
}
function configureByteCaches(space:HistorySpace){
  encodeCompact.resize(textAllowance(space.canonical));
  resizeHistoryWireCache(space.ordered);
  return space.anchor;
}
export function pinHistoryForStore(serialized:string,budget:number,image?:unknown):object|undefined{
  const active=publishing?.deref(),resident=retained?.deref();
  // Saving metadata can keep the exact session and private image. Recheck
  // their admission with the smaller budget after adding the checkpoint.
  if(resident?.serialized===serialized){
    const prior=pinnedImages.get(resident)?.deref();
    if(prior&&prior===image)return pinCapture(resident,budget,undefined,prior);
  }
  const capture=[active?.next,active?.base,recent?.deref(),resident].find(item=>item?.serialized===serialized);
  if(capture===undefined)return;
  if(capture===active?.next&&active.compact&&image===active.compact)
    return pinCapture(capture,budget,active.base.state,active.compact);
  if(!historyWindow.storage(capture.state.past))return pinCapture(capture,budget,capture===active?.next?active.base.state:undefined);
}
function pinCapture(capture:CapturedSession,budget:number,base?:State,compact?:Readonly<Envelope>,reopened=false):object|undefined{
  if(compact){
    // Only a byte-verified private image can supply older entries. Its
    // payload is charged by the host, the extra reference slots here.
    const state=capture.state;
    const past=historyWindow.trim(state.past,compact.state.past as Workspace[]);
    if(past!==state.past){
      const next={...state,past};
      const known=sessionDigests.get(state);
      if(known)rememberDigest(next,known);
      writeEnvelope.share(state,next);
      capture={...capture,state:next};
      // Retiring the old entries can release whole workspace versions.
      // Measure the new window afresh instead of charging both windows.
      base=undefined;
    }
    budget-=historyWindow.storage(past);
  }
  // A host may flatten the public string. Budget for the extra UTF-16
  // storage even then. The writer itself retains only a weak block index.
  if(!withinBudget(capture.state,budget,base))return;
  const key={};
  let remaining=withinBudget.remaining(capture.state,budget);
  const space=compact?planHistorySpace(remaining,capture.wire?.bytes??capture.serialized.length):normalHistorySpace;
  remaining-=borrowedHistorySpace(space);
  pinSpaces.set(key,space);
  if(reopened&&compact){
    // Prepare only a byte-identical, admitted image. The first edit can
    // reuse its receipt proof and both encodings under the same allowance.
    configureByteCaches(space);
    if(capture.wire)primeHistoryWire(capture.wire.parts);
    encodeCompact.clear();
    canonicalCompact(compact.state);
  }
  if(capture.wire){
    const cost=capture.serialized.length*2+128+capture.wire.parts.length*64;
    if(cost>remaining){
      const blocks=writeEnvelope.keep(capture.state,remaining);
      if(blocks)partialBlocks.set(key,blocks);
      capture={state:capture.state,serialized:capture.serialized};
    }
  }
  pins.set(key,capture);
  if(compact)pinnedImages.set(capture,new WeakRef(compact));
  retained=new WeakRef(capture);
  return key;
}
function remember(state:State,serialized:string):CapturedSession{
  const capture={state,serialized};
  recent=new WeakRef(capture);
  return capture;
}
/**
 * Reconstruct the predecessor from a verified, budgeted local history.
 * A checksum alone is never a cache seed. The store can substitute this
 * private immutable image only if a fresh encoding matches its entire record.
 */
export function restoreCompactImageForStore(pin:object,checksum:unknown):Readonly<Envelope>|undefined{
  const capture=pins.get(pin);
  if(!capture)return;
  const image=restoreImage(capture,checksum);
  if(image){encodeCompact.clear();canonicalCompact(image.state);}
  return image;
}
function restoreImage(capture:CapturedSession,checksum:unknown,reopened=false):Readonly<Envelope>|undefined{
  if(typeof checksum!=='string'||!/^[a-f0-9]{64}$/.test(checksum)||
    Object.hasOwn(Array.prototype,'toJSON')||Object.hasOwn(Object.prototype,'toJSON'))return;
  const {state,serialized}=capture;
  if(!state.past.length&&!state.future.length)return;
  const payload=frozenPayload(state);
  const envelope:Envelope={format:'mailuo-workspace-history-session',version:3,state:payload,checksum};
  const bytes=reopened?reopenedWireBytes(serialized):undefined;
  const stream:WireStream|undefined=bytes?{limit:historyWireLimit()}:undefined;
  if(writeEnvelope(envelope,state,capture,serialized,stream)!==serialized)return;
  if(stream?.parts&&bytes)capture.wire={parts:stream.parts,bytes};
  rememberReceiptPrefix(state);
  return Object.freeze(envelope);
}

// A host verifies the transition while compareAndSwap is on the stack.
// Reuse the materialized input and output of that exact publication only.
// The store still re-derives the transition from the complete request.
interface Publication {
  base:CapturedSession;
  next:CapturedSession;
  compact?:Readonly<Envelope>;
  request:HistoryRequest;
  requestDigest:string;
  // A private batch result computed by prepareHistoryAction. Never accept
  // this capability from the caller or persist it in the store.
  edit?:{focusOwner:string;workspace:Workspace};
}
let publishing:WeakRef<Publication>|undefined;

// Only the exact frozen request we handed to compareAndSwap has a known
// digest. Deep equality, a copied ID or a caller's freeze cannot mint it.
// An overlapping publication simply makes subsequent lookups miss.
function liveRequest(request:unknown):Publication|undefined{
  const active=publishing?.deref();
  return active&&request===active.request?active:undefined;
}
export function isPublishingHistoryRequest(request:unknown):boolean{
  return !!liveRequest(request);
}

// The storage adapter can diff the very same frozen compact image we
// serialized. A different host, envelope or concurrent publication falls
// back to the full parse. This never accepts an image from a caller.
export function compactImageForStore(serialized:string):Readonly<Envelope>|undefined{
  const current=publishing?.deref();
  if(current&&current.next.serialized===serialized)return current.compact;
  return undefined;
}
function publicationWire(serialized:string){
  const active=publishing?.deref();
  if(active?.compact&&active.next.serialized===serialized)return active.next.wire;
}
export function compactWireBytesForStore(serialized:string):number|undefined{
  return publicationWire(serialized)?.bytes;
}
export function compactWirePartsForStore(serialized:string){
  const wire=publicationWire(serialized);
  if(wire)return snapshotWireParts(wire.parts);
}
export function copyCompactWireForStore(serialized:string,target:Uint8Array):boolean{
  const wire=publicationWire(serialized);
  if(!wire||wire.bytes!==target.byteLength)return false;
  copyHistoryWire(wire.parts,target);
  return true;
}
function expanded(state:State):State{
  const past=historyWindow.expand(state.past);
  return past===state.past?state:{...state,past};
}
interface ReadProof {compactChecksum?:string;}
async function parseState(serialized:string,local=false,proof?:ReadProof):Promise<State>{
  if(typeof serialized!=='string')throw Error('invalid history session envelope');
  const active=publishing?.deref();
  const resident=retained?.deref();
  const known=[active?.base,active?.next,local?resident:undefined,recent?.deref(),resident].find(item=>item?.serialized===serialized);
  if(known)return local?known.state:expanded(known.state);
  const envelope=parseExactJson(serialized,'history session');
  if(!object(envelope)||envelope.format!=='mailuo-workspace-history-session'||![1,2,3].includes(envelope.version as number)||
    typeof envelope.checksum!=='string'||!/^[a-f0-9]{64}$/.test(envelope.checksum)||!object(envelope.state))throw Error('invalid history session envelope');
  if(envelope.checksum!==await digest(canonical(envelope.state)))throw Error('history session checksum mismatch');
  const state=envelope.version===3?transformHistoryStacks(envelope.state,false):envelope.state;
  validateState(state);
  if(envelope.version!==1&&!Array.isArray(state.untrustedRequestIds))throw Error('missing history receipt provenance');
  await checkSnapshot(state.workspace);
  if(proof&&envelope.version===3)proof.compactChecksum=envelope.checksum;
  if(envelope.version!==1)remember(state,serialized);
  return state;
}
async function parse(serialized:string,verifyEntries=false,authority=false,readCheckpoint?:WorkspaceHistoryCheckpointReader):Promise<State>{
  const state=await parseState(serialized);
  return verifyEntries?checkedEntries(state,authority,readCheckpoint):state;
}
async function checkedEntries(state:State,authority:boolean,readCheckpoint?:WorkspaceHistoryCheckpointReader):Promise<State>{
  // A compact history can have many distinct versions of a single row.
  // Their exact text already crossed the session checksum boundary.
  const validateV3=authority?createFrozenWorkspaceValidatorV3():undefined;
  const checks=historyWindow.checks(state.past);
  if(checks)for(const {entry} of checks)await verifyEntry(entry,state.workspaceId,authority,readCheckpoint,validateV3);
  // Both stacks are session-owned. Inspect them in order without
  // constructing another array of the entire undo and redo history.
  for(const stack of [state.past,state.future])for(let i=0;i<stack.length;i++){
    const entry=stack[i]!;
    if(authority&&verifiedSnapshots.has(entry))continue;
    await verifyEntry(entry,state.workspaceId,authority,readCheckpoint,validateV3);
  }
  return state;
}
async function resolveCheckpoint(workspaceId:string,current:Workspace,action:Extract<HistoryAction,{kind:'restore-checkpoint'}>,readCheckpoint?:WorkspaceHistoryCheckpointReader):Promise<Workspace>{
  if(!readCheckpoint)throw Error('checkpoint authority is unavailable');
  const checkpoint=await readCheckpoint(workspaceId,action.checkpointId);
  if(!checkpoint||checkpoint.workspaceId!==workspaceId||checkpoint.checkpointId!==action.checkpointId||checkpoint.digest!==action.checkpointDigest||
    !object(checkpoint.workspace)||checkpoint.workspace.format!=='mailuo-workspace'||checkpoint.workspace.formatVersion!=='0.5.3'||
    checkpoint.workspace.id!==current.id)throw Error('checkpoint is missing, invalid or belongs to another workspace');
  const workspace=clone(checkpoint.workspace);
  if(await digestHistoryCheckpoint(workspaceId,action.checkpointId,workspace)!==action.checkpointDigest)throw Error('checkpoint digest does not match its authoritative content');
  await validateWorkspace(workspace);return workspace;
}
// Only private JSON snapshots reach this point. Neighbouring history entries
// share a workspace by identity, including when a compact session is opened.
const checkedWorkspaces=new WeakSet<Workspace>();
// A cut only needs to read one view and its graph. Only lend the exact
// immutable document that history has already checked, never a lookalike
// supplied by a caller. This is independent of edit or publication authority.
export function checkedHistoryDocumentV3(workspace:Workspace):PortablePackV3|undefined{
  if(!checkedWorkspaces.has(workspace)||!deeplyFrozen.has(workspace)||workspace.formatVersion!=='0.5.3')return;
  assertFrozenJsonData(workspace);
  return workspace as unknown as PortablePackV3;
}
// Only history owns these captured operation arrays. The public batch API
// must still detach a session.workspace even when callers pass a frozen one.
const pendingBatchSources=new WeakMap<object,{source:Workspace;current:Workspace}>();
// These implementations replace edited rows without mutating shared data.
// New commands keep the full source capture until their writes are audited.
const copyOnWriteEdits=new Set(['record.upsert','relation.upsert','source.upsert','topic.edit','topic.outline','topic.extract','branch.copy',
  // Semantic synchronization replaces affected views before cleaning their
  // branch styles. It never writes into the session's checked display arrays.
  'relation.semantic.upsert','relation.semantic.remove',
  'schema.publish','schema.relation.publish','project.preference.canvas-link-type','project.preference.schema-drop-reminder',
  'view.edit','view.style.set','view.style.clear','view.style.rule.set','view.style.rule.remove']);
export function consumeHistoryBatchSource(workspace:unknown,operations:unknown){
  if(!Array.isArray(operations)||!object(workspace))return;
  const pending=pendingBatchSources.get(operations);
  if(!pending||pending.source!==workspace)return;
  pendingBatchSources.delete(operations);
  // Grouped edits are based on the original focus but shared against the
  // current state. Only this private invocation can acquire the finalizer.
  return async (value:Workspace)=>{
    const after=shareJson(pending.current,value) as Workspace;
    await checkSnapshot(after);
    return after;
  };
}
type FrozenValidator=ReturnType<typeof createFrozenWorkspaceValidatorV3>;
async function checkSnapshot(workspace:Workspace,validateV3?:FrozenValidator):Promise<void>{
  if(checkedWorkspaces.has(workspace))return;
  // Entries come from exact JSON or a batch which checked its descriptors
  // before sharing. Freeze the owned snapshot before an async domain check.
  if(workspace.formatVersion==='0.5.3')await (validateV3??validateHistoryWorkspaceV3)(freeze(workspace));
  else await validateWorkspace(workspace,JSON.stringify(workspace));
  checkedWorkspaces.add(workspace);
}
async function verifyEntry(entry:Entry,workspaceId:string,authority=false,readCheckpoint?:WorkspaceHistoryCheckpointReader,validateV3?:FrozenValidator):Promise<void>{
  if(authority&&verifiedSnapshots.has(entry))return;
  // Entries have crossed the exact JSON boundary before verification.
  await checkSnapshot(entry.before,validateV3);
  await checkSnapshot(entry.after,validateV3);
  if(entry.action.kind==='edit'){
    if(!authority){const result=await prepareVersionedWorkspaceBatch(entry.before,entry.action.operations);
      if(result.blocked||!sameValue(result.workspace,entry.after))throw Error('history entry no longer matches its edit');}
  }else if(entry.action.kind==='copy-selection'){
    if(!entry.copyHistory||entry.copyHistory.format!=='mailuo-citation-preserving-copy-history'||entry.copyHistory.version!==1)throw Error('missing or invalid copy history');
    if(!sameValue(entry.copyHistory.plan,entry.action.plan)||!sameValue(entry.copyHistory.before,entry.before)||
      !sameValue(entry.copyHistory.after,entry.after))throw Error('copy history does not match its entry');
    if(!authority){
      const restored=await restoreWorkspaceSelectionCopy(entry.after as VersionedCopyWorkspace,entry.copyHistory,'undo');
      if(!sameValue(restored,entry.before))throw Error('history entry no longer matches its copy');
      const redone=await restoreWorkspaceSelectionCopy(entry.before as VersionedCopyWorkspace,entry.copyHistory,'redo');
      if(!sameValue(redone,entry.after))throw Error('history entry no longer matches its copy');
    }
  }
  else{const checkpoint=await resolveCheckpoint(workspaceId,entry.before,entry.action,readCheckpoint);
    if(!sameValue(checkpoint,entry.after))throw Error('history entry does not match its authoritative checkpoint');}
  for(const future of entry.displacedFuture??[])await verifyEntry(future,workspaceId,authority,readCheckpoint,validateV3);
  if(entry.action.kind!=='restore-checkpoint'&&(!entry.displacedFuture||entry.displacedFuture.every(item=>verifiedSnapshots.has(item))))
    verifiedSnapshots.add(entry);
}

/** Called only by a host after reading its own authoritative pre-upgrade pair. */
export async function prepareTrustedE7HistoryMigration(serialized:string,readCheckpoint?:WorkspaceHistoryCheckpointReader,importedRequestIds:readonly string[]=[]):Promise<string>{
  const original=parseExactJson(serialized,'history session');
  if(!object(original)||original.version!==1)throw Error('expected an unversioned published history');
  const state={...await parse(serialized,true,true,readCheckpoint)};
  if(new Set(importedRequestIds).size!==importedRequestIds.length||importedRequestIds.some(id=>!state.receipts.some(receipt=>receipt.requestId===id)))
    throw Error('invalid imported history receipts');
  state.untrustedRequestIds=[...importedRequestIds];
  delete state.activeGroupId;
  delete state.activeGroupOwner;
  return serialize(state);
}

/** Preserve the default store's v2 byte and CLI inspection contract when a
 * project has most recently been edited by the compact local service. */
export async function expandStoredHistory(serialized:string):Promise<string>{
  return serialize(await parseState(serialized));
}

/** Grouped field plans use the verified baseline, not the wire encoding. */
export async function activeEditBaseline(serialized:string):Promise<Workspace>{
  const state=await parseState(serialized,true);
  const entry=state.past.at(-1);
  if(!state.activeGroupId||!entry)throw Error('history group is no longer current');
  return clone(entry.before);
}

// A host can inspect its own authenticated sessions without re-encoding
// history. Look up the private capture, never a caller-supplied digest.
const sessionReaders=new WeakMap<WorkspaceHistoryApi,{
  capture:(session:WorkspaceSession)=>CapturedSession;
  focusOwner:string;
}>();
function readerFor(api:WorkspaceHistoryApi){
  const reader=sessionReaders.get(api);
  if(!reader)throw Error('invalid or foreign workspace history API');
  return reader;
}
export function digestWorkspaceSession(api:WorkspaceHistoryApi,session:WorkspaceSession):Promise<string>{
  const {state,serialized}=readerFor(api).capture(session);
  return sessionDigest(state,serialized);
}
export function activeEditBaselineForSession(api:WorkspaceHistoryApi,session:WorkspaceSession,groupId:string,revision:number):Readonly<Workspace>|undefined{
  const {capture,focusOwner}=readerFor(api);
  const {state}=capture(session);
  if(!nonempty(groupId))throw Error('invalid history request action');
  if(!safeRevision(revision)||revision!==state.revision||session.revision!==state.revision||session.workspaceId!==state.workspaceId)
    throw Error('history request workspace or revision is invalid');
  const entry=state.past.at(-1);
  if(state.activeGroupId!==groupId||state.activeGroupOwner!==focusOwner||entry?.action.kind!=='edit'||
    entry.action.groupId!==groupId||state.future.length!==0)return;
  // A cancel preview checks this before returning; preserve its errors for
  // unknown reminder data even though planning uses the unmodified baseline.
  retainSchemaReminder(entry.before,state.workspace);
  return freeze(entry.before);
}

// Verification can span thousands of asynchronous digests. Keep its private
// capture alive until this particular read has checked its record and budget.
// A global "last read" hint may already have been replaced or collected.
export async function inspectHistoryForStore(serialized:string,readCheckpoint?:WorkspaceHistoryCheckpointReader){
  const proof:ReadProof={};
  const state=await checkedEntries(await parseState(serialized,false,proof),true,readCheckpoint);
  const result=await inspection(state,serialized,true);
  return {
    inspection:result,
    pin:(budget:number)=>pinCapture({state,serialized},budget),
    // A plain exported record has no separate journal image. Use the
    // already verified checksum only to reconstruct the candidate, then
    // require its full ordered encoding to equal the original string.
    prepareImage(checksum:unknown=proof.compactChecksum){
      const capture={state,serialized},image=restoreImage(capture,checksum,true);
      if(image)return {image,pin:(budget:number)=>pinCapture(capture,budget,undefined,image,true)};
    },
  };
}

/** Authority is supplied by the host's own storage, never by a HistoryAction. */
export async function inspectTrustedWorkspaceHistorySession(serialized:string,readCheckpoint?:WorkspaceHistoryCheckpointReader):Promise<WorkspaceHistoryInspection>{
  return (await inspectHistoryForStore(serialized,readCheckpoint)).inspection;
}
async function applyAction(state:State,action:HistoryAction,focusOwner?:string,readCheckpoint?:WorkspaceHistoryCheckpointReader,preparedWorkspace?:Workspace):Promise<{state:State;changes:unknown[]}>{
  // Entries are private snapshots. Only the active tail or the entry moving
  // between stacks may change. Keep the input untouched even if planning fails.
  const pop=action.kind==='undo'||action.kind==='edit'&&!!action.cancelGroup;
  const next={...state,past:historyWindow.fork(state.past,pop),future:state.future.slice()};
  if(action.kind==='edit'&&action.groupId&&!nonempty(focusOwner))throw Error('history focus owner is missing');
  if(action.kind==='undo'||action.kind==='redo'){
    delete next.activeGroupId;
    delete next.activeGroupOwner;
    const from=action.kind==='undo'?next.past:next.future,to=action.kind==='undo'?next.future:next.past;
    const entry=from[from.length-1];
    if(!entry)throw Error(`no ${action.kind} history`);
    const expected=action.kind==='undo'?entry.after:entry.before;
    if(!sameHistoryWorkspace(next.workspace,expected))throw Error('history baseline changed');
    await verifyEntry(entry,state.workspaceId,true,readCheckpoint);
    from.pop();
    // A reverted focus can only be cancelled while it is the active edit. Once
    // undone, its former redo branch is no longer reachable and must not be
    // nested inside future branches on subsequent edits.
    const moved={...entry};
    if(action.kind==='undo')delete moved.displacedFuture;
    to.push(moved);next.workspace=retainSchemaReminder(action.kind==='undo'?entry.before:entry.after,next.workspace);
    return {state:next,changes:[]};
  }
  const previous=next.past.at(-1),sameGroup=action.kind==='edit'&&action.groupId&&next.activeGroupId===action.groupId&&next.activeGroupOwner===focusOwner&&previous?.action.kind==='edit'&&
    previous.action.groupId===action.groupId&&next.future.length===0;
  if(action.kind==='edit'&&action.cancelGroup){
    if(!sameGroup||!previous)throw Error('history group is no longer current');
    next.past.pop();next.workspace=retainSchemaReminder(previous.before,next.workspace);next.future=[...previous.displacedFuture??[]];delete next.activeGroupId;delete next.activeGroupOwner;
    return {state:next,changes:[{kind:'cancel-edit-group'}]};
  }
  let after:Workspace,changes:unknown[],copyHistory:CitationPreservingCopyHistory|undefined;
  let checkedBatch=false,ownedChanges=false;
  if(action.kind==='edit'){
    if(preparedWorkspace){
      // Only verification supplies this result. It independently rebuilds
      // the history stacks and receipts, and never consumes a changes list.
      after=preparedWorkspace;changes=[];
    }else{
      const source=sameGroup&&previous?previous.before:next.workspace;
      if(source.formatVersion==='0.5.3'&&checkedWorkspaces.has(source)&&deeplyFrozen.has(source)&&
        Array.isArray(action.operations)&&action.operations.every(op=>object(op)&&typeof op.type==='string'&&copyOnWriteEdits.has(op.type))){
        // The operations came from captureJson, never from the caller.
        // Reuse that exact private capture for the batch and frozen preview.
        pendingBatchSources.set(freeze(action.operations),{source,current:next.workspace});
      }
      const result=await prepareVersionedWorkspaceBatch(source,action.operations);
      if(result.blocked)throw Error('history preview has unresolved blockers');
      // Only a result returned directly to this private call is eligible.
      // The private finalizer already shared and checked the final snapshot.
      // Other batch results still require a check after structural sharing.
      checkedBatch=validatedBatchOutput(result);
      after=result.workspace;changes=result.changes;
      // Returned only by our private finalizer. The changes and their input
      // belong to this call and the plan is deeply frozen before it escapes.
      ownedChanges=checkedBatch&&checkedWorkspaces.has(after)&&deeplyFrozen.has(after);
    }
  }else if(action.kind==='copy-selection'){
    const result=await commitWorkspaceSelectionCopy(next.workspace as VersionedCopyWorkspace,action.plan as CitationPreservingCopyPlan);
    after=result.workspace as Workspace;copyHistory=result.history;
    requireJsonValue(copyHistory,'copy history');
    changes=[{kind:'copy-selection',plan:clone(action.plan)}];
  }else{
    after=await resolveCheckpoint(state.workspaceId,next.workspace,action,readCheckpoint);
    changes=[{kind:'restore-checkpoint',checkpointId:action.checkpointId,resourceDiagnostics:diagnoseCheckpointCitationResources(after)}];
  }
  if(!preparedWorkspace&&!(checkedBatch&&checkedWorkspaces.has(after)))after=shareJson(next.workspace,after) as Workspace;
  if(sameValue(after,next.workspace))throw Error('history action made no change');
  if(checkedBatch)await checkSnapshot(after);
  else if(!preparedWorkspace){
    await validateWorkspace(after);
    checkedWorkspaces.add(after);
  }
  const storedAction=mapActionValues(action,after,shareJson,true) as Entry['action'];
  if(action.kind==='edit'&&sameGroup&&previous){
    next.past[next.past.length-1]={...previous,action:storedAction,after};
  }else{
    const entry:Entry={action:storedAction,before:next.workspace,after,...(copyHistory?{copyHistory}:{}),
      ...(action.kind==='edit'&&action.groupId&&next.future.length?{displacedFuture:next.future}:{})};
    next.past.push(entry);
  }
  next.future=[];next.workspace=after;
  if(action.kind==='edit'&&action.groupId){next.activeGroupId=action.groupId;next.activeGroupOwner=focusOwner;}
  else{delete next.activeGroupId;delete next.activeGroupOwner;}
  return {state:next,changes:ownedChanges?changes:clone(changes)};
}
// Session/inspection workspaces are deeply read-only by contract. Freeze
// private snapshots in place, visiting each shared subtree once. A caller's
// shallow Object.freeze is never sufficient proof of deep immutability.
const deeplyFrozen=new WeakSet<object>();
function frozenPayload(state:State){
  const payload=packHistory(state);
  payload.past=historyWindow.pack(state.past,payload.past);
  // transformStack allocates both dense lists. Walk them directly so a
  // long history does not allocate another full array via Object.values.
  // Ordinary JSON and extension containers still use the generic traversal.
  for(const items of [payload.past,payload.future]){
    for(let i=0;i<items.length;i++)freeze(items[i]);
    Object.freeze(items);deeplyFrozen.add(items);
  }
  return freeze(payload);
}
function freeze<T>(value:T):T{
  if(value&&typeof value==='object'&&!deeplyFrozen.has(value)){
    for(const child of Object.values(value))freeze(child);
    Object.freeze(value);deeplyFrozen.add(value);
  }
  return value;
}

// A state can have multiple wire representations. Require the exact same
// immutable string before reusing its SHA-256. No process-wide list of sessions.
type SessionDigest={serialized:string;value:string|Promise<string>};
const sessionDigests=new WeakMap<State,SessionDigest>();
function rememberDigest(state:State,entry:SessionDigest){
  sessionDigests.set(state,entry);
  // A stale or rejected publication may never request an inspection.
  // Retain only the completed value, and drop failed work by identity.
  if(typeof entry.value!=='string')void entry.value.then(value=>{entry.value=value;},()=>{
    if(sessionDigests.get(state)===entry)sessionDigests.delete(state);
  });
}
async function sessionDigest(state:State,serialized:string):Promise<string>{
  const known=sessionDigests.get(state);
  if(known?.serialized===serialized)return known.value;
  const value=await digest(serialized);
  sessionDigests.set(state,{serialized,value});
  return value;
}

async function inspection(state:State,serialized:string,authority=false):Promise<WorkspaceHistoryInspection>{
  return freeze({workspaceId:state.workspaceId,revision:state.revision,workspace:state.workspace,
    canUndo:state.past.length>0,canRedo:state.future.length>0,digest:await sessionDigest(state,serialized),receipts:state.receipts,
    untrustedRequestIds:authority?(state.untrustedRequestIds??[]):state.receipts.map(item=>item.requestId)});
}

/** Validate a cache and replay its entries; the digest is an integrity check, not authorization. */
export async function inspectWorkspaceHistorySession(serialized:string,readCheckpoint?:WorkspaceHistoryCheckpointReader):Promise<WorkspaceHistoryInspection>{
  return inspection(await parse(serialized,true,false,readCheckpoint),serialized);
}

/** A new store cannot accept imported receipts as evidence of a local commit. */
export async function inspectCurrentHistoryForCreate(serialized:string):Promise<WorkspaceHistoryInspection>{
  // parse() checks the full envelope and rejects duplicate keys. Only
  // noncanonical headers need a separate version probe.
  if(typeof serialized!=='string'||!serialized.startsWith('{"format":"mailuo-workspace-history-session","version":2,')){
    const envelope=parseExactJson(serialized,'history session');
    if(!object(envelope)||envelope.version!==2)throw Error('new history store requires current history format');
  }
  const state=await parse(serialized,true);
  if(state.receipts.some(item=>!state.untrustedRequestIds?.includes(item.requestId)))throw Error('new history store cannot claim local receipts');
  return inspection(state,serialized);
}

/** Verify that one complete request produces exactly this successor before an atomic host publication. */
export async function verifyWorkspaceHistoryTransition(currentSerialized:string,nextSerialized:string,request:HistoryRequest,readCheckpoint?:WorkspaceHistoryCheckpointReader,focusOwner?:string):
  Promise<{readonly current:WorkspaceHistoryInspection;readonly next:WorkspaceHistoryInspection}>{
  const known=liveRequest(request);
  const {text:requestText,captured:saved}=known
    ?{text:undefined,captured:known.request}:captureJson(request,'history request');
  const active=publishing?.deref();
  const local=!!active&&active.base.serialized===currentSerialized&&active.next.serialized===nextSerialized;
  // An authoritative checkpoint can await another document's publication.
  // Capture the exact pair once, before any await, and verify both stacks.
  const current=local?await checkedEntries(active.base.state,true,readCheckpoint):await parse(currentSerialized,true,true,readCheckpoint);
  const next=local?await checkedEntries(active.next.state,true,readCheckpoint):await parse(nextSerialized,true,true,readCheckpoint);
  if(!object(saved)||saved.workspaceId!==current.workspaceId||!nonempty(saved.requestId)||
    !safeRevision(saved.expectedRevision)||saved.expectedRevision!==current.revision)throw Error('invalid history transition request');
  validateAction(saved.action);
  if(findHistoryReceipt(current.receipts,saved.requestId))throw Error('history request ID already exists');
  // Bind both exact envelopes and the whole request, including extension
  // fields, opaque JSON key order and the focus owner. A different publication
  // follows the normal path. Checkpoints and copies always resolve afresh.
  const reusable=active?.edit&&active.base.state===current&&active.next.state===next&&
    active.base.serialized===currentSerialized&&active.next.serialized===nextSerialized&&
    active.edit.focusOwner===focusOwner&&(active.request===saved||JSON.stringify(active.request)===requestText)
    ?active.edit.workspace:undefined;
  const requestDigest=known?.requestDigest??await digest(canonical(saved));
  const applied=await applyAction(current,saved.action,focusOwner,readCheckpoint,reusable);
  applied.state.revision++;
  applied.state.receipts=appendReceipt(applied.state.receipts,{requestId:saved.requestId,requestDigest,committedRevision:applied.state.revision});
  if((!known&&requireJsonValue(request,'history request')!==requestText)||!historyWindow.samePrefix(applied.state.past,next.past)||
    !sameValue(applied.state,next))throw Error('history transition does not match the complete request');
  const [before,after]=await Promise.all([inspection(current,currentSerialized,true),inspection(next,nextSerialized,true)]);
  if(!known&&JSON.stringify(request)!==requestText)throw Error('history request changed during verification');
  return {current:before,next:after};
}

/** This store is authoritative only for callers sharing this JavaScript instance. */
export function createInMemoryWorkspaceHistoryStore():WorkspaceHistoryStore{
  const records=new Map<string,{state:State;serialized:string}>();
  return {
    async read(workspaceId){const current=records.get(workspaceId);return current?{revision:current.state.revision,serialized:current.serialized}:undefined;},
    async create(workspaceId,serialized){
      await inspectCurrentHistoryForCreate(serialized);const state=await parse(serialized);
      if(state.workspaceId!==workspaceId)throw Error('history workspace identity mismatch');
      if(records.has(workspaceId))throw Error('history workspace already exists');
      records.set(workspaceId,{state,serialized});
    },
    async compareAndSwap(input){
      requireJsonValue(input,'history publication');
      const saved=clone(input);
      if(saved.request.workspaceId!==saved.workspaceId||saved.request.requestId!==saved.requestId||
        saved.request.expectedRevision!==saved.expectedRevision||saved.requestDigest!==await digestHistoryRequest(saved.request))
        throw Error('invalid history publication request');
      const unchanged=()=>{if(!sameValue(input,saved))throw Error('history publication changed during validation');};
      for(;;){
        const current=records.get(saved.workspaceId);
        if(!current)throw Error('history workspace is unavailable');
        const actualDigest=await digest(current.serialized);
        if(records.get(saved.workspaceId)!==current)continue;
        unchanged();
        const receipt=findHistoryReceipt(current.state.receipts,saved.requestId);
        if(receipt&&current.state.untrustedRequestIds?.includes(saved.requestId))return {status:'result-unknown',currentSerialized:current.serialized};
        if(receipt)return receipt.requestDigest===saved.requestDigest?
          {status:'replayed',committedRevision:receipt.committedRevision,currentSerialized:current.serialized}:
          {status:'request-conflict',currentSerialized:current.serialized};
        if(current.state.revision!==saved.expectedRevision||actualDigest!==saved.expectedDigest)
          return {status:'stale',currentSerialized:current.serialized};
        await verifyWorkspaceHistoryTransition(current.serialized,saved.nextSerialized,saved.request,undefined,saved.focusOwner);
        const next=await parse(saved.nextSerialized);
        if(records.get(saved.workspaceId)!==current)continue;
        unchanged();
        records.set(saved.workspaceId,{state:next,serialized:saved.nextSerialized});
        return {status:'committed',committedRevision:next.revision,currentSerialized:saved.nextSerialized};
      }
    },
  };
}

export class HistoryBaselineChanged extends Error {
  constructor(){super('history preview is stale: revision or baseline changed');}
}

/** A host must provide its own atomic store to coordinate independent browser or CLI processes. */
export function createWorkspaceHistoryApi(store:WorkspaceHistoryStore=createInMemoryWorkspaceHistoryStore()):WorkspaceHistoryApi{
  const sessions=new WeakMap<WorkspaceSession,CapturedSession>(),plans=new WeakMap<PreparedHistoryAction,CapturedPlan>();
  // A load and the following preparation may share a store read. This is
  // not session state and never travels in a request or serialized history.
  const reads=new WeakMap<WorkspaceSession,object>();
  const focusOwner=crypto.randomUUID();
  function makeSession(state:State,serialized:string):WorkspaceSession{
    const session:WorkspaceSession=freeze({workspaceId:state.workspaceId,revision:state.revision,workspace:state.workspace,
      canUndo:state.past.length>0,canRedo:state.future.length>0});
    sessions.set(session,remember(state,serialized));return session;
  }
  function captured(session:WorkspaceSession):CapturedSession{
    const found=sessions.get(session);if(!found)throw Error('invalid or foreign workspace session');return found;
  }
  async function current(workspaceId:string,baseline?:CapturedSession,hint?:object,requestId?:string){
    const reused=hint&&store.reuseRead?.(workspaceId,hint,requestId);
    const stored=reused??await store.read(workspaceId);
    if(!stored)throw Error('history workspace is unavailable');
    const state=baseline?.serialized===stored.serialized?baseline.state:await parseState(stored.serialized,!!store.compactHistory);
    if(state.workspaceId!==workspaceId||state.revision!==stored.revision)throw Error('history store returned an invalid session');
    return {state,serialized:stored.serialized,read:reused?hint:stored};
  }
  const api:WorkspaceHistoryApi={
    async startWorkspaceSession(workspaceId,workspace){
      if(!nonempty(workspaceId))throw Error('invalid workspace identity');
      const {text,captured:initial}=captureJson(workspace,'workspace');
      const state:State={workspaceId,revision:0,workspace:initial as Workspace,past:[],future:[],receipts:[],untrustedRequestIds:[]};
      const compact=!!store.compactHistory&&object(initial)&&initial.formatVersion==='0.5.3';
      if(compact){
        // Validate the exact private tree the first edit will share. The
        // genesis envelope stays v2, but its canonical checksum can retain
        // the same bounded row fragments as subsequent compact commits.
        await validateHistoryWorkspaceV3(freeze(state).workspace);
      }else await validateWorkspace(initial,text);
      checkedWorkspaces.add(state.workspace);
      const serialized=JSON.stringify(await sessionEnvelope(state,{fragments:compact}));
      if(compact&&!('toJSON' in Array.prototype||'toJSON' in Object.prototype)){
        // The store can inspect these exact bytes through the ordinary weak
        // capture. No session escapes a failed, incomplete or conflicting create.
        const session=makeSession(state,serialized);
        await store.create(workspaceId,serialized);
        return session;
      }
      await store.create(workspaceId,serialized);
      return makeSession(state,serialized);
    },
    async loadWorkspaceSession(workspaceId,inspection){
      const found=await current(workspaceId,undefined,inspection);
      const session=makeSession(found.state,found.serialized);
      if(store.reuseRead&&found.read)reads.set(session,found.read);
      return session;
    },
    async prepareHistoryAction(session,request){
      const base=captured(session),{captured:input}=captureJson(request,'history request');
      if(!object(request)||request.workspaceId!==base.state.workspaceId||!nonempty(request.requestId)||
        !safeRevision(request.expectedRevision))throw Error('history request workspace or revision is invalid');
      validateAction(request.action);
      // A full display setting often replaces just one layer or position.
      // Compare the detached capture with the validated session before
      // staging. Keep incoming key order, including intermediate settings.
      // The original request stays mutable and is checked again after await.
      const saved=base.state.workspace.formatVersion==='0.5.3'&&input.action.kind==='edit'?
        {...input,action:mapActionValues(input.action,base.state.workspace,(prior,value)=>{
          const shared=freeze(shareJson(prior,value));
          assertFrozenJsonData(shared);
          return shared;
        }) as HistoryAction}:input;
      const requestDigest=await digest(canonical(saved));
      const receipt=findHistoryReceipt(base.state.receipts,saved.requestId);
      if(receipt){
        if(base.state.untrustedRequestIds?.includes(saved.requestId))throw Error('历史请求结果未知，未重复执行；请检查原项目记录');
        if(receipt.requestDigest!==requestDigest)throw Error('history request ID was reused with different content');
        if(!sameValue(request,saved))throw Error('history request changed during preview');
        const replay:PreparedHistoryAction={workspaceId:saved.workspaceId,baseRevision:saved.expectedRevision,
          requestId:saved.requestId,action:saved.action,changes:[]};
        plans.set(replay,{base,request:saved,requestDigest});return freeze(replay);
      }
      if(saved.expectedRevision!==base.state.revision)throw Error('history request workspace or revision is invalid');
      const result=await applyAction(base.state,saved.action,focusOwner,store.readCheckpoint?.bind(store));
      if(!sameValue(request,saved))throw Error('history request changed during preview');
      const plan:PreparedHistoryAction={workspaceId:saved.workspaceId,baseRevision:saved.expectedRevision,requestId:saved.requestId,
        action:saved.action,changes:result.changes};
      // A pure edit's preview has already produced the entire successor.
      // Reserve a private reference only for that plan's lifetime. Undo,
      // redo, copies and checkpoint restores still recheck at commit.
      plans.set(plan,{base,request:saved,requestDigest,
        ...(saved.action.kind==='edit'?{edit:result.state}:{})});
      return freeze(plan);
    },
    async commitHistoryAction(session,prepared,inspection):Promise<HistoryCommitResult>{
      const supplied=captured(session),plan=plans.get(prepared);
      // Only the deeply frozen object we returned can address the private
      // plan in this API's WeakMap. A copy cannot inherit its authority.
      if(!plan)throw Error('history preview or request changed');
      if(supplied.state.workspaceId!==plan.base.state.workspaceId)throw Error('history workspace identity changed');
      const capturedPreview=prepared;
      const hint=inspection??(supplied===plan.base?reads.get(session):undefined);
      reads.delete(session);
      const authority=await current(plan.base.state.workspaceId,plan.base,hint,capturedPreview.requestId);
      const previous=findHistoryReceipt(authority.state.receipts,capturedPreview.requestId);
      const baseDigest=await sessionDigest(plan.base.state,plan.base.serialized);
      if(previous){
        const replay=await store.compareAndSwap({workspaceId:capturedPreview.workspaceId,expectedRevision:capturedPreview.baseRevision,
          expectedDigest:baseDigest,requestId:capturedPreview.requestId,requestDigest:plan.requestDigest,request:clone(plan.request),nextSerialized:authority.serialized,focusOwner});
        if(replay.status==='request-conflict')throw Error('history request ID was reused with different content');
        if(replay.status==='result-unknown')throw Error('历史请求结果未知，未重复执行；请检查原项目记录');
        if(replay.status!=='replayed')throw Error('history request replay is stale');
        const state=replay.currentSerialized===authority.serialized?authority.state:
          await parseState(replay.currentSerialized,!!store.compactHistory);
        return {session:makeSession(state,replay.currentSerialized),receipt:{requestId:capturedPreview.requestId,committedRevision:replay.committedRevision,replayed:true}};
      }
      if(supplied.state.revision!==capturedPreview.baseRevision||authority.state.revision!==capturedPreview.baseRevision||
        authority.serialized!==plan.base.serialized)throw new HistoryBaselineChanged();
      let candidate=plan.edit;
      if(!candidate){
        const applied=await applyAction(plan.base.state,plan.request.action,focusOwner,store.readCheckpoint?.bind(store));
        if(!sameValue(applied.changes,capturedPreview.changes))throw Error('history preview changed');
        candidate=applied.state;
      }
      const revision=candidate.revision+1,compact=store.compactHistory;
      const successor:State={...candidate,revision,receipts:appendReceipt(candidate.receipts,
        {requestId:capturedPreview.requestId,requestDigest:plan.requestDigest,committedRevision:revision},compact)};
      const {envelope,next}=await prepareSuccessor(successor,plan.base,compact);
      const nextSerialized=next.serialized;
      const publication:Publication={base:plan.base,next,
        request:freeze(plan.request),requestDigest:plan.requestDigest,
        ...(envelope.version===3?{compact:Object.freeze(envelope)}:{}),
        ...(plan.request.action.kind==='edit'&&!plan.request.action.cancelGroup&&plan.edit?
          {edit:{focusOwner,workspace:plan.edit.workspace}}:{})};
      publishing=new WeakRef(publication);
      let result;
      try{
        result=await store.compareAndSwap({workspaceId:capturedPreview.workspaceId,expectedRevision:capturedPreview.baseRevision,
          expectedDigest:baseDigest,requestId:capturedPreview.requestId,requestDigest:plan.requestDigest,request:publication.request,nextSerialized,focusOwner});
      }finally{
        if(publishing?.deref()===publication)publishing=undefined;
      }
      if(result.status==='stale')throw new HistoryBaselineChanged();
      if(result.status==='request-conflict')throw Error('history request ID was reused with different content');
      if(result.status==='result-unknown')throw Error('历史请求结果未知，未重复执行；请检查原项目记录');
      if(!('committedRevision' in result))throw Error('invalid history store response');
      const pinned=compact?retained?.deref():undefined;
      const state=pinned?.serialized===result.currentSerialized?pinned.state:
        result.currentSerialized===nextSerialized?successor:await parse(result.currentSerialized);
      return {session:makeSession(state,result.currentSerialized),receipt:{requestId:capturedPreview.requestId,
        committedRevision:result.committedRevision,replayed:result.status==='replayed'}};
    },
    serializeWorkspaceSession(session){return captured(session).serialized;},
    async restoreWorkspaceSession(serialized){
      const parsed=await parse(serialized),existing=await store.read(parsed.workspaceId);
      if(!existing){
        const parsedCurrent=await parse(serialized,true,false,store.readCheckpoint?.bind(store)),normalized=await normalizeCurrentImport(parsedCurrent),state=await parse(normalized,true,false,store.readCheckpoint?.bind(store));
        try{await store.create(state.workspaceId,normalized);}catch(error){
          const raced=await store.read(state.workspaceId);if(!raced||raced.serialized!==normalized)throw error;
        }
        return makeSession(state,normalized);
      }
      if(existing.serialized!==serialized||existing.revision!==parsed.revision)throw Error('history cache is stale: authoritative session changed');
      const state=await parse(serialized,true,true,store.readCheckpoint?.bind(store));
      return makeSession(state,serialized);
    },
  };
  sessionReaders.set(api,{capture:captured,focusOwner});
  return api;
}
