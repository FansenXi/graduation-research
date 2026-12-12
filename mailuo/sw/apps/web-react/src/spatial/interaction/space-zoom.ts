import {advanceLayerZoomIntent} from '../../layer-input-mode.js';
export const SPACE_ZOOM_THRESHOLD=1.6;

/** Requested scale relative to this display, independent of the camera's
 * damped distance and of its zoom limits. A reversal starts a fresh request. */
export function spaceZoomRatio(previous:number,factor:number):number{
  if(!Number.isFinite(factor)||factor<=0||factor===1)return previous;
  const continuing=factor<1?previous>=1:previous<=1;
  return advanceLayerZoomIntent(continuing?previous:1,factor,SPACE_ZOOM_THRESHOLD).ratio;
}
