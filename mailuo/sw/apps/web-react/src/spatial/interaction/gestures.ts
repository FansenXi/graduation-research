import type {MotionConfig} from '../contracts.js';

/**
 * Pointer and wheel gestures for the spatial canvas.
 *
 * The gesture layer owns *camera input only*: wheel / ctrl-wheel zoom anchored on the pointer, left-button
 * or single-finger drag panning, right-button / shift-drag limited orbit, and two-finger pinch + pan with a
 * preserved anchor. Node picking belongs to the WebGL scene (R3F pointer events); to keep that path clean
 * this module suppresses the native `click` / `dblclick` that a browser emits when a drag or pinch ends, so
 * the scene only receives taps.
 *
 * The listeners live on the canvas *host* element (the R3F canvas bubbles into it) and never call
 * `setPointerCapture`, which would steal R3F's pointer stream. Page scrolling, text selection and the
 * browser context menu are cancelled only while the pointer is over the canvas; elements marked with
 * `data-spatial-ui` keep their normal behaviour.
 */

export interface GesturePoint {x:number;y:number;}
export type GestureKind='idle'|'pan'|'orbit'|'pinch';

export interface GestureCallbacks {
  /** Geometric zoom factor (>1 zooms out) anchored on a CSS-pixel point inside the canvas. */
  zoom:(factor:number,anchor:GesturePoint,source:"wheel"|"pinch")=>void;
  /** Pan by a CSS-pixel delta (drag right == content follows the pointer right). */
  pan:(dx:number,dy:number)=>void;
  /** Limited orbit by a CSS-pixel delta. */
  orbit:(dx:number,dy:number)=>void;
  /** Called whenever a new interaction starts; cancels cinematic camera moves. */
  interrupt:()=>void;
  /** Single tap (click without drag, no double-tap). Blank taps are resolved by the caller via picking. */
  tap?:(point:GesturePoint,pointerType:string)=>void;
  /** Touch double-tap; the shell turns it into a synthetic dblclick so scene picking receives it. */
  doubleTap?:(point:GesturePoint)=>void;
  /** Interaction phase changes; used for cursors / HUD hints. */
  onGestureState?:(kind:GestureKind)=>void;
}

export interface GestureOptions {
  /** Live motion config (DebugPanel can change speeds / limits while the canvas is mounted). */
  getMotion:()=>MotionConfig;
  callbacks:GestureCallbacks;
  /** Optional extra guard for overlay elements; `data-spatial-ui` is always treated as UI. */
  isUiTarget?:(target:EventTarget|null)=>boolean;
}

export interface GestureHandle {
  dispose:()=>void;
  setEnabled:(enabled:boolean)=>void;
  isEnabled:()=>boolean;
  /** True while a camera drag / pinch is active. */
  isInteracting:()=>boolean;
}

const CLICK_MOVE_THRESHOLD=4;
const CLICK_MAX_MS=650;
const DOUBLE_TAP_MS=320;
const DOUBLE_TAP_DISTANCE=26;
const SUPPRESS_MS=350;
const WHEEL_PER_PIXEL=0.0016;

interface PointerRecord {x:number;y:number;pointerType:string;}

const clamp=(value:number,min:number,max:number)=>value<min?min:value>max?max:value;

function isUiElement(target:EventTarget|null):boolean{
  if(!(target instanceof Element))return false;
  return !!target.closest('[data-spatial-ui]');
}

function normalizeWheel(event:WheelEvent):number{
  const scale=event.deltaMode===1?16:event.deltaMode===2?Math.max(1,window.innerHeight||800):1;
  const delta=event.deltaY*scale;
  return clamp(delta,-320,320);
}

