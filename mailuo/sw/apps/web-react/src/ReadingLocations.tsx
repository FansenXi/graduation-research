import {groupReadingLocations,type ReadingLocation} from './reading-views';

export function ReadingLocations({locations,onTravel}:{
  locations:readonly ReadingLocation[];onTravel:(location:ReadingLocation)=>void;
}){
  if(!locations.length)return null;
  const {primary,others}=groupReadingLocations(locations);
  const link=(item:ReadingLocation)=><button type="button" key={JSON.stringify([item.viewId,item.node.id])}
    aria-label={`在「${item.viewLabel}」中查看 · ${item.layerLabel}`} onClick={()=>onTravel(item)}>
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M2 6 10 2 18 6 10 10Z M2 10 10 14 18 10 M2 14 10 18 18 14"/>
    </svg>
    <span>{item.layerLabel}<small>{item.viewLabel}</small></span><span aria-hidden="true">→</span>
  </button>;
  return <div className="reading-locations" role="group" aria-label="其他视图中的同一记录">
    {primary.map(link)}
    {!!others.length&&<details><summary>其他位置 · {others.length}</summary>{others.map(link)}</details>}
  </div>;
}
