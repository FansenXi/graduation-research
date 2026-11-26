import {useEffect,useLayoutEffect,useRef,useState,type ChangeEvent} from 'react';
import {ProjectSourceChangedError,ProjectWriteError} from '../../../packages/project-files/src/index.js';
import type {ImportedProjectSource,ProjectPickerHandle} from './project-file-adapter.js';
import type {ProjectChoice,ProjectService} from './project-service.js';
import {isSubmitEnter} from './keyboard-submit';
import './project-file-controls.css';

export interface ProjectFileControlsProps {
  service:ProjectService;
  onDirtyChange?:(dirty:boolean)=>void;
  /** A host may suppress the browser prompt only for a confirmed, safely persisted navigation. */
  shouldWarnBeforeUnload?:()=>boolean;
  disabled?:boolean;
}
type Picker=(options:{types:{description:string;accept:Record<string,string[]>}[];multiple:false})=>Promise<ProjectPickerHandle[]>;
function downloadName(name:string,suffix=''):string{
  const safe=name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'-').trim().slice(0,180)||'项目';
  return `${safe}${suffix}.mlproj`;
}
function detail(error:unknown):string{
  const message=error instanceof Error?error.message:String(error);
  if(error instanceof DOMException&&error.name==='QuotaExceededError')return '浏览器存储空间不足，请释放空间后重试。';
  if(/out of memory|allocation failed|invalid (array buffer|typed array) length|array buffer allocation failed/i.test(message))return '可用内存不足，无法处理该项目。';
  if(/classic ZIP .* exceeded/i.test(message))return '项目超出当前 ZIP 格式的表示范围；当前版本不支持 ZIP64。';
  if(/ZIP64 archive is not supported/i.test(message))return '当前版本不支持 ZIP64 项目包。';
  if(/archive exceeds requested .* budget|archive expansion exceeds limit/i.test(message))return '项目超出本次操作指定的资源预算。';
  return message;
}
export function openFailure(error:unknown):string{
  const message=detail(error);
  if(message.includes('选择文件时发生变化')||message.includes('准备项目缓存'))return message;
  if(/可用内存不足|存储空间不足|ZIP 格式的表示范围|ZIP64 项目包|资源预算/.test(message))return `无法打开项目：${message}`;
  if(/unsupported|invalid archive|archive size invalid/i.test(message))return '无法打开项目：文件格式或版本不受支持。';
  if(/checksum|CRC|size mismatch/i.test(message))return '无法打开项目：文件内容校验未通过。';
  return '无法打开项目，请检查文件后重试。';
}

