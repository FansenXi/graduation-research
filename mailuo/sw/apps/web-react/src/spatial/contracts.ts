import type {PerspectiveCamera} from 'three';
import type {ID, DataOrganization, RecordEntity, RelationEntity, ViewDefinition} from '../../../../packages/core-model/src/index.js';
import type {
  Bounds3, CrossScaleAnchor, SpatialConfig, SpatialEdge, SpatialLayerState, SpatialNode,
  SpatialProjection, SpatialVisuals, Vec3,
} from '../../../../packages/spatial-engine/src/index.js';
import type {ConnectionExpansionConfig, PresentationConfig} from '../../../../packages/presentation-engine/src/index.js';
import type {GraphProjection} from '../../../../packages/core-model/src/index.js';
import type {SelectRelationLine} from '../network-display.js';
import type {ResolvedAuthoredEdgeStyle} from './scene/AuthoredEdgeField.js';
import type {AuthoredCanvasNodeStyle} from '../authored-node-styles.js';

export type QualityTier='lite';

export interface QualitySettings {
  tier:QualityTier;
  pixelRatio:number;
  curveSegments:number;
  depthOfField:boolean;
  antialias:boolean;
  shadow:boolean;
  edgeBudget:number;
  labelMinWeight:number;
}

export interface MotionConfig {
  /** Hover feedback duration, ms. */
  hoverMs:number;
  /** Selecting / focusing a node. */
  focusMs:number;
  /** Camera dive into the research layer. */
  detailEnterMs:number;
  /** Camera pull-back from the research layer. */
  detailExitMs:number;
  /** Layer weight crossfade. */
  layerFadeMs:number;
  /** Inspector / evidence panel transition. */
  panelMs:number;
  /** Damped camera approach time constant (ms). */
  dampingMs:number;
  wheelZoomSpeed:number;
  ctrlZoomSpeed:number;
  pinchZoomSpeed:number;
  panSpeed:number;
  pitchInitial:number;
  pitchMax:number;
  yawLimit:number;
  /** Semantic zoom reference: zoom = overviewScale * fitDistance / distance. */
  semanticOverviewScale:number;
  labelThrottleMs:number;
  hudThrottleMs:number;
  remapSwitchMargin:number;
  remapMidpointRatio:number;
  remapMinIntervalMs:number;
  /** Depth-of-field focus range in world units. */
  dofFocusRange:number;
  dofBokehScale:number;
}

export interface CameraStateSnapshot {
  /** Optical focus on the overhead stack. Independent of the aim point while panning. */
  readingDepth?:number;
  position:Vec3;
  target:Vec3;
  distance:number;
  yaw:number;
  pitch:number;
  /** Semantic zoom derived from distance, semantic extra zoom and the macro fit distance. */
  zoom:number;
  /** Extra zoom applied after the camera reached its comfortable minimum distance (content scaling). */
  extraZoom?:number;
  fitDistance:number;
}

export interface CameraRigOptions {
  dom:HTMLElement;
  width:number;
  height:number;
  fov:number;
  near:number;
  far:number;
  motion:MotionConfig;
  reducedMotion:boolean;
  onStateChange?:(state:CameraStateSnapshot)=>void;
}

/** Imperative camera contract shared by the scene, gestures and debug tooling. */
export interface CameraRigLike {
  readonly camera:PerspectiveCamera;
  getState():CameraStateSnapshot;
  update(dtSeconds:number):void;
  isMoving?():boolean;
  resize(width:number,height:number):void;
  fitBounds(bounds:Bounds3,options?:{duration?:number;padding?:number}):void;
  animateTo(target:{position?:Vec3;target?:Vec3;distance?:number;yaw?:number;pitch?:number;duration?:number}):void;
  focusNode(position:Vec3,options?:{distance?:number;duration?:number;offset?:{x:number;y:number};frame?:readonly Vec3[];margin?:number}):void;
  zoomToSemantic(zoom:number,duration?:number):void;
  getExtraZoom?():number;
  setViewOffset(offset:{x:number;y:number;width:number;height:number}|null,viewport:{width:number;height:number}):void;
  snapshot():CameraStateSnapshot;
  restore(snapshot:CameraStateSnapshot,duration?:number):void;
  dispose():void;
}

export interface LabelRecord {
  renderId:string;
  entityId?:string;
  label:string;
  subLabel?:string;
  /** Only records shown on multiple layers need a location in their title. */
  layerQualifier?:string;
  /** Original date as written in the project, including ranges and uncertain years. */
  dateLabel?:string;
  priority:number;
  layerId:string;
  kind:'record'|'aggregate'|'portal'|'group';
}

