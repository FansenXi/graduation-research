import {PerspectiveCamera, Plane, Raycaster, Vector2, Vector3} from 'three';
import type {CameraRigLike, CameraRigOptions, CameraStateSnapshot, MotionConfig} from '../contracts.js';
import type {Bounds3, Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import {distanceForSemanticZoom, semanticZoomForDistance} from '../../../../../packages/spatial-engine/src/index.js';

const WORLD_UP=new Vector3(0,1,0);
/** Viewers may flatten the layer stack completely but never look from underneath it. */
const PITCH_MIN=0;
const EPSILON=1e-6;

interface OrbitState {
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
  tx:state.tx,ty:state.ty,tz:state.tz,distance:state.distance,yaw:state.yaw,pitch:state.pitch,
});

const lerpOrbit=(from:OrbitState,to:OrbitState,t:number):OrbitState=>({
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
export interface CameraRigInit extends CameraRigOptions {camera?:PerspectiveCamera;}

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
  private current:OrbitState;
  private goal:OrbitState;
  private fitDistance:number;
  /** Beyond the comfortable minimum distance, additional zoom is applied by scaling the active-layer content
   *  instead of dollying the camera through the scene (keeps text/nodes crisp and near-plane culling away). */
  private currentExtraZoom=1;
  private goalExtraZoom=1;
  private animation:OrbitAnimation|null=null;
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
  private disposed=false;

  constructor(options:CameraRigInit){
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
    this.publish();
  }

  resize(width:number,height:number):void{
    this.viewport={width:Math.max(1,finite(width,1)),height:Math.max(1,finite(height,1))};
    this.camera.aspect=this.viewport.width/this.viewport.height;
    this.applyViewOffsetTo(this.camera);
    this.camera.updateProjectionMatrix();
  }

  fitBounds(bounds:Bounds3,options?:{duration?:number;padding?:number}):void{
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
    this.fitDistance=Math.max(1,finite(Math.max(byHeight,byWidth)*padding,60));
    this.animateTo({
      target:[bounds.center[0],bounds.center[1],bounds.center[2]] as Vec3,
      distance:this.fitDistance,
      yaw:0,
      pitch:clamp(this.motion.pitchInitial,PITCH_MIN,this.pitchMaximum()),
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

  focusNode(position:Vec3,options?:{distance?:number;duration?:number;offset?:{x:number;y:number}}):void{
    const desired=this.desiredFocusDistance(options?.distance);
    let tx=position[0],ty=position[1],tz=position[2];
    if(options?.offset){
      const scale=this.worldPerPixelFor(desired,this.viewport.height);
      const basis=this.basisFor(this.goal.yaw,this.goal.pitch);
      // Positive x pushes the focused node to the right of screen centre, positive y pushes it down.
      tx-=basis.right.x*options.offset.x*scale;
      ty-=basis.right.y*options.offset.x*scale;
      tz-=basis.right.z*options.offset.x*scale;
      tx+=basis.up.x*options.offset.y*scale;
      ty+=basis.up.y*options.offset.y*scale;
      tz+=basis.up.z*options.offset.y*scale;
    }
    this.animateTo({target:[tx,ty,tz],distance:desired,duration:options?.duration??this.motion.focusMs});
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
    this.viewport={width:Math.max(1,finite(viewport.width,1)),height:Math.max(1,finite(viewport.height,1))};
    this.viewOffset=offset&&offset.width>0&&offset.height>0?{...offset}:null;
    this.camera.aspect=this.viewport.width/this.viewport.height;
    this.applyViewOffsetTo(this.camera);
    this.camera.updateProjectionMatrix();
    this.publish();
  }

  restore(snapshot:CameraStateSnapshot,duration?:number):void{
    this.inputMagnification=false;
    const next:OrbitState={
      tx:finite(snapshot.target[0],0),
      ty:finite(snapshot.target[1],0),
      tz:finite(snapshot.target[2],0),
      distance:finite(snapshot.distance,this.fitDistance),
      yaw:finite(snapshot.yaw,0),
      pitch:finite(snapshot.pitch,this.motion.pitchInitial),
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

  /** Cancel a cinematic move, keeping the rendered state as the new goal so input can continue from here. */
  interrupt():void{
    if(!this.animation)return;
    this.animation=null;
    this.goal=cloneOrbit(this.current);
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
  }

  /** Limited orbit by a pointer delta in CSS px. Yaw is clamped to ±motion.yawLimit, pitch to [0, motion.pitchMax]. */
  orbitBy(dx:number,dy:number):void{
    if(!Number.isFinite(dx)||!Number.isFinite(dy))return;
    this.interrupt();
    this.goal.yaw=clamp(this.goal.yaw-dx*.0042,-this.yawLimit(),this.yawLimit());
    this.goal.pitch=clamp(this.goal.pitch-dy*.0042,PITCH_MIN,this.pitchMaximum());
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
  private distanceLimits():{min:number;max:number}{
    const fit=Math.max(1,this.fitDistance);
    return {min:Math.max(5,fit*.2),max:Math.max(6,fit*3.5)};
  }

  private desiredFocusDistance(explicit?:number):number{
    const limits=this.distanceLimits();
    if(explicit!==undefined&&Number.isFinite(explicit))return clamp(explicit,limits.min,limits.max);
    return clamp(Math.min(this.goal.distance,this.fitDistance*.5),limits.min,limits.max);
  }

  private clampState(state:OrbitState):void{
    const limits=this.distanceLimits();
    state.distance=clamp(finite(state.distance,this.fitDistance),limits.min,limits.max);
    state.yaw=clamp(finite(state.yaw,0),-this.yawLimit(),this.yawLimit());
    state.pitch=clamp(finite(state.pitch,this.motion.pitchInitial),PITCH_MIN,this.pitchMaximum());
    state.tx=finite(state.tx,0);
    state.ty=finite(state.ty,0);
    state.tz=finite(state.tz,0);
  }

  private startAnimation(to:OrbitState,durationMs:number|undefined):void{
    this.inputMagnification=false;
    this.clampState(to);
    this.currentExtraZoom=1;
    this.goalExtraZoom=1;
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

  private publish():void{
    if(this.listeners.size===0&&!this.onStateChange)return;
    const state=this.snapshot();
    if(this.onStateChange)this.onStateChange(state);
    for(const listener of this.listeners)listener(state);
  }
}

export {distanceForSemanticZoom, semanticZoomForDistance};
