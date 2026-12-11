import React,{useEffect,useMemo,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Canvas,useFrame,useThree} from '@react-three/fiber';
import {PerspectiveCamera} from 'three';
import type {SpatialEdge} from '../../../packages/spatial-engine/src/index.js';
import type {RuntimeNodeFrame} from '../../../apps/web-react/src/spatial/runtime.js';
import {AuthoredEdgeField,type AuthoredEdgeFieldHandle,type ResolvedAuthoredEdgeStyle} from '../../../apps/web-react/src/spatial/scene/AuthoredEdgeField.js';
import {AuthoredEdgeLabels} from '../../../apps/web-react/src/spatial/interaction/AuthoredEdgeLabels.js';
import {authoredRelationLabelFont} from '../../../apps/web-react/src/spatial/visual-tokens.js';
import type {RelationLineHit} from '../../../apps/web-react/src/network-display.js';

type Fixture={edges:SpatialEdge[];frames:Map<string,RuntimeNodeFrame>;styles:Map<string,ResolvedAuthoredEdgeStyle>};
const frame=(x:number,y:number):RuntimeNodeFrame=>({position:[x,y,0],anchorPosition:[x,y,0],weight:1,opacity:1,emphasis:0,visible:true});
const style=(change:Partial<ResolvedAuthoredEdgeStyle>={}):ResolvedAuthoredEdgeStyle=>({
  color:'#e8cb90',widthPx:4,opacity:1,pattern:'solid',arrow:'none',...change,
});
function samples():Fixture{
  const rows:[string,number,ResolvedAuthoredEdgeStyle][]=[
    ['thin',2.8,style({widthPx:1})],['thick',2.1,style()],
    ['dash',1.4,style({pattern:'dashed',color:'#ffdf8b'})],['dot',.7,style({pattern:'dotted',color:'#ffdf8b'})],
    ['alpha-full',0,style({color:'#efb482'})],['alpha-quarter',-.7,style({color:'#efb482',opacity:.25})],
    ['red',-1.4,style({color:'#ed5252'})],['cyan',-2.1,style({color:'#43cde2'})],
    ['arrow',-2.8,style({color:'#bdddb5',arrow:'to-target',roleLabel:'收件人'})],
  ];
  const edges:SpatialEdge[]=[],frames=new Map<string,RuntimeNodeFrame>(),styles=new Map<string,ResolvedAuthoredEdgeStyle>();
  for(const [id,y,value] of rows){
    const source=`${id}:source`,target=`${id}:target`;
    frames.set(source,frame(-3.1,y));frames.set(target,frame(3.1,y));styles.set(id,value);
    edges.push({renderId:id,relationId:`relation:${id}`,endpointRenderIds:[source,target],visualType:'fixture',state:'default',
      directed:false,line:'solid',dynamic:'none',priority:1});
  }
  return {edges,frames,styles};
}
function many(count:number):Fixture{
  const edges:SpatialEdge[]=[],frames=new Map<string,RuntimeNodeFrame>(),styles=new Map<string,ResolvedAuthoredEdgeStyle>();
  for(let i=0;i<count;i++){
    const id=`bulk:${i}`,source=id+':source',target=id+':target',y=-3.5+7*(i%100)/99;
    frames.set(source,frame(-3.4,y));frames.set(target,frame(3.4,y+.025*(i%4)));
    styles.set(id,style({widthPx:1+(i%4),color:i%2?'#73a5d0':'#e6c68f',opacity:.35+.15*(i%4),
      pattern:([ 'solid','dashed','dotted'] as const)[i%3]}));
    edges.push({renderId:id,relationId:'relation:'+id,endpointRenderIds:[source,target],visualType:'fixture',state:'default',
      directed:false,line:'solid',dynamic:'none',priority:1});
  }
  return {edges,frames,styles};
}
interface HarnessApi {
  ready:boolean;field:AuthoredEdgeFieldHandle|null;camera:PerspectiveCamera;
  setVisible:(ids:string[])=>void;setStyle:(id:string,change:Partial<ResolvedAuthoredEdgeStyle>)=>void;
  deleteStyle:(id:string)=>void;duplicate:(id:string)=>void;setCamera:(z:number,x?:number)=>void;
  setEndpoints:(id:string,from:[number,number,number],to:[number,number,number])=>void;lastHit:RelationLineHit[];
  setPlacement:(id:string,placement?:{t:number;side:'above'|'below'})=>void;
  setSelected:(ids:string[])=>void;
  framePosition:(id:string)=>[number,number,number]|undefined;
  setFrameOpacity:(id:string,opacity:number,endpoint?:'source'|'target')=>void;setCount:(count:number)=>void;resetSamples:()=>void;
  samples:number[];updateSamples:number[];drawCalls:number[];
}
declare global{interface Window{__authoredEdgeHarness?:HarnessApi;__authoredRelationLabelFont?:string;}}

