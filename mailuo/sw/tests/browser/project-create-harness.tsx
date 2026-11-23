import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ProjectFileControls} from '../../apps/web-react/src/ProjectFileControls.js';
import {loadProjectRecoverySource,markProjectWorkspaceCache,prepareProjectOpenCache,type ProjectOpenPreparation} from '../../apps/web-react/src/project-file-adapter.js';
import {captureWorkspaceCache,saveWorkspaceCache} from '../../apps/web-react/src/app-project-cache.js';
import {loadInitial,localWorkspaceKey,parseWorkspace,restoreLocalWithBaseline,saveLocal,selectWorkspaceView,serializeWorkspace,type Workspace} from '../../apps/web-react/src/workspace.js';
import {defaultNodeOperations,defaultRelationOperations,executeGraphBatch} from '../../packages/workspace-commands/src/index.js';
import '../../apps/web-react/src/style.css';

declare global {interface Window {retainedFixture:unknown;projectDirty?:boolean;exportWorkspace?:()=>unknown;prepareMode?:'fail'|'block';prepareStarted?:boolean;prepareReturned?:boolean;releasePrepare?:()=>void;nextProjectCacheKey?:string;lastPreparation?:ProjectOpenPreparation;}}
function Harness(){
  const [workspace,setWorkspace]=useState<Workspace|null>(null),[revision,setRevision]=useState(0);
  const [sessionId,setSessionId]=useState<string>(),[origin,setOrigin]=useState<'new-v3'|'standalone-v2'|'project-v2-recovery'|undefined>('new-v3');
  const [fingerprint,setFingerprint]=useState<string>(),[canSave,setCanSave]=useState(false),[readOnly,setReadOnly]=useState(false),[cacheKey,setCacheKey]=useState(localWorkspaceKey);
  const [showControls,setShowControls]=useState(true);
  const baselines=useRef(new Map<string,unknown>()),context=useRef({revision,sessionId,cacheKey,fingerprint});
  context.current={revision,sessionId,cacheKey,fingerprint};
  useEffect(()=>{void (async()=>{
    const restored=await restoreLocalWithBaseline(),saved=restored?.workspace;let source;
    if(restored)baselines.current.set(localWorkspaceKey,restored.baseline);
    try{source=await loadProjectRecoverySource(localWorkspaceKey);}catch{/* Keep the cached workspace even if its source metadata is unreadable. */}
    if(saved){
      setWorkspace(saved);
      if(source&&saved.id===source.projectId){setFingerprint(source.originalSha256);setOrigin('project-v2-recovery');}
      else setOrigin(undefined);
    }else setWorkspace(await loadInitial(null));
  })();},[]);
  useEffect(()=>{window.exportWorkspace=workspace?()=>serializeWorkspace(workspace):undefined;},[workspace,revision]);
  return <main style={{padding:24}}>
    {showControls&&<ProjectFileControls workspace={workspace} workspaceRevision={revision} workspaceCacheKey={cacheKey} activeProjectSessionId={sessionId} workspaceOrigin={origin} recoverySourceSha256={fingerprint}
      onPrepareOpen={async preparation=>{
        if(window.prepareMode==='fail')throw Error('simulated cache failure');
        await prepareProjectOpenCache(preparation);window.lastPreparation=preparation;window.nextProjectCacheKey=preparation.details.workspaceCacheKey;
        baselines.current.set(preparation.details.workspaceCacheKey,markProjectWorkspaceCache(structuredClone(preparation.nextWorkspace),preparation.details.readOnly));
        if(window.prepareMode==='block'){window.prepareStarted=true;await new Promise<void>(resolve=>{window.releasePrepare=resolve;});window.prepareReturned=true;}
      }}
      onPrepareWrite={async preparation=>{
        const valid=()=>context.current.revision===preparation.revision&&context.current.cacheKey===preparation.cacheKey&&
          context.current.sessionId===preparation.sessionId&&context.current.fingerprint===preparation.digest;
        if(!valid())throw Error('工作区已变化');
        const saved=await saveWorkspaceCache(markProjectWorkspaceCache(captureWorkspaceCache(preparation.workspace),false),preparation.cacheKey,baselines.current.get(preparation.cacheKey),valid);
        baselines.current.set(preparation.cacheKey,saved);
      }}
      onOpen={(next,details)=>{
        setWorkspace(next);setSessionId(details.sessionId);setCacheKey(details.workspaceCacheKey);setFingerprint(details.originalSha256);setCanSave(details.canSave);setReadOnly(details.readOnly);setRevision(value=>value+1);
        history.replaceState(null,'',`?workspace=${details.workspaceCacheKey.slice('workspace:'.length)}`);
      }}
      onDirtyChange={dirty=>{window.projectDirty=dirty;}}/>}
    <p aria-label="项目绑定">{canSave?'已绑定可写文件':'未绑定可写文件'}</p>
    <p aria-label="缓存位置">{cacheKey}</p>
    <p aria-label="工作区身份">{workspace?.id??'加载中'}</p>
    <p aria-label="节点数量">{workspace?.editor.snapshot.records.size??0}</p>
    <button disabled={!workspace||readOnly} onClick={()=>{
      if(!workspace)return;
      const editor=workspace.editor;
      executeGraphBatch(editor,defaultNodeOperations(editor,{recordId:'record:a',typeId:'record.default',name:'甲'}));
      executeGraphBatch(editor,[{type:'record.upsert',value:{id:'record:b',typeId:'record.default',schemaVersion:1,fields:{name:'乙'},legacy:{note:'保留'}}},
        {type:'source.upsert',value:{id:'source:letter',title:'原始记录',uri:'archive:letter',metadata:{archiveId:'A-1',tags:['原件']}}}]);
      executeGraphBatch(editor,defaultRelationOperations(editor,{relationId:'relation:a-b',typeId:'relation.default',sourceId:'record:a',targetId:'record:b'}));
      const display={format:'mailuo-authored-display',version:1,layers:[{id:'layer:one',name:'研究层',visible:true}],
        nodeDisplays:[{id:'display:a',entityId:'record:a',layerId:'layer:one',position:{x:10,y:20}},
          {id:'display:b',entityId:'record:b',layerId:'layer:one',position:{x:50,y:60}}],
        relationDisplays:[{id:'display:relation',relationId:'relation:a-b',layerId:'layer:one',branches:[
          {id:'branch:source',role:'source',participantId:'record:a',nodeDisplayId:'display:a'},
          {id:'branch:target',role:'target',participantId:'record:b',nodeDisplayId:'display:b'}]}],
        extension:{keep:['用户图层扩展']}};
      workspace.viewEditor.transact([{type:'view.setting',key:'authoredDisplay',value:display}],editor.snapshot);
      workspace.view=workspace.viewEditor.view;setRevision(value=>value+1);
    }}>建立节点与图层</button>
    <button onClick={()=>void (async()=>{
      const next=await parseWorkspace(JSON.stringify(window.retainedFixture));setWorkspace(selectWorkspaceView(next,'view:legacy'));setSessionId(undefined);setCanSave(false);setOrigin('standalone-v2');setRevision(value=>value+1);
    })()}>打开合成来源工作区</button>
    <button disabled={!workspace} onClick={()=>{
      if(!workspace)return;
      const current=serializeWorkspace(workspace);
      const raw={...current,formatVersion:'0.5.3',exchange:{format:'mailuo-exchange',version:1}};
      setWorkspace({...workspace,exchangeState:{raw,baseline:current} as unknown as Workspace['exchangeState']});
      setSessionId(undefined);setCanSave(false);setOrigin('standalone-v2');setRevision(value=>value+1);
    }}>模拟 V3 工作区</button>
    <button onClick={()=>{setOrigin(undefined);setRevision(value=>value+1);}}>模拟未知来源</button>
    <button onClick={()=>setShowControls(false)}>卸载项目控件</button>
    <button disabled={!workspace?.exchangeState} onClick={()=>{
      if(!workspace?.exchangeState)return;
      const raw=structuredClone(workspace.exchangeState.raw);
      Object.defineProperty(raw.relations[0],'mailuoRelationCompletion',{value:{state:'pending'},enumerable:true});
      setWorkspace({...workspace,exchangeState:{...workspace.exchangeState,raw}});setRevision(value=>value+1);
    }}>模拟新版本关系状态</button>
    <button disabled={!workspace?.exchangeState} onClick={()=>{
      if(!workspace?.exchangeState)return;
      const baseline=structuredClone(workspace.exchangeState.baseline);
      baseline.records[0].fields.name='不匹配的基线';
      setWorkspace({...workspace,exchangeState:{...workspace.exchangeState,baseline}});setRevision(value=>value+1);
    }}>模拟缓存基线不符</button>
    <button disabled={!workspace?.exchangeState} onClick={()=>{
      if(!workspace?.exchangeState)return;
      const raw=structuredClone(workspace.exchangeState.raw);
      raw.records[0].fields.name='不匹配的原工作区';
      setWorkspace({...workspace,exchangeState:{...workspace.exchangeState,raw}});setRevision(value=>value+1);
    }}>模拟缓存原工作区不符</button>
    <button disabled={!workspace} onClick={()=>void (async()=>{
      if(!workspace)return;await saveLocal(workspace,cacheKey);document.body.dataset.cached='yes';
    })()}>缓存新工作区</button>
    <button disabled={!workspace} onClick={()=>{
      if(!workspace)return;
      const first=workspace.editor.snapshot.records.values().next().value;
      if(!first)throw Error('missing record');
      executeGraphBatch(workspace.editor,[{type:'record.upsert',value:{...first,fields:{...first.fields,name:'刷新前修改'}}}]);
      setRevision(value=>value+1);
    }}>修改缓存对象</button>
    <button disabled={!workspace||!fingerprint} onClick={()=>void (async()=>{
      if(!workspace||!fingerprint)return;
      const saved=await saveWorkspaceCache(markProjectWorkspaceCache(captureWorkspaceCache(workspace),false),cacheKey,baselines.current.get(cacheKey));
      baselines.current.set(cacheKey,saved);
      document.body.dataset.cached='yes';
    })()}>缓存工作区和来源摘要</button>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
