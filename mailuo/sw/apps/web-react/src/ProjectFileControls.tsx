import {useEffect,useRef,useState,type ChangeEvent} from 'react';
import {ProjectSourceChangedError,ProjectWriteError} from '../../../packages/project-files/src/index.js';
import {BrowserProjectBinding,captureProjectWorkspace,type ProjectOpenDetails,type ProjectPickerHandle} from './project-file-adapter.js';
import type {Workspace} from './workspace.js';
import './project-file-controls.css';

export interface ProjectFileControlsProps {
  workspace:Workspace|null;
  /** Must increase monotonically whenever the host commits a persistent graph or view edit. */
  workspaceRevision:number;
  /** Set to the sessionId supplied by onOpen; clear when changing workspaces elsewhere. */
  activeProjectSessionId?:string;
  /** The host synchronously adopts this workspace and disables editing if readOnly is true. */
  onOpen:(workspace:Workspace,details:ProjectOpenDetails)=>void;
  onDirtyChange?:(dirty:boolean)=>void;
  disabled?:boolean;
}
type Picker=(options:{types:{description:string;accept:Record<string,string[]>}[];multiple:false})=>Promise<ProjectPickerHandle[]>;
function downloadName(name:string,suffix=''):string{
  const safe=name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'-').trim().slice(0,180)||'项目';
  return `${safe}${suffix}.mlproj`;
}
function detail(error:unknown):string{return error instanceof Error?error.message:String(error);}
function openFailure(error:unknown):string{
  const message=detail(error);
  if(message.includes('选择文件时发生变化'))return message;
  if(/unsupported|invalid archive|archive size invalid/i.test(message))return '无法打开项目：文件格式或版本不受支持。';
  if(/checksum|CRC|size mismatch/i.test(message))return '无法打开项目：文件内容校验未通过。';
  return '无法打开项目，请检查文件后重试。';
}

