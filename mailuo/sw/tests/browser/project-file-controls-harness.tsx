import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ProjectFileControls} from '../../apps/web-react/src/ProjectFileControls.js';
import {ProjectService,type ProjectServiceHost} from '../../apps/web-react/src/project-service.js';
import {workspaceFromLocalSession,type SavedWorkspace,type Workspace} from '../../apps/web-react/src/workspace.js';
import {markProjectWorkspaceCache,prepareProjectOpenCache} from '../../apps/web-react/src/project-file-adapter.js';
import {captureWorkspaceCache,saveWorkspaceCache} from '../../apps/web-react/src/app-project-cache.js';
import '../../apps/web-react/src/style.css';

function Harness(){
  const [workspace,setWorkspace]=useState<Workspace|null>(null),[revision,setRevision]=useState(0);
  const [sessionId,setSessionId]=useState<string>(),[digest,setDigest]=useState<string>(),[readOnly,setReadOnly]=useState(false),[ready,setReady]=useState(false);
  const [cacheKey,setCacheKey]=useState('state');
  const baselines=useRef(new Map<string,SavedWorkspace>()),context=useRef({revision,sessionId,cacheKey,digest});
  const host=useRef<ProjectServiceHost|undefined>(undefined),serviceRef=useRef<ProjectService|undefined>(undefined);
  if(!serviceRef.current)serviceRef.current=new ProjectService(()=>{if(!host.current)throw Error('host unavailable');return host.current;});
  const service=serviceRef.current;context.current={revision,sessionId,cacheKey,digest};
  host.current={workspace,revision,draftRevision:0,cacheKey,sessionId,digest,pendingDraft:false,readOnly,
    expectedWorkspace:key=>baselines.current.get(key),stillCurrent:key=>context.current.cacheKey===key,
    stillRevision:(key,value)=>context.current.cacheKey===key&&context.current.revision===value,
    published:(key,value)=>{baselines.current.set(key,value);},
    prepareOpen:async preparation=>{
      await prepareProjectOpenCache({...preparation,currentWorkspace:null});
      baselines.current.set(preparation.details.workspaceCacheKey,markProjectWorkspaceCache(structuredClone(preparation.nextWorkspace),preparation.details.readOnly));
    },
    prepareWrite:async preparation=>{
      const valid=()=>context.current.revision===preparation.revision&&context.current.cacheKey===preparation.cacheKey&&context.current.sessionId===preparation.sessionId;
      if(!valid())throw Error('工作区已变化');
      const saved=await saveWorkspaceCache(markProjectWorkspaceCache(captureWorkspaceCache(preparation.workspace),false),preparation.cacheKey,baselines.current.get(preparation.cacheKey),valid);
      baselines.current.set(preparation.cacheKey,saved);
    },
    adoptOpen:(next,details)=>{
      const adopted=workspaceFromLocalSession(captureWorkspaceCache(next));if(next.localSnapshotSession!==1)delete adopted.localSnapshotSession;
      (window as Window&{projectSessionId?:string}).projectSessionId=details.sessionId;setWorkspace(adopted);setSessionId(details.sessionId);
      setDigest(details.originalSha256);setCacheKey(details.workspaceCacheKey);setReadOnly(details.readOnly);setRevision(value=>value+1);
    },
  };
  useEffect(()=>{setReady(false);if(workspace&&!readOnly)void service.activateHistory().then(()=>setReady(true)).catch(console.error);},[service,workspace?.id,cacheKey,readOnly]);
  useEffect(()=>()=>service.dispose(),[service]);
  return <main style={{padding:24}}>
    <ProjectFileControls service={service} onDirtyChange={dirty=>{(window as Window&{projectDirty?:boolean}).projectDirty=dirty;}}/>
    <p aria-label="当前对象">{String(workspace?.editor.snapshot.records.get('person:a')?.fields.name??'无项目')}</p>
    <p aria-label="当前视图">{workspace?.view.id??'无视图'}</p>
    <button disabled={!workspace||readOnly||!ready} onClick={()=>void (async()=>{
      if(!workspace)return;const record=workspace.editor.snapshot.records.get('person:a');if(!record)throw Error('missing fixture record');
      const result=await service.edit({kind:'edit',operations:[{type:'record.upsert',value:{...record,fields:{...record.fields,name:record.fields.name==='页面修改'?'再次修改':'页面修改'}}}]});
      setWorkspace(result.workspace);setRevision(value=>value+1);
    })()}>修改对象名称</button>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
