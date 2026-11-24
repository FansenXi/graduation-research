import {useRef,useState,type ChangeEvent} from 'react';
import type {LocalSnapshotInfo,LocalSnapshotPreview} from './local-snapshots';
import type {ProjectService} from './project-service';
import {isSubmitEnter} from './keyboard-submit';

const labels:Record<string,string>={
  id:'工作区标识',schema:'类型',records:'记录',relations:'关系',sources:'来源',views:'视图',contexts:'研究语境',
  contextVersions:'语境版本',sourceVersions:'来源正文版本',citations:'引文',organization:'领域组织',
  exchange:'交换资料','editing.session':'图编辑历史','view.sessions':'视图编辑历史',
};

function downloadSnapshot(data:string|Uint8Array,name:string){
  const buffer=typeof data==='string'?data:Uint8Array.from(data).buffer;
  const extension=typeof data==='string'?'.json':'.zip';
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([buffer],{type:typeof data==='string'?'application/json':'application/zip'}));
  // The portable snapshot retains its full name; the OS filename is bounded
  // separately and includes a fresh identifier for every download.
  const stem=Array.from(name.replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/g,'-').replace(/[. ]+$/g,'')).slice(0,40).join('')||'快照';
  link.download=`${stem}-${crypto.randomUUID()}${extension}`;
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(link.href),2000);
}

export function LocalCheckpointMenu({disabled,service}:{
  disabled:boolean;service:ProjectService;
}){
  const [open,setOpen]=useState(false);
  const [list,setList]=useState<LocalSnapshotInfo[]>([]);
  const [preview,setPreview]=useState<LocalSnapshotPreview>();
  const [restored,setRestored]=useState<{href:string;name:string}>();
  const [name,setName]=useState('');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const busyRef=useRef(false),nameComposing=useRef(false);
  const upload=useRef<HTMLInputElement>(null);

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
  function saveName(){if(!name.trim())return;void run(async()=>{const saved=await service.createCheckpoint(name);setName('');setPreview(undefined);await refresh();setNotice(`已保存「${saved.name}」`);});}
  function importFile(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0];
    event.currentTarget.value='';
    if(!file)return;
    void run(async()=>{
      const imported=await service.importCheckpoint(file.name.toLowerCase().endsWith('.zip')
        ?new Uint8Array(await file.arrayBuffer()):await file.text());
      await refresh();
      setPreview(undefined);
      setNotice(`已导入「${imported.name}」`);
    });
  }
  return <div className="checkpoint-menu">
    <button type="button" disabled={disabled} aria-expanded={open&&!disabled} onClick={()=>{
      if(open){setOpen(false);setPreview(undefined);}
      else{setOpen(true);void run(refresh);}
    }}>版本快照</button>
    {open&&!disabled&&<section className="checkpoint-popup" aria-label="版本快照">
      <label className="field">快照名称<input disabled={disabled||busy} value={name} onCompositionStart={()=>{nameComposing.current=true;}} onCompositionEnd={()=>{nameComposing.current=false;}} onKeyDown={event=>{if(isSubmitEnter(event,nameComposing.current)&&!disabled&&!busy&&name.trim()){event.preventDefault();event.stopPropagation();saveName();}}} onChange={event=>setName(event.target.value)}/></label>
      <button type="button" disabled={disabled||busy||!name.trim()} onClick={saveName}>保存命名快照</button>
      <button type="button" disabled={disabled||busy} onClick={()=>upload.current?.click()}>导入快照</button>
      <input ref={upload} className="sr-only" aria-label="选择快照文件" type="file" accept=".json,.zip" tabIndex={-1} onChange={importFile}/>
      {list.map(item=><div className="checkpoint-entry" key={item.id}>
        <button type="button" disabled={disabled||busy} onClick={()=>void run(async()=>{
          setPreview(undefined);
          setPreview(await service.previewCheckpoint(item.id));
        })}>预览恢复 {item.name}</button>
        <button type="button" disabled={disabled||busy} aria-label={`导出快照 ${item.name}`}
          onClick={()=>void run(async()=>downloadSnapshot(await service.exportCheckpoint(item.id),item.name))}>导出 ZIP</button>
      </div>)}
      {preview&&<div className="checkpoint-restoration">
        <p>将从「{preview.snapshot.name}」创建新工作区。当前标签页可继续编辑。</p>
        {preview.changes.length?<ul>{preview.changes.map(change=><li key={change.resource}>
          {Object.hasOwn(labels,change.resource)?labels[change.resource]:'扩展数据'}
          {change.added?.length?` · 增加 ${change.added.length}`:''}
          {change.removed?.length?` · 移除 ${change.removed.length}`:''}
          {change.updated?.length?` · 修改 ${change.updated.length}`:''}
          {change.reordered?' · 顺序变化':''}
        </li>)}</ul>:<p>当前内容与快照一致。</p>}
        <button type="button" className="primary" disabled={disabled||busy} onClick={()=>void run(async()=>{
          const result=await service.restoreCheckpoint(preview);
          setRestored({href:result.href,name:result.name});setPreview(undefined);await refresh();
        })}>恢复到新工作区</button>{' '}
        <button type="button" disabled={busy} onClick={()=>setPreview(undefined)}>取消恢复</button>
      </div>}
      {restored&&<p role="status">已创建「{restored.name}」。<a href={restored.href} target="_blank" rel="noopener">打开恢复的工作区（新标签页）</a></p>}
      {notice&&<p role="status">{notice}</p>}
      {error&&<p role="alert">{error}</p>}
    </section>}
  </div>;
}
