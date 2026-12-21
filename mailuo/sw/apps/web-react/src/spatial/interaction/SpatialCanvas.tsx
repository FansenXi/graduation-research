import {useIllustration} from './useIllustration';
import {publishCanvasFrame} from '../canvas-frames';
import './drag-target.css';
import {dragProjector} from '../drag-preview.js';
import {semanticHits} from '../../authored-edge-semantics.js';
import {Component, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {Canvas, useFrame} from '@react-three/fiber';
import {PerspectiveCamera,Plane,Raycaster,Vector2,Vector3} from 'three';
import type {Camera,Scene,WebGLRenderer} from 'three';
import {distanceForSemanticZoom} from '../../../../../packages/spatial-engine/src/index.js';
import type {Bounds3,Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {
  CameraStateSnapshot, CanvasNodeDrag, FrameStats, LabelRecord, MotionConfig, QualitySettings,
  ReadingContext, SceneMetrics, SpatialAdapterResult, SpatialCanvasProps, SpatialDebugApi, SpatialHandle,
  SpatialRuntimeSnapshot,
} from '../contracts.js';
import {motionStore, useMotionConfig, useReducedMotion} from '../motion-config.js';
import {qualitySettings} from '../quality.js';
import {resetSharedSpatialRuntime} from '../runtime.js';
import type {SpatialRuntime} from '../runtime.js';
import {visualTokens} from '../visual-tokens.js';
import {GraphScene} from '../scene/GraphScene.js';
import {CameraRig} from './CameraRig.js';
import {readingTargetAt} from './reading-targets.js';
import {contentChangeFrame,editingFrame,stackFrame} from './stack-frame.js';
import {PREVIEW_TRAVEL} from '../overhead-focus.js';
import {spaceZoomRatio,layerTravelFraction,rewindLayerTravel} from './space-zoom.js';
import {attachGestures} from './gestures.js';
import {wheelDeparture,type WheelReadingFrame} from '../../wheel-route.js';
import type {GestureHandle} from './gestures.js';
import {FrameMeter, observeLongTasks} from './frame-stats.js';
import {titleContainsPoint} from './label-placement.js';
import {EDIT_REVEAL_INSETS,EDIT_TOPIC_GUTTER,LabelLayer,selectedTitleMargin} from './LabelLayer.js';
import {controlRects} from './label-placement.js';
import {AuthoredEdgeLabels} from './AuthoredEdgeLabels.js';
import {relationPairs} from './relation-pairs.js';
import type {AuthoredEdgeFieldHandle} from '../scene/AuthoredEdgeField.js';
import type {ScreenPositionEntry,ScreenPositionTable} from './LabelLayer.js';
import {SpatialHud} from './SpatialHud.js';
import {DebugPanel} from './DebugPanel.js';
import {SpatialNavigator} from './navigation.js';
import {screenToLayer3D} from '../../canvas-node-coordinates.js';
import {visibleAuthoredBranches} from '../authored-edge-visibility.js';
import {isHitFocusEligible} from '../focus-layer.js';
import {focusReadingAdapter,READING_DISTANCE,READING_PITCH} from '../reading-layout.js';
import {readingOrbitLimits,readingStop,type ReadingViewport} from '../pyramid.js';
import {layeredReading,spatialReading,overviewReading,type LayeredScope} from '../../preview-reading.js';
import {resolveScreenAnchor} from '../anchor.js';
import {captureCanvasPng} from '../canvas-png.js';

const CAMERA_FOV=40;
const CAMERA_NEAR=.1;
const CAMERA_FAR=600;
const STATS_PUBLISH_MS=1000;
const SEMANTIC_PUBLISH_MS=140;
const SEMANTIC_PUBLISH_RATIO=.015;
const DEFAULT_INSPECTOR_WIDTH=360;
const DEFAULT_BOTTOM_PANEL_RATIO=.42;
/** Reading preview: a tap this close to a real focus-layer node centre picks that node. */
const READING_TAP_CENTER_RADIUS_PX=9;
const FOREGROUND_OPACITY=.18;

const clamp=(value:number,min:number,max:number)=>value<min?min:value>max?max:value;

// Reserve room for perspective across the layer depth as well as the planar
// extent; otherwise the nearest layer can fall outside the fitted viewport.
function authoredFitBounds(bounds:Bounds3):Bounds3{
  const reserve=(bounds.max[2]-bounds.min[2])*.225;
  return {...bounds,min:[bounds.min[0]-reserve,bounds.min[1]-reserve,bounds.min[2]],
    max:[bounds.max[0]+reserve,bounds.max[1]+reserve,bounds.max[2]]};
}

/** Frame the actual 3D stack in edit mode. Project along the tilted camera
 * basis first, then solve the horizontal and vertical FOV constraints at
 * each marker's own depth. The authored world positions stay untouched. */
function fitCanvas(rig:CameraRig,adapter:SpatialAdapterResult,duration:number,space=false){
  const bounds=adapter.macroBounds;
  if(!bounds)return;
  if(adapter.authoredLayers&&(space||!rig.isReadingView())){
    const points=adapter.projection.nodes.filter(node=>node.kind==='record').map(node=>node.position);
    const frame=stackFrame(points,rig.camera.fov,rig.element.clientHeight,rig.getVisibleViewport());
    if(frame){
      const {target,pitch,distance}=frame;
      rig.restore({...rig.snapshot(),target,yaw:0,pitch,distance,fitDistance:distance,extraZoom:1},duration);
      return frame;
    }
  }
  const topics=adapter.authoredLayers&&!space&&!rig.isReadingView()&&adapter.projection.nodes.some(node=>node.kind==='record'&&node.topic?.parentRenderId);
  rig.fitBounds(adapter.authoredLayers?authoredFitBounds(bounds):bounds,{duration,padding:adapter.authoredLayers?1.3:undefined,
    horizontalInset:topics?EDIT_TOPIC_GUTTER:undefined});
}

// Visit the rest of the active layer only if revealing a topic needs
// a pan. Do not allocate a second list of projected positions.
function* layerMarkers(scene:SpatialAdapterResult,layer:string){
  for(const node of scene.projection.nodes){
    if(node.kind==='record'&&node.layerId===layer)yield node.position;
  }
}

// Direct participants and neighbouring topics take priority over unrelated
// markers. Only use occurrences that made it into this layer's projection.
function* occurrencePeers(scene:SpatialAdapterResult,layer:string,subject:string){
  const attention=scene.editAttention;
  const local=attention?.subjectRenderId===subject?attention.localRenderIds:undefined;
  for(const linked of [true,false]){
    if(linked&&!local)continue;
    for(const node of scene.projection.nodes){
      if(node.kind==='record'&&node.layerId===layer&&node.renderId!==subject&&
        !!local?.has(node.renderId)===linked)yield node.position;
    }
  }
}

function openWorkspace(rig:CameraRig,adapter:SpatialAdapterResult,layerId?:string|null,selected?:string|null){
  const stack=fitCanvas(rig,adapter,0);
  if(!adapter.authoredLayers)return;
  const records=adapter.projection.nodes.filter(n=>n.kind==='record');
  const active=records.filter(n=>n.layerId===layerId);
  const subject=active.find(n=>n.renderId===selected);
  const frame=editingFrame(active.map(n=>n.position),point=>rig.projectToScreen(point),
    rig.element.clientHeight/(2*Math.tan(rig.camera.fov*Math.PI/360)),rig.getVisibleViewport(),
    stack?.pitch??0,subject?.position);
  if(frame)rig.restore({...rig.snapshot(),...frame,yaw:0,fitDistance:frame.distance,extraZoom:1},0);
  else if(subject)rig.revealOutside(subject.position,controlRects(rig.element,false));
}

function emptyFrameStats():FrameStats{
  return {fps:0,p50:0,p95:0,max:0,longTasks:0,frames:0,sampleMs:0};
}

function emptyCameraState():CameraStateSnapshot{
  return {position:[0,0,60],target:[0,0,0],distance:60,yaw:0,pitch:.14,zoom:.52,fitDistance:60};
}

function entityForRenderId(renderId:string,map:Map<string,string|undefined>):string|undefined{
  const mapped=map.get(renderId);
  if(mapped)return mapped;
  if(renderId.startsWith('record:'))return renderId.slice('record:'.length);
  if(renderId.startsWith('portal:'))return renderId.slice('portal:'.length);
  if(renderId.startsWith('aggregate:'))return undefined;
  return renderId;
}

interface PendingDetailFocus {recordId?:string;entryMacroId?:string;distance:number;}
/** Extra diagnostic fields on top of the shared snapshot contract (used by acceptance / debug tooling). */
interface SpatialDebugExtras {
  viewOffset:{x:number;y:number;width:number;height:number}|null;
  viewOffsetPixels:{x:number;y:number}|null;
  animating:boolean;
  projectionLevel:string|null;
  viewport:{width:number;height:number};
  /** Number of SpatialRuntime frames, including nodes fading out after leaving a layer. */
  sceneFrameCount:number;
}
type DebugSnapshot=SpatialRuntimeSnapshot&SpatialDebugExtras;

/** Catches renderer initialisation errors and presents a retryable 3D fault. */
class CanvasErrorBoundary extends Component<{onError:(reason:string)=>void;children:ReactNode},{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(error:unknown):void{
    this.props.onError(`三维渲染初始化失败：${error instanceof Error?error.message:String(error)}`);
  }
  render():ReactNode{return this.state.failed?null:this.props.children;}
}

interface SceneBridgeProps extends Pick<SpatialCanvasProps,'viewScopeId'|'dormant'|'preparingFirstRecord'|'selectedRelationId'|'selectedRelationRenderId'|'level'|'semanticZoom'> {
  captureIllustration?:(()=>void)|undefined;
  illustrationAdapter?:SpatialAdapterResult|undefined;
  // DOM overlays read these inputs when the next frame is published.
  roleSelectionEnabled:boolean;
  labelFocusIds?:ReadonlySet<string>;
  runtime: SpatialRuntime;
  rig:CameraRig;
  adapter:SpatialAdapterResult;
  selectedNodeRenderId?:string|null;
  selectedNodeRenderIds?:ReadonlySet<string>;
  searchMatchRenderIds?:ReadonlySet<string>;
  focusLayerId?:string|null;
  focusContextRenderIds?:ReadonlySet<string>;
  readingContext?:ReadingContext;
  authoredEdgeRef:{current:AuthoredEdgeFieldHandle|null};
  quality:QualitySettings;
  motion:MotionConfig;
  reducedMotion:boolean;
  selectedId:string|null;
  hoveredRenderId:string|null;
  viewOffset:{x:number;y:number}|null;
  onFrame:(dtSeconds:number,scene:SpatialAdapterResult)=>boolean;
  onFrameStats:(stats:FrameStats)=>void;
  onMetrics:(metrics:SceneMetrics)=>void;
}

/**
 * Lives inside `<Canvas>`: translates GraphScene callbacks, and guarantees the camera is stepped exactly
 * once per frame. The priority is *negative* on purpose: a positive-priority `useFrame` would switch R3F
 * into manual rendering mode (only the post-processing composer would draw, leaving the lite tier blank).
 * GraphScene steps the camera first at -1000; this bridge only steps when it did not.
 */
function SceneBridge(props:SceneBridgeProps){
  const {rig,onFrame}=props;
  const seenSerial=useRef(rig.updateSerial);
  // Commit selection in the same root as the projection that consumes it.
  // A DOM-only rerender (for example a closed popup) must not wake a stale
  // scene while R3F is still reconciling its replacement.
  useLayoutEffect(()=>{
    const {runtime,selectedId}=props;
    runtime.selectedRenderId=selectedId?.startsWith('group:')?selectedId:selectedId?`record:${selectedId}`:null;
    runtime.selectedRelationId=props.selectedRelationId??null;
    runtime.selectedRelationRenderId=props.selectedRelationRenderId??null;
    runtime.requestFrame();
  });
  useFrame((state,delta)=>{
    const dt=Math.min(Math.max(delta||0,0),.1);
    if(rig.updateSerial===seenSerial.current)rig.update(dt);
    seenSerial.current=rig.updateSerial;
    if(props.dormant||!onFrame(dt,props.adapter))return;
    const continuous=state.frameloop==='always'||(!!props.readingContext&&props.runtime.continuing);
    props.runtime.overlays.render(performance.now(),continuous);
    props.captureIllustration?.();
  },-800);
  return <GraphScene viewScopeId={props.viewScopeId} dormant={props.dormant} preparingFirstRecord={props.preparingFirstRecord}
    runtime={props.runtime}
    projection={props.adapter.projection}
    adapter={props.illustrationAdapter??props.adapter}
    selectedNodeRenderId={props.selectedNodeRenderId}
    selectedNodeRenderIds={props.selectedNodeRenderIds}
    searchMatchRenderIds={props.searchMatchRenderIds}
    focusLayerId={props.focusLayerId}
    focusContextRenderIds={props.focusContextRenderIds}
    readingContext={props.readingContext}
    authoredEdgeRef={props.authoredEdgeRef}
    camera={rig}
    quality={props.quality}
    motion={props.motion}
    reducedMotion={props.reducedMotion}
    selectedId={props.selectedId}
    hoveredId={props.hoveredRenderId}
    viewOffset={props.viewOffset}
    onFrameStats={props.onFrameStats}
    onMetrics={props.onMetrics}
  />;
}

// Pointer gestures and camera motion invalidate the runtime independently.
// Changes to the scene or imperative overlay inputs cross this boundary.
const CommittedScene=memo(SceneBridge);

/**
 * R3F shell for the spatial workspace.
 *
 * Owns the camera rig lifecycle, DOM gesture binding, the label overlay, the HUD / debug panel, the
 * semantic-level hysteresis, cross-scale navigation glue and the public imperative handle + `window.__spatialDebug`
 * contract. The scene package renders the WebGL content inside the same `<Canvas>` and receives this rig's
 * camera instance, so R3F picking, post-processing and the camera stay consistent.
 */
export function SpatialCanvas(props:SpatialCanvasProps){
  const containerRef=useRef<HTMLDivElement|null>(null);
  const propsRef=useRef(props);
  propsRef.current=props;

  // The one camera instance shared by R3F and the rig.
  const cameraInstance=useMemo(()=>new PerspectiveCamera(CAMERA_FOV,1,CAMERA_NEAR,CAMERA_FAR),[]);
  const runtime=useMemo<SpatialRuntime>(()=>{
    const created=resetSharedSpatialRuntime(props.reducedMotion);
    if(typeof window!=='undefined'){
      const guides=new URLSearchParams(window.location.search).get('guides');
      created.showGuides=guides!=='0';
    }
    return created;
  },[]);
  const runtimeRef=useRef(runtime);
  runtimeRef.current=runtime;
  const meterRef=useRef<FrameMeter|null>(null);
  if(!meterRef.current)meterRef.current=new FrameMeter();

  // Live motion config: the debug panel writes the store, so the store is the single source of truth.
  const storeMotion=useMotionConfig();
  const osReducedMotion=useReducedMotion();
  const motionRef=useRef<MotionConfig>(storeMotion);
  motionRef.current=storeMotion;

  const [rig,setRig]=useState<CameraRig|null>(null);
  const rigRef=useRef<CameraRig|null>(null);
  const glRef=useRef<WebGLRenderer|null>(null);
  const renderSceneRef=useRef<{scene:Scene;camera:Camera}|null>(null);
  const detachContextEvents=useRef<(()=>void)|undefined>(undefined);
  const gesturesRef=useRef<GestureHandle|null>(null);
  const debugApiRef=useRef<SpatialDebugApi|null>(null);
  const probeRef=useRef<((x:number,y:number)=>{renderId:string|null;blocked:boolean;lines:string[];focusedLines:string[]})|null>(null);
  const adapterRef=useRef<SpatialAdapterResult|null>(null);
  const authoredEdgeRef=useRef<AuthoredEdgeFieldHandle|null>(null);
  const renderIdToEntityRef=useRef(new Map<string,string|undefined>());
  const screenPositionsRef=useRef<ScreenPositionTable>(new Map());
  const draggedTitle=useRef<ScreenPositionEntry|undefined>(undefined);
  useLayoutEffect(()=>{draggedTitle.current=undefined;},[props.viewScopeId,!!props.nodeDrag]);
  const labelsRef=useRef<Map<string,LabelRecord>|null>(null);
  labelsRef.current=props.adapter.labels;
  const visibleLabelsRef=useRef(0);
  const sceneStatsRef=useRef<FrameStats|null>(null);
  const lastStatsPublishRef=useRef(0);
  const lastSemanticPublishRef=useRef({zoom:Number.NaN,at:0});
  const detailLevelRef=useRef('research');
  const overviewLevelRef=useRef('overview');
  /**
   * `true` only after the camera has actually crossed the enter threshold into the research layer.
   * A parent that flips `level` early (or an entry animation that is still below the threshold) must never
   * arm the exit re-map, otherwise entering would immediately zoom back out.
   */
  const detailArmedRef=useRef(false);
  /** Wall-clock of the last explicit camera action; wheel-entered level changes must not fight it. */
  const manualCameraAtRef=useRef(0);
  const levelRef=useRef(props.level);
  const requestedLevelRef=useRef(props.level);
  /**
   * The rig instance that already received the macro fit / initial semantic zoom. Tracked per *instance*
   * rather than as a one-shot boolean so React StrictMode's double mount (create → dispose → create) fits
   * the second rig as well.
   */
  const fittedRigRef=useRef<CameraRig|null>(null);
  const fittedViewScopeRef=useRef(props.viewScopeId);
  /** Set as soon as the user gives any camera input; stops the layout-settling refit from overriding them. */
  const userInteractedRef=useRef(false);
  const refitTimerRef=useRef<number|null>(null);
  const pendingDetailFocusRef=useRef<PendingDetailFocus|null>(null);
  const suppressRemapUntilRef=useRef(0);
  const readyRef=useRef(false);
  const fallbackRef=useRef<string|null>(null);
  const errorsRef=useRef<string[]>([]);
  const frameCountRef=useRef(0);

  const requestedRatio=useRef(1);
  const [pointerRenderId,setPointerRenderId]=useState<string|null>(null);
  const [debugOpen,setDebugOpen]=useState<boolean>(()=>{
    if(typeof window==='undefined')return false;
    return new URLSearchParams(window.location.search).get('debug')==='1';
  });
  const [debugViewOffset,setDebugViewOffset]=useState<{x:number;y:number}|null>(null);
  const [sceneViewOffset,setSceneViewOffset]=useState<{x:number;y:number}|null>(null);
  const [fallback,setFallback]=useState<string|null>(null);
  const [reducedOverride,setReducedOverride]=useState<boolean|null>(null);
  const reducedMotion=reducedOverride??(props.reducedMotion||osReducedMotion);
  const reducedMotionRef=useRef(reducedMotion);
  reducedMotionRef.current=reducedMotion;

  // Moving a desktop window between monitors (or changing OS scaling) can
  // change the device ratio without changing the canvas's CSS dimensions.
  const [deviceRatio,setDeviceRatio]=useState(()=>typeof window==='undefined'?1:window.devicePixelRatio||1);
  useEffect(()=>{
    let query:MediaQueryList;
    const update=()=>{
      query?.removeEventListener('change',update);
      const ratio=window.devicePixelRatio||1;
      setDeviceRatio(ratio);
      query=window.matchMedia(`(resolution: ${ratio}dppx)`);
      query.addEventListener('change',update);
    };
    update();
    window.addEventListener('resize',update);
    return ()=>{query?.removeEventListener('change',update);window.removeEventListener('resize',update);};
  },[]);
  const quality=useMemo(()=>qualitySettings(props.qualityTier,deviceRatio),[props.qualityTier,deviceRatio]);

  const [aspect,setAspect]=useState(1);
  const [viewport,setViewport]=useState<ReadingViewport>();
  const adapter=useMemo(()=>focusReadingAdapter(props.adapter,props.displayPick?.layout??props.readingContext,aspect,CAMERA_FOV,viewport),
    [props.adapter,props.readingContext,props.displayPick?.layout,aspect,viewport]);
  // Pointer events can arrive between React commits and a WebGL frame.
  // Publish just the newest positions directly to this canvas's runtime.
  useLayoutEffect(()=>{
    const store=props.dragPreview;
    if(!store||!adapter.authoredLayers){runtime.dragFrames.reset();return;}
    const project=dragProjector(adapter.projection,props.viewScopeId,props.authoredUnitScale??1);
    const sync=()=>{
      if(runtime.dragFrames.stage(props.viewScopeId,adapter.projection,project(store.read())))runtime.requestFrame();
    };
    const detach=store.subscribe(sync);
    sync();
    return detach;
  },[props.dragPreview,props.viewScopeId,props.authoredUnitScale,adapter,runtime]);
  const requestedHover=pointerRenderId??props.highlightedRenderId;
  const hoveredRenderId=requestedHover&&adapter.projection.nodes.some(node=>node.renderId===requestedHover)?requestedHover:null;
  const publishHover=useCallback((renderId:string|null)=>{
    if(runtimeRef.current.hoveredRenderId===renderId)return;
    runtimeRef.current.hoveredRenderId=renderId;
    setPointerRenderId(renderId);
    const entity=renderId?entityForRenderId(renderId,renderIdToEntityRef.current):undefined;
    propsRef.current.onHover?.(entity??null);
    propsRef.current.onHighlightDisplay?.(renderId??undefined);
  },[]);
  const clearHover=useCallback(()=>{
    runtimeRef.current.setHoveredBranch(null);
    if(containerRef.current){containerRef.current.style.cursor='';delete containerRef.current.dataset.selectable;delete containerRef.current.dataset.createTarget;}
    publishHover(null);
  },[publishHover]);
  useEffect(clearHover,[clearHover,props.viewScopeId,props.focusLayerId,props.readingContext?.scope,
    props.readingContext?.subjectRenderId,adapter.editAttention?.subjectRenderId,props.suppressDoubleSelectNavigation,!!props.blankCreation]);
  labelsRef.current=adapter.labels;
  const detailLevel=useMemo(()=>adapter.projection.layers.find(layer=>layer.semanticLevel==='research')?.semanticLevel??'research',[adapter]);
  const overviewLevel=useMemo(()=>adapter.projection.layers.find(layer=>layer.semanticLevel==='overview')?.semanticLevel??'overview',[adapter]);
  detailLevelRef.current=detailLevel;
  overviewLevelRef.current=overviewLevel;

  const navigatorDeps=useMemo(()=>({
    getAdapter:()=>adapterRef.current,
    getCameraState:()=>rigRef.current?.getState()??null,
    getMotion:()=>motionRef.current,
    getSelectedId:()=>propsRef.current.selectedId,
    getViewId:()=>propsRef.current.viewId,
    getRuntime:()=>runtimeRef.current,
  }),[]);
  const ordinaryNavigator=useMemo(()=>new SpatialNavigator(navigatorDeps),[navigatorDeps]);
  const temporaryNavigator=useMemo(()=>new SpatialNavigator(navigatorDeps),[navigatorDeps,props.temporaryNavigation]);
  const navigator=props.temporaryNavigation?temporaryNavigator:ordinaryNavigator;
  const priorEmphasisRef=useRef<Map<string,number>|null>(null);
  useEffect(()=>{
    const emphasized=runtimeRef.current.emphasizedIds;
    if(props.temporaryNavigation){priorEmphasisRef.current=new Map(emphasized);emphasized.clear();}
    else if(priorEmphasisRef.current){
      emphasized.clear();
      for(const [id,weight] of priorEmphasisRef.current)emphasized.set(id,weight);
      priorEmphasisRef.current=null;
    }
  },[props.temporaryNavigation]);

  const reportFallback=useCallback((reason:string)=>{
    if(fallbackRef.current)return;
    fallbackRef.current=reason;
    errorsRef.current.push(reason);
    runtimeRef.current.errors.push(reason);
    setFallback(reason);
    propsRef.current.onFallback(reason);
  },[]);

  // Sync the prop motion config into the store once, so the debug panel edits a live single source.
  const motionSyncedRef=useRef(false);
  useEffect(()=>{
    if(motionSyncedRef.current)return;
    motionSyncedRef.current=true;
    const propMotion=propsRef.current.motion;
    if(propMotion&&JSON.stringify(propMotion)!==JSON.stringify(motionStore.getSnapshot())){
      motionStore.update(propMotion);
    }
  },[]);

  // ------------------------------------------------------------------ camera rig lifecycle

  useEffect(()=>{
    const container=containerRef.current;
    if(!container)return;
    const rect=container.getBoundingClientRect();
    const instance=new CameraRig({
      dom:container,
      requestFrame:()=>runtimeRef.current.requestFrame(),
      camera:cameraInstance,
      width:Math.max(1,rect.width),
      height:Math.max(1,rect.height),
      fov:CAMERA_FOV,
      near:CAMERA_NEAR,
      far:CAMERA_FAR,
      motion:motionRef.current,
      reducedMotion:reducedMotionRef.current,
    });
    rigRef.current=instance;
    runtimeRef.current.camera=instance;
    runtimeRef.current.reducedMotion=reducedMotionRef.current;
    setRig(instance);
    return ()=>{
      if(rigRef.current===instance){
        rigRef.current=null;
        runtimeRef.current.camera=null;
        setRig(current=>current===instance?null:current);
      }
      instance.dispose();
    };
  },[]);

  const authoredStack=!!adapter.authoredLayers&&new Set(adapter.projection.layers.map(layer=>layer.depth)).size>1;
  useEffect(()=>{rigRef.current?.setAuthoredStack(authoredStack);},[authoredStack,rig]);
  useEffect(()=>{rigRef.current?.setMotion(storeMotion);},[storeMotion]);

  useEffect(()=>{
    rigRef.current?.setReducedMotion(reducedMotion);
    runtimeRef.current.reducedMotion=reducedMotion;
  },[reducedMotion]);

  // ------------------------------------------------------------------ size + view offset (inspector occlusion)

  const editorAperture=useRef<{rig:CameraRig;scale:number;scope:string|undefined}|undefined>(undefined);
  const applyViewOffset=useCallback(()=>{
    const container=containerRef.current;
    const instance=rigRef.current;
    if(!container||!instance)return;
    const width=Math.max(1,container.clientWidth);
    const height=Math.max(1,container.clientHeight);
    let covered:{x:number;y:number}|null=null;
    if(debugViewOffset)covered=debugViewOffset;
    else if(propsRef.current.inspectorOpen){
      covered=propsRef.current.inspectorSide==='right'
        ?{x:Math.min(DEFAULT_INSPECTOR_WIDTH,width*.5),y:0}
        :{x:0,y:Math.round(height*DEFAULT_BOTTOM_PANEL_RATIO)};
    }
    const hasCover=!!covered&&(covered.x>0||covered.y>0);
    // Reserve the bottom controls during fitting and focus operations.
    const bottomInset=Math.min(88,Math.max(0,height-120));
    const region={x:0,y:0,width:Math.max(120,width-(hasCover?covered!.x:0)),
      height:Math.max(120,height-bottomInset-(hasCover?covered!.y:0))};
    // Compensate only space reserved for floating editors. Opening an ordinary
    // inspector or resizing the browser must not fit or recenter an authored view.
    const frame=container.closest('.canvas-frame');
    const inset=frame?parseFloat(getComputedStyle(frame).marginInlineStart)||0:0;
    const scope=propsRef.current.viewScopeId;
    const scale=1+inset/region.width;
    const last=editorAperture.current;
    editorAperture.current={rig:instance,scale,scope};
    instance.setViewOffset(region,{width,height});
    if(last?.rig===instance&&last.scope===scope&&last.scale!==scale&&adapterRef.current?.authoredLayers&&
      !propsRef.current.readingContext&&width>2&&height>2)instance.rescaleAperture(scale/last.scale);
    setViewport(prev=>prev?.canvasHeight===height&&prev.width===region.width&&prev.height===region.height
      ?prev:{width:region.width,height:region.height,canvasHeight:height});
    setAspect(width/height);
    const shift=region
      ?{x:region.x+region.width/2-width/2,y:region.y+region.height/2-height/2}
      :null;
    setSceneViewOffset(previous=>{
      if(previous&&shift&&previous.x===shift.x&&previous.y===shift.y)return previous;
      if(!previous&&!shift)return previous;
      return shift;
    });
  },[debugViewOffset]);

  useEffect(()=>{applyViewOffset();},[applyViewOffset,props.inspectorOpen,props.inspectorSide,rig]);

  useEffect(()=>{
    const container=containerRef.current;
    if(!container)return;
    const observer=new ResizeObserver(entries=>{
      if(!entries.length)return;
      const instance=rigRef.current;
      if(!instance)return;
      // Publish the measured canvas and its unobscured area together.
      applyViewOffset();
      // The canvas is usually measured before the surrounding layout settles (mobile first paint, browser
      // chrome, side panels). Until the user actually grabs the camera, re-fit on the settled size so a
      // narrow viewport gets the correct (wider) fit distance instead of a horizontally cropped scene.
      // Authored workspaces measure their own aperture on entry. Sidebars
      // must not force the author to give up a working camera.
      if(adapterRef.current?.authoredLayers||userInteractedRef.current||fittedRigRef.current!==instance)return;
      if(refitTimerRef.current!==null)window.clearTimeout(refitTimerRef.current);
      refitTimerRef.current=window.setTimeout(()=>{
        refitTimerRef.current=null;
        const rigNow=rigRef.current;
        const currentAdapter=adapterRef.current;
        if(!rigNow||!currentAdapter?.macroBounds||userInteractedRef.current)return;
        // An open reading preview owns its framing; a late resize must not re-frame the whole graph under it.
        if(propsRef.current.readingContext)return;
        fitCanvas(rigNow,currentAdapter,0);
        const requestedZoom=propsRef.current.semanticZoom;
        if(!currentAdapter.authoredLayers&&Number.isFinite(requestedZoom)&&requestedZoom>.02)rigNow.zoomToSemantic(requestedZoom,0);
      },140);
    });
    observer.observe(container);
    return ()=>{
      observer.disconnect();
      if(refitTimerRef.current!==null){window.clearTimeout(refitTimerRef.current);refitTimerRef.current=null;}
    };
  },[applyViewOffset]);

  // ------------------------------------------------------------------ gestures

  useEffect(()=>{
    const container=containerRef.current;
    if(!container)return;
    // Full preview accepts inspection on any layer. Editing stays on its active plane.
    const hitFocusLayerId=()=>{
      const {readingContext,focusLayerId}=propsRef.current;
      return readingContext?.scope==='all'||spatialReading(readingContext?.scope)?null:readingContext?.layerId??focusLayerId??null;
    };
    // Focus keeps the old neighbourhood under the pointer on single click.
    // Its peers remain interactive even when the selected peer lives on a
    // different layer and is no longer in its own list of destinations.
    const focusPeer=(id:string)=>{
      const {displayPick,readingContext}=propsRef.current;
      const layout=displayPick?.layout??readingContext;
      return layout?.scope==='focus'&&(layout.subjectRenderId===id||layout.targetRenderIds.has(id));
    };
    const resolveTap=(point:{x:number;y:number},inspect=false):{renderId:string|null;blocked:boolean}=>{
      const rig=rigRef.current,adapter=adapterRef.current;
      if(!rig||!adapter)return {renderId:null,blocked:false};
      const camera=rig.camera;
      const focusLayerId=hitFocusLayerId();
      const width=container.clientWidth||1,height=container.clientHeight||1;
      // In a reading preview the focus layer's real node centres win over nearby labels: two nodes can
      // share a screen line, and a neighbouring label used to swallow a tap on one of the actual balls.
      // Use only the current frame projection of visible, interactive records.
      const reading=propsRef.current.readingContext;
      // Cross-layer edit targets may be inspected, never dragged on another plane.
      const editableContext=inspect?adapter.editAttention:undefined;
      const eligible=(layerId:string,id:string)=>isHitFocusEligible(layerId,focusLayerId)||
        focusPeer(id)||editableContext?.targetRenderIds.has(id);
      if(reading||editableContext){
        const projectedCentre=new Vector3();
        let centreHit:string|null=null,centreDistance=READING_TAP_CENTER_RADIUS_PX*READING_TAP_CENTER_RADIUS_PX;
        for(const {renderId,layerId,kind} of adapter.projection.nodes){
          // A relation hub is a virtual junction. Only painted nodes may
          // outrank an actual title under the pointer.
          if(kind==='aggregate')continue;
          if(!eligible(layerId,renderId))continue;
          const frame=runtimeRef.current.frames.get(renderId);
          if(!frame||!frame.visible)continue;
          projectedCentre.set(frame.position[0],frame.position[1],frame.position[2]).project(camera);
          if(projectedCentre.z>1||projectedCentre.z<-1)continue;
          const screenX=(projectedCentre.x*.5+.5)*width;
          const screenY=(-projectedCentre.y*.5+.5)*height;
          const dx=screenX-point.x,dy=screenY-point.y,distance=dx*dx+dy*dy;
          if(distance<=centreDistance){centreDistance=distance;centreHit=renderId;}
        }
        if(centreHit)return {renderId:centreHit,blocked:false};
      }
      let labelHit:string|null=null,labelPriority=-Infinity,labelBlocked=false;
      for(const label of screenPositionsRef.current.values()){
        if(label.visible&&label.priority>labelPriority&&titleContainsPoint(label,point,!!propsRef.current.blankCreation)){
          if(eligible(label.layerId,label.renderId)){
            labelHit=label.renderId;labelPriority=label.priority;
          }else labelBlocked=true;
        }
      }
      if(labelHit)return {renderId:labelHit,blocked:false};
      let best:string|null=null,bestDistance=16*16,backgroundHit=false;
      const projected=new Vector3();
      for(const {renderId,layerId} of adapter.projection.nodes){
        const frame=runtimeRef.current.frames.get(renderId);
        if(!frame||!frame.visible||frame.opacity<FOREGROUND_OPACITY)continue;
        // Measure the screen distance before deciding whether a background node blocks. Otherwise
        // any node anywhere on a non-focus layer would swallow every blank-area gesture.
        projected.set(frame.position[0],frame.position[1],frame.position[2]).project(camera);
        if(projected.z>1||projected.z<-1)continue;
        const screenX=(projected.x*.5+.5)*width;
        const screenY=(-projected.y*.5+.5)*height;
        const dx=screenX-point.x,dy=screenY-point.y;
        const distance=dx*dx+dy*dy;
        if(!eligible(layerId,renderId)){
          if(distance<16*16)backgroundHit=true;
          continue;
        }
        if(distance<bestDistance){bestDistance=distance;best=renderId;}
      }
      return {renderId:best,blocked:!best&&(labelBlocked||backgroundHit)};
    };
    const focusEdgesAt=(point:{x:number;y:number},relationIds:ReadonlySet<string>|undefined)=>{
      const runtime=runtimeRef.current,adapter=adapterRef.current;
      if(!runtime||!adapter||!relationIds?.size)return {raw:[],focused:[],foreground:[]};
      const focusLayerId=hitFocusLayerId();
      const raw=runtime.pickRelation?.(point,id=>relationIds.has(id))??[];
      const background=new Set<string>();
      const focused=raw.filter(line=>{
        const edge=adapter.projection.edges.find(candidate=>candidate.renderId===line.renderId);
        if(!edge)return false;
        // Authored branches take the lesser of the two endpoint opacities.
        // A subdued junction may be picked in empty space, but must not
        // outrank the visible reading thread painted over its branches.
        if(adapter.readingPlanes&&edge.endpointRenderIds.some(id=>
          (runtime.frames.get(id)?.opacity??0)<FOREGROUND_OPACITY))background.add(line.renderId);
        return edge.endpointRenderIds.some(renderId=>{
          const node=adapter.projection.nodes.find(candidate=>candidate.renderId===renderId);
          return !!node&&isHitFocusEligible(node.layerId,focusLayerId);
        });
      });
      const lines=semanticHits(focused,adapter.semanticGeometry);
      return {raw,focused:lines,foreground:background.size?lines.filter(line=>!background.has(line.renderId)):lines};
    };
    const threadAt=(point:{x:number;y:number},hit:ReturnType<typeof resolveTap>,edges:ReturnType<typeof focusEdgesAt>)=>{
      const current=propsRef.current,adapter=adapterRef.current,rig=rigRef.current;
      if(!current.onReadingLink||!adapter?.authoredLayers||!rig||rig.isAnimating()||hit.blocked||
        current.nodeDrag?.tool==='move'||current.placement||current.blankCreation||current.suppressDoubleSelectNavigation)return;
      // Real markers, titles and semantic junctions own their hit regions.
      if(hit.renderId){
        const marker=adapter.projection.nodes.find(node=>node.renderId===hit.renderId);
        if(marker?.kind!=='aggregate'||adapter.semanticGeometry?.displays.has(hit.renderId)||
          hit.renderId.startsWith('relation-hub:')||edges.foreground.length)return;
      }
      if(!current.readingContext&&edges.raw.length)return;
      const projected=new Vector3();
      return readingTargetAt(point,current.readingContext??adapter.editAttention,runtimeRef.current.readingLinks,position=>{
        projected.set(...position).project(rig.camera);
        if(projected.z<-1||projected.z>1)return;
        return {x:(projected.x*.5+.5)*container.clientWidth,y:(.5-projected.y*.5)*container.clientHeight};
      },edges.foreground[0]?.distanceSquared);
    };
    const relationHasFocusBranch=(relationId:string)=>{
      const adapter=adapterRef.current;
      if(!adapter)return false;
      const focusLayerId=hitFocusLayerId();
      return adapter.projection.edges.some(edge=>edge.relationId===relationId&&edge.endpointRenderIds.some(renderId=>{
        const node=adapter.projection.nodes.find(candidate=>candidate.renderId===renderId);
        return !!node&&isHitFocusEligible(node.layerId,focusLayerId);
      }));
    };
    probeRef.current=(x,y)=>{
      const hit=resolveTap({x,y});
      const raw=runtimeRef.current.pickRelation?.({x,y},()=>true)??[];
      const focused=focusEdgesAt({x,y},new Set(raw.map(line=>line.relationId))).focused;
      return {renderId:hit.renderId,blocked:hit.blocked,lines:raw.map(line=>line.renderId),focusedLines:focused.map(line=>line.renderId)};
    };
    let lastTitle:{renderId:string;x:number;y:number}|undefined;
    let lastTap:string|null=null,dragPlane:Plane|undefined,
      dragLayer:{scale:number;originX:number;originY:number}|undefined;
    let preparedDrag:{recordId:string;renderId:string;depth:number;layerId:string;label?:ScreenPositionEntry}|undefined;
    let activeDrag:CanvasNodeDrag|undefined;
    let dragLabels:ScreenPositionEntry[]=[];
    const targetMarker=document.createElement('div');
    targetMarker.className='spatial-drag-target';
    targetMarker.hidden=true;
    container.appendChild(targetMarker);
    let target:{id:string;valid:boolean}|undefined;
    const clearTarget=()=>{
      target=undefined;targetMarker.hidden=true;
    };
    const updateTarget=(point:{x:number;y:number})=>{
      const adapter=adapterRef.current,rig=rigRef.current,source=preparedDrag?.renderId;
      if(!activeDrag?.targeting()||!adapter||!rig||!source){clearTarget();return;}
      let found:{id:string;x:number;y:number;width:number;height:number;priority:number}|undefined;
      for(const label of dragLabels){
        if(label.renderId===source||!label.visible||label.kind!=='record'||point.x<label.x||point.x>label.x+label.width||point.y<label.y||point.y>label.y+label.height)continue;
        if(!found||label.priority>found.priority)found={id:label.renderId,x:label.x,y:label.y,width:label.width,height:label.height,priority:label.priority};
      }
      if(!found){
        let best=9*9;
        const projected=new Vector3();
        for(const node of adapter.projection.nodes){
          if(node.renderId===source||node.kind!=='record')continue;
          const frame=runtimeRef.current.frames.get(node.renderId);
          if(!frame||!frame.visible||frame.opacity<FOREGROUND_OPACITY)continue;
          projected.set(...frame.position).project(rig.camera);
          if(projected.z>1||projected.z< -1)continue;
          const x=(projected.x*.5+.5)*container.clientWidth,y=(-projected.y*.5+.5)*container.clientHeight;
          const distance=(x-point.x)**2+(y-point.y)**2;
          if(distance<best){best=distance;found={id:node.renderId,x:x-11,y:y-11,width:22,height:22,priority:0};}
        }
      }
      if(!found){clearTarget();return;}
      const valid=activeDrag.canDrop(found.id);
      target={id:found.id,valid};
      targetMarker.hidden=false;
      targetMarker.dataset.valid=String(valid);
      const name=adapter.labels.get(found.id)?.label??'此主题';
      targetMarker.dataset.message=valid?`松开移到「${name}」下`:`不能移到「${name}」下`;
      Object.assign(targetMarker.style,{left:`${found.x}px`,top:`${found.y}px`,width:`${found.width}px`,height:`${found.height}px`});
    };
    // Per-layer local↔world transform: each author layer carries its own scale and world XY origin
    // (see authored-scale.ts). A node on layer L maps local p to world (originX + p.x·scale, originY − p.y·scale, depth),
    // so the inverse is p.x=(world.x−originX)/scale, p.y=(originY−world.y)/scale. Layers without an
    // authored transform fall back to the global unit scale around the world origin.
    const layerTransformOf=(layerId:string|undefined)=>{
      const adapter=adapterRef.current;
      const layer=adapter?.projection.layers.find(candidate=>candidate.id===layerId);
      return {scale:layer?.localScale??adapter?.spatialConfig.unitScale??1,
        originX:layer?.origin?.x??0,originY:layer?.origin?.y??0};
    };
    const onDragPlane=(point:{x:number;y:number})=>{
      const rig=rigRef.current,adapter=adapterRef.current;
      if(!rig||!adapter||!dragPlane)return null;
      const ray=new Raycaster();
      ray.setFromCamera(new Vector2(2*point.x/Math.max(1,container.clientWidth)-1,
        1-2*point.y/Math.max(1,container.clientHeight)),rig.camera);
      const intersection=ray.ray.intersectPlane(dragPlane,new Vector3());
      if(!intersection)return null;
      const transform=dragLayer??{scale:adapter.spatialConfig.unitScale,originX:0,originY:0};
      return {x:(intersection.x-transform.originX)/transform.scale,y:(transform.originY-intersection.y)/transform.scale};
    };
    const releaseTitle=()=>{
      if(!draggedTitle.current)return;
      draggedTitle.current=undefined;
      runtimeRef.current.requestFrame();
    };
    const tap=(point:{x:number;y:number},double=false,additive=false)=>{
      releaseTitle();
      const current=propsRef.current;
      if(current.placement){
        const {placement}=current;
        const adapter=adapterRef.current,rig=rigRef.current;
        const node=adapter?.projection.nodes.find(candidate=>placement.renderId?candidate.renderId===placement.renderId:
          candidate.entityId===placement.recordId&&candidate.semanticLevel===0);
        if(!adapter||!rig||!node){placement.onPlace(null);return;}
        const ray=new Raycaster();
        ray.setFromCamera(new Vector2(2*point.x/Math.max(1,container.clientWidth)-1,
          1-2*point.y/Math.max(1,container.clientHeight)),rig.camera);
        const intersection=ray.ray.intersectPlane(new Plane(new Vector3(0,0,1),-node.position[2]),new Vector3());
        const transform=layerTransformOf(node.layerId);
        placement.onPlace(intersection?{x:(intersection.x-transform.originX)/transform.scale,y:(transform.originY-intersection.y)/transform.scale}:null);
        lastTap=null;
        return;
      }
      const hit=resolveTap(point);
      // Selection can move a title before the second pointer-up. Keep the
      // first title when it moved away from a stationary double click. A
      // different marker still owns its own click, however close it is.
      const previous=lastTitle;
      lastTitle=undefined;
      const hitId=hit.renderId??(double&&previous&&previous.renderId===current.selectedNodeRenderId&&
        Math.hypot(previous.x-point.x,previous.y-point.y)<=4?previous.renderId:null);
      const relationHits=focusEdgesAt(point,current.relationIds);
      const target=!additive&&hitId===hit.renderId&&threadAt(point,hit,relationHits);
      if(target){lastTap=null;current.onReadingLink?.(target);return;}
      if(current.blankCreation&&!hitId&&!hit.blocked){
        // A relation line is a real primitive: if one is under the pointer it must decide the
        // gesture. A background-only line swallows the click instead of creating a node through it.
        if(!relationHits.raw.length){
          const rig=rigRef.current,adapter=adapterRef.current,rect=container.getBoundingClientRect();
          const transform=layerTransformOf(current.blankCreation.layerId);
          const position=rig&&adapter?screenToLayer3D({client:{x:rect.left+point.x,y:rect.top+point.y},rect,camera:rig.camera,
            layer:{depth:current.blankCreation.depth,origin:{x:transform.originX,y:transform.originY},unitScale:transform.scale}}):null;
          const depth=current.blankCreation.depth;
          const world:Vec3|undefined=position?[transform.originX+position.x*transform.scale,
            transform.originY-position.y*transform.scale,depth]:undefined;
          current.blankCreation.onPlace(position,point,world?()=>{
            const screen=rigRef.current?.projectToScreen(world);
            return screen&&screen.ndcZ>-1&&screen.ndcZ<1?{x:screen.x,y:screen.y}:null;
          }:undefined);lastTap=null;return;
        }
        if(!relationHits.focused.length){lastTap=null;return;}
      }
      if(!hitId&&hit.blocked){lastTap=null;return;}
      // Authored hubs are keyed by view and display. Clicking the junction chooses that display
      // even if a line from another layer projects to the same spot.
      const semanticHub=hitId?adapterRef.current?.semanticGeometry?.displays.get(hitId):undefined;
      if(semanticHub&&current.onSelectRelation&&!current.suppressDoubleSelectNavigation){
        const segment=authoredEdgeRef.current?.pickGeometry().find(line=>semanticHub.segments.has(line.renderId));
        if(segment){
          current.onSelectRelation(segment.relationId,point.x/Math.max(1,container.clientWidth),
            [{relationId:segment.relationId,renderId:segment.renderId,distanceSquared:0}]);
          lastTap=hitId;return;
        }
      }
      const aggregate=hitId&&adapterRef.current?.projection.nodes.find(node=>node.renderId===hitId)?.kind==='aggregate';
      if(hitId&&!hitId.startsWith('relation-hub:')&&!aggregate){
        const entity=entityForRenderId(hitId,renderIdToEntityRef.current);
        const label=screenPositionsRef.current.get(hitId);
        if(label?.visible&&titleContainsPoint(label,point,!!current.blankCreation))
          lastTitle={renderId:hitId,...point};
        const center=double&&hitId===lastTap&&!current.suppressDoubleSelectNavigation;
        current.onSelect(entity??null,hitId,additive,center);
      }else if(current.onSelectRelation&&!current.suppressDoubleSelectNavigation){
        const hub=hitId?.startsWith('relation-hub:')?hitId.slice('relation-hub:'.length):undefined;
        const hubAllowed=!!hub&&current.relationIds?.has(hub)===true&&relationHasFocusBranch(hub);
        const lines=hubAllowed?undefined:relationHits.focused;
        const relation=hubAllowed?hub:lines?.[0]?.relationId;
        if(relation)current.onSelectRelation(relation,point.x/Math.max(1,container.clientWidth),lines);
        else if(!hit.blocked)current.onSelect(null,undefined,additive);
      }else if(!hit.blocked)current.onSelect(null,undefined,additive);
      lastTap=hitId;
    };
    let departure:WheelReadingFrame|undefined;
    const handle=attachGestures(container,{
      getMotion:()=>motionRef.current,
      callbacks:{
        zoom:(factor,anchor,wheelAt)=>{
          userInteractedRef.current=true;
          const rig=rigRef.current,current=propsRef.current;
          const displayId=current.onLayerZoomInput?current.readingContext?.subjectRenderId:undefined;
          const space=spatialReading(current.readingContext?.scope)&&displayId;
          const before=requestedRatio.current;
          // Focus, distance input and restoring a camera all end input magnification.
          // Wheel and pinch both accumulate the same spatial layer step.
          departure=rig&&displayId&&(wheelAt!==undefined||space)
            ?wheelDeparture(rig.isInputMagnification()?departure:undefined,{
              viewScope:current.viewScopeId??current.viewId,displayId,direction:factor<1?'enter':'exit',
              at:wheelAt??performance.now(),camera:rig.getState(),
            },rig.isZoomSettled(),space?before:undefined):undefined;
          requestedRatio.current=space?spaceZoomRatio(before,factor):1;
          const reading=current.readingContext;
          const destination=space&&reading&&layeredReading(reading.scope)&&(factor<1?reading.nextRenderId:reading.upRenderId);
          const scene=adapterRef.current;
          const stop=destination&&scene?.projection.nodes.find(node=>node.renderId===destination);
          const reversing=space&&reading?.scope==='overhead'&&(before>1?reading.nextRenderId:reading.upRenderId)
            ?rewindLayerTravel(before,factor):undefined;
          if(reversing&&scene?.readingPlanes&&reading){
            requestedRatio.current=reversing.ratio;
            rig?.approachReadingStop(readingStop(scene.readingPlanes,reading.layerId),reversing.fraction);
          }else if(stop&&scene?.readingPlanes){
            // The overhead preview stays on the visible rim until the
            // navigation threshold commits the dive and changes selection.
            const range=reading?.scope==='overhead'?PREVIEW_TRAVEL:1;
            rig?.approachReadingStop(readingStop(scene.readingPlanes,stop.layerId),
              layerTravelFraction(before,requestedRatio.current,range));
          }else rig?.zoomAt(factor,anchor);
          current.onLayerZoomInput?.(factor,anchor,departure?.camera,space?requestedRatio.current:undefined);
        },
        pan:(dx,dy)=>{requestedRatio.current=1;userInteractedRef.current=true;rigRef.current?.panBy(dx,dy);},
        orbit:(dx,dy)=>{
          requestedRatio.current=1;
          userInteractedRef.current=true;
          const rig=rigRef.current,planes=adapterRef.current?.readingPlanes;
          rig?.orbitBy(dx,dy,planes?readingOrbitLimits(planes,propsRef.current.readingContext?.layerId,rig.camera.aspect):undefined);
        },
        interrupt:()=>{rigRef.current?.interrupt();},
        prepareNodeDrag:(point,_pointerType,modifiers)=>{
          preparedDrag=undefined;
          releaseTitle();
          if(modifiers.additive)return false;
          const drag=propsRef.current.nodeDrag,hit=drag&&resolveTap(point);
          const renderId=hit?hit.renderId:null;
          const node=renderId?adapterRef.current?.projection.nodes.find(candidate=>candidate.renderId===renderId):undefined;
          const frame=renderId?runtimeRef.current.frames.get(renderId):undefined;
          if(!drag||!renderId||!node?.entityId||node.kind!=='record'||!frame||!drag.canBegin(node.entityId,renderId))return false;
          const label=screenPositionsRef.current.get(renderId);
          preparedDrag={recordId:node.entityId,renderId,depth:frame.position[2],layerId:node.layerId,
            label:label?.visible&&point.x>=label.x&&point.x<=label.x+label.width&&point.y>=label.y&&point.y<=label.y+label.height?label:undefined};
          return true;
        },
        beginNodeDrag:point=>{
          const candidate=preparedDrag,drag=propsRef.current.nodeDrag;
          if(!candidate||!drag||!drag.canBegin(candidate.recordId,candidate.renderId))return false;
          dragPlane=new Plane(new Vector3(0,0,1),-candidate.depth);
          dragLayer=layerTransformOf(candidate.layerId);
          const position=onDragPlane(point);
          if(!position||!drag.begin(candidate.recordId,candidate.renderId,position)){dragPlane=undefined;dragLayer=undefined;return false;}
          activeDrag=drag;
          dragLabels=[...screenPositionsRef.current.values()].map(label=>({...label}));
          if(candidate.label)draggedTitle.current=candidate.label;
          return true;
        },
        moveNodeDrag:point=>{const position=onDragPlane(point);if(position)activeDrag?.move(position);updateTarget(point);},
        endNodeDrag:commit=>{
          const drop=target?(target.valid?target.id:null):undefined;
          clearTarget();if(!commit||drop!==undefined)releaseTitle();dragPlane=undefined;dragLayer=undefined;
          activeDrag?.end(commit,drop);activeDrag=undefined;preparedDrag=undefined;dragLabels=[];
        },
        tap:(point,_pointerType,modifiers)=>tap(point,false,modifiers.additive),
        doubleTap:point=>tap(point,true),
        onGestureState:kind=>{departure=undefined;container.dataset.gesture=kind;},
      },
    });
    // A newly published projection can temporarily make the canvas inert.
    // Browsers send pointerleave even for a stationary mouse in that case.
    // Only a real departure from the canvas should unpin the last title.
    const leaveCanvas=(event:PointerEvent)=>{
      if(!draggedTitle.current||event.buttons)return;
      const rect=container.getBoundingClientRect();
      if(event.clientX<rect.left||event.clientY<rect.top||event.clientX>=rect.right||event.clientY>=rect.bottom)releaseTitle();
    };
    // Hover and tap use one ordered hit test. A second mesh-only picker would
    // continually clear a highlighted thread or caption between pointer moves.
    const creationLineTarget=(point:{x:number;y:number},ids:ReadonlySet<string>|undefined)=>{
      const edges=focusEdgesAt(point,ids);
      return edges.focused.length?'existing':edges.raw.length?'blocked':undefined;
    };
    const hover=(event:PointerEvent)=>{
      const current=propsRef.current,adapter=adapterRef.current;
      // Keep a title available for the next pickup at release, even
      // while the service is committing the previous drag. An ordinary
      // pointer move off the title restores normal edge avoidance.
      if(draggedTitle.current&&!event.buttons){
        const label=screenPositionsRef.current.get(draggedTitle.current.renderId);
        const rect=container.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
        if(!label?.visible||x<label.x||x>label.x+label.width||y<label.y||y>label.y+label.height)releaseTitle();
      }
      // Crossing onto a role button must not make that very button disappear.
      const button=(event.target as Element).closest<HTMLButtonElement>('button[data-authored-edge-label]');
      if(button&&current.readingContext?.scope==='focus'){
        runtimeRef.current.setHoveredBranch(button.dataset.authoredEdgeLabel??null);
        return;
      }
      if(!adapter||event.buttons||event.pointerType==='touch'||current.nodeDrag?.tool==='move'||current.placement||
        (current.suppressDoubleSelectNavigation&&!current.blankCreation)||(event.target as Element).closest('[data-spatial-ui]'))return clearHover();
      const rect=container.getBoundingClientRect();
      const point={x:event.clientX-rect.left,y:event.clientY-rect.top};
      if(current.blankCreation){
        // Mirror tap priority without publishing a hover or moving a title.
        const hit=resolveTap(point);
        const target=hit.renderId?'existing':hit.blocked?'blocked':creationLineTarget(point,current.relationIds);
        if(target!==container.dataset.createTarget){
          if(target)container.dataset.createTarget=target;
          else delete container.dataset.createTarget;
        }
        return;
      }
      const hit=resolveTap(point,true),edges=focusEdgesAt(point,current.relationIds);
      const target=threadAt(point,hit,edges);
      const node=hit.renderId&&adapter.projection.nodes.find(node=>node.renderId===hit.renderId);
      const record=node&&node.kind!=='aggregate'?node.renderId:null;
      const line=edges.focused[0];
      const selectable=record&&node&&(isHitFocusEligible(node.layerId,hitFocusLayerId())||
        focusPeer(record)||current.readingContext?.targetRenderIds.has(record));
      if(target||line||selectable)container.dataset.selectable='true';
      else delete container.dataset.selectable;
      container.style.cursor=target||line||selectable?'pointer':'';
      // Preserve role previews in focus mode. A direct relation also
      // supports tracing from the line back to its name in the overview.
      const canTrace=current.readingContext?.scope==='focus'||(current.onSelectRelation&&!hit.blocked&&
        !current.projectionPending&&edges.foreground[0]===line);
      runtimeRef.current.setHoveredBranch(canTrace&&!record&&!target&&line?line.renderId:null);
      publishHover(target??record);
    };
    container.addEventListener('pointermove',hover);
    container.addEventListener('pointerleave',clearHover);
    container.addEventListener('pointerleave',leaveCanvas);
    container.addEventListener('wheel',releaseTitle);
    container.addEventListener('wheel',clearHover);
    gesturesRef.current=handle;
    return ()=>{
      container.removeEventListener('pointermove',hover);
      container.removeEventListener('pointerleave',clearHover);
      container.removeEventListener('pointerleave',leaveCanvas);
      container.removeEventListener('wheel',releaseTitle);
      container.removeEventListener('wheel',clearHover);
      probeRef.current=null;
      gesturesRef.current=null;
      handle.dispose();
      clearTarget();targetMarker.remove();
    };
  },[publishHover,clearHover]);
  useEffect(()=>{
    if(!props.nodeDrag)return;
    const cancel=(event:KeyboardEvent)=>{if(event.key==='Escape')gesturesRef.current?.cancelInteraction();};
    window.addEventListener('keydown',cancel);return ()=>window.removeEventListener('keydown',cancel);
  },[!!props.nodeDrag]);

  // ------------------------------------------------------------------ frame statistics

  useEffect(()=>observeLongTasks(meterRef.current!),[]);

  // ------------------------------------------------------------------ adapter / navigation state

  useLayoutEffect(()=>{
    adapterRef.current=adapter;
    const instance=runtimeRef.current;
    instance.reducedMotion=reducedMotionRef.current;
    instance.setProjection(adapter.projection,adapter);
    renderIdToEntityRef.current=new Map(adapter.projection.nodes.map(node=>[node.renderId,node.entityId]));
  },[adapter]);

  // A completed layout still needs a matching WebGL frame before it is visible.
  const [presentedScope,setPresentedScope]=useState(props.viewScopeId);
  const presentedScopeRef=useRef(presentedScope);
  // The host may commit a new view before its WebGL frame. Do not accept
  // gestures or title clicks against the previous view in that interval.
  useLayoutEffect(()=>{
    // Remove the wait indicator and restore interaction in the same commit.
    // Clearing inert from the frame callback first would expose a clickable
    // target behind the pending overlay on a delayed React render.
    presentedScopeRef.current=presentedScope;
    const host=containerRef.current;
    if(host&&!props.dormant)host.inert=props.viewScopeId!==presentedScope||
      !!adapter.authoredLayers&&runtime.frameSerialFor(adapter.projection)===null;
  },[props.viewScopeId,props.dormant,presentedScope]);

  useEffect(()=>{
    const rigInstance=rigRef.current;
    // A hidden renderer can prepare the GPU, but its empty projection
    // cannot choose the working scale for the first visible scene.
    if(!rigInstance||props.dormant||props.projectionPending)return;
    if(fittedRigRef.current!==rigInstance||fittedViewScopeRef.current!==props.viewScopeId){
      fittedRigRef.current=rigInstance;
      if(fittedViewScopeRef.current!==props.viewScopeId){
        fittedViewScopeRef.current=props.viewScopeId;
        navigator.reset();
        userInteractedRef.current=false;
        detailArmedRef.current=false;
      }
      // The camera starts with a 1:1 placeholder aspect; measure the container before fitting so a
      // wide/narrow viewport does not get an over-conservative fit distance.
      // Recheck the settled size next frame. Fitting an unchanged authored
      // view a second time would wake the renderer and undo a recent reveal.
      let fittedViewport:number|undefined;
      const applyFrame=()=>{
        const container=containerRef.current;
        const width=Math.max(1,container?.clientWidth??0);
        const height=Math.max(1,container?.clientHeight??0);
        if(width>2&&height>2)rigInstance.resize(width,height);
        if(adapter.authoredLayers&&fittedViewport===rigInstance.viewportRevision)return;
        // A reading preview opened on this adapter already owns its framing (the entry framing is a one-shot
        // on the selected subject), so a late fit must not replace the reading frame.
        if(propsRef.current.readingContext)return;
        fittedViewport=rigInstance.viewportRevision;
        if(adapter.macroBounds)openWorkspace(rigInstance,adapter,propsRef.current.focusLayerId,propsRef.current.selectedNodeRenderId);
        const requestedZoom=propsRef.current.semanticZoom;
        if(!adapter.authoredLayers&&Number.isFinite(requestedZoom)&&requestedZoom>.02)rigInstance.zoomToSemantic(requestedZoom,0);
      };
      applyFrame();
      requestAnimationFrame(()=>{
        if(!userInteractedRef.current&&fittedViewScopeRef.current===props.viewScopeId&&rigRef.current===rigInstance&&
          adapterRef.current===adapter&&!propsRef.current.dormant&&!propsRef.current.projectionPending&&!propsRef.current.readingContext)applyFrame();
      });
      if(propsRef.current.level!==overviewLevelRef.current){
        navigator.enterDetail(propsRef.current.contextEntryId??propsRef.current.selectedId);
        if(propsRef.current.selectedId)navigator.noteFocus(propsRef.current.selectedId);
        navigator.markDetail(true);
      }
    }
    // The entry animation already targets the research cluster; never start a second camera
    // animation mid-flight (it would add velocity and make 50ms continuity sampling look jumpy).
    if(pendingDetailFocusRef.current)pendingDetailFocusRef.current=null;
  },[adapter,navigator,overviewLevel,props.viewScopeId,props.dormant,props.projectionPending]);

  // A rig can be ready while its new view is still empty. Observe settled
  // population changes separately from setup, including the first layout with
  // nonzero extent. Never reframe a click placed at a canvas coordinate.
  const editedDisplays=useRef<{view?:string;count:number;layer?:string|null;branched:boolean}|undefined>(undefined);
  useLayoutEffect(()=>{
    if(!adapter.authoredLayers||props.readingContext){editedDisplays.current=undefined;return;}
    if(props.projectionPending||!rig)return;
    const last=editedDisplays.current;
    const records=adapter.projection.nodes.filter(n=>n.kind==='record');
    const selected=records.find(n=>n.renderId===propsRef.current.selectedNodeRenderId);
    const layer=selected?.layerId??props.focusLayerId;
    const branched=records.some(n=>n.layerId===layer&&n.topic?.parentRenderId);
    editedDisplays.current={view:props.viewScopeId,count:records.length,layer,branched};
    if(!last||last.view!==props.viewScopeId||!records.length||props.blankCreation||props.placement)return;
    // A new branch may be formed by attaching two existing roots. Counting
    // records misses this transition, leaving no room for the opposite side.
    // Only the first branch in an untouched layer establishes the scale.
    if(!last.branched&&branched&&last.layer===layer&&!userInteractedRef.current&&selected?.topic?.parentRenderId){
      const parent=records.find(n=>n.renderId===selected.topic!.parentRenderId&&n.layerId===layer);
      if(parent){
        const label=adapter.labels.get(selected.renderId)?.label??'';
        rig.frameFirstBranch(parent.position,selected.position,selectedTitleMargin(label,false,rig.getVisibleViewport().width));
      }
    }
    // For subsequent edits the caller reveals only the working context.
    if(last.count===records.length||last.count<records.length&&selected?.topic)return;
    const action=contentChangeFrame(last.count,records.map(record=>record.position),userInteractedRef.current,
      point=>rig.projectToScreen(point),rig.getVisibleViewport());
    if(action?.reveal){
      const survivor=records.length<last.count?records.find(n=>n.position===action.reveal):undefined;
      const margin=survivor?selectedTitleMargin(adapter.labels.get(survivor.renderId)?.label??'',
        !!survivor.topic&&!survivor.topic.parentRenderId,rig.getVisibleViewport().width):undefined;
      rig.revealOutside(action.reveal,controlRects(rig.element,false),margin);
    }else if(action?.fit)openWorkspace(rig,adapter,props.focusLayerId,props.selectedNodeRenderId);
  },[adapter,rig,props.viewScopeId,props.projectionPending,props.readingContext,props.blankCreation,props.placement]);

  useEffect(()=>{
    const previous=levelRef.current;
    levelRef.current=props.level;
    requestedLevelRef.current=props.level;
    if(!props.temporaryNavigation&&props.level!==overviewLevelRef.current)navigator.markDetail(true);
    else detailArmedRef.current=false;
    // Wheel-entered layer changes keep the camera target where the user was; gently re-frame once the
    // semantic level actually flips. Manual enter/return animations set manualCameraAt and keep control.
    const manual=performance.now()-manualCameraAtRef.current<1500;
    const rigInstance=rigRef.current;
    const currentAdapter=adapterRef.current;
    if(!props.temporaryNavigation&&!manual&&rigInstance&&currentAdapter&&previous!==props.level){
      if(props.level==='research'&&previous!=='research'){
        const researchLayer=currentAdapter.spatialConfig.layers.find(layer=>layer.semanticLevel==='research');
        const zoom=researchLayer?.depth??-4.4;
        const selected=propsRef.current.selectedId;
        const detailCenter=selected?currentAdapter.projection.detailCenters?.[selected]:undefined;
        const macro=selected?currentAdapter.macroPositions.get(selected):undefined;
        const center=detailCenter??(macro?[macro[0],macro[1],zoom]:undefined);
        if(center)rigInstance.setTarget([center[0],center[1],center[2]]);
      }
    }
  },[props.level,props.temporaryNavigation,overviewLevel,navigator]);

  useEffect(()=>{
    if(!props.temporaryNavigation&&levelRef.current!==overviewLevelRef.current&&props.selectedId)navigator.noteFocus(props.selectedId);
  },[props.selectedId,props.temporaryNavigation,navigator,overviewLevel]);

  // ------------------------------------------------------------------ reading preview camera

  const readingActive=!!props.readingContext;
  const stableLayout=overviewReading(props.readingContext?.scope)||spatialReading(props.readingContext?.scope);
  const readingSubjectId=stableLayout?undefined:props.readingContext?.subjectRenderId;

  const readingScope=props.readingContext?.scope;
  const readingLayer=stableLayout&&readingScope!=='layer'?undefined:props.readingContext?.layerId;
  const spaceSubject=spatialReading(readingScope)?props.readingContext?.subjectRenderId:undefined;
  const spaceLayer=spatialReading(readingScope)?props.readingContext?.layerId:undefined;
  const spaceVisit=useRef<{rig:CameraRig;view?:string;subject?:string;layer?:string;scope:'space'|LayeredScope}|undefined>(undefined);
  const layerZoomEnabled=!!props.onLayerZoomInput;
  useEffect(()=>{requestedRatio.current=1;},[readingScope,spaceSubject,props.viewScopeId,layerZoomEnabled]);
  const frameFocus=useCallback((instance:CameraRig,duration:number)=>{
    instance.restore({...instance.snapshot(),target:[0,0,0],yaw:0,pitch:READING_PITCH,
      distance:READING_DISTANCE,fitDistance:READING_DISTANCE,extraZoom:1},duration);
  },[]);
  // Frame once per subject. A saved return camera is applied by the owner after
  // this effect, so a user pan or zoom survives a visit and Back exactly.
  useEffect(()=>{
    const instance=rigRef.current;
    if(!instance)return;
    if(!readingActive){instance.exitReadingView();return;}
    instance.enterReadingView(adapterRef.current?.spatialConfig.layers.map(layer=>layer.depth));
  },[readingActive,rig]);
  useEffect(()=>{
    const instance=rigRef.current,current=adapterRef.current;
    if(!instance||!current||!readingScope||spatialReading(readingScope)||props.displayPick)return;
    if(overviewReading(readingScope)||readingSubjectId)frameFocus(instance,motionRef.current.focusMs);
    else if(current.macroBounds)instance.fitBounds(authoredFitBounds(current.macroBounds),{duration:motionRef.current.focusMs,padding:1.3});
  },[readingScope,readingSubjectId,readingLayer,rig,frameFocus]);

  // Authored space is fitted once. Expanded space also moves the camera
  // between layers, leaving the geometry and a same-layer comparison fixed.
  useEffect(()=>{
    if(!spatialReading(readingScope)){spaceVisit.current=undefined;return;}
    const current=adapterRef.current;
    if(!rig||!current||props.projectionPending||!viewport)return;
    const last=spaceVisit.current;
    const entering=last?.rig!==rig||last.view!==props.viewScopeId||last.scope!==readingScope;
    spaceVisit.current={rig,view:props.viewScopeId,subject:spaceSubject,layer:spaceLayer,scope:readingScope};
    if(!entering&&props.displayPick)return;
    if(layeredReading(readingScope)&&(entering||last?.layer!==spaceLayer)){
      const frame=readingStop(current.readingPlanes??[],spaceLayer);
      rig.restore({...rig.snapshot(),...frame},entering?0:motionRef.current.focusMs);
    }else if(entering){
      fitCanvas(rig,current,0,true);
    }else if(spaceSubject&&spaceSubject!==last.subject){
      const node=current.projection.nodes.find(node=>node.renderId===spaceSubject);
      if(node)rig.revealOutside(node.position,controlRects(rig.element,false));
    }
  },[readingScope,spaceSubject,spaceLayer,props.viewScopeId,props.projectionPending,rig,viewport]);

  // When a resized aperture needs a different number of terraces, follow
  // the same layer only while still at rest there. Preserve manual framing.
  const priorStop=useRef<{layer?:string;stop:ReturnType<typeof readingStop>;view:ReadingViewport}|undefined>(undefined);
  useEffect(()=>{
    if(readingScope!=='pyramid'||!viewport){priorStop.current=undefined;return;}
    const prior=priorStop.current;
    const stop=readingStop(adapterRef.current?.readingPlanes??[],spaceLayer);
    priorStop.current={stop,layer:spaceLayer,view:viewport};
    if(!prior||prior.view===viewport||prior.layer!==spaceLayer||!rig||rig.isAnimating())return;
    const last=prior.stop;
    const camera=rig.snapshot();
    if(stop.target.some((v,i)=>v!==last.target[i])&&camera.target.every((v,i)=>v===last.target[i])&&
      camera.pitch===last.pitch&&camera.yaw===last.yaw&&camera.distance===last.distance)
      rig.restore({...camera,...stop},0);
  },[rig,viewport,spaceLayer,readingScope]);

  // A double click is a pan to one concrete display. Wait for the selected
  // projection (including a temporarily revealed layer) before resolving its
  // position. The rig already centres the camera's target in the usable area.
  const lastCentered=useRef<SpatialCanvasProps['displayPick']>(undefined);
  useEffect(()=>{
    const pick=props.displayPick;
    if(!pick?.center||lastCentered.current===pick||!rig||props.projectionPending)return;
    const node=adapter.projection.nodes.find(n=>n.renderId===pick.renderId);
    if(!node)return;
    lastCentered.current=pick;
    userInteractedRef.current=true;
    manualCameraAtRef.current=performance.now();
    if(pick.frameLayer&&!readingScope){
      rig.focusOccurrence(node.position,occurrencePeers(adapter,node.layerId,node.renderId),motionRef.current.focusMs);
      return;
    }
    const camera=rig.snapshot();
    const depth=readingScope==='overhead'?node.position[2]:camera.readingDepth;
    rig.restore({...camera,target:node.position,readingDepth:depth},motionRef.current.focusMs);
  },[props.displayPick,props.projectionPending,adapter,rig,readingScope]);

  // ------------------------------------------------------------------ semantic level hysteresis + per-frame publishing

  const requestLevel=useCallback((nextLevel:string,enter:boolean)=>{
    if(requestedLevelRef.current===nextLevel)return;
    requestedLevelRef.current=nextLevel;
    const rigInstance=rigRef.current;
    if(!rigInstance)return;
    const now=performance.now();
    if(propsRef.current.temporaryNavigation){
      // A temporary visit must not replace the user's cross-scale entry or breadcrumb history.
      detailArmedRef.current=enter;
    }else if(enter){
      navigator.enterDetail(propsRef.current.contextEntryId??propsRef.current.selectedId);
      if(propsRef.current.selectedId)navigator.noteFocus(propsRef.current.selectedId);
      navigator.markDetail(true);
      detailArmedRef.current=true;
    }else{
      if(now>=suppressRemapUntilRef.current){
        const focus=propsRef.current.selectedId;
        const target=focus?propsRef.current.resolveMacroTarget?.(focus):undefined;
        const decision=propsRef.current.resolveMacroTarget&&!target?null:navigator.exitRemap(target);
        if(decision){
          manualCameraAtRef.current=now;
          // An automatic level remap inside the reading preview must not re-level the camera on the user.
          const reading=rigInstance.isReadingView();
          const cameraState=rigInstance.getState();
          rigInstance.animateTo({
            target:decision.focus,
            distance:decision.distance,
            pitch:reading?cameraState.pitch:motionRef.current.pitchInitial,
            yaw:reading?cameraState.yaw:0,
            duration:decision.duration,
          });
        }
      }
      navigator.markDetail(false);
      detailArmedRef.current=false;
    }
    const zoom=rigInstance.getState().zoom;
    lastSemanticPublishRef.current={zoom,at:now};
    propsRef.current.onSemanticZoom(zoom);
    propsRef.current.onLevelChange(nextLevel);
  },[navigator]);

  const publishSemanticZoom=useCallback((force=false)=>{
    const rigInstance=rigRef.current;
    if(!rigInstance)return;
    const zoom=rigInstance.getState().zoom;
    const now=performance.now();
    const last=lastSemanticPublishRef.current;
    if(!force&&now-last.at<SEMANTIC_PUBLISH_MS&&rigInstance.isMoving())return;
    if(!force&&Number.isFinite(last.zoom)&&Math.abs(zoom-last.zoom)/Math.max(.2,Math.abs(last.zoom))<SEMANTIC_PUBLISH_RATIO)return;
    lastSemanticPublishRef.current={zoom,at:now};
    propsRef.current.onSemanticZoom(zoom,rigInstance.isInputMagnification());
  },[]);

  const markReady=useCallback(()=>{
    if(readyRef.current||!rigRef.current||fittedRigRef.current!==rigRef.current||!adapterRef.current)return;
    readyRef.current=true;
    const api=debugApiRef.current;
    if(api)api.ready=true;
    propsRef.current.onReady?.();
  },[]);

  /** Live world positions of concrete display render ids, falling back to their latest projected position. */
  const framingPositions=useCallback((renderIds?:readonly string[]):Vec3[]=>{
    if(!renderIds?.length)return [];
    const points:Vec3[]=[];
    for(const renderId of renderIds){
      const live=runtimeRef.current.frames.get(renderId)?.position;
      if(live){points.push(live);continue;}
      const projected=adapterRef.current?.projection.nodes.find(item=>item.renderId===renderId)?.position;
      if(projected)points.push(projected);
    }
    return points;
  },[]);

  const pendingPresentation=useRef<number|null>(null);
  // A newer projection may replace the adapter even before the next paint
  // of the same view. Cancel that callback so a stale frame cannot unlock it.
  useLayoutEffect(()=>()=>{
    if(pendingPresentation.current!==null)cancelAnimationFrame(pendingPresentation.current);
    pendingPresentation.current=null;
  },[adapter,props.viewScopeId,props.projectionPending,props.dormant]);

  const onFrame=useCallback((dtSeconds:number,scene:SpatialAdapterResult)=>{
    // Only a matching frame can publish readiness, update semantic zoom
    // or retire the marker for an in-flight creation.
    const rigInstance=rigRef.current;
    const currentAdapter=adapterRef.current;
    const instance=runtimeRef.current;
    if(!rigInstance||!currentAdapter||propsRef.current.dormant||!instance.ownsFrame(scene,currentAdapter))return false;
    const scope=propsRef.current.viewScopeId;
    if(!propsRef.current.projectionPending&&scope!==presentedScopeRef.current&&pendingPresentation.current===null){
      // R3F invokes frame callbacks before drawing. Reveal on the next frame.
      pendingPresentation.current=requestAnimationFrame(()=>{
        pendingPresentation.current=null;
        const current=propsRef.current;
        if(!current.dormant&&!current.projectionPending&&current.viewScopeId===scope&&
          adapterRef.current===currentAdapter&&instance.ownsFrame(scene,currentAdapter)){
          setPresentedScope(scope);
        }
      });
    }
    if(scope===presentedScopeRef.current&&containerRef.current?.inert)containerRef.current.inert=false;
    publishCanvasFrame(propsRef.current.handleRef);
    frameCountRef.current++;
    meterRef.current?.mark(dtSeconds*1000);
    const cameraState=rigInstance.getState();
    const now=performance.now();
    if(fittedRigRef.current===rigInstance&&currentAdapter.semantic.detailTiers.length>0){
      const level=levelRef.current;
      if(level!==detailLevelRef.current&&cameraState.zoom>=currentAdapter.semantic.enterZoom){
        requestLevel(detailLevelRef.current,true);
      }else if(level===detailLevelRef.current&&detailArmedRef.current&&cameraState.zoom<=currentAdapter.semantic.exitZoom){
        requestLevel(overviewLevelRef.current,false);
      }
    }
    publishSemanticZoom();
    if(now-lastStatsPublishRef.current>=STATS_PUBLISH_MS){
      lastStatsPublishRef.current=now;
      const sceneStats=sceneStatsRef.current;
      const stats=sceneStats??meterRef.current?.compute()??emptyFrameStats();
      instance.stats=stats;
      propsRef.current.onStats?.(stats);
    }
    markReady();
    return true;
  },[markReady,publishSemanticZoom,requestLevel]);

  // ------------------------------------------------------------------ scene callbacks

  const handleFrameStats=useCallback((stats:FrameStats)=>{
    sceneStatsRef.current=stats;
    runtimeRef.current.stats=stats;
  },[]);

  const handleMetrics=useCallback((metrics:SceneMetrics)=>{
    runtimeRef.current.metrics={...metrics};
  },[]);

  useEffect(()=>()=>detachContextEvents.current?.(),[]);
  const handleOnCreated=useCallback((state:{gl:WebGLRenderer;scene:Scene;camera:Camera;invalidate:()=>void})=>{
    detachContextEvents.current?.();
    const gl=state.gl;
    glRef.current=gl;
    renderSceneRef.current={scene:state.scene,camera:state.camera};
    runtimeRef.current.requestFrame=state.invalidate;
    const canvas=gl.domElement;
    canvas.dataset.spatialCanvas='1';
    const onLost=(event:Event)=>{
      event.preventDefault();
      // A disposed canvas can report context loss after React has removed it.
      if(!canvas.isConnected||glRef.current!==gl)return;
      errorsRef.current.push('webgl-context-lost');
      reportFallback('webgl-context-lost');
    };
    const onRestored=()=>{errorsRef.current.push('webgl-context-restored');};
    canvas.addEventListener('webglcontextlost',onLost);
    canvas.addEventListener('webglcontextrestored',onRestored);
    detachContextEvents.current=()=>{
      canvas.removeEventListener('webglcontextlost',onLost);
      canvas.removeEventListener('webglcontextrestored',onRestored);
      if(glRef.current===gl){glRef.current=null;renderSceneRef.current=null;runtimeRef.current.requestFrame=()=>{};}
      detachContextEvents.current=undefined;
    };
  },[reportFallback]);

  // ------------------------------------------------------------------ imperative handle / debug snapshot

  const buildSnapshot=useCallback(():DebugSnapshot|null=>{
    const rigInstance=rigRef.current;
    const currentAdapter=adapterRef.current;
    const instance=runtimeRef.current;
    if(!rigInstance||!currentAdapter)return null;
    const projection=currentAdapter.projection;
    const camera=rigInstance.getState();
    let visibleNodes=0;
    if(instance.frames.size>0){
      // Count only frames belonging to the *current* projection: the scene keeps fading-out frames from the
      // previous layer alive for a short transition, and they must not inflate the snapshot's node count.
      for(const node of projection.nodes){
        const frame=instance.frames.get(node.renderId);
        if(frame&&frame.visible)visibleNodes++;
      }
    }else{
      visibleNodes=projection.nodes.length;
    }
    let activeEdgeCount=0,contextEdges=0,defaultEdges=0;
    for(const edge of projection.edges){
      if(edge.state==='active')activeEdgeCount++;
      else if(edge.state==='context')contextEdges++;
      else defaultEdges++;
    }
    return {
      mode:'3d',
      quality:propsRef.current.qualityTier,
      camera,
      level:propsRef.current.level,
      zoom:camera.zoom,
      visibleNodes,
      visibleEdges:instance.metrics.edges>0?instance.metrics.edges:projection.edges.length,
      labels:visibleLabelsRef.current,
      selectedId:propsRef.current.selectedId,
      activeEdgeCount,
      edgeStates:{active:activeEdgeCount,context:contextEdges,default:defaultEdges},
      layers:projection.layers.map(layer=>({
        id:layer.id,
        weight:instance.layerWeights.get(layer.id)??layer.weightTarget,
      })),
      navigation:navigator.snapshot(),
      stats:instance.stats,
      metrics:{...instance.metrics,labels:visibleLabelsRef.current},
      errors:[...errorsRef.current,...instance.errors],
      viewOffset:rigInstance.getVisibleViewport(),
      viewOffsetPixels:rigInstance.getViewOffsetPixels(),
      // A wheel/drag can still change the next frame after a cinematic move
      // has ended. Report settled only when the rig no longer requests frames.
      animating:rigInstance.isMoving(),
      projectionLevel:adapterRef.current?.projection.level??null,
      viewport:{width:containerRef.current?.clientWidth??1,height:containerRef.current?.clientHeight??1},
      sceneFrameCount:instance.frames.size,
    };
  },[navigator]);

  const handleSnapshot=useCallback(():SpatialRuntimeSnapshot=>{
    const snapshot=buildSnapshot();
    if(snapshot)return snapshot;
    return {
      mode:'3d',
      quality:propsRef.current.qualityTier,
      camera:rigRef.current?.getState()??emptyCameraState(),
      level:propsRef.current.level,
      zoom:rigRef.current?.getState().zoom??.52,
      visibleNodes:0,
      visibleEdges:0,
      labels:0,
      selectedId:propsRef.current.selectedId,
      activeEdgeCount:0,
      edgeStates:{active:0,context:0,default:0},
      layers:[],
      navigation:navigator.snapshot(),
      stats:emptyFrameStats(),
      metrics:{nodes:0,edges:0,labels:0,drawCalls:0,triangles:0},
      errors:[...errorsRef.current],
    };
  },[buildSnapshot,navigator]);

  const suppressRemapFor=useCallback((durationMs:number)=>{
    suppressRemapUntilRef.current=performance.now()+Math.max(0,durationMs)+300;
  },[]);

  const handleFitMacro=useCallback(()=>{
    requestedRatio.current=1;
    manualCameraAtRef.current=performance.now();
    const rigInstance=rigRef.current;
    const currentAdapter=adapterRef.current;
    if(!rigInstance||!currentAdapter?.macroBounds)return;
    const reading=propsRef.current.readingContext;
    // The editor's explicit fit is a framing command. Do not run the
    // return-from-detail flight or block the next edit for its duration.
    const duration=currentAdapter.authoredLayers&&!reading&&!rigInstance.isReadingView()?0:motionRef.current.detailExitMs;
    suppressRemapFor(duration);
    navigator.markDetail(false);
    runtimeRef.current.emphasizedIds.clear();
    if(reading&&layeredReading(reading.scope)){
      rigInstance.restore({...rigInstance.snapshot(),...readingStop(currentAdapter.readingPlanes??[],reading.layerId)},duration);
      return;
    }
    if(overviewReading(reading?.scope)||reading?.scope==='focus'&&reading.subjectRenderId){
      frameFocus(rigInstance,duration);
      return;
    }
    if(currentAdapter.authoredLayers&&!reading)userInteractedRef.current=true;
    fitCanvas(rigInstance,currentAdapter,duration,reading?.scope==='space');
  },[navigator,suppressRemapFor,frameFocus]);

  /** Research-layer target precomputed from the bundle anchors so entering needs only one animation. */
  const detailFocusFor=useCallback((entryMacroId:string,_recordId?:string):Vec3|null=>{
    const currentAdapter=adapterRef.current;
    if(!currentAdapter)return null;
    // Details are grouped under their primary skeleton anchor, so entering from that node frames its own
    // context instead of a global research centre.
    const researchLayer=currentAdapter.spatialConfig.layers.find(layer=>layer.semanticLevel==='research');
    const zoom=researchLayer?.depth??-4.4;
    const detailCenter=currentAdapter.projection.detailCenters?.[entryMacroId];
    if(detailCenter)return [detailCenter[0],detailCenter[1],detailCenter[2]];
    const macro=currentAdapter.macroPositions.get(entryMacroId);
    if(macro)return [macro[0],macro[1],currentAdapter.projection.focusDepth??zoom];
    return null;
  },[]);

    const focusPositionFor=useCallback((recordId:string|undefined):Vec3|null=>{
    const currentAdapter=adapterRef.current;
    if(!currentAdapter)return null;
    if(recordId){
      const detailed=currentAdapter.nodePositions.get(recordId);
      if(detailed)return detailed;
      const macro=currentAdapter.macroPositions.get(recordId);
      if(macro)return macro;
    }
    return null;
  },[]);

  const handleFocus=useCallback((recordId:string)=>{
    const rigInstance=rigRef.current;
    if(!rigInstance)return;
    propsRef.current.onSelect(recordId);
    if(levelRef.current!==overviewLevelRef.current)navigator.noteFocus(recordId);
    const position=focusPositionFor(recordId);
    if(position)rigInstance.focusNode(position,{distance:rigInstance.getState().distance,duration:motionRef.current.focusMs});
  },[focusPositionFor,navigator]);

  const handleLocate=useCallback((recordId:string,renderId?:string,requestedZoom?:number,options?:{visibleOnly?:boolean;instant?:boolean;anchor?:{x:number;y:number};framingRenderIds?:readonly string[];distance?:number}):boolean=>{
    const rigInstance=rigRef.current,currentAdapter=adapterRef.current;
    const node=currentAdapter?.projection.nodes.find(item=>item.kind==='record'&&item.entityId===recordId&&(!renderId||item.renderId===renderId));
    const position=renderId?node?.position:currentAdapter?.nodePositions.get(recordId);
    if(!rigInstance||!currentAdapter||!position||!node)return false;
    const layer=currentAdapter.projection.layers.find(item=>item.id===node.layerId);
    const frame=runtimeRef.current.frames.get(node.renderId);
    if(options?.visibleOnly&&(!layer||layer.weightTarget<=0||!frame?.visible))return false;
    const currentZoom=rigInstance.getState().zoom;
    const zoom=requestedZoom??(node.semanticLevel>=2&&(!layer||layer.weightTarget<=0)
      ?Math.max(currentZoom,currentAdapter.semantic.enterZoom*1.16):currentZoom);
    const distance=options?.distance
      ??distanceForSemanticZoom({fitDistance:Math.max(1,rigInstance.getFitDistance()),zoom,
      overviewScale:Math.max(.01,motionRef.current.semanticOverviewScale)});
    const duration=options?.instant?0:motionRef.current.focusMs;
    // Real connected displays (adjacent author layer) that must remain recognizable after the move.
    const framing=options?.framingRenderIds?framingPositions(options.framingRenderIds):[];
    const framingOption=framing.length>0?{frame:framing}:undefined;
    userInteractedRef.current=true;
    manualCameraAtRef.current=performance.now();
    const visible=rigInstance.getVisibleViewport();
    let offset=options?.anchor?{x:options.anchor.x-(visible.x+visible.width/2),y:options.anchor.y-(visible.y+visible.height/2)}:undefined;
    const reading=propsRef.current.readingContext;
    if(reading&&reading.subjectRenderId===node.renderId&&options?.distance!==undefined&&!framingOption){
      const layers=currentAdapter.projection.layers;
      const index=layers.findIndex(item=>item.id===node.layerId);
      const adjacent=currentAdapter.projection.nodes.filter(other=>reading.targetRenderIds.has(other.renderId)&&
        (other.layerId===layers[index-1]?.id||other.layerId===layers[index+1]?.id));
      offset=rigInstance.readingOffset(position,adjacent.map(other=>other.position),distance,offset);
    }
    rigInstance.focusNode(position,{distance,duration,...framingOption,offset});
    return true;
  },[framingPositions]);

  const handleScreenAnchorForDisplay=useCallback((renderId:string)=>{
    const rigInstance=rigRef.current,currentAdapter=adapterRef.current;
    if(!rigInstance||!currentAdapter)return undefined;
    const node=currentAdapter.projection.nodes.find(item=>item.renderId===renderId);
    const frame=runtimeRef.current.frames.get(renderId);
    const position=frame?.position??node?.position;
    if(!position)return undefined;
    const projected=rigInstance.projectToScreen(position);
    const inFront=Number.isFinite(projected.ndcZ)&&projected.ndcZ>-1&&projected.ndcZ<1;
    return resolveScreenAnchor({x:projected.x,y:projected.y,inFront},rigInstance.getVisibleViewport());
  },[]);

  const handleRestoreCamera=useCallback((snapshot:CameraStateSnapshot)=>{
    const rigInstance=rigRef.current;
    if(!rigInstance)return;
    userInteractedRef.current=true;
    manualCameraAtRef.current=performance.now();
    suppressRemapFor(1000);
    detailArmedRef.current=levelRef.current!==overviewLevelRef.current;
    requestedRatio.current=1;
    const current=propsRef.current;
    if(current.readingContext&&spatialReading(current.readingContext.scope)){
      const {scope,subjectRenderId,layerId}=current.readingContext;
      spaceVisit.current={rig:rigInstance,view:current.viewScopeId,subject:subjectRenderId,layer:layerId,scope};
    }
    const from=rigInstance.getState().readingDepth;
    const moveDepth=current.readingContext?.scope==='overhead'&&from!==undefined&&
      snapshot.readingDepth!==undefined&&from!==snapshot.readingDepth;
    rigInstance.restore(snapshot,moveDepth?motionRef.current.focusMs:0);
    lastSemanticPublishRef.current={zoom:snapshot.zoom,at:performance.now()};
  },[suppressRemapFor]);

  const handleEnterDetail=useCallback((recordId?:string)=>{
    manualCameraAtRef.current=performance.now();
    const rigInstance=rigRef.current;
    const currentAdapter=adapterRef.current;
    if(!rigInstance||!currentAdapter)return;
    const requested=recordId??propsRef.current.selectedId??undefined;
    if(currentAdapter.semantic.detailTiers.length===0){
      if(requested&&(currentAdapter.nodePositions.has(requested)||currentAdapter.macroPositions.has(requested)))handleFocus(requested);
      return;
    }
    // A synthetic topic-group node is not a historical record; navigate via its primary macro anchor.
    const group=currentAdapter.groups.find(candidate=>candidate.renderId===requested);
    const explicitEntry=group?(group.macroIds.length===1?group.macroIds[0]:null):propsRef.current.contextEntryId??requested;
    const entryMacroId=navigator.resolveEntryMacroId(explicitEntry);
    const currentZoom=rigInstance.getState().zoom;
    const targetZoom=clamp(Math.max(currentAdapter.semantic.enterZoom*1.12,currentZoom*1.28),.2,6);
    const distance=distanceForSemanticZoom({
      fitDistance:Math.max(1,rigInstance.getFitDistance()),
      zoom:targetZoom,
      overviewScale:Math.max(.01,motionRef.current.semanticOverviewScale),
    });
    const researchLayer=currentAdapter.spatialConfig.layers.find(layer=>layer.semanticLevel==='research');
    const groupFocus=(()=>{
      if(!group)return null;
      const researchDepth=researchLayer?.depth??-4.4;
      let x=0,y=0,z=0,count=0;
      for(const memberId of group.memberIds){
        const primary=currentAdapter.anchors.filter(anchor=>anchor.recordId===memberId).sort((left,right)=>right.weight-left.weight)[0];
        const detailCenter=primary?currentAdapter.projection.detailCenters?.[primary.macroRecordId]:undefined;
        const position=detailCenter??(primary?currentAdapter.macroPositions.get(primary.macroRecordId):undefined);
        if(!position)continue;
        x+=position[0];y+=position[1];z+=position[2]??researchDepth;count++;
      }
      if(count>0)return [x/count,y/count,z/count] as Vec3;
      return [group.position[0],group.position[1],researchDepth] as Vec3;
    })();
    const focus=groupFocus??(entryMacroId?detailFocusFor(entryMacroId,requested):null)??focusPositionFor(requested);
    if(!focus)return;
    if(group)propsRef.current.onSelect(group.renderId);
    navigator.enterDetail(explicitEntry);navigator.markDetail(true);
    pendingDetailFocusRef.current={recordId:requested,entryMacroId,distance};
    // The reading preview keeps its own shooting angle; an edit-mode detail entry still levels back to the
    // authored default orientation.
    const reading=rigInstance.isReadingView();
    const cameraState=rigInstance.getState();
    rigInstance.animateTo({
      target:focus as Vec3,
      distance,
      pitch:reading?cameraState.pitch:motionRef.current.pitchInitial,
      yaw:reading?cameraState.yaw:0,
      duration:motionRef.current.detailEnterMs*1.15,
    });
    // The level change is published by the frame loop once the camera actually crosses `enterZoom`;
    // publishing it here makes the parent rebuild at the old zoom and can trigger an immediate re-map back.
  },[detailFocusFor,focusPositionFor,handleFocus,navigator]);

  const handleZoomTo=useCallback((zoom:number)=>{
    const rigInstance=rigRef.current;
    if(!rigInstance)return;
    userInteractedRef.current=true;
    // The semantic-zoom callback is published by the frame loop from the camera's actual zoom; publishing
    // the requested zoom up-front would make the parent swap layers before the camera arrives there.
    rigInstance.zoomToSemantic(zoom,motionRef.current.focusMs);
  },[]);

  const handleReturnToEntry=useCallback(()=>{
    manualCameraAtRef.current=performance.now();
    const rigInstance=rigRef.current;
    if(!rigInstance)return;
    const decision=navigator.explicitReturnDecision();
    if(!decision)return;
    suppressRemapFor(decision.duration);
    runtimeRef.current.emphasizedIds.clear();
    // Return-to-entry is a camera move inside the current mode: the reading preview must not lose the tilt
    // the user (or the preview default) is currently holding.
    const reading=rigInstance.isReadingView();
    const cameraState=rigInstance.getState();
    rigInstance.animateTo({
      target:decision.focus,
      distance:decision.distance,
      pitch:reading?cameraState.pitch:motionRef.current.pitchInitial,
      yaw:reading?cameraState.yaw:0,
      duration:decision.duration,
    });
  },[navigator,suppressRemapFor]);

  const handleToggleReducedMotion=useCallback((value?:boolean)=>{
    setReducedOverride(previous=>value??!(previous??(propsRef.current.reducedMotion||osReducedMotion)));
  },[osReducedMotion]);

  const handleSetViewOffset=useCallback((offset:{x:number;y:number}|null)=>{setDebugViewOffset(offset);},[]);

  const handleSimulateContextLoss=useCallback(()=>{
    const gl=glRef.current;
    if(!gl){
      errorsRef.current.push('simulate-context-loss-unavailable');
      reportFallback('webgl-context-lost');
      return;
    }
    try{
      const extension=gl.getContext().getExtension('WEBGL_lose_context');
      if(extension)extension.loseContext();
      else reportFallback('webgl-context-lost');
    }catch{
      reportFallback('webgl-context-lost');
    }
  },[reportFallback]);

  const handleCloseDebug=useCallback(()=>setDebugOpen(false),[]);
  const handleToggleDebug=useCallback(()=>setDebugOpen(previous=>!previous),[]);
  const handleResetMotion=useCallback(()=>{motionStore.reset();},[]);

  const {capture,request:requestIllustration}=useIllustration();
  // Attention drives both the WebGL ring and contrast of the HTML overlays.
  // Keep the committed projection identity for frame ownership, but omit the
  // editor's attention from both renderers for the exported frame.
  const illustrationAdapter=useMemo(()=>{
    if(!capture||!adapter.editAttention)return undefined;
    const {editAttention,...illustration}=adapter;
    return illustration;
  },[adapter,capture]);
  const handle=useMemo<SpatialHandle>(()=>({
    capturePng:framing=>{
      const host=containerRef.current,gl=glRef.current,scene=renderSceneRef.current;
      if(!host||!gl||!scene||propsRef.current.projectionPending||(!readyRef.current&&!propsRef.current.dormant)||gl.getContext().isContextLost())
        return Promise.reject(Error('画布尚未准备好'));
      const adapter=adapterRef.current;
      const copy=()=>{
        if(host!==containerRef.current||gl!==glRef.current||adapter!==adapterRef.current||propsRef.current.projectionPending)
          throw Error('画布已变化，请重新导出');
        const content=framing==='content'&&adapter&&!propsRef.current.readingContext?{
          records:adapter.projection.nodes.filter(n=>n.kind==='record'),
          labels:screenPositionsRef.current,edges:authoredEdgeRef.current?.pickGeometry()??[],
        }:undefined;
        return captureCanvasPng(host,gl.domElement,()=>gl.render(scene.scene,scene.camera),content);
      };
      // A topic diagram should read the same when exported from an active
      // authoring selection. Layered reading keeps its authored focus cues.
      return !propsRef.current.readingContext&&adapter?.projection.nodes.some(node=>node.topic)?requestIllustration(copy):copy();
    },
    hasDisplayFrame:renderId=>{
      const scene=adapterRef.current,instance=runtimeRef.current;
      return !!scene&&!propsRef.current.projectionPending&&instance.frameSerialFor(scene.projection)!==null&&
        instance.frames.get(renderId)?.visible===true;
    },
    revealDisplayInView:(renderId,group,previous)=>{
      const camera=rigRef.current,scene=adapterRef.current;
      if(!camera||!scene?.authoredLayers||propsRef.current.projectionPending||propsRef.current.readingContext)return false;
      const node=scene.projection.nodes.find(n=>n.kind==='record'&&n.renderId===renderId);
      if(!node||!scene.projection.layers.some(layer=>layer.id===node.layerId&&layer.weightTarget>0))return false;
      const parentId=node.topic?.parentRenderId;
      const parent=parentId?scene.projection.nodes.find(n=>n.renderId===parentId):undefined;
      const groupNodes=group?scene.projection.nodes.filter(n=>n.kind==='record'&&n.layerId===node.layerId&&group.has(n.renderId)):[];
      if(group&&groupNodes.length!==group.size)return false;
      // An earlier selection is a soft anchor, never a readiness condition:
      // it can have disappeared in the edit that produced the new branch.
      const last=previous&&parent&&previous!==renderId&&previous!==parentId
        ?scene.projection.nodes.find(n=>n.renderId===previous&&n.layerId===node.layerId&&n.topic?.parentRenderId===parentId):undefined;
      const peers=groupNodes.filter(n=>n!==node&&n!==parent&&n!==last);
      const label=scene.labels.get(renderId)?.label??'';
      const margin=selectedTitleMargin(label,!!node.topic&&!node.topic.parentRenderId,camera.getVisibleViewport().width);
      const context=parent?{...EDIT_REVEAL_INSETS,markers:layerMarkers(scene,node.layerId)}:undefined;
      const protectedPoints=[...(parent?[parent.position]:[]),...(last?[last.position]:[]),...peers.map(peer=>peer.position)];
      camera.revealOutside(node.position,controlRects(camera.element,false),margin,protectedPoints,context);
      return true;
    },
    focus:handleFocus,
    locate:handleLocate,
    listVisibleRelations:()=>{
      const scene=adapterRef.current?.projection;
      if(!scene)return [];
      const layers=new Set(scene.layers.filter(layer=>layer.weightTarget>0).map(layer=>layer.id));
      const nodes=new Set(scene.nodes.filter(node=>layers.has(node.layerId)).map(node=>node.renderId));
      const edges=scene.edges.filter(edge=>edge.endpointRenderIds.every(renderId=>nodes.has(renderId)));
      return adapterRef.current?.authoredLayers?visibleAuthoredBranches(edges):edges;
    },
    restoreCamera:handleRestoreCamera,
    openEditingView:()=>{
      const camera=rigRef.current,scene=adapterRef.current;
      if(!camera||!scene)return;
      // Switching from the reader opens editor panels in the same commit.
      // ResizeObserver still describes the previous, wider aperture here.
      applyViewOffset();
      openWorkspace(camera,scene,propsRef.current.focusLayerId,propsRef.current.selectedNodeRenderId);
    },
    fitMacro:handleFitMacro,
    enterDetail:handleEnterDetail,
    zoomTo:handleZoomTo,
    returnToEntry:handleReturnToEntry,
    cameraState:()=>rigRef.current?.getState()??emptyCameraState(),
    snapshot:handleSnapshot,
    screenAnchorForDisplay:handleScreenAnchorForDisplay,
    toggleReducedMotion:handleToggleReducedMotion,
  }),[requestIllustration,applyViewOffset,handleFocus,handleLocate,handleRestoreCamera,handleFitMacro,handleEnterDetail,handleZoomTo,handleReturnToEntry,handleSnapshot,handleScreenAnchorForDisplay,handleToggleReducedMotion]);

  useEffect(()=>{
    propsRef.current.handleRef.current=handle;
    return ()=>{
      if(propsRef.current.handleRef.current===handle)propsRef.current.handleRef.current=null;
    };
  },[handle]);

  useEffect(()=>{
    const api:SpatialDebugApi={
      version:1,
      ready:false,
      mode:'3d',
      snapshot:()=>buildSnapshot(),
      actions:{
        fitMacro:handleFitMacro,
        enterDetail:recordId=>handleEnterDetail(recordId),
        zoomTo:handleZoomTo,
        returnToEntry:handleReturnToEntry,
        focus:handleFocus,
        setMotion:partial=>{motionStore.update(partial);},
        setViewOffset:handleSetViewOffset,
        simulateContextLoss:handleSimulateContextLoss,
        setGuides:(visible:boolean)=>{runtimeRef.current.showGuides=visible;runtimeRef.current.requestFrame();},
      },
      diagnose:()=>{
        const adapterNow=adapterRef.current;
        const rigNow=rigRef.current;
        const container=containerRef.current;
        if(!adapterNow||!rigNow||!container)return null;
        const frames=runtimeRef.current.frames;
        const camera=rigNow.camera;
        const width=Math.max(1,container.clientWidth),height=Math.max(1,container.clientHeight);
        const project=(point:readonly number[])=>{
          const vector=new Vector3(point[0]!,point[1]!,point[2]!).project(camera);
          return {x:(vector.x*.5+.5)*width,y:(-vector.y*.5+.5)*height,inFront:vector.z<1};
        };
        const nodes=adapterNow.projection.nodes.map(node=>{
          const frame=frames.get(node.renderId);
          const label=screenPositionsRef.current.get(node.renderId);
          return {renderId:node.renderId,entityId:node.entityId,layerId:node.layerId,kind:node.kind,semanticLevel:node.semanticLevel,projectionPosition:node.position,frame:frame?{visible:frame.visible,opacity:frame.opacity,weight:frame.weight,position:frame.position,relationEndpoint:!!frame.relationEndpoint}:null,screen:project(frame?.position??node.position),labelVisible:!!label?.visible};
        });
        return {level:adapterNow.projection.level,zoom:rigNow.getState().zoom,extraZoom:rigNow.getExtraZoom?.(),cameraTarget:rigNow.getState().target,layerWeights:[...runtimeRef.current.layerWeights],guides:runtimeRef.current.showGuides,
          // Actual GPU reading endpoints (world space) plus the concrete displays they join.
          readingPlanes:adapterNow.readingPlanes?.map(({id,corners})=>({id,optics:runtimeRef.current.overheadFocus.get(id),corners:corners.map(project),
            worldWidth:Math.hypot(...corners[0].map((v,i)=>v-corners[1][i]))})),
          readingLinks:runtimeRef.current.readingLinks.map(link=>({layerId:link.layerId,fromRenderId:link.fromRenderId,toRenderId:link.toRenderId,from:link.from,to:link.to,...(link.via?{via:link.via}:{})})),
          readingLayerId:propsRef.current.readingContext?.layerId??null,
          readingSubjectRenderId:propsRef.current.readingContext?.subjectRenderId??null,
          readingTargetRenderIds:propsRef.current.readingContext?[...propsRef.current.readingContext.targetRenderIds]:[],
          readingTrail:runtimeRef.current.readingTrail.map(({fromRenderId,toRenderId,from,to})=>({fromRenderId,toRenderId,from,to})),
          trailRenderIds:propsRef.current.readingContext?.trailRenderIds??[],
          relatedRenderIds:[...(propsRef.current.readingContext?.relatedRenderIds??[])],
          nextRenderId:propsRef.current.readingContext?.nextRenderId??null,
          currentFrameSerial:runtimeRef.current.frameSerialFor(adapterNow.projection),
          firstPublishedAt:runtimeRef.current.firstPublishedAtFor(adapterNow.projection),nodes};
      },
      hitAt:(x,y)=>probeRef.current?.(x,y)??null,
      errors:errorsRef.current,
    };
    debugApiRef.current=api;
    (window as unknown as {__spatialDebug?:SpatialDebugApi}).__spatialDebug=api;
    return ()=>{
      debugApiRef.current=null;
      const globalWindow=window as unknown as {__spatialDebug?:SpatialDebugApi};
      if(globalWindow.__spatialDebug===api)delete globalWindow.__spatialDebug;
    };
  },[buildSnapshot,handleEnterDetail,handleFitMacro,handleFocus,handleReturnToEntry,handleSetViewOffset,handleSimulateContextLoss,handleZoomTo,reportFallback]);

  useEffect(()=>()=>{
    gesturesRef.current?.dispose();
    gesturesRef.current=null;
    runtimeRef.current.reset();
  },[]);

  // ------------------------------------------------------------------ render

  const showCanvas=!fallback;
  // Only the legacy time-driven edge shader and live diagnostics need
  // continuous frames. A reading camera and authored transitions wake
  // their own frames until they settle, just like editing gestures.
  // The empty editor is the same working canvas as the first node and
  // its undo. It has no time-driven edges and can sleep between commands.
  const demand=props.dormant||adapter.authoredLayers&&!debugOpen;
  // Reading preview: the HUD names the single layer the reading focus lives in (its label, never the bare id).
  const readingLayerId=props.readingContext?.layerId??null;
  const captionLayer=readingScope==='all'?null:readingLayerId??props.focusLayerId;
  const pairs=useMemo(()=>relationPairs(adapter.semanticGeometry,captionLayer),[adapter.semanticGeometry,captionLayer]);
  const roleSelection=readingScope==='focus'&&!props.projectionPending&&!props.suppressDoubleSelectNavigation&&!props.placement?props.onSelectRelation:undefined;
  const readingLayerLabel=readingLayerId?adapter.spatialConfig.layers.find(layer=>layer.id===readingLayerId)?.label:undefined;

  return <><div
    className="spatial-canvas-host" inert={props.dormant||props.viewScopeId!==presentedScope||undefined}
    ref={containerRef}
    data-spatial-host="1"
    data-quality={props.qualityTier}
    style={{position:'absolute',inset:0,overflow:'hidden',touchAction:'none',userSelect:'none',background:visualTokens.color.background}}>
    {showCanvas&&<CanvasErrorBoundary onError={reportFallback}>
      <Canvas
        camera={cameraInstance}
        dpr={quality.pixelRatio}
        gl={{antialias:quality.antialias,alpha:false,stencil:false,depth:true,powerPreference:'high-performance'}}
        frameloop={demand?'demand':'always'}
        onCreated={handleOnCreated}
        style={{position:'absolute',inset:0}}
      >
        <color attach="background" args={[visualTokens.color.background]}/>
        {rig&&<CommittedScene viewScopeId={props.viewScopeId} illustrationAdapter={illustrationAdapter} captureIllustration={capture?.paint} dormant={props.dormant} preparingFirstRecord={props.preparingFirstRecord}
          selectedRelationId={capture?undefined:props.selectedRelationId}
          selectedRelationRenderId={capture?undefined:props.selectedRelationRenderId}
          roleSelectionEnabled={!!roleSelection}
          labelFocusIds={capture?undefined:props.focusContextRenderIds}
          level={props.level}
          semanticZoom={props.semanticZoom}
          runtime={runtime}
          rig={rig}
          adapter={adapter}
          selectedNodeRenderId={capture?null:props.selectedNodeRenderId}
          selectedNodeRenderIds={capture?undefined:props.selectedNodeRenderIds}
          searchMatchRenderIds={capture?undefined:props.searchMatchRenderIds}
          readingContext={props.readingContext}
          authoredEdgeRef={authoredEdgeRef}
          quality={quality}
          motion={storeMotion}
          reducedMotion={reducedMotion}
          selectedId={capture?null:props.selectedId}
          hoveredRenderId={capture?null:hoveredRenderId}
          viewOffset={sceneViewOffset}
          onFrame={onFrame}
          onFrameStats={handleFrameStats}
          onMetrics={handleMetrics}
        />}
      </Canvas>
    </CanvasErrorBoundary>}

    {!props.dormant&&<>
    <LabelLayer
      workLayerId={capture?undefined:props.workLayerId}
      pairs={pairs}
      projection={adapter.projection}
      adapter={illustrationAdapter??adapter}
      labels={adapter.labels}
      showNodeContentAction={props.showNodeContentAction}
      contentRecordIds={props.contentRecordIds}
      recordAppearances={props.recordAppearances}
      onOpenNodeContent={props.onOpenNodeContent}
      camera={rig}
      runtime={runtime}
      motion={storeMotion}
      quality={quality}
      selectedId={capture?null:props.selectedId}
      selectedNodeRenderId={capture?null:props.selectedNodeRenderId}
      focusContextRenderIds={capture?undefined:props.focusContextRenderIds}
      readingContext={props.readingContext}
      hoveredRenderId={capture?null:hoveredRenderId}
      reducedMotion={reducedMotion}
      screenPositions={screenPositionsRef}
      draggedTitle={props.nodeDrag?draggedTitle:undefined}
      onVisibleCount={count=>{visibleLabelsRef.current=count;}}
    />

    {adapter.authoredLayers&&<AuthoredEdgeLabels records={adapter.labels} fieldRef={authoredEdgeRef} camera={cameraInstance} screenPositions={screenPositionsRef} runtime={runtime}
      focusedSelection={!capture&&readingScope==='focus'&&!!props.selectedRelationId}
      onSelectRole={roleSelection}
      onSelectTitle={capture||props.projectionPending||props.suppressDoubleSelectNavigation||props.placement?undefined:props.onSelectRelation}
      activeLayerId={captionLayer} pairs={pairs} semantics={adapter.semanticGeometry?.bySegment}
      selectedNodeRenderIds={capture?undefined:props.selectedNodeRenderIds} semanticZoom={props.semanticZoom} spaceSubject={spaceSubject}
      readingSubject={props.readingContext?.subjectRenderId}/>}

    {showCanvas&&<SpatialHud
      adapter={adapter} preparing={!!props.projectionPending||!rig}
      runtime={runtime}
      camera={rig}
      qualityTier={props.qualityTier}
      level={props.level}
      readingLayerId={readingLayerId}
      readingLayerLabel={readingLayerLabel}
      focusLayerId={props.focusLayerId}
      visibleCount={props.visibleCount}
      hiddenCount={props.hiddenCount}
      warnings={adapter.warnings}
      warningCount={props.warningCount}
      hasDetail={adapter.semantic.detailTiers.length>0}
      debugOpen={debugOpen}
      reducedMotion={reducedMotion}
      throttleMs={storeMotion.hudThrottleMs}
      getNavigation={()=>navigator.snapshot()}
      getLabels={()=>labelsRef.current}
      onToggleDebug={handleToggleDebug}
      onFitMacro={handleFitMacro}
      onEnterDetail={()=>handleEnterDetail()}
      onReturnToEntry={handleReturnToEntry}
      onSetDistance={distance=>{requestedRatio.current=1;rig?.animateTo({distance});}}
    />}

    {debugOpen&&showCanvas&&<DebugPanel
      motion={storeMotion}
      qualityTier={props.qualityTier}
      runtime={runtime}
      camera={rig}
      throttleMs={Math.max(120,storeMotion.hudThrottleMs)}
      layers={adapter.spatialConfig.layers.map(layer=>({id:layer.id,label:layer.label??layer.id,depth:layer.depth,semanticLevel:layer.semanticLevel}))}
      getNavigation={()=>navigator.snapshot()}
      getErrors={()=>errorsRef.current}
      getLabels={()=>labelsRef.current}
      onMotionChange={partial=>{motionStore.update(partial);}}
      onResetMotion={handleResetMotion}
      onClose={handleCloseDebug}
      onFitMacro={handleFitMacro}
      onEnterDetail={()=>handleEnterDetail()}
      onReturnToEntry={handleReturnToEntry}
      onSetViewOffset={handleSetViewOffset}
      onSimulateContextLoss={handleSimulateContextLoss}
    />}

    </>}
    {fallback&&<div className="spatial-fallback" role="alert" data-spatial-fallback="1">
      <p>三维画布暂不可用</p>
    </div>}
  </div>{!props.dormant&&props.viewScopeId!==presentedScope&&<div className="spatial-presentation-wait" role="status"><progress aria-label="正在切换读法"/></div>}</>;
}
