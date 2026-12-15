import {useRef} from 'react';
import {visualTokens} from '../visual-tokens.js';
import {useFrame} from '@react-three/fiber';
import type {Mesh,PerspectiveCamera} from 'three';
import type {SpatialRuntime} from '../runtime.js';
import {ringColor,type RingRole} from './reading-links.js';

/** A screen-sized outline stays legible through perspective and dense linework.
 * The marker keeps the project's shape and the ring never receives input. */
export function SelectionRing({runtime,id,role}:{runtime:SpatialRuntime;id:string|undefined;role:RingRole}){
  const ref=useRef<Mesh>(null);
  useFrame(({camera,size})=>{
    const mesh=ref.current,frame=id===undefined?undefined:runtime.frames.get(id);
    if(!mesh)return;
    mesh.visible=!!frame?.visible;
    if(!frame?.visible)return;
    mesh.position.set(...frame.position);
    mesh.quaternion.copy(camera.quaternion);
    const e=camera.matrixWorldInverse.elements;
    const depth=-(e[2]*mesh.position.x+e[6]*mesh.position.y+e[10]*mesh.position.z+e[14]);
    const pixel=2*depth*Math.tan((camera as PerspectiveCamera).fov*Math.PI/360)/Math.max(size.height,1);
    mesh.scale.setScalar(Math.max(0,pixel)*(role==='subject'?visualTokens.size.subjectRingPx:visualTokens.size.previousRingPx));
  },-900);
  const secondary=role==='related'||role==='trail';
  return <mesh ref={ref} renderOrder={5}>
    <ringGeometry args={[secondary||role==='destination' ? .91 : .88,1,48]}/>
    <meshBasicMaterial transparent opacity={secondary ? .82 : 1} color={ringColor[role]} depthTest={false} depthWrite={false}/>
  </mesh>;
}
