import {parseCitations,parseSourceVersions,prepareCitationBatchV2,sourceVersionMap,validateCitationResources,type CitationEntity,type CitationLocator,type SourceVersionEntity} from '../../../packages/citation-engine/src/index.js';
import {decodeWorkspaceV2,decodeWorkspaceV3,type PortablePackV2} from '../../../packages/package-io/src/index.js';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';
import type {GraphSnapshot} from '../../../packages/core-model/src/index.js';
import {captureLocalWorkspace,contextReferences,materializeWorkspace,serializeWorkspace,workspaceFromLocalSession,type Workspace} from './workspace';

export type CitationEdit=
  | {type:'source.version.upsert';value:SourceVersionEntity}
  | {type:'citation.set';value:CitationEntity}
  | {type:'citation.reverify';id:string;expectedVersionId:string;expectedLocator:CitationLocator;locator:CitationLocator};

export function readWorkspaceCitations(exchange:Workspace['exchangeState'],snapshot:GraphSnapshot){
  if(!exchange)return undefined;
  try{
    const versions=parseSourceVersions(exchange.raw.sourceVersions??[]);
    const citations=parseCitations(exchange.raw.citations??[]);
    return {evidence:{
      sources:snapshot.sources,
      sourceVersions:sourceVersionMap(versions),
      citations:new Map(citations.map(citation=>[citation.id,citation])),
    }};
  }catch(error){
    return {error:error instanceof Error?error.message:String(error)};
  }
}

export async function stageWorkspaceCitationEdit(workspace:Workspace,edit:CitationEdit):Promise<Workspace>{
  const exchange=workspace.exchangeState;
  if(!exchange)throw Error('当前工作区使用旧版格式，请先创建支持来源版本的副本。');
  const session=captureLocalWorkspace(workspace),capturedEdit=structuredClone(edit);
  const frozen=workspaceFromLocalSession(session),baseline=serializeWorkspace(frozen);
  const raw=await materializeWorkspace(frozen);
  if(raw.formatVersion==='0.5.1')throw Error('当前工作区使用旧版格式，请先创建支持来源版本的副本。');
  const v3=raw.formatVersion==='0.5.3';
  const prepared=prepareCitationBatchV2(v3?{...raw,formatVersion:'0.5.2'}:raw,[capturedEdit]);
  const next=v3?{...prepared.workspace,formatVersion:'0.5.3'}:prepared.workspace;
  const decoded=v3?await decodeWorkspaceV3(JSON.stringify(next)):await decodeWorkspaceV2(JSON.stringify(next));
  if(!sameValue(session,captureLocalWorkspace(workspace))||!sameValue(edit,capturedEdit))throw Error('工作区已变化，请重新编辑引文。');
  return {...workspace,exchangeState:{raw:decoded.raw,baseline}};
}

export async function createVersionedWorkspaceCopy(workspace:Workspace,id:string):Promise<Workspace>{
  const baseline=serializeWorkspace({...workspace,id});
  const raw:PortablePackV2={...baseline,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  const decoded=await decodeWorkspaceV2(JSON.stringify(raw));
  return {...workspace,id,exchangeState:{raw:decoded.raw,baseline}};
}

export function checkCitationReferencesAfterGraphEdit(exchange:Workspace['exchangeState'],snapshot:GraphSnapshot):void{
  const resources=readWorkspaceCitations(exchange,snapshot);
  if(resources?.error)throw Error('无法核对引文或正文版本的引用，本次历史操作未应用。');
  if(!resources?.evidence)return;
  const {sourceVersions,citations}=resources.evidence;
  try{
    validateCitationResources(contextReferences(snapshot),[...sourceVersions.values()],[...citations.values()]);
  }catch{
    throw Error('此步骤会影响已经登记的引文或正文版本，请保留它们引用的记录。');
  }
}
