import {useRef,useState} from 'react';
import {ReferenceSelect,disambiguateOptions,type ReferenceOption} from './ReferenceSelect';
import {isSubmitEnter} from './keyboard-submit';

export function FieldLiterature({fieldLabel,sourceIds,options,disabled,title,onTitleChange,onRequestClose,onChange}:{fieldLabel:string;sourceIds:readonly string[];options:readonly ReferenceOption[];disabled:boolean;title:string;onTitleChange:(value:string)=>void;onRequestClose:(close:()=>void)=>void;onChange:(action:{kind:'add'|'remove';sourceId:string}|{kind:'create';title:string})=>Promise<void>}){
  const [expanded,setExpanded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef(false),composing=useRef(false);
  const choices=disambiguateOptions(options);
  async function apply(action:{kind:'add'|'remove';sourceId:string}|{kind:'create';title:string}){
    if(pending.current)return;pending.current=true;setBusy(true);setError('');
    try{await onChange(action);}catch(e){setError(e instanceof Error?e.message:String(e));}finally{pending.current=false;setBusy(false);}
  }
  return <section aria-label={`${fieldLabel}的依据文献`}>
    {!!sourceIds.length&&<p className="field-literature-summary">依据文献：{sourceIds.map(id=>choices.find(item=>item.id===id)?.label??`找不到来源：${id}`).join('、')}</p>}
    {!disabled&&<button type="button" className="zoom-chip" disabled={busy} aria-expanded={expanded} onClick={()=>expanded?onRequestClose(()=>setExpanded(false)):setExpanded(true)}>{expanded?'收起文献':'关联文献'}</button>}
    {expanded&&!disabled&&<>{!!sourceIds.length&&<ul>{sourceIds.map(id=><li key={id}>{choices.find(item=>item.id===id)?.label??`找不到来源：${id}`} <button type="button" className="zoom-chip" disabled={busy} onClick={()=>void apply({kind:'remove',sourceId:id})} aria-label={`解除${fieldLabel}与${choices.find(item=>item.id===id)?.label??id}的关联`}>解除</button></li>)}</ul>}<ReferenceSelect label={`为${fieldLabel}选择已有文献`} value="" options={choices.filter(item=>!sourceIds.includes(item.id))} placeholder="选择文献" onChange={id=>{if(id&&!busy)void apply({kind:'add',sourceId:id});}}/>
      <label className="field">新建文献标题<input disabled={busy} aria-label={`为${fieldLabel}新建文献标题`} value={title} onChange={event=>onTitleChange(event.target.value)} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}} onKeyDown={event=>{if(!isSubmitEnter(event,composing.current))return;event.preventDefault();event.stopPropagation();if(title.trim()&&!busy)void apply({kind:'create',title:title.trim()});}}/></label>
      <button type="button" className="zoom-chip" disabled={busy||!title.trim()} onClick={()=>void apply({kind:'create',title:title.trim()})}>新建并关联</button></>}
    {error&&<p role="alert">操作未完成：{error}；输入已保留。</p>}
  </section>;
}
