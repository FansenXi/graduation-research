import {useEffect,useMemo,useRef} from 'react';
import type {PointerEvent as ReactPointerEvent} from 'react';
import {useFrame,useThree} from '@react-three/fiber';
import * as THREE from 'three';
import {TransitionCoordinator, type SpatialEdge, type SpatialNode} from '../../../../../packages/spatial-engine/src/index.js';
import type {SpatialSceneProps} from '../contracts.js';
import type {Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import {sharedSpatialRuntime, type RuntimeNodeFrame, type SpatialRuntime} from '../runtime.js';
import {isHitFocusEligible} from '../focus-layer.js';
import {NodeField, type NodeFieldHandle} from './NodeField.js';
import {AuthoredNodeField,type AuthoredNodeFieldHandle} from './AuthoredNodeField.js';
import {EdgeField, type EdgeFieldHandle} from './EdgeField.js';
import {AuthoredEdgeField,type AuthoredEdgeFieldHandle,type ResolvedAuthoredEdgeStyle} from './AuthoredEdgeField.js';

import {LayerPlanes,StemField} from './layers.js';
import {SelectionRing} from './SelectionRing.js';
import {ReadingLinkField} from './ReadingLinkField.js';
import {attentionFor} from '../attention.js';
import {readingOpacity} from './reading-links.js';
import {visualTokens} from '../visual-tokens.js';

const lerp3 = (from: Vec3, to: Vec3, t: number): Vec3 => [
  from[0] + (to[0] - from[0]) * t,
  from[1] + (to[1] - from[1]) * t,
  from[2] + (to[2] - from[2]) * t,
];
const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const NO_AUTHORED_STYLES:ReadonlyMap<string,ResolvedAuthoredEdgeStyle>=new Map();

/** Scene root: camera stepping, semantic transitions, frame state, pointer picking and stats. */
export function GraphScene(props: SpatialSceneProps & { runtime?: SpatialRuntime; authoredEdgeRef?:{current:AuthoredEdgeFieldHandle|null} }) {
  const { projection, adapter, camera, quality, motion, reducedMotion, selectedId, hoveredId } = props;
  const fallbackRuntime = useMemo(() => sharedSpatialRuntime(), []);
  const runtime = props.runtime ?? fallbackRuntime;
  const nodeRef = useRef<NodeFieldHandle | null>(null);
  const authoredNodeRef=useRef<AuthoredNodeFieldHandle|null>(null);
  const edgeRef = useRef<EdgeFieldHandle | null>(null);
  const localAuthoredEdgeRef=useRef<AuthoredEdgeFieldHandle|null>(null);
  const authoredEdgeRef=props.authoredEdgeRef??localAuthoredEdgeRef;
  const catchRef = useRef<THREE.Mesh | null>(null);
  const readyRef = useRef(false);
  const nodeTransitions = useMemo(() => new TransitionCoordinator({ tauMs: 260, reducedMotion }), []);
  const layerTransitions = useMemo(() => new TransitionCoordinator({ tauMs: 240, reducedMotion }), []);
  const statsRef = useRef({ samples: [] as { t: number; ms: number }[], longTasks: 0, lastPublish: 0, lastMetrics: 0 });
  const elapsedRef = useRef(0);
  const pointerRef = useRef({lastPick:0,lastId:null as string|null});
  const propsRef = useRef(props);
  propsRef.current = props;
  const nodeCache = useRef(new Map<string, SpatialNode>());
  const edgeCache = useRef(new Map<string, SpatialEdge>());
  const previousLevel = useRef('');
  const edgeIds=useMemo(()=>new Set(projection.edges.map(edge=>edge.renderId)),[projection.edges]);
  const nodesById=useMemo(()=>new Map(projection.nodes.map(node=>[node.renderId,node])),[projection.nodes]);
  const relationBranches=useMemo(()=>{
    // A projected relation display has a shared hub; distinct displays of the same relation stay separate.
    const groups=new Map<string,SpatialEdge[]>(),byBranch=new Map<string,SpatialEdge[]>();
    for(const edge of projection.edges){
      const key=JSON.stringify([edge.relationId,edge.endpointRenderIds[0]]);
      const group=groups.get(key)??[];group.push(edge);groups.set(key,group);
    }
    for(const group of groups.values())for(const edge of group)byBranch.set(edge.renderId,group);
    return byBranch;
  },[projection.edges]);
  const activeHubs=useMemo(()=>{
    const subject=(props.readingContext??adapter.editAttention)?.subjectRenderId;
    return new Set(projection.edges.filter(edge=>subject&&edge.endpointRenderIds[1]===subject).map(edge=>edge.endpointRenderIds[0]));
  },[projection.edges,props.readingContext,adapter.editAttention]);
  const relationEndpoints=useMemo(()=>{
    const participants=new Map<string,Set<string>>();
    for(const edge of projection.edges){
      const ids=participants.get(edge.relationId)??new Set<string>();
      for(const id of edge.endpointRenderIds)ids.add(id);
      participants.set(edge.relationId,ids);
    }
    return participants;
  },[projection.edges]);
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
    for (const edge of projection.edges) edgeCache.current.set(edge.renderId, edge);
    if (previousLevel.current !== projection.level) {
      // Entering expands gently, leaving retracts faster so the macro context returns promptly.
      const leaving = projection.level === 'overview' && previousLevel.current !== '';
      nodeTransitions.setOptions({tauMs: (leaving ? motion.detailExitMs * .22 : motion.detailEnterMs * .45)});
      previousLevel.current = projection.level;
    }
  }, [runtime, projection, adapter, camera, reducedMotion, motion.detailEnterMs, motion.detailExitMs, nodeTransitions, layerTransitions]);

  useEffect(()=>{
    runtime.pickRelation=(point,accept)=>adapter.authoredLayers
      ?authoredEdgeRef.current?.pick(point,accept)??[]
      :edgeRef.current?.pick(point,(id,renderId)=>edgeIds.has(renderId)&&accept(id))??[];
    return ()=>{runtime.pickRelation=null;};
  },[runtime,edgeIds,adapter.authoredLayers,authoredEdgeRef]);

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
      const node=nodesById.get(renderId);
      // Edit targets stay on the active layer. Preview allows explicit destinations
      // and the full overview allows inspection of every painted node.
      if(node?.kind==='aggregate')continue;
      const reading=propsRef.current.readingContext;
      if(reading?.scope!=='all'&&!isHitFocusEligible(node?.layerId??'',reading?.layerId??propsRef.current.focusLayerId)&&
        !(reading?.scope==='focus'&&reading.targetRenderIds.has(renderId)))continue;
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
    const frames = new Map<string, RuntimeNodeFrame>();
    const layerWeights = runtime.layerWeights;
    for (const layer of projection.layers) layerWeights.set(layer.id, layerTransitions.layerWeight(layer.id));

    const researchLayerId = projection.layers.find(layer => layer.semanticLevel === 'research')?.id;
    const detailWeight=researchLayerId?(layerWeights.get(researchLayerId)??0):0;
    const selectedBranch=runtime.selectedRelationRenderId;
    const selectedEdges=selectedBranch?relationBranches.get(selectedBranch)
      :runtime.selectedRelationId?projection.edges.filter(edge=>edge.relationId===runtime.selectedRelationId):undefined;
    const selectedEndpoints=selectedEdges?.length?new Set(selectedEdges.flatMap(edge=>edge.endpointRenderIds)):
      runtime.selectedRelationId&&!selectedBranch?relationEndpoints.get(runtime.selectedRelationId):undefined;
    const selectedBranches=selectedEdges?new Set(selectedEdges.map(edge=>edge.renderId)):undefined;
    const researchCenter = projection.researchCenter ?? [0, 0, 0];
    const extraZoom = camera.getExtraZoom?.() ?? 1;
    const layerGain = 1 + (Math.min(1.8, Math.max(1, extraZoom)) - 1) * .65;
    const reading = propsRef.current.readingContext;
    const context=reading??adapter.editAttention;
    const buildFrame = (node: SpatialNode): RuntimeNodeFrame | null => {
      const weight = nodeTransitions.nodeWeight(node.renderId);
      if (weight <= .02) return null;
      const expanded = smooth(clamp01(weight));
      const layerWeight = layerWeights.get(node.layerId) ?? 0;
      const selectedRenders=propsRef.current.selectedNodeRenderIds;
      const selected = selectedRenders?.size?selectedRenders.has(node.renderId):!adapter.authoredLayers&&selectedId !== null && node.entityId === selectedId;
      const hovered = hoveredId !== null && (node.renderId === hoveredId || node.entityId === hoveredId);
      const emphasized = node.entityId ? runtime.emphasizedIds.get(node.entityId) ?? 0 : 0;
      const emphasis = Math.max(node.emphasis, emphasized) + (hovered ? .3 : 0);
      let opacity = layerWeight * expanded;
      if (emphasized > 0) opacity = Math.max(opacity, emphasized * .85);
      const relationEndpoint=selectedEndpoints?.has(node.renderId);
      if (selected||relationEndpoint) opacity = Math.max(opacity, .92);
      // The route's source and direct participants stay readable on top of the receding layer.
      if (propsRef.current.focusContextRenderIds?.has(node.renderId)) opacity = Math.max(opacity, .85);
      // Reading preview: current layer untouched, direct targets legible, other layers recede.
      // Selection, relation endpoints and the route context stay exempt so reading never dims them.
      const readingExempt=selected||relationEndpoint||!!propsRef.current.focusContextRenderIds?.has(node.renderId);
      opacity = readingOpacity(opacity, node, readingExempt?undefined:reading);
      const attention=attentionFor(node.renderId,context);
      if(attention&&!selected&&!relationEndpoint){
        // Dim background branches at their shared hub, not at the selected
        // endpoint. Every original branch remains present and pickable.
        if(node.kind==='aggregate'){
          const incident=activeHubs.has(node.renderId);
          opacity=expanded*(incident?(context?.scope==='focus'?.85:.46):.13);
        }else if(hovered||attention==='subject')opacity=expanded;
        else if(attention==='context')opacity=expanded*.36;
        else opacity=expanded*(attention==='route'?.91:.78);
      }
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
        emphasis: Math.min(1, emphasis + (selected||relationEndpoint ? .4 : 0)),
        visible: opacity > .02,
        relationEndpoint,attention,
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
    const fadingEdges: SpatialEdge[] = [];
    for (const [renderId, edge] of edgeCache.current) {
      if(edgeIds.has(renderId))continue;
      if(edge.endpointRenderIds.some(endpoint=>!currentIds.has(endpoint))&&edge.endpointRenderIds.every(endpoint=>frames.has(endpoint)))fadingEdges.push(edge);
      else edgeCache.current.delete(renderId);
    }
    runtime.frames = frames;
    runtime.frameSerial++;

    const cameraState = camera.getState();
    const pxPerWorld = (size.height || 900) / Math.max(.001, 2 * cameraState.distance * Math.tan((camera.camera.fov * Math.PI / 180) / 2));
    const allNodes=fadingNodes.length?[...projection.nodes,...fadingNodes]:projection.nodes;
    const selectedRender=propsRef.current.selectedNodeRenderId;
    const selectedRenders=propsRef.current.selectedNodeRenderIds;
    const nodes=selectedRenders?.size?allNodes.map(node=>selectedRenders.has(node.renderId)?
      {...node,state:'selected' as const}:node.state==='selected'?{...node,state:'default' as const}:node):
      adapter.authoredLayers?allNodes.map(node=>
        node.state==='selected'&&node.renderId!==selectedRender?{...node,state:'default' as const}:node):allNodes;
    const styled=adapter.authoredNodeStyles?nodes.filter(node=>{
      const style=adapter.authoredNodeStyles?.get(node.renderId);
      return node.kind==='record'&&!!style&&(style.shape!==undefined||style.fill!==undefined||style.stroke!==undefined);
    }):[];
    const styledIds=new Set(styled.map(node=>node.renderId));
    nodeRef.current?.update(styled.length?nodes.filter(node=>!styledIds.has(node.renderId)):nodes, frames, quality, { pxPerWorld, zoom: cameraState.zoom, focusDepth: cameraState.distance, extraZoom },propsRef.current.searchMatchRenderIds);
    const selectedStyles=selectedRenders?.size?selectedRenders:selectedRender?new Set([selectedRender]):undefined;
    authoredNodeRef.current?.update(styled,frames,{pxPerWorld,zoom:cameraState.zoom,focusDepth:cameraState.distance},selectedStyles,propsRef.current.searchMatchRenderIds);
    const drawn=adapter.semanticGeometry?.edges??projection.edges;
    const edges=fadingEdges.length?[...drawn,...fadingEdges]:drawn;
    const recordRenderIds=new Set(allNodes.filter(node=>node.kind==='record').map(node=>node.renderId));
    if(adapter.authoredLayers)authoredEdgeRef.current?.update(edges,frames,selectedBranches,selectedBranch,recordRenderIds);
    else edgeRef.current?.update(edges,frames,dt,elapsedRef.current,reducedMotion,detailWeight,selectedEndpoints?runtime.selectedRelationId:null,selectedEndpoints?selectedBranch:null);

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
      runtime.metrics.nodes = nodeCounts.records+(authoredNodeRef.current?.counts()??0);
      runtime.metrics.edges = adapter.authoredLayers?authoredEdgeRef.current?.counts()??0:edgeRef.current?.counts()??0;
      runtime.metrics.drawCalls = frameCalls;
      runtime.metrics.triangles = frameTriangles;
      propsRef.current.onMetrics({ ...runtime.metrics });
    }
  }, -1000);

  const accent=props.readingContext??adapter.editAttention;
  return <>
    {accent?.subjectRenderId&&<SelectionRing runtime={runtime} id={accent.subjectRenderId}/>}
    {accent?.previousRenderId&&<SelectionRing runtime={runtime} id={accent.previousRenderId} previous/>}
    <color attach="background" args={[visualTokens.color.background]} />
    {!props.readingContext?.subjectRenderId&&props.readingContext?.scope!=='all'&&
      <LayerPlanes adapter={adapter} layers={projection.layers} runtime={runtime} />}
    <StemField adapter={adapter} runtime={runtime} />
    {adapter.authoredLayers
      ?<AuthoredEdgeField ref={authoredEdgeRef} styles={adapter.authoredEdgeStyles??NO_AUTHORED_STYLES} visibleRenderIds={edgeIds}/>
      :<EdgeField ref={edgeRef} adapter={adapter} quality={quality} camera={camera} />}
    <ReadingLinkField readingContext={props.readingContext??adapter.editAttention} runtime={runtime} />
    <NodeField ref={nodeRef} adapter={adapter} quality={quality} />
    {adapter.authoredNodeStyles&&<AuthoredNodeField ref={authoredNodeRef} adapter={adapter} styles={adapter.authoredNodeStyles}/>}
    <mesh ref={catchRef} visible={false} onPointerMove={onPointerMove} onPointerOut={() => { runtime.hoveredRenderId = null; propsRef.current.onHover(null); }}>
      <planeGeometry args={[1, 1]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  </>;
}