export interface SpatialAdapterResult {
  readingPlanes?:readonly import('./pyramid.js').ReadingPlane[];
  editAttention?:ReadingContext;
  authoredLayers?:boolean;
  semanticGeometry?:import('../authored-edge-semantics.js').SemanticGeometry;
  authoredEdgeStyles?:ReadonlyMap<string,ResolvedAuthoredEdgeStyle>;
  authoredNodeStyles?:ReadonlyMap<string,AuthoredCanvasNodeStyle>;
  recordLabel:(id:string)=>string|undefined;
  projection:SpatialProjection;
  labels:Map<string,LabelRecord>;
  macroPositions:Map<ID,Vec3>;
  nodePositions:Map<ID,Vec3>;
  macroBounds:Bounds3|null;
  researchBounds:Bounds3|null;
  anchors:CrossScaleAnchor[];
  /** View-only mid-scale groups (专题与技术层); never historical records. */
  groups:{id:string;renderId:string;label:string;position:Vec3;macroIds:ID[];memberIds:ID[]}[];
  layers:SpatialLayerState[];
  semantic:{enterZoom:number;exitZoom:number;overviewScale:number;granularityField:string;overviewTiers:string[];detailTiers:string[]};
  spatialConfig:SpatialConfig;
  visuals:SpatialVisuals;
  /** Resolved presentation contract (schema + view + legacy fallbacks) used by this adapter result. */
  presentation:PresentationConfig;
  /** Validated skeleton-edge expansion policy (parsed/validated only in this round; not rendered yet). */
  connectionExpansions:ConnectionExpansionConfig[];
  warnings:string[];
}

export interface FrameStats {
  fps:number;
  p50:number;
  p95:number;
  max:number;
  longTasks:number;
  frames:number;
  sampleMs:number;
}

export interface SceneMetrics {
  nodes:number;
  edges:number;
  labels:number;
  drawCalls:number;
  triangles:number;
}

/**
 * Cross-layer reading preview owned by the parent app: the layer being read, the display the
 * reading thread starts from, and the concrete displays it links to. The same concrete identities drive
 * projection, labels, reading links and hit testing without modifying stored data.
 */
export interface ReadingContext {
  scope?:import('../preview-reading.js').ReadingScope;
  inwardRenderIds?:ReadonlySet<string>;
  previousRenderId?:string;
  /** Loop-erased actual route, from its origin through the immediate predecessor. */
  trailRenderIds?:readonly string[];
  /** Direct lower targets also reachable from a concrete display on this route. */
  relatedRenderIds?:ReadonlySet<string>;
  nextRenderId?:string;
  /** In-view marker for the last reading stop, independent of authored links. */
  upRenderId?:string;
  localRenderIds?:ReadonlySet<string>;
  layerId:string;
  subjectRenderId?:string|undefined;
  targetRenderIds:ReadonlySet<string>;
  mappingRenderIds?:ReadonlySet<string>;
}

interface EmptyWorkspace {
  /** A blank canvas never exposes scene content, controls or a completed frame. */
  dormant?:boolean;
  /** Only a real first-record draft may request idle preparation of drawing materials. */
  preparingFirstRecord?:boolean;
}

export interface SpatialSceneProps extends EmptyWorkspace {
  projection:SpatialProjection;
  adapter:SpatialAdapterResult;
  selectedNodeRenderId?:string|null;
  selectedNodeRenderIds?:ReadonlySet<string>;
  searchMatchRenderIds?:ReadonlySet<string>;
  /** The one layer the user is reading/editing; canvas picking is scoped to it. */
  focusLayerId?:string|null;
  /** Nodes that must stay legible even outside the focus layer (route source + direct participants). */
  focusContextRenderIds?:ReadonlySet<string>;
  /** Set only while the preview shows a cross-layer reading thread; absent in ordinary browsing. */
  readingContext?:ReadingContext;
  camera:CameraRigLike;
  quality:QualitySettings;
  motion:MotionConfig;
  reducedMotion:boolean;
  selectedId:string|null;
  hoveredId:string|null;
  viewOffset:{x:number;y:number}|null;
  onFrameStats:(stats:FrameStats)=>void;
  onMetrics:(metrics:SceneMetrics)=>void;
  onReady?:()=>void;
}

export interface SpatialRuntimeSnapshot {
  mode:'3d';
  quality:QualityTier;
  camera:CameraStateSnapshot;
  level:string;
  zoom:number;
  visibleNodes:number;
  visibleEdges:number;
  labels:number;
  selectedId?:string|null;
  activeEdgeCount?:number;
  edgeStates?:{active:number;context:number;default:number};
  layers:{id:string;weight:number}[];
  navigation:{entry:string|undefined;breadcrumbs:string[];lastMacroTarget:string|undefined;emphasized:string[]};
  stats:FrameStats;
  metrics:SceneMetrics;
  errors:string[];
  /** Per-node pipeline diagnostics (projection/frame/screen/label) for acceptance. */
  diagnose?():unknown;
}

