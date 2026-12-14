import type {AuthoredDisplayConfig} from '../../core-model/src/index.js';
import type {AuthoredDisplayLayout,Position} from '../../layout-engine/src/index.js';
import type {Vec3} from './types.js';

/** Stable per-layer world transform derived from the committed author view. */
export interface AuthoredLayerTransform {
  /** World-units-per-layout-unit scale for this layer's local XY plane. */
  scale:number;
  /** World XY offset; the layer's local origin maps to (originX, originY). */
  originX:number;
  originY:number;
  /** World Z of this layer's plane. Layer 0 sits at 0; deeper layers descend. */
  depth:number;
  /** World-space diagonal of this layer's content extent (0 for an empty layer). */
  worldExtent:number;
}

/** A persisted per-layer scale/origin, as stored on the layer under `mailuoLayerSpace`. */
export interface AuthoredLayerSpace {
  scale:number;
  originX:number;
  originY:number;
}

export interface AuthoredLayerPlan {
  /** One transform per author layer, keyed by layer id, in author order. */
  transforms:ReadonlyMap<string,AuthoredLayerTransform>;
  /** Mean world position of all authored record nodes ((0,0,0) when empty). */
  center:Vec3;
}

/**
 * Fixed world-unit spacing between auto-derived layer depths. An un-configured view (no explicit
 * per-layer depth) still gets a deterministic, stable spacing that never depends on node positions.
 * The value matches the authored V3 layer-depth default spacing.
 */
export const AUTHORED_SCALE_GAP=5.5;

/** Dense layers shrink at most to this fraction of unitScale; sparse layers grow at most to MAX_FACTOR. */
const MIN_SCALE_FACTOR=0.25,MAX_SCALE_FACTOR=2;
/** A layer whose diagonal is below this fraction of the reference gets no extra amplification. */
const FLOOR_FRACTION=0.5;

interface LayerBbox {cx:number;cy:number;diag:number;}

function bboxOf(points:readonly Position[]):LayerBbox|null{
  if(!points.length)return null;
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(const point of points){
    if(point.x<minX)minX=point.x;if(point.x>maxX)maxX=point.x;
    if(point.y<minY)minY=point.y;if(point.y>maxY)maxY=point.y;
  }
  const width=maxX-minX,height=maxY-minY;
  return {cx:(minX+maxX)/2,cy:(minY+maxY)/2,diag:Math.sqrt(width*width+height*height)};
}

function clamp(value:number,min:number,max:number){return value<min?min:value>max?max:value;}
function median(values:number[]):number|null{
  if(!values.length)return null;
  const sorted=[...values].sort((a,b)=>a-b);
  const mid=sorted.length>>1;
  return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
}

/**
 * Derive the per-layer world transform from the complete author view (including hidden layers) and
 * the single shared ELK layout.
 *
 * Scale and origin are *stable*: they come from the persisted layer space (`spaceOf`) when present,
 * otherwise from an adaptive, deterministic normalization of the layer's content extent. Because the
 * adaptive values are a pure function of the committed node positions (not selection, the wheel or
 * the window), a fresh read of an un-configured view always reproduces the same mapping; once the
 * space is persisted (on the first layout edit) it never changes again, so editing one display can
 * never rescale or recentre its layer's other displays. Only `worldExtent` reflects the live node
 * positions, and it exists solely for camera *suggestions* (the reading band / fit bounds).
 *
 * Forward map for a layer with transform t and local point p (layout units):
 *   world = [ t.originX + p.x*t.scale,  t.originY - p.y*t.scale,  t.depth ]
 */
