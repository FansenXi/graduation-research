import {createWorkspaceHistoryApi,digestHistoryRequest,verifyWorkspaceHistoryTransition,
  type WorkspaceHistoryInspection,type WorkspaceHistoryStore} from '../../../packages/workspace-commands/src/index.js';
import {inspectCurrentHistoryForCreate,inspectTrustedWorkspaceHistorySession,prepareTrustedE7HistoryMigration} from '../../../packages/workspace-commands/src/workspace-history.js';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';
import {captureWorkspaceCache} from './app-project-cache.js';
import {markProjectWorkspaceCache,readProjectCacheMarker} from './project-file-adapter.js';
import {materializeWorkspace,parseWorkspace,selectWorkspaceView,workspaceFromLocalSession,type SavedWorkspace} from './workspace.js';
import {confirmWorkspaceHistoryCache,createWorkspaceHistoryCache,migrateWorkspaceHistoryCache,publishWorkspaceHistoryCache,readWorkspaceHistoryCache,
  type WorkspaceHistoryCacheRecord} from './workspace-history-cache.js';

export {createWorkspaceHistoryApi};

interface BrowserHistoryOptions {
  key:string;
  expectedWorkspace:()=>SavedWorkspace|undefined;
  stillCurrent?:()=>boolean;
  onPublish?:(workspace:SavedWorkspace)=>void;
  onPublicationError?:(error:unknown)=>void;
}

async function inspectPair(workspace:unknown,history:unknown,id:string):Promise<{
  record:WorkspaceHistoryCacheRecord;inspection:WorkspaceHistoryInspection}>{
  if(!history||typeof history!=='object'||Array.isArray(history)||!workspace||typeof workspace!=='object')
    throw Error('工作区或操作历史缓存不完整');
  const record=history as WorkspaceHistoryCacheRecord;
  if(record.format!=='mailuo-workspace-history-cache'||record.version!==1||
    !sameValue(record.workspace,workspace))throw Error('工作区与操作历史不一致，请恢复副本');
  const inspection=await inspectTrustedWorkspaceHistorySession(record.serialized);
  if(inspection.workspaceId!==id||record.revision!==inspection.revision)
    throw Error('操作历史的工作区身份或修订号不一致');
  const raw=await materializeWorkspace(workspaceFromLocalSession(record.workspace));
  if(!sameValue(raw,inspection.workspace))throw Error('缓存内容与操作历史不一致，请保留草稿');
  return {record,inspection};
}
async function materializeNext(previous:SavedWorkspace,raw:Readonly<Record<string,unknown>>):Promise<SavedWorkspace>{
  const active=workspaceFromLocalSession(previous);
  let next=selectWorkspaceView(await parseWorkspace(JSON.stringify(raw)),active.view.id);
  // Rehydration always marks this as a local session; publish that same value so
  // the following automatic cache save does not diverge from the history pair.
  next={...next,localSnapshotSession:1};
  let result=captureWorkspaceCache(next);
  const marker=readProjectCacheMarker(previous);
  if(marker==='invalid'||marker==='read-only')throw Error('当前项目为只读，无法修改操作历史');
  if(marker==='writable')result=markProjectWorkspaceCache(result,false);
  if(!sameValue(await materializeWorkspace(workspaceFromLocalSession(result)),raw))
    throw Error('操作结果无法完整保存到本地缓存');
  return result;
}