export function attachGestures(dom:HTMLElement,options:GestureOptions):GestureHandle{
  const {callbacks}=options;
  const pointers=new Map<number,PointerRecord>();
  let enabled=true;
  let disposed=false;
  let mode:GestureKind='idle';
  let primaryPointer:number|null=null;
  let startX=0,startY=0,lastX=0,lastY=0,startedAt=0;
  let movedDistance=0;
  let lastTapAt=0,lastTapX=0,lastTapY=0;
  let suppressClicksUntil=0;
  let pinchDistance=0,pinchMidX=0,pinchMidY=0;
  const previousTouchAction=dom.style.touchAction;
  const previousUserSelect=dom.style.userSelect;
  // Kept for callers that need to know whether pointer input is paused (e.g. while a modal is open).
  const setEnabled=(next:boolean)=>{enabled=next;if(!next)resetInteraction();};

  const motion=()=>options.getMotion();
  const now=()=>performance.now();

  function setMode(next:GestureKind):void{
    if(mode===next)return;
    mode=next;
    callbacks.onGestureState?.(next);
  }

  function resetInteraction():void{
    pointers.clear();
    primaryPointer=null;
    pinchDistance=0;
    setMode('idle');
  }

  function suppressClicks(until=now()+SUPPRESS_MS):void{
    suppressClicksUntil=Math.max(suppressClicksUntil,until);
  }

  function guard(event:Event):boolean{
    if(disposed||!enabled)return true;
    if(isUiElement(event.target))return true;
    return options.isUiTarget?options.isUiTarget(event.target):false;
  }

  function localPoint(clientX:number,clientY:number):GesturePoint{
    const rect=dom.getBoundingClientRect();
    return {x:clientX-rect.left,y:clientY-rect.top};
  }

  // ------------------------------------------------------------------ wheel

  function onWheel(event:WheelEvent):void{
    if(guard(event))return;
    // Always cancel page scroll / browser zoom while over the canvas. This listener is non-passive.
    event.preventDefault();
    const delta=normalizeWheel(event);
    if(Math.abs(delta)<.01)return;
    const config=motion();
    const speed=event.ctrlKey||event.metaKey?config.ctrlZoomSpeed:config.wheelZoomSpeed;
    const factor=Math.exp(clamp(delta*WHEEL_PER_PIXEL*clamp(speed,.1,20),-2.5,2.5));
    callbacks.interrupt();
    callbacks.zoom(factor,localPoint(event.clientX,event.clientY),"wheel");
  }

  // ------------------------------------------------------------------ pointer

  function onPointerDown(event:PointerEvent):void{
    if(guard(event))return;
    if(event.pointerType==='mouse'&&event.button!==0&&event.button!==1&&event.button!==2)return;
    const record:PointerRecord={x:event.clientX,y:event.clientY,pointerType:event.pointerType};
    pointers.set(event.pointerId,record);
    if(pointers.size===1){
      primaryPointer=event.pointerId;
      startX=lastX=event.clientX;
      startY=lastY=event.clientY;
      startedAt=now();
      movedDistance=0;
      const orbit=event.button===2||(event.button===0&&event.shiftKey);
      setMode(orbit?'orbit':'pan');
      callbacks.interrupt();
      return;
    }
    if(pointers.size===2){
      const [first,second]=[...pointers.values()];
      pinchDistance=Math.hypot(second.x-first.x,second.y-first.y);
      pinchMidX=(first.x+second.x)/2;
      pinchMidY=(first.y+second.y)/2;
      movedDistance=Math.max(movedDistance,CLICK_MOVE_THRESHOLD+1);
      setMode('pinch');
      callbacks.interrupt();
      return;
    }
    // Third finger: keep panning/pinching with the two oldest pointers, but never emit a click.
    movedDistance=Math.max(movedDistance,CLICK_MOVE_THRESHOLD+1);
  }

  function onPointerMoveWindow(event:PointerEvent):void{
    if(disposed||!enabled)return;
    const record=pointers.get(event.pointerId);
    if(!record)return;
    record.x=event.clientX;
    record.y=event.clientY;
    if(pointers.size>=2){
      const [first,second]=[...pointers.values()];
      const distance=Math.hypot(second.x-first.x,second.y-first.y);
      const midX=(first.x+second.x)/2,midY=(first.y+second.y)/2;
      if(pinchDistance>0&&distance>0){
        const factor=pinchDistance/distance;
        const anchor=localPoint(midX,midY);
        callbacks.zoom(clamp(factor,.5,2),anchor,"pinch");
        callbacks.pan(midX-pinchMidX,midY-pinchMidY);
      }else if(pinchDistance>0){
        callbacks.pan(midX-pinchMidX,midY-pinchMidY);
      }
      pinchDistance=distance;
      pinchMidX=midX;
      pinchMidY=midY;
      return;
    }
    if(event.pointerId!==primaryPointer)return;
    const dx=event.clientX-lastX;
    const dy=event.clientY-lastY;
    lastX=event.clientX;
    lastY=event.clientY;
    movedDistance=Math.max(movedDistance,Math.hypot(event.clientX-startX,event.clientY-startY));
    if(dx===0&&dy===0)return;
    if(mode==='orbit')callbacks.orbit(dx,dy);
    else callbacks.pan(dx,dy);
  }

  function finishPointer(event:PointerEvent,allowTap:boolean):void{
    const record=pointers.get(event.pointerId);
    if(!record)return;
    pointers.delete(event.pointerId);
    const wasPrimary=event.pointerId===primaryPointer;
    const gestureDuration=now()-startedAt;
    const dragDistance=Math.max(movedDistance,Math.hypot(event.clientX-startX,event.clientY-startY));
    const hadMultiplePointers=pointers.size>0;
    if(pointers.size===1){
      // Pinch ended with one finger still down: continue panning from its current position.
      const remaining=[...pointers.entries()][0];
      if(remaining){
        primaryPointer=remaining[0];
        lastX=remaining[1].x;
        lastY=remaining[1].y;
        startX=remaining[1].x;
        startY=remaining[1].y;
        startedAt=now();
        movedDistance=CLICK_MOVE_THRESHOLD+1;
        setMode('pan');
      }
      return;
    }
    const wasGesture=mode==='pinch'||hadMultiplePointers;
    primaryPointer=null;
    setMode('idle');
    const isTap=allowTap&&wasPrimary&&!wasGesture&&dragDistance<=CLICK_MOVE_THRESHOLD&&gestureDuration<=CLICK_MAX_MS;
    if(!isTap){
      suppressClicks();
      return;
    }
    const tapTime=now();
    const isDouble=tapTime-lastTapAt<=DOUBLE_TAP_MS
      &&Math.hypot(event.clientX-lastTapX,event.clientY-lastTapY)<=DOUBLE_TAP_DISTANCE;
    if(isDouble){
      lastTapAt=0;
      if(event.pointerType!=='mouse'){
        // Mobile browsers do not reliably emit `dblclick` for DOM taps; synthesize one from this tap pair so
        // the scene's R3F picking receives the same event a mouse double-click would produce.
        const point=localPoint(event.clientX,event.clientY);
        callbacks.doubleTap?.(point);
        dispatchSyntheticDoubleClick(event.clientX,event.clientY);
      }
      return;
    }
    lastTapAt=tapTime;
    lastTapX=event.clientX;
    lastTapY=event.clientY;
    callbacks.tap?.(localPoint(event.clientX,event.clientY),event.pointerType);
  }

  function onPointerUpWindow(event:PointerEvent):void{finishPointer(event,true);}
  function onPointerCancelWindow(event:PointerEvent):void{finishPointer(event,false);}

  // ------------------------------------------------------------------ native click suppression

  let allowSyntheticDoubleClick=false;

  function onNativeClick(event:MouseEvent):void{
    if(guard(event))return;
    if(now()<suppressClicksUntil){
      suppressClicksUntil=0;
      event.stopPropagation();
      event.preventDefault();
    }
  }

  function onNativeDoubleClick(event:MouseEvent):void{
    if(allowSyntheticDoubleClick||guard(event))return;
    if(now()<suppressClicksUntil){
      event.stopPropagation();
      event.preventDefault();
    }
  }

  /** Re-emit a DOM `dblclick` for touch double-taps so the R3F scene's pointer picking sees it. */
  function dispatchSyntheticDoubleClick(clientX:number,clientY:number):void{
    const hit=typeof document.elementFromPoint==='function'?document.elementFromPoint(clientX,clientY):null;
    const canvas=hit instanceof Element?hit.closest('canvas')??dom.querySelector('canvas'):dom.querySelector('canvas');
    if(!canvas)return;
    allowSyntheticDoubleClick=true;
    try{
      canvas.dispatchEvent(new MouseEvent('dblclick',{
        bubbles:true,cancelable:true,view:window,detail:2,clientX,clientY,button:0,
      }));
    }catch{/* synthetic events are best effort */}
    finally{allowSyntheticDoubleClick=false;}
    suppressClicks();
  }

  function onContextMenu(event:MouseEvent):void{
    if(guard(event))return;
    // Right-drag orbits the camera; a menu popping up mid-drag makes the gesture unusable.
    event.preventDefault();
  }

  function onDragStart(event:DragEvent):void{
    if(guard(event))return;
    event.preventDefault();
  }

  // ------------------------------------------------------------------ attach / detach

  dom.style.touchAction='none';
  dom.style.userSelect='none';
  dom.addEventListener('wheel',onWheel,{passive:false});
  dom.addEventListener('pointerdown',onPointerDown);
  dom.addEventListener('click',onNativeClick,true);
  dom.addEventListener('dblclick',onNativeDoubleClick,true);
  dom.addEventListener('contextmenu',onContextMenu);
  dom.addEventListener('dragstart',onDragStart);
  window.addEventListener('pointermove',onPointerMoveWindow,{passive:true});
  window.addEventListener('pointerup',onPointerUpWindow,{passive:true});
  window.addEventListener('pointercancel',onPointerCancelWindow,{passive:true});

  return {
    dispose(){
      if(disposed)return;
      disposed=true;
      pointers.clear();
      dom.removeEventListener('wheel',onWheel);
      dom.removeEventListener('pointerdown',onPointerDown);
      dom.removeEventListener('click',onNativeClick,true);
      dom.removeEventListener('dblclick',onNativeDoubleClick,true);
      dom.removeEventListener('contextmenu',onContextMenu);
      dom.removeEventListener('dragstart',onDragStart);
      window.removeEventListener('pointermove',onPointerMoveWindow);
      window.removeEventListener('pointerup',onPointerUpWindow);
      window.removeEventListener('pointercancel',onPointerCancelWindow);
      dom.style.touchAction=previousTouchAction;
      dom.style.userSelect=previousUserSelect;
    },
    setEnabled,
    isEnabled:()=>enabled&&!disposed,
    isInteracting:()=>mode!=='idle',
  };
}
