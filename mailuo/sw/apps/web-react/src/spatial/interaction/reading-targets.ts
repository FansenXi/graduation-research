import type {Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import {segmentDistanceSquared} from '../../network-display.js';
import type {ReadingContext} from '../contracts.js';
import type {ReadingLinkDiagnostic} from '../runtime.js';

type Point={x:number;y:number};

/** Test the drawn thread, including its dash gaps, against a CSS-pixel pointer.
 * The GPU buffers can be a frame older than the selection. Only accept an
 * explicit mapping that is still valid for the current source and layer. */
export function readingTargetAt(
  point:Point,context:ReadingContext|undefined,links:readonly ReadingLinkDiagnostic[],
  project:(position:Vec3)=>Point|undefined,relationDistanceSquared=Infinity,
):string|undefined{
  if(!context?.subjectRenderId||!context.mappingRenderIds?.size)return;
  let best:string|undefined,limit=Math.min(7*7,relationDistanceSquared);
  for(const link of links){
    if(link.layerId!==context.layerId||link.fromRenderId!==context.subjectRenderId||
      link.toRenderId===link.fromRenderId||!context.mappingRenderIds.has(link.toRenderId)||
      !context.targetRenderIds.has(link.toRenderId))continue;
    let from=project(link.from);
    const bends=link.via?.length??0;
    for(let i=0;i<=bends;i++){
      const to=project(link.via?.[i]??link.to);
      if(from&&to&&(from.x!==to.x||from.y!==to.y)){
        const distance=segmentDistanceSquared(point,from,to);
        if(distance<limit){best=link.toRenderId;limit=distance;}
      }
      from=to;
    }
  }
  return best;
}
