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

type HistoryLayer=LayerVisibility&{name:string};
const knownLayers=(layers:unknown):layers is HistoryLayer[]=>Array.isArray(layers)&&layers.every(l=>
  l&&typeof l.id==='string'&&typeof l.name==='string'&&typeof l.visible==='boolean');

/** Only describe a single, unambiguous visibility toggle in the committed
 * view. Temporary reveals and camera changes never enter this comparison. */
export function layerHistoryNotice(direction:'undo'|'redo',before:unknown,after:unknown):string{
  const verb=direction==='undo'?'已撤销':'已重做';
  if(before===after||!knownLayers(before)||!knownLayers(after)||before.length!==after.length)return verb;
  let changed=-1;
  for(const [i,layer] of after.entries()){
    const old=before[i];
    if(old.id!==layer.id||old.name!==layer.name)return verb;
    if(old.visible===layer.visible)continue;
    if(changed!==-1)return verb;
    changed=i;
  }
  if(changed===-1)return verb;
  const shown=(direction==='undo'?before:after)[changed].visible;
  return verb+(shown?'显示':'隐藏')+'「'+describeLayerNames(after)[changed]+'」';
}
