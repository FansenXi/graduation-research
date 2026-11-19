import {createHash} from 'node:crypto';
import {mkdir,readFile,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {importWorkspaceJson} from '../dist/package-io/src/index.js';
import {prepareContextCommit,prepareWorkspaceBatch} from '../dist/workspace-commands/src/index.js';
import {publishNewFile} from './publish-new-file.mjs';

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

function validateWorkspace(workspace){
  if(workspace?.format!=='mailuo-workspace')throw Error('expected a mailuo-workspace input');
  const {editor}=importWorkspaceJson(JSON.stringify(workspace),'workspace-store');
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
  validateWorkspace(baseline);
  await mkdir(root);
  const warning=await publishNewFile(join(root,file(0)),serialize({
    format,version,revision:0,workspace:baseline,
  }));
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
  const value=JSON.parse(await readFile(join(directory,file(revision)),'utf8'));
  if(value?.format!==format||value.version!==version||value.revision!==revision||value.workspace?.format!=='mailuo-workspace')
    throw Error(`invalid workspace store generation ${revision}`);
  return value;
}

export async function readWorkspaceStore(directory){
  const revision=await getRevision(directory);
  const {workspace}=await readGeneration(directory,revision);
  return {revision,workspace};
}

export async function previewWorkspaceStore(directory,{expectedRevision,operations}){
  if(!safeRevision(expectedRevision))throw Error('expected revision must be a nonnegative safe integer');
  const {revision,workspace}=await readWorkspaceStore(directory);
  if(revision!==expectedRevision)throw new StaleWorkspaceError(expectedRevision,revision);
  const {changes}=prepareWorkspaceBatch(workspace,operations);
  return {revision,changes};
}

/** CAS between independent processes. Only a successful exclusive publication claims the next revision. */
export async function commitWorkspaceStore(directory,{expectedRevision,requestId,operations}){
  if(!safeRevision(expectedRevision)||!safeRevision(expectedRevision+1))throw Error('expected revision must allow a new generation');
  if(typeof requestId!=='string'||!/^[a-zA-Z0-9:_-]{1,128}$/.test(requestId))throw Error('invalid request ID');
  const input=structuredClone(operations);
  const fingerprint=createHash('sha256').update(serialize(input)).digest('hex');
  const root=resolve(directory);
  const nextRevision=expectedRevision+1;

  async function compareAfterLoss(){
    const actual=await getRevision(root);
    if(actual>=nextRevision){
      const known=await readGeneration(root,nextRevision);
      if(known.receipt?.requestId===requestId){
        if(known.receipt.fingerprint!==fingerprint)throw Error('request ID was already used with different operations at this revision');
        return {revision:nextRevision,changes:known.receipt.changes,replayed:true};
      }
    }
    throw new StaleWorkspaceError(expectedRevision,actual);
  }

  const {revision,workspace}=await readWorkspaceStore(root);
  if(expectedRevision!==revision)return compareAfterLoss();
  const prepared=prepareWorkspaceBatch(workspace,input);
  const receipt={requestId,fingerprint,changes:prepared.changes};
  let warning;
  try{
    warning=await publishNewFile(join(root,file(nextRevision)),serialize({
      format,version,revision:nextRevision,workspace:prepared.workspace,receipt,
    }));
  }catch(error){
    if(error.code==='EEXIST'||error.cause?.code==='EEXIST')return compareAfterLoss();
    throw error;
  }
  return {revision:nextRevision,changes:prepared.changes,replayed:false,...(warning?{warning}:{})};
}
