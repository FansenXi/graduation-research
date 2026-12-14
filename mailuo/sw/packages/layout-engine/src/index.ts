import type {GraphProjection,ViewDefinition,ID} from '../../core-model/src/index.js';
export {layoutAuthoredDisplays,layoutWithoutSolver} from './authored-layout.js';
export type {AuthoredDisplayLayout,LayoutSettings,LayoutProjection,LabelPlacement,EdgeLabelPlacement,LabelSide} from './authored-layout.js';
export type Position={x:number;y:number};
export interface LayoutContext {anchorId?:ID;minDistance?:number;searchRadius?:number;}
export interface LayoutPlugin {id:string;compute(projection:GraphProjection,view:ViewDefinition,context?:LayoutContext):ViewDefinition;}
function hash(id:string){let h=2166136261;for(let i=0;i<id.length;i++){h^=id.charCodeAt(i);h=Math.imul(h,16777619);}return h>>>0;}
/** Preserve prior layout as authored; only place previously unseen real records. */
export class IncrementalLayout implements LayoutPlugin {
  readonly id='core.incremental-layout';
  compute(projection:GraphProjection,view:ViewDefinition,context:LayoutContext={}):ViewDefinition {
    const next=structuredClone(view),distance=context.minDistance??75;
    if(distance<=0||!Number.isFinite(distance))throw Error('invalid layout separation');
    const occupied=Object.values(next.positions);
    const anchor=next.positions[context.anchorId??'']??{x:0,y:0};
    const ids=projection.nodes.filter(n=>n.kind==='record'&&n.entityId&&!next.positions[n.entityId]).map(n=>n.entityId!).sort();
    for(const id of ids){let placement:Position|undefined;const theta=(hash(id)%360)*Math.PI/180;
      for(let attempt=0;attempt<200;attempt++){
        const radius=distance*(1+Math.floor(attempt/10)),angle=theta+attempt*2.399963229728653;
        const pos={x:anchor.x+Math.cos(angle)*radius,y:anchor.y+Math.sin(angle)*radius};
        if(occupied.every(other=>Math.hypot(pos.x-other.x,pos.y-other.y)>=distance)){placement=pos;break;}
      }
      if(!placement){
        // Extend the drawing when the local search is full.
        const right=occupied.reduce((x,point)=>Math.max(x,point.x),anchor.x);
        placement={x:right+distance,y:anchor.y};
      }
      next.positions[id]=placement;occupied.push(placement);
    }
    return next;
  }
}
