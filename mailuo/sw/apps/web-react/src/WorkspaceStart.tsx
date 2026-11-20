import {useEffect,useRef,useState,type ChangeEvent} from 'react';
import {listSavedWorkspaces,newWorkspaceEntry,resumeWorkspaceHref,workspaceNameFromFile,type SavedWorkspaceLink} from './workspace';
import {disambiguateOptions} from './ReferenceSelect';
import {captureWorkspaceCache,createWorkspaceCache} from './app-project-cache';
import {createImportedProjectCache} from './project-file-adapter';
import {prepareWorkspaceFileImport} from './import-workspace-file';

export function WorkspaceStart(){
  const [resume,setResume]=useState<string>();
  const [saved,setSaved]=useState<SavedWorkspaceLink[]>([]);
  const [busy,setBusy]=useState(false);
  const [pendingFile,setPendingFile]=useState<File>();
  const [error,setError]=useState<{message:string;detail:string}>();
  const fileInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    let active=true;
    void Promise.all([resumeWorkspaceHref(),listSavedWorkspaces()]).then(([href,links])=>{
      if(active){setResume(href);setSaved(links);}
    }).catch(cause=>{
      if(active)setError({message:'暂时无法读取本地工作区。',detail:String(cause)});
    });
    return ()=>{active=false;};
  },[]);

  function selectImportFile(event:ChangeEvent<HTMLInputElement>){
    const input=event.currentTarget;
    const file=input.files?.[0];
    input.value='';
    if(!file||busy)return;
    setPendingFile(file);
  }
  async function importFile(){
    const file=pendingFile;if(!file||busy)return;
    setPendingFile(undefined);
    setBusy(true);
    setError(undefined);
    try{
      const entry=newWorkspaceEntry();
      const {workspace,projectBytes}=await prepareWorkspaceFileImport(file,entry.id);
      if(projectBytes)await createImportedProjectCache(entry.id,workspace,projectBytes);
      else{
        await createWorkspaceCache(captureWorkspaceCache(workspace),entry.id,{name:workspaceNameFromFile(file.name)});
        try{localStorage.setItem('mailuo.recent-workspace.v1',entry.id);}catch{/* cache already committed */}
      }
      window.location.assign(entry.href);
    }catch(cause){
      const detail=cause instanceof Error?cause.message:String(cause);
      const message=cause instanceof SyntaxError?'文件内的 JSON 无法解析。':
        detail==='unsupported package'?'工作区文件的格式或版本不受支持。':
        file.name.toLowerCase().endsWith('.zip')?'这个 ZIP 无法读取为有效的工作区。':'无法读取工作区或类型定义。';
      setError({message:`导入失败。${message}`,detail});
      setBusy(false);
    }
  }

  return <main className="workspace-start">
    <div className="workspace-start-content">
      <h1>脉络</h1>
      <div className="workspace-start-actions">
        <button className="primary" type="button" disabled={busy}
          onClick={()=>window.location.assign(newWorkspaceEntry().href)}>新建工作区</button>
        <button className="workspace-start-import" type="button" disabled={busy}
          onClick={()=>fileInput.current?.click()}>导入工作区</button>
        <input className="sr-only" ref={fileInput} tabIndex={-1} type="file" accept=".json,.zip" onChange={selectImportFile}/>
      </div>
      <p>支持工作区 JSON、ZIP 或类型 Schema。支持的旧版工作区会转换为新版副本，原文件会保留在本地缓存中。</p>
      {pendingFile&&<section role="dialog" aria-label="导入工作区副本">
        <p>导入「{pendingFile.name}」时会创建独立副本。旧版工作区会迁移到当前格式，原文件不会修改。</p>
        <button type="button" onClick={()=>void importFile()}>导入副本</button>
        <button type="button" onClick={()=>setPendingFile(undefined)}>取消</button>
      </section>}
      {resume&&!busy&&<a href={resume}>继续上次的工作区</a>}
      {!!saved.length&&!busy&&<section className="saved-workspaces" aria-label="已保存的工作区">
        <h2>已保存的工作区</h2>
        <ul>{disambiguateOptions(saved.map(item=>({id:item.href,label:item.name,
          context:item.savedAt?new Date(item.savedAt).toLocaleString('zh-CN',{hour12:false}):undefined}))).map(item=>
          <li key={item.id}><a href={item.id}>{item.label}</a></li>)}</ul>
      </section>}
      {busy&&<p role="status">正在导入工作区</p>}
      {error&&<><p role="alert">{error.message}</p><details><summary>错误详情</summary><p>{error.detail}</p></details></>}
    </div>
  </main>;
}
