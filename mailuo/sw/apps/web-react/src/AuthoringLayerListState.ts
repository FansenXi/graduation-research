export type LayerListState={expanded:boolean;autoExpanded:boolean};

type LayerVisibility={id:string;visible:boolean};

export function temporaryLayerIds(layers:readonly LayerVisibility[],revealed:string|undefined,session:ReadonlySet<string>){
  return new Set(layers.filter(layer=>!layer.visible&&(layer.id===revealed||session.has(layer.id))).map(layer=>layer.id));
}

export function layerAfterTemporaryExit(layers:readonly LayerVisibility[],remainingSelection:string|undefined,lastVisible:string|undefined){
  return layers.find(layer=>layer.id===remainingSelection)?.id??
    layers.find(layer=>layer.visible&&layer.id===lastVisible)?.id??layers.find(layer=>layer.visible)?.id;
}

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

/** Ordinals are separate from names so they remain visible when names are clipped. */
export function describeLayerNameParts(layers:readonly {name:string}[]):{name:string;ordinal?:string}[]{
  const names=layers.map(layer=>layer.name.trim()||'未命名图层');
  const totals=new Map<string,number>();
  const seen=new Map<string,number>();
  names.forEach(name=>totals.set(name,(totals.get(name)??0)+1));
  return names.map(name=>{
    const number=(seen.get(name)??0)+1;
    seen.set(name,number);
    return (totals.get(name)??0)>1?{name,ordinal:`同名第 ${number} 个`}:{name};
  });
}

export function describeLayerNames(layers:readonly {name:string}[]):string[]{
  return describeLayerNameParts(layers).map(item=>item.ordinal?`${item.name} · ${item.ordinal}`:item.name);
}
