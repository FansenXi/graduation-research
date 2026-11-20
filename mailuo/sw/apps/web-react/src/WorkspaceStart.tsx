import {useEffect,useRef,useState,type ChangeEvent} from 'react';
import {newWorkspaceEntry,parseWorkspace,parseWorkspaceArchive,resumeWorkspaceHref,saveLocal} from './workspace';

export function WorkspaceStart(){
  const [resume,setResume]=useState<string>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const fileInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    let active=true;
    void resumeWorkspaceHref().then(href=>{if(active)setResume(href);}).catch(()=>{
      if(active)setError('暂时无法读取本地工作区。');
    });
    return ()=>{active=false;};
  },[]);

  async function importFile(event:ChangeEvent<HTMLInputElement>){
    const input=event.currentTarget;
    const file=input.files?.[0];
    input.value='';
    if(!file||busy)return;
    setBusy(true);
    setError('');
    try{
      const entry=newWorkspaceEntry();
      const workspace=file.name.toLowerCase().endsWith('.zip')
        ?await parseWorkspaceArchive(new Uint8Array(await file.arrayBuffer()))
        :await parseWorkspace(await file.text(),entry.id);
      await saveLocal(workspace,entry.id);
      window.location.assign(entry.href);
    }catch(cause){
      setError(`导入失败。${cause instanceof Error?cause.message:String(cause)}`);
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
      {busy&&<p role="status">正在导入工作区</p>}
      {error&&<p role="alert">{error}</p>}
    </div>
  </main>;
}
