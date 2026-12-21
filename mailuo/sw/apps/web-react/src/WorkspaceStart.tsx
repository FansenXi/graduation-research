import {startTransition,useEffect,useRef,useState,type ChangeEvent} from 'react';
import {openFailure} from './ProjectFileControls';
import type {ProjectPickerHandle} from './project-file-adapter';
import {ProjectClient,type RemoteProjectListing} from './project-client';
import {ProjectSessions} from './ProjectSessions';
import {subscribeRecentEdits} from './recent-session';

const samples:string[]=JSON.parse(typeof document==='undefined'?'[]':document.getElementById('mailuo-samples')?.textContent||'[]');

type Picker=(options:{types:{description:string;accept:Record<string,string[]>}[];multiple:false})=>Promise<ProjectPickerHandle[]>;
export function WorkspaceStart({onOpenProject,onNewProject,onImportWorkspace}:{onOpenProject:(file:File,handle?:ProjectPickerHandle)=>Promise<void>;onNewProject:()=>Promise<void>;onImportWorkspace:(file:File)=>Promise<void>}){
  const [sessions,setSessions]=useState<RemoteProjectListing[]>([]);
  const [busy,setBusy]=useState(false);
  const [pickerFailed,setPickerFailed]=useState(false);
  const [pendingFile,setPendingFile]=useState<File>();
  const [error,setError]=useState<{message:string;detail:string}>();
  const fileInput=useRef<HTMLInputElement>(null);
  const projectInput=useRef<HTMLInputElement>(null),busyRef=useRef(false);
  const resumeCatalog=useRef<()=>void>(()=>{});
  useEffect(()=>{
    let active=true,sequence=0,deferred=false,initial=true,lastStarted=0;
    let timer:ReturnType<typeof setTimeout>|undefined;
    async function load(){
      timer=undefined;
      if(busyRef.current){deferred=true;return;}
      deferred=false;lastStarted=Date.now();const request=++sequence;
      try{
        const items=await ProjectClient.list();
        if(!active||request!==sequence)return;
        if(busyRef.current){deferred=true;return;}
        initial=false;
        startTransition(()=>setSessions(previous=>{
          if(!active||request!==sequence)return previous;
          if(busyRef.current){deferred=true;return previous;}
          return items;
        }));
      }catch(cause){
        if(active&&request===sequence&&initial&&!busyRef.current)setError({message:'本机项目服务暂时不可用。',detail:String(cause)});
      }
    }
    function schedule(immediate=false){
      if(timer!==undefined){
        if(!immediate)return;
        clearTimeout(timer);
      }
      if(immediate)sequence++;
      if(busyRef.current){deferred=true;timer=undefined;return;}
      // Coalesce bursts and cap catalog requests during continuous typing.
      timer=setTimeout(()=>void load(),immediate?0:Math.max(300,1500-(Date.now()-lastStarted)));
    }
    resumeCatalog.current=()=>{if(deferred)schedule();};
    const refresh=()=>schedule(true);
    const unsubscribe=subscribeRecentEdits(()=>schedule(),refresh);
    const visible=()=>{if(document.visibilityState==='visible')refresh();};
    window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',visible);
    void load();
    return ()=>{active=false;sequence++;if(timer!==undefined)clearTimeout(timer);unsubscribe();window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',visible);resumeCatalog.current=()=>{};};
  },[]);
  useEffect(()=>{if(!busy)resumeCatalog.current();},[busy]);

  function selectImportFile(event:ChangeEvent<HTMLInputElement>){
    const input=event.currentTarget;
    const file=input.files?.[0];
    input.value='';
    if(!file||busyRef.current)return;
    setPendingFile(file);
  }
  async function openProject(file:File,handle?:ProjectPickerHandle){
    try{await onOpenProject(file,handle);}
    catch(cause){setError({message:openFailure(cause),detail:String(cause)});}
    finally{busyRef.current=false;setBusy(false);}
  }
  async function openSample(index:number){
    if(busyRef.current||!samples[index])return;
    busyRef.current=true;setBusy(true);setError(undefined);
    try{
      const response=await fetch('/samples/'+index+'.mlproj');
      if(!response.ok)throw Error('HTTP '+response.status);
      await openProject(new File([await response.blob()],samples[index]));
    }catch(cause){
      setError({message:'无法读取示例项目。',detail:String(cause)});
      busyRef.current=false;setBusy(false);
    }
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
    const file=pendingFile;if(!file||busyRef.current)return;
    busyRef.current=true;setPendingFile(undefined);
    setBusy(true);
    setError(undefined);
    try{
      await onImportWorkspace(file);
    }catch(cause){
      const detail=cause instanceof Error?cause.message:String(cause);
      const message=cause instanceof SyntaxError?'文件内的 JSON 无法解析。':
        detail==='unsupported package'?'工作区文件的格式或版本不受支持。':
        file.name.toLowerCase().endsWith('.zip')?'这个 ZIP 无法读取为有效的工作区。':'无法读取工作区或类型定义。';
      setError({message:`导入失败。${message}`,detail});
    }finally{busyRef.current=false;setBusy(false);}
  }

  return <main className="workspace-start">
    <header className="workspace-start-header"><strong>脉络</strong><span>本机项目</span></header>
    <aside className="workspace-start-rail" aria-label="工作区"><strong>工作区</strong><span>项目</span></aside>
    <div className="workspace-start-content">
      <h1>打开项目</h1>
      <p>继续已有项目会话，或打开文件创建独立会话。</p>
      <div className="workspace-start-actions">
        <button className="primary" type="button" disabled={busy} onClick={pickProject}>打开项目</button>
        <button type="button" disabled={busy}
          onClick={()=>{if(busyRef.current)return;busyRef.current=true;setBusy(true);setError(undefined);void onNewProject().catch(cause=>setError({message:'无法新建项目。',detail:String(cause)})).finally(()=>{busyRef.current=false;setBusy(false);});}}>新建项目</button>
        {!!samples.length&&<select aria-label="打开示例副本" disabled={busy} value="" onChange={event=>void openSample(Number(event.currentTarget.value))}>
          <option value="" disabled>打开示例副本</option>
          {samples.map((file,index)=><option key={file} value={index}>{file.replace(/\.mlproj$/i,'').replaceAll('_',' · ')}</option>)}
        </select>}
        {pickerFailed&&<button type="button" disabled={busy} onClick={()=>projectInput.current?.click()}>选择项目文件</button>}
        <input className="sr-only" ref={projectInput} tabIndex={-1} type="file" accept=".mlproj" onChange={selectProjectFile}/>
        <button className="workspace-start-import" type="button" disabled={busy}
          onClick={()=>fileInput.current?.click()}>导入工作区</button>
        <input className="sr-only" ref={fileInput} tabIndex={-1} type="file" accept=".json,.zip" onChange={selectImportFile}/>
        {busy&&<span role="status">正在准备项目</span>}
      </div>
      {pendingFile&&<section role="dialog" aria-label="导入工作区副本" className="workspace-start-dialog">
        <p>导入「{pendingFile.name}」时会创建独立副本，原文件不会修改。</p>
        <div><button type="button" className="primary" onClick={()=>void importFile()}>导入副本</button>
        <button type="button" onClick={()=>setPendingFile(undefined)}>取消</button></div>
      </section>}
      {error&&<><p role="alert">{error.message}</p><details><summary>错误详情</summary><p>{error.detail}</p></details></>}
      {!!sessions.length&&<ProjectSessions sessions={sessions} busy={busy}/>}
    </div>
  </main>;
}
