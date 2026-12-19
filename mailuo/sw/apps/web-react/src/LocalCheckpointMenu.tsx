import {createPortal} from 'react-dom';
import {useEffect,useMemo,useRef,useState,type ChangeEvent} from 'react';
import {decodeProject} from '../../../packages/project-files/src/index.js';
import type {ProjectService,ProjectCheckpointInfo,ProjectCheckpointPreview} from './project-service';
import {isSubmitEnter} from './keyboard-submit';
import {checkpointLabel} from './checkpoint-label';
import {useDismissiblePopup} from './use-dismissible-popup';

const labels:Record<string,string>={
  id:'工作区标识',schema:'类型',records:'记录',relations:'关系',sources:'来源',views:'视图',contexts:'研究语境',
  contextVersions:'语境版本',sourceVersions:'来源正文版本',citations:'引文',organization:'领域组织',
  exchange:'交换资料','editing.session':'图编辑历史','view.sessions':'视图编辑历史',
};

function downloadSnapshot(data:Uint8Array,name:string){
  const buffer=Uint8Array.from(data).buffer;
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([buffer],{type:'application/zip'}));
  // The portable snapshot retains its full name; the OS filename is bounded
  // separately and includes a fresh identifier for every download.
  const stem=Array.from(name.replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/g,'-').replace(/[. ]+$/g,'')).slice(0,40).join('')||'快照';
  link.download=`${stem}-${crypto.randomUUID()}.mlproj`;
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(link.href),2000);
}

