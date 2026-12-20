import type {EditActivity} from './edit-activity';
import {useEditPending} from './EditButton';
import {createPortal} from 'react-dom';
import {useEffect,useLayoutEffect,useRef,useState,type ChangeEvent} from 'react';
import {ProjectSourceChangedError,ProjectWriteError} from '../../../packages/project-files/src/index.js';
import type {ProjectPickerHandle} from './project-file-adapter.js';
import type {ProjectChoice,ProjectService} from './project-service.js';
import {projectTransferLabel,projectSaveAction,visibilityWriteback,copyChangeLabel,type FileWriteIssue} from './project-copy-state';
import './project-file-controls.css';

export interface ProjectFileControlsProps {
  blockedBy?:EditActivity;
  open:boolean; service:ProjectService; saveHost?:HTMLElement|null; saveRef?:import('react').Ref<HTMLButtonElement>;
  onShowFiles?:()=>void; onFileChange?:()=>void; onDirtyChange?:(dirty:boolean)=>void; shouldWarnBeforeUnload?:()=>boolean; disabled?:boolean;
  onRefreshSession:()=>Promise<void>; refreshDisabled:boolean; onHome:()=>void;
}
type Picker=(options:{types:{description:string;accept:Record<string,string[]>}[];multiple:false})=>Promise<ProjectPickerHandle[]>;
type SwitchRequest={kind:'pick';fallback:boolean}|{kind:'source';expected:ProjectChoice};
const issues:Record<FileWriteIssue,string>={
  changed:'原文件已被其他程序修改，本次未写回。',
  missing:'找不到原文件，本次未写回。',
  unknown:'写回结果尚不确定，请核对原文件。',
};
function downloadName(name:string,suffix=''){return `${name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'-').trim().slice(0,180)||'项目'}${suffix}.mlproj`;}
function detail(error:unknown){return error instanceof Error?error.message:String(error);}
export function openFailure(error:unknown):string{return `无法打开项目：${detail(error)}`;}

