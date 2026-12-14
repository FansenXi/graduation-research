import {useEffect,useMemo} from 'react';
import {useFrame} from '@react-three/fiber';
import type {SpatialRuntime} from '../runtime.js';
import {TopicCurves,type TopicLink} from './topic-curves.js';

export type {TopicLink} from './topic-curves.js';

/** One live buffer outside the relation picking and caption registries.
 * Endpoints follow camera layers and drag previews. */
export function TopicLinkField({links,runtime,selected}:{links:readonly TopicLink[];runtime:SpatialRuntime;selected?:ReadonlySet<string>}){
  const curves=useMemo(()=>new TopicCurves(),[]);
  useEffect(()=>()=>curves.geometry.dispose(),[curves]);
  useFrame(()=>curves.update(links,runtime.frames,selected),-949);
  return <lineSegments name="topic-links" geometry={curves.geometry} frustumCulled={false} renderOrder={-1}>
    <lineBasicMaterial vertexColors transparent depthWrite={false}/>
  </lineSegments>;
}
