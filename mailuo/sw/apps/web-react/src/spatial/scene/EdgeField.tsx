import {forwardRef,useEffect,useImperativeHandle,useMemo,useRef} from 'react';
import {useThree} from '@react-three/fiber';
import * as THREE from 'three';
import type {QualitySettings, SpatialAdapterResult} from '../contracts.js';
import type {SpatialEdge} from '../../../../../packages/spatial-engine/src/index.js';
import type {RuntimeNodeFrame} from '../runtime.js';
import {resolveEdgeToneColor} from '../../presentation.js';
import {visualTokens} from '../visual-tokens.js';
import {closestRelationLines,relationWeight,segmentDistanceSquared,type RelationLineHit} from '../../network-display.js';

export interface EdgeFieldHandle {
  update: (edges: SpatialEdge[], frames: Map<string, RuntimeNodeFrame>, dtSeconds: number, timeSeconds: number,
    reducedMotion: boolean,detailWeight:number,selectedRelationId:string|null,selectedRenderId:string|null) => void;
  counts: () => number;
  pick: (point:{x:number;y:number},accept:(id:string,renderId:string)=>boolean)=>RelationLineHit[];
}

interface EdgeFieldProps {
  adapter: SpatialAdapterResult;
  quality: QualitySettings;
  camera?:{getState:()=>({position:number[]})};
}

const VERTEX_SHADER = `
  uniform vec2 uPixelOffset;
  uniform vec2 uResolution;
  attribute float aAlpha;
  attribute vec3 aColor;
  attribute float aDash;
  attribute float aActive;
  attribute float aAlong;
  attribute float aDirected;
  varying float vAlpha;
  varying vec3 vColor;
  varying float vDash;
  varying float vActive;
  varying float vAlong;
  varying float vDirected;
  void main(){
    vAlpha = aAlpha;
    vColor = aColor;
    vDash = aDash;
    vActive = aActive;
    vAlong = aAlong;
    vDirected = aDirected;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vAlpha *= smoothstep(2.8, 5.2, -mvPosition.z);
    gl_Position = projectionMatrix * mvPosition;
    gl_Position.xy += (uPixelOffset * 2.0 / max(uResolution, vec2(1.0))) * gl_Position.w;
  }
`;

const FRAGMENT_SHADER = `
  uniform float uTime;
  uniform float uReduced;
  uniform vec3 uActiveColor;
  uniform float uPassAlpha;
  varying float vAlpha;
  varying vec3 vColor;
  varying float vDash;
  varying float vActive;
  varying float vAlong;
  varying float vDirected;
  void main(){
    if (vDash > 0.5) {
      float pattern = fract(vAlong * 9.0);
      if (pattern > 0.52) discard;
    }
    vec3 color = vColor;
    float pulse = 0.0;
    if (vActive > 1.5) {
      color = vec3(0.99, 0.82, 0.53);
    } else if (vActive > 0.5) {
      color = mix(color, uActiveColor, 0.68);
      if (uReduced < 0.5) {
        float head = fract(vAlong - uTime * 0.32);
        float comet = smoothstep(0.0, 0.05, head) * (1.0 - smoothstep(0.07, 0.32, head));
        float shimmer = 0.5 + 0.5 * sin(vAlong * 8.0 - uTime * 2.1);
        pulse = max(comet, shimmer * 0.22);
      } else {
        pulse = 0.22;
      }
    }
    float arrow = vDirected > 0.5 ? smoothstep(0.94, 0.985, vAlong) * 0.55 : 0.0;
    float alpha = vAlpha * uPassAlpha * (1.0 + pulse * 1.15 + arrow);
    if (alpha < 0.012) discard;
    color *= (1.0 + pulse * 1.2 + arrow * 1.4);
    gl_FragColor = vec4(color, min(1.0, alpha));
  }
`;

const hexToRgb = (hex: string): [number, number, number] => {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
};

interface EdgeBuffers {
  capacity: number;
  positions: Float32Array;
  alphas: Float32Array;
  colors: Float32Array;
  dashes: Float32Array;
  actives: Float32Array;
  alongs: Float32Array;
  directed: Float32Array;
}

