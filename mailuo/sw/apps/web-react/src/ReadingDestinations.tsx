import type {AuthoredReadingRoute} from '../../../packages/view-engine/src/authored-reading-routes.js';

type Destination=AuthoredReadingRoute & {id:string;label:string;prefix:string};

export function ReadingDestinations({options,onTravel}:{
  options:readonly Destination[];
  onTravel:(node:Destination['node'],direction:Destination['direction'])=>void;
}){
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
          {items.map(({id,node,label,prefix})=>{
            // Disambiguation appends a suffix to label. Keep it and the full accessible name.
            const name=label.slice(prefix.length);
            return <button type="button" key={id} aria-label={`前往 ${items[0].layer.name} · ${name}`}
              onClick={()=>onTravel(node,direction)}>{name}</button>;
          })}
        </div>)}
      </div>;
    })}
  </div>;
}
