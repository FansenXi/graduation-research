import {useMemo} from 'react';
import {readingRouteNames,type ReadingRouteSource} from './reading-route-names';
import type {AuthoredReadingRoute} from '../../../packages/view-engine/src/authored-reading-routes.js';

type Destination=AuthoredReadingRoute & {id:string;renderId:string;label:string;prefix:string};

export function ReadingDestinations({options,onTravel,active,onHighlight,onInspect,source}:{
  source?:ReadingRouteSource;
  active?:string;
  onHighlight?:(renderId?:string)=>void;
  onInspect?:(renderId:string,trigger:HTMLElement)=>void;
  options:readonly Destination[];
  onTravel:(node:Destination['node'],direction:Destination['direction'])=>void;
}){
  const captions=useMemo(()=>source&&readingRouteNames(source.view,source.snapshot,source.labelField),
    [source?.view,source?.snapshot,source?.labelField]);
  // Only regroup explicit reading destinations. Never infer routes from edges or layer order.
  return <div className="record-destinations" role="group" aria-label="层间导航">
    {(['enter','exit'] as const).map(direction=>{
      const layers=new Map<string,Destination[]>();
      for(const option of options){
        if(option.direction!==direction)continue;
        const group=layers.get(option.layer.id)??[];
        group.push(option);
        layers.set(option.layer.id,group);
      }
      if(!layers.size)return null;
      return <div key={direction} role="group" aria-label={direction==='enter'?'深入':'上溯'}>
        {[...layers].map(([layerId,items])=><div key={layerId} className="record-destinations__layer"
          role="group" aria-label={items[0].layer.name}>
          <div className="record-destinations__label" aria-hidden="true">
            <span>{direction==='enter'?'↓':'↑'}</span>
            {items[0].layer.name}
          </div>
          {items.map(item=>{
            const {id,node,label,prefix,renderId}=item;
            const caption=source&&captions?.(source.displayId,item);
            // Disambiguation appends a suffix to label. Keep it and the full accessible name.
            const name=label.slice(prefix.length);
            return <div key={id} className="record-destination"
              onPointerEnter={()=>onHighlight?.(renderId)} onPointerLeave={()=>onHighlight?.()}
              onFocus={()=>onHighlight?.(renderId)} onBlur={()=>onHighlight?.()}>
              <button type="button" aria-label={`前往 ${items[0].layer.name} · ${name}`} data-highlighted={active===renderId}
                aria-description={caption} onClick={()=>onTravel(node,direction)}>
                {caption?<span>{name}<small className="record-destination__relation">{caption}</small></span>:name}
              </button>
              {onInspect&&<button type="button" className="inspect-route" aria-label="查看关联"
                aria-description={name} title={`查看与「${name}」的关联`} onClick={e=>onInspect(renderId,e.currentTarget)}>
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                  <circle cx="5" cy="15" r="3"/><path d="M7 13l6-6"/><circle cx="15" cy="5" r="3"/>
                </svg>
              </button>}
            </div>;
          })}
        </div>)}
      </div>;
    })}
  </div>;
}
