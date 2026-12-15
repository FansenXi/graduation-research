import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,readdir,realpath,rmdir,stat} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {decodeWorkspaceV3,parseExactJson} from '../dist/package-io/src/index.js';
import {digestHistoryCheckpoint,digestHistoryRequest,verifyWorkspaceHistoryTransition} from '../dist/workspace-commands/src/index.js';
import {activateHistoryCache,compactWireBytesForStore,expandStoredHistory,findHistoryReceipt,isPublishingHistoryRequest,pinHistoryForStore,inspectHistoryForStore,inspectCurrentHistoryForCreate,inspectTrustedWorkspaceHistorySession,prepareTrustedE7HistoryMigration} from '../dist/workspace-commands/src/workspace-history.js';
import {historyGraphLimit,largeHistorySpace} from '../dist/workspace-commands/src/history-cache-space.js';
import {compactHeader,createStoreHistoryFootprint,packRecord,prepareLiveSnapshot,prepareStoreFrame,readFrame,SNAPSHOT_INTERVAL,writeFrame} from './history-journal.mjs';
import {createReceiptByteIndex} from './history-receipt-bytes.mjs';
import {CHECKPOINT_VERSION,checkpointEntries,checkpointWorkspace,withCheckpoint} from './history-checkpoint-codec.mjs';
import {largeFileDigest} from './file-digest.mjs';
import {allocateSnapshot,anchorCandidate,verifiedAnchor} from './history-anchor.mjs';
import {publishNewFile} from './publish-new-file.mjs';

const FORMAT='mailuo-node-workspace-history',VERSION=2,GENERATION=/^\d{16}\.json$/;
const filename=number=>String(number).padStart(16,'0')+'.json';
const safe=number=>Number.isSafeInteger(number)&&number>=0;
const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const nonempty=value=>typeof value==='string'&&!!value.trim();
const digest=value=>createHash('sha256').update(value).digest('hex');
const clone=value=>structuredClone(value);
const validUtc=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
// A new immutable generation explicitly upgrades v1 metadata; no old file is rewritten.
const migrateMetadata=record=>record.version===1?{...record,version:2,checkpoints:record.checkpoints.map(item=>({...item,createdAt:null}))}:record;
async function sameFilesystemEntry(left,right){
  const [a,b]=await Promise.all([stat(left,{bigint:true}),stat(right,{bigint:true})]);
  if(a.ino!==0n&&b.ino!==0n)return a.dev===b.dev&&a.ino===b.ino;
  const [resolvedLeft,resolvedRight]=await Promise.all([realpath(left),realpath(right)]);
  if(resolvedLeft===resolvedRight)return true;
  if(process.platform==='win32'&&resolvedLeft.toLowerCase()===resolvedRight.toLowerCase())
    throw Error('filesystem identity is unavailable for these ambiguous paths');
  return false;
}
async function reservedGenerationName(root,name){
  if(GENERATION.test(name))return true;
  if(process.platform!=='win32'||!/^\d{16}\.json[. ]*$/i.test(name))return false;
  // Use an existing generation to ask this directory's filesystem whether the
  // spelling aliases the canonical name. NTFS can enable per-directory case sensitivity.
  try{return await sameFilesystemEntry(join(root,'0000000000000000'+name.slice(16)),join(root,filename(0)))}
  catch(error){if(sameError(error,'ENOENT')||sameError(error,'ENOTDIR'))return false;throw error}
}

/** Resolve aliases once and publish through the resolved directory, not the caller's junction. */
export async function resolveHistoryExportDestination(directory,output){
  const target=resolve(output),[storeRoot,targetRoot]=await Promise.all([realpath(directory),realpath(dirname(target))]);
  const name=basename(target),potentialGeneration=GENERATION.test(name)||process.platform==='win32'&&/^\d{16}\.json[. ]*$/i.test(name);
  if(potentialGeneration&&await sameFilesystemEntry(storeRoot,targetRoot)&&await reservedGenerationName(storeRoot,name))
    throw Error('output uses a reserved history generation name');
  return join(targetRoot,name);
}

