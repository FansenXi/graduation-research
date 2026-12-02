import {useEffect,useRef,useState,type ChangeEvent,type ReactNode} from 'react';
import {openFailure} from './ProjectFileControls';
import type {ProjectPickerHandle} from './project-file-adapter';
import {ProjectClient,type RemoteProjectListing} from './project-client';

type Picker=(options:{types:{description:string;accept:Record<string,string[]>}[];multiple:false})=>Promise<ProjectPickerHandle[]>;
type Checkpoint=NonNullable<RemoteProjectListing['checkpoints']>[number];
const when=(value?:string|null)=>{
  if(!value||!Number.isFinite(Date.parse(value)))return '时间未知';
  return new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(value));
};
const sourceName=(item:RemoteProjectListing,linked:boolean)=>item.source?.kind==='new'?'新建项目':item.source?.kind==='file'?'来自文件':
  item.source?.kind==='checkpoint'?(linked?'从命名快照恢复':'来源快照不可用'):'来源未知';

function SessionGroup({items,name,ordinal}:{items:RemoteProjectListing[];name:string;ordinal?:number}){
  const byId=new Map(items.map(item=>[item.sessionId,item]));
  function parentOf(item:RemoteProjectListing){
    const source=item.source;if(source?.kind!=='checkpoint')return;
    const parent=byId.get(source.parentSessionId);
    if(!parent||parent.sessionId===item.sessionId||!parent.checkpoints?.some(cp=>cp.id===source.checkpointId&&cp.revision===source.sourceRevision))return;
    return {parent,checkpointId:source.checkpointId};
  }
  function linked(item:RemoteProjectListing){
    const first=parentOf(item);if(!first)return false;
    const seen=new Set([item.sessionId]);let node:RemoteProjectListing|undefined=first.parent;
    while(node){if(seen.has(node.sessionId))return false;seen.add(node.sessionId);node=parentOf(node)?.parent;}
    return true;
  }
  const children=new Map<string,RemoteProjectListing[]>();
  for(const item of items){const parent=linked(item)?parentOf(item):undefined;if(!parent)continue;
    const key=JSON.stringify([parent.parent.sessionId,parent.checkpointId]);children.set(key,[...(children.get(key)??[]),item]);}
  const roots=items.filter(item=>!linked(item));
  const latest=items.map(item=>item.createdAt).filter((value):value is string=>!!value&&Number.isFinite(Date.parse(value))).sort().at(-1);
  function renderSession(item:RemoteProjectListing):ReactNode{
    return <li key={item.sessionId} className="session-node">
      <div className="session-node-content"><span className="session-dot" aria-hidden="true"/>
        <div><strong>会话 {items.length-items.indexOf(item)}{item.name&&item.name!==name?` · ${item.name}`:''}</strong> <a aria-label={`打开${name}的会话 ${items.length-items.indexOf(item)}`} href={`?project-session=${encodeURIComponent(item.sessionId)}`}>打开</a>
          <span className="session-meta">{when(item.createdAt)} · {sourceName(item,linked(item))}{item.revision!==undefined?` · 修订 ${item.revision}`:''}</span>
          {item.error&&<p role="status">{item.error}</p>}
          <details className="session-technical"><summary>技术信息</summary><span>会话 ID：{item.sessionId}</span>{item.projectId&&<span>项目 ID：{item.projectId}</span>}</details>
        </div>
      </div>
      {!!item.checkpoints?.length&&<ul className="checkpoint-list">{item.checkpoints.map((cp:Checkpoint)=><li key={cp.id} className="checkpoint-node">
        <div className="checkpoint-content"><span className="checkpoint-dot" aria-hidden="true"/><div><strong>{cp.name}</strong>
          <a aria-label={`打开会话查看快照 ${cp.name}`} title="打开会话后，在版本快照中预览、导出或恢复" href={`?project-session=${encodeURIComponent(item.sessionId)}`}>打开会话查看快照</a>
          <span className="session-meta">命名快照 · {when(cp.createdAt)} · 修订 {cp.revision}</span></div></div>
        {!!children.get(JSON.stringify([item.sessionId,cp.id]))?.length&&<ul className="session-branches">{children.get(JSON.stringify([item.sessionId,cp.id]))!.map(renderSession)}</ul>}
      </li>)}</ul>}
    </li>;
  }
  return <details className="project-group"><summary><span className="project-name">{name}{ordinal?` · 同名项目 ${ordinal}`:''}</span>
    <span className="project-group-meta">{latest?`最近创建 ${when(latest)}`:'创建时间未知'} · {items.length} 个会话</span></summary>
    <ul className="session-roots">{roots.map(renderSession)}</ul>
  </details>;
}

