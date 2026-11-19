import {useEffect,useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import * as THREE from 'three';
import type {SpatialAdapterResult} from '../contracts.js';
import type {SpatialRuntime} from '../runtime.js';
import type {SpatialLayerState,Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import {visualTokens} from '../visual-tokens.js';

interface LayerPlanesProps {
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
export function LayerPlanes({adapter,layers,runtime}:LayerPlanesProps){
  const bounds=adapter.macroBounds;
  const materials=useRef(new Map<string,THREE.LineBasicMaterial>());
  const geometries=useMemo(()=>{
    const result=new Map<string,THREE.BufferGeometry>();
    if(!bounds)return result;
    const margin=1.6;
    const minX=bounds.min[0]-margin,maxX=bounds.max[0]+margin;
    const minY=bounds.min[1]-margin,maxY=bounds.max[1]+margin;
    for(const layer of layers){
      const z=layer.depth;
      const ring=[[minX,minY,z],[maxX,minY,z],[maxX,maxY,z],[minX,maxY,z],[minX,minY,z]];
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(ring.flat(),3));
      result.set(layer.id,geometry);
    }
    return result;
  },[bounds,layers]);
  const lineMaterials=useMemo(()=>{
    const result=new Map<string,THREE.LineBasicMaterial>();
    for(const layer of layers){
      const tone=layer.semanticLevel==='meso'?visualTokens.color.warmFaint:visualTokens.color.edge.context;
      const [red,green,blue]=hexToRgb(tone);
      result.set(layer.id,new THREE.LineBasicMaterial({color:new THREE.Color(red,green,blue),transparent:true,opacity:.18,depthWrite:false}));
    }
    return result;
  },[layers]);
  materials.current=lineMaterials;
  useFrame(()=>{
    for(const layer of layers){
      const material=lineMaterials.get(layer.id);
      if(!material)continue;
      const weight=runtime.layerWeights.get(layer.id)??0;
      const target=layer.semanticLevel==='meso'?.34:.16;
      material.opacity=THREE.MathUtils.clamp(weight*target,.02,.6);
    }
  },-950);
  return <group renderOrder={0}>
    {layers.map(layer=>{
      const geometry=geometries.get(layer.id);
      const material=lineMaterials.get(layer.id);
      return geometry&&material?<lineSegments key={layer.id} geometry={geometry} material={material} frustumCulled={false}/>:null;
    })}
  </group>;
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
  const geometry=useMemo(()=>new THREE.BufferGeometry(),[]);
  const material=useMemo(()=>new THREE.LineDashedMaterial({
    color:0xffffff,vertexColors:true,transparent:true,opacity:.95,
    dashSize:.09,gapSize:.17,depthWrite:false,
  }),[]);
  const lineRef=useRef<THREE.LineSegments|null>(null);
  const scratch=useRef({positions:new Float32Array(0),colors:new Float32Array(0),distances:new Float32Array(0)});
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
    const cache=scratch.current;
    if(cache.positions.length<vertexCount*3){
      cache.positions=new Float32Array(vertexCount*3);cache.colors=new Float32Array(vertexCount*3);cache.distances=new Float32Array(vertexCount);
    }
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
    geometry.setAttribute('position',new THREE.BufferAttribute(cache.positions.subarray(0,vertexCount*3),3));
    geometry.setAttribute('color',new THREE.BufferAttribute(cache.colors.subarray(0,vertexCount*3),3));
    geometry.setAttribute('lineDistance',new THREE.BufferAttribute(cache.distances.subarray(0,vertexCount),1));
    geometry.setDrawRange(0,vertexCount);
    lines.visible=true;
  },-949);
  return <lineSegments ref={lineRef} geometry={geometry} material={material} frustumCulled={false} renderOrder={0} />;
}
