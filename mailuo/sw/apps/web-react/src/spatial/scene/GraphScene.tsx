import {useEffect,useLayoutEffect,useMemo,useRef} from 'react';
import {useFrame,useThree} from '@react-three/fiber';
import {ProjectionTransitions} from './projection-transitions.js';
import type {SpatialEdge, SpatialNode} from '../../../../../packages/spatial-engine/src/index.js';
import type {SpatialSceneProps} from '../contracts.js';
import type {Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import {sharedSpatialRuntime, type RuntimeNodeFrame, type SpatialRuntime} from '../runtime.js';
import {topicDirections} from './topic-curves.js';
import {TopicLinkField,type TopicLink} from './TopicLinkField.js';
import {NodeField, type NodeFieldHandle} from './NodeField.js';
import {AuthoredNodeField,type AuthoredNodeFieldHandle} from './AuthoredNodeField.js';
import {EdgeField, type EdgeFieldHandle} from './EdgeField.js';
import {AuthoredEdgeField,type AuthoredEdgeFieldHandle,type ResolvedAuthoredEdgeStyle} from './AuthoredEdgeField.js';

import {LayerPlanes,StemField} from './layers.js';
import {overheadFocus} from '../overhead-focus.js';
import {overheadLanding} from '../overhead.js';
import {OverheadPlanes} from './OverheadPlanes.js';
import {ReadingPlanes} from './ReadingPlanes.js';
import {spatialReading} from '../../preview-reading.js';
import {SelectionRing} from './SelectionRing.js';
import {ReadingLinkField} from './ReadingLinkField.js';
import {attentionFor} from '../attention.js';
import {editingPeerOpacity,isEditingPeer} from '../topic-readability.js';
import {focusedRoleGroups,previewRoleHub} from '../authored-edge-visibility.js';
import {readingOpacity,readingRings,spaceOpacity} from './reading-links.js';
import {useFirstRecordMaterials} from './useFirstRecordMaterials.js';

const lerp3 = (from: Vec3, to: Vec3, t: number): Vec3 => [
  from[0] + (to[0] - from[0]) * t,
  from[1] + (to[1] - from[1]) * t,
  from[2] + (to[2] - from[2]) * t,
];
const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const NO_AUTHORED_STYLES:ReadonlyMap<string,ResolvedAuthoredEdgeStyle>=new Map();

/** Scene root: camera stepping, semantic transitions, frame state and stats. */
export function GraphScene(props: SpatialSceneProps & { viewScopeId?:string;runtime?: SpatialRuntime; authoredEdgeRef?:{current:AuthoredEdgeFieldHandle|null} }) {
  const { projection, adapter, camera, quality, motion, reducedMotion, selectedId, hoveredId } = props;
  const fallbackRuntime = useMemo(() => sharedSpatialRuntime(), []);
  const runtime = props.runtime ?? fallbackRuntime;
  const nodeRef = useRef<NodeFieldHandle | null>(null);
  const authoredNodeRef=useRef<AuthoredNodeFieldHandle|null>(null);
  const edgeRef = useRef<EdgeFieldHandle | null>(null);
  const localAuthoredEdgeRef=useRef<AuthoredEdgeFieldHandle|null>(null);
  const authoredEdgeRef=props.authoredEdgeRef??localAuthoredEdgeRef;
  const readyRef = useRef(false);
  const transitions=useMemo(()=>new ProjectionTransitions(),[props.viewScopeId]);
  const cachedScope=useRef(props.viewScopeId);
  const directEdit=!!props.dormant||!!adapter.authoredLayers&&!props.readingContext;
  const statsRef = useRef({ samples: [] as { t: number; ms: number }[], longTasks: 0, lastPublish: 0, lastMetrics: 0 });
  const elapsedRef = useRef(0);
  const currentIds=useMemo(()=>new Set(projection.nodes.map(node=>node.renderId)),[projection.nodes]);
  const topicLinks=useMemo(()=>{
    const links:TopicLink[]=[];
    for(const node of projection.nodes){
      const parent=node.topic?.parentRenderId;
      if(parent&&currentIds.has(parent))links.push({parent,child:node.renderId});
    }
    return links;
  },[projection.nodes,currentIds]);
  const propsRef = useRef(props);
  propsRef.current = props;
  const nodeCache = useRef(new Map<string, SpatialNode>());
  const edgeCache = useRef(new Map<string, SpatialEdge>());
  const edgeIds=useMemo(()=>new Set(projection.edges.map(edge=>edge.renderId)),[projection.edges]);
  const focusSubject=props.readingContext?.scope==='focus'?props.readingContext.subjectRenderId:undefined;
  const roleGroups=useMemo(()=>focusSubject&&adapter.authoredEdgeStyles
    ?focusedRoleGroups(adapter.semanticGeometry?.edges??projection.edges,focusSubject,adapter.authoredEdgeStyles):undefined,
    [focusSubject,adapter.authoredEdgeStyles,adapter.semanticGeometry,projection.edges]);
  const relationBranches=useMemo(()=>{
    // A projected relation display has a shared hub; distinct displays of the same relation stay separate.
    const groups=new Map<string,SpatialEdge[]>(),byBranch=new Map<string,SpatialEdge[]>();
    for(const edge of projection.edges){
      const key=JSON.stringify([edge.relationId,edge.endpointRenderIds[0]]);
      const group=groups.get(key)??[];group.push(edge);groups.set(key,group);
    }
    for(const group of groups.values()){
      // An authored midpoint selects the display hub itself. Highlight both
      // segments of that occurrence without giving either branch priority.
      if(adapter.authoredLayers)byBranch.set(group[0]!.endpointRenderIds[0],group);
      for(const edge of group)byBranch.set(edge.renderId,group);
    }
    return byBranch;
  },[projection.edges,adapter.authoredLayers]);
  const decks=useMemo(()=>{
    const planes=adapter.readingPlanes;
    if(!planes?.[0]?.overhead||planes.length<2)return;
    return {byLayer:new Map(planes.map(p=>[p.id,p])),spacing:planes[0].corners[0][2]-planes[1].corners[0][2]};
  },[adapter.readingPlanes]);
  const layerOrder=useMemo(()=>new Map(projection.layers.map((layer,index)=>[layer.id,index])),[projection.layers]);
  const activeHubs=useMemo(()=>{
    const subject=(props.readingContext??adapter.editAttention)?.subjectRenderId;
    return new Set(projection.edges.filter(edge=>subject&&edge.endpointRenderIds[1]===subject).map(edge=>edge.endpointRenderIds[0]));
  },[projection.edges,props.readingContext,adapter.editAttention]);
  const directions=useMemo(()=>{
    if(!topicLinks.length||!adapter.editAttention?.subjectRenderId||props.readingContext)return;
    return topicDirections(topicLinks,adapter.editAttention.subjectRenderId,activeHubs,relationBranches);
  },[topicLinks,adapter.editAttention?.subjectRenderId,props.readingContext,activeHubs,relationBranches]);
  const crossLayerHubs=useMemo(()=>{
    const ids=new Set<string>();
    if(!adapter.readingPlanes)return ids;
    const byDisplay=new Map(projection.nodes.map(n=>[n.renderId,n.layerId]));
    for(const {endpointRenderIds:[hub,endpoint]} of projection.edges)
      if(byDisplay.get(hub)!==byDisplay.get(endpoint))ids.add(hub);
    return ids;
  },[adapter.readingPlanes,projection]);
  const relationEndpoints=useMemo(()=>{
    const participants=new Map<string,Set<string>>();
    for(const edge of projection.edges){
      const ids=participants.get(edge.relationId)??new Set<string>();
      for(const id of edge.endpointRenderIds)ids.add(id);
      participants.set(edge.relationId,ids);
    }
    return participants;
  },[projection.edges]);
  const { gl, size, invalidate } = useThree();

  useLayoutEffect(() => {
    runtime.reducedMotion = reducedMotion;
    runtime.camera = camera;
    runtime.setProjection(projection, adapter);
    // There is no earlier reading surface to transition from on first open.
    // Publish the authored layout and its hit targets at their actual weights.
    // Subsequent moves still interpolate from those weights.
    // An unrelated view cannot supply fading nodes or layer weights. A
    // concrete reading subject anchors the incoming view during its fade.
    const switched=cachedScope.current!==props.viewScopeId;
    const initialLayout=!!adapter.authoredLayers&&(!nodeCache.current.size||switched&&!propsRef.current.readingContext?.subjectRenderId);
    if(switched){
      cachedScope.current=props.viewScopeId;
      nodeCache.current.clear();
      edgeCache.current.clear();
    }
    transitions.setProjection(projection,currentIds,nodeCache.current.keys(),motion,directEdit||initialLayout,reducedMotion,performance.now());
    for (const node of projection.nodes) nodeCache.current.set(node.renderId, node);
    for (const edge of projection.edges) edgeCache.current.set(edge.renderId, edge);
    invalidate();
  }, [runtime, projection, adapter, camera, reducedMotion, motion, transitions, directEdit, invalidate, currentIds, props.viewScopeId]);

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

  useFrame((state, delta) => {
    const dragPositions=runtime.dragFrames.forFrame(projection);
    const demand=state.frameloop==='demand';
    // On first paint after sleep R3F reports the idle interval as delta.
    const waking=demand&&!runtime.continuing;
    const rawDelta=Math.min(1,Math.max(.0005,delta));
    const dt=Math.min(waking?1/60:.08,rawDelta);
    elapsedRef.current += dt;
    camera.update(dt);
    if (!readyRef.current) { readyRef.current = true; propsRef.current.onReady?.(); }

    transitions.stepTo(performance.now());
    let transitioning=false;
    // Exponential approaches have an infinite tail. Clamp to the exact
    // target within 0.0001, well below an 8-bit opacity increment.
    const settle=(value:number,target:number)=>{
      if(!demand)return value;
      if(Math.abs(value-target)<.0001)return target;
      transitioning=true;
      return value;
    };
    const frames = new Map<string, RuntimeNodeFrame>();
    const layerWeights = runtime.layerWeights;
    for (const layer of projection.layers) layerWeights.set(layer.id, settle(transitions.layerWeight(layer.id),layer.weightTarget));

    const researchLayerId = projection.layers.find(layer => layer.semanticLevel === 'research')?.id;
    const detailWeight=researchLayerId?(layerWeights.get(researchLayerId)??0):0;
    const selectedBranch=runtime.selectedRelationRenderId;
    const selectedEdges=selectedBranch?relationBranches.get(selectedBranch)
      :runtime.selectedRelationId?projection.edges.filter(edge=>edge.relationId===runtime.selectedRelationId):undefined;
    const selectedEndpoints=selectedEdges?.length?new Set(selectedEdges.flatMap(edge=>edge.endpointRenderIds)):
      runtime.selectedRelationId&&!selectedBranch?relationEndpoints.get(runtime.selectedRelationId):undefined;
    const selectedBranches=selectedEdges?new Set(selectedEdges.map(edge=>edge.renderId)):undefined;
    const hoveredBranch=runtime.hoveredBranchRenderId;
    const hoveredHub=hoveredBranch?relationBranches.get(hoveredBranch)?.[0]?.endpointRenderIds[0]:undefined;
    const roleHub=roleGroups&&!selectedBranches?.size?previewRoleHub(roleGroups,hoveredHub):undefined;
    const competing=roleGroups&&roleGroups.size>1?roleGroups:undefined;
    const researchCenter = projection.researchCenter ?? [0, 0, 0];
    const extraZoom = camera.getExtraZoom?.() ?? 1;
    const layerGain = 1 + (Math.min(1.8, Math.max(1, extraZoom)) - 1) * .65;
    const reading = propsRef.current.readingContext;
    const context=reading??adapter.editAttention;
    const spaceLayer=reading&&spatialReading(reading.scope)?layerOrder.get(reading.layerId):undefined;
    const cameraState = camera.getState();
    const overhead=reading?.scope==='overhead'?reading:undefined;
    const optics=runtime.overheadFocus;
    optics.clear();
    if(overhead&&decks){
      const depth=cameraState.readingDepth??decks.byLayer.get(overhead.layerId)?.corners[0][2]??0;
      for(const [id,plane] of decks.byLayer)
        optics.set(id,overheadFocus((depth-plane.corners[0][2])/decks.spacing));
    }
    const buildFrame = (node: SpatialNode): RuntimeNodeFrame | null => {
      const weight = settle(transitions.nodeWeight(node.renderId),currentIds.has(node.renderId)?1:0);
      // A lookup can replace every display ID, including the one for the
      // same record. Keep the reading subject while its neighbours fade in.
      const subject=reading?.subjectRenderId===node.renderId&&currentIds.has(node.renderId);
      if (weight <= .02&&!subject) return null;
      const expanded = subject?1:smooth(clamp01(weight));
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
      const editingPeer=isEditingPeer(node,attention,reading,adapter.editAttention);
      if(spaceLayer!==undefined&&!selected&&!relationEndpoint){
        const distance=overhead?0:Math.abs((layerOrder.get(node.layerId)??Infinity)-spaceLayer);
        opacity=expanded*spaceOpacity(distance,node.kind==='aggregate'?'aggregate':'record',
          !!reading?.subjectRenderId,attention,activeHubs.has(node.renderId),hovered);
        if(adapter.readingPlanes){
          // Keep the population of each lower plane legible without bringing
          // every incidental relation up to the same intensity as a route.
          if(node.kind==='record')opacity=Math.max(opacity,expanded*(distance<=1?.65:.55));
          if(node.kind==='aggregate'&&!hovered){
            if(crossLayerHubs.has(node.renderId))opacity=expanded*(activeHubs.has(node.renderId)?.12:.046);
            else if(distance&&!activeHubs.has(node.renderId))opacity*=.52;
          }
        }
      }else if(attention&&!selected&&!relationEndpoint){
        // Dim background branches at their shared hub, not at the selected
        // endpoint. Every original branch remains present and pickable.
        if(node.kind==='aggregate'){
          const incident=activeHubs.has(node.renderId);
          if(competing?.has(node.renderId)){
            // One opacity per junction keeps all spokes of a hyperedge together.
            // Even dimmed neighbours can be inspected directly on the canvas.
            opacity=expanded*(roleHub===node.renderId?1:(roleHub||selectedBranches?.size) ? .14 : .40);
          }else opacity=expanded*(incident?(context?.scope==='focus'?.85:.46):.13);
        }else if(hovered||attention==='subject')opacity=expanded;
        else if(attention==='context')opacity=editingPeer
          ?editingPeerOpacity(expanded,layerWeight):expanded*.36;
        else opacity=expanded*(attention==='route'?.91:.78);
      }
      // Only the subject and one exposed destination stay sharp throughout
      // the dive. A departing layer remains painted but cannot take input.
      const destination=overhead?.targetRenderIds.has(node.renderId);
      const pinned=destination||node.renderId===overhead?.subjectRenderId;
      const sharp=optics.get(node.layerId)?.sharp??1;
      if(overhead){
        if(node.kind==='aggregate'&&crossLayerHubs.has(node.renderId))opacity=0;
        else if(destination)opacity=expanded;
        else if(!pinned)opacity*=sharp;
      }
      const drag=dragPositions?.get(node.renderId);
      let position = drag??lerp3(node.anchorPosition, node.position, expanded);
      if(decks&&overhead&&pinned){
        const plane=decks.byLayer.get(node.layerId);
        if(plane)position=overheadLanding(position,plane,cameraState.readingDepth??position[2],decks.spacing);
      }
      let anchorPosition = drag??node.anchorPosition;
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
        visible: opacity > .02&&(!overhead||pinned||node.layerId===overhead.layerId&&sharp>.15),
        relationEndpoint,attention,editingPeer,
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
    if(demand&&transitioning)state.invalidate();
    runtime.continuing=transitioning||!!camera.isMoving?.();
    runtime.publishFrames(projection,frames);

    const pxPerWorld = (size.height || 900) / Math.max(.001, 2 * cameraState.distance * Math.tan((camera.camera.fov * Math.PI / 180) / 2));
    const allNodes=fadingNodes.length?[...projection.nodes,...fadingNodes]:projection.nodes;
    const selectedRender=propsRef.current.selectedNodeRenderId;
    const selectedRenders=propsRef.current.selectedNodeRenderIds;
    const foreground=overhead?allNodes.filter(node=>(frames.get(node.renderId)?.opacity??0)>0):allNodes;
    const nodes=selectedRenders?.size?foreground.map(node=>selectedRenders.has(node.renderId)?
      {...node,state:'selected' as const}:node.state==='selected'?{...node,state:'default' as const}:node):
      adapter.authoredLayers?foreground.map(node=>
        node.state==='selected'&&node.renderId!==selectedRender?{...node,state:'default' as const}:node):foreground;
    const styled=adapter.authoredNodeStyles?nodes.filter(node=>{
      const style=adapter.authoredNodeStyles?.get(node.renderId);
      return node.kind==='record'&&!!style&&(style.shape!==undefined||style.fill!==undefined||style.stroke!==undefined);
    }):[];
    const styledIds=new Set(styled.map(node=>node.renderId));
    nodeRef.current?.update(styled.length?nodes.filter(node=>!styledIds.has(node.renderId)):nodes, frames, quality, { pxPerWorld, zoom: cameraState.zoom, focusDepth: cameraState.distance, extraZoom, editing:!!adapter.authoredLayers&&!reading },propsRef.current.searchMatchRenderIds);
    const selectedStyles=selectedRenders?.size?selectedRenders:selectedRender?new Set([selectedRender]):undefined;
    authoredNodeRef.current?.update(styled,frames,{pxPerWorld,zoom:cameraState.zoom,focusDepth:cameraState.distance},selectedStyles,propsRef.current.searchMatchRenderIds);
    const drawn=adapter.semanticGeometry?.edges??projection.edges;
    const edges=fadingEdges.length?[...drawn,...fadingEdges]:drawn;
    const recordRenderIds=new Set(allNodes.filter(node=>node.kind==='record').map(node=>node.renderId));
    if(adapter.authoredLayers){
      // Restore relationship legibility only on the current reading layer.
      // Overhead optical handoffs retain their own attenuation.
      const relationAttention=context?.subjectRenderId&&context.layerId&&context.scope!=='overhead'
        ?{layerId:context.layerId,layerWeight:layerWeights.get(context.layerId)??0,activeHubs,
          ...((spatialReading(context.scope)||(!!reading&&!!adapter.readingPlanes))?{crossLayerHubs}: {})}:undefined;
      authoredEdgeRef.current?.update(edges,frames,selectedBranches,selectedBranch,recordRenderIds,roleHub,competing,relationAttention);
    }
    else edgeRef.current?.update(edges,frames,dt,elapsedRef.current,reducedMotion,detailWeight,selectedEndpoints?runtime.selectedRelationId:null,selectedEndpoints?selectedBranch:null);

    const stats = statsRef.current;
    const now = performance.now();
    // A sleep gap is not a slow frame. Keep diagnostics based on measured
    // render intervals instead of the capped simulation step above.
    if(waking)stats.samples.length=0;
    else stats.samples.push({ t: now, ms: rawDelta * 1000 });
    if (stats.samples.length > 180) stats.samples.shift();
    if (stats.samples.length>1 && now - stats.lastPublish > 500) {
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
  const rings=useMemo(()=>readingRings(accent),[accent]);
  const hoverRing=adapter.authoredLayers&&hoveredId&&hoveredId!==accent?.subjectRenderId&&hoveredId!==accent?.previousRenderId
    ?hoveredId:undefined;
  const preparing=useFirstRecordMaterials(!!props.dormant&&!!props.preparingFirstRecord);
  if(props.dormant&&!preparing)return null;
  return <group visible={!props.dormant}>
    {/* The primary outline belongs to the scene. Retarget its transform
        instead of discarding the final user of the WebGL program. */}
    <SelectionRing runtime={runtime} id={accent?.subjectRenderId} role="subject"/>
    {!preparing&&<>
      {[...rings].map(([id,role])=>role!=='subject'&&id!==hoverRing&&<SelectionRing key={id} runtime={runtime} id={id} role={role}/>)}
      {hoverRing&&<SelectionRing runtime={runtime} id={hoverRing} role="highlighted"/>}
      <OverheadPlanes planes={adapter.readingPlanes} adapter={adapter} reading={props.readingContext} runtime={runtime}/>
      <ReadingPlanes planes={props.readingContext?.scope==='overhead'?undefined:adapter.readingPlanes} current={props.readingContext?.layerId}/>
    </>}
    {/* Authored maps own their depth cues. The generated outline is only
        meaningful for the automatic semantic layout. */}
    {(preparing||!adapter.authoredLayers)&&
      <LayerPlanes adapter={adapter} layers={projection.layers} runtime={runtime} preparing={preparing}/>}
    {!preparing&&<StemField adapter={adapter} runtime={runtime} />}
    {!preparing&&!!topicLinks.length&&<TopicLinkField links={topicLinks} directions={directions} runtime={runtime} selected={props.selectedNodeRenderIds}/>}
    {preparing||adapter.authoredLayers
      ?<AuthoredEdgeField ref={authoredEdgeRef} styles={adapter.authoredEdgeStyles??NO_AUTHORED_STYLES} visibleRenderIds={edgeIds}/>
      :<EdgeField ref={edgeRef} adapter={adapter} quality={quality} camera={camera} />}
    {!preparing&&<ReadingLinkField readingContext={accent} rings={rings} highlightedRenderId={hoveredId} runtime={runtime} />}
    <NodeField ref={nodeRef} adapter={adapter} quality={quality} />
    {!preparing&&adapter.authoredNodeStyles&&<AuthoredNodeField ref={authoredNodeRef} adapter={adapter} styles={adapter.authoredNodeStyles}/>}
  </group>;
}
