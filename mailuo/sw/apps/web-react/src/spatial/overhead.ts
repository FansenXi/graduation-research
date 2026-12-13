import type {SpatialNode,Vec3} from '../../../../packages/spatial-engine/src/index.js';
import {placeOnPlane,readingStop,READING_DISTANCE,type ReadingPlane,type ReadingViewport} from './pyramid.js';

// The authoring planes lie in XY. A nearly normal view with a slight tilt
// exposes their front edges and gives even two centred markers parallax.
const inclination=-.25;

/** A single world-space stack. Enlarge each lower rectangle faster than it
 * recedes from the eye. The axial travel is bounded on very long stacks.
 * All stops use the same positions, including during a partial wheel move. */
export function overheadLayout(nodes:readonly SpatialNode[],layers:readonly {id:string}[],view:ReadingViewport,fov:number){
  const groups=new Map(layers.map(layer=>[layer.id,[] as SpatialNode[]]));
  for(const n of nodes)if(n.kind==='record')groups.get(n.layerId)?.push(n);
  const bands=[...groups].filter(([,items])=>items.length);
  const positions=new Map<string,Vec3>();
  const planes:ReadingPlane[]=[];
  const focal=view.canvasHeight/(2*Math.tan(fov*Math.PI/360));
  for(const [index,[id,items]] of bands.entries()){
    const t=index/Math.max(1,bands.length-1);
    const depth=-Math.min(2.5*(bands.length-1),12)*t;
    const width=.52+.55*t;
    const height=.43+.51*t;
    const distance=READING_DISTANCE*Math.max(1,width/.965);
    const halfX=.5*view.width*width*READING_DISTANCE/focal;
    const halfY=.5*view.height*height*READING_DISTANCE/focal;
    const point=(u:number,v:number):Vec3=>[u*halfX,-v*halfY,depth];
    const corners:ReadingPlane['corners']=[point(-1,-1),point(1,-1),point(1,1),point(-1,1)];
    planes.push({id,count:items.length,corners,overhead:{depth,distance,pitch:inclination}});
    placeOnPlane(items,point,[readingStop(planes,id)],focal,positions,.84+.055*t,.80);
  }
  return {planes,positions};
}

/** A closed deck exposes one destination on its near rim. Keep the horizontal
 * address of the record. As the eye reaches its plane the preview converges
 * to the exact record, so no second marker or independent hitbox is needed. */
export function overheadLanding(position:Vec3,plane:ReadingPlane,focusDepth:number,spacing:number):Vec3{
  const delta=(focusDepth-plane.corners[0][2])/spacing;
  if(delta<=0)return position;
  // Keep the preview on the lip until travel is committed. It must not
  // sweep back over the current subject while the reader pauses the wheel.
  const t=Math.min(1,delta/.56);
  const rim=plane.corners[2][1]*.87;
  return [position[0],position[1]+(rim-position[1])*t*t*(3-2*t),position[2]];
}