export function ProjectFileControls({open,service,saveHost,saveRef,onShowFiles,onFileChange,onDirtyChange,shouldWarnBeforeUnload,
  disabled:inactive=false,blockedBy,onRefreshSession,refreshDisabled,onHome}:ProjectFileControlsProps){
  const disabled=useEditPending(blockedBy)||inactive;
  const [,refresh]=useState(0),[busy,setBusy]=useState(false),[switchRequest,setSwitchRequest]=useState<SwitchRequest>();
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[pickerFailed,setPickerFailed]=useState(false);
  const input=useRef<HTMLInputElement>(null),busyRef=useRef(false),choice=useRef<ProjectChoice|undefined>(undefined);
  const model=service.view(),binding=service.fileState(),active=service.isActive(),dirty=service.isDirty();
  const copy=service.requestedCopy(),saveAction=projectSaveAction(binding);
  const warn=useRef(shouldWarnBeforeUnload);warn.current=shouldWarnBeforeUnload;
  useLayoutEffect(()=>{onDirtyChange?.(dirty);},[dirty,onDirtyChange]);
  useEffect(()=>{setNotice('');setError('');setSwitchRequest(undefined);setPickerFailed(false);},[binding?.sessionId]);
  useEffect(()=>{setNotice('');},[model.revision]);
  useEffect(()=>{if(!open)setSwitchRequest(undefined);},[open]);
  useEffect(()=>{if(!dirty&&!model.pendingDraft)return;const onBefore=(event:BeforeUnloadEvent)=>{if(warn.current?.()===false)return;event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',onBefore);return()=>window.removeEventListener('beforeunload',onBefore);},[dirty,model.pendingDraft]);
  function begin(){if(disabled||blockedBy?.pending()||busyRef.current)return false;busyRef.current=true;setBusy(true);setError('');setNotice('');return true;}
  function end(){busyRef.current=false;setBusy(false);refresh(x=>x+1);}
  async function adopt(file:File,handle:ProjectPickerHandle|undefined,expected:ProjectChoice){
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(!service.choiceCurrent(expected,true))throw Error('项目或输入已变化，请先处理草稿后重新选择文件。');
    await service.open(bytes,handle,expected,file.name);
    setSwitchRequest(undefined);setPickerFailed(false);
  }
  function requestOpen(fallback=false){
    if(dirty||model.pendingDraft)setSwitchRequest({kind:'pick',fallback});
    else pickProject(fallback);
  }
  function pickProject(fallback:boolean){
    if(model.pendingDraft){setError('请先处理尚未生效的输入，再打开其他项目。');return;}
    if(!begin())return;const expected=service.choice();choice.current=expected;
    const picker=(window as unknown as {showOpenFilePicker?:Picker}).showOpenFilePicker;
    if(!picker||fallback){end();input.current?.click();return;}
    let selected=false;
    try{void picker.call(window,{types:[{description:'脉络项目',accept:{'application/zip':['.mlproj']}}],multiple:false}).then(async handles=>{selected=true;const handle=handles[0];if(handle)await adopt(await handle.getFile(),handle,expected);}).catch(cause=>{if(cause instanceof DOMException&&cause.name==='AbortError')return;if(!selected)setPickerFailed(true);setError(openFailure(cause));}).finally(end);}
    catch(cause){end();setPickerFailed(true);setError(openFailure(cause));}
  }
  function selectInput(event:ChangeEvent<HTMLInputElement>){const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(!file||!begin())return;const expected=choice.current??service.choice();void adopt(file,undefined,expected).catch(cause=>setError(openFailure(cause))).finally(end);}
  async function reopen(expected:ProjectChoice){
    if(model.pendingDraft||!begin())return;
    try{await service.reopenSource(expected);}
    catch(cause){if(service.fileState()?.issue!=='missing')setError(openFailure(cause));}
    finally{setSwitchRequest(undefined);end();onFileChange?.();}
  }
  async function saveCurrent(){
    if(!active||!binding?.canSave||model.pendingDraft||!begin())return;
    try{
      const expected=service.choice(),permission=service.requestWritePermission();
      const result=await service.save(expected,permission);
      if(!result.saved){
        setNotice(result.reason==='changed'?'已写回较早的内容，当前修改仍待写回。':'项目已切换，请核对先前的原文件。');
        return;
      }
      setSwitchRequest(undefined);
      setNotice(`已写回${fileName?`「${fileName}」`:'原文件'}，原文件备份已保留。`);
    }catch(cause){
      // The binding owns conflicts and uncertain writes across other actions.
      // A one-shot alert is reserved for failures that leave it safe to retry.
      if(cause instanceof ProjectSourceChangedError||cause instanceof ProjectWriteError&&cause.outcome==='unknown')return;
      setError(cause instanceof ProjectWriteError?'写回未完成，当前修改仍在会话中。':`无法写回原文件：${detail(cause)}`);
    }finally{end();onFileChange?.();}
  }
  function quickSave(){
    // A copy already updates the toolbar. Show file controls only for the
    // backup, a pre-existing source conflict or an export problem.
    if(saveAction==='write'||binding?.issue)onShowFiles?.();
    if(saveAction==='write')void saveCurrent();else void downloadCurrent(true);
  }
  async function downloadCurrent(quick=false){
    if(!active||!binding||model.pendingDraft||!begin())return;
    try{await service.download(service.choice(),downloadName(binding.name,'-副本'));}
    catch(cause){
      if(service.fileState()?.sessionId!==binding.sessionId)return;
      setError(`无法下载项目副本：${detail(cause)}`);
      if(quick)onShowFiles?.();
    }
    finally{end();onFileChange?.();}
  }
  async function downloadBackup(){
    if(!binding||!begin())return;
    try{await service.downloadBackup(downloadName(binding.name,'-保存前备份'));setNotice('已请求下载写回前的备份。');}
    catch(cause){setError(`无法下载备份：${detail(cause)}`);}
    finally{end();}
  }
  async function refreshSession(){
    if(refreshDisabled||model.pendingDraft||!begin())return;
    try{await onRefreshSession();}finally{end();}
  }
  const canWrite=!disabled&&!busy&&!model.pendingDraft&&active&&service.isReady();
  const fileName=active?binding?.fileName:undefined;
  const issue=active?binding?.issue:undefined;
  const downloadOnly=!!fileName&&!issue&&!binding?.canSave&&!binding?.readOnly;
  const sourceStatus=issue==='changed'?'已变更':issue==='missing'?'找不到':issue==='unknown'?'待核对':binding?.readOnly?'只读':saveAction==='download'?(dirty?(binding?.visibilityOnly?'仅图层显隐与当前内容不同':'与当前内容不同'):'内容相同'):dirty?(binding?.visibilityOnly?visibilityWriteback:'未写回'):binding?.written?'已写回':'已打开';
  const canRefresh=canWrite&&!refreshDisabled&&!switchRequest;
  const openProject=<button type="button" disabled={disabled||busy} onClick={()=>requestOpen()}>打开项目</button>;
  return <section className="project-file-controls" aria-label="项目文件">
    {saveHost&&createPortal(<button type="button" ref={saveRef} title={saveAction==='write'?'写回原文件（Ctrl / ⌘ + S）':'下载项目副本（Ctrl / ⌘ + S）'} aria-keyshortcuts="Control+S Meta+S" disabled={!canWrite} onClick={quickSave}>{saveAction==='write'?'写回原文件':'下载副本'}</button>,saveHost)}
    {/* Stable commands precede the variable-length filename, session and backup state. */}
    <div className="project-file-actions">
      <button type="button" disabled={!canWrite} onClick={()=>void downloadCurrent()}>下载项目副本</button>
      {issue==='missing'?null:issue
        ?<button type="button" disabled={!canWrite} onClick={()=>setSwitchRequest({kind:'source',expected:service.choice()})}>重新打开原文件</button>
        :(fileName||binding?.canSave)&&<button type="button" disabled={!canWrite||!binding?.canSave} title={downloadOnly?'当前会话没有原文件的写入权限':undefined} onClick={()=>void saveCurrent()}>写回原文件</button>}
    </div>
    <div className="project-file-actions">
      {openProject}
      <button type="button" disabled={busy} onClick={onHome}>返回首页 · 最近项目</button>
    </div>
    {binding&&active&&<div className="project-file-state">
      <strong>{binding.name}</strong>
      <div className="project-file-versions" role="status" aria-label="文件状态">
        {fileName&&<div><span>原文件</span><span>{fileName}</span><b><span>{sourceStatus}</span>{downloadOnly&&<span className="project-save-mode" title="当前会话没有原文件的写入权限">仅可下载副本</span>}</b></div>}
        {!fileName&&<div><span>保存位置</span><span>本机 · 最近项目</span>{binding.readOnly&&<b>只读</b>}</div>}
        {binding.detached&&<div><span>原文件</span><span>未连接</span></div>}
        {copy&&<div data-copy={copy.status}><span>副本</span><span>{copy.name}</span>
          <b>{copy.status==='current'?'当前内容 · 已请求下载':copy.status==='changed'?copyChangeLabel(copy):'修改待确认'}</b></div>}
      </div>
    </div>}
    {issue&&<p role="alert">{issues[issue]}</p>}
    {model.pendingDraft&&<p>编辑面板中有尚未生效的内容，请先处理。</p>}
    {switchRequest&&<section className="project-file-confirm" role="dialog" aria-label={switchRequest.kind==='source'?'重新打开原文件':'未保存的修改'} onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();setSwitchRequest(undefined);}}}>
      {switchRequest.kind==='source'
        ?<><p>从磁盘打开「{fileName}」？当前修改保留在原会话，可从首页的项目会话直接打开。</p>
          <button type="button" disabled={!canWrite} onClick={()=>void reopen(switchRequest.expected)}>在新会话中打开</button></>
        :<><p>{model.pendingDraft?'请先处理尚未生效的输入，再打开其他项目。':projectTransferLabel(copy,binding?.detached?'detached':!!fileName,issue,dirty,binding?.visibilityOnly,saveAction==='write')}</p>
          {binding?.canSave&&!model.pendingDraft&&<button type="button" disabled={!canWrite} onClick={()=>void saveCurrent()}>写回当前文件</button>}
          <button type="button" disabled={!canWrite} onClick={()=>pickProject(switchRequest.fallback)}>切换并打开</button></>}
      <button type="button" disabled={busy} onClick={()=>setSwitchRequest(undefined)}>取消</button>
    </section>}
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
    {service.hasBackup()&&active&&<button type="button" disabled={disabled||busy} onClick={()=>void downloadBackup()}>下载写回前的备份</button>}
    <input ref={input} className="project-file-input" type="file" accept=".mlproj,application/zip" aria-hidden="true" tabIndex={-1} onChange={selectInput}/>
    {pickerFailed&&<button type="button" disabled={disabled||busy} onClick={()=>requestOpen(true)}>选择项目文件</button>}
    {binding&&active&&<details className="project-session" key={binding.sessionId}><summary>项目会话</summary>
      <button type="button" disabled={!canRefresh} onClick={()=>void refreshSession()}>读取会话更新</button>
      <label>项目会话 ID <input readOnly value={binding.sessionId} onFocus={event=>event.currentTarget.select()}/></label>
      <button type="button" onClick={()=>{if(!navigator.clipboard){setError('无法自动复制，请选择会话 ID 后复制。');return;}void navigator.clipboard.writeText(binding.sessionId).then(()=>setNotice('已复制项目会话 ID。')).catch(()=>setError('无法自动复制，请选择会话 ID 后复制。'));}}>复制会话 ID</button>
    </details>}
  </section>;
}