export function ProjectFileControls({workspace,workspaceRevision,activeProjectSessionId,onOpen,onDirtyChange,disabled=false}:ProjectFileControlsProps){
  const [binding,setBinding]=useState<BrowserProjectBinding>();
  const [cleanRevision,setCleanRevision]=useState<number>();
  const [busy,setBusy]=useState(false),[confirmSwitch,setConfirmSwitch]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[backup,setBackup]=useState<string>();
  const [pickerFailed,setPickerFailed]=useState(false);
  const input=useRef<HTMLInputElement>(null),cancelSwitch=useRef<HTMLButtonElement>(null),bindingRef=useRef<BrowserProjectBinding|undefined>(undefined);
  const busyRef=useRef(false);
  const previousRevision=useRef(workspaceRevision);
  const latest=useRef({workspace,workspaceRevision,activeProjectSessionId});
  const pendingChoice=useRef<{binding?:BrowserProjectBinding;revision:number;sessionId?:string;workspaceId?:string}|undefined>(undefined);
  latest.current={workspace,workspaceRevision,activeProjectSessionId};
  const active=!!binding&&activeProjectSessionId===binding.sessionId;
  const dirty=active&&(cleanRevision===undefined||workspaceRevision!==cleanRevision);
  useEffect(()=>{
    if(binding&&cleanRevision===undefined&&activeProjectSessionId===binding.sessionId&&workspace===binding.workspace)
      setCleanRevision(workspaceRevision);
  },[binding,cleanRevision,activeProjectSessionId,workspace,workspaceRevision]);
  useEffect(()=>{onDirtyChange?.(dirty);},[dirty,onDirtyChange]);
  useEffect(()=>{if(confirmSwitch)cancelSwitch.current?.focus();},[confirmSwitch]);
  useEffect(()=>{
    if(previousRevision.current!==workspaceRevision){previousRevision.current=workspaceRevision;setNotice('');}
  },[workspaceRevision]);
  useEffect(()=>{
    if(!dirty)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);
  useEffect(()=>()=>{bindingRef.current?.dispose();},[]);

  function begin():boolean{if(disabled||busyRef.current)return false;busyRef.current=true;setBusy(true);return true;}
  function end(){busyRef.current=false;setBusy(false);}
  function rememberChoice(){
    const current=latest.current;
    const choice={binding:bindingRef.current,revision:current.workspaceRevision,sessionId:current.activeProjectSessionId,workspaceId:current.workspace?.id};
    pendingChoice.current=choice;return choice;
  }
  async function adoptFile(file:File,handle:ProjectPickerHandle|undefined,choice:NonNullable<typeof pendingChoice.current>){
    let next:BrowserProjectBinding|undefined;
    try{
      next=await BrowserProjectBinding.open(new Uint8Array(await file.arrayBuffer()),handle);
      const current=latest.current;
      if(bindingRef.current!==choice.binding||current.workspaceRevision!==choice.revision||
        current.activeProjectSessionId!==choice.sessionId||current.workspace?.id!==choice.workspaceId)
        throw Error('工作区在选择文件时发生变化，当前修改仍在此处。');
      onOpen(next.workspace,next.details());
      const previous=bindingRef.current;bindingRef.current=next;setBinding(next);setCleanRevision(undefined);
      setConfirmSwitch(false);setBackup(undefined);setPickerFailed(false);previous?.dispose();
      setNotice('已打开项目');next=undefined;
    }catch(cause){
      next?.dispose();throw cause;
    }
  }
  async function openFile(file:File,handle?:ProjectPickerHandle){
    if(!begin())return;
    setError('');setNotice('');
    const choice=pendingChoice.current??rememberChoice();
    try{await adoptFile(file,handle,choice);}catch(cause){setError(openFailure(cause));}finally{end();}
  }
  function pickProject(){
    if(disabled||busyRef.current)return;
    setConfirmSwitch(false);setError('');
    const choice=rememberChoice();
    const picker=(window as unknown as {showOpenFilePicker?:Picker}).showOpenFilePicker;
    if(!picker){input.current?.click();return;}
    if(!begin())return;
    let selected=false;
    let request:Promise<ProjectPickerHandle[]>;
    try{request=picker.call(window,{types:[{description:'脉络项目',accept:{'application/zip':['.mlproj']}}],multiple:false});}
    catch(cause){end();setPickerFailed(true);setError(`无法使用系统文件选择器。${detail(cause)}`);return;}
    void request
      .then(async handles=>{selected=true;const handle=handles[0];if(handle)await adoptFile(await handle.getFile(),handle,choice);})
      .catch(cause=>{
        if(cause instanceof DOMException&&cause.name==='AbortError')return;
        if(selected)setError(openFailure(cause));
        else{setPickerFailed(true);setError('无法使用系统文件选择器，请选择项目文件。');}
      }).finally(end);
  }
  function selectInput(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0];event.currentTarget.value='';
    if(file)void openFile(file);
  }
  function stillCurrent(current:BrowserProjectBinding,revision:number):boolean{
    return bindingRef.current===current&&latest.current.activeProjectSessionId===current.sessionId&&latest.current.workspaceRevision===revision;
  }
  async function stageCurrent(current:BrowserProjectBinding,revision:number){
    const currentWorkspace=latest.current.workspace;
    if(!currentWorkspace||latest.current.activeProjectSessionId!==current.sessionId)throw Error('当前工作区已切换，请重新打开项目');
    const snapshot=captureProjectWorkspace(currentWorkspace);
    await current.stage(snapshot);
    if(!stillCurrent(current,revision))throw Error('工作区在准备文件时发生变化，请重试');
  }
  async function saveCurrent():Promise<boolean>{
    const current=bindingRef.current;
    if(!current||!active||!current.canSave||!begin())return false;
    setError('');setNotice('');
    const revision=latest.current.workspaceRevision;
    try{
      const permission=current.requestWritePermission();
      if(!await permission)throw Error('未获得文件写入权限，请下载项目副本');
      if(cleanRevision===undefined)throw Error('项目仍在打开，请稍后重试');
      if(revision!==cleanRevision)await stageCurrent(current,revision);
      const result=await current.save();if(result.backup)setBackup(result.backup);
      if(stillCurrent(current,revision)){setCleanRevision(revision);setNotice('已保存项目，原文件备份已保留。');return true;}
      setNotice('已保存先前版本，当前修改尚未保存。');return false;
    }catch(cause){
      if(cause instanceof ProjectSourceChangedError){if(cause.backup)setBackup(cause.backup);setError('源文件已被其他程序修改。当前修改仍在此处，请重新打开或下载项目副本。');}
      else if(cause instanceof ProjectWriteError){
        if(cause.backup)setBackup(cause.backup);
        setError(cause.outcome==='unknown'?(cause.backup?'保存结果尚不确定，请检查原文件或下载本次保存前备份。当前修改仍在此处。':'保存结果尚不确定，请检查原文件。当前修改仍在此处。'):'保存未完成，当前修改仍在此处。');
      }
      else setError(`无法保存项目。${detail(cause)}`);
      return false;
    }finally{end();}
  }
  async function downloadCurrent(){
    const current=bindingRef.current;
    if(!current||!active||!begin())return;
    setError('');setNotice('');
    const revision=latest.current.workspaceRevision;
    try{
      if(cleanRevision===undefined)throw Error('项目仍在打开，请稍后重试');
      if(revision!==cleanRevision){
        if(current.readOnly)throw Error('项目中的命名快照尚未验证，不能写出修改');
        await stageCurrent(current,revision);
      }
      const prepared=await current.prepareDownload(downloadName(current.name,'-副本'));
      if(!stillCurrent(current,revision))throw Error('工作区在准备文件时发生变化，请重试');
      current.download(prepared);setNotice('已请求下载副本；当前项目的保存状态不变。');
    }catch(cause){setError(`无法下载项目副本。${detail(cause)}`);}finally{end();}
  }
  async function downloadBackup(){
    const current=bindingRef.current;if(!current||!backup||!begin())return;
    setError('');setNotice('');
    try{
      const {session,prepared}=await current.prepareBackupDownload(backup,downloadName(current.name,'-保存前备份'));
      const {downloadPreparedProjectCopy}=await import('../../../packages/project-files/src/index.js');
      downloadPreparedProjectCopy(session,prepared);setNotice('已请求下载保存前的备份。');
    }catch(cause){setError(`无法下载备份。${detail(cause)}`);}finally{end();}
  }
  return <section className="project-file-controls" aria-label="项目文件">
    <div className="project-file-actions">
      <button type="button" disabled={disabled||busy} onClick={()=>dirty?setConfirmSwitch(true):pickProject()}>打开项目</button>
      <button type="button" disabled={disabled||busy||!active||cleanRevision===undefined} onClick={()=>void downloadCurrent()}>下载项目副本</button>
      <button type="button" disabled={disabled||busy||!active||!binding?.canSave||cleanRevision===undefined} onClick={()=>void saveCurrent()}>保存项目</button>
    </div>
    <input ref={input} className="project-file-input" type="file" accept=".mlproj,application/zip" aria-hidden="true" tabIndex={-1} onChange={selectInput}/>
    {pickerFailed&&<button type="button" disabled={disabled||busy} onClick={()=>{rememberChoice();input.current?.click();}}>选择项目文件</button>}
    {binding&&active&&<div className="project-file-state">
      <strong>{binding.name}</strong>
      {binding.readOnly?<p>只读：项目中的命名快照尚未验证。</p>:dirty?<p>有未保存修改</p>:null}
      {!binding.canSave&&!binding.readOnly&&<p>无法直接写回原文件，可下载项目副本。</p>}
      {binding.canSave&&<p className="project-file-detail">保存前会检查并备份原文件；若其他程序同时修改，最后一次检查后仍可能覆盖这些修改。下载副本可保留原文件。</p>}
    </div>}
    {binding&&!active&&<p>当前工作区已切换，请重新打开项目。</p>}
    {confirmSwitch&&<section className="project-file-confirm" role="dialog" aria-label="未保存的修改" onKeyDown={event=>{if(event.key==='Escape')setConfirmSwitch(false);}}>
      <p>当前项目有未保存修改，打开另一个项目会替换当前工作区。</p>
      {binding?.canSave&&<button type="button" disabled={disabled||busy} onClick={()=>void saveCurrent().then(saved=>{if(saved)setConfirmSwitch(false);})}>保存修改</button>}
      <button type="button" disabled={disabled||busy} onClick={pickProject}>放弃并打开</button>
      <button ref={cancelSwitch} type="button" disabled={busy} onClick={()=>setConfirmSwitch(false)}>取消</button>
    </section>}
    {backup&&active&&<button type="button" disabled={disabled||busy} onClick={()=>void downloadBackup()}>下载最近保留的备份</button>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
