import {useId,useRef,useState} from 'react';
import {isSubmitEnter} from './keyboard-submit';

export interface ReferenceOption {id:string;label:string;context?:string;}

/** Equal display names are distinguished with human-readable metadata when available. */
export function disambiguateOptions<Option extends ReferenceOption>(list:readonly Option[]):Option[]{
  const counts=new Map<string,number>();
  for(const item of list)counts.set(item.label,(counts.get(item.label)??0)+1);
  const contextual=list.map(item=>({...item,label:counts.get(item.label)!>1&&item.context?`${item.label} · ${item.context}`:item.label}));
  counts.clear();
  for(const item of contextual)counts.set(item.label,(counts.get(item.label)??0)+1);
  const positions=new Map<string,number>();
  return contextual.map(item=>{
    if(counts.get(item.label)===1)return item;
    const position=(positions.get(item.label)??0)+1;
    positions.set(item.label,position);
    return {...item,label:`${item.label} · 同名第 ${position} 条`};
  });
}

export function ReferenceSelect({label,id,value,options,onChange,placeholder='未选择',compact=false,autoFocus=false}:{
  label:string;id?:string;value:string;options:readonly ReferenceOption[];onChange:(value:string)=>void;placeholder?:string;compact?:boolean;autoFocus?:boolean;
}){
  const [search,setSearch]=useState('');
  const composing=useRef(false);
  const fallbackId=useId();
  const controlId=id??fallbackId;
  const query=search.trim().toLocaleLowerCase();
  const matches=query?options.filter(option=>option.label.toLocaleLowerCase().includes(query)):[];
  const visible=options.filter(option=>option.id===value||!query||option.label.toLocaleLowerCase().includes(query));
  return <div className="reference-select">
    {options.length>12&&<label className="field"><span className={compact?'sr-only':undefined}>搜索{label}</span><input type="search" placeholder={compact?'搜索记录':undefined} value={search} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}} onKeyDown={event=>{if(!isSubmitEnter(event,composing.current))return;event.preventDefault();if(matches.length===1){if(matches[0]!.id!==value)onChange(matches[0]!.id);setSearch('');}}} onChange={event=>setSearch(event.target.value)}/></label>}
    <label className="field" htmlFor={controlId}>{!compact&&label}<select autoFocus={autoFocus} id={controlId} aria-label={label} value={value} onChange={event=>{
      onChange(event.target.value);
      setSearch('');
    }}>
      <option value="">{visible.length?placeholder:query?'没有匹配项':'还没有可选择的条目'}</option>
      {value&&!options.some(item=>item.id===value)&&<option value={value}>找不到原引用</option>}
      {visible.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
    </select></label>
  </div>;
}
