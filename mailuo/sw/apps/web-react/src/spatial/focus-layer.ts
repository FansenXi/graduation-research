/**
 * Focus-layer presentation policy.
 *
 * The editor has one focus layer at a time (the layer the user is reading/editing). Other visible
 * layers stay on screen as context, but recede: their layer weight drops, which fades nodes/edges
 * and lets the DOM label layer blur and suppress ordinary text (it already keys off runtime layer
 * weights). Relation endpoints and the node that opened the current route remain legible.
 *
 * Keep this file pure: no React, no three.js, no runtime imports.
 */

/** Layer weight used for visible, non-focused layers. Below ~0.35 the label layer's own weight
 *  threshold hides ordinary labels, while relation endpoints/context nodes override it. */
export const FOCUS_LAYER_DIM_WEIGHT = 0.3;

/** A hidden authoring target remains available to the layer inspector,
 * but cannot own the foreground or intercept hits on the visible canvas. */
export function visibleFocusLayer(layers:readonly {id:string;weightTarget:number}[],requested?:string|null){
  if(!requested)return null;
  let first:string|null=null;
  for(const layer of layers){
    if(!(layer.weightTarget>0))continue;
    if(layer.id===requested)return requested;
    first??=layer.id;
  }
  return first;
}


/**
 * Weight target for one layer. Hidden layers stay hidden; without a focus layer every visible layer
 * keeps its configured weight so existing views are unchanged.
 */
export function focusedLayerWeight(
  layerId: string,
  focusLayerId: string | null | undefined,
  weightTarget: number,
): number {
  if (!(weightTarget > 0)) return 0;
  if (!focusLayerId) return weightTarget;
  return layerId === focusLayerId ? 1 : FOCUS_LAYER_DIM_WEIGHT;
}

/**
 * Canvas hit-testing policy. Only the focus layer is selectable while focus mode is active, so a
 * faded background cannot steal a click or swallow a blank-area gesture. Route context and relation
 * endpoints are presentation accents: they stay legible, but they are not hit targets. Crossing to
 * another layer goes through the layer list, search or a route, which commits that layer as focus
 * first. Without a focus layer (preview/legacy) every visible layer remains selectable.
 */
export function isHitFocusEligible(
  layerId: string,
  focusLayerId: string | null | undefined,
): boolean {
  if (!focusLayerId) return true;
  return layerId === focusLayerId;
}
