import {advanceLayerZoomIntent} from '../../layer-input-mode.js';
export const SPACE_ZOOM_THRESHOLD=1.6;

/** Requested scale relative to this display, independent of the camera's
 * damped distance and of its zoom limits. A reversal starts a fresh request. */
export function spaceZoomRatio(previous:number,factor:number):number{
  if(!Number.isFinite(factor)||factor<=0||factor===1)return previous;
  const continuing=factor<1?previous>=1:previous<=1;
  return advanceLayerZoomIntent(continuing?previous:1,factor,SPACE_ZOOM_THRESHOLD).ratio;
}

/** Advance a fraction of the remaining camera path. Log magnification is
 * additive, so ten small wheel events and one large one have the same goal. */
export function layerTravelFraction(before:number,after:number,range=1):number{
  const progress=(ratio:number)=>range*Math.min(1,Math.abs(Math.log(ratio))/Math.log(SPACE_ZOOM_THRESHOLD));
  const start=(after-1)*(before-1)>0?progress(before):0;
  return start===1?1:Math.max(0,(progress(after)-start)/(1-start));
}
