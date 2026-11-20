import {Raycaster,Vector2,Vector3} from 'three';
import type {PerspectiveCamera} from 'three';

type Point={x:number;y:number};
type Rect={left:number;top:number;width:number;height:number};
export interface Canvas2DLayerProjection {
  /** Camera translation is in canvas CSS pixels; offset is in layout units. */
  client:Point;rect:Rect;camera:{x:number;y:number;scale:number};layer:{depth:number;offset:Point};
}
export interface Canvas3DLayerProjection {
  /** The camera matrices must be up to date; origin and depth are world coordinates. */
  client:Point;rect:Rect;camera:PerspectiveCamera;layer:{depth:number;origin:Point;unitScale:number};
}
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
const validPoint=(point:Point|undefined)=>!!point&&finite(point.x)&&finite(point.y);
function inRect(point:Point,rect:Rect):boolean{
  return validPoint(point)&&!!rect&&finite(rect.left)&&finite(rect.top)&&finite(rect.width)&&finite(rect.height)&&
    rect.width>0&&rect.height>0&&finite(rect.left+rect.width)&&finite(rect.top+rect.height)&&
    point.x>=rect.left&&point.x<=rect.left+rect.width&&point.y>=rect.top&&point.y<=rect.top+rect.height;
}

/** Invert the 2D camera and the explicit layer offset; all screen inputs are CSS pixels. */
export function screenToLayer2D(input:Canvas2DLayerProjection):Point|null{
  const {client,rect,camera,layer}=input;
  if(!inRect(client,rect)||!camera||!finite(camera.x)||!finite(camera.y)||!finite(camera.scale)||camera.scale<=0||
    !layer||!finite(layer.depth)||!validPoint(layer.offset))return null;
  const x=(client.x-rect.left-camera.x)/camera.scale-layer.offset.x;
  const y=(client.y-rect.top-camera.y)/camera.scale-layer.offset.y;
  return finite(x)&&finite(y)?{x,y}:null;
}

/** Intersect a perspective ray with the caller's world-Z plane, then convert world XY to layer coordinates. */
export function screenToLayer3D(input:Canvas3DLayerProjection):Point|null{
  const {client,rect,camera,layer}=input;
  if(!inRect(client,rect)||!camera?.isPerspectiveCamera||!finite(camera.near)||!finite(camera.far)||camera.near<=0||camera.far<=camera.near||
    !finite(camera.fov)||camera.fov<=0||camera.fov>=180||!finite(camera.aspect)||camera.aspect<=0||!finite(camera.zoom)||camera.zoom<=0||
    !camera.matrixWorld.elements.every(finite)||!camera.matrixWorldInverse.elements.every(finite)||!camera.projectionMatrix.elements.every(finite)||
    !camera.projectionMatrixInverse.elements.every(finite)||
    !layer||!finite(layer.depth)||!validPoint(layer.origin)||!finite(layer.unitScale)||layer.unitScale<=0)return null;
  const ndc=new Vector2(2*(client.x-rect.left)/rect.width-1,1-2*(client.y-rect.top)/rect.height);
  const raycaster=new Raycaster();
  raycaster.setFromCamera(ndc,camera);
  const {origin,direction}=raycaster.ray;
  if(![origin.x,origin.y,origin.z,direction.x,direction.y,direction.z].every(finite)||Math.abs(direction.z)<1e-12)return null;
  const distance=(layer.depth-origin.z)/direction.z;
  if(!finite(distance)||distance<=0)return null;
  const world=new Vector3(origin.x+distance*direction.x,origin.y+distance*direction.y,layer.depth);
  const projected=world.clone().project(camera);
  if(!finite(projected.z)||projected.z < -1-1e-9||projected.z > 1+1e-9)return null;
  const x=(world.x-layer.origin.x)/layer.unitScale,y=(layer.origin.y-world.y)/layer.unitScale;
  return finite(x)&&finite(y)?{x,y}:null;
}
