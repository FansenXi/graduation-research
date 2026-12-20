import {cameraDistanceLimits} from './camera-distance.js';
import {PerspectiveCamera, Plane, Raycaster, Vector2, Vector3} from 'three';
import type {CameraRigLike, CameraRigOptions, CameraStateSnapshot, MotionConfig} from '../contracts.js';
import type {Bounds3, Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import {distanceForSemanticZoom, semanticZoomForDistance} from '../../../../../packages/spatial-engine/src/index.js';

const WORLD_UP=new Vector3(0,1,0);
/** Single-plane editing uses the ordinary nonnegative orbit range. */
const PITCH_MIN=0;
const EPSILON=1e-6;
/**
 * Reading preview looks from slightly *below* the stack (negative pitch), so higher world Z — the
 * author's "discovery" layers — reads towards the top of the screen and the real layer spacing becomes
 * visible thickness instead of a flat pile. Kept shallow: the planar content must stay readable.
 */
const READING_PITCH_DEFAULT=.44;
const READING_PITCH_MIN=.40;
const READING_PITCH_MAX=.5;
/** A preview may keep a hand-picked tilt, but never rotate under the stack. */
const READING_PITCH_FLOOR=-.85;
/** Share of the visible height the real authored layer stack should span in the reading preview. */
const READING_STACK_FRACTION=.17;

interface OrbitState {
  readingDepth?:number;
  tx:number;
  ty:number;
  tz:number;
  distance:number;
  yaw:number;
  pitch:number;
}

interface OrbitAnimation {
  from:OrbitState;
  to:OrbitState;
  duration:number;
  elapsed:number;
}

const clamp=(value:number,min:number,max:number)=>value<min?min:value>max?max:value;
const finite=(value:number,fallback:number)=>Number.isFinite(value)?value:fallback;
const easeInOutCubic=(t:number):number=>t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;

const cloneOrbit=(state:OrbitState):OrbitState=>({
  ...state,
});

const lerpOrbit=(from:OrbitState,to:OrbitState,t:number):OrbitState=>({
  readingDepth:to.readingDepth===undefined||from.readingDepth===undefined?to.readingDepth:
    from.readingDepth+(to.readingDepth-from.readingDepth)*t,
  tx:from.tx+(to.tx-from.tx)*t,
  ty:from.ty+(to.ty-from.ty)*t,
  tz:from.tz+(to.tz-from.tz)*t,
  distance:from.distance+(to.distance-from.distance)*t,
  yaw:from.yaw+(to.yaw-from.yaw)*t,
  pitch:from.pitch+(to.pitch-from.pitch)*t,
});

export interface CameraViewOffset {x:number;y:number;width:number;height:number;}
export interface CameraViewport {width:number;height:number;}
export interface ScreenProjection {x:number;y:number;ndcZ:number;visible:boolean;}
export interface CameraBasis {right:Vector3;up:Vector3;}
/**
 * Local extension of the shared {@link CameraRigOptions}: the R3F canvas has to receive the very same
 * camera instance that the rig drives, so the shell creates it up-front and hands it over.
 */
export interface CameraRigInit extends CameraRigOptions {camera?:PerspectiveCamera;requestFrame?:()=>void;}

/**
 * Damped spherical orbit camera for the spatial workspace.
 *
 * Two layers of motion:
 * - imperative input (wheel / drag / pinch) mutates the *goal* state; the rendered state follows with a
 *   frame-rate independent exponential smoother (`motion.dampingMs`);
 * - cinematic moves (fit / focus / semantic zoom / restore / remap) tween the rendered state along an eased
 *   path so the requested duration is honoured. Every cinematic move captures the currently rendered state
 *   as its start, so new input or a new animation can interrupt and reverse it without a jump.
 *
 * Semantic zoom mapping is `zoom = motion.semanticOverviewScale * fitDistance / distance`.
 * The rig never reads or writes domain data; it only consumes bounds and positions handed to it.
 */
export class CameraRig implements CameraRigLike {
  readonly camera:PerspectiveCamera;
  /** Incremented on every applied frame; the canvas shell uses it to avoid double-stepping when the scene also calls `update`. */
  updateSerial=0;
  private readonly dom:HTMLElement;
  private motion:MotionConfig;
  private reducedMotion:boolean;
  private viewport:CameraViewport;
  private viewOffset:CameraViewOffset|null=null;
  private viewportVersion=0;
  /** Includes both the canvas extent and the part left visible by panels. */
  get viewportRevision():number{return this.viewportVersion;}
  private current:OrbitState;
  private goal:OrbitState;
  private fitDistance:number;
  /** Beyond the comfortable minimum distance, additional zoom is applied by scaling the active-layer content
   *  instead of dollying the camera through the scene (keeps text/nodes crisp and near-plane culling away). */
  private currentExtraZoom=1;
  private goalExtraZoom=1;
  private animation:OrbitAnimation|null=null;
  /** Reading and authored stacks share an orbit range. Only preview owns the reading camera. */
  private readingView=false;
  private authoredStack=false;
  private readingPitch=READING_PITCH_DEFAULT;
  private inputMagnification=false;
  private readonly listeners=new Set<(state:CameraStateSnapshot)=>void>();
  private readonly onStateChange?:(state:CameraStateSnapshot)=>void;
  private readonly probe=new PerspectiveCamera();
  private readonly raycaster=new Raycaster();
  private readonly plane=new Plane();
  private readonly scratchVec=new Vector3();
  private readonly scratchVecB=new Vector3();
  private readonly scratchRight=new Vector3();
  private readonly scratchUp=new Vector3();
  private readonly scratchNdc=new Vector2();
  private lastUpdateAt=0;
  private readonly requestFrame?:()=>void;
  private disposed=false;

  constructor(options:CameraRigInit){
    this.requestFrame=options.requestFrame;
    this.dom=options.dom;
    this.motion={...options.motion};
    this.reducedMotion=options.reducedMotion;
    this.onStateChange=options.onStateChange;
    this.viewport={width:Math.max(1,finite(options.width,1)),height:Math.max(1,finite(options.height,1))};
    const fov=Math.max(1,finite(options.fov,40));
    const near=Math.max(EPSILON,finite(options.near,.1));
    const far=Math.max(1,finite(options.far,600));
    const aspect=this.viewport.width/this.viewport.height;
    this.camera=options.camera??new PerspectiveCamera(fov,aspect,near,far);
    this.camera.fov=fov;
    this.camera.aspect=aspect;
    this.camera.near=near;
    this.camera.far=far;
    this.camera.updateProjectionMatrix();
    this.camera.up.copy(WORLD_UP);
    const initialDistance=60;
    this.fitDistance=initialDistance;
    this.currentExtraZoom=1;
    this.goalExtraZoom=1;
    this.current={
      tx:0,ty:0,tz:0,distance:initialDistance,yaw:0,
      pitch:clamp(this.motion.pitchInitial,PITCH_MIN,this.motion.pitchMax),
    };
    this.goal=cloneOrbit(this.current);
    this.applyCamera();
  }

  get element():HTMLElement{return this.dom;}

  // ---------------------------------------------------------------- contract

  getState():CameraStateSnapshot{return this.snapshot();}

  snapshot():CameraStateSnapshot{
    const state=this.current;
    const distance=Math.max(EPSILON,state.distance);
    const cosPitch=Math.cos(state.pitch);
    return {
      ...(state.readingDepth!==undefined&&{readingDepth:state.readingDepth}),
      position:[
        state.tx+Math.sin(state.yaw)*cosPitch*distance,
        state.ty+Math.sin(state.pitch)*distance,
        state.tz+Math.cos(state.yaw)*cosPitch*distance,
      ],
      target:[state.tx,state.ty,state.tz],
      distance:state.distance,
      yaw:state.yaw,
      pitch:state.pitch,
      zoom:this.zoomForDistance(state.distance)*this.currentExtraZoom,
      extraZoom:this.currentExtraZoom,
      fitDistance:this.fitDistance,
    };
  }

  update(dtSeconds:number):void{
    if(this.disposed)return;
    this.updateSerial++;
    // Frame-rate independent stepping: use the larger of the caller's delta and the real wall-clock elapsed
    // time. Callers that clamp delta (e.g. to .08s) must not stretch cinematic durations on slow devices;
    // synthetic/manual stepping in tests still works because the wall clock barely advances between calls.
    const nowMs=performance.now();
    const realDeltaMs=this.lastUpdateAt>0?nowMs-this.lastUpdateAt:0;
    this.lastUpdateAt=nowMs;
    const dtMs=clamp(Math.max(finite(dtSeconds*1000,16),realDeltaMs),0,500);
    const animation=this.animation;
    if(animation){
      if(this.reducedMotion){
        this.finishAnimation();
      }else{
        animation.elapsed+=dtMs;
        const progress=animation.duration<=0?1:Math.min(1,animation.elapsed/animation.duration);
        this.current=lerpOrbit(animation.from,animation.to,easeInOutCubic(progress));
        if(progress>=1)this.finishAnimation();
        else this.goal=cloneOrbit(this.current);
      }
    }else{
      const tau=this.reducedMotion?0:Math.max(1,finite(this.motion.dampingMs,90));
      const alpha=tau<=0?1:1-Math.exp(-dtMs/tau);
      const current=this.current, goal=this.goal;
      if(current.readingDepth!==undefined&&goal.readingDepth!==undefined)
        current.readingDepth+=(goal.readingDepth-current.readingDepth)*alpha;
      else current.readingDepth=goal.readingDepth;
      current.tx+=(goal.tx-current.tx)*alpha;
      current.ty+=(goal.ty-current.ty)*alpha;
      current.tz+=(goal.tz-current.tz)*alpha;
      current.distance+=(goal.distance-current.distance)*alpha;
      current.yaw+=(goal.yaw-current.yaw)*alpha;
      current.pitch+=(goal.pitch-current.pitch)*alpha;
      this.snapIfSettled();
    }
    const extraTau=this.reducedMotion?0:Math.max(1,finite(this.motion.dampingMs,90));
    const extraAlpha=extraTau<=0?1:1-Math.exp(-dtMs/extraTau);
    this.currentExtraZoom+=(this.goalExtraZoom-this.currentExtraZoom)*extraAlpha;
    if(Math.abs(this.goalExtraZoom-this.currentExtraZoom)<1e-4)this.currentExtraZoom=this.goalExtraZoom;
    this.currentExtraZoom=clamp(this.currentExtraZoom,1,1.8);
    this.clampState(this.current);
    this.applyCamera();
    this.publish(false);
    if(this.isMoving())this.requestFrame?.();
    else this.lastUpdateAt=0; // idle time is not part of the next animation
  }

  /** Damped gestures can be in motion without a cinematic animation. */
  isMoving():boolean{
    const current=this.current,goal=this.goal;
    return this.animation!==null||this.currentExtraZoom!==this.goalExtraZoom||
      current.tx!==goal.tx||current.ty!==goal.ty||current.tz!==goal.tz||
      current.yaw!==goal.yaw||current.pitch!==goal.pitch||
      current.distance!==goal.distance||current.readingDepth!==goal.readingDepth;
  }

  // When an editor takes a column out of the canvas, keep the same horizontal
  // span at the current focal plane. Compensate the whole in-flight orbit, so
  // a pin during a pan, wheel or focus gesture cannot snap back next frame.
  rescaleAperture(scale:number):void{
    if(!Number.isFinite(scale)||scale<=0||Math.abs(scale-1)<1e-6)return;
    this.fitDistance*=scale;
    const {animation}=this;
    for(const orbit of [this.current,this.goal,animation?.from,animation?.to]){
      if(orbit)orbit.distance*=scale;
    }
    this.applyCamera();
    this.publish();
  }

  resize(width:number,height:number):void{
    if(this.updateViewport(width,height,this.viewOffset))this.requestFrame?.();
  }

  fitBounds(bounds:Bounds3,options?:{duration?:number;padding?:number;horizontalInset?:number}):void{
    const padding=options?.padding??1.28;
    const radius=Math.max(.001,finite(bounds.radius,1));
    const halfWidth=Math.max(.001,(bounds.max[0]-bounds.min[0])/2);
    const halfHeight=Math.max(.001,(bounds.max[1]-bounds.min[1])/2);
    const visible=this.getVisibleViewport();
    // Fit the bounding sphere in *both* directions. On narrow/portrait viewports the horizontal field of
    // view is the binding constraint, so the distance must be derived from the horizontal angle as well.
    const verticalFov=this.camera.fov*Math.PI/180;
    const horizontalFov=2*Math.atan(Math.tan(verticalFov/2)*Math.max(.05,this.camera.aspect));
    const visibleWidthFactor=clamp(visible.width/Math.max(1,this.viewport.width),.05,1);
    const visibleHeightFactor=clamp(visible.height/Math.max(1,this.viewport.height),.05,1);
    const byHeight=halfHeight/Math.max(EPSILON,Math.tan(verticalFov/2)*visibleHeightFactor);
    const byWidth=halfWidth/Math.max(EPSILON,Math.tan(horizontalFov/2)*visibleWidthFactor);
    // Reserve CSS pixels for outer captions on a width-limited fit. This
    // never reduces the height available to a tall tree or shrinks the
    // visible graph to less than two thirds of an already narrow viewport.
    const inset=Math.max(0,Math.min(options?.horizontalInset??0,visible.width/6));
    const byCaption=inset?byWidth/(1-2*inset/Math.max(1,visible.width)):0;
    this.fitDistance=Math.max(1,finite(Math.max(Math.max(byHeight,byWidth)*padding,byCaption),60));
    // A fit never overrides the reading preview's own tilt/orientation: it may re-frame the distance, but the
    // user's shooting angle must survive layer changes and late initial fits.
    this.animateTo({
      target:[bounds.center[0],bounds.center[1],bounds.center[2]] as Vec3,
      distance:this.fitDistance,
      yaw:this.readingView?this.goal.yaw:0,
      pitch:clamp(this.readingView?this.goal.pitch:this.motion.pitchInitial,this.pitchFloor(),this.pitchMaximum()),
      duration:options?.duration??this.motion.detailExitMs,
    });
  }

  animateTo(target:{position?:Vec3;target?:Vec3;distance?:number;yaw?:number;pitch?:number;duration?:number}):void{
    const next=cloneOrbit(this.current);
    if(target.target){next.tx=target.target[0];next.ty=target.target[1];next.tz=target.target[2];}
    if(target.position){
      const [px,py,pz]=target.position;
      const dx=px-next.tx,dy=py-next.ty,dz=pz-next.tz;
      const distance=Math.hypot(dx,dy,dz);
      if(distance>EPSILON){
        next.distance=distance;
        next.pitch=Math.asin(clamp(dy/distance,-1,1));
        next.yaw=Math.atan2(dx,dz);
      }
    }
    if(target.distance!==undefined)next.distance=target.distance;
    if(target.yaw!==undefined)next.yaw=target.yaw;
    if(target.pitch!==undefined)next.pitch=target.pitch;
    this.startAnimation(next,target.duration??this.motion.focusMs);
  }

  /**
   * Keep the wheel landing distance and orientation. Translate the camera just enough to
   * keep the subject clear of the toolbar/HUD, and its direct neighbours on screen where
   * possible. An offset of one pixel at the subject translates a neighbour by distance/depth.
   */
  readingOffset(primary:Vec3,neighbours:readonly Vec3[],requested:number,offset={x:0,y:0}):{x:number;y:number}{
    return this.neighbourOffset(primary,neighbours,requested,offset,false);
  }

  /** Keep the working scale and angle on a shared location jump. Prioritise
   * connected points, then include markers that fit on both axes. */
  focusOccurrence(primary:Vec3,peers:Iterable<Vec3>,duration:number):void{
    const pose=this.current;
    const offset=this.neighbourOffset(primary,peers,pose.distance,{x:0,y:0},true);
    const [tx,ty,tz]=this.focusTarget(primary,pose.distance,offset,pose);
    this.startAnimation({...pose,tx,ty,tz},duration,this.currentExtraZoom);
  }

  private neighbourOffset(primary:Vec3,neighbours:Iterable<Vec3>,requested:number,offset:{x:number;y:number},prioritise:boolean){
    const {width,height}=this.getVisibleViewport();
    const distance=this.desiredFocusDistance(requested);
    const pose=prioritise?this.current:this.goal;
    const basis=this.basisFor(pose.yaw,pose.pitch);
    const eye=new Vector3().crossVectors(basis.right,basis.up);
    const scale=this.worldPerPixelFor(distance,this.viewport.height);
    const allowedX=Math.max(0,width/2-Math.min(112,width*.28));
    const allowedY=Math.max(0,height/2-Math.min(104,height*.30));
    let minX=-allowedX,maxX=allowedX,minY=-allowedY,maxY=allowedY;
    for(const point of neighbours){
      const delta=this.scratchVec.set(point[0]-primary[0],point[1]-primary[1],point[2]-primary[2]);
      const depth=distance-delta.dot(eye);
      if(depth<=this.camera.near)continue;
      const dx=delta.dot(basis.right)/scale,dy=-delta.dot(basis.up)/scale;
      const spanX=allowedX*depth/distance,spanY=allowedY*depth/distance;
      if(prioritise&&(depth>=this.camera.far||-spanX-dx>maxX||spanX-dx<minX||-spanY-dy>maxY||spanY-dy<minY))continue;
      minX=Math.max(minX,-spanX-dx); maxX=Math.min(maxX,spanX-dx);
      minY=Math.max(minY,-spanY-dy); maxY=Math.min(maxY,spanY-dy);
    }
    // Widely separated neighbours can be impossible to frame at this reading scale.
    // Keep the subject in view instead of pulling back and crossing another zoom threshold.
    return {x:minX<=maxX?clamp(offset.x,minX,maxX):0,y:minY<=maxY?clamp(offset.y,minY,maxY):0};
  }

  /** The previous roots did not determine the span of the first branch.
   * Establish its first working scale around the parent, leaving the
   * opposite side available at the same scale. */
  frameFirstBranch(parent:Vec3,child:Vec3,margin:{x:number;y:number}):void{
    const {width,height}=this.getVisibleViewport();
    const basis=this.basisFor(this.goal.yaw,this.goal.pitch);
    const eye=this.scratchVecB.crossVectors(basis.right,basis.up);
    const d=this.scratchVec.set(child[0]-parent[0],child[1]-parent[1],child[2]-parent[2]);
    const unit=this.worldPerPixelFor(1,this.viewport.height);
    // At the first split, leave space for the next generation on both
    // sides. A small aperture still needs at least a label between levels.
    // Subsequent additions pan only, and a hand-set camera skips this step.
    const reach=(span:number,inset:number)=>{
      const available=Math.max(1,span/2-Math.min(span/4,inset));
      return Math.min(available,Math.max(available/2,2*inset));
    };
    const distance=Math.max(this.goal.distance,Math.abs(d.dot(eye))+Math.max(Math.abs(d.dot(basis.right))/reach(width,margin.x),
      Math.abs(d.dot(basis.up))/reach(height,margin.y))/unit);
    if(!Number.isFinite(distance)||distance>=this.camera.far)return;
    this.restore({...this.snapshot(),target:parent,distance,fitDistance:distance},0);
  }

  /** Check where a requested zoom will settle, not the previous painted frame.
   * Leave an on-screen target and the camera untouched. Otherwise pan the
   * minimum distance needed to leave room for the destination's title. */
  revealOutside(position:Vec3,controls:readonly {x:number;y:number;width:number;height:number}[]=[],
    titleMargin?:{x:number;y:number},protectedPoints?:readonly Vec3[],
    context?:{markers:Iterable<Vec3>;subjectInset:number;peerInset:number}):void{
    const goal=this.goal;
    const basis=this.basisFor(goal.yaw,goal.pitch);
    const eye=this.scratchVecB.crossVectors(basis.right,basis.up);
    const delta=this.scratchVec.set(position[0]-goal.tx,position[1]-goal.ty,position[2]-goal.tz);
    const depth=goal.distance-delta.dot(eye);
    if(depth<=this.camera.near||depth>=this.camera.far){
      this.interrupt();
      this.goal.tx=position[0];this.goal.ty=position[1];this.goal.tz=position[2];
      this.finishReveal(!!titleMargin);
      return;
    }
    const viewport=this.getVisibleViewport(),{width,height}=viewport;
    const scale=this.worldPerPixelFor(depth,this.viewport.height);
    const x=delta.dot(basis.right)/scale,y=delta.dot(basis.up)/scale;
    const sx=viewport.x+width/2+x,sy=viewport.y+height/2-y;
    const occluded=controls.some(box=>sx>=box.x&&sx<=box.x+box.width&&sy>=box.y&&sy<=box.y+box.height);
    // Reading keeps any visible marker stationary. An explicit edit request
    // also keeps the selected title inside the aperture, including at its edge.
    const safeX=Math.max(0,width/2-(titleMargin?.x??0)),safeY=Math.max(0,height/2-(titleMargin?.y??0));
    if(!protectedPoints?.length&&!occluded&&Math.abs(x)<=safeX&&Math.abs(y)<=safeY)return;
    const limitX=titleMargin&&!occluded?safeX:Math.max(0,width/2-112);
    const limitY=titleMargin&&!occluded?safeY:Math.max(0,height/2-90);
    let dx=(x-clamp(x,-limitX,limitX))*scale,dy=(y-clamp(y,-limitY,limitY))*scale;
    let minX=-Infinity,maxX=Infinity,minY=-Infinity,maxY=Infinity;
    if(protectedPoints?.length){
      // Admit nearby context in priority order only while it can coexist
      // with the subject at the user's current scale.
      const subjectLeft=(x-limitX)*scale,subjectRight=(x+limitX)*scale;
      const subjectBottom=(y-limitY)*scale,subjectTop=(y+limitY)*scale;
      for(const point of protectedPoints){
        const d=this.scratchVec.set(point[0]-goal.tx,point[1]-goal.ty,point[2]-goal.tz);
        const pointDepth=goal.distance-d.dot(eye);
        if(pointDepth<=this.camera.near||pointDepth>=this.camera.far)continue;
        const unit=this.worldPerPixelFor(pointDepth,this.viewport.height);
        const px=viewport.x+width/2+d.dot(basis.right)/unit;
        const py=viewport.y+height/2-d.dot(basis.up)/unit;
        const left=Math.max(minX,(px-(viewport.x+width-4))*unit);
        const right=Math.min(maxX,(px-(viewport.x+4))*unit);
        const bottom=Math.max(minY,(viewport.y+4-py)*unit);
        const top=Math.min(maxY,(viewport.y+height-4-py)*unit);
        if(Math.max(left,subjectLeft)<=Math.min(right,subjectRight)){minX=left;maxX=right;}
        if(Math.max(bottom,subjectBottom)<=Math.min(top,subjectTop)){minY=bottom;maxY=top;}
      }
      // Only constrain the pan when the new subject and the parent can
      // both fit. Otherwise keep the new subject visible at this scale.
      dx=clamp(0,Math.max(minX,subjectLeft),Math.min(maxX,subjectRight));
      dy=clamp(0,Math.max(minY,subjectBottom),Math.min(maxY,subjectTop));
    }
    if(context&&!occluded&&(Math.abs(dx)>1e-9||Math.abs(dy)>1e-9)&&Math.min(width,height)>context.subjectInset*2){
      // Titles can wrap towards the interior. If possible keep the selected
      // ring and the already visible markers, each at its own depth. When
      // space runs out on an axis, keep the subject/parent pan for that axis.
      const reachX=width/2-context.subjectInset,reachY=height/2-context.subjectInset;
      const roomX=width/2-context.peerInset,roomY=height/2-context.peerInset;
      minX=Math.max(minX,(x-reachX)*scale);maxX=Math.min(maxX,(x+reachX)*scale);
      minY=Math.max(minY,(y-reachY)*scale);maxY=Math.min(maxY,(y+reachY)*scale);
      for(const point of context.markers){
        const d=this.scratchVec.set(point[0]-goal.tx,point[1]-goal.ty,point[2]-goal.tz);
        const pointDepth=goal.distance-d.dot(eye);
        if(pointDepth<=this.camera.near||pointDepth>=this.camera.far)continue;
        const unit=this.worldPerPixelFor(pointDepth,this.viewport.height);
        const px=d.dot(basis.right),py=d.dot(basis.up);
        // Test the actual aperture before reserving marker clearance.
        // A point in the rim is visible, yet its title may already be
        // clipped. Excluding it here prevents a small orthogonal correction.
        if(Math.abs(px)>width/2*unit||Math.abs(py)>height/2*unit)continue;
        minX=Math.max(minX,px-roomX*unit);maxX=Math.min(maxX,px+roomX*unit);
        minY=Math.max(minY,py-roomY*unit);maxY=Math.min(maxY,py+roomY*unit);
        if(minX>maxX&&minY>maxY)break;
      }
      const nextX=minX<=maxX?clamp(dx,minX,maxX):dx,nextY=minY<=maxY?clamp(dy,minY,maxY):dy;
      const cx=sx-nextX/scale,cy=sy+nextY/scale,inset=context.subjectInset;
      if(!controls.some(b=>cx>=b.x-inset&&cx<=b.x+b.width+inset&&cy>=b.y-inset&&cy<=b.y+b.height+inset)){
        dx=nextX;dy=nextY;
      }
    }
    if(Math.abs(dx)<1e-9&&Math.abs(dy)<1e-9)return;
    this.interrupt();
    this.goal.tx+=basis.right.x*dx+basis.up.x*dy;
    this.goal.ty+=basis.right.y*dx+basis.up.y*dy;
    this.goal.tz+=basis.right.z*dx+basis.up.z*dy;
    this.finishReveal(!!titleMargin);
  }

  private finishReveal(editing:boolean):void{
    // The editor must be ready for the next keystroke on the first layout
    // frame. Snap only the missing translation, preserving zoom and tilt.
    if(editing){
      this.current.tx=this.goal.tx;
      this.current.ty=this.goal.ty;
      this.current.tz=this.goal.tz;
    }
    this.requestFrame?.();
  }

  focusNode(position:Vec3,options?:{distance?:number;duration?:number;offset?:{x:number;y:number};frame?:readonly Vec3[];margin?:number}):void{
    let desired=this.desiredFocusDistance(options?.distance);
    if(options?.frame&&options.frame.length>0)desired=this.framedDistance(position,options.frame,desired,options.offset,options.margin);
    const target=options?.offset?this.focusTarget(position,desired,options.offset,this.goal):position;
    this.animateTo({target,distance:desired,duration:options?.duration??this.motion.focusMs});
  }

  private focusTarget(position:Vec3,distance:number,offset:{x:number;y:number},pose:OrbitState):Vec3{
    const scale=this.worldPerPixelFor(distance,this.viewport.height);
    const {right,up}=this.basisFor(pose.yaw,pose.pitch);
    // Moving the target left and up puts the subject right and down.
    return [
      position[0]-right.x*offset.x*scale+up.x*offset.y*scale,
      position[1]-right.y*offset.x*scale+up.y*offset.y*scale,
      position[2]-right.z*offset.x*scale+up.z*offset.y*scale,
    ];
  }

  zoomToSemantic(zoom:number,duration?:number):void{
    const safeZoom=clamp(finite(zoom,this.getSemanticZoom()),.02,40);
    const distance=distanceForSemanticZoom({
      fitDistance:Math.max(1,this.fitDistance),
      zoom:safeZoom,
      overviewScale:Math.max(.01,this.motion.semanticOverviewScale),
    });
    this.animateTo({distance,duration:duration??this.motion.focusMs});
  }

  setViewOffset(offset:CameraViewOffset|null,viewport:CameraViewport):void{
    if(this.updateViewport(viewport.width,viewport.height,offset&&offset.width>0&&offset.height>0?offset:null))this.publish();
  }

  private updateViewport(width:number,height:number,offset:CameraViewOffset|null):boolean{
    width=Math.max(1,finite(width,1));
    height=Math.max(1,finite(height,1));
    const current=this.viewOffset;
    if(this.viewport.width===width&&this.viewport.height===height&&this.camera.aspect===width/height&&
      current?.x===offset?.x&&current?.y===offset?.y&&current?.width===offset?.width&&current?.height===offset?.height){
      // The renderer also has access to this camera. Restore a crop it
      // cleared or replaced, even if our last DOM measurement still matches.
      const view=this.camera.view,shift=this.getViewOffsetPixels();
      if(!shift&&!view?.enabled)return false;
      if(shift&&view?.enabled&&view.fullWidth===width&&view.fullHeight===height&&
        view.width===width&&view.height===height&&view.offsetX===-shift.x&&view.offsetY===-shift.y)return false;
    }
    this.viewport={width,height};
    this.viewOffset=offset&&{...offset};
    this.viewportVersion++;
    this.camera.aspect=width/height;
    // Three updates the projection matrix in both setViewOffset and clearViewOffset.
    this.applyViewOffsetTo(this.camera);
    return true;
  }

  restore(snapshot:CameraStateSnapshot,duration?:number):void{
    this.inputMagnification=false;
    const next:OrbitState={
      readingDepth:snapshot.readingDepth,
      tx:finite(snapshot.target[0],0),
      ty:finite(snapshot.target[1],0),
      tz:finite(snapshot.target[2],0),
      distance:finite(snapshot.distance,this.fitDistance),
      yaw:finite(snapshot.yaw,0),
      pitch:finite(snapshot.pitch,this.defaultPitch()),
    };
    if(Number.isFinite(snapshot.fitDistance)&&snapshot.fitDistance>0)this.fitDistance=snapshot.fitDistance;
    const extra=clamp(finite(snapshot.extraZoom??1,1),1,1.8);
    if(duration&&duration>0){this.startAnimation(next,duration);this.goalExtraZoom=extra;return;}
    this.clampState(next);
    this.animation=null;
    this.current=cloneOrbit(next);
    this.goal=cloneOrbit(next);
    this.currentExtraZoom=extra;
    this.goalExtraZoom=extra;
    this.applyCamera();
    this.publish();
  }

  /**
   * Switch the camera into the reading preview: the default tilt moves to the opposite side of the stack so
   * higher author layers read upwards, and the pitch range widens to accept it. Called once per preview entry
   * (mode boolean), never per layer change, so a hand-picked preview tilt survives same-layer re-selection
   * and cross-layer travel.
   *
   * The tilt is established immediately, without an entry tween. A pointer-down, the first wheel step or a
   * locate in the following frames interrupts any cinematic move, and an entry animation that had only run for
   * one frame used to freeze the old editing pitch. Distance, pan and the current yaw are kept, and an in-flight
   * cinematic move keeps running with its tilt pinned so a locate issued in the same pass is not lost.
   * `durationMs` is accepted for API compatibility only; the preview pose is never tweened.
   */
  enterReadingView(depths?:readonly number[],_durationMs?:number):void{
    if(this.readingView)return;
    this.readingView=true;
    this.readingPitch=this.readingPitchFor(depths);
    const pitch=clamp(-this.readingPitch,this.pitchFloor(),this.pitchMaximum());
    this.clampState(this.current);
    this.clampState(this.goal);
    const animation=this.animation;
    if(animation){
      // Preserve the in-flight pan/distance/yaw target but pin the tilt for every remaining frame; the goal is
      // updated as well so a locate/focus issued right after entry measures the frame at the preview angle.
      animation.from.pitch=pitch;
      animation.to.pitch=pitch;
      this.current.pitch=pitch;
      this.goal=cloneOrbit(animation.to);
    }else{
      this.current.pitch=pitch;
      this.goal.pitch=pitch;
    }
    this.applyCamera();
    this.publish();
  }

  /**
   * Leave preview and apply the editing pitch range for this view. The caller
   * restores the saved editing camera from its snapshot.
   */
  exitReadingView():void{
    if(!this.readingView)return;
    this.readingView=false;
    this.current.readingDepth=this.goal.readingDepth=undefined;
    if(this.animation)this.animation.from.readingDepth=this.animation.to.readingDepth=undefined;
    this.readingPitch=READING_PITCH_DEFAULT;
    this.clampState(this.current);
    this.clampState(this.goal);
    if(this.animation){
      this.clampState(this.animation.to);
      this.clampState(this.animation.from);
    }
    this.applyCamera();
    this.publish();
  }

  setAuthoredStack(enabled:boolean):void{
    this.authoredStack=enabled;
  }

  isReadingView():boolean{return this.readingView;}
  getReadingPitch():number{return this.readingView?-this.readingPitch:0;}

  dispose():void{
    if(this.disposed)return;
    this.disposed=true;
    this.animation=null;
    this.listeners.clear();
  }

  // ---------------------------------------------------------------- public extensions (gestures / overlays / debug)

  isDisposed():boolean{return this.disposed;}
  isAnimating():boolean{return this.animation!==null;}
  isInputMagnification():boolean{return this.inputMagnification;}
  /** Distance and extra magnification settle independently at the camera's near limit. */
  isZoomSettled():boolean{
    return this.current.distance===this.goal.distance&&this.currentExtraZoom===this.goalExtraZoom;
  }
  getMotion():MotionConfig{return this.motion;}
  getFitDistance():number{return this.fitDistance;}
  getViewport():CameraViewport{return {...this.viewport};}
  getVisibleViewport():CameraViewOffset{
    return this.viewOffset?{...this.viewOffset}:{x:0,y:0,width:this.viewport.width,height:this.viewport.height};
  }
  /** Screen-space shift (px) between the visible-region centre and the canvas centre. */
  getViewOffsetPixels():{x:number;y:number}|null{
    const region=this.viewOffset;
    if(!region)return null;
    return {
      x:region.x+region.width/2-this.viewport.width/2,
      y:region.y+region.height/2-this.viewport.height/2,
    };
  }
  getSemanticZoom():number{return this.zoomForDistance(this.current.distance)*this.currentExtraZoom;}
  getExtraZoom():number{return this.currentExtraZoom;}
  worldPerPixel(distance=this.current.distance):number{return this.worldPerPixelFor(distance,this.viewport.height);}

  addStateListener(listener:(state:CameraStateSnapshot)=>void):()=>void{
    this.listeners.add(listener);
    return ()=>this.listeners.delete(listener);
  }

  /** Cancel a cinematic move, preserving a committed optical destination when diving. */
  interrupt():void{
    if(!this.animation)return;
    const destination=this.animation.to;
    this.animation=null;
    // Committed dives must still reach their layer if a gesture interrupts
    // the tween. Continue with normal input damping from the rendered pose.
    const diving=this.current.readingDepth!==undefined&&destination.readingDepth!==undefined&&
      this.current.readingDepth!==destination.readingDepth;
    this.goal=cloneOrbit(diving?destination:this.current);
  }

  setMotion(motion:MotionConfig):void{
    this.motion={...motion};
    this.clampState(this.goal);
    this.clampState(this.current);
    if(this.animation){
      this.clampState(this.animation.to);
      this.animation.from=cloneOrbit(this.current);
      this.animation.elapsed=0;
    }
    this.applyCamera();
    this.publish();
  }

  setReducedMotion(reduced:boolean):void{
    if(this.reducedMotion===reduced)return;
    this.reducedMotion=reduced;
    if(reduced&&this.animation)this.finishAnimation();
  }

  /** Follow a continuous reading gesture with the same damping as free zoom.
   * Carry unpainted input forward instead of restarting an animation per tick. */
  approachReadingStop(stop:Pick<CameraStateSnapshot,'target'|'yaw'|'pitch'|'distance'|'readingDepth'>,portion:number):void{
    if(!Number.isFinite(portion)||portion<=0)return;
    this.interrupt();
    this.inputMagnification=true;
    const [tx,ty,tz]=stop.target;
    const {distance,yaw,pitch}=stop;
    const t=Math.min(1,portion);
    this.goal=lerpOrbit(this.goal,{tx,ty,tz,distance,yaw,pitch,readingDepth:stop.readingDepth},t);
    this.goalExtraZoom+=(1-this.goalExtraZoom)*t;
    this.requestFrame?.();
    this.clampState(this.goal);
  }

  /** Geometric zoom anchored on a screen point (CSS px inside the canvas). */
  zoomAt(factor:number,anchor?:{x:number;y:number}|null):void{
    if(!Number.isFinite(factor)||factor<=0)return;
    this.interrupt();
    this.inputMagnification=true;
    const limits=this.distanceLimits();
    const oldDistance=this.goal.distance;
    let newDistance:number;
    if(factor<1){
      const rawDistance=oldDistance*factor;
      if(rawDistance<limits.min){
        const overflow=limits.min/Math.max(1e-6,rawDistance);
        this.goalExtraZoom=Math.min(1.8,Math.max(1,this.goalExtraZoom*overflow));
        newDistance=limits.min;
      }else{
        this.goalExtraZoom=1;
        newDistance=rawDistance;
      }
    }else if(this.goalExtraZoom>1){
      const nextExtra=this.goalExtraZoom/factor;
      if(nextExtra>=1){
        this.goalExtraZoom=nextExtra;
        newDistance=limits.min;
      }else{
        newDistance=clamp(limits.min*(factor/this.goalExtraZoom),limits.min,limits.max);
        this.goalExtraZoom=1;
      }
    }else{
      newDistance=clamp(oldDistance*factor,limits.min,limits.max);
    }
    const k=newDistance/Math.max(EPSILON,oldDistance);
    if(anchor&&Math.abs(k-1)>1e-4){
      const world=this.screenToPlane(anchor,this.goal);
      if(world){
        this.goal.tx=this.goal.tx+(world.x-this.goal.tx)*(1-k);
        this.goal.ty=this.goal.ty+(world.y-this.goal.ty)*(1-k);
        this.goal.tz=this.goal.tz+(world.z-this.goal.tz)*(1-k);
      }
    }
    this.goal.distance=newDistance;
    this.requestFrame?.();
  }

  /** Snap the orbit target (no animation). Used when the wheel crosses a semantic layer: the target must
   *  move onto the plane being read, otherwise DOF focuses the old plane and the new layer looks blurred. */
  setTarget(target:Vec3):void{
    if(!target.every(Number.isFinite))return;
    this.interrupt();
    this.inputMagnification=false;
    this.current.tx=target[0];this.current.ty=target[1];this.current.tz=target[2];
    this.goal.tx=target[0];this.goal.ty=target[1];this.goal.tz=target[2];
    this.applyCamera();
    this.publish();
  }

  /** Pan by a pointer delta in CSS px (drag right === content follows the pointer to the right). */
  panBy(dx:number,dy:number):void{
    if(!Number.isFinite(dx)||!Number.isFinite(dy))return;
    this.interrupt();
    const speed=clamp(finite(this.motion.panSpeed,1),0,100);
    const scale=this.worldPerPixelFor(this.goal.distance,this.viewport.height)*speed/this.goalExtraZoom;
    const basis=this.basisFor(this.goal.yaw,this.goal.pitch);
    this.goal.tx+=(-basis.right.x*dx+basis.up.x*dy)*scale;
    this.goal.ty+=(-basis.right.y*dx+basis.up.y*dy)*scale;
    this.goal.tz+=(-basis.right.z*dx+basis.up.z*dy)*scale;
    this.requestFrame?.();
  }

  /** Limited orbit by a pointer delta in CSS px. Yaw is clamped to ±motion.yawLimit, pitch to the current
   *  range, including negative tilt for reading and multi-layer authored views. */
  orbitBy(dx:number,dy:number,limits?:{yawLimit:number;pitchMin:number;pitchMax:number}):void{
    if(!Number.isFinite(dx)||!Number.isFinite(dy))return;
    this.interrupt();
    const yaw=Math.min(this.yawLimit(),limits?.yawLimit??Infinity);
    const floor=Math.max(this.pitchFloor(),limits?.pitchMin??-Infinity);
    const ceiling=Math.min(this.pitchMaximum(),limits?.pitchMax??Infinity);
    // A rotation can interrupt a descent between two sets of limits. Allow
    // a return from outside the new interval without snapping on first drag.
    const move=(angle:number,delta:number,min:number,max:number)=>
      clamp(angle-delta*.0042,Math.min(angle,min),Math.max(angle,max));
    this.goal.yaw=move(this.goal.yaw,dx,-yaw,yaw);
    this.goal.pitch=move(this.goal.pitch,dy,floor,ceiling);
    this.requestFrame?.();
  }

  /** Project a world position into canvas CSS pixels. */
  projectToScreen(position:Vec3):ScreenProjection{
    const projected=this.scratchVec.set(position[0],position[1],position[2]).project(this.camera);
    return {
      x:(projected.x*.5+.5)*this.viewport.width,
      y:(-projected.y*.5+.5)*this.viewport.height,
      ndcZ:projected.z,
      visible:Number.isFinite(projected.z)&&projected.z>-1&&projected.z<1&&Math.abs(projected.x)<=1.3&&Math.abs(projected.y)<=1.3,
    };
  }

  // ---------------------------------------------------------------- internals

  private zoomForDistance(distance:number):number{
    const overviewScale=Math.max(.01,finite(this.motion.semanticOverviewScale,.52));
    return overviewScale*(Math.max(1,this.fitDistance)/Math.max(EPSILON,distance));
  }

  private visibleAspect():number{
    const region=this.viewOffset;
    const width=region?Math.max(1,region.width):this.viewport.width;
    const height=region?Math.max(1,region.height):this.viewport.height;
    return width/height;
  }

  private yawLimit():number{return clamp(finite(this.motion.yawLimit,.55),0,Math.PI/2-.05);}
  private pitchMaximum():number{return clamp(finite(this.motion.pitchMax,.5),.02,Math.PI/2-.08);}
  private pitchFloor():number{return this.readingView||this.authoredStack?READING_PITCH_FLOOR:PITCH_MIN;}
  private defaultPitch():number{return this.readingView?-this.readingPitch:this.motion.pitchInitial;}
  /**
   * Default preview tilt, chosen from the real authored layer depths: tilt just enough for the actual stack
   * to span roughly a sixth of the visible height at the current distance, inside the confirmed [-.5,-.4]
   * band. Depends only on real depths and the live camera distance — never on screen proxies.
   */
  private readingPitchFor(depths?:readonly number[]):number{
    const values=(depths??[]).filter(value=>Number.isFinite(value));
    if(values.length<2)return READING_PITCH_DEFAULT;
    const span=Math.max(...values)-Math.min(...values);
    if(!(span>EPSILON))return READING_PITCH_DEFAULT;
    const distance=Math.max(1,finite(this.goal.distance,this.fitDistance));
    const tanV=Math.tan(this.camera.fov*Math.PI/360);
    const sine=clamp(READING_STACK_FRACTION*2*tanV*distance/span,-1,1);
    return clamp(Math.asin(sine),READING_PITCH_MIN,READING_PITCH_MAX);
  }
  private distanceLimits():{min:number;max:number}{
    return cameraDistanceLimits(this.fitDistance);
  }

  private desiredFocusDistance(explicit?:number):number{
    const limits=this.distanceLimits();
    if(explicit!==undefined&&Number.isFinite(explicit))return clamp(explicit,limits.min,limits.max);
    return clamp(Math.min(this.goal.distance,this.fitDistance*.5),limits.min,limits.max);
  }

  /**
   * Shallowest distance that keeps the focus target on its screen anchor (`offset`) while the real world
   * positions in `frame` (directly connected displays of the neighbouring author layer) stay inside the
   * visible region. Positions are never moved: only the camera distance is chosen, at the goal orientation —
   * i.e. the final reading angle established on preview entry, not the outgoing editing tilt. Never closer
   * than the requested distance, never beyond the rig limits; the requested distance is kept whenever it
   * already fits, and an empty/already-fitting frame never changes it. The safety margin is relaxed per side
   * by the anchor's real room, so an edge anchor is framed at a middle distance instead of the fallback limit.
   */
  private framedDistance(
    primary:Vec3,
    frame:readonly Vec3[],
    requested:number,
    offset?:{x:number;y:number},
    margin?:number,
  ):number{
    const limits=this.distanceLimits();
    const base=clamp(finite(requested,this.fitDistance),limits.min,limits.max);
    const cosPitch=Math.cos(this.goal.pitch);
    const eyeX=Math.sin(this.goal.yaw)*cosPitch,eyeY=Math.sin(this.goal.pitch),eyeZ=Math.cos(this.goal.yaw)*cosPitch;
    // right = normalize(worldUp × eye), up = eye × right, forward = -eye: the basis focusNode() offsets against.
    let rightX=eyeZ,rightZ=-eyeX;
    const rightLength=Math.hypot(rightX,rightZ);
    if(rightLength<EPSILON){rightX=1;rightZ=0;}else{rightX/=rightLength;rightZ/=rightLength;}
    const upX=eyeY*rightZ,upY=eyeZ*rightX-eyeX*rightZ,upZ=-eyeY*rightX;
    const forwardX=-eyeX,forwardY=-eyeY,forwardZ=-eyeZ;
    const tanV=Math.tan(this.camera.fov*Math.PI/360);
    const width=Math.max(1,this.viewport.width),height=Math.max(1,this.viewport.height);
    const aspect=Math.max(.05,finite(this.camera.aspect,width/height));
    const visible=this.getVisibleViewport();
    const centreX=visible.x+visible.width/2,centreY=visible.y+visible.height/2;
    const offsetXPx=offset?.x??0,offsetYPx=offset?.y??0;
    // Same mapping as focusNode's offset: one CSS pixel spans 2·tan(fov/2)/canvasHeight world units per distance.
    const offsetScale=2*tanV/height;
    const shiftX=offsetXPx*offsetScale,shiftY=offsetYPx*offsetScale;
    const cx=width/(2*Math.max(EPSILON,tanV*aspect)),cy=height/(2*Math.max(EPSILON,tanV));
    const autoInset=clamp(Math.min(visible.width,visible.height)*.05,12,36);
    const requestedInset=margin===undefined||!Number.isFinite(margin)?autoInset:Math.max(0,margin);
    // The safety inset is the anchor's own free space, so it has to be measured per side. An anchored node
    // sitting near an edge only has a few pixels to spare on that side; insisting on the full inset there
    // pushed the whole scene to the fallback limit although a directly connected end could legitimately use
    // part of that edge. Sides with room keep the full inset, near-edge sides shrink smoothly (a quarter of
    // the real room), and an anchor that is already outside keeps the real canvas edge on that side.
    const anchorX=centreX+offsetXPx,anchorY=centreY+offsetYPx;
    const edgeInset=(room:number)=>Math.max(0,Math.min(requestedInset,room*.25));
    const minX=anchorX<visible.x?visible.x:visible.x+edgeInset(anchorX-visible.x);
    const maxX=anchorX>visible.x+visible.width?visible.x+visible.width:visible.x+visible.width-edgeInset(visible.x+visible.width-anchorX);
    const minY=anchorY<visible.y?visible.y:visible.y+edgeInset(anchorY-visible.y);
    const maxY=anchorY>visible.y+visible.height?visible.y+visible.height:visible.y+visible.height-edgeInset(visible.y+visible.height-anchorY);
    const nearestDepth=Math.max(.5,this.camera.near*2);
    // The subject sits on the anchor by construction (or at the visible centre without one); it is only
    // checked against the box while that anchor is really inside the visible region, so an edge anchor
    // can never make the whole frame unsatisfiable.
    const anchorInside=anchorX>=visible.x-1&&anchorX<=visible.x+visible.width+1&&anchorY>=visible.y-1&&anchorY<=visible.y+visible.height+1;
    const points:{a:number;b:number;w:number}[]=anchorInside?[{a:0,b:0,w:0}]:[];
    for(const point of frame){
      const px=point[0]-primary[0],py=point[1]-primary[1],pz=point[2]-primary[2];
      const a=px*rightX+pz*rightZ,b=px*upX+py*upY+pz*upZ,w=px*forwardX+py*forwardY+pz*forwardZ;
      if(Math.abs(a)<1e-9&&Math.abs(b)<1e-9&&Math.abs(w)<1e-9)continue; // the subject itself
      points.push({a,b,w});
    }
    const fitsWithin=(distance:number,left:number,right:number,bottom:number,top:number):boolean=>{
      for(const point of points){
        const depth=distance+point.w;
        if(depth<nearestDepth)return false;
        const x=centreX+cx*(point.a+shiftX*distance)/depth;
        const y=centreY-cy*(point.b-shiftY*distance)/depth;
        if(x<left||x>right||y<bottom||y>top)return false;
      }
      return true;
    };
    const fits=(distance:number):boolean=>fitsWithin(distance,minX,maxX,minY,maxY);
    if(fits(base))return base;
    // Search the whole allowed range. The previous 2x/base+8 legibility budget stopped just short of the
    // shallowest containing distance for real adjacent layers (e.g. ~28.9 needed against a 27.2 cap) and left a
    // directly connected point off screen. `frame` only ever holds the directly connected displays of the
    // immediate neighbour layers, and the rig-wide distance limits bound the fallback when the points genuinely
    // cannot be contained, so the whole scene can never be shrunk without bound.
    const farthest=limits.max;
    const search=(test:(distance:number)=>boolean):number|undefined=>{
      if(!test(farthest))return undefined;
      let low=base,high=farthest;
      for(let step=0;step<32;step+=1){
        const middle=(low+high)/2;
        if(test(middle))high=middle;else low=middle;
      }
      return high;
    };
    // Before giving up on the safety inset, allow the real canvas bounds: a neighbour converging on an edge
    // anchor may only clear the inset at an unreasonable distance, but it must still stay inside the viewport.
    return search(fits)
      ??search(distance=>fitsWithin(distance,visible.x,visible.x+visible.width,visible.y,visible.y+visible.height))
      ??farthest;
  }

  private clampState(state:OrbitState):void{
    const limits=this.distanceLimits();
    state.distance=clamp(finite(state.distance,this.fitDistance),limits.min,limits.max);
    state.yaw=clamp(finite(state.yaw,0),-this.yawLimit(),this.yawLimit());
    state.pitch=clamp(finite(state.pitch,this.defaultPitch()),this.pitchFloor(),this.pitchMaximum());
    state.tx=finite(state.tx,0);
    state.ty=finite(state.ty,0);
    state.tz=finite(state.tz,0);
  }

  private startAnimation(to:OrbitState,durationMs:number|undefined,extraZoom=1):void{
    this.inputMagnification=false;
    this.clampState(to);
    this.currentExtraZoom=extraZoom;
    this.goalExtraZoom=extraZoom;
    const milliseconds=this.reducedMotion?0:Math.max(0,finite(durationMs??this.motion.focusMs,0));
    if(milliseconds<=0){
      this.animation=null;
      this.current=cloneOrbit(to);
      this.goal=cloneOrbit(to);
      this.applyCamera();
      this.publish();
      return;
    }
    this.animation={from:cloneOrbit(this.current),to:cloneOrbit(to),duration:milliseconds,elapsed:0};
    this.requestFrame?.();
    this.goal=cloneOrbit(to);
  }

  private finishAnimation():void{
    const animation=this.animation;
    this.animation=null;
    if(!animation)return;
    this.current=cloneOrbit(animation.to);
    this.goal=cloneOrbit(animation.to);
  }

  private snapIfSettled():void{
    const current=this.current, goal=this.goal;
    const close=Math.abs(current.distance-goal.distance)<1e-4
      &&Math.abs(current.yaw-goal.yaw)<1e-5
      &&Math.abs(current.pitch-goal.pitch)<1e-5
      &&Math.abs(current.tx-goal.tx)<1e-4
      &&Math.abs(current.ty-goal.ty)<1e-4
      &&Math.abs(current.tz-goal.tz)<1e-4;
    if(!close)return;
    current.readingDepth=goal.readingDepth;
    current.distance=goal.distance;
    current.yaw=goal.yaw;
    current.pitch=goal.pitch;
    current.tx=goal.tx;
    current.ty=goal.ty;
    current.tz=goal.tz;
  }

  private orbitOffset(yaw:number,pitch:number,distance:number):Vector3{
    const cosPitch=Math.cos(pitch);
    return this.scratchVecB.set(Math.sin(yaw)*cosPitch*distance,Math.sin(pitch)*distance,Math.cos(yaw)*cosPitch*distance);
  }

  private basisFor(yaw:number,pitch:number):CameraBasis{
    const cosPitch=Math.cos(pitch);
    const eyeX=Math.sin(yaw)*cosPitch,eyeY=Math.sin(pitch),eyeZ=Math.cos(yaw)*cosPitch;
    // right = worldUp × eye
    const right=this.scratchRight.set(WORLD_UP.y*eyeZ-WORLD_UP.z*eyeY,WORLD_UP.z*eyeX-WORLD_UP.x*eyeZ,WORLD_UP.x*eyeY-WORLD_UP.y*eyeX);
    if(right.lengthSq()<EPSILON*EPSILON)right.set(1,0,0);
    right.normalize();
    // up = eye × right
    const up=this.scratchUp.set(eyeY*right.z-eyeZ*right.y,eyeZ*right.x-eyeX*right.z,eyeX*right.y-eyeY*right.x).normalize();
    return {right,up};
  }

  private worldPerPixelFor(distance:number,referencePixels:number):number{
    const fovRadians=this.camera.fov*Math.PI/180;
    return (2*Math.max(EPSILON,distance)*Math.tan(fovRadians/2))/Math.max(1,referencePixels);
  }

  /** Intersect the pointer ray (built from the goal state) with the camera-facing plane through the goal target. */
  private screenToPlane(anchor:{x:number;y:number},state:OrbitState):Vector3|null{
    const probe=this.probe;
    probe.fov=this.camera.fov;
    probe.aspect=this.camera.aspect;
    probe.near=this.camera.near;
    probe.far=this.camera.far;
    const cosPitch=Math.cos(state.pitch);
    probe.position.set(
      state.tx+Math.sin(state.yaw)*cosPitch*state.distance,
      state.ty+Math.sin(state.pitch)*state.distance,
      state.tz+Math.cos(state.yaw)*cosPitch*state.distance,
    );
    probe.up.copy(WORLD_UP);
    probe.lookAt(state.tx,state.ty,state.tz);
    this.applyViewOffsetTo(probe);
    probe.updateProjectionMatrix();
    probe.updateMatrixWorld(true);
    this.scratchNdc.set((anchor.x/this.viewport.width)*2-1,-(anchor.y/this.viewport.height)*2+1);
    this.raycaster.setFromCamera(this.scratchNdc,probe);
    this.scratchVec.set(state.tx,state.ty,state.tz);
    const normal=this.scratchVecB.set(
      probe.position.x-state.tx,probe.position.y-state.ty,probe.position.z-state.tz,
    ).normalize();
    this.plane.setFromNormalAndCoplanarPoint(normal,this.scratchVec);
    return this.raycaster.ray.intersectPlane(this.plane,new Vector3());
  }

  private applyViewOffsetTo(camera:PerspectiveCamera):void{
    const region=this.viewOffset;
    if(!region){
      camera.clearViewOffset();
      return;
    }
    const shiftX=region.x+region.width/2-this.viewport.width/2;
    const shiftY=region.y+region.height/2-this.viewport.height/2;
    // Positive view-offset x renders the right part of the full frustum, i.e. it moves content to the left.
    camera.setViewOffset(this.viewport.width,this.viewport.height,-shiftX,-shiftY,this.viewport.width,this.viewport.height);
  }

  private applyCamera():void{
    const state=this.current;
    const cosPitch=Math.cos(state.pitch);
    this.camera.position.set(
      state.tx+Math.sin(state.yaw)*cosPitch*state.distance,
      state.ty+Math.sin(state.pitch)*state.distance,
      state.tz+Math.cos(state.yaw)*cosPitch*state.distance,
    );
    this.camera.up.copy(WORLD_UP);
    this.camera.lookAt(state.tx,state.ty,state.tz);
    this.camera.updateMatrixWorld(true);
  }

  private publish(request=true):void{
    if(request)this.requestFrame?.();
    if(this.listeners.size===0&&!this.onStateChange)return;
    const state=this.snapshot();
    if(this.onStateChange)this.onStateChange(state);
    for(const listener of this.listeners)listener(state);
  }
}

export {distanceForSemanticZoom, semanticZoomForDistance};
