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
