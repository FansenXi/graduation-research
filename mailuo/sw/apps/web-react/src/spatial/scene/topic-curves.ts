import {Color,type BufferAttribute,Vector3,type Camera} from 'three';
import type {RuntimeNodeFrame} from '../runtime.js';
import {visualTokens} from '../visual-tokens.js';
import {clearUploadedRanges,sameFloat32,updateRange} from './attribute-updates.js';
import {LineBuffers} from './line-buffers.js';

export interface TopicLink {parent:string;child:string}

// Highlight only the immediate family of the inspected display. If the
// same pair also has an authored relation, its arrow owns the path.
export function topicDirections(links:readonly TopicLink[],subject:string,hubs:ReadonlySet<string>,
  branches:ReadonlyMap<string,readonly {endpointRenderIds:readonly string[]}[]>){
  const peers=new Set<string>();
  for(const hub of hubs)for(const edge of branches.get(hub)??[]){
    const id=edge.endpointRenderIds[1];if(id)peers.add(id);
  }
  return new Set(links.filter(({parent,child})=>
    (parent===subject&&!peers.has(child))||(child===subject&&!peers.has(parent))));
}
type DirectionView={camera:Camera;width:number;height:number;directions:ReadonlySet<TopicLink>};

const steps=16,verticesPerCurve=steps*2;
// Both label passes must sample the same cubic as the rendered line. Keep
// the factors in double precision and round only the final world vertices.
const samples=Array.from({length:steps+1},(_,i)=>{
  const t=i/steps,s=t*t*(3-2*t);
  return {x:.75*t+.25*s,y:s,z:t};
});
type Point={x:number;y:number};
export function projectTopicCurve(a:RuntimeNodeFrame['position'],b:RuntimeNodeFrame['position'],
  camera:Camera,width:number,height:number,scratch:Vector3,visit:(from:Point,to:Point,step:number)=>void){
  let previous:Point|undefined;
  for(let step=0;step<=steps;step++){
    const k=samples[step]!;
    scratch.set(Math.fround(a[0]+(b[0]-a[0])*k.x),Math.fround(a[1]+(b[1]-a[1])*k.y),
      Math.fround(a[2]+(b[2]-a[2])*k.z)).project(camera);
    const current=Math.abs(scratch.z)<=1&&Number.isFinite(scratch.x)&&Number.isFinite(scratch.y)?
      {x:(scratch.x*.5+.5)*width,y:(.5-scratch.y*.5)*height}:undefined;
    if(current&&previous)visit(previous,current,step);
    previous=current;
  }
}
const ink=new Color(visualTokens.color.terrace.line);
const focus=new Color(visualTokens.color.reading.near);
// Rounding the endpoints to Float32 first can change intermediate vertices.
// Include the sign of zero and always rewrite NaNs.
const sameNumber=(a:number,b:number)=>a===b&&(b!==0||1/a===1/b);

function curve(positions:Float32Array,vertex:number,ax:number,ay:number,az:number,bx:number,by:number,bz:number){
  let x=ax,y=ay,z=az,p=vertex*3;
  for(let step=1;step<=steps;step++){
    positions[p++]=x;positions[p++]=y;positions[p++]=z;
    // Cubic Bézier with horizontal tangents at both markers.
    const k=samples[step]!;
    x=ax+(bx-ax)*k.x;y=ay+(by-ay)*k.y;z=az+(bz-az)*k.z;
    positions[p++]=x;positions[p++]=y;positions[p++]=z;
  }
}

function tint(colors:Float32Array,vertex:number,color:Color,opacity:number){
  for(let i=vertex*4,end=i+verticesPerCurve*4;i<end;i+=4){
    colors[i]=color.r;colors[i+1]=color.g;colors[i+2]=color.b;colors[i+3]=opacity;
  }
}

/** Track the inputs at each visible slot, including when links reorder or
 * disappear. The eight numbers per slot share the geometry's capacity limit. */
export class TopicCurves {
  private readonly buffer=new LineBuffers(4);
  readonly geometry=this.buffer.geometry;
  private position?:BufferAttribute;
  private source=new Float64Array(0);
  private count=0;
  private readonly marked:number[]=[];
  private readonly point=new Vector3();

