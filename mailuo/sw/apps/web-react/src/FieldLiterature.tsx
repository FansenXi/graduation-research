import {useState} from 'react';
import {ReferenceSelect,disambiguateOptions,type ReferenceOption} from './ReferenceSelect';

export function FieldLiterature({fieldLabel,sourceIds,options,disabled,onChange}:{fieldLabel:string;sourceIds:readonly string[];options:readonly ReferenceOption[];disabled:boolean;onChange:(action:{kind:'add'|'remove';sourceId:string}|{kind:'create';title:string})=>Promise<void>}){
  const [title,setTitle]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const choices=disambiguateOptions(options);
  async function apply(action:{kind:'add'|'remove';sourceId:string}|{kind:'create';title:string}){
    setBusy(true);setError('');
    try{await onChange(action);if(action.kind==='create')setTitle('');}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  return <section aria-label={`${fieldLabel}的依据文献`}>
    <p>依据文献</p>
    {!!sourceIds.length&&<ul>{sourceIds.map(id=><li key={id}>{choices.find(item=>item.id===id)?.label??`找不到来源：${id}`} <button type="button" disabled={disabled||busy} onClick={()=>void apply({kind:'remove',sourceId:id})} aria-label={`解除${fieldLabel}与${choices.find(item=>item.id===id)?.label??id}的关联`}>解除</button></li>)}</ul>}
    {!disabled&&<><ReferenceSelect label={`为${fieldLabel}选择已有文献`} value="" options={choices.filter(item=>!sourceIds.includes(item.id))} placeholder="选择文献" onChange={id=>{if(id&&!busy)void apply({kind:'add',sourceId:id});}}/>
      <label className="field">新建文献标题<input aria-label={`为${fieldLabel}新建文献标题`} value={title} onChange={event=>setTitle(event.target.value)}/></label>
      <button type="button" disabled={busy||!title.trim()} onClick={()=>void apply({kind:'create',title:title.trim()})}>新建并关联</button></>}
    {error&&<p role="alert">操作未完成：{error}；输入已保留。</p>}
  </section>;
}
