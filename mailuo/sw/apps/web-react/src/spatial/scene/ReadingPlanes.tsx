import {useMemo} from 'react';
import {DoubleSide} from 'three';
import type {ReadingPlane} from '../pyramid.js';
import type {Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import {visualTokens} from '../visual-tokens.js';

const mix=(a:Vec3,b:Vec3,k:number):Vec3=>[
  a[0]+(b[0]-a[0])*k,a[1]+(b[1]-a[1])*k,a[2]+(b[2]-a[2])*k,
];

function planeBuffers(planes:readonly ReadingPlane[],current?:string){
  const surfaces:number[]=[],grid:number[]=[],rim:number[]=[],active:number[]=[],guides:number[]=[];
  for(const [index,plane] of planes.entries()){
    const [a,b,c,d]=plane.corners;
    surfaces.push(...a,...b,...c,...a,...c,...d);
    (plane.id===current?active:rim).push(...a,...b,...b,...c,...c,...d,...d,...a);
    // The grid stays on each physical plane as the reader tilts the view.
    const cols=8+2*Math.round(5*index/Math.max(1,planes.length-1));
    const rows=Math.max(2,Math.round(cols/3));
    for(let j=1;j<cols;j++)grid.push(...mix(a,b,j/cols),...mix(d,c,j/cols));
    for(let j=1;j<rows;j++)grid.push(...mix(a,d,j/rows),...mix(b,c,j/rows));
    const previous=planes[index-1];
    if(previous)for(const corner of [2,3]){
      const from=previous.corners[corner],to=plane.corners[corner];
      for(let k=0;k<20;k++)guides.push(...mix(from,to,k/20),...mix(from,to,(k+.36)/20));
    }
  }
  return {surfaces:new Float32Array(surfaces),lines:[grid,guides,rim,active].map(list=>new Float32Array(list))};
}

/** Non-interactive scenery. Separate from graph branches and picking. */
export function ReadingPlanes({planes,current}:{planes:readonly ReadingPlane[];current?:string}){
  const {surfaces,lines}=useMemo(()=>planeBuffers(planes,current),[planes,current]);
  const tone=visualTokens.color.terrace;
  return <>
    <mesh renderOrder={-4} frustumCulled={false}>
      <bufferGeometry><bufferAttribute attach="attributes-position" args={[surfaces,3]}/></bufferGeometry>
      <meshBasicMaterial color={tone.floor} transparent opacity={.42} side={DoubleSide} depthWrite={false} toneMapped={false}/>
    </mesh>
    {lines.map((coords,i)=>coords.length>0&&<lineSegments key={i} renderOrder={-3} frustumCulled={false}>
      <bufferGeometry><bufferAttribute attach="attributes-position" args={[coords,3]}/></bufferGeometry>
      <lineBasicMaterial color={tone.line} transparent opacity={[.083,.25,.32,.56][i]} depthWrite={false} toneMapped={false}/>
    </lineSegments>)}
  </>;
}
