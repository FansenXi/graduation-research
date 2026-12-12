import {useEffect,useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import * as THREE from 'three';
import type {Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {ReadingContext} from '../contracts.js';
import type {SpatialRuntime} from '../runtime.js';
import {visualTokens} from '../visual-tokens.js';
import {readingLinkCapacity,readingLinkSegments} from './reading-links.js';

interface ReadingLinkFieldProps {
  readingContext?:ReadingContext;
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

/** One preallocated vertex room per direct target; the buffers grow with the real target count. */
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
 * per-frame `runtime.frames` positions the nodes and relation lines use; nothing here projects to
 * screen space or invents an anchor. Independent of `showGuides` and of meso relation weights, so
 * the thread stays visible while the ordinary relation graph keeps its own styling.
 */
export function ReadingLinkField({readingContext,highlightedRenderId,runtime}:ReadingLinkFieldProps){
  const linesRef=useRef<THREE.LineSegments|null>(null);
  const contextRef=useRef(readingContext);
  contextRef.current=readingContext;
  const near=useMemo(()=>hexToRgb(visualTokens.color.reading.near),[]);
  const far=useMemo(()=>hexToRgb(visualTokens.color.reading.far),[]);

  // Capacity follows the real direct-target count and only ever grows, so every correspondence is
  // drawn; `drawRange` always equals the segments actually uploaded this frame.
  const needed=readingLinkCapacity(readingContext);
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

  useFrame(()=>{
    const lines=linesRef.current;
    if(!lines)return;
    const context=contextRef.current;
    const segments=readingLinkSegments(runtime.frames,context);
    const links=runtime.readingLinks;
    links.length=0;
    const count=segments.length;
    if(count){
      const tracing=highlightedRenderId&&segments.some(link=>link.toRenderId===highlightedRenderId);
      const gain=tracing ? .13 : 1;
      const positionArray=positions.array as Float32Array;
      const colorArray=colors.array as Float32Array;
      const distanceArray=distances.array as Float32Array;
      for(let index=0;index<count;index++){
        const segment=segments[index];
        if(!segment)continue;
        const offset=index*6;
        positionArray[offset]=segment.from[0];
        positionArray[offset+1]=segment.from[1];
        positionArray[offset+2]=segment.from[2];
        positionArray[offset+3]=segment.to[0];
        positionArray[offset+4]=segment.to[1];
        positionArray[offset+5]=segment.to[2];
        // Cool gradient from the reading subject towards the far display, so direction reads at a glance.
        const previous=segment.toRenderId===context?.previousRenderId;
        const highlighted=segment.toRenderId===highlightedRenderId;
        const solid=previous?[.16,.98,.79]:highlighted?[.32,.73,1]:undefined;
        for(let c=0;c<3;c++){
          colorArray[offset+c]=solid?.[c]??near[c]*.52*gain;
          colorArray[offset+3+c]=solid?.[c]??far[c]*.43*gain;
        }
        const dx=segment.to[0]-segment.from[0];
        const dy=segment.to[1]-segment.from[1];
        const dz=segment.to[2]-segment.from[2];
        distanceArray[index*2]=0;
        distanceArray[index*2+1]=solid?0:Math.sqrt(dx*dx+dy*dy+dz*dz);
        links.push({
          layerId:context?.layerId??'',
          fromRenderId:segment.fromRenderId,
          toRenderId:segment.toRenderId,
          // Diagnostics are read back from the exact float32 vertices uploaded to the GPU.
          from:vertexAt(positionArray,offset),
          to:vertexAt(positionArray,offset+3),
        });
      }
      positions.needsUpdate=true;
      colors.needsUpdate=true;
      distances.needsUpdate=true;
      geometry.setDrawRange(0,count*2);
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
