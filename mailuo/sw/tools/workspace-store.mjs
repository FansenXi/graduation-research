import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {mkdir,readFile,readdir,rmdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {decodeWorkspaceV3,importWorkspaceJson,parseExactJson} from '../dist/package-io/src/index.js';
import {prepareContextCommit} from '../dist/workspace-commands/src/index.js';
import {prepareAnyWorkspaceBatch,requireJsonValue,validateWorkspaceV2Value} from './workspace-batch.mjs';
import {publishNewFile} from './publish-new-file.mjs';
import {assertGenericWritePreservesSnapshot} from './snapshot-write-guard.mjs';

const format='mailuo-local-store';
const version=1;
const generation=/^(\d{16})\.json$/;
const file=(revision)=>String(revision).padStart(16,'0')+'.json';
const safeRevision=(revision)=>Number.isSafeInteger(revision)&&revision>=0;

export class StaleWorkspaceError extends Error{
  constructor(expected,actual){
    super(`workspace changed: expected revision ${expected}, actual revision ${actual}`);
    this.name='StaleWorkspaceError';
    this.expected=expected;
    this.actual=actual;
  }
}

function serialize(value){
  return JSON.stringify(value,null,2)+'\n';
}

async function validateWorkspace(workspace){
  if(workspace?.format!=='mailuo-workspace')throw Error('expected a mailuo-workspace input');
  const {editor}=workspace.formatVersion==='0.5.3'
    ?await decodeWorkspaceV3(requireJsonValue(workspace))
    :workspace.formatVersion==='0.5.2'?await validateWorkspaceV2Value(workspace)
    :importWorkspaceJson(JSON.stringify(workspace),'workspace-store');
  const snapshot=editor.snapshot;
  const refs={
    recordIds:new Set(snapshot.records.keys()),
    relationIds:new Set(snapshot.relations.keys()),
    sourceIds:new Set(snapshot.sources.keys()),
  };
  prepareContextCommit(workspace.contexts??[],workspace.contexts??[],workspace.contextVersions??[],refs);
}

/** Create the store in an exclusive new directory, preserving the input workspace. */
export async function createWorkspaceStore(directory,workspace){
  const root=resolve(directory);
  const baseline=structuredClone(workspace);
  await validateWorkspace(baseline);
  assertGenericWritePreservesSnapshot(baseline);
  await mkdir(root);
  let warning;
  try{warning=await publishNewFile(join(root,file(0)),serialize({
    format,version,revision:0,workspace:baseline,
  }));}catch(error){
    try{await rmdir(root);}catch(cleanup){throw Error(`store creation failed: ${error.message}; cannot remove ${root}: ${cleanup.message}`,{cause:error});}
    throw error;
  }
  return {revision:0,...(warning?{warning}:{})};
}

async function getRevision(directory){
  const generations=[];
  for(const entry of await readdir(directory,{withFileTypes:true})){
    const match=generation.exec(entry.name);
    if(!match)continue;
    const revision=Number(match[1]);
    if(!entry.isFile()||!safeRevision(revision))throw Error(`invalid storage entry ${entry.name}`);
    generations.push(revision);
  }
  generations.sort((a,b)=>a-b);
  if(!generations.length||generations.some((revision,index)=>revision!==index))throw Error('missing workspace store generation');
  return generations.at(-1);
}

async function readGeneration(directory,revision){
  const bytes=await readFile(join(directory,file(revision))),text=bytes.toString('utf8');
  let value=JSON.parse(text);
  if(value?.format!==format||value.version!==version||value.revision!==revision||value.workspace?.format!=='mailuo-workspace')
    throw Error(`invalid workspace store generation ${revision}`);
  if(!['0.5.1','0.5.2','0.5.3'].includes(value.workspace.formatVersion))throw Error(`unsupported workspace version in generation ${revision}`);
  if(['0.5.2','0.5.3'].includes(value.workspace.formatVersion)||value.workspace.exchange?.format==='mailuo-exchange'){
    let exact;try{exact=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw Error(`invalid UTF-8 in workspace store generation ${revision}`);}
    value=parseExactJson(exact,`workspace store generation ${revision}`);
    if(['0.5.2','0.5.3'].includes(value.workspace.formatVersion))await validateWorkspace(value.workspace);
  }
  return value;
}

export async function readWorkspaceStore(directory){
  const revision=await getRevision(directory);
  const {workspace,checkpoints=[]}=await readGeneration(directory,revision);
  if(revision>0){
    const initial=await readGeneration(directory,0);
    if(initial.workspace.formatVersion!==workspace.formatVersion)throw Error('workspace store generation version mismatch');
  }
  return {revision,workspace,checkpoints};
}

export async function previewWorkspaceStore(directory,{expectedRevision,operations}){
  if(!safeRevision(expectedRevision))throw Error('expected revision must be a nonnegative safe integer');
  const {revision,workspace}=await readWorkspaceStore(directory);
  if(revision!==expectedRevision)throw new StaleWorkspaceError(expectedRevision,revision);
  const prepared=await prepareAnyWorkspaceBatch(workspace,operations,{preview:true});
  return {revision,changes:prepared.changes,...(prepared.movePreviews?{movePreviews:prepared.movePreviews}:{}),
    ...(prepared.structuralPreviews?{structuralPreviews:prepared.structuralPreviews}:{}),
    ...(prepared.typeRemovalPreview?{typeRemovalPreview:prepared.typeRemovalPreview}:{}),...(prepared.deletionPreviews?{deletionPreviews:prepared.deletionPreviews}:{}),
    ...(prepared.relationDeletionPreviews?{relationDeletionPreviews:prepared.relationDeletionPreviews}:{}),
    ...(prepared.reconnectPreviews?{reconnectPreviews:prepared.reconnectPreviews}:{}),...(prepared.blocked?{blocked:true}:{})};
}

/** CAS between independent processes. Only a successful exclusive publication claims the next revision. */
export function commitWorkspaceStore(directory,{expectedRevision,requestId,operations}){
  const input=structuredClone(operations);
  return commitGeneration(directory,{expectedRevision,requestId,input},current=>
    prepareAnyWorkspaceBatch(current.workspace,input));
}

function checkpointName(name){
  if(typeof name!=='string'||!name.trim()||name.trim().length>120||/[\x00-\x1f\x7f]/.test(name))
    throw Error('checkpoint name must contain 1–120 visible characters');
  return name.trim();
}

export function createWorkspaceCheckpoint(directory,{expectedRevision,requestId,name}){
  const label=checkpointName(name);
  return commitGeneration(directory,{expectedRevision,requestId,input:{checkpoint:label}},current=>{
    if(current.checkpoints.some(entry=>entry.name===label))throw Error(`checkpoint already exists: ${label}`);
    const checkpoint={name:label,revision:current.revision};
    return {
      workspace:current.workspace,checkpoints:[...current.checkpoints,checkpoint],
      changes:[{kind:'checkpoint',name:label,savedRevision:checkpoint.revision}],
    };
  });
}

async function checkpointWorkspace(root,current,name){
  const checkpoint=current.checkpoints.find(entry=>entry.name===name);
  if(!checkpoint)throw Error(`checkpoint not found: ${name}`);
  if(!safeRevision(checkpoint.revision)||checkpoint.revision>current.revision)throw Error('invalid saved checkpoint revision');
  const {workspace}=await readGeneration(root,checkpoint.revision);
  await validateWorkspace(workspace);
  if(workspace.formatVersion!==current.workspace.formatVersion)throw Error('checkpoint workspace version differs from current workspace');
  const keys=new Set([...Object.keys(current.workspace),...Object.keys(workspace)]);
  const resources=[...keys].filter(key=>JSON.stringify(current.workspace[key])!==JSON.stringify(workspace[key]));
  return {checkpoint,workspace,resources};
}

export async function previewWorkspaceRestore(directory,{expectedRevision,name}){
  const label=checkpointName(name);
  if(!safeRevision(expectedRevision))throw Error('expected revision must be a nonnegative safe integer');
  const current=await readWorkspaceStore(directory);
  if(current.revision!==expectedRevision)throw new StaleWorkspaceError(expectedRevision,current.revision);
  const {checkpoint,resources}=await checkpointWorkspace(directory,current,label);
  return {revision:current.revision,checkpoint,resources};
}

export function restoreWorkspaceCheckpoint(directory,{expectedRevision,requestId,name}){
  const label=checkpointName(name);
  return commitGeneration(directory,{expectedRevision,requestId,input:{restore:label}},async(current,root)=>{
    const {checkpoint,workspace,resources}=await checkpointWorkspace(root,current,label);
    return {workspace,changes:[{kind:'checkpoint-restore',name:label,savedRevision:checkpoint.revision,resources}]};
  });
}

async function commitGeneration(directory,{expectedRevision,requestId,input},prepare){
  if(!safeRevision(expectedRevision)||!safeRevision(expectedRevision+1))throw Error('expected revision must allow a new generation');
  if(typeof requestId!=='string'||!/^[a-zA-Z0-9:_-]{1,128}$/.test(requestId))throw Error('invalid request ID');
  const root=resolve(directory);
  const nextRevision=expectedRevision+1;
  let fingerprint;

  async function compareAfterLoss(){
    const actual=await getRevision(root);
    if(actual>=nextRevision){
      const known=await readGeneration(root,nextRevision);
      if(known.receipt?.requestId===requestId){
        if(known.receipt.fingerprint!==fingerprint)throw Error('request ID was already used with different operations at this revision');
        let history;
        if(Array.isArray(input)&&input.length===1&&['relation.layer.delete','relation.layer.restore',
          'relation.branch.reconnect','relation.branch.restore'].includes(input[0]?.type)){
          const previous=await readGeneration(root,expectedRevision),replayed=await prepareAnyWorkspaceBatch(previous.workspace,input);
          if(!isDeepStrictEqual(replayed.workspace,known.workspace))throw Error('stored relation transaction replay does not match its committed workspace');
          history=replayed.history;
        }
        return {revision:nextRevision,changes:known.receipt.changes,replayed:true,...(history?{history}:{})};
      }
    }
    throw new StaleWorkspaceError(expectedRevision,actual);
  }

  const current=await readWorkspaceStore(root);
  if(['0.5.2','0.5.3'].includes(current.workspace.formatVersion))requireJsonValue(input,'request');
  fingerprint=createHash('sha256').update(serialize(input)).digest('hex');
  if(expectedRevision!==current.revision)return compareAfterLoss();
  assertGenericWritePreservesSnapshot(current.workspace);
  const prepared=await prepare(current,root);
  assertGenericWritePreservesSnapshot(prepared.workspace);
  if(prepared.workspace.formatVersion!==current.workspace.formatVersion)throw Error('workspace version changed during transaction');
  if(['0.5.2','0.5.3'].includes(prepared.workspace.formatVersion))await validateWorkspace(prepared.workspace);
  const receipt={requestId,fingerprint,changes:prepared.changes};
  let warning;
  try{
    warning=await publishNewFile(join(root,file(nextRevision)),serialize({
      format,version,revision:nextRevision,workspace:prepared.workspace,checkpoints:prepared.checkpoints??current.checkpoints,receipt,
    }));
  }catch(error){
    if(error.code==='EEXIST'||error.cause?.code==='EEXIST')return compareAfterLoss();
    throw error;
  }
  return {revision:nextRevision,changes:prepared.changes,replayed:false,
    ...(['mailuo-relation-layer-deletion-history','mailuo-relation-reconnect-history'].includes(prepared.history?.format)?{history:prepared.history}:{}),...(warning?{warning}:{})};
}
