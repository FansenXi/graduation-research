import {reverseVisits,type VisitStack} from './visit-stack.js';
import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';
import {authoredLayerDestinations} from '../../../packages/view-engine/src/authored-display.js';
import {nodeDisplayRenderId,type PreviewReadingPlan,type ReadingContext} from './preview-reading.js';

type Visit={viewScope:string;sourceDisplayId?:string}&(
  {kind:'route';direction:'enter'|'exit';landingDisplayId:string}|{kind:'lookup'|'inspect'}
);

/** Back remembers every stop. The canvas shows the connected, loop-erased suffix
 * ending at the selected display. A lookup, free jump or same-layer substitution
 * breaks that suffix, even if two records happen to have a historical relation. */
export function withReadingTrail(context:ReadingContext,plan:PreviewReadingPlan,
  config:AuthoredDisplayConfig,viewId:string,viewScope:string,visits:readonly Visit[]|VisitStack<Visit>):ReadingContext{
  if(context.scope!=='pyramid'||!plan.subjectDisplayId||!visits.length)return context;
  const lower=new Map<string,Set<string>>();
  const destinations=(id:string)=>{
    let ids=lower.get(id);
    if(!ids){
      ids=new Set(authoredLayerDestinations(config,id,'enter').map(item=>item.node.id));
      lower.set(id,ids);
    }
    return ids;
  };

  // Check both ends against the current view. Neither a stale visit nor a
  // duplicated transition can create a segment. Reuse these sets at forks.
  const reversed=[plan.subjectDisplayId];
  const steps=Array.isArray(visits)?[...visits].reverse():reverseVisits(visits as VisitStack<Visit>);
  for(const step of steps){
    const target=reversed.at(-1)!;
    if(step.kind!=='route'||step.viewScope!==viewScope||step.landingDisplayId!==target||!step.sourceDisplayId)break;
    const source=step.sourceDisplayId;
    if(step.direction==='enter'?!destinations(source).has(target):!destinations(target).has(source))break;
    reversed.push(source);
  }
  const path:string[]=[];
  const index=new Map<string,number>();
  for(const id of reversed.reverse()){
    const seen=index.get(id);
    if(seen!==undefined){
      while(path.length>seen+1)index.delete(path.pop()!);
    }else{
      index.set(id,path.length);
      path.push(id);
    }
  }
  path.pop(); // the subject already has its own marker
  if(!path.length)return context;
  const trailRenderIds=path.map(id=>nodeDisplayRenderId(viewId,id));
  const relatedRenderIds=new Set<string>();
  for(const id of path){
    for(const target of destinations(id)){
      if(index.has(target))continue;
      const renderId=nodeDisplayRenderId(viewId,target);
      if(context.inwardRenderIds?.has(renderId))relatedRenderIds.add(renderId);
    }
  }
  return {...context,previousRenderId:trailRenderIds.at(-1),trailRenderIds,relatedRenderIds};
}
