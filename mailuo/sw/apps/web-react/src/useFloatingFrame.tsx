import {useLayoutEffect,useRef,type PointerEvent,type RefObject} from 'react';
import './floating-frame.css';

type Frame={x:number;y:number;width:number;height:number};
type Drag={
  id:number;target:HTMLElement;start:Frame;x:number;y:number;resize:boolean;
};
const clamp=(value:number,min:number,max:number)=>Math.min(Math.max(value,min),max);
const gap=8,bar=44;

function initialFrame(index:number):Frame {
  const width=clamp(Math.round(window.innerWidth*.3),350,460);
  const columns=window.innerWidth>=width*2+44?2:1;
  const row=Math.floor(index/columns);
  const x=16+(index%columns)*(width+12)+row*24;
  const y=bar+16+row*38;
  return {x,y,width,height:clamp(window.innerHeight-y-gap,240,520)};
}

// Moving preserves size. Resizing anchors the top left, even at the viewport edge.
function fit(frame:Frame,resize=false):Frame {
  const right=Math.max(0,window.innerWidth-gap),bottom=Math.max(0,window.innerHeight-gap);
  const left=Math.min(gap,right),top=Math.min(bar+gap,bottom);
  const width=clamp(frame.width,300,right-(resize?frame.x:left));
  const height=clamp(frame.height,240,bottom-(resize?frame.y:top));
  return {x:clamp(frame.x,left,right-width),y:clamp(frame.y,top,bottom-height),width,height};
}

function paint(element:HTMLElement,{x,y,width,height}:Frame) {
  element.style.inset=`${y}px auto auto ${x}px`;
  element.style.width=width+'px';
  element.style.height=height+'px';
}

export function useFloatingFrame(ref:RefObject<HTMLElement|null>,active:boolean,index:number,onDock:()=>void,side:'left'|'right'='right') {
  const saved=useRef<Frame|null>(null);
  const drag=useRef<Drag|null>(null);

  function release() {
    const gesture=drag.current;
    drag.current=null;
    if(!gesture)return;
    const {target,id}=gesture;
    if(target.hasPointerCapture(id))target.releasePointerCapture(id);
  }

  function reset() {
    release();
    saved.current=null;
    if(active&&ref.current){
      ref.current.removeAttribute('data-dock-preview');
      saved.current=initialFrame(index);
      paint(ref.current,fit(saved.current));
    }
  }

  useLayoutEffect(()=>{
    const element=ref.current;
    if(!active||!element)return;
    const keys=['position','top','right','bottom','left','width','height','maxWidth','maxHeight',
      'marginTop','marginRight','marginBottom','marginLeft'] as const;
    const previous=Object.fromEntries(keys.map(key=>[key,element.style[key]]));
    Object.assign(element.style,{position:'fixed',margin:'0',maxWidth:'none',maxHeight:'none'});
    // Keep the preferred geometry across docking and temporary viewport constraints.
    saved.current??=initialFrame(index);
    const restore=()=>{
      release();
      element.removeAttribute('data-dock-preview');
      paint(element,fit(saved.current!));
    };
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||!drag.current)return;
      event.preventDefault();event.stopPropagation();restore();
    };
    restore();
    window.addEventListener('resize',restore);
    window.addEventListener('blur',restore);
    window.addEventListener('keydown',escape,true);
    return ()=>{
      window.removeEventListener('resize',restore);
      window.removeEventListener('blur',restore);
      window.removeEventListener('keydown',escape,true);
      release();
      element.removeAttribute('data-dock-preview');
      Object.assign(element.style,previous);
    };
  },[active,ref]);

  function begin(event:PointerEvent<HTMLElement>,resize:boolean){
    if(!active||drag.current||!event.isPrimary||event.button!==0)return;
    if(event.target instanceof Element&&event.target.closest('button,a,input,textarea,select,[contenteditable]'))return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current={id:event.pointerId,target:event.currentTarget,start:fit(saved.current!),x:event.clientX,y:event.clientY,resize};
  }

  function update(event:PointerEvent<HTMLElement>){
    const gesture=drag.current,element=ref.current;
    if(!gesture||gesture.id!==event.pointerId||!element)return;
    const {start,resize}=gesture;
    const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
    const frame=resize
      ?fit({...start,width:start.width+dx,height:start.height+dy},true)
      :fit({...start,x:start.x+dx,y:start.y+dy});
    const dock=!resize&&(side==='left'?dx< -3&&event.clientX<=28:dx>3&&event.clientX>=window.innerWidth-28);
    if(event.type==='pointermove'){
      element.toggleAttribute('data-dock-preview',dock);
      paint(element,frame);
      return;
    }
    release();
    element.removeAttribute('data-dock-preview');
    if(event.type==='pointerup'&&!dock&&(dx||dy))saved.current=frame;
    paint(element,fit(saved.current!));
    if(event.type==='pointerup'&&dock)onDock();
  }
  const events={onPointerMove:update,onPointerUp:update,onPointerCancel:update,onLostPointerCapture:update};
  const handle={className:'floating-frame-handle',...events,onPointerDown:(event:PointerEvent<HTMLElement>)=>begin(event,false)};
  const grip=active?<span className="floating-frame-grip" aria-hidden="true" title="拖动调整大小"
    {...events} onPointerDown={event=>begin(event,true)}/>:null;
  return {handle,grip,reset};
}
