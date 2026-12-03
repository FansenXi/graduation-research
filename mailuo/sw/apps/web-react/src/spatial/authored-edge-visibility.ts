import type {SpatialEdge} from '../../../../packages/spatial-engine/src/index.js';

/** Partial displays need at least two distinct concrete node displays in this projection. */
export function visibleAuthoredBranches<T extends SpatialEdge>(edges:readonly T[]):T[]{
  const endpoints=new Map<string,Set<string>>();
  for(const edge of edges){
    if(!('partial' in edge&&edge.partial))continue;
    const [display,target]=edge.endpointRenderIds;
    const members=endpoints.get(display)??new Set<string>();members.add(target);endpoints.set(display,members);
  }
  return edges.filter(edge=>!('partial' in edge&&edge.partial)||(endpoints.get(edge.endpointRenderIds[0])?.size??0)>=2);
}
