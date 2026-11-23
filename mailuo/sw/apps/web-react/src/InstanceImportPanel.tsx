import {useState,type ChangeEvent} from 'react';
import {WorkspaceEditor} from '../../../packages/command-engine/src/index.js';
import {planInstanceImport,type InstanceImportPlan} from '../../../packages/workspace-commands/src/index.js';

export interface InstanceImportBaseline {key:string;workspace:unknown;}
export function InstanceImportPanel({editor,onCapture,onImport}:{editor:WorkspaceEditor;
  onCapture:(editor:WorkspaceEditor)=>Promise<InstanceImportBaseline>;
  onImport:(editor:WorkspaceEditor,plan:InstanceImportPlan,content:unknown,baseline:InstanceImportBaseline)=>Promise<void>}){
  const [pending,setDraft]=useState<{editor:WorkspaceEditor;name:string;file:File;text:string;content:unknown;plan:InstanceImportPlan;baseline:InstanceImportBaseline}>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  async function choose(event:ChangeEvent<HTMLInputElement>){
    const input=event.currentTarget,file=input.files?.[0];input.value='';
    if(!file)return;
    setDraft(undefined);setError('');setBusy(true);
    try{
      const text=await file.text(),content:unknown=JSON.parse(text);
      const baseline=await onCapture(editor),plan=planInstanceImport(editor,content);
      if(await file.text()!==text)throw Error('源文件已变化，请重新预览实例导入');
      setDraft({editor,name:file.name,file,text,content,plan,baseline});
    }catch(problem){setError(problem instanceof Error?problem.message:String(problem));}
    finally{setBusy(false);}
  }
  async function confirm(){
    if(!pending||busy)return;
    setBusy(true);setError('');
    try{
      if(await pending.file.text()!==pending.text)throw Error('源文件已变化，请重新预览实例导入');
      await onImport(pending.editor,pending.plan,pending.content,pending.baseline);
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
