import {useState,type ChangeEvent} from 'react';
import {WorkspaceEditor,type EditOperation} from '../../../packages/command-engine/src/index.js';
import {executeGraphBatch} from '../../../packages/workspace-commands/src/index.js';
import type {RecordEntity,RelationEntity,SourceEntity} from '../../../packages/core-model/src/index.js';

function object(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}

function planInstances(value:unknown,editor:WorkspaceEditor):EditOperation[]{
  if(!object(value))throw Error('实例文件应为 JSON 对象');
  const snapshot=editor.snapshot;
  const sections=['sources','records','relations'] as const;
  const operations:EditOperation[]=[];
  for(const key of Object.keys(value)){
    if(!sections.some(section=>section===key))throw Error(`不支持的实例字段 ${key}`);
  }
  for(const key of sections){
    const items=Object.hasOwn(value,key)?value[key]:[];
    if(!Array.isArray(items))throw Error(`${key} 应为数组`);
    const ids=new Set(snapshot[key].keys());
    items.forEach((entry,index)=>{
      const at=`${key}[${index}]`;
      if(!object(entry)||typeof entry.id!=='string'||!entry.id||entry.id.trim()!==entry.id)throw Error(`${at}.id 无效`);
      if(ids.has(entry.id))throw Error(`${at}.id 已存在：${entry.id}`);
      ids.add(entry.id);
      if(key==='sources'){
        if(typeof entry.title!=='string'||!entry.title.trim())throw Error(`${at}.title 缺失`);
        if(![entry.url,entry.uri,entry.archive_id].some(locator=>typeof locator==='string'&&locator.trim())){
          throw Error(`${at} 缺少链接或档案定位`);
        }
        operations.push({type:'source.upsert',value:entry as SourceEntity});
        return;
      }
      if(typeof entry.typeId!=='string'||!Number.isInteger(entry.schemaVersion)||!object(entry.fields)){
        throw Error(`${at} 需要 typeId、schemaVersion 和 fields`);
      }
      if(key==='records'){
        operations.push({type:'record.upsert',value:entry as unknown as RecordEntity});
        return;
      }
      if(!object(entry.roles)||Object.values(entry.roles).some(role=>!Array.isArray(role)||
        role.some(id=>typeof id!=='string'||!id)||new Set(role).size!==role.length)){
        throw Error(`${at}.roles 需要每个角色各自对应的、不重复的记录 ID 数组`);
      }
      operations.push({type:'relation.upsert',value:entry as unknown as RelationEntity});
    });
  }
  if(!operations.length)throw Error('没有可导入的记录、关系或来源');
  return operations;
}

export function InstanceImportPanel({editor,onImport}:{editor:WorkspaceEditor;onImport:(ops:EditOperation[])=>void}){
  const [pending,setDraft]=useState<{editor:WorkspaceEditor;name:string;content:unknown;operations:EditOperation[]}>();
  const [error,setError]=useState('');
  const [reading,setReading]=useState(false);
  const draft=pending?.editor===editor?pending:undefined;
  const counts=new Map<string,number>();
  for(const operation of draft?.operations??[]){
    counts.set(operation.type,(counts.get(operation.type)??0)+1);
  }
  async function choose(event:ChangeEvent<HTMLInputElement>){
    const input=event.currentTarget;
    const file=input.files?.[0];
    input.value='';
    if(!file)return;
    setDraft(undefined);setError('');setReading(true);
    try{
      const content:unknown=JSON.parse(await file.text());
      const operations=planInstances(content,editor);
      executeGraphBatch(new WorkspaceEditor(editor.snapshot,editor.schema),operations);
      setDraft({editor,name:file.name,content,operations});
    }catch(problem){
      setError(String(problem));
    }finally{
      setReading(false);
    }
  }
  function confirm(){
    if(!draft)return;
    try{
      onImport(planInstances(draft.content,editor));
      setDraft(undefined);setError('');
    }catch(problem){setError(String(problem));}
  }
  return <details>
    <summary>导入实例 JSON</summary>
    <p className="help">包含 records、relations 或 sources 的 JSON。类型须已定义，引用使用稳定 ID。同名 ID 会拒绝。</p>
    <label className="field">实例 JSON 文件<input type="file" accept=".json,application/json" disabled={reading} onChange={choose}/></label>
    {error&&<p role="alert">{error}</p>}
    {draft&&<>
      <p>{draft.name} · {counts.get('record.upsert')??0} 条记录 · {counts.get('relation.upsert')??0} 条关系 · {counts.get('source.upsert')??0} 条来源</p>
      <button onClick={confirm}>确认导入实例</button>
      <button onClick={()=>{setDraft(undefined);setError('');}}>取消导入实例</button>
    </>}
  </details>;
}