export function deriveAuthoredLayerPlan(config:AuthoredDisplayConfig,layout:Pick<AuthoredDisplayLayout,'nodePositions'>,unitScale:number,
  depthOf?:(layerId:string)=>number|undefined,spaceOf?:(layerId:string)=>AuthoredLayerSpace|undefined):AuthoredLayerPlan{
  if(!Number.isFinite(unitScale)||unitScale<=0)throw Error('unitScale must be positive');
  const pointsByLayer=new Map<string,Position[]>();
  const boxes=new Map<string,LayerBbox|null>();
  for(const layer of config.layers){pointsByLayer.set(layer.id,[]);boxes.set(layer.id,null);}
  for(const display of config.nodeDisplays){
    const point=layout.nodePositions.get(display.id);
    if(!point)continue;
    pointsByLayer.get(display.layerId)?.push({x:point.x,y:point.y});
  }
  for(const layer of config.layers)boxes.set(layer.id,bboxOf(pointsByLayer.get(layer.id)??[]));
  const nonEmpty=[...boxes.values()].filter((box):box is LayerBbox=>!!box&&box.diag>0);
  const referenceDiag=median(nonEmpty.map(box=>box.diag))??1;
  const transforms=new Map<string,AuthoredLayerTransform>();
  config.layers.forEach((layer,index)=>{
    const depth=depthOf?.(layer.id)??(index===0?0:-index*AUTHORED_SCALE_GAP);
    const box=boxes.get(layer.id)??null;
    const persisted=spaceOf?.(layer.id);
    let scale:number,originX:number,originY:number;
    if(persisted){
      scale=persisted.scale;originX=persisted.originX;originY=persisted.originY;
    }else if(box&&box.diag>0){
      const raw=referenceDiag/Math.max(box.diag,referenceDiag*FLOOR_FRACTION);
      scale=unitScale*clamp(raw,MIN_SCALE_FACTOR,MAX_SCALE_FACTOR);
      originX=box.cx*(unitScale-scale);
      originY=box.cy*(scale-unitScale);
    }else{
      scale=unitScale;originX=0;originY=0;
    }
    transforms.set(layer.id,{scale,originX,originY,depth,worldExtent:(box?.diag??0)*scale});
  });

  // Cross-layer anchors: the same record shown in two layers, or an authored transition between two
  // displays, should land on the same world XY. Only auto-derived layers may shift; a persisted layer
  // space is the user's committed placement and stays exact. Views without any declared transition
  // opt out entirely: their per-layer normalization must stay a pure function of the layer's own
  // content, so opening an unlinked view never moves a committed node. Once a view declares
  // cross-layer reading routes, shared records refine the alignment of those routes.
  const crossLayerRoutes=config.transitions??[];
  const persistedLayers=new Set(config.layers.filter(layer=>!!spaceOf?.(layer.id)).map(layer=>layer.id));
  const displayById=new Map(config.nodeDisplays.map(display=>[display.id,display]));
  interface LayerAnchor {a:string;ax:number;ay:number;b:string;bx:number;by:number;weight:number;}
  const anchors:LayerAnchor[]=[];
  const anchorPoint=(displayId:string)=>{
    const display=displayById.get(displayId),position=display?layout.nodePositions.get(display.id):undefined;
    return display&&position?{layer:display.layerId,x:position.x,y:position.y}:undefined;
  };
  const addAnchor=(firstId:string,secondId:string,weight:number)=>{
    const first=anchorPoint(firstId),second=anchorPoint(secondId);
    if(!first||!second||first.layer===second.layer)return;
    if(!transforms.has(first.layer)||!transforms.has(second.layer))return;
    anchors.push({a:first.layer,ax:first.x,ay:first.y,b:second.layer,bx:second.x,by:second.y,weight});
  };
  if(crossLayerRoutes.length){
    const displaysByEntity=new Map<string,string[]>();
    for(const display of config.nodeDisplays){
      const list=displaysByEntity.get(display.entityId);
      if(list)list.push(display.id);else displaysByEntity.set(display.entityId,[display.id]);
    }
    for(const ids of displaysByEntity.values()){
      for(let index=1;index<ids.length;index++)addAnchor(ids[index-1]!,ids[index]!,1);
    }
    for(const route of crossLayerRoutes)addAnchor(route.upperNodeDisplayId,route.lowerNodeDisplayId,1.5);
  }
  if(anchors.length){
    const involved=new Set<string>();
    for(const anchor of anchors){involved.add(anchor.a);involved.add(anchor.b);}
    const anchorLayer=config.layers.find(layer=>persistedLayers.has(layer.id)&&involved.has(layer.id))?.id
      ??config.layers.find(layer=>involved.has(layer.id))?.id;
    const offsets=new Map<string,{x:number;y:number}>([...transforms.keys()].map(id=>[id,{x:0,y:0}]));
    const movable=(layerId:string)=>!persistedLayers.has(layerId);
    const limit=Math.max(1,referenceDiag*unitScale*4);
    for(let iteration=0;iteration<80;iteration++){
      let largest=0;
      for(const anchor of anchors){
        const first=transforms.get(anchor.a)!,second=transforms.get(anchor.b)!;
        const offsetA=offsets.get(anchor.a)!,offsetB=offsets.get(anchor.b)!;
        const firstX=first.originX+offsetA.x+anchor.ax*first.scale;
        const firstY=first.originY+offsetA.y-anchor.ay*first.scale;
        const secondX=second.originX+offsetB.x+anchor.bx*second.scale;
        const secondY=second.originY+offsetB.y-anchor.by*second.scale;
        const deltaX=(firstX-secondX)*anchor.weight,deltaY=(firstY-secondY)*anchor.weight;
        const movableA=movable(anchor.a)&&anchor.a!==anchorLayer,movableB=movable(anchor.b)&&anchor.b!==anchorLayer;
        if(!movableA&&!movableB)continue;
        const shareA=movableA?(movableB?.5:1):0,shareB=movableB?(movableA?.5:1):0;
        offsetA.x-=deltaX*shareA;offsetA.y-=deltaY*shareA;
        offsetB.x+=deltaX*shareB;offsetB.y+=deltaY*shareB;
        largest=Math.max(largest,Math.abs(deltaX),Math.abs(deltaY));
      }
      for(const offset of offsets.values()){
        offset.x=clamp(offset.x,-limit,limit);offset.y=clamp(offset.y,-limit,limit);
      }
      if(largest<1e-7)break;
    }
    for(const [layerId,offset] of offsets){
      if(!offset.x&&!offset.y)continue;
      const transform=transforms.get(layerId)!;
      transforms.set(layerId,{...transform,originX:transform.originX+offset.x,originY:transform.originY+offset.y});
    }
  }
  let sumX=0,sumY=0,sumZ=0,count=0;
  for(const layer of config.layers){
    const transform=transforms.get(layer.id)!;
    for(const point of pointsByLayer.get(layer.id)??[]){
      sumX+=transform.originX+point.x*transform.scale;
      sumY+=transform.originY-point.y*transform.scale;sumZ+=transform.depth;count++;
    }
  }
  const center:Vec3=count?[sumX/count,sumY/count,sumZ/count]:[0,0,0];
  return {transforms,center};
}

const IDENTITY:AuthoredLayerTransform={scale:1,originX:0,originY:0,depth:0,worldExtent:0};

/** Forward map for one layer; falls back to identity for unknown layers. */
export function authoredWorldPoint(plan:AuthoredLayerPlan,layerId:string,point:Position):Vec3{
  const t=plan.transforms.get(layerId)??IDENTITY;
  return [t.originX+point.x*t.scale,t.originY-point.y*t.scale,t.depth];
}

/** Inverse map for one layer (world → layout units); falls back to identity for unknown layers. */
export function authoredLocalPoint(plan:AuthoredLayerPlan,layerId:string,world:Vec3):Position{
  const t=plan.transforms.get(layerId)??IDENTITY;
  return {x:(world[0]-t.originX)/t.scale,y:(t.originY-world[1])/t.scale};
}