function Scene({fixture,visible,selected,field,api}:{fixture:Fixture;visible:ReadonlySet<string>;selected:ReadonlySet<string>;field:React.RefObject<AuthoredEdgeFieldHandle|null>;api:HarnessApi}){
  const gl=useThree(state=>state.gl);
  useFrame((_state,delta)=>{
    const started=performance.now();
    field.current?.update(fixture.edges,fixture.frames,selected);
    api.ready=!!field.current;
    api.field=field.current;
    api.updateSamples.push(performance.now()-started);api.samples.push(delta*1000);api.drawCalls.push(gl.info.render.calls);
    if(api.samples.length>1000){api.samples.shift();api.updateSamples.shift();api.drawCalls.shift();}
  });
  return <AuthoredEdgeField ref={field} styles={fixture.styles} visibleRenderIds={visible}/>;
}
function App(){
  const [fixture,setFixture]=useState<Fixture>(samples),[visible,setVisible]=useState<ReadonlySet<string>>(()=>new Set(samples().edges.map(edge=>edge.renderId))),
    [selected,setSelectedState]=useState<ReadonlySet<string>>(()=>new Set());
  const field=useRef<AuthoredEdgeFieldHandle|null>(null),camera=useMemo(()=>{
    const value=new PerspectiveCamera(45,1440/900,.1,100);value.position.set(0,0,10);value.lookAt(0,0,0);value.updateMatrixWorld();return value;
  },[]);
  const api=useMemo<HarnessApi>(()=>({ready:false,field:null,camera,setVisible:ids=>setVisible(new Set(ids)),
    setStyle:(id,change)=>setFixture(previous=>{const styles=new Map(previous.styles),current=styles.get(id);if(current)styles.set(id,{...current,...change});return {...previous,styles};}),
    deleteStyle:id=>setFixture(previous=>{const styles=new Map(previous.styles);styles.delete(id);return {...previous,styles};}),
    duplicate:id=>{setFixture(previous=>{const edge=previous.edges.find(item=>item.renderId===id),style=previous.styles.get(id);
      if(!edge||!style)return previous;const styles=new Map(previous.styles);styles.set(id+':copy',style);
      return {...previous,styles,edges:[...previous.edges,{...edge,renderId:id+':copy'}]};});
      setVisible(previous=>new Set([...previous,id+':copy']));},
    setCamera:(z,x=0)=>{camera.position.set(x,0,z);camera.lookAt(0,0,0);camera.updateMatrixWorld();},
    setEndpoints:(id,from,to)=>setFixture(previous=>{const frames=new Map(previous.frames);
      for(const [suffix,position] of [[':source',from],[':target',to]] as const){const old=frames.get(id+suffix);if(old)frames.set(id+suffix,{...old,position,anchorPosition:position});}
      return {...previous,frames};}),
    setFrameOpacity:(id,opacity,endpoint)=>setFixture(previous=>{const frames=new Map(previous.frames);
      for(const suffix of endpoint?[':'+endpoint]:[':source',':target']){const old=frames.get(id+suffix);if(old)frames.set(id+suffix,{...old,opacity});}return {...previous,frames};}),
    setPlacement:(id,placement)=>setFixture(previous=>({...previous,edges:previous.edges.map(edge=>{
      if(edge.renderId!==id)return edge;const next={...edge};
      if(placement)next.edgeLabelPlacement=placement;else delete next.edgeLabelPlacement;return next;})})),
    setSelected:ids=>setSelectedState(new Set(ids)),
    framePosition:id=>{const frame=fixture.frames.get(id);return frame?[...frame.position] as [number,number,number]:undefined;},
    setCount:count=>{const next=count?many(count):samples();setFixture(next);setVisible(new Set(next.edges.map(edge=>edge.renderId)));},
    resetSamples(){api.samples=[];api.updateSamples=[];api.drawCalls=[];},samples:[],updateSamples:[],drawCalls:[],lastHit:[]}),[camera]);
  useEffect(()=>{window.__authoredEdgeHarness=api;window.__authoredRelationLabelFont=authoredRelationLabelFont;
    return ()=>{delete window.__authoredEdgeHarness;delete window.__authoredRelationLabelFont;};},[api]);
  return <div style={{position:'fixed',inset:0,background:'#101820'}} onPointerDown={event=>{
    const bounds=event.currentTarget.getBoundingClientRect();
    api.lastHit=field.current?.pick({x:event.clientX-bounds.left,y:event.clientY-bounds.top},()=>true)??[];
  }}>
    <Canvas camera={camera} dpr={Math.min(2,window.devicePixelRatio||1)} gl={{antialias:true,alpha:false}}><color attach="background" args={['#101820']}/>
      <Scene fixture={fixture} visible={visible} selected={selected} field={field} api={api}/></Canvas>
    <AuthoredEdgeLabels fieldRef={field} camera={camera} screenPositions={{current:new Map()}} runtime={{projection:{nodes:[]},frames:new Map()} as never}/>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
