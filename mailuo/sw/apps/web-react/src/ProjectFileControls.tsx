import {useEffect,useLayoutEffect,useRef,useState,type ChangeEvent} from 'react';
import {decodeProject,downloadPreparedProjectCopy,migrateProjectToCurrent,prepareBrowserProjectDownload,ProjectSourceChangedError,ProjectWriteError} from '../../../packages/project-files/src/index.js';
import {BrowserProjectBinding,captureProjectWorkspace,createProjectFromWorkspace,loadImportedProjectBytes,recoverImportedProjectSelection,recoverProjectCopy,registerPreparedProjectOutput,validateProjectWorkspace,verifyProjectCache,type ImportedProjectSource,type ProjectOpenDetails,type ProjectOpenPreparation,type ProjectPickerHandle,type ProjectWorkspaceOrigin} from './project-file-adapter.js';
import {sameWorkspaceCache} from './app-project-cache.js';
import type {Workspace} from './workspace.js';
import './project-file-controls.css';

export interface ProjectFileControlsProps {
  workspace:Workspace|null;
  /** Must increase monotonically whenever the host commits a persistent graph or view edit. */
  workspaceRevision:number;
  /** A form draft has not yet been applied to the workspace. */
  pendingEditorDraft?:boolean;
  editorDraftRevision?:number;
  /** The exact cache key used by every host save for the current workspace. */
  workspaceCacheKey?:string;
  /** Set to the sessionId supplied by onOpen; clear when changing workspaces elsewhere. */
  activeProjectSessionId?:string;
  /** Host-verified provenance and V2 version for a workspace without an open project session. */
  workspaceOrigin?:ProjectWorkspaceOrigin;
  /** Original complete project digest from onOpen, restored alongside a cached project workspace. */
  recoverySourceSha256?:string;
  /** Save the current workspace and create the independent new project cache before adoption. */
  onPrepareOpen:(preparation:ProjectOpenPreparation)=>Promise<void>;
  onPrepareWrite:(preparation:{workspace:Workspace;revision:number;draftRevision:number;cacheKey:string;sessionId?:string;digest:string})=>Promise<void>;
  /** The host synchronously adopts this workspace and disables editing if readOnly is true. */
  onOpen:(workspace:Workspace,details:ProjectOpenDetails)=>void;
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
function detail(error:unknown):string{return error instanceof Error?error.message:String(error);}
function openFailure(error:unknown):string{
  const message=detail(error);
  if(message.includes('选择文件时发生变化')||message.includes('准备项目缓存'))return message;
  if(/unsupported|invalid archive|archive size invalid/i.test(message))return '无法打开项目：文件格式或版本不受支持。';
  if(/checksum|CRC|size mismatch/i.test(message))return '无法打开项目：文件内容校验未通过。';
  return '无法打开项目，请检查文件后重试。';
}

export function ProjectFileControls({workspace,workspaceRevision,pendingEditorDraft=false,editorDraftRevision=0,workspaceCacheKey,activeProjectSessionId,workspaceOrigin,recoverySourceSha256,onPrepareOpen,onPrepareWrite,onOpen,onDirtyChange,shouldWarnBeforeUnload,disabled=false}:ProjectFileControlsProps){
  const [binding,setBinding]=useState<BrowserProjectBinding>();
  const [cleanRevision,setCleanRevision]=useState<number>();
  const [busy,setBusy]=useState(false),[confirmSwitch,setConfirmSwitch]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[backup,setBackup]=useState<string>();
  const [pickerFailed,setPickerFailed]=useState(false);
  const [unboundCopy,setUnboundCopy]=useState(false);
  const [createOpen,setCreateOpen]=useState(false),[projectName,setProjectName]=useState('未命名项目');
  const input=useRef<HTMLInputElement>(null),cancelSwitch=useRef<HTMLButtonElement>(null),bindingRef=useRef<BrowserProjectBinding|undefined>(undefined);
  const recoveryInput=useRef<HTMLInputElement>(null);
  const busyRef=useRef(false),mounted=useRef(false);
  const warnBeforeUnload=useRef(shouldWarnBeforeUnload);warnBeforeUnload.current=shouldWarnBeforeUnload;
  const previousRevision=useRef(workspaceRevision);
  const latest=useRef({workspace,workspaceRevision,editorDraftRevision,workspaceCacheKey,activeProjectSessionId,workspaceOrigin,recoverySourceSha256,pendingEditorDraft});
  const pendingChoice=useRef<{binding?:BrowserProjectBinding;revision:number;draftRevision:number;cacheKey?:string;sessionId?:string;workspaceId?:string;digest?:string;origin?:ProjectWorkspaceOrigin}|undefined>(undefined);
  const [pendingMigration,setPendingMigration]=useState<{bytes:Uint8Array;sourceName:string;choice:NonNullable<typeof pendingChoice.current>}>();
  const recoveryChoice=useRef<{choice:NonNullable<typeof pendingChoice.current>;origin?:ProjectWorkspaceOrigin;digest?:string}|undefined>(undefined);
  latest.current={workspace,workspaceRevision,editorDraftRevision,workspaceCacheKey,activeProjectSessionId,workspaceOrigin,recoverySourceSha256,pendingEditorDraft};
  const active=!!binding&&activeProjectSessionId===binding.sessionId;
  const dirty=!!workspace&&(pendingEditorDraft||!active||unboundCopy||cleanRevision===undefined||workspaceRevision!==cleanRevision);
  useEffect(()=>{
    if(binding&&cleanRevision===undefined&&activeProjectSessionId===binding.sessionId&&workspace===binding.workspace)
      setCleanRevision(workspaceRevision);
  },[binding,cleanRevision,activeProjectSessionId,workspace,workspaceRevision]);
  useLayoutEffect(()=>{onDirtyChange?.(dirty);},[dirty,onDirtyChange]);
  useEffect(()=>{if(confirmSwitch)cancelSwitch.current?.focus();},[confirmSwitch]);
  useEffect(()=>{
    if(previousRevision.current!==workspaceRevision){previousRevision.current=workspaceRevision;setNotice('');}
  },[workspaceRevision]);
  useLayoutEffect(()=>{
    if(!dirty)return;
    const warn=(event:BeforeUnloadEvent)=>{if(warnBeforeUnload.current?.()===false)return;event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;bindingRef.current?.dispose();};},[]);

  function begin():boolean{if(disabled||busyRef.current)return false;busyRef.current=true;setBusy(true);return true;}
  function end(){busyRef.current=false;setBusy(false);}
  function rememberChoice(){
    const current=latest.current;
    const choice={binding:bindingRef.current,revision:current.workspaceRevision,draftRevision:current.editorDraftRevision,cacheKey:current.workspaceCacheKey,sessionId:current.activeProjectSessionId,workspaceId:current.workspace?.id,digest:current.recoverySourceSha256,origin:current.workspaceOrigin};
    pendingChoice.current=choice;return choice;
  }
  function choiceStillCurrent(choice:NonNullable<typeof pendingChoice.current>):boolean{
    const current=latest.current;
    return mounted.current&&bindingRef.current===choice.binding&&current.workspaceRevision===choice.revision&&current.editorDraftRevision===choice.draftRevision&&
      current.workspaceCacheKey===choice.cacheKey&&current.activeProjectSessionId===choice.sessionId&&current.workspace?.id===choice.workspaceId&&
      current.recoverySourceSha256===choice.digest&&current.workspaceOrigin===choice.origin;
  }
  function writeStillCurrent(choice:NonNullable<typeof pendingChoice.current>):boolean{return choiceStillCurrent(choice)&&!latest.current.pendingEditorDraft;}
  async function adoptBytes(bytes:Uint8Array,handle:ProjectPickerHandle|undefined,choice:NonNullable<typeof pendingChoice.current>,importedSource?:ImportedProjectSource){
    let next:BrowserProjectBinding|undefined;
    try{
      next=await BrowserProjectBinding.open(bytes,handle);
      if(!choiceStillCurrent(choice))
        throw Error('工作区在选择文件时发生变化，当前修改仍在此处。');
      const current=latest.current,details:ProjectOpenDetails={...next.details(),workspaceCacheKey:`workspace:${crypto.randomUUID()}`};
      if(current.workspace&&!current.workspaceCacheKey)throw Error('无法准备项目缓存，当前工作区仍在此处。');
      try{
        if(typeof onPrepareOpen!=='function')throw Error('missing project cache preparation');
        await onPrepareOpen({currentWorkspace:current.workspace,currentWorkspaceRevision:choice.revision,currentEditorDraftRevision:choice.draftRevision,currentWorkspaceCacheKey:choice.cacheKey,
          nextWorkspace:captureProjectWorkspace(next.workspace),details:{...details},importedSource});
      }catch(cause){
        const message=detail(cause);
        if(/其他标签页|缓存发生变化/.test(message))throw Error('无法准备项目缓存：本地工作区已被其他标签页修改，当前修改仍在此处。',{cause});
        throw Error('无法准备项目缓存，当前工作区仍在此处。',{cause});
      }
      if(!choiceStillCurrent(choice))throw Error('工作区在选择文件时发生变化，当前修改仍在此处。');
      onOpen(next.workspace,details);
      const previous=bindingRef.current;bindingRef.current=next;setBinding(next);setCleanRevision(undefined);setUnboundCopy(!!importedSource);
      setConfirmSwitch(false);setPendingMigration(undefined);setCreateOpen(false);setBackup(undefined);setPickerFailed(false);previous?.dispose();
      setNotice(importedSource?'已打开迁移后的项目副本；原项目未修改，请下载副本。':'已打开项目');next=undefined;
    }catch(cause){
      next?.dispose();throw cause;
    }
  }
  async function adoptFile(file:File,handle:ProjectPickerHandle|undefined,choice:NonNullable<typeof pendingChoice.current>){
    const bytes=new Uint8Array(await file.arrayBuffer()),project=await decodeProject(bytes);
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
      const bytes=await migrateProjectToCurrent(selected.bytes,{sourceName:selected.sourceName}),project=await decodeProject(bytes);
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
  async function prepareWrite(choice:NonNullable<typeof pendingChoice.current>,digest:string){
    const current=latest.current;
    if(!writeStillCurrent(choice)||!current.workspace||!choice.cacheKey)throw Error('工作区已变化，请重新操作');
    const snapshot=captureProjectWorkspace(current.workspace);
    await validateProjectWorkspace(snapshot);
    if(!writeStillCurrent(choice)||!sameWorkspaceCache(snapshot,captureProjectWorkspace(current.workspace)))throw Error('工作区在准备文件时发生变化，请重试');
    await onPrepareWrite({workspace:current.workspace,revision:choice.revision,draftRevision:choice.draftRevision,
      cacheKey:choice.cacheKey,sessionId:choice.sessionId,digest});
    if(!writeStillCurrent(choice))throw Error('工作区在准备文件时发生变化，请重试');
    if(!sameWorkspaceCache(snapshot,captureProjectWorkspace(current.workspace)))throw Error('工作区在准备文件时发生变化，请重试');
    await verifyProjectCache(choice.cacheKey,snapshot,digest,current.workspace.id);
    if(!writeStillCurrent(choice))throw Error('工作区在准备文件时发生变化，请重试');
    return snapshot;
  }
  async function saveCurrent():Promise<boolean>{
    const current=bindingRef.current;
    if(!current||!active||!current.canSave||pendingEditorDraft||!begin())return false;
    setError('');setNotice('');
    const choice=rememberChoice(),revision=choice.revision;
    try{
      const permission=current.requestWritePermission();
      if(!await permission)throw Error('未获得文件写入权限，请下载项目副本');
      if(cleanRevision===undefined)throw Error('项目仍在打开，请稍后重试');
      const snapshot=await prepareWrite(choice,current.originalSha256);
      if(revision!==cleanRevision)await current.stage(snapshot,choice.cacheKey!);
      const check=async()=>{await verifyProjectCache(choice.cacheKey!,snapshot,current.originalSha256,current.workspace.id);
        if(!writeStillCurrent(choice))throw Error('工作区在准备文件时发生变化，请重试');};
      await check();
      const output=await current.prepareSaveOutput();
      await registerPreparedProjectOutput(choice.cacheKey!,snapshot,current.originalSha256,current.workspace.id,output.bytes);
      const finalCheck=async()=>{await check();if(!current.outputRevisionIs(output.revision))throw Error('项目内容在准备文件时发生变化，请重试');};
      await finalCheck();const result=await current.save(finalCheck);if(result.backup)setBackup(result.backup);
      if(writeStillCurrent(choice)){setCleanRevision(revision);setNotice('已保存项目，原文件备份已保留。');return true;}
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
    if(!current||!active||pendingEditorDraft||!begin())return;
    setError('');setNotice('');
    const choice=rememberChoice(),revision=choice.revision;
    try{
      if(cleanRevision===undefined)throw Error('项目仍在打开，请稍后重试');
      if(current.readOnly&&revision!==cleanRevision)throw Error('项目中的命名快照尚未验证，不能写出修改');
      const snapshot=current.readOnly?undefined:await prepareWrite(choice,current.originalSha256);
      if(revision!==cleanRevision&&snapshot)await current.stage(snapshot,choice.cacheKey!);
      const prepared=await current.prepareDownload(downloadName(current.name,'-副本'));
      if(snapshot)await registerPreparedProjectOutput(choice.cacheKey!,snapshot,current.originalSha256,current.workspace.id,new Uint8Array(await prepared.blob.arrayBuffer()));
      if(snapshot)await verifyProjectCache(choice.cacheKey!,snapshot,current.originalSha256,current.workspace.id);
      if(!writeStillCurrent(choice))throw Error('工作区在准备文件时发生变化，请重试');
      current.download(prepared);setNotice('已请求下载副本；当前项目的保存状态不变。');
    }catch(cause){setError(`无法下载项目副本。${detail(cause)}`);}finally{end();}
  }
  async function downloadNewProject(){
    if(pendingEditorDraft||!begin())return;
    setError('');setNotice('');
    const choice=rememberChoice(),current=latest.current;
    try{
      if(!current.workspace||active)throw Error('当前工作区已切换，请重试');
      if(current.workspaceOrigin!=='new-v2'&&current.workspaceOrigin!=='new-v3'&&current.workspaceOrigin!=='standalone-v2')throw Error('无法核验原文件及附件，请保留当前缓存并重新导入原文件');
      const snapshot=captureProjectWorkspace(current.workspace);
      const session=await createProjectFromWorkspace(snapshot,{name:projectName,origin:current.workspaceOrigin});
      const prepared=await prepareBrowserProjectDownload(session,downloadName(projectName));
      if(!choiceStillCurrent(choice)||latest.current.workspaceOrigin!==current.workspaceOrigin)throw Error('工作区在准备文件时发生变化，请重试');
      downloadPreparedProjectCopy(session,prepared);setCreateOpen(false);
      setNotice('已请求下载项目副本；当前工作区仍未绑定可写项目文件，修改仍未保存。');
    }catch(cause){setError(`无法创建项目副本。${detail(cause)}`);}finally{end();}
  }
  function chooseRecoverySource(){
    if(disabled||pendingEditorDraft||busyRef.current)return;
    recoveryChoice.current={choice:rememberChoice(),origin:latest.current.workspaceOrigin,digest:latest.current.recoverySourceSha256};recoveryInput.current?.click();
  }
  async function downloadImportedProject(){
    if(pendingEditorDraft||!begin())return;
    setError('');setNotice('');
    const choice=rememberChoice(),current=latest.current;
    try{
      if(!current.workspace||current.workspaceOrigin!=='imported-current-recovery'||!current.workspaceCacheKey||!current.recoverySourceSha256)
        throw Error('缺少导入来源的恢复信息');
      const snapshot=await prepareWrite(choice,current.recoverySourceSha256);
      const bytes=await loadImportedProjectBytes(current.workspaceCacheKey,current.recoverySourceSha256);
      const restored=await recoverProjectCopy(snapshot,bytes,current.recoverySourceSha256,current.workspaceCacheKey);
      const prepared=await prepareBrowserProjectDownload(restored.session,downloadName(restored.name,'-副本'));
      await registerPreparedProjectOutput(current.workspaceCacheKey,snapshot,current.recoverySourceSha256,current.workspace.id,new Uint8Array(await prepared.blob.arrayBuffer()));
      await verifyProjectCache(current.workspaceCacheKey,snapshot,current.recoverySourceSha256,current.workspace.id);
      if(!writeStillCurrent(choice)||latest.current.workspaceOrigin!==current.workspaceOrigin||latest.current.recoverySourceSha256!==current.recoverySourceSha256)
        throw Error('工作区在准备文件时发生变化，请重试');
      downloadPreparedProjectCopy(restored.session,prepared);
      setNotice('已请求下载项目副本；当前工作区仍未绑定可写项目文件，修改仍未保存。');
    }catch(cause){setError(`无法下载导入项目副本。${detail(cause)}`);}finally{end();}
  }
  function selectRecoverySource(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0],selection=recoveryChoice.current;event.currentTarget.value='';recoveryChoice.current=undefined;
    if(!file||!selection||!begin())return;
    setError('');setNotice('');
    const current=latest.current;
    void (async()=>{
      if(!current.workspace||!['project-v2-recovery','imported-current-recovery'].includes(current.workspaceOrigin??'')||!current.recoverySourceSha256)
        throw Error('缺少原项目的恢复信息');
      if(!choiceStillCurrent(selection.choice)||current.workspaceOrigin!==selection.origin||current.recoverySourceSha256!==selection.digest)
        throw Error('工作区在选择文件时发生变化，请重试');
      if(!current.workspaceCacheKey)throw Error('缺少项目缓存位置');
      const snapshot=await prepareWrite(selection.choice,current.recoverySourceSha256),input=new Uint8Array(await file.arrayBuffer());
      const bytes=current.workspaceOrigin==='imported-current-recovery'&&current.workspaceCacheKey?
        await recoverImportedProjectSelection(current.workspaceCacheKey,input,current.recoverySourceSha256):input;
      const restored=await recoverProjectCopy(snapshot,bytes,current.recoverySourceSha256,current.workspaceCacheKey);
      const prepared=await prepareBrowserProjectDownload(restored.session,downloadName(restored.name,'-恢复副本'));
      await registerPreparedProjectOutput(current.workspaceCacheKey,snapshot,current.recoverySourceSha256,current.workspace.id,new Uint8Array(await prepared.blob.arrayBuffer()));
      await verifyProjectCache(current.workspaceCacheKey,snapshot,current.recoverySourceSha256,current.workspace.id);
      if(!writeStillCurrent(selection.choice)||latest.current.workspaceOrigin!==current.workspaceOrigin||latest.current.recoverySourceSha256!==current.recoverySourceSha256)
        throw Error('工作区在准备文件时发生变化，请重试');
      downloadPreparedProjectCopy(restored.session,prepared);
      setNotice('已请求下载恢复副本；当前工作区仍未绑定可写项目文件，修改仍未保存。');
    })().catch(cause=>setError(`无法恢复项目副本。${detail(cause)}`)).finally(end);
  }
  async function downloadBackup(){
    const current=bindingRef.current;if(!current||!backup||!begin())return;
    setError('');setNotice('');
    try{
      const {session,prepared}=await current.prepareBackupDownload(backup,downloadName(current.name,'-保存前备份'));
      downloadPreparedProjectCopy(session,prepared);setNotice('已请求下载保存前的备份。');
    }catch(cause){setError(`无法下载备份。${detail(cause)}`);}finally{end();}
  }
  return <section className="project-file-controls" aria-label="项目文件">
    <div className="project-file-actions">
      <button type="button" disabled={disabled||busy} onClick={()=>dirty?setConfirmSwitch(true):pickProject()}>打开项目</button>
      {workspace&&!active&&workspaceOrigin!=='project-v2-recovery'&&workspaceOrigin!=='imported-current-recovery'&&<button type="button" disabled={disabled||busy} onClick={()=>{setError('');setCreateOpen(true);}}>创建项目副本</button>}
      {workspace&&!active&&workspaceOrigin==='project-v2-recovery'&&<button type="button" disabled={disabled||busy||pendingEditorDraft} onClick={chooseRecoverySource}>使用原项目恢复副本</button>}
      {workspace&&!active&&workspaceOrigin==='imported-current-recovery'&&<><button type="button" disabled={disabled||busy||pendingEditorDraft} onClick={()=>void downloadImportedProject()}>下载导入项目副本</button>
        <button type="button" disabled={disabled||busy||pendingEditorDraft} onClick={chooseRecoverySource}>重选导入原文件</button></>}
      <button type="button" disabled={disabled||busy||pendingEditorDraft||!active||cleanRevision===undefined} onClick={()=>void downloadCurrent()}>下载项目副本</button>
      <button type="button" disabled={disabled||busy||pendingEditorDraft||!active||!binding?.canSave||cleanRevision===undefined} onClick={()=>void saveCurrent()}>保存项目</button>
    </div>
    <input ref={input} className="project-file-input" type="file" accept=".mlproj,application/zip" aria-hidden="true" tabIndex={-1} onChange={selectInput}/>
    {pendingEditorDraft&&<p>编辑面板中有尚未应用的内容，请先应用或放弃编辑草稿。</p>}
    {workspace&&!active&&(workspaceOrigin==='project-v2-recovery'||workspaceOrigin==='imported-current-recovery')&&<input ref={recoveryInput} data-project-recovery-input className="project-file-input" type="file" accept=".json,.zip,.mlproj,application/zip" aria-hidden="true" tabIndex={-1} onChange={selectRecoverySource}/>}
    {workspace&&!active&&<p>当前工作区尚未绑定可写项目文件，有未保存的修改。</p>}
    {workspace&&!active&&workspaceOrigin==='project-v2-recovery'&&<p className="project-file-detail">选择打开时的原项目或本工作区已生成的项目版本，核对摘要后下载包含缓存修改的副本。</p>}
    {workspace&&!active&&workspaceOrigin==='imported-current-recovery'&&<p className="project-file-detail">下载前会核对缓存中的原文件和工作区；原文件缓存不可用时，可选择导入时的原文件或本工作区已生成的项目版本。</p>}
    {workspace&&!active&&!workspaceOrigin&&<p className="project-file-detail">无法核验原文件及附件。请保留当前缓存，重新导入原文件以创建完整副本。</p>}
    {createOpen&&workspace&&!active&&workspaceOrigin!=='project-v2-recovery'&&workspaceOrigin!=='imported-current-recovery'&&<div className="project-file-create">
      <label>项目名称<input value={projectName} onChange={event=>setProjectName(event.currentTarget.value)} disabled={disabled||busy}/></label>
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
    {backup&&active&&<button type="button" disabled={disabled||busy} onClick={()=>void downloadBackup()}>下载最近保留的备份</button>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
