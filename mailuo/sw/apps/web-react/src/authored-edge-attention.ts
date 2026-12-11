/**
 * Perceptual relation tracing weight. Geometry and identity remain unchanged; only visual
 * competition is reduced while a relation neighbourhood is active.
 */
export const AUTHORED_CONTEXT_EDGE_WEIGHT=0.24;
export function authoredEdgeAttentionWeight(renderId:string,focusedRenderIds:ReadonlySet<string>):number{
  if(focusedRenderIds.size===0)return 1;
  return focusedRenderIds.has(renderId)?1:AUTHORED_CONTEXT_EDGE_WEIGHT;
}
