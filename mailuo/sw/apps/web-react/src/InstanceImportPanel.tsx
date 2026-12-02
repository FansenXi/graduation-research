import {useState,type ChangeEvent} from 'react';
import type {ProjectInstanceImportPreview} from './project-service.js';

export function InstanceImportPanel({onPreview,onImport}:{
  onPreview:(content:unknown)=>Promise<ProjectInstanceImportPreview>;
  onImport:(plan:ProjectInstanceImportPreview)=>Promise<void>}){
  const [pending,setDraft]=useState<{name:string;file:File;text:string;plan:ProjectInstanceImportPreview}>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  async function choose(event:ChangeEvent<HTMLInputElement>){
    const input=event.currentTarget,file=input.files?.[0];input.value='';
    if(!file)return;
    setDraft(undefined);setError('');setBusy(true);
    try{
      const text=await file.text(),content:unknown=JSON.parse(text);
      const plan=await onPreview(content);
      if(await file.text()!==text)throw Error('源文件已变化，请重新预览实例导入');
      setDraft({name:file.name,file,text,plan});
    }catch(problem){setError(problem instanceof Error?problem.message:String(problem));}
    finally{setBusy(false);}
  }
  async function confirm(){
    if(!pending||busy)return;
    setBusy(true);setError('');
    try{
      if(await pending.file.text()!==pending.text)throw Error('源文件已变化，请重新预览实例导入');
      await onImport(pending.plan);
      setDraft(undefined);
    }catch(problem){setError(problem instanceof Error?problem.message:String(problem));}
    finally{setBusy(false);}
  }
  return <details>
    <summary>导入实例 JSON</summary>
    <p className="help">类型须已定义，引用须包含在文件中。导入的记录、关系和来源会获得新标识。</p>
    <label className="field">实例 JSON 文件<input type="file" accept=".json,application/json" disabled={busy} onChange={event=>void choose(event)}/></label>
    {error&&<p role="alert">{error}</p>}
    {pending&&<>
      <p>{pending.name} · {pending.plan.counts.records} 条记录 · {pending.plan.counts.relations} 条关系 · {pending.plan.counts.sources} 条来源</p>
      <button disabled={busy} onClick={()=>void confirm()}>确认导入实例</button>
      <button disabled={busy} onClick={()=>{setDraft(undefined);setError('');}}>取消导入实例</button>
    </>}
  </details>;
}