export function LocalCheckpointMenu({disabled,service,initialCheckpoint,onInitialCheckpointConsumed,triggerHost}:{
  triggerHost:HTMLElement|null;
  disabled:boolean;service:ProjectService;initialCheckpoint?:string;onInitialCheckpointConsumed?:()=>void;
}){
  const [open,setOpen]=useState(false);
  const [list,setList]=useState<ProjectCheckpointInfo[]>([]);
  const [preview,setPreview]=useState<ProjectCheckpointPreview>();
  const [previewContent,setPreviewContent]=useState<Awaited<ReturnType<typeof decodeProject>>['workspace']>();
  const [showTechnical,setShowTechnical]=useState(false);
  const [restored,setRestored]=useState<{href:string;name:string;from:'import'|'checkpoint'}>();
  const entries=useMemo(()=>list.map(item=>({item,label:checkpointLabel(item,list)})),[list]);
  const [name,setName]=useState('');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [previewLoading,setPreviewLoading]=useState(false);
  const busyRef=useRef(false),nameComposing=useRef(false),generation=useRef(0),disabledRef=useRef(disabled);
  const previewLoadingRef=useRef(false);
  disabledRef.current=disabled;
  const initialConsumed=useRef(false);
  const upload=useRef<HTMLInputElement>(null);
  const anchor=useRef<HTMLButtonElement>(null);

  const popup=useDismissiblePopup<HTMLElement>(open&&!disabled,()=>{cancelPreview();setOpen(false);},anchor);
  useEffect(()=>()=>{generation.current++;},[]);
  useEffect(()=>{
    if(disabled){cancelPreview();setOpen(false);}
    else if(initialCheckpoint!==undefined&&!initialConsumed.current){
      initialConsumed.current=true;onInitialCheckpointConsumed?.();void loadPreview(initialCheckpoint);
    }
  },[disabled,initialCheckpoint]);

  function cancelPreview(){generation.current++;if(previewLoadingRef.current){previewLoadingRef.current=false;busyRef.current=false;setBusy(false);setPreviewLoading(false);}setPreview(undefined);setPreviewContent(undefined);setShowTechnical(false);setError('');}
  async function loadPreview(id:string){
    if(disabledRef.current||busyRef.current)return;
    const ticket=++generation.current,choice=service.choice();
    busyRef.current=true;previewLoadingRef.current=true;setBusy(true);setPreviewLoading(true);setOpen(true);setError('');setNotice('');setRestored(undefined);setPreview(undefined);setPreviewContent(undefined);setShowTechnical(false);
    const check=()=>{if(ticket!==generation.current)throw Error('预览已取消。');if(disabledRef.current||!service.choiceCurrent(choice,true))throw Error('项目或输入已变化，请重新预览。');};
    try{
      const items=await service.listCheckpoints();check();setList(items);
      if(!items.some(item=>item.id===id))throw Error('当前会话中找不到此快照，可能已失效或属于其他会话。');
      const result=await service.previewCheckpoint(id);check();
      if(result.id!==id||result.snapshot.id!==id)throw Error('快照身份不匹配，请返回会话重新选择。');
      const bytes=await service.exportCheckpoint(id,result.revision);check();
      const content=await decodeProject(bytes);check();
      const verified=await service.previewCheckpoint(id);check();
      if(verified.id!==id||verified.snapshot.id!==id||verified.revision!==result.revision)throw Error('项目或快照已变化，请重新预览。');
      const latest=await service.listCheckpoints();check();
      const target=latest.find(item=>item.id===id);
      if(!target||target.revision!==result.snapshot.revision||target.name!==result.snapshot.name||target.createdAt!==result.snapshot.createdAt)
        throw Error('快照已变化或失效，请返回会话重新选择。');
      setList(latest);setPreview(result);setPreviewContent(content.workspace);
    }catch(problem){if(ticket===generation.current)setError(problem instanceof Error?problem.message:String(problem));}
    finally{if(ticket===generation.current){previewLoadingRef.current=false;busyRef.current=false;setBusy(false);setPreviewLoading(false);}}
  }
  async function run(action:()=>Promise<void>){
    if(disabled||busyRef.current)return;
    busyRef.current=true;setBusy(true);setError('');setNotice('');setRestored(undefined);
    try{await action();}
    catch(problem){
      const message=problem instanceof Error?problem.message:String(problem);
      setError(message.includes('since snapshot preview')?'工作区在预览后发生了变化，请重新预览。':message);
    }finally{busyRef.current=false;setBusy(false);}
  }
  async function refresh(){setList(await service.listCheckpoints());}
  function saveName(){if(!name.trim())return;void run(async()=>{const saved=await service.createCheckpoint(name);setName('');setPreview(undefined);await refresh();setNotice(`已保存「${saved.name}」到本次会话`);});}
  function importFile(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0];
    event.currentTarget.value='';
    if(!file)return;
    void run(async()=>{
      const imported=await service.importCheckpoint(new Uint8Array(await file.arrayBuffer()));
      setPreview(undefined);setRestored({...imported,from:'import'});
    });
  }
  return <div className="checkpoint-menu">
    {triggerHost&&createPortal(<button ref={anchor} type="button" disabled={disabled} aria-expanded={open&&!disabled} onClick={()=>{
      if(open){cancelPreview();setOpen(false);}
      else{setOpen(true);void run(refresh);}
    }}>版本快照</button>,triggerHost)}
    {open&&!disabled&&<section className="checkpoint-popup" aria-label="版本快照" ref={popup}>
      <header className="popup-head"><strong>版本快照</strong><button type="button" className="popup-close" aria-label="关闭版本快照" onClick={()=>{cancelPreview();setOpen(false);}}>×</button></header>
      <label className="field">快照名称<input disabled={disabled||busy} value={name} onCompositionStart={()=>{nameComposing.current=true;}} onCompositionEnd={()=>{nameComposing.current=false;}} onKeyDown={event=>{if(isSubmitEnter(event,nameComposing.current)&&!disabled&&!busy&&name.trim()){event.preventDefault();event.stopPropagation();saveName();}}} onChange={event=>setName(event.target.value)}/></label>
      <button type="button" disabled={disabled||busy||!name.trim()} onClick={saveName}>保存命名快照</button>
      <button type="button" disabled={disabled||busy} onClick={()=>upload.current?.click()}>导入快照</button>
      <input ref={upload} className="sr-only" aria-label="选择快照文件" type="file" accept=".mlproj,application/zip" tabIndex={-1} onChange={importFile}/>
      {previewLoading&&<p role="status">正在读取快照… <button type="button" onClick={cancelPreview}>取消预览</button></p>}
      {error&&<p role="alert">{error} <button type="button" onClick={cancelPreview}>返回会话</button></p>}
      {preview&&<div className="checkpoint-restoration">
        <h2>快照预览（只读）</h2>
        <p>{checkpointLabel(preview.snapshot,list)}</p>
        {previewContent&&<section className="checkpoint-content-preview" aria-label="快照内容">
          <strong>记录 · {previewContent.records.length}</strong>
          {previewContent.records.length?<ul>{previewContent.records.map(record=><li key={record.id}>
            <strong>{typeof record.fields.name==='string'&&record.fields.name.trim()?record.fields.name:'未命名记录'}</strong>
            {Object.entries(record.fields).filter(([key])=>key!=='name').map(([key,value])=><div key={key}>{key}：{typeof value==='string'?value:JSON.stringify(value)}</div>)}
          </li>)}</ul>:<p>没有记录</p>}
          <details open={showTechnical} onToggle={event=>setShowTechnical(event.currentTarget.open)}><summary>技术信息（JSON）</summary>{showTechnical&&<pre>{JSON.stringify(previewContent,null,2)}</pre>}</details>
        </section>}
        <p>恢复会从此快照创建新工作区，当前会话保持原样。</p>
        {preview.changes.length?<ul>{preview.changes.map(change=><li key={change.resource}>
          {Object.hasOwn(labels,change.resource)?labels[change.resource]:'扩展数据'}
          {change.added?.length?` · 增加 ${change.added.length}`:''}
          {change.removed?.length?` · 移除 ${change.removed.length}`:''}
          {change.updated?.length?` · 修改 ${change.updated.length}`:''}
          {change.reordered?' · 顺序变化':''}
        </li>)}</ul>:<p>当前内容与快照一致。</p>}
        <button type="button" className="primary" disabled={disabled||busy} onClick={()=>void run(async()=>{
          const result=await service.restoreCheckpoint(preview);
          setRestored({...result,from:'checkpoint'});setPreview(undefined);setPreviewContent(undefined);await refresh();
        })}>恢复到新工作区</button>{' '}
        <button type="button" disabled={busy} onClick={cancelPreview}>关闭预览</button>
      </div>}
      {entries.map(({item,label})=><div className="checkpoint-entry" key={item.id}>
        <strong>{item.name}</strong><span>{label.slice(item.name.length+3)}</span>
        <button type="button" disabled={disabled||busy} aria-label={`预览快照 ${label}`} onClick={()=>void loadPreview(item.id)}>预览</button>
        <button type="button" disabled={disabled||busy} aria-label={`导出快照 ${label}`}
          onClick={()=>void run(async()=>downloadSnapshot(await service.exportCheckpoint(item.id),`${service.fileState()?.name??'项目'}-${item.name}`))}>导出项目文件</button>
      </div>)}
      {restored&&<p role="status">已为「{restored.name}」创建新会话。<a href={restored.href} target="_blank" rel="noopener">{restored.from==='import'?'打开导入的工作区':'打开恢复的工作区'}（新标签页）</a></p>}
      {notice&&<p role="status">{notice}</p>}
    </section>}
  </div>;
}
