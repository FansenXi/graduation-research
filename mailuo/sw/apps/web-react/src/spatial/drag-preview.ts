import type {Vec3,SpatialProjection} from '../../../../packages/spatial-engine/src/index.js';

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

// Convert just the dragged instances to world coordinates. The GPU, edge
// paths, labels, picking and diagnostics all read the same frame positions.
// Keep the saved layout and camera bounds fixed until the service publishes.
export function dragProjector(projection:SpatialProjection,scope:string|undefined,unitScale:number){
  const layers=new Map(projection.layers.map(layer=>[layer.id,layer]));
  const nodes=new Map(projection.nodes.map(node=>[node.renderId,node]));
  return (preview:Preview|undefined)=>{
    if(!preview||preview.scope!==scope)return;
    const positions=new Map<string,Vec3>();
    for(const [id,point] of preview.positions){
      const node=nodes.get(id);
      if(!node)continue;
      const layer=layers.get(node.layerId),scale=layer?.localScale??unitScale;
      positions.set(id,[(layer?.origin?.x??0)+point.x*scale,(layer?.origin?.y??0)-point.y*scale,node.position[2]]);
    }
    return positions.size?positions:undefined;
  };
}