export interface SpatialHandle {
  /** Copy the current scene and its visible text into a PNG without moving the camera. */
  capturePng(framing?:'viewport'|'content'):Promise<Blob>;
  hasDisplayFrame(renderId:string):boolean;
  /** Return false until the requested occurrence is in the installed editing projection. */
  revealDisplayInView(renderId:string,group?:ReadonlySet<string>,previous?:string):boolean;
  focus(recordId:string):void;
  /** Temporary search navigation and cross-layer route landings use the real adapter and preserve the caller's
   *  camera snapshot. `framingRenderIds` are real connected displays of a neighbouring author layer that must
   *  stay recognizable inside the visible region of this move; their world positions are never moved. */
  locate(recordId:string,renderId?:string,zoom?:number,options?:{visibleOnly?:boolean;instant?:boolean;anchor?:{x:number;y:number};framingRenderIds?:readonly string[];distance?:number}):boolean;
  listVisibleRelations():readonly Pick<SpatialEdge,'renderId'|'relationId'>[];
  restoreCamera(snapshot:CameraStateSnapshot):void;
  openEditingView():void;
  fitMacro():void;
  enterDetail(recordId?:string):void;
  zoomTo(zoom:number):void;
  returnToEntry():void;
  /** Read the current camera without collecting scene diagnostics. */
  cameraState():CameraStateSnapshot;
  snapshot():SpatialRuntimeSnapshot;
  /** Resolve a display's current on-screen anchor (canvas CSS px) from its live runtime frame position. */
  screenAnchorForDisplay(renderId:string):{x:number;y:number}|undefined;
  toggleReducedMotion?(value:boolean):void;
}

export interface SpatialDebugApi {
  version:1;
  ready:boolean;
  mode:'3d';
  snapshot():SpatialRuntimeSnapshot|null;
  actions:{
    fitMacro():void;
    enterDetail(recordId?:string):void;
    zoomTo(zoom:number):void;
    returnToEntry():void;
    focus(recordId:string):void;
    setMotion(partial:Partial<MotionConfig>):void;
    setViewOffset(offset:{x:number;y:number}|null):void;
    simulateContextLoss():void;
    setGuides(visible:boolean):void;
  };
  errors:string[];
  /** Per-node pipeline diagnostics (projection/frame/screen/label) for acceptance. */
  diagnose?():unknown;
  /** Hit-test probe: distinguishes a blank gesture from a background primitive under the pointer. */
  hitAt?(x:number,y:number):{renderId:string|null;blocked:boolean;lines:string[];focusedLines:string[]}|null;
}

export interface PreviewProps {
  view:ViewDefinition;
}

export interface CanvasPlacement {
  recordId:string;
  renderId?:string;
  onPlace:(position:{x:number;y:number}|null)=>void;
}
export interface CanvasBlankCreation {
  /** Current authoring plane in world units; the XY layer offset is in layout units. */
  depth:number;
  /** Author layer whose local→world transform maps the returned layout XY back into the world. */
  layerId?:string;
  onPlace:(position:{x:number;y:number}|null,screen:{x:number;y:number},project?:()=>{x:number;y:number}|null)=>void;
}
export interface CanvasNodeDrag {
  tool:'select'|'move';
  canBegin:(recordId:string,renderId:string)=>boolean;
  begin:(recordId:string,renderId:string,point:{x:number;y:number})=>boolean;
  move:(point:{x:number;y:number})=>void;
  /** A target is eligible only for a single, editable topic. */
  targeting:()=>boolean;
  canDrop:(renderId:string)=>boolean;
  /** undefined means blank space; null means a rejected or unconfirmed target. */
  end:(commit:boolean,target?:string|null)=>void;
}

/** An accepted user pick, scoped to a particular occurrence. Explicit
 * navigation (search, following a route, history) supplies no pick. */
export interface DisplayPick {
  renderId:string;
  center:boolean;
  /** A jump between shared occurrences should keep the destination's neighbours in view. */
  frameLayer?:true;
  /** One-hop focus view holds the displayed neighbourhood during a selection. */
  layout?:ReadingContext;
}
interface ReadingInteraction {
  workLayerId?:string;
  showNodeContentAction?:boolean;
  contentRecordIds?:ReadonlySet<string>;
  recordAppearances?:ReadonlyMap<string,number>;
  onOpenNodeContent?:(recordId:string,renderId:string)=>void;
  displayPick?:DisplayPick;
  highlightedRenderId?:string;
  onHighlightDisplay?:(renderId?:string)=>void;
  onReadingLink?:(targetRenderId:string)=>void;
}

