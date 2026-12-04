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