function allocate(segments: number, capacity: number): EdgeBuffers {
  const vertices = Math.max(1, capacity * segments * 2);
  return {
    capacity,
    positions: new Float32Array(vertices * 3),
    alphas: new Float32Array(vertices),
    colors: new Float32Array(vertices * 3),
    dashes: new Float32Array(vertices),
    actives: new Float32Array(vertices),
    alongs: new Float32Array(vertices),
    directed: new Float32Array(vertices),
  };
}

/**
 * Relation lines in two visual classes:
 *  - skeleton (macro record <-> macro record): one pass, **1px solid**, refined gray; no dashes, no thickness passes.
 *  - detail (any relation touching the research layer): three-pass ~2px line with evidence dash / direction / pulse.
 * The skeleton is a structural backdrop, so evidence-status dashing is deliberately reserved for the detail layer.
 */
export const EdgeField = forwardRef<EdgeFieldHandle, EdgeFieldProps>(function EdgeField({adapter, quality, camera}, ref) {
  const segments = Math.max(1, quality.curveSegments);
  const buffers = useRef<EdgeBuffers>(allocate(segments, 128));
  const { size } = useThree();
  const viewCamera=useThree(state=>state.camera);
  const drawn=useRef<{skeleton:SpatialEdge[];detail:SpatialEdge[]}>({skeleton:[],detail:[]});
  const levels = useMemo(() => {
    const map = new Map<string, number>();
    for (const node of adapter.projection.nodes) map.set(node.renderId, node.semanticLevel);
    return map;
  }, [adapter.projection.nodes]);
  const geometry = useMemo(() => {
    const result = new THREE.BufferGeometry();
    result.setDrawRange(0, 0);
    return result;
  }, []);
  const skeletonGeometry = useMemo(() => {
    const result = new THREE.BufferGeometry();
    result.setDrawRange(0, 0);
    return result;
  }, []);
  const materials = useMemo(() => [[0, 0], [.7, 0], [0, .7]].map(([x, y], index) => new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uTime: { value: 0 },
      uReduced: { value: 0 },
      uActiveColor: { value: new THREE.Vector3(...hexToRgb(visualTokens.color.warm)) },
      uPixelOffset: { value: new THREE.Vector2(x, y) },
      uPassAlpha: { value: index === 0 ? 1 : .55 },
      uResolution: { value: new THREE.Vector2(1, 1) },
    },
    transparent: true,
    depthWrite: false,
    depthTest: true,
  })), []);
  const skeletonMaterial = useMemo(() => new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 1, depthWrite: false, depthTest: true }), []);
  const lastDetailKey = useRef('');
  const activeWeights = useRef(new Map<string, number>());
  const count = useRef({ vertices: 0, edges: 0 });
  const skeletonArrays = useRef({ positions: new Float32Array(0), colors: new Float32Array(0) });
  const skeletonColor = hexToRgb(visualTokens.color.edge.context);

  useEffect(() => () => {
    geometry.dispose(); skeletonGeometry.dispose(); skeletonMaterial.dispose();
    for (const material of materials) material.dispose();
  }, [geometry, materials, skeletonGeometry, skeletonMaterial]);

  useImperativeHandle(ref, () => ({
    update(edges, frames, dtSeconds, timeSeconds, reducedMotion,detailWeight,selectedRelationId,selectedRenderId) {
      for (const material of materials) {
        material.uniforms.uTime!.value = timeSeconds;
        material.uniforms.uReduced!.value = reducedMotion ? 1 : 0;
        (material.uniforms.uResolution!.value as THREE.Vector2).set(size.width || 1, size.height || 1);
      }
      const cameraPosition = camera?.getState().position ?? null;
      const skeleton: SpatialEdge[] = [];
      const detail: SpatialEdge[] = [];
      for (const edge of edges) {
        const fromLevel = levels.get(edge.endpointRenderIds[0]!) ?? 0;
        const toLevel = levels.get(edge.endpointRenderIds[1]!) ?? 0;
        const selected=selectedRenderId?edge.renderId===selectedRenderId:edge.relationId===selectedRelationId;
        if(relationWeight(detailWeight,fromLevel,toLevel,selected)<.035)continue;
        const isSkeleton = fromLevel === 0 && toLevel === 0 && edge.state !== 'active'&&!selected;
        (isSkeleton ? skeleton : detail).push(edge);
      }

      // ---------------- skeleton: single 1px pass, always solid ----------------
      const skeletonVertices = skeleton.length * 2;
      const sk = skeletonArrays.current;
      if (sk.positions.length < skeletonVertices * 3) {
        sk.positions = new Float32Array(skeletonVertices * 3);
        sk.colors = new Float32Array(skeletonVertices * 3);
      }
      for (let index = 0; index < skeleton.length; index++) {
        const edge = skeleton[index]!;
        const fromFrame = frames.get(edge.endpointRenderIds[0]!);
        const toFrame = frames.get(edge.endpointRenderIds[1]!);
        const from = fromFrame?.position, to = toFrame?.position;
        const offset = index * 6;
        if (!from || !to) {
          sk.positions[offset] = sk.positions[offset + 3] = 0;
          sk.positions[offset + 1] = sk.positions[offset + 4] = 0;
          sk.positions[offset + 2] = sk.positions[offset + 5] = 0;
          for (let v = 0; v < 6; v++) sk.colors[offset + v] = 0;
          continue;
        }
        const alpha = Math.min(1, Math.pow(Math.min(fromFrame!.opacity, toFrame!.opacity), 1.35) * .85);
        const active = edge.state === 'active';
        const [baseR, baseG, baseB] = active ? hexToRgb(visualTokens.color.warm) : skeletonColor;
        const strength = Math.min(1, alpha * 2.1)*relationWeight(detailWeight,0,0,false)*(selectedRelationId ? .45 : 1);
        sk.positions[offset] = from[0]; sk.positions[offset + 1] = from[1]; sk.positions[offset + 2] = from[2];
        sk.positions[offset + 3] = to[0]; sk.positions[offset + 4] = to[1]; sk.positions[offset + 5] = to[2];
        for (let vertex = 0; vertex < 2; vertex++) {
          sk.colors[offset + vertex * 3] = baseR * strength;
          sk.colors[offset + vertex * 3 + 1] = baseG * strength;
          sk.colors[offset + vertex * 3 + 2] = baseB * strength;
        }
        if (cameraPosition) {
          for (let vertex = 0; vertex < 2; vertex++) {
            const px = sk.positions[offset + vertex * 3]!, py = sk.positions[offset + vertex * 3 + 1]!, pz = sk.positions[offset + vertex * 3 + 2]!;
            if (Math.hypot(px - cameraPosition[0]!, py - cameraPosition[1]!, pz - cameraPosition[2]!) < 4.2) {
              sk.colors[offset + vertex * 3] = sk.colors[offset + vertex * 3 + 1] = sk.colors[offset + vertex * 3 + 2] = 0;
            }
          }
        }
      }
      skeletonGeometry.setAttribute('position', new THREE.BufferAttribute(sk.positions.subarray(0, skeletonVertices * 3), 3));
      skeletonGeometry.setAttribute('color', new THREE.BufferAttribute(sk.colors.subarray(0, skeletonVertices * 3), 3));
      skeletonGeometry.setDrawRange(0, skeletonVertices);

      // ---------------- detail: three-pass thicker line with evidence emphasis ----------------
      let data = buffers.current;
      if (detail.length > data.capacity) {
        data = allocate(segments, Math.max(detail.length, 64));
        buffers.current = data;
        lastDetailKey.current = '';
      }
      const detailKey = detail.map(edge => `${edge.renderId}:${edge.visualType}:${edge.line}:${edge.directed}`).join('|');
      const vertexCount = detail.length * segments * 2;
      if (lastDetailKey.current !== detailKey) {
        for (let edgeIndex = 0; edgeIndex < detail.length; edgeIndex++) {
          const edge = detail[edgeIndex]!;
          const tone = adapter.visuals.relationTypes?.[edge.visualType]?.tone ?? 'context';
          const [red, green, blue] = hexToRgb(resolveEdgeToneColor(tone, adapter.presentation));
          for (let segment = 0; segment < segments; segment++) {
            for (let end = 0; end < 2; end++) {
              const vertex = (edgeIndex * segments + segment) * 2 + end;
              data.colors[vertex * 3] = red; data.colors[vertex * 3 + 1] = green; data.colors[vertex * 3 + 2] = blue;
              data.dashes[vertex] = edge.line === 'dashed' ? 1 : 0;
              data.alongs[vertex] = (segment + end) / segments;
              data.directed[vertex] = edge.directed ? 1 : 0;
            }
          }
        }
        lastDetailKey.current = detailKey;
        geometry.setAttribute('aColor', new THREE.BufferAttribute(data.colors, 3).setUsage(THREE.DynamicDrawUsage));
        geometry.setAttribute('aDash', new THREE.BufferAttribute(data.dashes, 1).setUsage(THREE.DynamicDrawUsage));
        geometry.setAttribute('aAlong', new THREE.BufferAttribute(data.alongs, 1).setUsage(THREE.DynamicDrawUsage));
        geometry.setAttribute('aDirected', new THREE.BufferAttribute(data.directed, 1).setUsage(THREE.DynamicDrawUsage));
        geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3).setUsage(THREE.DynamicDrawUsage));
        geometry.setAttribute('aAlpha', new THREE.BufferAttribute(data.alphas, 1).setUsage(THREE.DynamicDrawUsage));
        geometry.setAttribute('aActive', new THREE.BufferAttribute(data.actives, 1).setUsage(THREE.DynamicDrawUsage));
      }
      const smoothing = Math.min(1, Math.max(.03, dtSeconds * 8));
      const extraZoom = (camera as unknown as {getExtraZoom?:()=>number})?.getExtraZoom?.() ?? 1;
      const extraDim = 1 / Math.max(.32, 1 + (extraZoom - 1) * 1.1);
      for (let edgeIndex = 0; edgeIndex < detail.length; edgeIndex++) {
        const edge = detail[edgeIndex]!;
        const fromFrame = frames.get(edge.endpointRenderIds[0]!);
        const toFrame = frames.get(edge.endpointRenderIds[1]!);
        const from = fromFrame?.position, to = toFrame?.position;
        const currentActive = activeWeights.current.get(edge.renderId) ?? 0;
        const selected=selectedRenderId?edge.renderId===selectedRenderId:edge.relationId===selectedRelationId;
        const nextActive = currentActive + ((selected||edge.state === 'active' ? 1 : 0) - currentActive) * smoothing;
        activeWeights.current.set(edge.renderId, nextActive);
        const missing = !from || !to;
        const endpointOpacity = missing ? 0 : Math.min(fromFrame.opacity, toFrame.opacity);
        const weight=relationWeight(detailWeight,levels.get(edge.endpointRenderIds[0]!)??0,levels.get(edge.endpointRenderIds[1]!)??0,selected);
        const visibility = missing ? 0 : Math.pow(Math.min(1, endpointOpacity), 1.9)*weight;
        const dx = missing ? 0 : to[0] - from[0];
        const dy = missing ? 0 : to[1] - from[1];
        const dz = missing ? 0 : to[2] - from[2];
        const length = missing ? 1 : Math.hypot(dx, dy, dz) || 1;
        const sideX = missing ? 0 : -dy / length;
        const sideY = missing ? 0 : dx / length;
        const curve = missing ? 0 : Math.min(.24, length * .07);
        for (let segment = 0; segment < segments; segment++) {
          for (let end = 0; end < 2; end++) {
            const along = (segment + end) / segments;
            const arc = Math.sin(Math.PI * along) * curve;
            const vertex = (edgeIndex * segments + segment) * 2 + end;
            if (missing) {
              const anchor = from ?? to ?? [0, 0, 0];
              data.positions[vertex * 3] = anchor[0]; data.positions[vertex * 3 + 1] = anchor[1]; data.positions[vertex * 3 + 2] = anchor[2];
            } else {
              data.positions[vertex * 3] = from[0] + dx * along + sideX * arc;
              data.positions[vertex * 3 + 1] = from[1] + dy * along + sideY * arc;
              data.positions[vertex * 3 + 2] = from[2] + dz * along;
            }
            if (cameraPosition) {
              const px = data.positions[vertex * 3]!, py = data.positions[vertex * 3 + 1]!, pz = data.positions[vertex * 3 + 2]!;
              if (Math.hypot(px - cameraPosition[0]!, py - cameraPosition[1]!, pz - cameraPosition[2]!) < 4.2) {
                data.positions[vertex * 3] = cameraPosition[0]!;
                data.positions[vertex * 3 + 1] = cameraPosition[1]!;
                data.positions[vertex * 3 + 2] = cameraPosition[2]!;
                data.alphas[vertex] = 0; data.actives[vertex] = 0;
                continue;
              }
            }
            const base = edge.line === 'dashed' ? visualTokens.opacity.edge * .82 : visualTokens.opacity.edge;
            data.alphas[vertex] = selected?Math.max(.74,visibility):Math.min(1,base*visibility*(.5+.5*nextActive)*extraDim*(selectedRelationId ? .38 : 1));
            data.actives[vertex] = selected?2:!selectedRelationId&&nextActive>.3?1:0;
          }
        }
      }
      count.current = { vertices: skeletonVertices + vertexCount, edges: skeleton.length + detail.length };
      geometry.setDrawRange(0, vertexCount);
      drawn.current={skeleton,detail};
      for (const name of ['position', 'aAlpha', 'aActive']) {
        const attribute = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
        if (attribute) attribute.needsUpdate = true;
      }
    },
    counts: () => count.current.vertices,
    pick(point,accept) {
      const hits:RelationLineHit[]=[];
      const from=new THREE.Vector3(),to=new THREE.Vector3();
      const screen=(vector:THREE.Vector3,positions:Float32Array,offset:number)=>{
        vector.fromArray(positions,offset).project(viewCamera);
        if(vector.z< -1||vector.z>1)return false;
        vector.set((vector.x*.5+.5)*size.width,(-vector.y*.5+.5)*size.height,vector.z);
        return true;
      };
      function consider(edge:SpatialEdge,positions:Float32Array,offset:number){
        if(!screen(from,positions,offset)||!screen(to,positions,offset+3)||from.distanceToSquared(to)<1)return;
        const distanceSquared=segmentDistanceSquared(point,from,to);
        if(distanceSquared<81)hits.push({relationId:edge.relationId,renderId:edge.renderId,distanceSquared});
      }
      const {positions,alphas}=buffers.current;
      drawn.current.detail.forEach((edge,index)=>{
        if(!accept(edge.relationId,edge.renderId))return;
        for(let segment=0;segment<segments;segment++){
          const vertex=2*(index*segments+segment);
          if(Math.min(alphas[vertex]!,alphas[vertex+1]!)>.03)consider(edge,positions,vertex*3);
        }
      });
      const skeleton=skeletonArrays.current;
      drawn.current.skeleton.forEach((edge,index)=>{
        const offset=index*6;
        if(accept(edge.relationId,edge.renderId)&&Math.max(...skeleton.colors.subarray(offset,offset+3))>.08)
          consider(edge,skeleton.positions,offset);
      });
      return closestRelationLines(hits);
    },
  }), [adapter, camera, geometry, levels, materials, segments, size.height, size.width, skeletonGeometry, viewCamera]);

  return <>
    <lineSegments geometry={skeletonGeometry} material={skeletonMaterial} frustumCulled={false} renderOrder={1}/>
    {materials.map((material, index) => (
      <lineSegments key={index} geometry={geometry} material={material} frustumCulled={false} renderOrder={2}/>
    ))}
  </>;
});
