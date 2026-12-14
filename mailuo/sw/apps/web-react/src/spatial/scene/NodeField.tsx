import {forwardRef,useEffect,useImperativeHandle,useMemo,useRef} from 'react';
import * as THREE from 'three';
import type {QualitySettings, SpatialAdapterResult} from '../contracts.js';
import type {SpatialNode, Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {RuntimeNodeFrame} from '../runtime.js';
import {resolveNodeToneColor} from '../../presentation.js';
import {visualTokens} from '../visual-tokens.js';
import {shouldPaintStructuralMarker} from './node-markers.js';

export interface NodeFieldHandle {
  update: (nodes: SpatialNode[], frames: Map<string, RuntimeNodeFrame>, quality: QualitySettings, view: {pxPerWorld: number; zoom: number; focusDepth: number; extraZoom?: number}, searchMatches?:ReadonlySet<string>) => void;
  counts: () => {records: number; structural: number};
}

interface NodeFieldProps {
  adapter: SpatialAdapterResult;
  quality: QualitySettings;
}

interface FieldBuffers {
  capacity: number;
  geometry: THREE.InstancedBufferGeometry;
  material: THREE.ShaderMaterial;
  offsets: THREE.InstancedBufferAttribute;
  scales: THREE.InstancedBufferAttribute;
  colors: THREE.InstancedBufferAttribute;
  opacities: THREE.InstancedBufferAttribute;
  emphasis: THREE.InstancedBufferAttribute;
  levels: THREE.InstancedBufferAttribute;
  highlight: THREE.InstancedBufferAttribute;
}

const hexToRgb = (hex: string): [number, number, number] => {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
};

const VERTEX_SHADER = `
  attribute vec3 aOffset;
  attribute float aScale;
  attribute vec3 aColor;
  attribute float aOpacity;
  attribute float aEmphasis;
  attribute float aSemanticLevel;
  attribute float aHighlight;
  uniform float uFocusDepth;
  varying vec3 vColor;
  varying float vOpacity;
  varying float vEmphasis;
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying float vHighlight;
  void main(){
    // Keep a roughly constant screen size: nodes on the near macro plane must not balloon
    // when the camera dives to the deeper research layer.
    vec4 baseView = modelViewMatrix * vec4(aOffset, 1.0);
    float viewDepth = max(-baseView.z, .01);
    float perspectiveFactor = viewDepth / max(uFocusDepth, .01);
    vec3 transformed = position * (aScale * perspectiveFactor) + aOffset;
    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
    vNormalView = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPosition.xyz);
    vColor = aColor;
    vOpacity = aOpacity;
    vEmphasis = aEmphasis;
    vHighlight = aHighlight;
    // Context nodes from a shallower layer can pass within ~2 units of the camera after a dive;
    // hide them instead of drawing screen-filling spheres.
    // Context nodes may pass near the camera after a dive; the active detail layer is what the user is
    // reading and must stay visible. aSemanticLevel>=2 identifies research records.
    float contextFade = smoothstep(3.4, 6.2, viewDepth);
    vOpacity *= mix(contextFade, 1.0, step(1.5, aSemanticLevel));
    if(aHighlight > 0.5) vOpacity = 1.0;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const FRAGMENT_SHADER = `
  varying vec3 vColor;
  varying float vOpacity;
  varying float vEmphasis;
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying float vHighlight;
  void main(){
    float facing = abs(dot(normalize(vNormalView), normalize(vViewDir)));
    float rim = pow(1.0 - facing, 2.4);
    vec3 warm = vec3(0.835, 0.722, 0.494);
    vec3 base = vColor * (0.30 + 0.70 * facing);
    base += vColor * rim * 0.18;
    vec3 color = mix(base, warm, clamp(vEmphasis, 0.0, 1.0) * 0.55);
    color += warm * rim * (0.10 + 0.85 * vEmphasis);
    if(vHighlight > 0.5) color = vColor;
    float alpha = vOpacity;
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(color, alpha);
  }
`;

const makeField = (geometry: THREE.BufferGeometry, capacity = 64): FieldBuffers => {
  const space = new THREE.InstancedBufferGeometry();
  if (geometry.index) space.setIndex(geometry.index.clone());
  space.setAttribute('position', geometry.getAttribute('position').clone());
  space.setAttribute('normal', geometry.getAttribute('normal')!.clone());
  const attribute = (size: number) => new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage);
  const offsets = attribute(3), scales = attribute(1), colors = attribute(3), opacities = attribute(1), emphasis = attribute(1), levels = attribute(1);
  space.setAttribute('aOffset', offsets);
  space.setAttribute('aScale', scales);
  space.setAttribute('aColor', colors);
  space.setAttribute('aOpacity', opacities);
  space.setAttribute('aEmphasis', emphasis);
  space.setAttribute('aSemanticLevel', levels);
  const highlight = attribute(1); space.setAttribute('aHighlight',highlight);
  space.instanceCount = 0;
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    uniforms: {uFocusDepth:{value:45}},
    // The depth-of-field pass needs geometry depth; transparent nodes still write it.
    depthWrite: true,
    depthTest: true,
  });
  return {capacity, geometry: space, material, offsets, scales, colors, opacities, emphasis, levels,highlight};
};

const grow = (field: FieldBuffers, needed: number, geometry: THREE.BufferGeometry): FieldBuffers => {
  if (needed <= field.capacity) return field;
  const capacity = Math.max(needed, Math.ceil(field.capacity * 1.6));
  field.geometry.dispose();
  field.material.dispose();
  return makeField(geometry, capacity);
};

function writeField(field: FieldBuffers, nodes: SpatialNode[], frames: Map<string, RuntimeNodeFrame>, adapter: SpatialAdapterResult, view: {pxPerWorld: number; zoom: number; focusDepth: number; extraZoom?: number},searchMatches?:ReadonlySet<string>) {
  const count = Math.min(nodes.length, field.capacity);
  for (let index = 0; index < count; index++) {
    const node = nodes[index]!;
    const frame = frames.get(node.renderId);
    const position: Vec3 = frame?.position ?? node.position;
    const visual = adapter.visuals.nodeTypes?.[node.visualType];
    const tone = visual?.tone ?? (node.kind === 'group' ? 'group' : node.kind === 'aggregate' ? 'aggregate' : node.kind === 'portal' ? 'portal' : 'unknown');
    const selected = node.state === 'selected';
    const match = node.kind==='record'&&!frame?.attention&&!!searchMatches?.has(node.renderId);
    const [red, green, blue] = hexToRgb(selected?'#ffca67':match?'#6d94bc':resolveNodeToneColor(tone, adapter.presentation));
    const related = node.state === 'related';
    const emphasis = Math.max(frame?.emphasis ?? 0, node.emphasis);
    const growth = .92 + .28 * Math.max(0, Math.min(1, (view.zoom - .5) / 1.6));
    let desiredPx = node.kind === 'group' ? 9 * growth
      : node.kind === 'aggregate' ? visualTokens.size.nodeAggregatePx
      : node.kind === 'portal' ? visualTokens.size.nodePortalPx
      : visualTokens.size.nodeBasePx * (visual?.size ?? 1) * growth;
    if(node.semanticLevel>=2) desiredPx*=1.65;
    const extraScale=1+((view.extraZoom??1)-1)*.8;
    if(node.semanticLevel>=2) desiredPx*=extraScale;
    if (selected) desiredPx = visualTokens.size.nodeSelectedPx;
    else if (related) desiredPx *= 1.12;
    if (node.reviewWeight < .7) desiredPx *= .94;
    const weight = frame?.weight ?? 1;
    let opacity = frame?.opacity ?? 1;
    if (node.state === 'dimmed'&&!frame?.relationEndpoint) opacity *= .48;
    if (selected) opacity = Math.min(1, opacity + .18);
    if(selected||match)opacity=1;
    field.offsets.setXYZ(index, position[0], position[1], position[2]);
    // Faded context nodes shrink so a dived camera is not blocked by the macro plane.
    const contextScale = .55 + .45 * Math.min(1, opacity);
    field.scales.setX(index, (desiredPx / Math.max(.5, view.pxPerWorld)) * (.9 + .2 * weight) * contextScale);
    field.colors.setXYZ(index, red, green, blue);
    field.opacities.setX(index, Math.max(0, Math.min(1, opacity)));
    field.emphasis.setX(index, Math.min(1, emphasis + (selected ? .45 : related ? .18 : 0)));
    field.levels.setX(index, node.semanticLevel);
    field.highlight.setX(index,selected||match?1:0);
  }
  field.geometry.instanceCount = count;
  field.offsets.needsUpdate = true;
  field.scales.needsUpdate = true;
  field.colors.needsUpdate = true;
  field.opacities.needsUpdate = true;
  field.emphasis.needsUpdate = true;
  field.levels.needsUpdate = true;
  field.highlight.needsUpdate = true;
  return count;
}

/**
 * GPU-instanced node fields. Two instanced meshes (records and group/portal markers) cover the
 * whole graph; fading-out nodes stay in the buffers until their expansion weight reaches zero.
 * Relation hubs are intentionally absent: their frames still drive branch endpoints, picking and
 * relation selection, but they are routing points rather than object nodes.
 */
export const NodeField = forwardRef<NodeFieldHandle, NodeFieldProps>(function NodeField({adapter, quality}, ref) {
  const recordBase = useMemo(() => new THREE.IcosahedronGeometry(1, 0), []);
  const structuralBase = useMemo(() => new THREE.BoxGeometry(1.6, 1.6, 1.6), []);
  const initialRecords=useMemo(()=>makeField(recordBase,64),[recordBase]);
  const initialStructural=useMemo(()=>makeField(structuralBase,12),[structuralBase]);
  const records=useRef(initialRecords);
  const structural=useRef(initialStructural);
  const counts = useRef({records: 0, structural: 0});
  const recordMesh = useRef<THREE.Mesh | null>(null);
  const structuralMesh = useRef<THREE.Mesh | null>(null);

  useEffect(() => () => {
    recordBase.dispose(); structuralBase.dispose();
    records.current.geometry.dispose(); records.current.material.dispose();
    structural.current.geometry.dispose(); structural.current.material.dispose();
  }, [recordBase, structuralBase]);

  useImperativeHandle(ref, () => ({
    update(nodes, frames, _quality, view,searchMatches) {
      const recordNodes = nodes.filter(node => node.kind === 'record');
      // Hubs keep their frames for branch endpoints, picking and relation selection, but no longer
      // paint the small box that read as an object node at every branch junction.
      const structuralNodes = nodes.filter(shouldPaintStructuralMarker);
      records.current.material.uniforms.uFocusDepth!.value = view.focusDepth;
      structural.current.material.uniforms.uFocusDepth!.value = view.focusDepth;
      const grownRecords = grow(records.current, recordNodes.length, recordBase);
      if (grownRecords !== records.current) {
        records.current = grownRecords;
        if (recordMesh.current) recordMesh.current.geometry = grownRecords.geometry;
      }
      const grownStructural = grow(structural.current, structuralNodes.length, structuralBase);
      if (grownStructural !== structural.current) {
        structural.current = grownStructural;
        if (structuralMesh.current) structuralMesh.current.geometry = grownStructural.geometry;
      }
      counts.current = {records: writeField(records.current, recordNodes, frames, adapter, view,searchMatches), structural: writeField(structural.current, structuralNodes, frames, adapter, view)};
    },
    counts: () => ({...counts.current}),
  }), [adapter, recordBase, structuralBase]);

  return <>
    <mesh ref={recordMesh} geometry={records.current.geometry} material={records.current.material} frustumCulled={false} renderOrder={1} />
    <mesh ref={structuralMesh} geometry={structural.current.geometry} material={structural.current.material} frustumCulled={false} renderOrder={1} />
  </>;
});
