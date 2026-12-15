import {Vector3,type Camera} from 'three';
import type {SpatialNode,Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {RuntimeNodeFrame} from '../runtime.js';
import {visualTokens} from '../visual-tokens.js';
import type {ReadingLinkSegment,RingRole} from './reading-links.js';

export const PYRAMID_LINK_STEPS=16;
const MAX_BEND=80;
const BEND_STEP=2;
const CLEARANCE_PX=3;
const profile=Array.from({length:PYRAMID_LINK_STEPS+1},(_,i)=>{
  const t=i/PYRAMID_LINK_STEPS;
  return 4*t*(1-t);
});
type Body={x:number;y:number;z:number;radius:number};
type Viewport={width:number;height:number};

/** Measure clearance in CSS pixels along the *drawn* polyline. In chord
 * coordinates the horizontal axis runs from source to target, so a marker
 * can only collide with a short contiguous range of segments. */
function bendFor(a:Body,b:Body,bodies:Iterable<Body>,view:Viewport,last?:number){
  const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);
  if(length<10)return;
  const cos=dx/length,sin=dy/length,step=length/PYRAMID_LINK_STEPS;
  const limit=Math.min(MAX_BEND,length*.5);
  const obstacles=[];
  for(const p of bodies){
    if(p===a||p===b)continue;
    const x=(p.x-a.x)*cos+(p.y-a.y)*sin;
    const y=(p.y-a.y)*cos-(p.x-a.x)*sin;
    if(x<-p.radius||x>length+p.radius||Math.abs(y)>limit+p.radius)continue;
    const start=Math.max(0,Math.floor((x-p.radius)/step));
    const end=Math.min(PYRAMID_LINK_STEPS,Math.ceil((x+p.radius)/step));
    obstacles.push({x,y,start,end,radius:p.radius});
  }
  if(!obstacles.length)return;
  let best=0,score=Infinity;
  // Keep the same preferred side for an upward and a downward traversal.
  const side=dy>0||dy===0&&dx>0?1:-1;
  for(let n=0;n<=2*Math.floor(limit/BEND_STEP);n++){
    const offset=side*(n%2?-1:1)*Math.ceil(n/2)*BEND_STEP;
    let cost=Math.abs(offset)*.018;
    if(cost>=score)break;
    // A small perspective change can make the opposite side cheaper by a
    // fraction of a pixel. Retain the current corridor if it is still clear.
    // This bias can use the clearance margin but never outweigh an entire
    // marker crossing. A straight corridor (last=0) also has continuity.
    if(last!==undefined)cost+=Math.min(CLEARANCE_PX**2,.25*Math.abs(offset-last));
    const cx=(a.x+b.x)*.5-sin*offset,cy=(a.y+b.y)*.5+cos*offset;
    if(offset&&(cx<5||cx>view.width-5||cy<5||cy>view.height-5))continue;
    for(const p of obstacles){
      if(Math.abs(p.y)>Math.abs(offset)+p.radius)continue;
      let nearest=p.radius*p.radius;
      for(let i=p.start;i<p.end;i++){
        const x=p.x-i*step,y=p.y-profile[i]*offset,rise=(profile[i+1]-profile[i])*offset;
        const t=Math.min(1,Math.max(0,(x*step+y*rise)/(step*step+rise*rise)));
        nearest=Math.min(nearest,(x-t*step)**2+(y-t*rise)**2);
      }
      cost+=(p.radius-Math.sqrt(nearest))**2;
      if(cost>=score)break;
    }
    if(cost<score){score=cost;best=offset;}
  }
  return best?{x:-sin*best,y:cos*best,offset:best}:undefined;
}

/** Compute internal vertices only. The source and target are always the live
 * frames. Interpolating NDC depth before unprojection keeps the curved line
 * between the actual planes even for a tilted, offset perspective camera. */
export function pyramidLinkPaths(links:readonly ReadingLinkSegment[],nodes:readonly Pick<SpatialNode,'kind'|'renderId'>[],
  frames:ReadonlyMap<string,RuntimeNodeFrame>,camera:Camera,view:Viewport,rings?:ReadonlyMap<string,RingRole>,
  lastBends?:Map<string,number>):Map<ReadingLinkSegment,Vec3[]>{
  // A shortcut from the subject and a step in the trail can end at the
  // same display. Their chords and bend histories are independent.
  const paths=new Map<ReadingLinkSegment,Vec3[]>();
  if(!links.length||view.width<=0||view.height<=0)return paths;
  const bodies=new Map<string,Body>(),point=new Vector3();
  for(const node of nodes){
    if(node.kind!=='record')continue;
    const frame=frames.get(node.renderId);
    if(!frame?.visible)continue;
    point.set(...frame.position).project(camera);
    if(!(point.z>=-1&&point.z<=1))continue;
    const ring=rings?.get(node.renderId);
    const radius=(ring==='subject'?visualTokens.size.subjectRingPx:ring?visualTokens.size.previousRingPx:visualTokens.size.nodeBasePx)+CLEARANCE_PX;
    bodies.set(node.renderId,{x:(1+point.x)*.5*view.width,y:(1-point.y)*.5*view.height,z:point.z,radius});
  }
  for(const link of links){
    const a=bodies.get(link.fromRenderId),b=bodies.get(link.toRenderId);
    if(!a||!b)continue;
    const key=JSON.stringify([link.fromRenderId,link.toRenderId]);
    const bend=bendFor(a,b,bodies.values(),view,lastBends?.get(key));
    lastBends?.set(key,bend?.offset??0);
    if(!bend)continue;
    const via:Vec3[]=[];
    for(let i=1;i<PYRAMID_LINK_STEPS;i++){
      const t=i/PYRAMID_LINK_STEPS;
      const x=a.x+(b.x-a.x)*t+profile[i]*bend.x,y=a.y+(b.y-a.y)*t+profile[i]*bend.y;
      point.set(2*x/view.width-1,1-2*y/view.height,a.z+(b.z-a.z)*t).unproject(camera);
      via.push([point.x,point.y,point.z]);
    }
    paths.set(link,via);
  }
  return paths;
}
