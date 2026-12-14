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
  // Most projections never see a drag. Index only when the first matching
  // preview arrives, then reuse the indexes for the rest of this projection.
  let layers:Map<string,SpatialProjection['layers'][number]>|undefined;
  let nodes:Map<string,SpatialProjection['nodes'][number]>|undefined;
  return (preview:Preview|undefined)=>{
    if(!preview||preview.scope!==scope||!preview.positions.size)return;
    layers??=new Map(projection.layers.map(layer=>[layer.id,layer]));
    nodes??=new Map(projection.nodes.map(node=>[node.renderId,node]));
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

// The React DOM and R3F roots commit independently. If the DOM has already
// retired a preview, the old scene still needs the last painted offsets until
// the frame that actually consumes the replacement projection.
export class DragFrames {
  private scope?:string;
  private target?:SpatialProjection;
  private latest?:ReadonlyMap<string,Vec3>;
  private painted?:ReadonlyMap<string,Vec3>;
  stage(scope:string|undefined,target:SpatialProjection,latest?:ReadonlyMap<string,Vec3>){
    // Installing an idle projection already schedules a draw in GraphScene.
    // A preview or its removal, including a scope switch, can need a draw
    // without a new projection.
    const redraw=!!(latest||this.latest||this.painted);
    if(this.scope!==scope)this.reset();
    this.scope=scope;
    this.target=target;
    this.latest=latest;
    return redraw;
  }
  forFrame(projection:SpatialProjection){
    if(this.latest||projection===this.target)this.painted=this.latest;
    return this.painted;
  }
  reset(){
    this.scope=undefined;
    this.target=undefined;
    this.latest=undefined;
    this.painted=undefined;
  }
}
