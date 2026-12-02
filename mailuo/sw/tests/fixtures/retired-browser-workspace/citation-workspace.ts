import {prepareCitationBatchV2,type CitationEntity,type CitationLocator,type SourceVersionEntity} from '../../../packages/citation-engine/src/index.js';
import {decodeWorkspaceV2,decodeWorkspaceV3} from '../../../packages/package-io/src/index.js';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';
import {captureLocalWorkspace,materializeWorkspace,serializeWorkspace,workspaceFromLocalSession,type Workspace} from './workspace';

export type CitationEdit=
  | {type:'source.version.upsert';value:SourceVersionEntity}
  | {type:'citation.set';value:CitationEntity}
  | {type:'citation.reverify';id:string;expectedVersionId:string;expectedLocator:CitationLocator;locator:CitationLocator};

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
