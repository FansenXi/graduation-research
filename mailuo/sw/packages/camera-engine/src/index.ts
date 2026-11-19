export interface CameraState {x:number;y:number;scale:number;}
export type FrameHandle=number;
export interface Scheduler {now():number;request(cb:(time:number)=>void):FrameHandle;cancel(handle:FrameHandle):void;}
export const browserScheduler:Scheduler={now:()=>performance.now(),request:cb=>requestAnimationFrame(cb),cancel:h=>cancelAnimationFrame(h)};
const smooth=(t:number)=>t*t*(3-2*t);
export class CameraController {
  private state:CameraState;private handle:FrameHandle|null=null;
  constructor(initial:CameraState,private scheduler:Scheduler=browserScheduler,private emit:(s:CameraState)=>void=()=>{}){this.state={...initial};}
  getState():CameraState{return {...this.state};}
  private set(s:CameraState){this.state={...s};this.emit(this.getState());}
  cancel(){if(this.handle!==null)this.scheduler.cancel(this.handle);this.handle=null;}
  animateTo(target:CameraState,duration=440){this.cancel();if(duration<=0){this.set(target);return;}const start=this.getState(),t0=this.scheduler.now();
    const tick=(time:number)=>{const a=Math.min(1,Math.max(0,(time-t0)/duration)),t=smooth(a);this.set({x:start.x+(target.x-start.x)*t,y:start.y+(target.y-start.y)*t,scale:start.scale+(target.scale-start.scale)*t});this.handle=a<1?this.scheduler.request(tick):null;};
    this.handle=this.scheduler.request(tick);
  }
  panBy(dx:number,dy:number){this.cancel();this.set({...this.state,x:this.state.x+dx,y:this.state.y+dy});}
  zoomAt(screenX:number,screenY:number,factor:number,min=.15,max=12){this.cancel();const s=this.state.scale,scale=Math.max(min,Math.min(max,s*factor));this.set({scale,x:screenX-(screenX-this.state.x)*scale/s,y:screenY-(screenY-this.state.y)*scale/s});}
  focus(worldX:number,worldY:number,screenX:number,screenY:number,scale=this.state.scale,duration=440){this.animateTo({scale,x:screenX-worldX*scale,y:screenY-worldY*scale},duration);}
}
/** Pointer state machine shared by mouse, pen, touch and browser adapters.
 * The caller supplies canvas-local CSS pixel coordinates, not device pixels. */
export class GestureController {
  private points=new Map<number,{x:number;y:number}>();
  private previousMid:{x:number;y:number;distance:number}|null=null;
  private moved=false;private wasMulti=false;
  constructor(private camera:CameraController,private minScale=.15,private maxScale=12){}
  pointerDown(id:number,x:number,y:number){
    this.points.set(id,{x,y});this.camera.cancel();
    if(this.points.size===1){this.moved=false;this.wasMulti=false;}
    else {this.wasMulti=true;this.previousMid=this.measure();}
  }
  pointerMove(id:number,x:number,y:number){
    const old=this.points.get(id);if(!old)return;
    this.points.set(id,{x,y});
    if(this.points.size>=2){
      const next=this.measure()!;
      if(this.previousMid&&this.previousMid.distance>0){
        this.camera.panBy(next.x-this.previousMid.x,next.y-this.previousMid.y);
        this.camera.zoomAt(next.x,next.y,next.distance/this.previousMid.distance,this.minScale,this.maxScale);
      }
      this.previousMid=next;this.wasMulti=true;this.moved=true;
    }else{
      if(Math.hypot(x-old.x,y-old.y)>1)this.moved=true;
      this.camera.panBy(x-old.x,y-old.y);
    }
  }
  pointerUp(id:number):{click:boolean}{
    if(!this.points.has(id))return {click:false};
    this.points.delete(id);this.previousMid=this.points.size>=2?this.measure():null;
    const click=!this.moved&&!this.wasMulti&&this.points.size===0;
    if(!this.points.size){this.moved=false;this.wasMulti=false;}
    return {click};
  }
  reset(){this.points.clear();this.previousMid=null;this.moved=false;this.wasMulti=false;}
  private measure(){
    const [a,b]=[...this.points.values()];if(!a||!b)return null;
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.hypot(a.x-b.x,a.y-b.y)};
  }
}
