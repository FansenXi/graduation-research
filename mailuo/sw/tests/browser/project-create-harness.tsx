import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ProjectFileControls} from '../../apps/web-react/src/ProjectFileControls.js';
import {ProjectService,type ProjectServiceHost} from '../../apps/web-react/src/project-service.js';
import {loadProjectRecoverySource,markProjectWorkspaceCache,prepareProjectOpenCache,type ProjectOpenPreparation} from '../../apps/web-react/src/project-file-adapter.js';
import {captureWorkspaceCache,createWorkspaceCache,saveWorkspaceCache} from '../../apps/web-react/src/app-project-cache.js';
import {loadInitial,localWorkspaceKey,parseWorkspace,restoreLocalWithBaseline,saveLocal,selectWorkspaceView,serializeWorkspace,workspaceFromLocalSession,type SavedWorkspace,type Workspace} from '../../apps/web-react/src/workspace.js';
import {defaultNodeOperations,defaultRelationOperations,executeGraphBatch} from '../../packages/workspace-commands/src/index.js';
import {WorkspaceEditor} from '../../packages/command-engine/src/index.js';
import '../../apps/web-react/src/style.css';

declare global {interface Window {retainedFixture:unknown;projectDirty?:boolean;exportWorkspace?:()=>unknown;prepareMode?:'fail'|'block';prepareStarted?:boolean;prepareReturned?:boolean;releasePrepare?:()=>void;nextProjectCacheKey?:string;lastPreparation?:ProjectOpenPreparation;}}
function Harness(){
  const [workspace,setWorkspace]=useState<Workspace|null>(null),[revision,setRevision]=useState(0);
  const [sessionId,setSessionId]=useState<string>(),[origin,setOrigin]=useState<'new-v3'|'standalone-v2'|'project-v2-recovery'|undefined>('new-v3');
  const [fingerprint,setFingerprint]=useState<string>(),[canSave,setCanSave]=useState(false),[readOnly,setReadOnly]=useState(false),[cacheKey,setCacheKey]=useState(localWorkspaceKey);
  const [showControls,setShowControls]=useState(true);
  const [historyReady,setHistoryReady]=useState(false);
  const baselines=useRef(new Map<string,SavedWorkspace>()),context=useRef({revision,sessionId,cacheKey,fingerprint});
  const host=useRef<ProjectServiceHost|undefined>(undefined),serviceRef=useRef<ProjectService|undefined>(undefined);
  if(!serviceRef.current)serviceRef.current=new ProjectService(()=>{if(!host.current)throw Error('host unavailable');return host.current;});
  const service=serviceRef.current;
  context.current={revision,sessionId,cacheKey,fingerprint};
  host.current={workspace,revision,draftRevision:0,cacheKey,sessionId,digest:fingerprint,origin,pendingDraft:false,readOnly,
    expectedWorkspace:key=>baselines.current.get(key),stillCurrent:key=>context.current.cacheKey===key,
    stillRevision:(key,value)=>context.current.cacheKey===key&&context.current.revision===value,
    published:(key,value)=>{baselines.current.set(key,value);},
    prepareOpen:async preparation=>{
      if(window.prepareMode==='fail')throw Error('simulated cache failure');
      await prepareProjectOpenCache(preparation);window.lastPreparation=preparation;window.nextProjectCacheKey=preparation.details.workspaceCacheKey;
      baselines.current.set(preparation.details.workspaceCacheKey,markProjectWorkspaceCache(structuredClone(preparation.nextWorkspace),preparation.details.readOnly));
      if(window.prepareMode==='block'){window.prepareStarted=true;await new Promise<void>(resolve=>{window.releasePrepare=resolve;});window.prepareReturned=true;}
    },
    prepareWrite:async preparation=>{
      const valid=()=>context.current.revision===preparation.revision&&context.current.cacheKey===preparation.cacheKey&&
        context.current.sessionId===preparation.sessionId&&context.current.fingerprint===preparation.digest;
      if(!valid())throw Error('工作区已变化');
      const saved=await saveWorkspaceCache(markProjectWorkspaceCache(captureWorkspaceCache(preparation.workspace),false),preparation.cacheKey,baselines.current.get(preparation.cacheKey),valid);
      baselines.current.set(preparation.cacheKey,saved);
    },
    adoptOpen:(next,details)=>{
      const adopted=workspaceFromLocalSession(captureWorkspaceCache(next));if(next.localSnapshotSession!==1)delete adopted.localSnapshotSession;
      setWorkspace(adopted);setSessionId(details.sessionId);setCacheKey(details.workspaceCacheKey);setFingerprint(details.originalSha256);setCanSave(details.canSave);setReadOnly(details.readOnly);setRevision(value=>value+1);
      history.replaceState(null,'',`?workspace=${details.workspaceCacheKey.slice('workspace:'.length)}`);
    },
  };
  useEffect(()=>{void (async()=>{
    const restored=await restoreLocalWithBaseline(),saved=restored?.workspace;let source;
    if(restored)baselines.current.set(localWorkspaceKey,restored.baseline as SavedWorkspace);
    try{source=await loadProjectRecoverySource(localWorkspaceKey);}catch{/* Keep the cached workspace even if its source metadata is unreadable. */}
    if(saved){
      setWorkspace(saved);
      if(source&&saved.id===source.projectId){setFingerprint(source.originalSha256);setOrigin('project-v2-recovery');}
      else setOrigin(undefined);
    }else{const initial=await loadInitial(null);const saved=await createWorkspaceCache(captureWorkspaceCache(initial),localWorkspaceKey,{newV3:true});baselines.current.set(localWorkspaceKey,saved);setWorkspace(initial);}
  })();},[]);
  useEffect(()=>{setHistoryReady(false);if(workspace&&!readOnly&&workspace.exchangeState?.raw.formatVersion==='0.5.3')void service.activateHistory().then(()=>setHistoryReady(true)).catch(console.error);},[service,workspace?.id,cacheKey,readOnly]);
  useEffect(()=>{window.exportWorkspace=workspace?()=>serializeWorkspace(workspace):undefined;},[workspace,revision]);
  return <main style={{padding:24}}>
    {showControls&&<ProjectFileControls service={service}
      onDirtyChange={dirty=>{window.projectDirty=dirty;}}/>}
    <p aria-label="项目绑定">{canSave?'已绑定可写文件':'未绑定可写文件'}</p>
    <p aria-label="缓存位置">{cacheKey}</p>
    <p aria-label="工作区身份">{workspace?.id??'加载中'}</p>
    <p aria-label="节点数量">{workspace?.editor.snapshot.records.size??0}</p>
    <button disabled={!workspace||readOnly||!historyReady} onClick={()=>void (async()=>{
      if(!workspace)return;
      const editor=WorkspaceEditor.restoreSession(workspace.editor.exportSession());
      const first=defaultNodeOperations(editor,{recordId:'record:a',typeId:'record.default',name:'甲'});executeGraphBatch(editor,first);
      const middle=[{type:'record.upsert' as const,value:{id:'record:b',typeId:'record.default',schemaVersion:1,fields:{name:'乙'},legacy:{note:'保留'}}},
        {type:'source.upsert' as const,value:{id:'source:letter',title:'原始记录',uri:'archive:letter',metadata:{archiveId:'A-1',tags:['原件']}}}];executeGraphBatch(editor,middle);
      const relation=defaultRelationOperations(editor,{relationId:'relation:a-b',typeId:'relation.default',sourceId:'record:a',targetId:'record:b'});
      const display={format:'mailuo-authored-display',version:1,layers:[{id:'layer:one',name:'研究层',visible:true,mailuoLayerDepth:{format:'mailuo-authored-layer-depth',version:1,depth:0}}],
        nodeDisplays:[{id:'display:a',entityId:'record:a',layerId:'layer:one',position:{x:10,y:20}},
          {id:'display:b',entityId:'record:b',layerId:'layer:one',position:{x:50,y:60}}],
        relationDisplays:[{id:'display:relation',relationId:'relation:a-b',layerId:'layer:one',branches:[
          {id:'branch:source',role:'source',participantId:'record:a',nodeDisplayId:'display:a'},
          {id:'branch:target',role:'target',participantId:'record:b',nodeDisplayId:'display:b'}]}],
        extension:{keep:['用户图层扩展']}};
      const result=await service.edit({kind:'edit',operations:[...first,...middle,...relation,{type:'view.edit',viewId:workspace.view.id,operations:[{type:'view.setting',key:'authoredDisplay',value:display}]}]});
      setWorkspace(result.workspace);setRevision(value=>value+1);
    })()}>建立节点与图层</button>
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
    <button disabled={!workspace} onClick={()=>void (async()=>{
      if(!workspace)return;
      const first=workspace.editor.snapshot.records.values().next().value;
      if(!first)throw Error('missing record');
      const result=await service.edit({kind:'edit',operations:[{type:'record.upsert',value:{...first,fields:{...first.fields,name:'刷新前修改'}}}]});
      setWorkspace(result.workspace);setRevision(value=>value+1);
    })()}>修改缓存对象</button>
    <button disabled={!workspace||!fingerprint} onClick={()=>void (async()=>{
      if(!workspace||!fingerprint)return;
      const saved=await saveWorkspaceCache(markProjectWorkspaceCache(captureWorkspaceCache(workspace),false),cacheKey,baselines.current.get(cacheKey));
      baselines.current.set(cacheKey,saved);
      document.body.dataset.cached='yes';
    })()}>缓存工作区和来源摘要</button>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
