import type {SpatialNode,Vec3} from '../../../../packages/spatial-engine/src/index.js';

export const READING_DISTANCE=14;
export const READING_PITCH=-.4;
export interface ReadingViewport {
  /** Full height determines the vertical field of view. Width and height exclude covered UI. */
  canvasHeight:number;
  width:number;
  height:number;
}

export interface ReadingPlane {
  id:string;
  count:number;
  /** Back left, back right, front right, front left. */
  corners:[Vec3,Vec3,Vec3,Vec3];
}

// Reading coordinates in the reference camera's orthonormal basis. The near
// edge really is closer to the camera, so orbit, dolly and picking all use
// the same points, including when the camera is between two stops.
function world(x:number,up:number,towardEye:number):Vec3{
  const c=Math.cos(READING_PITCH),s=Math.sin(READING_PITCH);
  return [x,up*c+towardEye*s,-up*s+towardEye*c];
}

/** Move the eye down the stack without moving any plane or record. Layer
 * identity alone determines the stop, including when comparing neighbours. */
export function readingStop(planes:readonly ReadingPlane[],layerId?:string){
  const index=planes.findIndex(plane=>plane.id===layerId);
  const progress=Math.max(0,index)/Math.max(1,planes.length-1);
  return {target:world(0,-.32*progress,0),yaw:0,pitch:READING_PITCH-.12*progress,
    distance:READING_DISTANCE*(1-.039*progress),fitDistance:READING_DISTANCE,extraZoom:1};
}

/** A disposable view of the complete set of authored displays. Neither the
 * selection nor navigation edges are inputs. Empty levels consume no space
 * here but retain their position in the author's navigation order. */
export function pyramidLayout(nodes:readonly SpatialNode[],layers:readonly {id:string}[],
  view:ReadingViewport,fov:number){
  const groups=new Map(layers.map(layer=>[layer.id,[] as SpatialNode[]]));
  for(const n of nodes)if(n.kind==='record')groups.get(n.layerId)?.push(n);
  const bands=[...groups].filter(([,items])=>items.length);
  const positions=new Map<string,Vec3>();
  const planes:ReadingPlane[]=[];
  const {canvasHeight,width,height}=view;
  const focal=canvasHeight/(2*Math.tan(fov*Math.PI/360));
  // The toolbar sits over the top of the canvas. The camera offset already
  // reserves a footer; use part of that spare space for the widest plane.
  const top=Math.min(54,height*.15);
  const bottom=height+Math.min(32,(canvasHeight-height)*.38);
  const step=(bottom-top)/Math.max(1,bands.length);
  const frontWidths=bands.map((_,i)=>bands.length===1?.85:.45+.45*i/(bands.length-1));
  const weight=frontWidths.reduce((sum,w)=>sum+w,0);
  let y=top;
  for(const [i,[id,items]] of bands.entries()){
    const progress=bands.length===1?1:i/(bands.length-1);
    const slot=(bottom-top)*frontWidths[i]/weight;
    const middle=y+slot*.47;
    y+=slot;
    const distance=READING_DISTANCE*(1.14-.225*progress);
    const fall=Math.min(slot*.405,(slot-.16*step)*.5);
    const relief=Math.min(.155-.061*progress,fall/focal*4);
    const halfWidth=width*.5*frontWidths[i]*(1-relief);
    // The linear plane transform is solved for the projected front edge.
    // Dividing by camera depth afterwards gives a true perspective taper.
    const point=(u:number,v:number):Vec3=>{
      const z=distance*(1-relief*v);
      return world(halfWidth*u*distance/focal,((height/2-middle)*z-fall*(1-relief)*distance*v)/focal,
        READING_DISTANCE-z);
    };
    planes.push({id,count:items.length,corners:[point(-1,-1),point(1,-1),point(1,1),point(-1,1)]});
    let left=Infinity,right=-Infinity,low=Infinity,high=-Infinity;
    for(const {position:[x,y]} of items){
      left=Math.min(left,x);right=Math.max(right,x);low=Math.min(low,y);high=Math.max(high,y);
    }
    for(const n of items){
      const [x,y]=n.position;
      const u=right===left?0:2*(x-left)/(right-left)-1;
      const v=low===high?0:2*(high-y)/(high-low)-1;
      positions.set(n.renderId,point(u*(.82+.09*progress),v*.8));
    }
  }
  return {positions,planes};
}
