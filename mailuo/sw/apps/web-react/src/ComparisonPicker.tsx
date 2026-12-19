import {useRef,useState} from 'react';
import {comparisonChoices,type Observation,type Neighbors} from './reading-observations';

export function ComparisonPicker({records,anchor,layerId,links,recordName,dateField,layerName,highlight,choose}:{
  records:ReadonlyMap<string,Observation>;anchor:string;layerId?:string;links:Neighbors;
  recordName:(id:string)=>string;dateField:string;layerName:(id:string)=>string;
  highlight:(displayId?:string)=>void;choose:(id:string,displayId:string)=>void;
}){
  const [query,setQuery]=useState('');
  const candidates=comparisonChoices(records,anchor,layerId,links,recordName,query,dateField);
  const first=candidates[0];
  const input=useRef<HTMLInputElement>(null),choices=useRef<HTMLDivElement>(null);
  function move(event:React.KeyboardEvent,index:number){
    if(event.nativeEvent.isComposing||event.altKey||event.metaKey||event.ctrlKey||event.shiftKey)return;
    if(event.key!=='ArrowDown'&&event.key!=='ArrowUp')return;
    const at=index+(event.key==='ArrowDown'?1:-1);
    const target=at<0?input.current:choices.current?.querySelectorAll('button')[at];
    if(!target)return;
    event.preventDefault();event.stopPropagation();
    target.focus({preventScroll:true});
    if(at>=0)target.scrollIntoView({block:'nearest'});
  }
  return <>
    <input ref={input} type="search" className="ob-find" aria-label="对比对象" placeholder="搜索或点选图中记录"
      value={query} onChange={e=>{highlight();setQuery(e.target.value);}}
      onKeyDown={e=>{
        if(e.key==='Enter'&&!e.nativeEvent.isComposing&&first){
          e.preventDefault();e.stopPropagation();choose(first.id,first.display.id);
        }else move(e,-1);
      }}/>
    <div ref={choices} className="ob-content ob-choices" key={query}>
      {candidates.length===0&&<p role="status">{query.trim()?'没有匹配记录':'暂无其他记录'}</p>}
      {candidates.map(({id,name,display,direct,matchedDate},index)=><div key={id}>
        {candidates[index-1]?.direct!==direct&&<div className="ob-group-name">{direct?'直接关联':'其他记录'}</div>}
        <button type="button" onKeyDown={event=>move(event,index)}
          onPointerMove={event=>!event.buttons&&event.pointerType!=='touch'&&highlight(display.id)} onPointerLeave={()=>highlight()}
          onFocus={()=>highlight(display.id)} onBlur={()=>highlight()} onClick={()=>choose(id,display.id)}>
          <span>{name}{matchedDate&&<small className="ob-match-date">{matchedDate}</small>}</span><small>{layerName(display.layerId)}</small>
        </button>
      </div>)}
    </div>
  </>;
}
