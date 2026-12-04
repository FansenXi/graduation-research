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

export function captureLayerZoomAnchor(viewScope:string|undefined,renderId:string|undefined,scale:number){
  if(!viewScope||!renderId||!Number.isFinite(scale)||scale<=0)return undefined;
  return {viewScope,renderId,scale};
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

export type LayerZoomResolution='route'|'choices'|'return'|'none';

/** Resolve an accumulated layer-zoom intent into a single action.
 *  A single candidate keeps the explicit route; multiple candidates keep the
 *  disambiguation dialog. Only when zooming out (exit) finds no explicit outward
 *  candidate does the real navigation stack take over, and then only if the current
 *  layer was entered from a shallower one (previousDirection==='enter') — this is what
 *  keeps ordinary zoom (no origin), deeper-to-shallower returns and loops out of the
 *  fallback. */
export function resolveLayerZoomAction(direction:'enter'|'exit',candidateCount:number,previousDirection?:'enter'|'exit'):LayerZoomResolution{
  if(!Number.isInteger(candidateCount)||candidateCount<0)throw Error('candidateCount must be a non-negative integer');
  if(candidateCount===1)return 'route';
  if(candidateCount>1)return 'choices';
  if(direction==='exit'&&previousDirection==='enter')return 'return';
  return 'none';
}
