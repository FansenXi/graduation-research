import {useEffect,useRef,useState,type ChangeEvent} from 'react';
import {listSavedWorkspaces,newWorkspaceEntry,resumeWorkspaceHref,workspaceNameFromFile,type SavedWorkspaceLink} from './workspace';
import {disambiguateOptions} from './ReferenceSelect';
import {ProjectService} from './project-service';
import {prepareWorkspaceFileImport} from './import-workspace-file';
import {openFailure} from './ProjectFileControls';
import type {ProjectPickerHandle} from './project-file-adapter';

type Picker=(options:{types:{description:string;accept:Record<string,string[]>}[];multiple:false})=>Promise<ProjectPickerHandle[]>;
export function WorkspaceStart({onOpenProject}:{onOpenProject:(file:File,handle?:ProjectPickerHandle)=>Promise<void>}){
  const [resume,setResume]=useState<string>();
  const [saved,setSaved]=useState<SavedWorkspaceLink[]>([]);
  const [busy,setBusy]=useState(false);
  const [pickerFailed,setPickerFailed]=useState(false);
  const [pendingFile,setPendingFile]=useState<File>();
  const [error,setError]=useState<{message:string;detail:string}>();
  const fileInput=useRef<HTMLInputElement>(null);
  const projectInput=useRef<HTMLInputElement>(null),busyRef=useRef(false);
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
  async function openProject(file:File,handle?:ProjectPickerHandle){
    try{await onOpenProject(file,handle);}
    catch(cause){setError({message:openFailure(cause),detail:String(cause)});}
    finally{busyRef.current=false;setBusy(false);}
  }
  function pickProject(){
    if(busyRef.current)return;
    setError(undefined);
    const picker=(window as unknown as {showOpenFilePicker?:Picker}).showOpenFilePicker;
    if(!picker){projectInput.current?.click();return;}
    busyRef.current=true;setBusy(true);
    try{
      void picker.call(window,{types:[{description:'脉络项目',accept:{'application/zip':['.mlproj']}}],multiple:false})
        .then(async handles=>{const handle=handles[0];if(handle)await openProject(await handle.getFile(),handle);else{busyRef.current=false;setBusy(false);}})
        .catch(cause=>{if(!(cause instanceof DOMException&&cause.name==='AbortError')){setPickerFailed(true);setError({message:'无法使用系统文件选择器，请选择项目文件。',detail:String(cause)});}busyRef.current=false;setBusy(false);});
    }catch(cause){setPickerFailed(true);setError({message:'无法使用系统文件选择器，请选择项目文件。',detail:String(cause)});busyRef.current=false;setBusy(false);}
  }
  function selectProjectFile(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0];event.currentTarget.value='';
    if(!file||busyRef.current)return;
    busyRef.current=true;setBusy(true);setError(undefined);void openProject(file);
  }
  async function importFile(){
    const file=pendingFile;if(!file||busy)return;
    setPendingFile(undefined);
    setBusy(true);
    setError(undefined);
    try{
      const entry=newWorkspaceEntry();
      const {workspace,projectBytes}=await prepareWorkspaceFileImport(file,entry.id);
      await ProjectService.createImportedWorkspace(entry.id,workspace,projectBytes,workspaceNameFromFile(file.name));
      if(!projectBytes){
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
        <button type="button" disabled={busy} onClick={pickProject}>打开项目</button>
        {pickerFailed&&<button type="button" disabled={busy} onClick={()=>projectInput.current?.click()}>选择项目文件</button>}
        <input className="sr-only" ref={projectInput} tabIndex={-1} type="file" accept=".mlproj" onChange={selectProjectFile}/>
        <button className="workspace-start-import" type="button" disabled={busy}
          onClick={()=>fileInput.current?.click()}>导入工作区</button>
        <input className="sr-only" ref={fileInput} tabIndex={-1} type="file" accept=".json,.zip" onChange={selectImportFile}/>
      </div>
      <p>打开项目文件，或导入工作区 JSON、ZIP 和类型 Schema。</p>
      {pendingFile&&<section role="dialog" aria-label="导入工作区副本">
        <p>导入「{pendingFile.name}」时会创建独立副本，原文件不会修改。</p>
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
      {busy&&<p role="status">正在准备项目</p>}
      {error&&<><p role="alert">{error.message}</p><details><summary>错误详情</summary><p>{error.detail}</p></details></>}
    </div>
  </main>;
}