function ProjectSessions({sessions}:{sessions:RemoteProjectListing[]}){
  const list=useRef<HTMLDivElement>(null),[overflow,setOverflow]=useState(false);
  useEffect(()=>{const root=list.current;if(!root)return;const update=()=>setOverflow(root.scrollHeight>root.clientHeight+1);
    const resize=new ResizeObserver(update),mutation=new MutationObserver(update);resize.observe(root);mutation.observe(root,{attributes:true,subtree:true,attributeFilter:['open']});update();
    return ()=>{resize.disconnect();mutation.disconnect();};},[sessions]);
  const groups=new Map<string,RemoteProjectListing[]>();
  for(const item of sessions){const key=item.projectId?`project:${item.projectId}`:`unknown:${item.sessionId}`;groups.set(key,[...(groups.get(key)??[]),item]);}
  const projects=[...groups.entries()].map(([key,items])=>({key,items:items.sort((a,b)=>(b.createdAt??'').localeCompare(a.createdAt??'')),
    name:items.find(item=>item.source?.kind!=='checkpoint'&&item.name)?.name??items.find(item=>item.name)?.name??'未命名项目'}));
  projects.sort((a,b)=>(b.items[0]?.createdAt??'').localeCompare(a.items[0]?.createdAt??''));
  const counts=new Map<string,number>(),index=new Map<string,number>();for(const group of projects)counts.set(group.name,(counts.get(group.name)??0)+1);
  return <section className="saved-workspaces" aria-label="项目会话"><h2>项目会话</h2><div className="project-groups" ref={list}>
    {projects.map(group=>{const ordinal=(index.get(group.name)??0)+1;index.set(group.name,ordinal);
      return <SessionGroup key={group.key} items={group.items} name={group.name} ordinal={(counts.get(group.name)??0)>1?ordinal:undefined}/>;})}
  </div>{overflow&&<p className="project-groups-hint">滚动查看更多项目和会话</p>}</section>;
}
export function WorkspaceStart({onOpenProject,onNewProject,onImportWorkspace}:{onOpenProject:(file:File,handle?:ProjectPickerHandle)=>Promise<void>;onNewProject:()=>Promise<void>;onImportWorkspace:(file:File)=>Promise<void>}){
  const [sessions,setSessions]=useState<RemoteProjectListing[]>([]);
  const [busy,setBusy]=useState(false);
  const [pickerFailed,setPickerFailed]=useState(false);
  const [pendingFile,setPendingFile]=useState<File>();
  const [error,setError]=useState<{message:string;detail:string}>();
  const fileInput=useRef<HTMLInputElement>(null);
  const projectInput=useRef<HTMLInputElement>(null),busyRef=useRef(false);
  useEffect(()=>{
    let active=true;
    void ProjectClient.list().then(items=>{if(active)setSessions(items);}).catch(cause=>{
      if(active)setError({message:'本机项目服务暂时不可用。',detail:String(cause)});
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
      await onImportWorkspace(file);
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
          onClick={()=>{if(busyRef.current)return;busyRef.current=true;setBusy(true);void onNewProject().catch(cause=>setError({message:'无法新建项目。',detail:String(cause)})).finally(()=>{busyRef.current=false;setBusy(false);});}}>新建工作区</button>
        <button type="button" disabled={busy} onClick={pickProject}>打开项目</button>
        {pickerFailed&&<button type="button" disabled={busy} onClick={()=>projectInput.current?.click()}>选择项目文件</button>}
        <input className="sr-only" ref={projectInput} tabIndex={-1} type="file" accept=".mlproj" onChange={selectProjectFile}/>
        <button className="workspace-start-import" type="button" disabled={busy}
          onClick={()=>fileInput.current?.click()}>导入工作区</button>
        <input className="sr-only" ref={fileInput} tabIndex={-1} type="file" accept=".json,.zip" onChange={selectImportFile}/>
      </div>
      <p>打开项目文件，或导入工作区 JSON、ZIP 和类型 Schema。</p>
      {!!sessions.length&&!busy&&<ProjectSessions sessions={sessions}/>}
      {pendingFile&&<section role="dialog" aria-label="导入工作区副本">
        <p>导入「{pendingFile.name}」时会创建独立副本，原文件不会修改。</p>
        <button type="button" onClick={()=>void importFile()}>导入副本</button>
        <button type="button" onClick={()=>setPendingFile(undefined)}>取消</button>
      </section>}
      {busy&&<p role="status">正在准备项目</p>}
      {error&&<><p role="alert">{error.message}</p><details><summary>错误详情</summary><p>{error.detail}</p></details></>}
    </div>
  </main>;
}
