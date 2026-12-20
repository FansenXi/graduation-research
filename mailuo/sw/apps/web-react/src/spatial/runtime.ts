import {DragFrames} from './drag-preview.js';
import type {OverheadFocus} from './overhead-focus.js';
import type {CameraRigLike, FrameStats, SceneMetrics, SpatialAdapterResult} from './contracts.js';
import {emptyStats} from './quality.js';
import type {SpatialProjection, Vec3} from '../../../../packages/spatial-engine/src/index.js';
import type {RelationLineHit} from '../network-display.js';

export interface RuntimeNodeFrame {
  position:Vec3;
  anchorPosition:Vec3;
  weight:number;
  opacity:number;
  emphasis:number;
  visible:boolean;
  relationEndpoint?:boolean;
  /** The scene already applied the current editing layer's selection fade. */
  editingPeer?:boolean;
  attention?:'subject'|'route'|'local'|'context';
}

/**
 * One reading link exactly as uploaded to the GPU this frame. Diagnostics read this list instead
 * of re-deriving endpoints, so a screenshot can be checked against the drawn world coordinates.
 */
export interface ReadingLinkDiagnostic {
  layerId:string;
  fromRenderId:string;
  toRenderId:string;
  from:Vec3;
  to:Vec3;
  /** Only the internal GPU vertices when a route bends around other records. */
  via?:readonly Vec3[];
}

/**
 * Shared mutable frame state. Written by WebGL scene components inside `useFrame`,
 * read by the DOM overlays after geometry is published and by pointer picking.
 * Nothing in this object is React state, so camera motion does not re-render the component tree.
 */
export class SpatialRuntime {
  projection:SpatialProjection|null=null;
  adapter:SpatialAdapterResult|null=null;
  camera:CameraRigLike|null=null;
  frames=new Map<string,RuntimeNodeFrame>();
  readonly dragFrames=new DragFrames();
  layerWeights=new Map<string,number>();
  /** Updated once just after the lens moves, shared by all rendering passes. */
  overheadFocus=new Map<string,OverheadFocus>();
  stats:FrameStats=emptyStats();
  metrics:SceneMetrics={nodes:0,edges:0,labels:0,drawCalls:0,triangles:0};
  hoveredRenderId:string|null=null;
  hoveredBranchRenderId:string|null=null;
  selectedRenderId:string|null=null;
  selectedRelationId:string|null=null;
  selectedRelationRenderId:string|null=null;
  pickRelation:((point:{x:number;y:number},accept:(id:string)=>boolean)=>RelationLineHit[])|null=null;
  /** Macro records temporarily emphasized by a multi-anchor re-mapping (0..1). */
  emphasizedIds:Map<string,number>=new Map();
  /** Debug/A-B switch: cross-layer mapping guides (stems). */
  showGuides=true;
  errors:string[]=[];
  frameSerial=0;
  // GraphScene sets this before overlay passes. The final frame, even
  // after a short or interrupted move, must publish unthrottled labels.
  continuing=false;
  // setProjection can run before useFrame. A diagnostic must not combine
  // a new projection with positions from the previous frame.
  private frameProjection:SpatialProjection|null=null;
  // Keep the first publication of this projection through subsequent camera
  // frames. A later diagnostic poll may miss the first animation callback.
  private firstPublishedAt:number|null=null;
  publishFrames(projection:SpatialProjection,frames:Map<string,RuntimeNodeFrame>):void{
    this.frames=frames;
    if(this.frameProjection!==projection)this.firstPublishedAt=performance.now();
    this.frameProjection=projection;
    this.frameSerial++;
  }
  frameSerialFor(projection:SpatialProjection):number|null{
    return this.frameProjection===projection?this.frameSerial:null;
  }
  // The DOM and WebGL roots commit independently. An earlier scene can
  // still finish a frame after the host has switched its labels or graph.
  ownsFrame(scene:SpatialAdapterResult,host:SpatialAdapterResult|null):boolean{
    return scene===host&&scene.projection===this.frameProjection;
  }
  firstPublishedAtFor(projection:SpatialProjection):number|null{
    return this.frameProjection===projection?this.firstPublishedAt:null;
  }
  /** R3F coalesces requests before the next display frame. */
  requestFrame:()=>void=()=>{};
  // A pointer can cross two roles without changing the hovered record or
  // triggering a React render. An unchanged role requires no redraw.
  setHoveredBranch(id:string|null):void{
    if(this.hoveredBranchRenderId===id)return;
    this.hoveredBranchRenderId=id;
    this.requestFrame();
  }
  /** Titles reserve space before relation labels. Publish both
   * passes against the same camera, markers and picking geometry. */
  readonly overlays=new OverlayPasses();
  /**
   * Reading links uploaded to the GPU this frame. Rewritten in place by ReadingLinkField and
   * copied by diagnostics, so screenshots can be checked against the actual drawn endpoints.
   */
  readingLinks:ReadingLinkDiagnostic[]=[];
  /** Older parts of the walk reserve label space but are never pointer targets. */
  readingTrail:ReadingLinkDiagnostic[]=[];
  /** Projected record centres inside the last label pass's viewport. */
  viewportRecordCount:number|undefined;
  /** Last time diagnostics were published to the HUD (ms). */
  lastPublish=0;
  constructor(public reducedMotion=false){}
  setProjection(projection:SpatialProjection|null,adapter:SpatialAdapterResult|null):void{
    // Both render roots install the adapter. The second installation may
    // come after the final title pass, when no more frames are scheduled.
    if(this.projection!==projection||this.adapter!==adapter)this.viewportRecordCount=undefined;
    this.projection=projection;this.adapter=adapter;
    if(!projection)return;
    // Initialise channels as they appear, but never overwrite live transition weights: the scene
    // writes those every frame and a reset here would show a 0→1 jump in diagnostics.
    for(const layer of projection.layers)if(!this.layerWeights.has(layer.id))this.layerWeights.set(layer.id,layer.weightTarget);
    for(const known of [...this.layerWeights.keys()])if(!projection.layers.some(layer=>layer.id===known))this.layerWeights.delete(known);
  }
  reset():void{
    this.dragFrames.reset();this.hoveredBranchRenderId=null;this.continuing=false;
    this.overheadFocus.clear();this.frames.clear();this.readingLinks=[];this.readingTrail=[];this.viewportRecordCount=undefined;
    this.errors=[];this.projection=null;this.adapter=null;this.frameProjection=null;this.frameSerial=0;this.firstPublishedAt=null;
  }
}

let singleton:SpatialRuntime|null=null;
export function sharedSpatialRuntime():SpatialRuntime{
  if(!singleton)singleton=new SpatialRuntime(false);
  return singleton;
}
export function resetSharedSpatialRuntime(reducedMotion:boolean):SpatialRuntime{
  singleton=new SpatialRuntime(reducedMotion);
  return singleton;
}

type Overlay='titles'|'roles'|'hud'|'hint';
type RenderOverlay=(now:number,continuous:boolean)=>void;

export class OverlayPasses {
  private readonly jobs=new Map<Overlay,RenderOverlay>();
  register(layer:Overlay,render:RenderOverlay):()=>void{
    this.jobs.set(layer,render);
    return ()=>{if(this.jobs.get(layer)===render)this.jobs.delete(layer);};
  }
  render(now:number,continuous:boolean):void{
    this.jobs.get('titles')?.(now,continuous);
    this.jobs.get('roles')?.(now,continuous);
    this.jobs.get('hud')?.(now,continuous);
    this.jobs.get('hint')?.(now,continuous);
  }
}
