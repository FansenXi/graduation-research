/**
 * Pure selection geometry for authored relation branches. Kept dependency-free so the same
 * coincidence rules can be unit-tested without the WebGL layer.
 */
export type AuthoredBranchEndpoints={renderId:string;endpointRenderIds:readonly string[]};

/** Endpoint pairs are compared without direction: two roles between the same displays coincide. */
export function authoredEndpointPairKey(endpointRenderIds:readonly string[]):string{
  const a=endpointRenderIds[0]??'',b=endpointRenderIds[1]??'';
  return a<b?`${a}\u0000${b}`:`${b}\u0000${a}`;
}

/**
 * Only branches that share the very same endpoint pair need screen-space separation. Branches of
 * one relation hub that end at different displays are already distinguishable and keep their own line.
 */
export function authoredCoincidentBranchGroups(selected:readonly string[],
  edges:readonly AuthoredBranchEndpoints[]):Map<string,string[]>{
  const wanted=new Set(selected),groups=new Map<string,string[]>();
  for(const edge of edges){
    if(!wanted.has(edge.renderId))continue;
    const key=authoredEndpointPairKey(edge.endpointRenderIds);
    const group=groups.get(key);if(group)group.push(edge.renderId);else groups.set(key,[edge.renderId]);
  }
  for(const [key,ids] of groups)groups.set(key,[...ids].sort());
  return groups;
}

/** Peak deviation per branch, in screen pixels, for coincident multi-role branches. */
export const AUTHORED_COINCIDENT_OFFSET_PX=7;

/** Legacy caption parameter used only when the layout has no placement for this branch. */
export const AUTHORED_EDGE_LABEL_T_DEFAULT=.7;
/** One clamped parameter feeds straight and selected-curve captions alike. */
export function authoredEdgeLabelT(edge:{edgeLabelPlacement?:{t:number}}):number{
  const t=edge.edgeLabelPlacement?.t;
  return typeof t==='number'&&Number.isFinite(t)?Math.min(1,Math.max(0,t)):AUTHORED_EDGE_LABEL_T_DEFAULT;
}

/**
 * A symmetric quadratic bulge keeps coincident branches visually apart with a soft tangent at both
 * endpoints, instead of the former three-segment trapezoid that read as a second, offset relation.
 * `offset` is the signed peak deviation; the control point sits at twice that value.
 */
export function authoredCurveControl(from:{x:number;y:number},to:{x:number;y:number},
  normal:{x:number;y:number},offset:number):{x:number;y:number}{
  return {x:(from.x+to.x)/2+normal.x*offset*2,y:(from.y+to.y)/2+normal.y*offset*2};
}

export function authoredCurvePoint(from:{x:number;y:number},control:{x:number;y:number},
  to:{x:number;y:number},t:number):{x:number;y:number}{
  const inv=1-t,a=inv*inv,b=2*inv*t,c=t*t;
  return {x:a*from.x+b*control.x+c*to.x,y:a*from.y+b*control.y+c*to.y};
}
