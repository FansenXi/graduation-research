/** An object and, when available, its concrete appearance in the active view. */
export interface CanvasSelectionItem {recordId:string;renderId?:string;nodeDisplayId?:string;}
export type CanvasSelectionMode='replace'|'toggle';
const key=(item:CanvasSelectionItem)=>JSON.stringify(item.renderId?['display',item.renderId]:['record',item.recordId]);

/** Selection is temporary UI state and never changes graph, layer, camera or history. */
export function updateCanvasSelection(previous:readonly CanvasSelectionItem[],target:CanvasSelectionItem|null,mode:CanvasSelectionMode):CanvasSelectionItem[]{
  if(mode==='replace')return target?[{...target}]:[];
  if(!target)return previous.map(item=>({...item}));
  const targetKey=key(target),exists=previous.some(item=>key(item)===targetKey);
  return exists?previous.filter(item=>key(item)!==targetKey).map(item=>({...item})):[...previous.map(item=>({...item})),{...target}];
}
