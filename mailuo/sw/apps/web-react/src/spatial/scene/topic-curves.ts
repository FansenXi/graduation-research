import {Color,type BufferAttribute,type Vector3,type Camera} from 'three';
import type {RuntimeNodeFrame} from '../runtime.js';
import {visualTokens} from '../visual-tokens.js';
import {clearUploadedRanges,updateRange} from './attribute-updates.js';
import {LineBuffers} from './line-buffers.js';

export interface TopicLink {parent:string;child:string}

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

  update(links:readonly TopicLink[],frames:ReadonlyMap<string,RuntimeNodeFrame>,selected?:ReadonlySet<string>){
    this.buffer.reserve(links.length*verticesPerCurve);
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
    for(const {parent,child} of links){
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
      slot++;
    }
    this.count=slot;
    this.geometry.setDrawRange(0,slot*verticesPerCurve);
    updateRange(position,positionFirst,positionLast);
    updateRange(color,colorFirst,colorLast);
  }
}