function checkpointName(name){
  if(!nonempty(name)||/[\x00-\x1f\x7f-\x9f]/.test(name))throw Error('checkpoint name must be nonblank and contain no control characters');
  return name;
}
function checkpointReader(record){
  return async (workspaceId,checkpointId)=>{
    if(workspaceId!==record.workspaceId)return undefined;
    const index=record.checkpoints.findIndex(value=>value.id===checkpointId);
    if(index<0)return;
    return {workspaceId,checkpointId,workspace:clone(checkpointWorkspace(record,index)),digest:record.checkpoints[index].digest};
  };
}
async function sequence(root){
  const entries=await readdir(root,{withFileTypes:true});
  // Each valid generation indexes a slot. A contiguous sequence has exactly
  // max + 1 distinct members, regardless of listing order or staging files.
  const seen=new Uint8Array(entries.length);
  let count=0,max=-1;
  for(let i=0;i<entries.length;i++){
    const entry=entries[i];
    if(!GENERATION.test(entry.name)){if(await reservedGenerationName(root,entry.name))throw Error('reserved history generation name collision: '+entry.name);continue}
    const number=Number.parseInt(entry.name,10);if(!entry.isFile()||!safe(number))throw Error('invalid history generation '+entry.name);
    if(number>=seen.length||seen[number])throw Error('missing history store generation');
    seen[number]=1;count++;max=Math.max(max,number);
  }
  if(!count||max+1!==count)throw Error('missing history store generation');
  return max;
}
// Share one verified generation across this process, never one per project.
// Keep the expanded graph ahead of optional wire blocks. One additional
// on-disk anchor may be kept for an exact byte comparison. The directory
// and every dependency are still read on each verification.
const currentHeader='{"format":"mailuo-workspace-history-session","version":2,';
const receiptBytes=createReceiptByteIndex();
const measureHistory=createStoreHistoryFootprint(receiptBytes.bytes);
let latestVerified;
function remember(root,record,inspection,frame,compactHistory,pin){
  const state={root,record,inspection,chain:frame.chain,image:frame.image,compactHistory,anchor:undefined};
  const budget=historyGraphLimit-measureHistory(record,frame.image);
  const latestAnchor=latestVerified?.anchor;
  latestVerified=record.version!==1&&budget>=0?state:undefined;
  if(latestVerified&&compactHistory){
    state.capture=pin?pin(budget):pinHistoryForStore(record.serialized,budget,frame.image?.serialized);
  }
  state.anchorLimit=activateHistoryCache(state.capture);
  if(state.capture){
    // Deltas inherit the exact private chain entry. A new snapshot can
    // only originate from a verified cold read or a successful publication.
    const item=frame.chain[0];
    if(anchorCandidate(item.size,state.anchorLimit)){
      const bytes=frame.anchorBytes??(frame.chain.length===1?frame.bytes:undefined);
      state.anchor=latestAnchor?.item===item&&latestAnchor.capacity<=state.anchorLimit?
        latestAnchor:verifiedAnchor(item,bytes,state.anchorLimit);
    }
  }
  return state;
}
// Inspection is deeply frozen. Only metadata crosses the mutable boundary,
// and the potentially large immutable serialized string can be shared.
function detachedRecord(record){
  if(record.version===CHECKPOINT_VERSION){
    // Clone separately so editing one exported copy cannot change another.
    const checkpoints=Array.from(checkpointEntries(record),item=>clone(item));
    return {...clone({...record,serialized:null,checkpoints:null}),version:VERSION,serialized:record.serialized,checkpoints};
  }
  return {...clone({...record,serialized:null}),serialized:record.serialized};
}
function detachedPublication(input){
  const captured={...input};
  if(typeof captured.nextSerialized!=='string')throw Error('invalid history publication request');
  if(isPublishingHistoryRequest(captured.request)){
    const {request,nextSerialized,...metadata}=captured;
    return {...clone(metadata),request,nextSerialized};
  }
  return {...clone({...captured,nextSerialized:null}),nextSerialized:captured.nextSerialized};
}
async function readGeneration(root,number,cached,cachedOnly=false){
  const path=n=>join(root,filename(n));
  // Catalogue proofs contain caller-owned metadata. Only a private store
  // state can supply bytes or replace a digest comparison.
  const anchor=cached===latestVerified?cached?.anchor:undefined;
  let candidate;
  const read=async n=>{
    const bytes=await readFile(path(n));
    if(!cachedOnly&&anchorCandidate(bytes.length,largeHistorySpace.anchor))candidate={sequence:n,bytes};
    return bytes;
  };
  const frame=await readFrame(number,read,cached,{
    cachedOnly,verifyLarge:(n,size)=>largeFileDigest(path(n),size),
    matchesAnchor(item){
      if(item===anchor?.item)return anchor.matches(path(item.sequence));
    },
  });
  if(candidate&&frame!==cached&&candidate.sequence===frame?.chain[0].sequence)frame.anchorBytes=candidate.bytes;
  return frame;
}
async function readLatest(root,compactHistory,{allowMigration=true,listing=false}={}){
  const number=await sequence(root);
  const cached=latestVerified?.root===root&&latestVerified.compactHistory===compactHistory?latestVerified:undefined;
  const frame=await readGeneration(root,number,cached);
  if(frame.inspection)return frame;
  let {record}=frame;
  if(!object(record)||record.format!==FORMAT||![1,VERSION,CHECKPOINT_VERSION].includes(record.version)||record.sequence!==number||!nonempty(record.workspaceId)||!nonempty(record.documentId)||
    typeof record.serialized!=='string'||!Array.isArray(record.checkpoints)||!Array.isArray(record.metadataReceipts))
    throw Error('incompatible history store; existing data was not modified');
  const ids=new Set();
  for(const item of checkpointEntries(record)){
    if(!object(item)||!nonempty(item.id)||ids.has(item.id)||checkpointName(item.name)!==item.name||
      !safe(item.revision)||!object(item.workspace)||item.workspace.formatVersion!=='0.5.3'||
      typeof item.digest!=='string'||!/^[a-f0-9]{64}$/.test(item.digest)||record.version!==1&&item.createdAt!==null&&!validUtc(item.createdAt))throw Error('invalid checkpoint record');
    ids.add(item.id);
    if(await digestHistoryCheckpoint(record.workspaceId,item.id,item.workspace)!==item.digest)throw Error('checkpoint digest mismatch');
    const decoded=await decodeWorkspaceV3(JSON.stringify(item.workspace));
    if(decoded.raw.id!==record.documentId)throw Error('checkpoint workspace identity mismatch');
  }
  const receiptIds=new Set();
  for(const item of record.metadataReceipts){
    if(!object(item)||!nonempty(item.requestId)||receiptIds.has(item.requestId)||typeof item.digest!=='string'||!/^[a-f0-9]{64}$/.test(item.digest)||
      item.kind!=='checkpoint'||!ids.has(item.checkpointId)||!safe(item.revision))throw Error('invalid checkpoint receipt');
    receiptIds.add(item.requestId);
  }
  // The trusted inspector below performs the full exact parse for v2.
  // Only noncanonical or old headers need a separate migration decision.
  const envelope=record.serialized.startsWith(currentHeader)||record.serialized.startsWith(compactHeader)?undefined:parseExactJson(record.serialized,'node history session');
  if(envelope?.version===1){
    if(!allowMigration)throw Error('历史会话尚未迁移，不能在只读导出期间升级。');
    // The old public restore API could seed generation zero with foreign
    // receipts. Preserve them, but never promote them to local commit proof.
    const genesis=parseExactJson(await readFile(join(root,filename(0)),'utf8'),'node history generation zero');
    if(!object(genesis)||genesis.format!==FORMAT||![1,VERSION].includes(genesis.version)||genesis.sequence!==0||
      genesis.workspaceId!==record.workspaceId||genesis.documentId!==record.documentId||typeof genesis.serialized!=='string'||
      !Array.isArray(genesis.checkpoints)||genesis.checkpoints.length||!Array.isArray(genesis.metadataReceipts)||genesis.metadataReceipts.length)
      throw Error('invalid node history genesis');
    const validatedGenesis=await prepareTrustedE7HistoryMigration(genesis.serialized);
    const origin=await inspectTrustedWorkspaceHistorySession(validatedGenesis);
    if(origin.workspaceId!==record.workspaceId||origin.workspace?.id!==record.documentId)throw Error('node history genesis identity mismatch');
    const source=envelope;
    if(!object(source)||!object(source.state)||!Array.isArray(source.state.receipts)||
      !isDeepStrictEqual(source.state.receipts.slice(0,origin.receipts.length),origin.receipts))throw Error('node history genesis receipts changed');
    const serialized=await prepareTrustedE7HistoryMigration(record.serialized,checkpointReader(record),origin.receipts.map(item=>item.requestId));
    const checked=await inspectTrustedWorkspaceHistorySession(serialized,checkpointReader(record));
    if(checked.workspaceId!==record.workspaceId||checked.workspace?.id!==record.documentId||record.checkpoints.some(item=>item.revision>checked.revision)||
      checked.receipts.some(item=>receiptIds.has(item.requestId)))throw Error('history store identity or receipt mismatch');
    const next={...record,sequence:record.sequence+1,serialized};
    if(!safe(next.sequence))throw Error('history generation limit reached');
    try{await append(root,next);}catch(error){
      if(!sameError(error,'EEXIST'))throw error;
      if(await sequence(root)<next.sequence)throw Error('reserved history generation name collision',{cause:error});
    }
    return readLatest(root,compactHistory,{allowMigration,listing});
  }
  if(!compactHistory&&(record.serialized.startsWith(compactHeader)||envelope?.version===3))
    record={...record,serialized:await expandStoredHistory(record.serialized)};
  const checked=await inspectHistoryForStore(record.serialized,checkpointReader(record));
  const {inspection}=checked;
  if(record.externalReceipts!==undefined&&!Array.isArray(record.externalReceipts))throw Error('invalid external request receipts');
  if(record.externalReceipts?.length){
    // The inspector has already verified that request IDs in the session are
    // unique. Index them once instead of scanning the full history for every
    // external receipt when a store is first read or its cache is replaced.
    const externalIds=new Set(),receiptsById=new Map();
    for(const receipt of inspection.receipts)receiptsById.set(receipt.requestId,receipt.committedRevision);
    const untrustedIds=new Set(inspection.untrustedRequestIds);
    for(const item of record.externalReceipts){
      if(!object(item)||!nonempty(item.requestId)||externalIds.has(item.requestId)||typeof item.digest!=='string'||
        !/^[a-f0-9]{64}$/.test(item.digest)||!safe(item.committedRevision)||
        receiptsById.get(item.requestId)!==item.committedRevision||
        untrustedIds.has(item.requestId))throw Error('invalid external request receipt');
      externalIds.add(item.requestId);
    }
  }
  if(inspection.workspaceId!==record.workspaceId||inspection.workspace?.id!==record.documentId||record.checkpoints.some(item=>item.revision>inspection.revision)||
    inspection.receipts.some(item=>receiptIds.has(item.requestId)))throw Error('history store identity or receipt mismatch');
  // Never evict an editing session just to enumerate projects.
  if(listing)return {record,inspection,chain:frame.chain};
  receiptBytes.adopt(record.externalReceipts);
  // An indexed v3 record charges at least two copies of its wire bytes.
  // Rebuild it only if it could fit, and avoid parsing an exported session
  // a second time just to discard its object graph on a successful rebuild.
  const prepared=compactHistory&&record.serialized.length<=historyGraphLimit/2&&record.serialized.startsWith(compactHeader)?
    checked.prepareImage(frame.image?.serialized?.checksum):undefined;
  const image=prepared?{...record,serialized:prepared.image}:frame.image??packRecord(frame.record).image;
  return remember(root,record,inspection,{chain:frame.chain,image,anchorBytes:frame.anchorBytes},compactHistory,prepared?.pin??checked.pin);
}
function allocator(previous){
  return size=>allocateSnapshot(size,previous===latestVerified?previous?.anchor:undefined,previous?.anchorLimit);
}
async function append(root,record,inspection,previous,compactHistory,{checkpointEnvelope,prepared,unchanged}={}){
  const frame=prepared??(compactHistory?await prepareStoreFrame(record,previous,inspection,checkpointEnvelope,allocator(previous)):
    writeFrame(record,previous,inspection,checkpointEnvelope));
  const {bytes}=frame;
  const warning=await publishNewFile(join(root,filename(record.sequence)),bytes,unchanged);
  if(warning)console.error(warning);
  // Only a successfully published, verified transition may prime the next
  // read. Older envelopes must still pass through genesis migration above.
  if(inspection&&(compactHistory&&compactWireBytesForStore(record.serialized)!==undefined||
      record.serialized.startsWith(currentHeader)||compactHistory&&record.serialized.startsWith(compactHeader)))
    remember(root,record,inspection,frame,compactHistory);
}
function successor(record,saved,revision){
  const next={...migrateMetadata(record),sequence:record.sequence+1,serialized:saved.nextSerialized};
  if(!safe(next.sequence))throw Error('history generation limit reached');
  if(saved.external)next.externalReceipts=receiptBytes.append(record.externalReceipts,
    {...saved.external,committedRevision:revision});
  return next;
}

