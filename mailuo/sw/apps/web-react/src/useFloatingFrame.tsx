import {useLayoutEffect,useRef,type PointerEvent,type RefObject} from 'react';
import './floating-frame.css';

export type Frame={x:number;y:number;width:number;height:number};
type Drag={
  id:number;target:HTMLElement;start:Frame;x:number;y:number;resize:boolean;
};
const clamp=(value:number,min:number,max:number)=>Math.min(Math.max(value,min),max);
const gap=8,bar=44,minHeight=240;

type Side='left'|'right'|'editor';

function initialFrame(index:number,side:Side,count:number,element:HTMLElement):Frame|null {
  const width=clamp(Math.round(window.innerWidth*.215),300,384);
  let top=bar+12;
  // Only untouched windows reflow. A manual placement belongs to the author.
  if(side!=='editor')return {x:side==='left'?gap:window.innerWidth-width-gap,
    y:top,width,height:Math.min(window.innerHeight-top-gap,610)};
  const host=element.closest('.workbench');
  const edge=host?.querySelector('#structure-dock:not([hidden])')?.getBoundingClientRect().right??0;
  const origin=edge+gap+width<=window.innerWidth?edge+gap:gap;
  const tools=host?.querySelector('.canvas-toolbar')?.getBoundingClientRect();
  if(tools&&tools.left<origin+width&&tools.right>origin)top=Math.max(top,tools.bottom+gap);
  const available=window.innerHeight-top-gap;
  const rows=Math.max(1,Math.min(count,Math.floor((available+gap)/(minHeight+gap))));
  const height=Math.min(520,Math.floor((available-gap*(rows-1))/rows));
  // The canvas reserves one column. Extra drafts share the existing inspector
  // tabs instead of covering the canvas tools or each other's controls.
  if(index>=rows||available<minHeight)return null;
  return {x:origin,y:top+index*(height+gap),width,height};
}

// Moving preserves size. Resizing anchors the top left, even at the viewport edge.
function fit(frame:Frame,resize=false):Frame {
  const right=Math.max(0,window.innerWidth-gap),bottom=Math.max(0,window.innerHeight-gap);
  const left=Math.min(gap,right),top=Math.min(bar+gap,bottom);
  const width=clamp(frame.width,300,right-(resize?frame.x:left));
  const height=clamp(frame.height,minHeight,bottom-(resize?frame.y:top));
  return {x:clamp(frame.x,left,right-width),y:clamp(frame.y,top,bottom-height),width,height};
}

function paint(element:HTMLElement,{x,y,width,height}:Frame) {
  element.style.inset=`${y}px auto auto ${x}px`;
  element.style.width=width+'px';
  element.style.height=height+'px';
}

export function useFloatingFrame(ref:RefObject<HTMLElement|null>,active:boolean,index:number,onDock:()=>void,side:Side='editor',count=1,initial?:Frame,onFrame?:(frame:Frame)=>void) {
  const saved=useRef<Frame|null>(initial??null),arranged=useRef(!!initial);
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
    saved.current=null;arranged.current=false;
    if(active&&ref.current){
      ref.current.removeAttribute('data-dock-preview');
      ref.current.removeAttribute('data-arranged');
      saved.current=initialFrame(index,side,count,ref.current);
      if(saved.current)paint(ref.current,fit(saved.current));
      else onDock();
    }
  }

  // Side panels outlive the document. Their preferred frame can change while
  // mounted when resuming another session or resetting the workspace.
  const panelFrame=side==='editor'?undefined:initial;
  useLayoutEffect(()=>{
    if(side!=='editor'){saved.current=panelFrame??null;arranged.current=!!panelFrame;}
    const element=ref.current;
    if(!active||!element)return;
    const keys=['position','top','right','bottom','left','width','height','maxWidth','maxHeight',
      'marginTop','marginRight','marginBottom','marginLeft'] as const;
    const previous=Object.fromEntries(keys.map(key=>[key,element.style[key]]));
    Object.assign(element.style,{position:'fixed',margin:'0',maxWidth:'none',maxHeight:'none'});
    // Keep the preferred geometry across docking and temporary viewport constraints.
    const restore=()=>{
      release();
      element.removeAttribute('data-dock-preview');
      element.toggleAttribute('data-arranged',arranged.current);
      if(!arranged.current)saved.current=initialFrame(index,side,count,element);
      if(saved.current)paint(element,fit(saved.current));
      else onDock();
    };
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||!drag.current)return;
      event.preventDefault();event.stopPropagation();restore();
    };
    restore();
    const hierarchy=side==='editor'&&element.closest('.workbench')?.querySelector('#structure-dock');
    const observer=new ResizeObserver(()=>{if(!arranged.current&&!drag.current)restore();});
    if(hierarchy)observer.observe(hierarchy);
    const tools=side==='editor'&&element.closest('.workbench')?.querySelector('.canvas-toolbar');
    if(tools)observer.observe(tools);
    window.addEventListener('resize',restore);
    window.addEventListener('blur',restore);
    window.addEventListener('keydown',escape,true);
    return ()=>{
      observer.disconnect();
      window.removeEventListener('resize',restore);
      window.removeEventListener('blur',restore);
      window.removeEventListener('keydown',escape,true);
      release();
      element.removeAttribute('data-dock-preview');
      Object.assign(element.style,previous);
    };
  },[active,ref,index,side,count,panelFrame]);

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
    if(event.type==='pointerup'&&!dock&&(dx||dy)){saved.current=frame;arranged.current=true;element.toggleAttribute('data-arranged',true);onFrame?.(frame);}
    paint(element,fit(saved.current!));
    if(event.type==='pointerup'&&dock)onDock();
  }
  const events={onPointerMove:update,onPointerUp:update,onPointerCancel:update,onLostPointerCapture:update};
  const handle={className:'floating-frame-handle',...events,onPointerDown:(event:PointerEvent<HTMLElement>)=>begin(event,false)};
  const grip=active?<span className="floating-frame-grip" aria-hidden="true" title="拖动调整大小"
    {...events} onPointerDown={event=>begin(event,true)}/>:null;
  return {handle,grip,reset};
}
