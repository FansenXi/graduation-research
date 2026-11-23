import React,{useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ProjectFileControls} from '../../apps/web-react/src/ProjectFileControls.js';
import type {Workspace} from '../../apps/web-react/src/workspace.js';
import {markProjectWorkspaceCache,prepareProjectOpenCache} from '../../apps/web-react/src/project-file-adapter.js';
import {captureWorkspaceCache,saveWorkspaceCache} from '../../apps/web-react/src/app-project-cache.js';
import '../../apps/web-react/src/style.css';

function Harness(){
  const [workspace,setWorkspace]=useState<Workspace|null>(null),[revision,setRevision]=useState(0);
  const [sessionId,setSessionId]=useState<string>(),[readOnly,setReadOnly]=useState(false);
  const [cacheKey,setCacheKey]=useState('state');
  const baselines=useRef(new Map<string,unknown>()),context=useRef({revision,sessionId,cacheKey});
  context.current={revision,sessionId,cacheKey};
  return <main style={{padding:24}}>
    <ProjectFileControls workspace={workspace} workspaceRevision={revision} workspaceCacheKey={cacheKey} activeProjectSessionId={sessionId}
      onPrepareOpen={async preparation=>{
        await prepareProjectOpenCache({...preparation,currentWorkspace:null});
        baselines.current.set(preparation.details.workspaceCacheKey,markProjectWorkspaceCache(structuredClone(preparation.nextWorkspace),preparation.details.readOnly));
      }}
      onPrepareWrite={async preparation=>{
        const valid=()=>context.current.revision===preparation.revision&&context.current.cacheKey===preparation.cacheKey&&context.current.sessionId===preparation.sessionId;
        if(!valid())throw Error('工作区已变化');
        const saved=await saveWorkspaceCache(markProjectWorkspaceCache(captureWorkspaceCache(preparation.workspace),false),preparation.cacheKey,baselines.current.get(preparation.cacheKey),valid);
        baselines.current.set(preparation.cacheKey,saved);
      }}
      onOpen={(next,details)=>{(window as Window&{projectSessionId?:string}).projectSessionId=details.sessionId;setWorkspace(next);setSessionId(details.sessionId);setCacheKey(details.workspaceCacheKey);setReadOnly(details.readOnly);setRevision(value=>value+1);}}
      onDirtyChange={dirty=>{(window as Window&{projectDirty?:boolean}).projectDirty=dirty;}}/>
    <p aria-label="当前对象">{String(workspace?.editor.snapshot.records.get('person:a')?.fields.name??'无项目')}</p>
    <p aria-label="当前视图">{workspace?.view.id??'无视图'}</p>
    <button disabled={!workspace||readOnly} onClick={()=>{
      if(!workspace)return;
      const record=workspace.editor.snapshot.records.get('person:a');if(!record)throw Error('missing fixture record');
      workspace.editor.transact([{type:'record.upsert',value:{...record,fields:{...record.fields,name:record.fields.name==='页面修改'?'再次修改':'页面修改'}}}]);
      setRevision(value=>value+1);
    }}>修改对象名称</button>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
