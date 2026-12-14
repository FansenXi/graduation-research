import {forwardRef,useCallback,useEffect,useImperativeHandle,useMemo,useRef} from 'react';
import * as THREE from 'three';
import type {QualitySettings, SpatialAdapterResult} from '../contracts.js';
import type {SpatialNode, Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {RuntimeNodeFrame} from '../runtime.js';
import {resolveNodeToneColor} from '../../presentation.js';
import {visualTokens} from '../visual-tokens.js';
import {makeField, grow, type FieldBuffers} from './node-field-buffers.js';
import {shouldPaintStructuralMarker} from './node-markers.js';
import {EmptyField} from './empty-field.js';

export interface NodeFieldHandle {
  update: (nodes: SpatialNode[], frames: Map<string, RuntimeNodeFrame>, quality: QualitySettings, view: {pxPerWorld: number; zoom: number; focusDepth: number; extraZoom?: number}, searchMatches?:ReadonlySet<string>) => void;
  counts: () => {records: number; structural: number};
}

interface NodeFieldProps {
  adapter: SpatialAdapterResult;
  quality: QualitySettings;
}

const hexToRgb = (hex: string): [number, number, number] => {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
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
  if(!count)return count;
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
  const records=useMemo(()=>({current:makeField(recordBase,64)}),[recordBase]);
  const structural=useMemo(()=>({current:makeField(structuralBase,12)}),[structuralBase]);
  const counts = useRef({records: 0, structural: 0});
  const recordMesh = useRef<THREE.Mesh | null>(null);
  const structuralMesh = useRef<THREE.Mesh | null>(null);
  const recordEmpty=useMemo(()=>new EmptyField(),[]);
  const structuralEmpty=useMemo(()=>new EmptyField(),[]);
  const recordRendered=useCallback(()=>recordEmpty.afterRender(recordMesh.current),[recordEmpty]);
  const structuralRendered=useCallback(()=>structuralEmpty.afterRender(structuralMesh.current),[structuralEmpty]);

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
      const recordCount=writeField(records.current,recordNodes,frames,adapter,view,searchMatches);
      const structuralCount=writeField(structural.current,structuralNodes,frames,adapter,view);
      recordEmpty.update(recordMesh.current,recordCount);
      structuralEmpty.update(structuralMesh.current,structuralCount);
      counts.current={records:recordCount,structural:structuralCount};
    },
    counts: () => ({...counts.current}),
  }), [adapter, recordBase, structuralBase,recordEmpty,structuralEmpty]);

  return <>
    <mesh ref={recordMesh} geometry={records.current.geometry} material={records.current.material} onAfterRender={recordRendered} frustumCulled={false} renderOrder={1} />
    <mesh ref={structuralMesh} geometry={structural.current.geometry} material={structural.current.material} onAfterRender={structuralRendered} frustumCulled={false} renderOrder={1} />
  </>;
});
