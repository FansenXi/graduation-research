export interface ScreenAnchorPoint {x:number;y:number}
export interface ScreenProjection2D {x:number;y:number;inFront:boolean}
export interface VisibleViewportRect {x:number;y:number;width:number;height:number}

/** Margin kept from the visible-region edge when a fully off-screen source is clamped in. */
const ANCHOR_EDGE_MARGIN_PX=16;

/**
 * Resolve the screen anchor (full-canvas CSS px) a cross-layer navigation should land its target on.
 * The anchor reproduces where the source display actually appeared, so the transition reads as a
 * straight vertical move. An on-screen source (even at the very edge) keeps its exact position;
 * only a fully off-screen source is clamped into the visible region's safe margin. A source behind
 * the camera (or an invalid projection) yields undefined so the caller falls back to centred framing.
 */
export function resolveScreenAnchor(projection:ScreenProjection2D,viewport:VisibleViewportRect):ScreenAnchorPoint|undefined{
  if(!Number.isFinite(projection.x)||!Number.isFinite(projection.y)||!projection.inFront)return undefined;
  if(!Number.isFinite(viewport.x)||!Number.isFinite(viewport.y)||!Number.isFinite(viewport.width)||!Number.isFinite(viewport.height))return undefined;
  if(viewport.width<=0||viewport.height<=0)return undefined;
  const minX=viewport.x,maxX=viewport.x+viewport.width;
  const minY=viewport.y,maxY=viewport.y+viewport.height;
  if(projection.x>=minX&&projection.x<=maxX&&projection.y>=minY&&projection.y<=maxY){
    return {x:projection.x,y:projection.y};
  }
  const margin=Math.max(4,Math.min(ANCHOR_EDGE_MARGIN_PX,Math.min(viewport.width,viewport.height)*.1));
  const insetX=Math.min(margin,viewport.width/2);
  const insetY=Math.min(margin,viewport.height/2);
  return {
    x:Math.max(viewport.x+insetX,Math.min(viewport.x+viewport.width-insetX,projection.x)),
    y:Math.max(viewport.y+insetY,Math.min(viewport.y+viewport.height-insetY,projection.y)),
  };
}
