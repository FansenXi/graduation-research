import {useEffect,useMemo} from 'react';
import {useFrame} from '@react-three/fiber';
import {BufferAttribute,BufferGeometry,Color,DynamicDrawUsage} from 'three';
import type {SpatialRuntime} from '../runtime.js';
import {visualTokens} from '../visual-tokens.js';

export interface TopicLink {parent:string;child:string}

const steps=16;
const ink=new Color(visualTokens.color.terrace.line);
const focus=new Color(visualTokens.color.reading.near);

/** A single live buffer for all parent curves, outside the relation picking
 * and caption registries. Endpoints follow camera layers and drag previews. */
export function TopicLinkField({links,runtime,selected}:{links:readonly TopicLink[];runtime:SpatialRuntime;selected?:ReadonlySet<string>}){
  const {geometry,positions,colors}=useMemo(()=>{
    const count=links.length*steps*2;
    const positions=new BufferAttribute(new Float32Array(count*3),3).setUsage(DynamicDrawUsage);
    const colors=new BufferAttribute(new Float32Array(count*4),4).setUsage(DynamicDrawUsage);
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',positions);
    geometry.setAttribute('color',colors);
    geometry.setDrawRange(0,0);
    return {geometry,positions,colors};
  },[links.length]);
  useEffect(()=>()=>geometry.dispose(),[geometry]);
  useFrame(()=>{
    let vertex=0;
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
        positions.setXYZ(vertex,x,y,z);
        colors.setXYZW(vertex++,color.r,color.g,color.b,opacity);
        // Cubic Bézier with horizontal tangents at both markers.
        const t=step/steps,s=t*t*(3-2*t);
        x=ax+(bx-ax)*(.75*t+.25*s);
        y=ay+(by-ay)*s;z=az+(bz-az)*t;
        positions.setXYZ(vertex,x,y,z);
        colors.setXYZW(vertex++,color.r,color.g,color.b,opacity);
      }
    }
    geometry.setDrawRange(0,vertex);
    positions.needsUpdate=colors.needsUpdate=true;
  },-949);
  return <lineSegments name="topic-links" geometry={geometry} frustumCulled={false} renderOrder={-1}>
    <lineBasicMaterial vertexColors transparent depthWrite={false}/>
  </lineSegments>;
}