async function verifyPublication(previous,saved,compactHistory,unchanged){
  const {record}=previous;
  // Extra fields on external requests can change shape in JSON. Preserve
  // them on disk and have the next read validate their encoding.
  const known=!saved.external||Object.keys(saved.external).every(key=>key==='requestId'||key==='digest');
  const periodic=(record.sequence+1)%SNAPSHOT_INTERVAL===0;
  const live=compactHistory&&periodic&&known&&previous.image&&isPublishingHistoryRequest(saved.request);
  const candidate=live?successor(record,saved,saved.expectedRevision+1):undefined;
  const checking=verifyWorkspaceHistoryTransition(record.serialized,saved.nextSerialized,saved.request,checkpointReader(record),saved.focusOwner);
  if(!candidate){
    const {next:inspection}=await checking;
    const next=successor(record,saved,inspection.revision);
    const verified=known&&inspection.workspace.id===next.documentId?inspection:undefined;
    return {next,verified,revision:inspection.revision};
  }
  const verified=checking.then(({next})=>{
    unchanged();
    if(next.revision!==saved.expectedRevision+1)throw Error('history revision mismatch');
    return next.workspace.id===candidate.documentId?next:undefined;
  });
  // Drain both tasks on errors. Only verified frames can reach append().
  // The caller checks the original request again after compression.
  const [proof,frame]=await Promise.allSettled([verified,prepareLiveSnapshot(candidate,verified,allocator(previous))]);
  if(proof.status==='rejected')throw proof.reason;
  if(frame.status==='rejected')throw frame.reason;
  return {next:candidate,verified:proof.value,revision:saved.expectedRevision+1,prepared:frame.value};
}
function sameError(error,code){return error?.code===code||error?.cause?.code===code;}

