import {useRef,useState} from 'react';
import {isSubmitEnter} from './keyboard-submit';

export type VisibleRelationChoice={id:string;label:string;relationId:string;renderId?:string;searchTerms:string};

export function VisibleRelationFinder({choices,onChoose}:{
  choices:()=>VisibleRelationChoice[];
  onChoose:(choice:VisibleRelationChoice,trigger:HTMLButtonElement)=>void;
}){
  const [open,setOpen]=useState(false);
  const [query,setQuery]=useState('');
  const composing=useRef(false),single=useRef<HTMLButtonElement>(null);
  const words=query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches=open?choices().filter(item=>words.every(word=>item.searchTerms.toLocaleLowerCase().includes(word))):[];
  return <details className="visible-relation-finder" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>查找可见关系</summary>
    {open&&<div className="visible-relation-content">
      <input type="search" aria-label="按名称查找可见关系" placeholder="关系、参与者或图层" value={query} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}} onKeyDown={event=>{if(!isSubmitEnter(event,composing.current))return;event.preventDefault();if(query.trim()&&matches.length===1)single.current?.click();}} onChange={event=>setQuery(event.target.value)}/>
      {matches.length>0?<ul aria-label="可见关系与分支">
        {matches.slice(0,24).map(choice=><li key={choice.id}><button type="button" ref={matches.length===1?single:undefined}
          onClick={event=>onChoose(choice,event.currentTarget)}>{choice.label}</button></li>)}
      </ul>:<p className="help">{query.trim()?'找不到匹配的可见关系。':'当前视图没有可见关系。'}</p>}
      {matches.length>24&&<p className="help">还有 {matches.length-24} 条结果，可缩小搜索范围。</p>}
    </div>}
  </details>;
}