export function ProjectFileControls({service,onDirtyChange,shouldWarnBeforeUnload,disabled=false}:ProjectFileControlsProps){
  const [,refresh]=useState(0);
  const [busy,setBusy]=useState(false),[confirmSwitch,setConfirmSwitch]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState('');
  const [pickerFailed,setPickerFailed]=useState(false);
  const [unboundCopy,setUnboundCopy]=useState(false);
  const [createOpen,setCreateOpen]=useState(false),[projectName,setProjectName]=useState('未命名项目');
  const input=useRef<HTMLInputElement>(null),cancelSwitch=useRef<HTMLButtonElement>(null);
  const recoveryInput=useRef<HTMLInputElement>(null);
  const busyRef=useRef(false),mounted=useRef(false),nameComposing=useRef(false);
  const warnBeforeUnload=useRef(shouldWarnBeforeUnload);warnBeforeUnload.current=shouldWarnBeforeUnload;
  const model=service.view(),workspace=model.hasWorkspace,workspaceRevision=model.revision,pendingEditorDraft=model.pendingDraft;
  const workspaceOrigin=model.origin,recoverySourceSha256=model.digest,binding=service.fileState();
  const previousRevision=useRef(workspaceRevision);
  const pendingChoice=useRef<ProjectChoice|undefined>(undefined);
  const [pendingMigration,setPendingMigration]=useState<{bytes:Uint8Array;sourceName:string;choice:NonNullable<typeof pendingChoice.current>}>();
  const recoveryChoice=useRef<{choice:ProjectChoice;origin?:typeof workspaceOrigin;digest?:string}|undefined>(undefined);
  const active=service.isActive();
  const dirty=service.isDirty()||unboundCopy;
  useEffect(()=>{
    if(service.observeOpenedWorkspace())refresh(value=>value+1);
  },[service,binding?.sessionId,workspaceRevision,active]);
  useLayoutEffect(()=>{onDirtyChange?.(dirty);},[dirty,onDirtyChange]);
  useEffect(()=>{if(confirmSwitch)cancelSwitch.current?.focus();},[confirmSwitch]);
  useEffect(()=>{
    if(previousRevision.current!==workspaceRevision){previousRevision.current=workspaceRevision;setNotice('');}
  },[workspaceRevision]);
  useLayoutEffect(()=>{
    if(!dirty&&!pendingEditorDraft)return;
    const warn=(event:BeforeUnloadEvent)=>{if(warnBeforeUnload.current?.()===false)return;event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
  },[dirty,pendingEditorDraft]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);

  function begin():boolean{if(disabled||busyRef.current)return false;busyRef.current=true;setBusy(true);return true;}
  function end(){busyRef.current=false;setBusy(false);}
  function rememberChoice(){
    const choice=service.choice();
    pendingChoice.current=choice;return choice;
  }
  function choiceStillCurrent(choice:NonNullable<typeof pendingChoice.current>):boolean{
    return mounted.current&&service.choiceCurrent(choice);
  }
  async function adoptBytes(bytes:Uint8Array,handle:ProjectPickerHandle|undefined,choice:NonNullable<typeof pendingChoice.current>,importedSource?:ImportedProjectSource){
    try{
      if(!choiceStillCurrent(choice))
        throw Error('工作区在选择文件时发生变化，当前修改仍在此处。');
      await service.open(bytes,handle,choice,importedSource);refresh(value=>value+1);setUnboundCopy(!!importedSource);
      setConfirmSwitch(false);setPendingMigration(undefined);setCreateOpen(false);setPickerFailed(false);
      setNotice(importedSource?'已打开迁移后的项目副本；原项目未修改，请下载副本。':'已打开项目');
    }catch(cause){throw cause;}
  }
  async function adoptFile(file:File,handle:ProjectPickerHandle|undefined,choice:NonNullable<typeof pendingChoice.current>){
    const bytes=new Uint8Array(await file.arrayBuffer()),project=await service.inspectFile(bytes);
    if(!choiceStillCurrent(choice))throw Error('工作区在选择文件时发生变化，当前修改仍在此处。');
    if(project.workspace.formatVersion==='0.5.2'&&!project.unverifiedResources.length){
      setPendingMigration({bytes,sourceName:file.name,choice});return;
    }
    await adoptBytes(bytes,handle,choice);
  }
  async function migrateSelectedProject(){
    const selected=pendingMigration;if(!selected||!begin())return;
    setError('');setNotice('');
    try{
      if(!choiceStillCurrent(selected.choice))throw Error('工作区在准备迁移时发生变化，请重新选择文件');
      const bytes=await service.migrateFile(selected.bytes,selected.sourceName),project=await service.inspectFile(bytes);
      const source=[...project.manifest.resources].reverse().find(item=>item.kind==='original'&&item.sourceName===selected.sourceName);
      if(!source)throw Error('迁移副本未保留原项目');
      await adoptBytes(bytes,undefined,selected.choice,{projectBytes:bytes,sourcePath:source.path,sourceKind:'project'});
    }catch(cause){setError(`无法迁移项目。${detail(cause)}`);}finally{end();}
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
  async function saveCurrent():Promise<boolean>{
    if(!binding||!active||!binding.canSave||pendingEditorDraft||!begin())return false;
    setError('');setNotice('');const choice=rememberChoice();
    try{
      // This call is intentionally made before the first await to preserve the browser gesture.
      const permission=service.requestWritePermission();
      const result=await service.save(choice,permission);refresh(value=>value+1);
      if(result.saved){setNotice('已保存项目，原文件备份已保留。');return true;}
      setNotice(result.reason==='changed'?'已保存先前版本，当前修改尚未保存。':'已写入先前版本，当前工作区状态尚未确认，请检查后再次保存。');return false;
    }catch(cause){
      refresh(value=>value+1);
      if(cause instanceof ProjectSourceChangedError)setError('源文件已被其他程序修改。当前修改仍在此处，请重新打开或下载项目副本。');
      else if(cause instanceof ProjectWriteError){
        const why=detail(cause.cause);
        const resource=/可用内存不足|存储空间不足|ZIP 格式的表示范围|ZIP64 项目包|资源预算/.test(why)?why:'';
        const outcome=cause.outcome==='unknown'?(cause.backup?'保存结果尚不确定，请检查原文件或下载本次保存前备份。':'保存结果尚不确定，请检查原文件。'):
          (cause.backup?'保存未完成，原文件未写入，保存前备份已保留。':'保存未完成，原文件未写入。');
        setError(`${resource}${outcome}当前修改仍在此处。`);
      }
      else setError(`无法保存项目。${detail(cause)}`);
      return false;
    }finally{end();}
  }
  async function downloadCurrent(){
    if(!binding||!active||pendingEditorDraft||!begin())return;
    setError('');setNotice('');const choice=rememberChoice();
    try{await service.download(choice,downloadName(binding.name,'-副本'));setNotice('已请求下载副本；当前项目的保存状态不变。');}
    catch(cause){setError(`无法下载项目副本。${detail(cause)}`);}finally{end();}
  }
  async function downloadNewProject(){
    if(pendingEditorDraft||!begin())return;
    setError('');setNotice('');const choice=rememberChoice();
    try{await service.downloadNew(choice,projectName,downloadName(projectName));setCreateOpen(false);
      setNotice('已请求下载项目副本；当前工作区仍未绑定可写项目文件，修改仍未保存。');}
    catch(cause){setError(`无法创建项目副本。${detail(cause)}`);}finally{end();}
  }
  function chooseRecoverySource(){
    if(disabled||pendingEditorDraft||busyRef.current)return;
    recoveryChoice.current={choice:rememberChoice(),origin:workspaceOrigin,digest:recoverySourceSha256};recoveryInput.current?.click();
  }
  async function downloadImportedProject(){
    if(pendingEditorDraft||!begin())return;
    setError('');setNotice('');const choice=rememberChoice();
    try{await service.downloadRecovery(choice,undefined,'-副本');
      setNotice('已请求下载项目副本；当前工作区仍未绑定可写项目文件，修改仍未保存。');}
    catch(cause){setError(`无法下载导入项目副本。${detail(cause)}`);}finally{end();}
  }
  function selectRecoverySource(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0],selection=recoveryChoice.current;event.currentTarget.value='';recoveryChoice.current=undefined;
    if(!file||!selection||!begin())return;
    setError('');setNotice('');
    void (async()=>{
      if(!choiceStillCurrent(selection.choice))throw Error('工作区在选择文件时发生变化，请重试');
      await service.downloadRecovery(selection.choice,new Uint8Array(await file.arrayBuffer()),'-恢复副本');
      setNotice('已请求下载恢复副本；当前工作区仍未绑定可写项目文件，修改仍未保存。');
    })().catch(cause=>setError(`无法恢复项目副本。${detail(cause)}`)).finally(end);
  }
  async function downloadBackup(){
    if(!binding||!service.hasBackup()||!begin())return;
    setError('');setNotice('');
    try{await service.downloadBackup(downloadName(binding.name,'-保存前备份'));setNotice('已请求下载保存前的备份。');}
    catch(cause){setError(`无法下载备份。${detail(cause)}`);}finally{end();}
  }
  return <section className="project-file-controls" aria-label="项目文件">
    <div className="project-file-actions">
      <button type="button" disabled={disabled||busy} onClick={()=>dirty?setConfirmSwitch(true):pickProject()}>打开项目</button>
      {workspace&&!active&&workspaceOrigin!=='project-v2-recovery'&&workspaceOrigin!=='imported-current-recovery'&&<button type="button" disabled={disabled||busy} onClick={()=>{setError('');setCreateOpen(true);}}>创建项目副本</button>}
      {workspace&&!active&&workspaceOrigin==='project-v2-recovery'&&<button type="button" disabled={disabled||busy||pendingEditorDraft} onClick={chooseRecoverySource}>使用原项目恢复副本</button>}
      {workspace&&!active&&workspaceOrigin==='imported-current-recovery'&&<><button type="button" disabled={disabled||busy||pendingEditorDraft} onClick={()=>void downloadImportedProject()}>下载导入项目副本</button>
        <button type="button" disabled={disabled||busy||pendingEditorDraft} onClick={chooseRecoverySource}>重选导入原文件</button></>}
      <button type="button" disabled={disabled||busy||pendingEditorDraft||!active||!service.isReady()} onClick={()=>void downloadCurrent()}>下载项目副本</button>
      <button type="button" disabled={disabled||busy||pendingEditorDraft||!active||!binding?.canSave||!service.isReady()} onClick={()=>void saveCurrent()}>保存项目</button>
    </div>
    <input ref={input} className="project-file-input" type="file" accept=".mlproj,application/zip" aria-hidden="true" tabIndex={-1} onChange={selectInput}/>
    {pendingEditorDraft&&<p>编辑面板中有尚未应用的内容，请先应用或放弃编辑草稿。</p>}
    {workspace&&!active&&(workspaceOrigin==='project-v2-recovery'||workspaceOrigin==='imported-current-recovery')&&<input ref={recoveryInput} data-project-recovery-input className="project-file-input" type="file" accept=".json,.zip,.mlproj,application/zip" aria-hidden="true" tabIndex={-1} onChange={selectRecoverySource}/>}
    {workspace&&!active&&<p>当前工作区尚未绑定可写项目文件，有未保存的修改。</p>}
    {workspace&&!active&&workspaceOrigin==='project-v2-recovery'&&<p className="project-file-detail">选择打开时的原项目或本工作区已生成的项目版本，核对摘要后下载包含缓存修改的副本。</p>}
    {workspace&&!active&&workspaceOrigin==='imported-current-recovery'&&<p className="project-file-detail">下载前会核对缓存中的原文件和工作区；原文件缓存不可用时，可选择导入时的原文件或本工作区已生成的项目版本。</p>}
    {workspace&&!active&&!workspaceOrigin&&<p className="project-file-detail">无法核验原文件及附件。请保留当前缓存，重新导入原文件以创建完整副本。</p>}
    {createOpen&&workspace&&!active&&workspaceOrigin!=='project-v2-recovery'&&workspaceOrigin!=='imported-current-recovery'&&<div className="project-file-create">
      <label>项目名称<input value={projectName} onCompositionStart={()=>{nameComposing.current=true;}} onCompositionEnd={()=>{nameComposing.current=false;}} onKeyDown={event=>{if(!disabled&&!busy&&!pendingEditorDraft&&isSubmitEnter(event,nameComposing.current)){event.preventDefault();event.stopPropagation();void downloadNewProject();}}} onChange={event=>setProjectName(event.currentTarget.value)} disabled={disabled||busy}/></label>
      <button type="button" disabled={disabled||busy||pendingEditorDraft} onClick={()=>void downloadNewProject()}>下载新项目副本</button>
      <button type="button" disabled={busy} onClick={()=>setCreateOpen(false)}>取消创建</button>
    </div>}
    {pickerFailed&&<button type="button" disabled={disabled||busy} onClick={()=>{rememberChoice();input.current?.click();}}>选择项目文件</button>}
    {binding&&active&&<div className="project-file-state">
      <strong>{binding.name}</strong>
      {binding.readOnly?<p>只读：项目中的命名快照尚未验证。</p>:dirty?<p>有未保存修改</p>:null}
      {!binding.canSave&&!binding.readOnly&&<p>无法直接写回原文件，可下载项目副本。</p>}
      {unboundCopy&&<p>迁移后的项目副本尚未绑定文件；原项目未修改，请下载副本。</p>}
      {binding.canSave&&<p className="project-file-detail">保存前会检查并备份原文件；若其他程序同时修改，最后一次检查后仍可能覆盖这些修改。下载副本可保留原文件。</p>}
    </div>}
    {binding&&!active&&<p>当前工作区已切换，请重新打开项目。</p>}
    {pendingMigration&&<section className="project-file-confirm" role="dialog" aria-label="迁移旧项目">
      <p>「{pendingMigration.sourceName}」使用旧版工作区。创建当前版本的项目副本时会保留完整原项目及附件，不会修改原文件。</p>
      <button type="button" disabled={busy} onClick={()=>void migrateSelectedProject()}>创建迁移副本并打开</button>
      <button type="button" disabled={busy} onClick={()=>setPendingMigration(undefined)}>取消</button>
    </section>}
    {confirmSwitch&&<section className="project-file-confirm" role="dialog" aria-label="未保存的修改" onKeyDown={event=>{if(event.key==='Escape')setConfirmSwitch(false);}}>
      <p>{active?'当前项目有未保存修改。切换后工作区会保留在本地缓存，项目文件尚未写回；恢复附件时需要原项目或备份。':workspaceOrigin==='project-v2-recovery'?'当前工作区尚未绑定可写项目文件。切换后工作区会保留在本地缓存；恢复附件时需要原项目或备份。':'当前工作区尚未保存为项目文件。切换后工作区会保留在本地缓存。'}</p>
      {pendingEditorDraft&&<p>编辑面板中尚未应用的内容会被放弃。</p>}
      {active&&binding?.canSave&&!pendingEditorDraft&&<button type="button" disabled={disabled||busy} onClick={()=>void saveCurrent().then(saved=>{if(saved)setConfirmSwitch(false);})}>保存修改</button>}
      <button type="button" disabled={disabled||busy} onClick={pickProject}>{pendingEditorDraft?'放弃草稿并打开':'切换并打开'}</button>
      <button ref={cancelSwitch} type="button" disabled={busy} onClick={()=>setConfirmSwitch(false)}>取消</button>
    </section>}
    {service.hasBackup()&&active&&<button type="button" disabled={disabled||busy} onClick={()=>void downloadBackup()}>下载最近保留的备份</button>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
