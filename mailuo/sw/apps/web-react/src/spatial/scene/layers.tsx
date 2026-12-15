import {useEffect,useLayoutEffect,useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import * as THREE from 'three';
import {sameFloat32} from './attribute-updates.js';
import {LineBuffers} from './line-buffers.js';
import type {SpatialAdapterResult} from '../contracts.js';
import type {SpatialRuntime} from '../runtime.js';
import type {SpatialLayerState,Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import {visualTokens} from '../visual-tokens.js';

interface LayerPlanesProps {
  visible:boolean;
  preparing?:boolean;
  adapter:SpatialAdapterResult;
  layers:SpatialLayerState[];
  runtime:SpatialRuntime;
}

const hexToRgb=(hex:string):[number,number,number]=>{
  const value=Number.parseInt(hex.replace('#',''),16);
  return [((value>>16)&255)/255,((value>>8)&255)/255,(value&255)/255];
};

/**
 * Soft, restrained stacked planes + dashed vertical anchors. This is what makes the space read as
 * three deliberate knowledge layers instead of a force-directed cloud with a random Z coordinate.
 */
export function LayerPlanes({adapter,layers,runtime,visible,preparing}:LayerPlanesProps){
  // One outline material per scene, independent of layer count, visibility
  // and ordering. The geometry owns each layer's colour and opacity.
  const material=useMemo(()=>new THREE.LineBasicMaterial({vertexColors:true,transparent:true,depthWrite:false}),[]);
  useEffect(()=>()=>material.dispose(),[material]);
  // The hidden scene needs the same vertex layout as a real outline.
  if(preparing)return <EmptyOutline material={material}/>;
  const bounds=adapter.macroBounds;
  if(!visible||!bounds)return null;
  return <group renderOrder={0}>
    {layers.map(layer=><LayerOutline key={layer.id} material={material} layer={layer} bounds={bounds} runtime={runtime}/>)}
  </group>;
}

function useOutlineGeometry(){
  const geometry=useMemo(()=>{
    const value=new THREE.BufferGeometry();
    value.setAttribute('position',new THREE.BufferAttribute(new Float32Array(5*3),3).setUsage(THREE.DynamicDrawUsage));
    value.setAttribute('color',new THREE.BufferAttribute(new Float32Array(5*4),4).setUsage(THREE.DynamicDrawUsage));
    return value;
  },[]);
  useEffect(()=>()=>geometry.dispose(),[geometry]);
  return geometry;
}

function EmptyOutline({material}:{material:THREE.LineBasicMaterial}){
  const geometry=useOutlineGeometry();
  useLayoutEffect(()=>{geometry.setDrawRange(0,0);},[geometry]);
  return <lineSegments geometry={geometry} material={material}/>;
}

function LayerOutline({layer,bounds,runtime,material}:{
  material:THREE.LineBasicMaterial;
  layer:SpatialLayerState;bounds:NonNullable<SpatialAdapterResult['macroBounds']>;runtime:SpatialRuntime;
}){
  const geometry=useOutlineGeometry();
  const [left,bottom]=bounds.min,[right,top]=bounds.max,z=layer.depth;
  useLayoutEffect(()=>{
    const minX=left-1.6,maxX=right+1.6,minY=bottom-1.6,maxY=top+1.6;
    const points=geometry.getAttribute('position');
    points.setXYZ(0,minX,minY,z);points.setXYZ(1,maxX,minY,z);
    points.setXYZ(2,maxX,maxY,z);points.setXYZ(3,minX,maxY,z);points.setXYZ(4,minX,minY,z);
    points.needsUpdate=true;
    geometry.boundingSphere=null;
  },[geometry,left,right,bottom,top,z]);
  const meso=layer.semanticLevel==='meso';
  const color=useMemo(()=>new THREE.Color(...hexToRgb(meso?visualTokens.color.warmFaint:visualTokens.color.edge.context)),[meso]);
  const colors=geometry.getAttribute('color');
  useFrame(()=>{
    const weight=runtime.layerWeights.get(layer.id)??0;
    const opacity=THREE.MathUtils.clamp(weight*(meso?.34:.16),.02,.6);
    if(sameFloat32(colors.getW(0),opacity)&&sameFloat32(colors.getX(0),color.r)&&
      sameFloat32(colors.getY(0),color.g)&&sameFloat32(colors.getZ(0),color.b))return;
    for(let i=0;i<colors.count;i++)colors.setXYZW(i,color.r,color.g,color.b,opacity);
    colors.needsUpdate=true;
  },-950);
  return <lineSegments geometry={geometry} material={material} frustumCulled={false}/>;
}

interface StemFieldProps {
  adapter:SpatialAdapterResult;
  runtime:SpatialRuntime;
}

/**
 * Cross-layer mapping guides. Endpoints are resolved from the live frames every frame, so a guide always
 * connects two rendered objects (never a baked coordinate that points into empty space). Visibility is
 * min(endpoint visibility) * layer weight; the guide disappears together with its target layer. Cool dotted
 * styling deliberately differs from the warm/gray dashed relation lines that encode evidence status.
 */
export function StemField({adapter,runtime}:StemFieldProps){
  const cache=useMemo(()=>new LineBuffers(3,true),[]);
  const {geometry}=cache;
  const material=useMemo(()=>new THREE.LineDashedMaterial({
    color:0xffffff,vertexColors:true,transparent:true,opacity:.95,
    dashSize:.09,gapSize:.17,depthWrite:false,
  }),[]);
  const lineRef=useRef<THREE.LineSegments|null>(null);
  useEffect(()=>()=>{geometry.dispose();material.dispose();},[geometry,material]);
  const stems=adapter.projection.stems??[];
  const mesoId=adapter.layers.find(layer=>layer.semanticLevel==='meso')?.id;
  const researchId=adapter.layers.find(layer=>layer.semanticLevel==='research')?.id;
  const [red,green,blue]=hexToRgb(visualTokens.color.cool);
  useFrame(()=>{
    const lines=lineRef.current;
    if(!lines)return;
    if(!runtime.showGuides){lines.visible=false;return;}
    const frames=runtime.frames;
    const mesoWeight=runtime.layerWeights.get(mesoId??'')??0;
    const researchWeight=runtime.layerWeights.get(researchId??'')??0;
    const segments:{from:Vec3;to:Vec3;alpha:number}[]=[];
    for(const stem of stems){
      const layerWeight=stem.requiresLayer==='meso'?mesoWeight:researchWeight;
      if(layerWeight<.05)continue;
      const fromFrame=stem.fromRenderId?frames.get(stem.fromRenderId):undefined;
      const toFrame=stem.toRenderId?frames.get(stem.toRenderId):undefined;
      if(!fromFrame&&stem.fromRenderId)continue;
      if(!toFrame&&stem.toRenderId)continue;
      const from=fromFrame?.position??stem.from;
      const to=toFrame?.position??stem.to;
      // Emergence guides connect two real nodes (macro anchor -> detail record); no baked offset point.
      const endpointVisibility=Math.min(fromFrame?.opacity??1,toFrame?.opacity??1);
      const onFocus=!!runtime.selectedRenderId&&
        (stem.fromRenderId===runtime.selectedRenderId||stem.toRenderId===runtime.selectedRenderId);
      const crossfade=onFocus?1:1-researchWeight;
      const alpha=layerWeight*endpointVisibility*stem.opacity*crossfade;
      if(alpha<.015)continue;
      segments.push({from,to,alpha});
    }
    const count=segments.length;
    if(!count){lines.visible=false;return;}
    const vertexCount=count*2;
    cache.reserve(vertexCount);
    for(let index=0;index<count;index++){
      const segment=segments[index]!;
      const offset=index*6;
      cache.positions[offset]=segment.from[0];cache.positions[offset+1]=segment.from[1];cache.positions[offset+2]=segment.from[2];
      cache.positions[offset+3]=segment.to[0];cache.positions[offset+4]=segment.to[1];cache.positions[offset+5]=segment.to[2];
      const strength=Math.min(1,segment.alpha*2.4);
      for(let vertex=0;vertex<2;vertex++){
        cache.colors[offset+vertex*3]=red*strength;cache.colors[offset+vertex*3+1]=green*strength;cache.colors[offset+vertex*3+2]=blue*strength;
      }
      const length=Math.hypot(segment.to[0]-segment.from[0],segment.to[1]-segment.from[1],segment.to[2]-segment.from[2]);
      cache.distances[index*2]=0;cache.distances[index*2+1]=length;
    }
    cache.publish(vertexCount);
    lines.visible=true;
  },-949);
  return <lineSegments ref={lineRef} geometry={geometry} material={material} frustumCulled={false} renderOrder={0} />;
}
