import {boundsOf,type Vec3} from '../../../../packages/spatial-engine/src/index.js';
import {indexNodePositions} from './spatial-adapter.js';
import type {SpatialAdapterResult} from './contracts.js';

type Position={x:number;y:number};
type Preview={scope:string;positions:ReadonlyMap<string,Position>};

// Pointer updates are transient geometry. Only the spatial workspace subscribes.
// Never let a drag from a different session/view attach to matching render IDs.
export function createDragPreview(){
  let current:Preview|undefined;
  const listeners=new Set<()=>void>();
  return {
    subscribe(listener:()=>void){listeners.add(listener);return ()=>{listeners.delete(listener);};},
    read:()=>current,
    update(next:Preview|undefined){
      if(current===next)return;
      current=next;
      for(const listener of listeners)listener();
    },
  };
}
export type DragPreview=ReturnType<typeof createDragPreview>;

// Preserve the base adapter's semantics, labels and styling while dragging.
// Match the adapter's first-display rule for entity lookups. Two instances
// of the same record can occupy different authored layers.
export function projectDrag(base:SpatialAdapterResult|null,preview:Preview|undefined,scope:string|undefined,unitScale:number){
  if(!base?.authoredLayers||!preview||preview.scope!==scope)return base;
  const {projection}=base;
  const byLayer=new Map(projection.layers.map(layer=>[layer.id,layer]));
  let changed=false;
  const nodes=projection.nodes.map(node=>{
    const point=preview.positions.get(node.renderId);
    if(!point)return node;
    const layer=byLayer.get(node.layerId),scale=layer?.localScale??unitScale;
    const position:Vec3=[(layer?.origin?.x??0)+point.x*scale,(layer?.origin?.y??0)-point.y*scale,node.position[2]];
    changed=true;
    return {...node,position,anchorPosition:[...position] as Vec3};
  });
  if(!changed)return base;
  const {nodePositions,macroPositions}=indexNodePositions(nodes,true);
  return {...base,projection:{...projection,nodes},nodePositions,macroPositions,macroBounds:boundsOf(nodes)};
}
