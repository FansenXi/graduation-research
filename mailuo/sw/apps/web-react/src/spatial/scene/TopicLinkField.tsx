import {useEffect,useMemo} from 'react';
import {useFrame} from '@react-three/fiber';
import {Color} from 'three';
import {LineBuffers} from './line-buffers.js';
import type {SpatialRuntime} from '../runtime.js';
import {visualTokens} from '../visual-tokens.js';

export interface TopicLink {parent:string;child:string}

const steps=16;
const ink=new Color(visualTokens.color.terrace.line);
const focus=new Color(visualTokens.color.reading.near);

/** A single live buffer for all parent curves, outside the relation picking
 * and caption registries. Endpoints follow camera layers and drag previews. */
export function TopicLinkField({links,runtime,selected}:{links:readonly TopicLink[];runtime:SpatialRuntime;selected?:ReadonlySet<string>}){
  const buffer=useMemo(()=>new LineBuffers(4),[]);
  useEffect(()=>()=>buffer.geometry.dispose(),[buffer]);
  useFrame(()=>{
    buffer.reserve(links.length*steps*2);
    const {positions,colors}=buffer;
    let vertex=0;
    function write(x:number,y:number,z:number,color:Color,opacity:number){
      positions[vertex*3]=x;positions[vertex*3+1]=y;positions[vertex*3+2]=z;
      colors[vertex*4]=color.r;colors[vertex*4+1]=color.g;colors[vertex*4+2]=color.b;colors[vertex*4+3]=opacity;
      vertex++;
    }
    for(const {parent,child} of links){
      const from=runtime.frames.get(parent),to=runtime.frames.get(child);
      if(!from||!to)continue;
      const active=selected?.has(parent)||selected?.has(child)||from.attention==='subject'||to.attention==='subject';
      const opacity=Math.min(from.opacity,to.opacity)*(active?1:.78);
      if(opacity<.02)continue;
      const color=active?focus:ink;
      const [ax,ay,az]=from.position,[bx,by,bz]=to.position;
      let x=ax,y=ay,z=az;
      for(let step=1;step<=steps;step++){
        write(x,y,z,color,opacity);
        // Cubic Bézier with horizontal tangents at both markers.
        const t=step/steps,s=t*t*(3-2*t);
        x=ax+(bx-ax)*(.75*t+.25*s);
        y=ay+(by-ay)*s;z=az+(bz-az)*t;
        write(x,y,z,color,opacity);
      }
    }
    buffer.publish(vertex);
  },-949);
  return <lineSegments name="topic-links" geometry={buffer.geometry} frustumCulled={false} renderOrder={-1}>
    <lineBasicMaterial vertexColors transparent depthWrite={false}/>
  </lineSegments>;
}
