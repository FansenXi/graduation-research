import {useRef,useState,type ChangeEvent} from 'react';
import {createLocalSnapshot,exportLocalSnapshot,importLocalSnapshot,listLocalSnapshots,previewLocalSnapshotRestore,
  type LocalSnapshotInfo,type LocalSnapshotPreview} from './local-snapshots';
import type {Workspace} from './workspace';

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
  link.download=name.replace(/[<>:"/\\|?*]/g,'-')+extension;
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(link.href),2000);
}

export function LocalCheckpointMenu({disabled,prepare,onRestore}:{
  disabled:boolean;prepare:()=>Promise<Workspace>;onRestore:(preview:LocalSnapshotPreview)=>Promise<void>;
}){
  const [open,setOpen]=useState(false);
  const [list,setList]=useState<LocalSnapshotInfo[]>([]);
  const [preview,setPreview]=useState<LocalSnapshotPreview>();
  const [name,setName]=useState('');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const upload=useRef<HTMLInputElement>(null);

  async function run(action:()=>Promise<void>){
    if(disabled||busy)return;
    setBusy(true);setError('');setNotice('');
    try{await action();}
    catch(problem){
      const message=problem instanceof Error?problem.message:String(problem);
      setError(message.includes('since snapshot preview')?'工作区在预览后发生了变化，请重新预览。':message);
    }finally{setBusy(false);}
  }
  async function refresh(){setList(await listLocalSnapshots());}
  function importFile(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0];
    event.currentTarget.value='';
    if(!file)return;
    void run(async()=>{
      const imported=await importLocalSnapshot(file.name.toLowerCase().endsWith('.zip')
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
      <label className="field">快照名称<input maxLength={120} value={name} onChange={event=>setName(event.target.value)}/></label>
      <button type="button" disabled={disabled||busy||!name.trim()} onClick={()=>void run(async()=>{
        const saved=await createLocalSnapshot(await prepare(),name);
        setName('');setPreview(undefined);await refresh();setNotice(`已保存「${saved.name}」`);
      })}>保存命名快照</button>
      <button type="button" disabled={disabled||busy} onClick={()=>upload.current?.click()}>导入快照</button>
      <input ref={upload} className="sr-only" aria-label="选择快照文件" type="file" accept=".json,.zip" tabIndex={-1} onChange={importFile}/>
      {list.map(item=><div className="checkpoint-entry" key={item.id}>
        <button type="button" disabled={disabled||busy} onClick={()=>void run(async()=>{
          setPreview(undefined);
          setPreview(await previewLocalSnapshotRestore(await prepare(),item.id));
        })}>预览恢复 {item.name}</button>
        <button type="button" disabled={disabled||busy} aria-label={`导出快照 ${item.name}`}
          onClick={()=>void run(async()=>downloadSnapshot(await exportLocalSnapshot(item.id,'archive'),item.name))}>导出 ZIP</button>
      </div>)}
      {preview&&<div className="checkpoint-restoration">
        <p>将在新工作区打开「{preview.snapshot.name}」。原工作区和恢复前快照继续保留。</p>
        {preview.changes.length?<ul>{preview.changes.map(change=><li key={change.resource}>
          {Object.hasOwn(labels,change.resource)?labels[change.resource]:'扩展数据'}
          {change.added?.length?` · 增加 ${change.added.length}`:''}
          {change.removed?.length?` · 移除 ${change.removed.length}`:''}
          {change.updated?.length?` · 修改 ${change.updated.length}`:''}
          {change.reordered?' · 顺序变化':''}
        </li>)}</ul>:<p>当前内容与快照一致。</p>}
        <button type="button" className="primary" disabled={disabled||busy} onClick={()=>void run(()=>onRestore(preview))}>恢复到新工作区</button>{' '}
        <button type="button" disabled={busy} onClick={()=>setPreview(undefined)}>取消恢复</button>
      </div>}
      {notice&&<p role="status">{notice}</p>}
      {error&&<p role="alert">{error}</p>}
    </section>}
  </div>;
}