/** One IndexedDB transaction publishes the verified history and the exact workspace together. */
export function createBrowserWorkspaceHistoryStore(options:BrowserHistoryOptions):WorkspaceHistoryStore{
  const {key}=options;
  const stillCurrent=()=>options.stillCurrent?.()??true;
  async function readAuthority(id:string){
    for(;;){
      const pair=await readWorkspaceHistoryCache(key);if(pair.history===undefined)return undefined;
      const record=pair.history as WorkspaceHistoryCacheRecord;
      if(!record||record.format!=='mailuo-workspace-history-cache'||record.version!==1||!sameValue(record.workspace,pair.workspace))throw Error('工作区与操作历史不一致，请恢复副本');
      const envelope=JSON.parse(record.serialized) as {version?:unknown};
      if(envelope.version===1){
        const migrated=await prepareTrustedE7HistoryMigration(record.serialized),inspection=await inspectTrustedWorkspaceHistorySession(migrated);
        if(inspection.workspaceId!==id||record.revision!==inspection.revision||!sameValue(await materializeWorkspace(workspaceFromLocalSession(record.workspace)),inspection.workspace))
          throw Error('工作区与操作历史不一致，请恢复副本');
        if(!await migrateWorkspaceHistoryCache(key,record,migrated,stillCurrent))continue;
        continue;
      }
      return inspectPair(pair.workspace,pair.history,id);
    }
  }
  return {
    async read(id){
      const result=await readAuthority(id);if(!result)return undefined;const {record}=result;
      return {revision:record.revision,serialized:record.serialized};
    },
    async create(id,serialized){
      const expected=options.expectedWorkspace();
      if(!expected)throw Error('当前工作区缓存尚未准备好');
      const inspection=await inspectCurrentHistoryForCreate(serialized);
      if(inspection.workspaceId!==id||!sameValue(await materializeWorkspace(workspaceFromLocalSession(expected)),inspection.workspace))
        throw Error('工作区与新建操作历史不一致');
      await createWorkspaceHistoryCache(key,expected,{revision:inspection.revision,serialized},stillCurrent);
    },
    async compareAndSwap(input){
      const saved=structuredClone(input),digest=await digestHistoryRequest(saved.request);
      if(saved.request.workspaceId!==saved.workspaceId||saved.request.requestId!==saved.requestId||
        saved.request.expectedRevision!==saved.expectedRevision||saved.requestDigest!==digest)
        throw Error('操作历史请求无效');
      for(;;){
        const authority=await readAuthority(saved.workspaceId);if(!authority)throw Error('操作历史缓存不存在');
        const {record,inspection}=authority;
        const receipt=inspection.receipts.find(item=>item.requestId===saved.requestId);
        if(receipt||inspection.revision!==saved.expectedRevision||inspection.digest!==saved.expectedDigest){
          if(!await confirmWorkspaceHistoryCache(key,record))continue;
          if(receipt&&inspection.untrustedRequestIds.includes(saved.requestId))return {status:'result-unknown',currentSerialized:record.serialized};
          if(receipt)return receipt.requestDigest===saved.requestDigest?
            {status:'replayed',committedRevision:receipt.committedRevision,currentSerialized:record.serialized}:
            {status:'request-conflict',currentSerialized:record.serialized};
          return {status:'stale',currentSerialized:record.serialized};
        }
        const checked=await verifyWorkspaceHistoryTransition(record.serialized,saved.nextSerialized,saved.request,undefined,saved.focusOwner);
        const next=await materializeNext(record.workspace,checked.next.workspace);
        try{
          await publishWorkspaceHistoryCache(key,record,next,{revision:checked.next.revision,serialized:saved.nextSerialized},stillCurrent);
        }catch(error){
          if(!stillCurrent())throw error;
          const updated=await readWorkspaceHistoryCache(key);
          if(sameValue(updated.history,record)&&sameValue(updated.workspace,record.workspace))throw error;
          continue;
        }
        // Publication already succeeded. A notification failure must not report it as an uncommitted edit.
        try{options.onPublish?.(next);}catch(error){
          try{options.onPublicationError?.(error);}catch(reportError){console.error('操作已提交，但界面恢复提示失败',reportError);}
          if(!options.onPublicationError)console.error('操作已提交，但界面缓存通知失败',error);
        }
        return {status:'committed',committedRevision:checked.next.revision,currentSerialized:saved.nextSerialized};
      }
    },
  };
}
