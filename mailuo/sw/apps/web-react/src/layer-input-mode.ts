import {cameraDistanceLimits} from './spatial/interaction/camera-distance.js';

export type LayerWorkspaceMode='edit'|'preview';
export interface LayerInputState {
  mode:LayerWorkspaceMode;
  tool:'select'|'move'|'link';
  dialogOpen:boolean;
  temporaryReveal:boolean;
}

/** Layer traversal is intentional in preview; editing gestures never change layers. */
export function canUseLayerNavigation(state:LayerInputState):boolean {
  return state.mode==='preview'&&state.tool==='select'&&!state.dialogOpen&&!state.temporaryReveal;
}

/** Track deliberate zoom input independently of camera distance limits. */
export function advanceLayerZoomIntent(previousRatio:number,factor:number,threshold:number):{
  ratio:number;direction?:'enter'|'exit';
} {
  if(!Number.isFinite(previousRatio)||previousRatio<=0||!Number.isFinite(factor)||factor<=0||
    !Number.isFinite(threshold)||threshold<=1)throw Error('zoom ratio, factor and threshold must be positive');
  const ratio=Math.max(.01,Math.min(100,previousRatio/factor));
  return {ratio,...(ratio>=threshold?{direction:'enter' as const}:ratio<=1/threshold?{direction:'exit' as const}:{})};
}

/** Content-relative camera reading band for one author layer, derived from its world extent. */
export interface LayerReadingBand {
  /** Camera distance at which this layer's content starts to overfill the viewport (near edge). */
  nearDistance:number;
  /** Camera distance at which this layer's content becomes too small to read (far edge). */
  farDistance:number;
}

/**
 * Camera reading band for a layer. The near edge keeps the layer's world extent roughly filling the
 * viewport, but never dips below the rig's own comfortable minimum (there the rig zooms content in
 * place via its extra zoom, so a boundary below that floor would be unreachable). The far edge is a
 * fixed multiple of the near edge, capped at the rig's maximum distance. An empty layer (zero extent)
 * falls back to the rig's minimum near distance, with the fit distance as its far edge.
 */
export function layerReadingBand(worldExtent:number,options:{fitDistance:number;nearFactor?:number;farFactor?:number}):LayerReadingBand {
  if(!Number.isFinite(worldExtent)||worldExtent<0)throw Error('worldExtent must be a non-negative number');
  if(!Number.isFinite(options.fitDistance)||options.fitDistance<=0)throw Error('fitDistance must be positive');
  const nearFactor=options.nearFactor??0.55,farFactor=options.farFactor??2.4;
  const {min,max}=cameraDistanceLimits(options.fitDistance);
  const fit=Math.max(min,options.fitDistance);
  const near=clamp(worldExtent*nearFactor,min,fit);
  const far=worldExtent>0?clamp(Math.max(near,worldExtent*farFactor),near,max):fit;
  return {nearDistance:near,farDistance:far};
}

/** A single click may retain a much tighter camera than the default
 * focused frame. Keep both stops reachable in that retained viewport. */
export function focusReadingBand(fitDistance:number):LayerReadingBand {
  const {min}=cameraDistanceLimits(fitDistance);
  return layerReadingBand(Math.max(fitDistance,min),{fitDistance,nearFactor:.4,farFactor:1.4});
}

export interface LayerReadingInput {
  /** Camera distance after this wheel event's geometric zoom has already been applied. */
  distance:number;
  /** Wheel zoom factor: <1 zoomed in (closer), >1 zoomed out (farther). */
  factor:number;
  band:LayerReadingBand;
  /** A forward correspondence exists along the selected display. */
  hasEnter:boolean;
  /** A return correspondence (reciprocal route) exists. */
  hasExit:boolean;
}

/**
 * Stateless layer traversal driven by the camera's own distance, never by timing or an accumulated
 * ratio. The wheel keeps zooming the same camera continuously; `distance` is the post-zoom distance,
 * so crossing the current layer's reading band fires a route — entering along the selected display's
 * forward correspondence when zooming in past the near edge, or returning when zooming out past the
 * far edge. With no correspondence the wheel stays plain zoom, so there is no hidden shortcut and no
 * 250ms intent guess.
 */
export function advanceLayerReading(input:LayerReadingInput):{direction?:'enter'|'exit'} {
  const {distance,factor,band,hasEnter,hasExit}=input;
  if(!Number.isFinite(distance)||distance<=0)throw Error('distance must be positive');
  if(!Number.isFinite(factor)||factor<=0)throw Error('factor must be positive');
  if(!Number.isFinite(band.nearDistance)||!Number.isFinite(band.farDistance)||band.nearDistance<=0)throw Error('band distances must be positive');
  if(factor<1&&distance<=band.nearDistance&&hasEnter)return {direction:'enter'};
  if(factor>1&&distance>=band.farDistance&&hasExit)return {direction:'exit'};
  return {};
}

function clamp(value:number,min:number,max:number):number{return Math.min(max,Math.max(min,value));}
