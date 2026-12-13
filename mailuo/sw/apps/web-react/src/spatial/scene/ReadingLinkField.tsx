import {useEffect,useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import * as THREE from 'three';
import type {Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {ReadingContext} from '../contracts.js';
import type {SpatialRuntime} from '../runtime.js';
import {visualTokens} from '../visual-tokens.js';
import {readingLinkCapacity,readingLinkSegments,readingTrailSegments,ringColor,type RingRole} from './reading-links.js';
import {layeredReading} from '../../preview-reading.js';
import {PYRAMID_LINK_STEPS,pyramidLinkPaths} from './pyramid-links.js';

interface ReadingLinkFieldProps {
  readingContext?:ReadingContext;
  rings:ReadonlyMap<string,RingRole>;
  highlightedRenderId:string|null;
  runtime:SpatialRuntime;
}

interface ReadingLinkBuffers {
  geometry:THREE.BufferGeometry;
  positions:THREE.BufferAttribute;
  colors:THREE.BufferAttribute;
  distances:THREE.BufferAttribute;
}

const hexToRgb=(hex:string):[number,number,number]=>{
  const value=Number.parseInt(hex.replace('#',''),16);
  return [((value>>16)&255)/255,((value>>8)&255)/255,(value&255)/255];
};

const trailInk=new THREE.Color(ringColor.trail).toArray();
const previousInk=new THREE.Color(ringColor.previous).toArray();
const relatedInk=new THREE.Color(ringColor.related).toArray();

/** Each independent line segment contributes two vertices to the GPU buffer. */
function createReadingLinkBuffers(capacity:number):ReadingLinkBuffers{
  const positionBuffer=new Float32Array(capacity*6);
  const colorBuffer=new Float32Array(capacity*6);
  const distanceBuffer=new Float32Array(capacity*2);
  const geometry=new THREE.BufferGeometry();
  const positionAttribute=new THREE.BufferAttribute(positionBuffer,3);
  const colorAttribute=new THREE.BufferAttribute(colorBuffer,3);
  const distanceAttribute=new THREE.BufferAttribute(distanceBuffer,1);
  positionAttribute.setUsage(THREE.DynamicDrawUsage);
  colorAttribute.setUsage(THREE.DynamicDrawUsage);
  distanceAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position',positionAttribute);
  geometry.setAttribute('color',colorAttribute);
  geometry.setAttribute('lineDistance',distanceAttribute);
  geometry.setDrawRange(0,0);
  return {geometry,positions:positionAttribute,colors:colorAttribute,distances:distanceAttribute};
}

function vertexAt(array:Float32Array,offset:number):Vec3{
  return [array[offset]!,array[offset+1]!,array[offset+2]!];
}

/**
 * Real world-space reading links for the cross-layer preview. Endpoints are read from the same
 * per-frame `runtime.frames` positions the nodes and relation lines use. The pyramid view can bend
 * the path in between. Independent of `showGuides` and of meso relation weights, so
 * the thread stays visible while the ordinary relation graph keeps its own styling.
 */
export function ReadingLinkField({readingContext,rings,highlightedRenderId,runtime}:ReadingLinkFieldProps){
  const linesRef=useRef<THREE.LineSegments|null>(null);
  const contextRef=useRef(readingContext);
  contextRef.current=readingContext;
  const near=useMemo(()=>hexToRgb(visualTokens.color.reading.near),[]);
  const far=useMemo(()=>hexToRgb(visualTokens.color.reading.far),[]);
  const lastBends=useMemo(()=>new Map<string,number>(),[readingContext?.scope,readingContext?.subjectRenderId]);

  // Capacity follows the direct targets and the walk and only ever grows, so every correspondence is
  // drawn; `drawRange` always equals the segments actually uploaded this frame.
  const needed=readingLinkCapacity(readingContext)*(layeredReading(readingContext?.scope)?PYRAMID_LINK_STEPS:1);
  const capacityRef=useRef(needed);
  if(needed>capacityRef.current)capacityRef.current=needed;
  const capacity=capacityRef.current;
  const {geometry,positions,colors,distances}=useMemo(()=>createReadingLinkBuffers(capacity),[capacity]);

  const material=useMemo(()=>new THREE.LineDashedMaterial({
    color:0xffffff,
    vertexColors:true,
    transparent:true,
    opacity:visualTokens.opacity.readingLink,
    dashSize:.13,
    gapSize:.085,
    depthWrite:false,
  }),[]);

  const metaRef=useRef<{count:number;capacity:number;layerId:string|null;subject:string|null}>({count:-1,capacity:-1,layerId:null,subject:null});

  useEffect(()=>()=>{geometry.dispose();},[geometry]);
  useEffect(()=>()=>{material.dispose();},[material]);

  useFrame(({camera,size})=>{
    const lines=linesRef.current;
    if(!lines)return;
    const context=contextRef.current;
    const direct=readingLinkSegments(runtime.frames,context);
    const trail=readingTrailSegments(runtime.frames,context);
    const links=runtime.readingLinks,history=runtime.readingTrail;
    links.length=history.length=0;
    const count=direct.length;
    if(count||trail.length){
      const segments=trail.length?direct.concat(trail):direct;
      const paths=layeredReading(context?.scope)
        ?pyramidLinkPaths(segments,runtime.projection?.nodes??[],runtime.frames,camera,size,rings,lastBends)
        :undefined;
      const tracing=highlightedRenderId&&direct.some(link=>link.toRenderId===highlightedRenderId);
      const positionArray=positions.array as Float32Array;
      const colorArray=colors.array as Float32Array;
      const distanceArray=distances.array as Float32Array;
      let vertex=0;
      for(const [index,segment] of segments.entries()){
        const past=index>=count;
        const first=vertex;
        const via=paths?.get(segment);
        const pieces=(via?.length??0)+1;
        // The route stays solid while a shared alternative retains the
        // dashes of an available link. Shortcuts to older stops recede.
        const role=rings.get(segment.toRenderId);
        const highlighted=segment.toRenderId===highlightedRenderId;
        const solid=past?trailInk:role==='previous'?previousInk:highlighted?[.32,.73,1]:
          role==='destination'&&!tracing?[1,.62,.19]:undefined;
        const ink=solid??(role==='related'&&!tracing?relatedInk:undefined);
        const gain=tracing ? .13 : role==='trail' ? .16 : trail.length ? .62 : 1;
        let a=segment.from,distance=0;
        for(let i=0;i<pieces;i++){
          const b=via?.[i]??segment.to;
          const offset=vertex*3;
          positionArray.set(a,offset);
          positionArray.set(b,offset+3);
          for(let c=0;c<3;c++){
            const start=near[c]*.52*gain,delta=(far[c]*.43*gain-start)/pieces;
            colorArray[offset+c]=ink?.[c]??start+delta*i;
            colorArray[offset+3+c]=ink?.[c]??start+delta*(i+1);
          }
          // Keep the dash phase continuous at internal vertices.
          distanceArray[vertex]=distance;
          if(!solid)distance+=Math.hypot(b[0]-a[0],b[1]-a[1],b[2]-a[2]);
          distanceArray[vertex+1]=distance;
          vertex+=2;
          a=b;
        }
        // Keep older steps available to label collision checks only. They
        // never enter the direct-target diagnostics or the picking index.
        (past?history:links).push({
          layerId:(past?runtime.projection?.nodes.find(node=>node.renderId===segment.fromRenderId)?.layerId:context?.layerId)??'',
          fromRenderId:segment.fromRenderId,
          toRenderId:segment.toRenderId,
          // Diagnostics are read back from the exact float32 vertices uploaded to the GPU.
          from:vertexAt(positionArray,first*3),
          to:vertexAt(positionArray,(vertex-1)*3),
          ...(via?{via:via.map((_,i)=>vertexAt(positionArray,(first+2*i+1)*3))}:{}),
        });
      }
      positions.needsUpdate=true;
      colors.needsUpdate=true;
      distances.needsUpdate=true;
      geometry.setDrawRange(0,vertex);
      if(!lines.visible)lines.visible=true;
    }else{
      geometry.setDrawRange(0,0);
      if(lines.visible)lines.visible=false;
    }
    const layerId=context?.layerId??null;
    const subject=context?.subjectRenderId??null;
    const meta=metaRef.current;
    if(meta.count!==count||meta.capacity!==capacity||meta.layerId!==layerId||meta.subject!==subject){
      meta.count=count;meta.capacity=capacity;meta.layerId=layerId;meta.subject=subject;
      lines.userData={kind:'reading-links',layerId,subjectRenderId:subject,count,capacity};
    }
  },-948);

  return <lineSegments ref={linesRef} name="reading-links" geometry={geometry} material={material} frustumCulled={false} renderOrder={-1} userData={{kind:'reading-links'}}/>;
}
