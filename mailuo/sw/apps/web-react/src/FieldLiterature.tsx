import {useEffect,useRef,useState} from 'react';
import {ProjectEditOutcomeError,projectEditFailureMessage} from './project-service';
import {ReferenceSelect,disambiguateOptions,type ReferenceOption} from './ReferenceSelect';
import {isSubmitEnter} from './keyboard-submit';

export function FieldLiterature({fieldLabel,sourceIds,options,disabled,title,confirmedTitle,outcomePending=false,onTitleChange,onRequestClose,onChange}:{fieldLabel:string;sourceIds:readonly string[];options:readonly ReferenceOption[];disabled:boolean;title:string;confirmedTitle?:string;outcomePending?:boolean;onTitleChange:(value:string)=>void;onRequestClose:(close:()=>void)=>void;onChange:(action:{kind:'add'|'remove';sourceId:string}|{kind:'create';title:string})=>Promise<void>}){
  const [expanded,setExpanded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef(false),composing=useRef(false);
  const [outcomeError,setOutcomeError]=useState(false),outcomeMessage=useRef<string|undefined>(undefined);
  useEffect(()=>{if(!outcomePending&&outcomeError){const previous=outcomeMessage.current;outcomeMessage.current=undefined;setOutcomeError(false);setError(value=>value===previous?'':value);}},[outcomePending,outcomeError]);
  const choices=disambiguateOptions(options);
  const alreadyConfirmed=!!confirmedTitle&&title.trim()===confirmedTitle;
  async function apply(action:{kind:'add'|'remove';sourceId:string}|{kind:'create';title:string}){
    if(pending.current||outcomePending||action.kind==='create'&&alreadyConfirmed)return;pending.current=true;setBusy(true);setError('');
    try{await onChange(action);}catch(e){outcomeMessage.current=e instanceof ProjectEditOutcomeError?e.message:undefined;setOutcomeError(e instanceof ProjectEditOutcomeError);setError(projectEditFailureMessage(e,`操作未完成：${e instanceof Error?e.message:String(e)}；输入已保留。`));}finally{pending.current=false;setBusy(false);}
  }
  return <section aria-label={`${fieldLabel}的依据文献`}>
    {!!sourceIds.length&&<p className="field-literature-summary">依据文献：{sourceIds.map(id=>choices.find(item=>item.id===id)?.label??`找不到来源：${id}`).join('、')}</p>}
    {!disabled&&<button type="button" className="zoom-chip" disabled={busy} aria-expanded={expanded} onClick={()=>expanded?onRequestClose(()=>setExpanded(false)):setExpanded(true)}>{expanded?'收起文献':'关联文献'}</button>}
    {expanded&&!disabled&&<>{!!sourceIds.length&&<ul>{sourceIds.map(id=><li key={id}>{choices.find(item=>item.id===id)?.label??`找不到来源：${id}`} <button type="button" className="zoom-chip" disabled={busy||outcomePending} onClick={()=>void apply({kind:'remove',sourceId:id})} aria-label={`解除${fieldLabel}与${choices.find(item=>item.id===id)?.label??id}的关联`}>解除</button></li>)}</ul>}<div inert={outcomePending?true:undefined}><ReferenceSelect label={`为${fieldLabel}选择已有文献`} value="" options={choices.filter(item=>!sourceIds.includes(item.id))} placeholder="选择文献" onChange={id=>{if(id&&!busy)void apply({kind:'add',sourceId:id});}}/></div>
      <label className="field">新建文献标题<input disabled={busy} aria-label={`为${fieldLabel}新建文献标题`} value={title} onChange={event=>onTitleChange(event.target.value)} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}} onKeyDown={event=>{if(!isSubmitEnter(event,composing.current))return;event.preventDefault();event.stopPropagation();if(title.trim()&&!busy)void apply({kind:'create',title:title.trim()});}}/></label>
      {alreadyConfirmed&&<p role="status">已关联该文献；修改标题可继续新建。</p>}
      <button type="button" className="zoom-chip" disabled={busy||outcomePending||alreadyConfirmed||!title.trim()} onClick={()=>void apply({kind:'create',title:title.trim()})}>新建并关联</button></>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