  // Append a small chevron in the direction of the sampled curve. Reuse
  // its world vertices, so a drag, zoom or layer animation stays in sync.
  private marks(view:DirectionView,vertex:number){
    const {positions,colors}=this.buffer,{camera,width,height}=view;
    const v=this.point;
    let moved=false,tinted=false;
    for(const start of this.marked){
      // Use an interior sample, away from the children's markers and from
      // the common trunk shared by siblings. Skip links too short at this zoom.
      const tip=start+2*Math.round(steps*2/3)-1;
      v.fromArray(positions,3*tip).project(camera);
      const x=v.x,y=v.y,z=v.z;
      if(!(Math.abs(x)<1&&Math.abs(y)<1&&Math.abs(z)<=1))continue;
      v.fromArray(positions,3*(start+verticesPerCurve-1)).project(camera);
      // NDC spans two units. Reserve 24 CSS pixels at the child.
      if(Math.hypot((x-v.x)*width,(y-v.y)*height)<2*24)continue;
      v.fromArray(positions,3*(tip-1)).project(camera);
      const dx=(x-v.x)*width,dy=(y-v.y)*height,length=Math.hypot(dx,dy);
      if(!(length>1))continue;
      const ux=dx/length,uy=dy/length;
      for(let side=-1;side<=1;side+=2){
        // Project the 7 by 8 CSS pixel cue back to the curve's depth.
        v.set(x-2*(7*ux+side*4*uy)/width,y-2*(7*uy-side*4*ux)/height,z).unproject(camera);
        const p=3*vertex;
        if(!sameFloat32(positions[p]!,v.x)||!sameFloat32(positions[p+1]!,v.y)||!sameFloat32(positions[p+2]!,v.z)){
          v.toArray(positions,p);moved=true;
        }
        for(let j=0;j<3;j++){
          const dest=p+3+j,value=positions[tip*3+j]!;
          if(positions[dest]!==value){positions[dest]=value;moved=true;}
        }
        for(let j=0;j<8;j++){
          const dest=4*vertex+j,value=colors[start*4+(j%4)]!;
          if(colors[dest]!==value){colors[dest]=value;tinted=true;}
        }
        vertex+=2;
      }
    }
    return {vertex,moved,tinted};
  }

  update(links:readonly TopicLink[],frames:ReadonlyMap<string,RuntimeNodeFrame>,selected?:ReadonlySet<string>,view?:DirectionView){
    this.marked.length=0;
    this.buffer.reserve(links.length*verticesPerCurve+(view?.directions.size??0)*4);
    const position=this.geometry.getAttribute('position') as BufferAttribute|undefined;
    if(!position)return;
    const color=this.geometry.getAttribute('color') as BufferAttribute;
    if(this.position!==position){
      // LineBuffers replaces both attributes together on every resize.
      this.position=clearUploadedRanges(position);
      clearUploadedRanges(color);
      this.source=new Float64Array(position.count/verticesPerCurve*8);
      this.count=0;
    }
    const {positions,colors}=this.buffer,source=this.source;
    let slot=0,positionFirst=Infinity,positionLast=-1,colorFirst=Infinity,colorLast=-1;
    for(const link of links){
      const {parent,child}=link;
      const from=frames.get(parent),to=frames.get(child);
      if(!from||!to)continue;
      const active=selected?.has(parent)||selected?.has(child)||from.attention==='subject'||to.attention==='subject';
      const opacity=Math.min(from.opacity,to.opacity)*(active?1:.78);
      if(opacity<.02)continue;
      const [ax,ay,az]=from.position,[bx,by,bz]=to.position;
      const vertex=slot*verticesPerCurve,i=slot*8,old=slot<this.count;
      if(!old||!sameNumber(source[i]!,ax)||!sameNumber(source[i+1]!,ay)||!sameNumber(source[i+2]!,az)||
        !sameNumber(source[i+3]!,bx)||!sameNumber(source[i+4]!,by)||!sameNumber(source[i+5]!,bz)){
        source[i]=ax;source[i+1]=ay;source[i+2]=az;source[i+3]=bx;source[i+4]=by;source[i+5]=bz;
        curve(positions,vertex,ax,ay,az,bx,by,bz);
        if(positionLast<0)positionFirst=vertex;
        positionLast=vertex+verticesPerCurve-1;
      }
      if(!old||!sameNumber(source[i+6]!,opacity)||source[i+7]!==Number(active)){
        source[i+6]=opacity;source[i+7]=Number(active);
        tint(colors,vertex,active?focus:ink,opacity);
        if(colorLast<0)colorFirst=vertex;
        colorLast=vertex+verticesPerCurve-1;
      }
      if(active&&view?.directions.has(link))this.marked.push(vertex);
      slot++;
    }
    this.count=slot;
    let end=slot*verticesPerCurve;
    if(view&&this.marked.length&&view.width>0&&view.height>0){
      const marks=this.marks(view,end);
      if(marks.moved){positionFirst=Math.min(positionFirst,end);positionLast=marks.vertex-1;}
      if(marks.tinted){colorFirst=Math.min(colorFirst,end);colorLast=marks.vertex-1;}
      end=marks.vertex;
    }
    this.geometry.setDrawRange(0,end);
    updateRange(position,positionFirst,positionLast);
    updateRange(color,colorFirst,colorLast);
  }
}
