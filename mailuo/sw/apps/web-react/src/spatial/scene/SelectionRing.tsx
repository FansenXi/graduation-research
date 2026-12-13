import {useRef} from 'react';
import {visualTokens} from '../visual-tokens.js';
import {useFrame} from '@react-three/fiber';
import type {Mesh,PerspectiveCamera} from 'three';
import type {SpatialRuntime} from '../runtime.js';

/** A screen-sized outline stays legible through perspective and dense linework.
 * The marker keeps the project's shape and the ring never receives input. */
export function SelectionRing({runtime,id,previous=false,highlighted=false,destination=false}:{runtime:SpatialRuntime;id:string;previous?:boolean;highlighted?:boolean;destination?:boolean}){
  const ref=useRef<Mesh>(null);
  useFrame(({camera,size})=>{
    const mesh=ref.current,frame=runtime.frames.get(id);
    if(!mesh)return;
    mesh.visible=!!frame?.visible;
    if(!frame?.visible)return;
    mesh.position.set(...frame.position);
    mesh.quaternion.copy(camera.quaternion);
    const e=camera.matrixWorldInverse.elements;
    const depth=-(e[2]*mesh.position.x+e[6]*mesh.position.y+e[10]*mesh.position.z+e[14]);
    const pixel=2*depth*Math.tan((camera as PerspectiveCamera).fov*Math.PI/360)/Math.max(size.height,1);
    mesh.scale.setScalar(Math.max(0,pixel)*(previous||highlighted||destination?visualTokens.size.previousRingPx:visualTokens.size.subjectRingPx));
  },-900);
  return <mesh ref={ref} renderOrder={5}>
    <ringGeometry args={[destination?.92:.88,1,48]}/>
    <meshBasicMaterial transparent opacity={previous?.93:1} color={previous?'#58deca':highlighted?'#97d9ff':'#ffce77'} depthTest={false} depthWrite={false}/>
  </mesh>;
}
