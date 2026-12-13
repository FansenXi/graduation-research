import {createPortal} from 'react-dom';
import {useEffect,useLayoutEffect,useRef,useState,type ChangeEvent} from 'react';
import {ProjectSourceChangedError,ProjectWriteError} from '../../../packages/project-files/src/index.js';
import type {ProjectPickerHandle} from './project-file-adapter.js';
import type {ProjectChoice,ProjectService} from './project-service.js';
import {projectTransferLabel} from './project-copy-state';
import './project-file-controls.css';

export interface ProjectFileControlsProps {
  service:ProjectService; saveHost?:HTMLElement|null; saveRef?:import('react').Ref<HTMLButtonElement>;
  onQuickSave?:()=>void; onDirtyChange?:(dirty:boolean)=>void; shouldWarnBeforeUnload?:()=>boolean; disabled?:boolean;
}
type Picker=(options:{types:{description:string;accept:Record<string,string[]>}[];multiple:false})=>Promise<ProjectPickerHandle[]>;
function downloadName(name:string,suffix=''){return `${name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'-').trim().slice(0,180)||'项目'}${suffix}.mlproj`;}
function detail(error:unknown){return error instanceof Error?error.message:String(error);}
export function openFailure(error:unknown):string{return `无法打开项目：${detail(error)}`;}

