import {useEffect,useMemo,useRef} from 'react';
import type {PointerEvent as ReactPointerEvent} from 'react';
import {useFrame,useThree} from '@react-three/fiber';
import * as THREE from 'three';
import {TransitionCoordinator, type SpatialEdge, type SpatialNode} from '../../../../../packages/spatial-engine/src/index.js';
import type {SpatialSceneProps} from '../contracts.js';
import type {Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import {sharedSpatialRuntime, type RuntimeNodeFrame, type SpatialRuntime} from '../runtime.js';
import {NodeField, type NodeFieldHandle} from './NodeField.js';
import {EdgeField, type EdgeFieldHandle} from './EdgeField.js';

import {LayerPlanes,StemField} from './layers.js';
import {visualTokens} from '../visual-tokens.js';

const lerp3 = (from: Vec3, to: Vec3, t: number): Vec3 => [
  from[0] + (to[0] - from[0]) * t,
  from[1] + (to[1] - from[1]) * t,
  from[2] + (to[2] - from[2]) * t,
];
const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** Scene root: camera stepping, semantic transitions, frame state, pointer picking and stats. */
export function GraphScene(props: SpatialSceneProps & { runtime?: SpatialRuntime }) {
  const { projection, adapter, camera, quality, motion, reducedMotion, selectedId, hoveredId } = props;
  const fallbackRuntime = useMemo(() => sharedSpatialRuntime(), []);
  const runtime = props.runtime ?? fallbackRuntime;
  const nodeRef = useRef<NodeFieldHandle | null>(null);
  const edgeRef = useRef<EdgeFieldHandle | null>(null);
  const catchRef = useRef<THREE.Mesh | null>(null);
  const readyRef = useRef(false);
  const nodeTransitions = useMemo(() => new TransitionCoordinator({ tauMs: 260, reducedMotion }), []);
  const layerTransitions = useMemo(() => new TransitionCoordinator({ tauMs: 240, reducedMotion }), []);
  const statsRef = useRef({ samples: [] as { t: number; ms: number }[], longTasks: 0, lastPublish: 0, lastMetrics: 0 });
  const elapsedRef = useRef(0);
  const pointerRef = useRef({ downX: 0, downY: 0, downAt: 0, lastPick: 0, lastId: null as string | null, lastTapAt: 0, lastTapId: null as string | null });
  const propsRef = useRef(props);
  propsRef.current = props;
  const nodeCache = useRef(new Map<string, SpatialNode>());
  const edgeCache = useRef(new Map<string, SpatialEdge>());
  const unionRef = useRef({ key: '', nodes: [] as SpatialNode[], edges: [] as SpatialEdge[] });
  const projectionKey = useRef('');
  const previousLevel = useRef('');
  const { gl, size } = useThree();

  useEffect(() => {
    nodeTransitions.setOptions({ tauMs: motion.detailEnterMs * .45, reducedMotion });
    layerTransitions.setOptions({ tauMs: motion.layerFadeMs, reducedMotion });
  }, [nodeTransitions, layerTransitions, motion.detailEnterMs, motion.layerFadeMs, reducedMotion]);

  useEffect(() => {
    runtime.reducedMotion = reducedMotion;
    runtime.camera = camera;
    runtime.setProjection(projection, adapter);
    const current = new Set(projection.nodes.map(node => node.renderId));
    for (const renderId of nodeCache.current.keys()) if (!current.has(renderId)) nodeTransitions.setNodeTarget(renderId, 0);
    for (const node of projection.nodes) { nodeTransitions.setNodeTarget(node.renderId, 1); nodeCache.current.set(node.renderId, node); }
    for (const layer of projection.layers) layerTransitions.setLayerTarget(layer.id, layer.weightTarget);
    const currentEdges = new Set(projection.edges.map(edge => edge.renderId));
    for (const edge of projection.edges) edgeCache.current.set(edge.renderId, edge);
    for (const renderId of edgeCache.current.keys()) if (!currentEdges.has(renderId) && !projection.edges.some(edge => edge.renderId === renderId)) {
      // Keep the cached edge for the retraction animation; it is dropped after endpoints reach zero.
    }
    projectionKey.current = projection.nodes.map(node => node.renderId).join('|');
    if (previousLevel.current !== projection.level) {
      // Entering expands gently, leaving retracts faster so the macro context returns promptly.
      const leaving = projection.level === 'overview' && previousLevel.current !== '';
      nodeTransitions.setOptions({tauMs: (leaving ? motion.detailExitMs * .22 : motion.detailEnterMs * .45)});
      previousLevel.current = projection.level;
    }
  }, [runtime, projection, adapter, camera, reducedMotion, motion.detailEnterMs, motion.detailExitMs, nodeTransitions, layerTransitions]);

  useEffect(() => {
    const previous = gl.info.autoReset;
    gl.info.autoReset = false;
    return () => { gl.info.autoReset = previous; };
  }, [gl]);

  useEffect(() => {
    if (typeof PerformanceObserver === 'undefined') return;
    let observer: PerformanceObserver | null = null;
    try {
      observer = new PerformanceObserver(list => { statsRef.current.longTasks += list.getEntries().length; });
      observer.observe({ entryTypes: ['longtask'] });
    } catch { /* unsupported */ }
    return () => observer?.disconnect();
  }, []);

  const pick = (offsetX: number, offsetY: number, limit = 16): string | null => {
    if (!runtime.projection) return null;
    const cam = camera.camera;
    let best: string | null = null;
    let bestDistance = limit * limit;
    const width = size.width || 1, height = size.height || 1;
    const point = new THREE.Vector3();
    for (const [renderId, frame] of runtime.frames) {
      if (!frame || frame.weight < .25 || frame.opacity < .18) continue;
      point.set(frame.position[0], frame.position[1], frame.position[2]).project(cam);
      if (point.z > 1 || point.z < -1) continue;
      const screenX = (point.x * .5 + .5) * width;
      const screenY = (-point.y * .5 + .5) * height;
      const dx = screenX - offsetX, dy = screenY - offsetY;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) { bestDistance = distance; best = renderId; }
    }
    return best;
  };

  const onPointerMove = (event: ReactPointerEvent<THREE.Mesh>) => {
    if (event.nativeEvent.buttons !== 0) return; // suppress hover feedback while panning
    const now = performance.now();
    if (now - pointerRef.current.lastPick < 40) return;
    pointerRef.current.lastPick = now;
    const found = pick(event.nativeEvent.offsetX, event.nativeEvent.offsetY);
    if (found !== pointerRef.current.lastId) {
      pointerRef.current.lastId = found;
      runtime.hoveredRenderId = found;
      propsRef.current.onHover(found);
    }
  };
  const onPointerDown = (event: ReactPointerEvent<THREE.Mesh>) => {
    pointerRef.current.downX = event.nativeEvent.offsetX;
    pointerRef.current.downY = event.nativeEvent.offsetY;
    pointerRef.current.downAt = performance.now();
  };
  const onPointerUp = (event: ReactPointerEvent<THREE.Mesh>) => {
    const pointer = pointerRef.current;
    const dx = event.nativeEvent.offsetX - pointer.downX;
    const dy = event.nativeEvent.offsetY - pointer.downY;
    const elapsed = performance.now() - pointer.downAt;
    if (Math.hypot(dx, dy) > 4 || elapsed > 520) return;
    const found = pick(event.nativeEvent.offsetX, event.nativeEvent.offsetY);
    if (!found) return;
    const now = performance.now();
    if (pointer.lastTapId === found && now - pointer.lastTapAt < 340) {
      pointer.lastTapId = null;
      propsRef.current.onDoubleSelect(found);
    } else {
      pointer.lastTapId = found;
      pointer.lastTapAt = now;
      propsRef.current.onSelect(found);
    }
  };

  useFrame((_state, delta) => {
    const rawDelta = Math.min(1, Math.max(.0005, delta));
    const dt = Math.min(.08, rawDelta);
    elapsedRef.current += dt;
    camera.update(dt);
    if (!readyRef.current) { readyRef.current = true; propsRef.current.onReady?.(); }

    const catchMesh = catchRef.current;
    if (catchMesh) {
      const cam = camera.camera;
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
      catchMesh.position.copy(cam.position).addScaledVector(forward, 1);
      catchMesh.quaternion.copy(cam.quaternion);
      const halfHeight = Math.tan((cam.fov * Math.PI / 180) / 2);
      catchMesh.scale.set(halfHeight * cam.aspect * 2.1, halfHeight * 2.1, 1);
    }

    nodeTransitions.step(dt * 1000);
    layerTransitions.step(dt * 1000);
    const currentIds = new Set(projection.nodes.map(node => node.renderId));
    const currentLevel = projection.level;
    const frames = new Map<string, RuntimeNodeFrame>();
    const layerWeights = runtime.layerWeights;
    for (const layer of projection.layers) layerWeights.set(layer.id, layerTransitions.layerWeight(layer.id));

    const researchLayerId = projection.layers.find(layer => layer.semanticLevel === 'research')?.id;
    const researchCenter = projection.researchCenter ?? [0, 0, 0];
    const extraZoom = camera.getExtraZoom?.() ?? 1;
    const layerGain = 1 + (Math.min(1.8, Math.max(1, extraZoom)) - 1) * .65;
    const buildFrame = (node: SpatialNode): RuntimeNodeFrame | null => {
      const weight = nodeTransitions.nodeWeight(node.renderId);
      if (weight <= .02) return null;
      const expanded = smooth(clamp01(weight));
      const layerWeight = layerWeights.get(node.layerId) ?? 0;
      const selected = selectedId !== null && node.entityId === selectedId;
      const hovered = hoveredId !== null && (node.renderId === hoveredId || node.entityId === hoveredId);
      const emphasized = node.entityId ? runtime.emphasizedIds.get(node.entityId) ?? 0 : 0;
      const emphasis = Math.max(node.emphasis, emphasized) + (hovered ? .3 : 0);
      let opacity = layerWeight * expanded;
      if (emphasized > 0) opacity = Math.max(opacity, emphasized * .85);
      if (selected) opacity = Math.max(opacity, .92);
      if (node.state === 'dimmed' && !hovered && !selected) opacity *= .48;
      let position = lerp3(node.anchorPosition, node.position, expanded);
      let anchorPosition = node.anchorPosition;
      if(layerGain>1.001&&researchLayerId&&node.layerId===researchLayerId){
        const [cx,cy,cz]=researchCenter;
        position=[cx+(position[0]-cx)*layerGain,cy+(position[1]-cy)*layerGain,cz+(position[2]-cz)*layerGain];
        anchorPosition=[cx+(anchorPosition[0]-cx)*layerGain,cy+(anchorPosition[1]-cy)*layerGain,cz+(anchorPosition[2]-cz)*layerGain];
      }
      return {
        position,
        anchorPosition,
        weight: expanded,
        opacity: clamp01(opacity),
        emphasis: Math.min(1, emphasis + (selected ? .4 : 0)),
        visible: opacity > .02,
      };
    };

    for (const node of projection.nodes) {
      const frame = buildFrame(node);
      if (frame) frames.set(node.renderId, frame);
    }
    const fadingNodes: SpatialNode[] = [];
    for (const [renderId, node] of nodeCache.current) {
      if (currentIds.has(renderId)) continue;
      const frame = buildFrame(node);
      if (frame) { frames.set(renderId, frame); fadingNodes.push(node); continue; }
      nodeCache.current.delete(renderId);
    }
    // Drop cached edges whose endpoints are fully gone from the frame state.
    for (const [renderId, edge] of edgeCache.current) {
      const exists = projection.edges.some(candidate => candidate.renderId === renderId);
      if (exists) continue;
      const visible = edge.endpointRenderIds.every(endpoint => frames.has(endpoint));
      if (!visible) edgeCache.current.delete(renderId);
    }
    const fadingEdges: SpatialEdge[] = [];
    for (const [renderId, edge] of edgeCache.current) {
      if (projection.edges.some(candidate => candidate.renderId === renderId)) continue;
      if (edge.endpointRenderIds.every(endpoint => frames.has(endpoint))) fadingEdges.push(edge);
    }
    const unionKey = `${projectionKey.current}|${fadingNodes.map(node => node.renderId).join(',')}|${fadingEdges.map(edge => edge.renderId).join(',')}|${currentLevel}`;
    if (unionRef.current.key !== unionKey) {
      unionRef.current = {
        key: unionKey,
        nodes: [...projection.nodes, ...fadingNodes],
        edges: [...projection.edges, ...fadingEdges],
      };
    }
    runtime.frames = frames;
    runtime.frameSerial++;
    runtime.metrics.labels = quality.maxLabels;

    const cameraState = camera.getState();
    const pxPerWorld = (size.height || 900) / Math.max(.001, 2 * cameraState.distance * Math.tan((camera.camera.fov * Math.PI / 180) / 2));
    nodeRef.current?.update(unionRef.current.nodes, frames, quality, { pxPerWorld, zoom: cameraState.zoom, focusDepth: cameraState.distance, extraZoom });
    edgeRef.current?.update(unionRef.current.edges, frames, dt, elapsedRef.current, reducedMotion);

    const stats = statsRef.current;
    const now = performance.now();
    stats.samples.push({ t: now, ms: rawDelta * 1000 });
    if (stats.samples.length > 180) stats.samples.shift();
    if (now - stats.lastPublish > 500) {
      stats.lastPublish = now;
      const sorted = stats.samples.map(sample => sample.ms).sort((a, b) => a - b);
      const pickRatio = (ratio: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))]! : 0;
      const span = stats.samples.length > 1 ? stats.samples[stats.samples.length - 1]!.t - stats.samples[0]!.t : 1;
      runtime.stats = {
        fps: (stats.samples.length - 1) / Math.max(.001, span / 1000),
        p50: pickRatio(.5), p95: pickRatio(.95), max: sorted[sorted.length - 1] ?? 0,
        longTasks: stats.longTasks, frames: stats.samples.length, sampleMs: span,
      };
      propsRef.current.onFrameStats(runtime.stats);
    }
    // Read accumulated counters every frame (autoReset=false includes every pass), then reset.
    const frameCalls = gl.info.render.calls;
    const frameTriangles = gl.info.render.triangles;
    gl.info.reset();
    if (now - stats.lastMetrics > 700) {
      stats.lastMetrics = now;
      const nodeCounts = nodeRef.current?.counts() ?? { records: 0, structural: 0 };
      runtime.metrics.nodes = nodeCounts.records;
      runtime.metrics.edges = edgeRef.current?.counts() ?? 0;
      runtime.metrics.drawCalls = frameCalls;
      runtime.metrics.triangles = frameTriangles;
      propsRef.current.onMetrics({ ...runtime.metrics });
    }
  }, -1000);

  return <>
    <color attach="background" args={[visualTokens.color.background]} />
    <LayerPlanes adapter={adapter} layers={projection.layers} runtime={runtime} />
    <StemField adapter={adapter} runtime={runtime} />
    <EdgeField ref={edgeRef} adapter={adapter} quality={quality} camera={camera} />
    <NodeField ref={nodeRef} adapter={adapter} quality={quality} />
    <mesh ref={catchRef} visible={false} onPointerMove={onPointerMove} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerOut={() => { runtime.hoveredRenderId = null; propsRef.current.onHover(null); }}>
      <planeGeometry args={[1, 1]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  </>;
}
