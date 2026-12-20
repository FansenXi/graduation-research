import type {ReactNode} from 'react';
import type {ReadingSearchTarget} from './search-displays';

/** A title with several locations is a disclosure, never an arbitrary jump.
 * Single-location results remain one button with the record name on it. */
export function SearchRecordGroup({name,count,match,children}:{
  name:string;count:number;match?:string;children:ReactNode;
}){
  if(count===1)return <div className="search-result-object">{children}</div>;
  return <details className="search-result-object" role="group" aria-label={name} open>
    <summary className="search-record-name">
      <span>{name}</span> <span className="search-location-count">{count} 处</span>
      {match&&<small>{match}</small>}
    </summary>
    {children}
  </details>;
}

export function OtherReadingResult({name,match,targets,hits,disabled,onChoose}:{
  name:string;match?:string;targets:readonly ReadingSearchTarget[];hits?:ReadonlyMap<string,string>;
  disabled:boolean;onChoose:(target:ReadingSearchTarget)=>void;
}){
  return <SearchRecordGroup name={name} count={targets.length} match={match}>
    {targets.map(target=>{
      const place=target.viewLabel+' › '+target.layerLabel;
      const alias=hits?.get(target.id)??target.heading;
      const title=targets.length>1?alias??place:alias??name;
      const details=[title!==place&&place,targets.length===1&&alias&&name,targets.length===1&&match].filter(Boolean);
      return <div key={target.id} className="search-result-display">
        <button type="button" disabled={disabled} onClick={()=>onChoose(target)}
          aria-label={[name,alias,place].filter(Boolean).join(' · ')}>
          <span>{title}</span>{!!details.length&&<small>{details.join(' · ')}</small>}
        </button>
      </div>;
    })}
  </SearchRecordGroup>;
}
