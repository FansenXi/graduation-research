import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../dist/project-files/src/project-codec.js';
import {catalogHistory} from './workspace-history-node-store.mjs';
import {hashBytes as hash} from './history-journal.mjs';

const clone=value=>structuredClone(value);
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export async function projectSessionIds(root){
  const entries=await readdir(root,{withFileTypes:true});
  return entries.filter(entry=>entry.isDirectory()&&uuid.test(entry.name)).map(entry=>entry.name);
}
const utcTime=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
function sessionMetadata(metadata,bytes){
  if(!metadata||![1,2].includes(metadata.version)||metadata.sha256!==hash(bytes))throw Error('项目来源校验失败');
  if(metadata.version===1)return {createdAt:null,source:{kind:'unknown'}};
  const source=metadata.source;
  if(!utcTime(metadata.createdAt)||!source||!['new','file','checkpoint','unknown'].includes(source.kind)||
    source.kind==='checkpoint'&&(!uuid.test(source.parentSessionId)||typeof source.checkpointId!=='string'||!source.checkpointId||!Number.isSafeInteger(source.sourceRevision)||source.sourceRevision<0))
    throw Error('项目会话元数据无效');
  return {createdAt:metadata.createdAt,source:clone(source)};
}

export async function readSessionSource(root,sessionId){
  if (typeof sessionId !== 'string' || !uuid.test(sessionId)) throw Error('项目会话不存在');
  const directory = join(root, sessionId);
  const [bytes, metadataBytes] = await Promise.all([
    readFile(join(directory, 'source.mlproj')), readFile(join(directory, 'session.json')),
  ]);
  const metadata = JSON.parse(metadataBytes.toString('utf8'));
  const sessionInfo=sessionMetadata(metadata,bytes);
  sessionInfo.named=metadata.name!==undefined;
  const project = await decodeProject(bytes);
  if(metadata.name!==undefined){
    if(typeof metadata.name!=='string'||!metadata.name.trim())throw Error('项目名称无效');
    project.manifest.name=metadata.name;
  }
  if (metadata.projectId !== project.manifest.projectId || project.workspace.formatVersion !== '0.5.3')
    throw Error('项目身份不一致');
  return {directory,project,metadata,sessionInfo,metadataBytes,sourceSize:bytes.length};
}

export function sessionListing(id,session,current){
  if(current.workspaceId!==session.manifest.projectId||current.documentId!==session.documentId)throw Error('项目身份不一致');
  return {sessionId:id,projectId:session.manifest.projectId,name:session.manifest.name,
    revision:current.revision,canUndo:current.canUndo,canRedo:current.canRedo,
    createdAt:session.metadata.createdAt??null,source:clone(session.metadata.source??{kind:'unknown'}),
    checkpoints:current.checkpoints};
}
export function listingFailure(id){
  return {sessionId:id,error:'项目会话暂时无法读取，原数据仍保留'};
}

export async function coldProjectListings(root,ids){
  const result=[];
  for(const id of ids){
    try{
      const {directory,project,sessionInfo,metadata,metadataBytes,sourceSize}=await readSessionSource(root,id);
      const {summary,chain}=await catalogHistory(join(directory,'history'));
      const session={manifest:project.manifest,documentId:project.workspace.id,metadata:sessionInfo};
      result.push({item:sessionListing(id,session,summary),source:metadata.sha256,metadata:hash(metadataBytes),sourceSize,metadataSize:metadataBytes.length,chain});
    }catch{result.push({item:listingFailure(id)});}
  }
  return result;
}
