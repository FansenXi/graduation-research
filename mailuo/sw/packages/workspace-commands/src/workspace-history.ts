import {decodeWorkspaceVersioned,importWorkspaceJson,parseExactJson} from '../../package-io/src/index.js';
import {commitWorkspaceSelectionCopy,restoreWorkspaceSelectionCopy,type CitationPreservingCopyPlan,type CitationPreservingCopyHistory,
  type VersionedCopyWorkspace} from './copy-citation-transaction.js';
import {prepareVersionedWorkspaceBatch,requireJsonValue} from './versioned-batch.js';
import {sameValue} from './value-equality.js';
import type {HistoryAction,HistoryCommitResult,HistoryRequest,PreparedHistoryAction,WorkspaceHistoryApi,
  WorkspaceHistoryInspection,WorkspaceHistoryStore,WorkspaceSession} from './history-contract.js';

type Workspace=Record<string,unknown>;
interface Entry {action:Extract<HistoryAction,{kind:'edit'|'copy-selection'}>;before:Workspace;after:Workspace;copyHistory?:CitationPreservingCopyHistory;
  displacedFuture?:Entry[];}
interface StoredReceipt {requestId:string;requestDigest:string;committedRevision:number;}
interface State {workspaceId:string;revision:number;workspace:Workspace;past:Entry[];future:Entry[];receipts:StoredReceipt[];}
interface Envelope {format:'mailuo-workspace-history-session';version:1;state:State;checksum:string;}
interface CapturedSession {state:State;serialized:string;}
interface CapturedPlan {publicPlan:PreparedHistoryAction;base:CapturedSession;request:HistoryRequest;requestDigest:string;}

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
function sameHistoryWorkspace(a:Workspace,b:Workspace):boolean{return sameValue(withoutSchemaReminder(a),withoutSchemaReminder(b));}
function retainSchemaReminder(target:Workspace,current:Workspace):Workspace{
  const existing=current.mailuoEditorPreferences,prior=target.mailuoEditorPreferences;
  const recognized=(value:unknown)=>object(value)&&value.format==='mailuo-editor-preferences'&&value.version===1;
  if(existing!==undefined&&!recognized(existing)){
    if(!sameValue(existing,prior))throw Error('项目提醒设置包含无法识别的数据，无法安全撤销或重做');
    return clone(target);
  }
  if(prior!==undefined&&!recognized(prior))throw Error('项目提醒设置包含无法识别的数据，无法安全撤销或重做');
  const result=clone(target),value=object(existing)?existing.schemaDropReminderDisabled:undefined;
  if(value!==undefined&&typeof value!=='boolean')throw Error('项目提醒设置无效，无法安全撤销或重做');
  const restored:Record<string,unknown>=object(prior)?{...prior}:{format:'mailuo-editor-preferences',version:1};
  if(value===undefined)delete restored.schemaDropReminderDisabled;else restored.schemaDropReminderDisabled=value;
  if(Object.keys(restored).length===2)delete result.mailuoEditorPreferences;else result.mailuoEditorPreferences=restored;
  return result;
}
function canonical(value:unknown):string{
  if(Array.isArray(value))return `[${value.map(canonical).join(',')}]`;
  if(object(value))return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
async function digest(value:string):Promise<string>{
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function serialize(state:State):Promise<string>{
  requireJsonValue(state,'history session');
  const envelope:Envelope={format:'mailuo-workspace-history-session',version:1,state,checksum:await digest(canonical(state))};
  return JSON.stringify(envelope);
}
async function validateWorkspace(workspace:unknown):Promise<void>{
  const text=requireJsonValue(workspace);
  if(object(workspace)&&workspace.format==='mailuo-workspace'&&workspace.formatVersion==='0.5.1'){
    importWorkspaceJson(text,'local.workspace');return;
  }
  await decodeWorkspaceVersioned(text);
}
function validateAction(value:unknown):asserts value is HistoryAction{
  if(!object(value)||!['edit','copy-selection','undo','redo'].includes(String(value.kind)))throw Error('invalid history request action');
  const allowed=value.kind==='edit'?['kind','operations','groupId','cancelGroup']:value.kind==='copy-selection'?['kind','plan']:['kind'];
  if(Object.keys(value).some(key=>!allowed.includes(key))||
    value.kind==='edit'&&(!Array.isArray(value.operations)||value.groupId!==undefined&&!nonempty(value.groupId)||
      value.cancelGroup!==undefined&&(value.cancelGroup!==true||!nonempty(value.groupId)||value.operations.length!==0))||value.kind==='copy-selection'&&!object(value.plan))
    throw Error('invalid history request action');
}

/** Hash the complete JSON request using the same canonical form as stored receipts. */
export async function digestHistoryRequest(request:unknown):Promise<string>{
  requireJsonValue(request,'history request');
  if(!object(request)||!nonempty(request.workspaceId)||!nonempty(request.requestId)||!safeRevision(request.expectedRevision))
    throw Error('invalid history request workspace, revision or request ID');
  validateAction(request.action);
  const captured=clone(request),result=await digest(canonical(captured));
  requireJsonValue(request,'history request');
  if(!sameValue(request,captured))throw Error('history request changed during digest');
  return result;
}
function validateState(value:unknown):asserts value is State{
  if(!object(value)||!nonempty(value.workspaceId)||!safeRevision(value.revision)||!object(value.workspace)||
    !Array.isArray(value.past)||!Array.isArray(value.future)||!Array.isArray(value.receipts))throw Error('invalid history session');
  const state=value as unknown as State;
  if(state.receipts.length!==state.revision)throw Error('invalid history session receipts');
  const ids=new Set<string>(),revisions=new Set<number>();
  for(const item of state.receipts){
    if(!object(item)||!nonempty(item.requestId)||typeof item.requestDigest!=='string'||!/^[a-f0-9]{64}$/.test(item.requestDigest)||
      !safeRevision(item.committedRevision)||item.committedRevision<1||item.committedRevision>state.revision||
      ids.has(item.requestId)||revisions.has(item.committedRevision))throw Error('invalid history session receipt');
    ids.add(item.requestId);revisions.add(item.committedRevision);
  }
  function validateEntry(entry:Entry,depth=0){
    if(depth>100)throw Error('invalid nested history entry');
    if(!object(entry)||!object(entry.before)||!object(entry.after))throw Error('invalid history entry');
    validateAction(entry.action);
    if(entry.action.kind!=='edit'&&entry.action.kind!=='copy-selection')throw Error('invalid history entry action');
    if(entry.action.kind==='edit'&&entry.action.cancelGroup)throw Error('invalid grouped history entry');
    if(entry.action.kind==='copy-selection'&&!object(entry.copyHistory))throw Error('invalid copy history entry');
    if(entry.displacedFuture!==undefined){
      if(entry.action.kind!=='edit'||!entry.action.groupId||!Array.isArray(entry.displacedFuture))throw Error('invalid grouped history future');
      let cursor=entry.before;
      for(const future of [...entry.displacedFuture].reverse()){
        validateEntry(future,depth+1);if(!sameHistoryWorkspace(cursor,future.before))throw Error('invalid grouped history future baseline');cursor=future.after;
      }
    }
  }
  for(const entry of [...state.past,...state.future])validateEntry(entry);
  let cursor:Workspace|undefined;
  for(const entry of state.past){
    if(cursor&&!sameHistoryWorkspace(cursor,entry.before))throw Error('history entries are not contiguous');
    cursor=entry.after;
  }
  if(cursor&&!sameHistoryWorkspace(cursor,state.workspace))throw Error('history baseline changed');
  cursor=state.workspace;
  for(const entry of [...state.future].reverse()){
    if(!sameHistoryWorkspace(cursor,entry.before))throw Error('redo history baseline changed');
    cursor=entry.after;
  }
}
async function parse(serialized:string,verifyEntries=false):Promise<State>{
  const envelope=parseExactJson(serialized,'history session');
  if(!object(envelope)||envelope.format!=='mailuo-workspace-history-session'||envelope.version!==1||
    typeof envelope.checksum!=='string'||!/^[a-f0-9]{64}$/.test(envelope.checksum))throw Error('invalid history session envelope');
  requireJsonValue(envelope.state,'history session');
  if(envelope.checksum!==await digest(canonical(envelope.state)))throw Error('history session checksum mismatch');
  validateState(envelope.state);
  await validateWorkspace(envelope.state.workspace);
  if(verifyEntries){
    for(const entry of [...envelope.state.past,...envelope.state.future]){
      await validateWorkspace(entry.before);
      await validateWorkspace(entry.after);
      await verifyEntry(entry);
    }
  }
  return envelope.state;
}
async function verifyEntry(entry:Entry):Promise<void>{
  if(entry.action.kind==='edit'){
    const result=await prepareVersionedWorkspaceBatch(entry.before,entry.action.operations);
    if(result.blocked||!sameValue(result.workspace,entry.after))throw Error('history entry no longer matches its edit');
  }else{
    if(!entry.copyHistory)throw Error('missing copy history');
    if(!sameValue(entry.copyHistory.plan,entry.action.plan)||!sameValue(entry.copyHistory.before,entry.before)||
      !sameValue(entry.copyHistory.after,entry.after))throw Error('copy history does not match its entry');
    const restored=await restoreWorkspaceSelectionCopy(entry.after as VersionedCopyWorkspace,entry.copyHistory,'undo');
    if(!sameValue(restored,entry.before))throw Error('history entry no longer matches its copy');
    const redone=await restoreWorkspaceSelectionCopy(entry.before as VersionedCopyWorkspace,entry.copyHistory,'redo');
    if(!sameValue(redone,entry.after))throw Error('history entry no longer matches its copy');
  }
  for(const future of entry.displacedFuture??[])await verifyEntry(future);
}
async function applyAction(state:State,action:HistoryAction):Promise<{state:State;changes:unknown[]}>{
  const next=clone(state);
  if(action.kind==='undo'||action.kind==='redo'){
    const from=action.kind==='undo'?next.past:next.future,to=action.kind==='undo'?next.future:next.past;
    const entry=from[from.length-1];
    if(!entry)throw Error(`no ${action.kind} history`);
    const expected=action.kind==='undo'?entry.after:entry.before;
    if(!sameHistoryWorkspace(next.workspace,expected))throw Error('history baseline changed');
    await verifyEntry(entry);
    from.pop();
    // A reverted focus can only be cancelled while it is the active edit. Once
    // undone, its former redo branch is no longer reachable and must not be
    // nested inside future branches on subsequent edits.
    if(action.kind==='undo')delete entry.displacedFuture;
    to.push(entry);next.workspace=retainSchemaReminder(action.kind==='undo'?entry.before:entry.after,next.workspace);
    return {state:next,changes:[]};
  }
  const previous=next.past.at(-1),sameGroup=action.kind==='edit'&&action.groupId&&previous?.action.kind==='edit'&&
    previous.action.groupId===action.groupId&&next.future.length===0;
  if(action.kind==='edit'&&action.cancelGroup){
    if(!sameGroup||!previous)throw Error('history group is no longer current');
    next.past.pop();next.workspace=retainSchemaReminder(previous.before,next.workspace);next.future=clone(previous.displacedFuture??[]);
    return {state:next,changes:[{kind:'cancel-edit-group'}]};
  }
  let after:Workspace,changes:unknown[],copyHistory:CitationPreservingCopyHistory|undefined;
  if(action.kind==='edit'){
    const result=await prepareVersionedWorkspaceBatch(sameGroup&&previous?previous.before:next.workspace,action.operations);
    if(result.blocked)throw Error('history preview has unresolved blockers');
    after=result.workspace;changes=result.changes;
  }else{
    const result=await commitWorkspaceSelectionCopy(next.workspace as VersionedCopyWorkspace,action.plan as CitationPreservingCopyPlan);
    after=result.workspace as Workspace;copyHistory=result.history;
    changes=[{kind:'copy-selection',plan:clone(action.plan)}];
  }
  if(sameValue(after,next.workspace))throw Error('history action made no change');
  await validateWorkspace(after);
  if(action.kind==='edit'&&sameGroup&&previous){
    previous.action=clone(action);previous.after=clone(after);
  }else{
    const entry:Entry={action:clone(action),before:clone(next.workspace),after:clone(after),...(copyHistory?{copyHistory:clone(copyHistory)}:{}),
      ...(action.kind==='edit'&&action.groupId&&next.future.length?{displacedFuture:clone(next.future)}:{})};
    next.past.push(entry);
  }
  next.future=[];next.workspace=clone(after);
  return {state:next,changes:clone(changes)};
}
function freeze<T>(value:T):T{
  if(value&&typeof value==='object'){
    for(const child of Object.values(value))freeze(child);
    Object.freeze(value);
  }
  return value;
}

async function inspection(state:State,serialized:string):Promise<WorkspaceHistoryInspection>{
  return freeze({workspaceId:state.workspaceId,revision:state.revision,workspace:clone(state.workspace),
    canUndo:state.past.length>0,canRedo:state.future.length>0,digest:await digest(serialized),receipts:clone(state.receipts)});
}

/** Validate a cache and replay its entries; the digest is an integrity check, not authorization. */
export async function inspectWorkspaceHistorySession(serialized:string):Promise<WorkspaceHistoryInspection>{
  return inspection(await parse(serialized,true),serialized);
}

/** Verify that one complete request produces exactly this successor before an atomic host publication. */
export async function verifyWorkspaceHistoryTransition(currentSerialized:string,nextSerialized:string,request:HistoryRequest):
  Promise<{readonly current:WorkspaceHistoryInspection;readonly next:WorkspaceHistoryInspection}>{
  requireJsonValue(request,'history request');
  const saved=clone(request),current=await parse(currentSerialized,true),next=await parse(nextSerialized,true);
  if(!object(saved)||saved.workspaceId!==current.workspaceId||!nonempty(saved.requestId)||
    !safeRevision(saved.expectedRevision)||saved.expectedRevision!==current.revision)throw Error('invalid history transition request');
  validateAction(saved.action);
  if(current.receipts.some(item=>item.requestId===saved.requestId))throw Error('history request ID already exists');
  const requestDigest=await digestHistoryRequest(saved),applied=await applyAction(current,saved.action);
  applied.state.revision++;
  applied.state.receipts.push({requestId:saved.requestId,requestDigest,committedRevision:applied.state.revision});
  if(!sameValue(applied.state,next)||!sameValue(request,saved))throw Error('history transition does not match the complete request');
  return {current:await inspection(current,currentSerialized),next:await inspection(next,nextSerialized)};
}

/** This store is authoritative only for callers sharing this JavaScript instance. */
export function createInMemoryWorkspaceHistoryStore():WorkspaceHistoryStore{
  const records=new Map<string,{state:State;serialized:string}>();
  return {
    async read(workspaceId){const current=records.get(workspaceId);return current?{revision:current.state.revision,serialized:current.serialized}:undefined;},
    async create(workspaceId,serialized){
      const state=await parse(serialized,true);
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
        const receipt=current.state.receipts.find(item=>item.requestId===saved.requestId);
        if(receipt)return receipt.requestDigest===saved.requestDigest?
          {status:'replayed',committedRevision:receipt.committedRevision,currentSerialized:current.serialized}:
          {status:'request-conflict',currentSerialized:current.serialized};
        if(current.state.revision!==saved.expectedRevision||actualDigest!==saved.expectedDigest)
          return {status:'stale',currentSerialized:current.serialized};
        await verifyWorkspaceHistoryTransition(current.serialized,saved.nextSerialized,saved.request);
        const next=await parse(saved.nextSerialized);
        if(records.get(saved.workspaceId)!==current)continue;
        unchanged();
        records.set(saved.workspaceId,{state:next,serialized:saved.nextSerialized});
        return {status:'committed',committedRevision:next.revision,currentSerialized:saved.nextSerialized};
      }
    },
  };
}

/** A host must provide its own atomic store to coordinate independent browser or CLI processes. */
export function createWorkspaceHistoryApi(store:WorkspaceHistoryStore=createInMemoryWorkspaceHistoryStore()):WorkspaceHistoryApi{
  const sessions=new WeakMap<WorkspaceSession,CapturedSession>(),plans=new WeakMap<PreparedHistoryAction,CapturedPlan>();
  function makeSession(state:State,serialized:string):WorkspaceSession{
    const session:WorkspaceSession=freeze({workspaceId:state.workspaceId,revision:state.revision,workspace:clone(state.workspace),
      canUndo:state.past.length>0,canRedo:state.future.length>0});
    sessions.set(session,{state:clone(state),serialized});return session;
  }
  function captured(session:WorkspaceSession):CapturedSession{
    const found=sessions.get(session);if(!found)throw Error('invalid or foreign workspace session');return found;
  }
  async function current(workspaceId:string):Promise<CapturedSession>{
    const stored=await store.read(workspaceId);if(!stored)throw Error('history workspace is unavailable');
    const state=await parse(stored.serialized);
    if(state.workspaceId!==workspaceId||state.revision!==stored.revision)throw Error('history store returned an invalid session');
    return {state,serialized:stored.serialized};
  }
  return {
    async startWorkspaceSession(workspaceId,workspace){
      if(!nonempty(workspaceId))throw Error('invalid workspace identity');
      const text=requireJsonValue(workspace);await validateWorkspace(workspace);
      const state:State={workspaceId,revision:0,workspace:JSON.parse(text),past:[],future:[],receipts:[]};
      const serialized=await serialize(state);await store.create(workspaceId,serialized);return makeSession(state,serialized);
    },
    async loadWorkspaceSession(workspaceId){const found=await current(workspaceId);return makeSession(found.state,found.serialized);},
    async prepareHistoryAction(session,request){
      const base=captured(session);requireJsonValue(request,'history request');
      if(!object(request)||request.workspaceId!==base.state.workspaceId||!nonempty(request.requestId)||
        !safeRevision(request.expectedRevision))throw Error('history request workspace or revision is invalid');
      validateAction(request.action);
      const saved=clone(request),requestDigest=await digestHistoryRequest(saved);
      const receipt=base.state.receipts.find(item=>item.requestId===saved.requestId);
      if(receipt){
        if(receipt.requestDigest!==requestDigest)throw Error('history request ID was reused with different content');
        if(!sameValue(request,saved))throw Error('history request changed during preview');
        const replay:PreparedHistoryAction={workspaceId:saved.workspaceId,baseRevision:saved.expectedRevision,
          requestId:saved.requestId,action:clone(saved.action),changes:[]};
        plans.set(replay,{publicPlan:clone(replay),base:clone(base),request:saved,requestDigest});return freeze(replay);
      }
      if(saved.expectedRevision!==base.state.revision)throw Error('history request workspace or revision is invalid');
      const result=await applyAction(base.state,saved.action);
      if(!sameValue(request,saved))throw Error('history request changed during preview');
      const plan:PreparedHistoryAction={workspaceId:saved.workspaceId,baseRevision:saved.expectedRevision,requestId:saved.requestId,
        action:clone(saved.action),changes:result.changes};
      plans.set(plan,{publicPlan:clone(plan),base:clone(base),request:saved,requestDigest});
      return freeze(plan);
    },
    async commitHistoryAction(session,prepared):Promise<HistoryCommitResult>{
      const supplied=captured(session),plan=plans.get(prepared);
      if(!plan||!sameValue(prepared,plan.publicPlan))throw Error('history preview or request changed');
      if(supplied.state.workspaceId!==plan.base.state.workspaceId)throw Error('history workspace identity changed');
      const capturedPreview=plan.publicPlan;
      const authority=await current(plan.base.state.workspaceId);
      const previous=authority.state.receipts.find(item=>item.requestId===capturedPreview.requestId);
      const baseDigest=await digest(plan.base.serialized);
      if(previous){
        const replay=await store.compareAndSwap({workspaceId:capturedPreview.workspaceId,expectedRevision:capturedPreview.baseRevision,
          expectedDigest:baseDigest,requestId:capturedPreview.requestId,requestDigest:plan.requestDigest,request:clone(plan.request),nextSerialized:authority.serialized});
        if(replay.status==='request-conflict')throw Error('history request ID was reused with different content');
        if(replay.status!=='replayed')throw Error('history request replay is stale');
        const state=await parse(replay.currentSerialized);
        return {session:makeSession(state,replay.currentSerialized),receipt:{requestId:capturedPreview.requestId,committedRevision:replay.committedRevision,replayed:true}};
      }
      if(supplied.state.revision!==capturedPreview.baseRevision||authority.state.revision!==capturedPreview.baseRevision||
        authority.serialized!==plan.base.serialized)throw Error('history preview is stale: revision or baseline changed');
      const applied=await applyAction(plan.base.state,plan.publicPlan.action);
      if(!sameValue(applied.changes,plan.publicPlan.changes))throw Error('history preview changed');
      applied.state.revision++;
      applied.state.receipts.push({requestId:capturedPreview.requestId,requestDigest:plan.requestDigest,committedRevision:applied.state.revision});
      const nextSerialized=await serialize(applied.state);
      const result=await store.compareAndSwap({workspaceId:capturedPreview.workspaceId,expectedRevision:capturedPreview.baseRevision,
        expectedDigest:baseDigest,requestId:capturedPreview.requestId,requestDigest:plan.requestDigest,request:clone(plan.request),nextSerialized});
      if(result.status==='stale')throw Error('history preview is stale: revision or baseline changed');
      if(result.status==='request-conflict')throw Error('history request ID was reused with different content');
      if(!('committedRevision' in result))throw Error('invalid history store response');
      const state=await parse(result.currentSerialized);
      return {session:makeSession(state,result.currentSerialized),receipt:{requestId:capturedPreview.requestId,
        committedRevision:result.committedRevision,replayed:result.status==='replayed'}};
    },
    serializeWorkspaceSession(session){return captured(session).serialized;},
    async restoreWorkspaceSession(serialized){
      const state=await parse(serialized,true),existing=await store.read(state.workspaceId);
      if(!existing){
        try{await store.create(state.workspaceId,serialized);}catch(error){
          const raced=await store.read(state.workspaceId);if(!raced||raced.serialized!==serialized)throw error;
        }
        return makeSession(state,serialized);
      }
      if(existing.serialized!==serialized||existing.revision!==state.revision)throw Error('history cache is stale: authoritative session changed');
      return makeSession(state,serialized);
    },
  };
}
