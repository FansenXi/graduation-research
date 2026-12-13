import {useState} from 'react';
import {comparisonChoices,type Observation,type Neighbors} from './reading-observations';

export function ComparisonPicker({records,anchor,layerId,links,recordName,dateField,layerName,highlight,choose}:{
  records:ReadonlyMap<string,Observation>;anchor:string;layerId?:string;links:Neighbors;
  recordName:(id:string)=>string;dateField:string;layerName:(id:string)=>string;
  highlight:(displayId?:string)=>void;choose:(id:string,displayId:string)=>void;
}){
  const [query,setQuery]=useState('');
  const candidates=comparisonChoices(records,anchor,layerId,links,recordName,query,dateField);
  const first=candidates[0];
  return <>
    <input type="search" className="ob-find" aria-label="对比对象" placeholder="搜索或点选图中记录"
      value={query} onChange={e=>{highlight();setQuery(e.target.value);}}
      onKeyDown={e=>{
        if(e.key==='Enter'&&!e.nativeEvent.isComposing&&first){
          e.preventDefault();choose(first.id,first.display.id);
        }
      }}/>
    <div className="ob-content ob-choices" key={query}>
      {candidates.length===0&&<p role="status">{query.trim()?'没有匹配记录':'暂无其他记录'}</p>}
      {candidates.map(({id,name,display,direct,matchedDate},index)=><div key={id}>
        {candidates[index-1]?.direct!==direct&&<div className="ob-group-name">{direct?'直接关联':'其他记录'}</div>}
        <button type="button" onPointerEnter={()=>highlight(display.id)} onPointerLeave={()=>highlight()}
          onFocus={()=>highlight(display.id)} onBlur={()=>highlight()} onClick={()=>choose(id,display.id)}>
          <span>{name}{matchedDate&&<small className="ob-match-date">{matchedDate}</small>}</span><small>{layerName(display.layerId)}</small>
        </button>
      </div>)}
    </div>
  </>;
}