export interface SpatialCanvasProps extends ReadingInteraction,EmptyWorkspace {
  dragPreview?:import('./drag-preview.js').DragPreview;
  authoredUnitScale?:number;
  projectionPending?:boolean;
  visibleCount:number;
  hiddenCount:number;
  warningCount:number;
  viewId:string;
  viewScopeId?:string;
  temporaryNavigation?:boolean;
  resolveMacroTarget?:(recordId:string)=>string|undefined;
  contextEntryId?:string;
  adapter:SpatialAdapterResult;
  selectedNodeRenderId?:string|null;
  selectedNodeRenderIds?:ReadonlySet<string>;
  searchMatchRenderIds?:ReadonlySet<string>;
  focusLayerId?:string|null;
  focusContextRenderIds?:ReadonlySet<string>;
  /** Cross-layer reading preview thread; the parent only supplies it while reading across layers. */
  readingContext?:ReadingContext;
  selectedId:string|null;
  hoveredId:string|null;
  level:string;
  semanticZoom:number;
  inspectorOpen:boolean;
  inspectorSide:'right'|'bottom';
  qualityTier:QualityTier;
  reducedMotion:boolean;
  motion:MotionConfig;
  handleRef:{current:SpatialHandle|null};
  onSelect:(recordId:string|null,renderId?:string,additive?:boolean,center?:boolean)=>void;
  placement?:CanvasPlacement;
  blankCreation?:CanvasBlankCreation;
  nodeDrag?:CanvasNodeDrag;
  selectedRelationId?:string|null;
  selectedRelationRenderId?:string|null;
  relationIds?:ReadonlySet<string>;
  onSelectRelation?:SelectRelationLine;
  suppressDoubleSelectNavigation?:boolean;
  onHover?:(recordId:string|null)=>void;
  onSemanticZoom:(zoom:number,inputMagnification?:boolean)=>void;
  /** Factor > 1 moves away. Space reports the requested magnification for
   * this subject and direction independently of the damped camera distance. */
  onLayerZoomInput?:(factor:number,anchor:{x:number;y:number},departure?:CameraStateSnapshot,requestedRatio?:number)=>void;
  onLevelChange:(level:string)=>void;
  onStats?:(stats:FrameStats)=>void;
  onFallback:(reason:string)=>void;
  onReady?:()=>void;
}

export interface SpatialWorkspaceProps extends ReadingInteraction,EmptyWorkspace {
  editAttention?:ReadingContext;
  viewScopeId?:string;
  projectionPending?:boolean;
  temporaryNavigation?:boolean;
  onReady?:()=>void;
  resolveMacroTarget?:(recordId:string)=>string|undefined;
  contextEntryId?:string;
  controls?:{current:SpatialHandle|null};
  view:ViewDefinition;
  /** Resolved presentation contract from the workspace (schema + view + legacy fallbacks). */
  presentation?:PresentationConfig;
  /** Optional data-level organization artifact (lineages) loaded from the pack. */
  organization?:DataOrganization;
  graph:GraphProjection;
  authoredProjection?:SpatialProjection;
  dragPreview?:import('./drag-preview.js').DragPreview;
  authoredUnitScale?:number;
  authoredRegistry?:import('../../../../packages/spatial-engine/src/index.js').AuthoredRenderRegistry;
  authoredNodeStyles?:ReadonlyMap<string,AuthoredCanvasNodeStyle>;
  selectedNodeRenderId?:string|null;
  selectedNodeRenderIds?:ReadonlySet<string>;
  searchMatchRenderIds?:ReadonlySet<string>;
  focusLayerId?:string|null;
  focusContextRenderIds?:ReadonlySet<string>;
  /** Cross-layer reading preview thread; absent outside a reading preview. */
  readingContext?:ReadingContext;
  records:ReadonlyMap<ID,RecordEntity>;
  relations:readonly RelationEntity[];
  roleName?:(relationId:string,role:string,semanticId?:string)=>string;
  relationTypeName?:(typeId:string)=>string;
  selectedId:string|null;
  level:string;
  semanticZoom:number;
  inspectorOpen:boolean;
  inspectorSide:'right'|'bottom';
  reducedMotion:boolean;
  onSelect:(recordId:string|null,renderId?:string,additive?:boolean,center?:boolean)=>void;
  placement?:CanvasPlacement;
  blankCreation?:CanvasBlankCreation;
  nodeDrag?:CanvasNodeDrag;
  selectedRelationId?:string|null;
  selectedRelationRenderId?:string|null;
  onSelectRelation?:SelectRelationLine;
  suppressDoubleSelectNavigation?:boolean;
  onSemanticZoom:(zoom:number,inputMagnification?:boolean)=>void;
  onLayerZoomInput?:SpatialCanvasProps['onLayerZoomInput'];
  onLevelChange:(level:string)=>void;
  onFallback:(reason:string)=>void;
  onStats?:(stats:FrameStats)=>void;
}