// A rollback copy is a new standalone generation. Keep the session
// envelope and its exact revision, stacks and request receipts untouched.
// A source directory must never be upgraded during a read-only export.
export async function historyForRollback(directory){
  const {record,inspection}=await readLatest(resolve(directory),true,{allowMigration:false});
  return {record:{...detachedRecord(record),sequence:0},revision:inspection.revision,sourceSequence:record.sequence};
}

function historySummary(record,inspection){
  const {workspaceId,documentId}=record,{revision,canUndo,canRedo}=inspection;
  return {workspaceId,documentId,revision,canUndo,canRedo,
    checkpoints:record.checkpoints.map(({id,name,revision,createdAt})=>({id,name,revision,createdAt:record.version===1?null:createdAt??null}))};
}

// A proof is useful only for display. Nothing handed to a caller can seed
// the editor's read cache or skip validation before publication.
export async function catalogHistory(directory){
  const {record,inspection,chain}=await readLatest(resolve(directory),true,{listing:true});
  return {summary:historySummary(record,inspection),chain:clone(chain)};
}
export async function matchesCatalogHistory(directory,chain){
  const root=resolve(directory),number=await sequence(root);
  const proof={record:{sequence:chain.at(-1).sequence},chain};
  return !!await readGeneration(root,number,proof,true);
}

