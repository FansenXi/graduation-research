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

/** Group only unbundled, visible spokes by display. A copy in another layer
 * does not qualify even when it belongs to the same underlying relation. */
export function focusedRoleGroups(edges:readonly SpatialEdge[],subject:string,
  styles:ReadonlyMap<string,{opacity:number;selectionRoleLabel?:string}>){
  const displays=new Map<string,Set<string>>();
  for(const edge of edges){
    const style=styles.get(edge.renderId);
    if(!style?.selectionRoleLabel||style.opacity<=0)continue;
    const [hub,participant]=edge.endpointRenderIds;
    const members=displays.get(hub)??new Set<string>();
    members.add(participant);
    displays.set(hub,members);
  }
  for(const [hub,members] of displays)if(members.size<3||!members.has(subject))displays.delete(hub);
  return displays;
}

/** Only one visible multi-party display can be read unambiguously without
 * picking a specific branch. */
export function focusedRoleHub(edges:readonly SpatialEdge[],subject:string,
  styles:ReadonlyMap<string,{opacity:number;selectionRoleLabel?:string}>):string|undefined{
  return previewRoleHub(focusedRoleGroups(edges,subject,styles));
}

export function previewRoleHub(groups:ReadonlyMap<string,ReadonlySet<string>>,hovered?:string){
  if(groups.size===1)return groups.keys().next().value;
  return hovered&&groups.has(hovered)?hovered:undefined;
}
