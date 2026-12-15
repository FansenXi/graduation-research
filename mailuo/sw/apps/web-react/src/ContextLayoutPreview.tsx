import {useLayoutEffect,useRef,useState} from 'react';
import type {Position} from '../../../packages/layout-engine/src/index.js';
import './context-layout-preview.css';

type Camera={center:Position;scale:number};
type Props={
  name:string; members:readonly string[]; names:(id:string)=>string;
  positions:Record<string,Position>; fixed?:Record<string,Position>;
  current:string; onSelect:(id:string)=>void; onClose:()=>void;
};
const clamp=(value:number,low:number,high:number)=>Math.min(high,Math.max(low,value));

// Context layouts are keyed by record, whereas authored layers can have
// multiple displays of a record. Keep their coordinate systems independent.
export function ContextLayoutPreview({name,members,names,positions,fixed,current,onSelect,onClose}:Props){
  const stage=useRef<HTMLDivElement>(null);
  const [size,setSize]=useState({width:0,height:0});
  const [camera,setCamera]=useState<Camera>();
  const drag=useRef<{x:number;y:number;camera:Camera}|undefined>(undefined);
  useLayoutEffect(()=>{
    const observer=new ResizeObserver(([entry])=>{
      if(entry)setSize({width:entry.contentRect.width,height:entry.contentRect.height});
    });
    observer.observe(stage.current!);
    return ()=>observer.disconnect();
  },[]);
  const points=members.flatMap(id=>{
    const point=Object.hasOwn(positions,id)?positions[id]:undefined;
    return point&&Number.isFinite(point.x)&&Number.isFinite(point.y)?
      [{...point,id,label:names(id),fixed:!!fixed&&Object.hasOwn(fixed,id)}]:[];
  });
  const {width,height}=size;
  // Show the coordinate origin even when the only positioned member is pinned.
  let left=0,right=0,top=0,bottom=0;
  for(const p of points){
    left=Math.min(left,p.x);right=Math.max(right,p.x);
    top=Math.min(top,p.y);bottom=Math.max(bottom,p.y);
  }
  const fit:Camera={center:{x:left/2+right/2,y:top/2+bottom/2},
    scale:Math.min(2,Math.max(width-180,48)/Math.max(right-left,1),Math.max(height-110,48)/Math.max(bottom-top,1))};
  const view=camera??fit;
  const x=(value:number)=>width/2+(value-view.center.x)*view.scale;
  const y=(value:number)=>height/2+(value-view.center.y)*view.scale;
  function zoom(ratio:number){
    setCamera({...view,scale:clamp(view.scale*ratio,Math.min(fit.scale,0.05),12)});
  }
  const point=points.find(p=>p.id===current);
  const center=(p:Position)=>setCamera({...view,center:{x:p.x,y:p.y}});
  return <section className="topic-plane" aria-label="专题布局预览">
    <header>
      <button type="button" onClick={onClose}>← 返回图层</button>
      <strong title={name}>{name}</strong>
      <button type="button" aria-label="缩小专题布局" onClick={()=>zoom(0.8)}>−</button>
      <button type="button" aria-label="放大专题布局" onClick={()=>zoom(1.25)}>+</button>
      <button type="button" onClick={()=>setCamera(undefined)}>适配专题</button>
    </header>
    <div className="topic-plane-stage" ref={stage} onWheel={e=>zoom(e.deltaY>0?0.9:1.1)}
      onPointerDown={e=>{
        if(e.button!==0||e.target!==e.currentTarget)return;
        drag.current={x:e.clientX,y:e.clientY,camera:view};
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e=>{
        const start=drag.current;if(!start||!e.currentTarget.hasPointerCapture(e.pointerId))return;
        const {center,scale}=start.camera;
        setCamera({scale,center:{x:center.x-(e.clientX-start.x)/scale,y:center.y-(e.clientY-start.y)/scale}});
      }}
      onLostPointerCapture={()=>{drag.current=undefined;}}>
      {/* A point has no screen coordinate until the stage has an extent.
          Do not expose hit targets in the corner on the first frame. */}
      {width>0&&height>0&&<>
      <span className="topic-plane-x" style={{top:y(0)}}/><span className="topic-plane-y" style={{left:x(0)}}/>
      {points.map(p=><button type="button" className="topic-marker" key={p.id}
        aria-label={p.label} aria-pressed={p.id===current} title={p.label+' ('+p.x+', '+p.y+')'}
        style={{left:x(p.x),top:y(p.y)}} data-fixed={p.fixed}
        onClick={()=>onSelect(p.id)} onDoubleClick={()=>center(p)}>
          <i aria-hidden="true"/><span>{p.label}</span>
        </button>)}
      </>}
    </div>
    <footer>
      <span>专题布局　{points.length} / {members.length}</span>
      {point&&<button type="button" onClick={()=>center(point)} title="居中显示">
        {point.label}　{point.fixed?'已固定　':''}({point.x}, {point.y})
      </button>}
    </footer>
  </section>;
}