// Match the entire request namespace without materializing checkpoints.
function receiptInfo({record,inspection},requestId){
  // Cold validation proves that every external or untrusted request has
  // a session receipt. Checkpoint IDs live in a separate namespace.
  const receipt=findHistoryReceipt(inspection.receipts,requestId);
  const external=receipt&&record.externalReceipts?.find(item=>item.requestId===requestId);
  return {workspaceId:record.workspaceId,documentId:record.documentId,revision:inspection.revision,digest:inspection.digest,
    external:external&&clone(external),recorded:!!receipt||
      record.metadataReceipts.some(item=>item.requestId===requestId),
    untrusted:!!receipt&&inspection.untrustedRequestIds.includes(requestId)};
}

// An error reading the initial CAS baseline precedes any publication.
// A failed proof after an attempted write must remain an unknown outcome.
export class HistoryReadBeforePublishError extends Error {
  constructor(cause){super(cause.message,{cause});this.code=cause.code;}
}

/** One immutable generation is the atomic publication of history and checkpoint metadata. */
export function createNodeWorkspaceHistoryStore(directory,{compactHistory=false}={}){
  const root=resolve(directory);
  // Hints cannot pin history after another generation replaces the sole
  // bounded cache entry. Only the original object from this handle works;
  // no revision, digest or other caller-visible field is trusted.
  const hints=new WeakMap();
  function observed(state,result,requestId){
    if(state===latestVerified)hints.set(result,{state:new WeakRef(state),requestId,loaded:requestId===undefined});
    return result;
  }
  return {
    compactHistory,
    reuseRead(workspaceId,hint,requestId){
      const saved=hints.get(hint),state=saved?.state.deref();
      if(!state||state!==latestVerified||state.record.workspaceId!==workspaceId)return;
      if(requestId===undefined){
        if(saved.loaded)return;
        saved.loaded=true;
      }else{
        hints.delete(hint);
        if(saved.requestId!==undefined&&saved.requestId!==requestId)return;
      }
      return {revision:state.inspection.revision,serialized:state.record.serialized};
    },
    async read(workspaceId){
      let state;try{state=await readLatest(root,compactHistory)}catch(error){if(sameError(error,'ENOENT')){
        try{await readdir(root)}catch(directoryError){if(sameError(directoryError,'ENOENT'))return undefined;throw directoryError}
      }throw error}
      const {record,inspection}=state;
      if(record.workspaceId!==workspaceId)throw Error('history workspace identity mismatch');
      return observed(state,{revision:inspection.revision,serialized:record.serialized});
    },
    async create(workspaceId,serialized){
      const inspection=await inspectCurrentHistoryForCreate(serialized);
      if(inspection.workspaceId!==workspaceId||inspection.workspace?.formatVersion!=='0.5.3'||!nonempty(inspection.workspace?.id))
        throw Error('current-format workspace identity mismatch');
      await mkdir(root);
      try{await append(root,{format:FORMAT,version:VERSION,sequence:0,workspaceId,documentId:inspection.workspace.id,serialized,checkpoints:[],metadataReceipts:[]});}
      catch(error){try{await rmdir(root)}catch{}throw error}
    },
    async readCheckpoint(workspaceId,checkpointId){
      const {record}=await readLatest(root,compactHistory);return checkpointReader(record)(workspaceId,checkpointId);
    },
    async compareAndSwap(input){
      // Do not re-encode the successor just to capture an immutable string.
      const saved=detachedPublication(input);
      if(!safe(saved.expectedRevision)||typeof saved.expectedDigest!=='string'||!/^[a-f0-9]{64}$/.test(saved.expectedDigest)||
        typeof saved.nextSerialized!=='string'||saved.request?.workspaceId!==saved.workspaceId||saved.request?.requestId!==saved.requestId||
        saved.request?.expectedRevision!==saved.expectedRevision||await digestHistoryRequest(saved.request)!==saved.requestDigest)
        throw Error('invalid history publication request');
      if(saved.external!==undefined&&(!object(saved.external)||saved.external.requestId!==saved.requestId||
        typeof saved.external.digest!=='string'||!/^[a-f0-9]{64}$/.test(saved.external.digest)))
        throw Error('invalid external publication request');
      const unchanged=()=>{if(!isDeepStrictEqual(input,saved))throw Error('history publication changed during validation')};
      let attempted=false;
      for(;;){
        let previous;
        try{previous=await readLatest(root,compactHistory);}
        catch(error){if(!attempted)throw new HistoryReadBeforePublishError(error);throw error;}
        const {record,inspection}=previous;
        unchanged();
        if(record.workspaceId!==saved.workspaceId)throw Error('history workspace identity mismatch');
        if(record.metadataReceipts.some(item=>item.requestId===saved.requestId))return {status:'request-conflict',currentSerialized:record.serialized};
        const receipt=findHistoryReceipt(inspection.receipts,saved.requestId);
        if(receipt&&inspection.untrustedRequestIds.includes(saved.requestId))return {status:'result-unknown',currentSerialized:record.serialized};
        if(receipt){
          const external=saved.external&&record.externalReceipts?.find(item=>item.requestId===saved.requestId);
          if(receipt.requestDigest!==saved.requestDigest||saved.external&&saved.external.digest!==external?.digest)
            return {status:'request-conflict',currentSerialized:record.serialized};
          return {status:'replayed',committedRevision:receipt.committedRevision,currentSerialized:record.serialized};
        }
        if(inspection.revision!==saved.expectedRevision||inspection.digest!==saved.expectedDigest)return {status:'stale',currentSerialized:record.serialized};
        const {next,verified,revision,prepared}=await verifyPublication(previous,saved,compactHistory,unchanged);
        unchanged();
        attempted=true;
        try{await append(root,next,verified,previous,compactHistory,{prepared,unchanged});return {status:'committed',committedRevision:revision,currentSerialized:saved.nextSerialized}}
        catch(error){if(sameError(error,'EEXIST')){if(await sequence(root)<next.sequence)throw Error('reserved history generation name collision',{cause:error});continue}throw error}
      }
    },
    async cachedSummary(){
      const active=latestVerified;
      if(active?.root!==root||active.compactHistory!==compactHistory||!await matchesCatalogHistory(root,active.chain))return;
      return historySummary(active.record,active.inspection);
    },
    async summary(){
      const {record,inspection}=await readLatest(root,compactHistory);
      return historySummary(record,inspection);
    },
    // Read the comparison baseline and one named workspace from the same
    // verified generation. A separate summary + read could straddle an edit.
    async inspectCheckpoint(id){
      const {record,inspection}=await readLatest(root,compactHistory);
      const {workspaceId,documentId}=record;
      const index=record.checkpoints.findIndex(item=>item.id===id);
      if(index<0)return {workspaceId,documentId,inspection};
      const {name,revision,createdAt}=record.checkpoints[index];
      return {workspaceId,documentId,inspection,checkpoint:{id,name,revision,
        createdAt:record.version===1?null:createdAt??null,workspace:clone(checkpointWorkspace(record,index))}};
    },
    // A candidate is only a planning input. The authority never replies or
    // publishes from this hint. The CAS reads and verifies the actual files.
    commitCandidate(workspaceId,revision,requestId){
      const state=latestVerified;
      if(!compactHistory||!state?.capture||state.root!==root||!state.compactHistory||!nonempty(requestId)||
        state.record.workspaceId!==workspaceId||state.inspection.revision!==revision)return;
      const candidate=receiptInfo(state,requestId);
      if(!candidate.recorded&&!candidate.external)return observed(state,candidate,requestId);
    },
    async inspectReceipt(requestId){
      const state=await readLatest(root,compactHistory),result=receiptInfo(state,requestId);
      return !nonempty(requestId)||result.external||result.recorded?result:observed(state,result,requestId);
    },
    async inspect(){const {record,inspection}=await readLatest(root,compactHistory);return {record:detachedRecord(record),inspection}},
    async checkpoint({expectedRevision,requestId,name}){
      if(!safe(expectedRevision)||!nonempty(requestId))throw Error('invalid checkpoint request');
      checkpointName(name);
      for(;;){
        const {record,inspection,image}=await readLatest(root,compactHistory);
        const requestDigest=digest(JSON.stringify(['checkpoint',record.workspaceId,expectedRevision,requestId,name]));
        if(inspection.untrustedRequestIds.includes(requestId))throw Error('历史请求结果未知，未重复执行；请检查原项目记录');
        if(findHistoryReceipt(inspection.receipts,requestId))throw Error('history request ID was reused with different content');
        const receipt=record.metadataReceipts.find(item=>item.requestId===requestId);
        if(receipt){if(receipt.digest!==requestDigest)throw Error('history request ID was reused with different content');
          const saved=record.checkpoints.find(item=>item.id===receipt.checkpointId);return {checkpoint:{id:saved.id,name:saved.name,revision:saved.revision,digest:saved.digest,createdAt:record.version===1?null:saved.createdAt},revision:inspection.revision,replayed:true}}
        if(inspection.revision!==expectedRevision)throw Error(`history preview is stale: expected revision ${expectedRevision}, actual ${inspection.revision}`);
        // The inspector owns a recursively frozen workspace. Mutable readers
        // only receive detached copies, and the encoder never mutates a base.
        const id=randomUUID(),workspace=inspection.workspace,checkpoint={id,name,revision:inspection.revision,createdAt:new Date().toISOString(),workspace,
          digest:await digestHistoryCheckpoint(record.workspaceId,id,workspace)};
        const migrated=migrateMetadata(record);
        const encoded=withCheckpoint(migrated,checkpoint,compactHistory&&record.version!==1);
        const next={...encoded,sequence:record.sequence+1,
          metadataReceipts:[...record.metadataReceipts,{kind:'checkpoint',requestId,digest:requestDigest,checkpointId:id,revision:inspection.revision}]};
        if(!safe(next.sequence))throw Error('history generation limit reached');
        // Saving metadata in a v2 CLI must not invalidate a v3 editor preview.
        // A checkpoint increments the generation, not the session revision.
        const expanded=!compactHistory&&image?.serialized.version===3;
        if(expanded)next.serialized=JSON.stringify(image.serialized);
        const envelope=next.version===CHECKPOINT_VERSION&&compactHistory&&image?.serialized.version===3&&
          record.serialized.startsWith(compactHeader)?image.serialized:undefined;
        try{await append(root,next,expanded?undefined:inspection,undefined,compactHistory,{checkpointEnvelope:envelope});return {checkpoint:{id,name,revision:inspection.revision,digest:checkpoint.digest,createdAt:checkpoint.createdAt},revision:inspection.revision,replayed:false}}
        catch(error){if(sameError(error,'EEXIST')){if(await sequence(root)<next.sequence)throw Error('reserved history generation name collision',{cause:error});continue}throw error}
      }
    },
  };
}
