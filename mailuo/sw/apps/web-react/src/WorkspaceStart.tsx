import {useEffect,useRef,useState,type ChangeEvent} from 'react';
import {listSavedWorkspaces,newWorkspaceEntry,parseWorkspace,parseWorkspaceArchive,resumeWorkspaceHref,saveLocal,workspaceNameFromFile,type SavedWorkspaceLink} from './workspace';
import {disambiguateOptions} from './ReferenceSelect';

export function WorkspaceStart(){
  const [resume,setResume]=useState<string>();
  const [saved,setSaved]=useState<SavedWorkspaceLink[]>([]);
  const [busy,setBusy]=useState(false);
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

  async function importFile(event:ChangeEvent<HTMLInputElement>){
    const input=event.currentTarget;
    const file=input.files?.[0];
    input.value='';
    if(!file||busy)return;
    setBusy(true);
    setError(undefined);
    try{
      const entry=newWorkspaceEntry();
      const workspace=file.name.toLowerCase().endsWith('.zip')
        ?await parseWorkspaceArchive(new Uint8Array(await file.arrayBuffer()))
        :await parseWorkspace(await file.text(),entry.id);
      await saveLocal(workspace,entry.id,workspaceNameFromFile(file.name));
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
        <input className="sr-only" ref={fileInput} tabIndex={-1} type="file" accept=".json,.zip" onChange={event=>void importFile(event)}/>
      </div>
      <p>支持工作区 JSON、ZIP 或类型 Schema。</p>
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
