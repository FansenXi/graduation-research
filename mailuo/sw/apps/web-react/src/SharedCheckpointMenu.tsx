import {useState} from 'react';
import {createSharedCheckpoint,previewSharedRestore,readSharedWorkspace,restoreSharedCheckpoint,type RestorePreview,type SharedWorkspaceState} from './shared-workspace';

const resourceLabels:Record<string,string>={
  records:'记录',relations:'关系',sources:'来源',schema:'类型',views:'视图',
  contexts:'研究语境',contextVersions:'语境版本',organization:'领域组织',
};

export function SharedCheckpointMenu({disabled,onChange}:{disabled:boolean;onChange:(state:SharedWorkspaceState,notice:string)=>void}){
  const [open,setOpen]=useState(false);
  const [catalog,setCatalog]=useState<SharedWorkspaceState>();
  const [preview,setPreview]=useState<RestorePreview>();
  const [name,setName]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function run(action:()=>Promise<void>){
    if(busy||disabled)return;
    setBusy(true);setError('');
    try{await action();}
    catch(cause){setError(String(cause));}
    finally{setBusy(false);}
  }
  async function load(){
    const latest=await readSharedWorkspace();
    setCatalog(latest);
    return latest;
  }
  return <div className="checkpoint-menu">
    <button type="button" disabled={disabled} aria-expanded={open} onClick={()=>{
      if(open){setOpen(false);setPreview(undefined);}
      else{setOpen(true);void run(async()=>{await load();});}
    }}>版本快照</button>
    {open&&<section className="checkpoint-popup" aria-label="版本快照">
      <label className="field">快照名称<input maxLength={120} value={name} onChange={event=>setName(event.target.value)}/></label>
      <button type="button" disabled={!catalog||!name.trim()||busy||disabled} onClick={()=>void run(async()=>{
        if(!catalog)return;
        const next=await createSharedCheckpoint(catalog.revision,name);
        setCatalog(next);setName('');setPreview(undefined);onChange(next,'已建立命名快照');
      })}>保存命名快照</button>
      <button type="button" disabled={busy||disabled} onClick={()=>void run(async()=>{setPreview(undefined);await load();})}>刷新版本</button>
      {catalog?.checkpoints.map(checkpoint=><button type="button" className="checkpoint-entry" key={checkpoint.name}
        disabled={busy||disabled} onClick={()=>void run(async()=>{
          setPreview(undefined);
          const latest=await load();
          setPreview(await previewSharedRestore(latest.revision,checkpoint.name));
        })}>预览恢复 {checkpoint.name} · 版本 {checkpoint.revision}</button>)}
      {preview&&<div className="checkpoint-restoration">
        <p>恢复后创建新版本。第 {preview.revision} 版保留。</p>
        <p>{preview.resources.length?'将恢复 '+preview.resources.map(key=>resourceLabels[key]??key).join('、'):'工作区内容与快照一致'}</p>
        <button type="button" className="primary" disabled={busy||disabled} onClick={()=>void run(async()=>{
          const next=await restoreSharedCheckpoint(preview);
          setCatalog(next);setPreview(undefined);onChange(next,'已恢复快照');
        })}>恢复此快照</button>
      </div>}
      {error&&<p role="alert">{error}</p>}
    </section>}
  </div>;
}