export function ProjectFileControls({service,saveHost,saveRef,onQuickSave,onDirtyChange,shouldWarnBeforeUnload,disabled=false}:ProjectFileControlsProps){
  const [,refresh]=useState(0),[busy,setBusy]=useState(false),[confirmSwitch,setConfirmSwitch]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[pickerFailed,setPickerFailed]=useState(false);
  const input=useRef<HTMLInputElement>(null),busyRef=useRef(false),choice=useRef<ProjectChoice|undefined>(undefined);
  const model=service.view(),binding=service.fileState(),active=service.isActive(),dirty=service.isDirty();
  const copy=service.requestedCopy();
  const warn=useRef(shouldWarnBeforeUnload);warn.current=shouldWarnBeforeUnload;
  useLayoutEffect(()=>{onDirtyChange?.(dirty);},[dirty,onDirtyChange]);
  useEffect(()=>{setNotice('');setError('');setConfirmSwitch(false);},[binding?.sessionId]);
  useEffect(()=>{if(!dirty&&!model.pendingDraft)return;const onBefore=(event:BeforeUnloadEvent)=>{if(warn.current?.()===false)return;event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',onBefore);return()=>window.removeEventListener('beforeunload',onBefore);},[dirty,model.pendingDraft]);
  function begin(){if(disabled||busyRef.current)return false;busyRef.current=true;setBusy(true);setError('');setNotice('');return true;}
  function end(){busyRef.current=false;setBusy(false);}
  async function adopt(file:File,handle:ProjectPickerHandle|undefined,expected:ProjectChoice){
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(!service.choiceCurrent(expected,true))throw Error('项目或输入已变化，请先处理草稿后重新选择文件。');
    await service.open(bytes,handle,expected,file.name);refresh(x=>x+1);setConfirmSwitch(false);setPickerFailed(false);setNotice(`已打开文件「${file.name}」。`);
  }
  function pickProject(){
    if(model.pendingDraft){setError('请先处理尚未生效的输入，再打开其他项目。');return;}
    if(!begin())return;const expected=service.choice();choice.current=expected;
    const picker=(window as unknown as {showOpenFilePicker?:Picker}).showOpenFilePicker;
    if(!picker){end();input.current?.click();return;}
    let selected=false;
    try{void picker.call(window,{types:[{description:'脉络项目',accept:{'application/zip':['.mlproj']}}],multiple:false}).then(async handles=>{selected=true;const handle=handles[0];if(handle)await adopt(await handle.getFile(),handle,expected);}).catch(cause=>{if(cause instanceof DOMException&&cause.name==='AbortError')return;if(!selected)setPickerFailed(true);setError(openFailure(cause));}).finally(end);}
    catch(cause){end();setPickerFailed(true);setError(openFailure(cause));}
  }
  function selectInput(event:ChangeEvent<HTMLInputElement>){const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(!file||!begin())return;const expected=choice.current??service.choice();void adopt(file,undefined,expected).catch(cause=>setError(openFailure(cause))).finally(end);}
  async function saveCurrent(){
    if(!active||!binding?.canSave||model.pendingDraft||!begin())return false;
    try{const expected=service.choice(),permission=service.requestWritePermission(),result=await service.save(expected,permission);refresh(x=>x+1);setNotice(result.saved?`已写回${fileName?`「${fileName}」`:'原文件'}，原文件备份已保留。`:`已写回${fileName?`「${fileName}」`:'原文件'}的先前版本，当前修改尚未确认。`);return result.saved;}
    catch(cause){if(cause instanceof ProjectSourceChangedError)setError('源文件已被其他程序修改，请下载项目副本或重新打开。');else if(cause instanceof ProjectWriteError)setError(cause.outcome==='unknown'?'保存结果尚不确定，请检查原文件或下载保存前备份。':'保存未完成，当前修改仍在项目中。');else setError(`无法保存项目：${detail(cause)}`);return false;}finally{end();}
  }
  async function downloadCurrent(){
    if(!active||!binding||model.pendingDraft||!begin())return;
    try{
      await service.download(service.choice(),downloadName(binding.name,'-副本'));
      refresh(x=>x+1);
    }catch(cause){setError(`无法下载项目副本：${detail(cause)}`);}
    finally{end();}
  }
  async function downloadBackup(){if(!binding||!begin())return;try{await service.downloadBackup(downloadName(binding.name,'-保存前备份'));setNotice('已请求下载保存前备份。');}catch(cause){setError(`无法下载备份：${detail(cause)}`);}finally{end();}}
  const canWrite=!disabled&&!busy&&!model.pendingDraft&&active&&service.isReady();
  const fileName=active?binding?.fileName:undefined;
  return <section className="project-file-controls" aria-label="项目文件">
    {saveHost&&createPortal(<button type="button" ref={saveRef} title={binding?.canSave?'写回原文件（Ctrl / ⌘ + S）':'下载项目副本（Ctrl / ⌘ + S）'} aria-keyshortcuts="Control+S Meta+S" disabled={!canWrite} onClick={()=>{onQuickSave?.();if(binding?.canSave)void saveCurrent();else void downloadCurrent();}}>{binding?.canSave?'写回原文件':'下载副本'}</button>,saveHost)}
    <div className="project-file-actions"><button type="button" disabled={disabled||busy} onClick={()=>dirty||model.pendingDraft?setConfirmSwitch(true):pickProject()}>打开项目</button>
      <button type="button" disabled={!canWrite} onClick={()=>void downloadCurrent()}>下载项目副本</button>
      <button type="button" disabled={!canWrite||!binding?.canSave} onClick={()=>void saveCurrent()}>写回原文件</button></div>
    <input ref={input} className="project-file-input" type="file" accept=".mlproj,application/zip" aria-hidden="true" tabIndex={-1} onChange={selectInput}/>
    {pickerFailed&&<button type="button" disabled={disabled||busy} onClick={()=>{choice.current=service.choice();input.current?.click();}}>选择项目文件</button>}
    {model.pendingDraft&&<p>编辑面板中有尚未生效的内容，请先处理。</p>}
    {binding&&active&&<div className="project-file-state">
      <strong>{binding.name}</strong>
      <div className="project-file-versions" role="status" aria-label="文件状态">
        {fileName&&<div><span>原文件</span><span>{fileName}</span>
          <b>{binding.readOnly?'只读':dirty?'未写回':'已打开'}</b></div>}
        {!fileName&&<div><span>项目</span><span>{binding.readOnly?'只读':'未绑定原文件'}</span></div>}
        {copy&&<div data-copy={copy.status}><span>副本</span><span>{copy.name}</span>
          <b>{copy.status==='current'?'当前内容 · 已请求下载':copy.status==='changed'?'请求下载后有改动':'修改待确认'}</b></div>}
      </div>
      <details><summary>项目会话</summary>
        <label>项目会话 ID <input readOnly value={binding.sessionId} onFocus={event=>event.currentTarget.select()}/></label>{' '}
        <button type="button" onClick={()=>{if(!navigator.clipboard){setError('无法自动复制，请选择会话 ID 后复制。');return;}void navigator.clipboard.writeText(binding.sessionId).then(()=>setNotice('已复制项目会话 ID。')).catch(()=>setError('无法自动复制，请选择会话 ID 后复制。'));}}>复制会话 ID</button>
      </details>
    </div>}
    {confirmSwitch&&<section className="project-file-confirm" role="dialog" aria-label="未保存的修改" onKeyDown={event=>{if(event.key==='Escape')setConfirmSwitch(false);}}>
      <p>{model.pendingDraft?'请先处理尚未生效的输入，再打开其他项目。':projectTransferLabel(copy,!!fileName)}</p>
      {binding?.canSave&&!model.pendingDraft&&<button type="button" disabled={busy} onClick={()=>void saveCurrent()}>保存修改</button>}
      <button type="button" disabled={busy||model.pendingDraft} onClick={pickProject}>切换并打开</button><button type="button" disabled={busy} onClick={()=>setConfirmSwitch(false)}>取消</button></section>}
    {service.hasBackup()&&active&&<button type="button" disabled={disabled||busy} onClick={()=>void downloadBackup()}>下载最近保留的备份</button>}
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
  </section>;
}
