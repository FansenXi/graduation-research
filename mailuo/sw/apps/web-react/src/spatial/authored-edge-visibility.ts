import type {SpatialEdge} from '../../../../packages/spatial-engine/src/index.js';

/**
 * Keep every structurally drawable authored branch, including a partial relation with only one
 * surviving participant. Domain projection has already removed invalid bindings; this helper only
 * rejects malformed render geometry and must never impose a minimum participant count.
 */
export function visibleAuthoredBranches<T extends SpatialEdge>(edges:readonly T[]):T[]{
  return edges.filter(edge=>
    edge.endpointRenderIds.length===2 &&
    edge.endpointRenderIds.every(id=>typeof id==='string'&&id.length>0) &&
    edge.endpointRenderIds[0]!==edge.endpointRenderIds[1]
  );
}
