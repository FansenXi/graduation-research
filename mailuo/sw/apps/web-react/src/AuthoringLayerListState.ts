export type LayerListState={expanded:boolean;autoExpanded:boolean};

/** The component's mounted lifetime represents one view. */
export function initialLayerListState(layerCount:number):LayerListState{
  const hasMultiple=layerCount>=2;
  return {expanded:hasMultiple,autoExpanded:hasMultiple};
}

export function observeLayerCount(state:LayerListState,layerCount:number):LayerListState{
  return layerCount>=2&&!state.autoExpanded?{expanded:true,autoExpanded:true}:state;
}

export function setLayerListExpanded(state:LayerListState,expanded:boolean):LayerListState{
  return state.expanded===expanded?state:{...state,expanded};
}

/** Ordinals distinguish same-name layers in their current displayed order. */
export function describeLayerNames(layers:readonly {name:string}[]):string[]{
  const names=layers.map(layer=>layer.name.trim()||'未命名图层');
  const totals=new Map<string,number>();
  const seen=new Map<string,number>();
  names.forEach(name=>totals.set(name,(totals.get(name)??0)+1));
  return names.map(name=>{
    const number=(seen.get(name)??0)+1;
    seen.set(name,number);
    return (totals.get(name)??0)>1?`${name} · 同名第 ${number} 个`:name;
  });
}
