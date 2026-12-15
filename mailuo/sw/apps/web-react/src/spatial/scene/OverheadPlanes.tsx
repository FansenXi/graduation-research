import {useEffect,useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import {BufferAttribute,BufferGeometry,DoubleSide,DynamicDrawUsage,ShaderMaterial,Vector3,type Mesh,type Points} from 'three';
import {clearUploadedRanges,updateRange} from './attribute-updates.js';
import {OverheadClearance} from '../overhead-focus.js';
import {visualTokens} from '../visual-tokens.js';
import {resolveNodeToneColor} from '../../presentation.js';
import {color,markerDistance,shapeCode} from './marker-style.js';
import type {ReadingContext,SpatialAdapterResult} from '../contracts.js';
import type {SpatialRuntime} from '../runtime.js';
import type {ReadingPlane} from '../pyramid.js';

// The rectangle is only a drawing budget. A diffuse, grain-textured
// transmission field is zero well before the geometry ends. No hard clip,
// outline, grid or cast shadow marks a layer boundary.
const vertex=`
  varying vec2 planeUV;
  void main(){
    planeUV=uv*2.-1.;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }
`;
const surface=`
  varying vec2 planeUV;
  uniform float focus;
  uniform float fade;
  void main(){
    float d2=dot(planeUV,planeUV);
    float frost=exp(-3.2*d2)*(1.-smoothstep(.50,.98,d2));
    float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
    vec3 tint=mix(vec3(.11,.23,.33),vec3(.17,.33,.41),focus);
    gl_FragColor=vec4(tint,fade*frost*(.13+.104*focus+.032*grain));
  }
`;
// Retain a hint of the actual colour through the glass. On approach, resolve
// the same silhouette before bringing the text and interaction into focus.
const softVertex=`
  uniform float spread;
  uniform float dpr;
  attribute vec4 marker;
  attribute float clearance;
  varying vec4 style;
  varying float transmission;
  varying float aperture;
  void main(){
    style=marker;
    transmission=clearance;
    aperture=1.-smoothstep(.55,1.,spread);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    gl_PointSize=mix(19.+spread*17.,17.,aperture)*dpr;
  }
`;
const softFragment=`
  ${markerDistance}
  uniform float blur;
  uniform float fade;
  varying vec4 style;
  varying float transmission;
  varying float aperture;
  void main(){
    vec2 offset=gl_PointCoord*2.-1.;
    float spot=exp(-5.5*dot(offset,offset));
    float d=markerDistance(vec2(offset.x,-offset.y)*1.65,style.w);
    float silhouette=1.-smoothstep(-.54,.54,d);
    float alpha=mix(spot,silhouette,aperture)*fade*.54/(1.+blur*blur*.25);
    vec3 tint=mix(style.rgb,vec3(.56,.78,.86),min(.59,.18*blur));
    gl_FragColor=vec4(tint,alpha*transmission);
  }
`;

// A soft ribbon for each recorded same-plane branch. No cross-layer edges,
// arrowheads or labels enter the unfocused glass, including at a hyperedge.
const lineVertex=`
  varying float distanceToLine;
  attribute vec2 offset;
  attribute float side;
  uniform float spread;
  void main(){
    distanceToLine=side;
    vec3 p=position+vec3(offset*side*(.07+spread*.07),0.);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
  }
`;
const lineFragment=`
  varying float distanceToLine;
  uniform float fade;
  uniform float blur;
  void main(){
    float falloff=exp(-5.*distanceToLine*distanceToLine);
    gl_FragColor=vec4(.48,.7,.78,.15*falloff*fade/(.75+.65*blur));
  }
`;

function backgroundGeometry(planes:readonly ReadingPlane[],adapter:SpatialAdapterResult,omit:ReadonlySet<string>){
  const {nodes,edges}=adapter.projection;
  const groups=new Map(planes.map(({id})=>[id,{dots:[] as number[],markers:[] as number[],points:[] as number[],offsets:[] as number[],sides:[] as number[]}]));
  const bodies=new Map(nodes.map(node=>[node.renderId,node]));
  for(const node of nodes){
    const g=groups.get(node.layerId);
    if(!g||node.kind!=='record'||omit.has(node.renderId))continue;
    const style=adapter.authoredNodeStyles?.get(node.renderId);
    const tone=adapter.visuals.nodeTypes?.[node.visualType]?.tone??'unknown';
    g.dots.push(...node.position);
    g.markers.push(...color(style?.fill??resolveNodeToneColor(tone,adapter.presentation)),shapeCode(style?.shape));
  }
  for(const {endpointRenderIds:[from,to]} of edges){
    const a=bodies.get(from),b=bodies.get(to);
    if(!a||!b||a.layerId!==b.layerId||omit.has(to)||a.position[2]!==b.position[2])continue;
    const g=groups.get(a.layerId);
    if(!g)continue;
    const dx=b.position[0]-a.position[0],dy=b.position[1]-a.position[1],length=Math.hypot(dx,dy);
    if(length<.001)continue;
    for(const node of [a,a,b,b,b,a]){
      g.points.push(...node.position);
      g.offsets.push(-dy/length,dx/length);
    }
    g.sides.push(-1,1,1,1,-1,-1);
  }
  return planes.map(({id})=>{
    const g=groups.get(id)!;
    return {clearance:new Float32Array(g.dots.length/3).fill(1),dots:new Float32Array(g.dots),markers:new Float32Array(g.markers),points:new Float32Array(g.points),
      offsets:new Float32Array(g.offsets),sides:new Float32Array(g.sides)};
  });
}

interface Props {
  planes?:readonly ReadingPlane[];
  adapter:SpatialAdapterResult;
  reading?:ReadingContext;
  runtime:SpatialRuntime;
}

// Material lifetime follows the WebGL scene. Geometry and per-deck values
// belong only to the current projection. No layer IDs survive a mode switch.
function makeMaterials(){
  const common={transparent:true,depthTest:false,depthWrite:false};
  const sheet={...common,side:DoubleSide,forceSinglePass:true};
  const soft=()=>({spread:{value:1},blur:{value:1},dpr:{value:1},fade:{value:0}});
  return {
    face:new ShaderMaterial({...sheet,uniforms:{focus:{value:1},fade:{value:1}},vertexShader:vertex,fragmentShader:surface}),
    lines:new ShaderMaterial({...sheet,uniforms:soft(),vertexShader:lineVertex,fragmentShader:lineFragment}),
    haze:new ShaderMaterial({...common,uniforms:soft(),vertexShader:softVertex,fragmentShader:softFragment}),
  };
}
type Materials=ReturnType<typeof makeMaterials>;

export function OverheadPlanes({planes,adapter,reading,runtime}:Props){
  const materials=useMemo(makeMaterials,[]);
  useEffect(()=>()=>{for(const material of Object.values(materials))material.dispose();},[materials]);
  if(!planes||reading?.scope!=='overhead')return null;
  return <Decks planes={planes} adapter={adapter} reading={reading} runtime={runtime} materials={materials}/>;
}

/** Only the front plane and one revealed destination participate in picking.
 * Background points are splats of actual displays, independent of text, edge
 * and selection buffers. They never add a second target to the scene. */
function Decks(props:Required<Props>&{materials:Materials}){
  const {planes,adapter,reading}=props;
  const layers=useMemo(()=>{
    const omit=new Set(reading.targetRenderIds);
    if(reading.subjectRenderId)omit.add(reading.subjectRenderId);
    return backgroundGeometry(planes,adapter,omit);
  },[planes,adapter,reading.targetRenderIds,reading.subjectRenderId]);
  const grid=useMemo(()=>new OverheadClearance(visualTokens.size.nodeBasePx),[]);
  const order=useMemo(()=>new Map(planes.map((p,i)=>[p.id,i])),[planes]);
  const point=useMemo(()=>new Vector3(),[]);
  useFrame(({camera,size})=>{
    grid.clear();
    for(const node of adapter.projection.nodes){
      if(node.kind!=='record')continue;
      const frame=props.runtime.frames.get(node.renderId),index=order.get(node.layerId);
      if(index===undefined||!frame||frame.opacity<=0)continue;
      const pinned=node.renderId===reading.subjectRenderId||reading.targetRenderIds.has(node.renderId);
      const sharp=pinned?1:props.runtime.overheadFocus.get(node.layerId)?.sharp??0;
      point.set(...frame.position).project(camera);
      if(Math.abs(point.z)<1)grid.add(point.x*size.width/2,point.y*size.height/2,index,sharp);
    }
  },-910);
  return <>{planes.map((plane,index)=>
    <Deck key={plane.id} materials={props.materials} grid={grid} plane={plane} runtime={props.runtime} index={index} background={layers[index]}/>)}</>;
}

function Deck({plane,runtime,index,background,grid,materials}:{
  materials:Materials;
  grid:OverheadClearance;
  plane:ReadingPlane;runtime:SpatialRuntime;index:number;background:ReturnType<typeof backgroundGeometry>[number];
}){
  const {dots,markers,points,offsets,sides}=background;
  const [a,b,c]=plane.corners;
  const width=b[0]-a[0],height=a[1]-c[1];
  const buffers=useMemo(()=>{
    // Keep the attributes attached to their owning geometry until dispose().
    const clearance=clearUploadedRanges(new BufferAttribute(background.clearance,1).setUsage(DynamicDrawUsage));
    const lines=new BufferGeometry().setAttribute('position',new BufferAttribute(points,3))
      .setAttribute('offset',new BufferAttribute(offsets,2)).setAttribute('side',new BufferAttribute(sides,1));
    const haze=new BufferGeometry().setAttribute('position',new BufferAttribute(dots,3))
      .setAttribute('clearance',clearance).setAttribute('marker',new BufferAttribute(markers,4));
    return {lines,haze,clearance};
  },[background]);
  useEffect(()=>()=>{buffers.lines.dispose();buffers.haze.dispose();},[buffers]);
  const face=useRef<Mesh>(null),haze=useRef<Points>(null),lines=useRef<Mesh>(null);
  const point=useMemo(()=>new Vector3(),[]);
  const values=useMemo(()=>({focus:1,glass:0,strength:0,spread:0,blur:0,dpr:1}),[]);
  useFrame(({gl,camera,size})=>{
    const focus=runtime.overheadFocus.get(plane.id);
    const {delta,spread,glass,haze:strength}=focus??{delta:0,spread:0,glass:0,haze:0};
    if(strength>0&&dots.length){
      const attr=buffers.clearance;
      let first=Infinity,last=-1;
      for(let i=0;i<dots.length;i+=3){
        point.fromArray(dots,i).project(camera);
        const gain=Math.fround(grid.transmission(point.x*size.width/2,point.y*size.height/2,index));
        if(attr.getX(i/3)!==gain){
          attr.setX(i/3,gain);
          first=Math.min(first,i/3);last=i/3;
        }
      }
      updateRange(attr,first,last);
    }
    if(face.current)face.current.visible=glass>0;
    if(haze.current)haze.current.visible=strength>0;
    if(lines.current)lines.current.visible=strength>0;
    values.focus=Math.max(0,1-Math.abs(delta));
    values.glass=glass;values.strength=strength;
    values.spread=spread;values.blur=Math.max(0,delta);values.dpr=gl.getPixelRatio();
  });
  // Bind immediately before this object is drawn. Another deck may use the
  // same shader next, even when one of the three passes has no geometry.
  function bindFace(){
    const material=materials.face;
    material.uniforms.focus.value=values.focus;
    material.uniforms.fade.value=values.glass;
    material.uniformsNeedUpdate=true;
  }
  function bindSoft(material:ShaderMaterial){
    const u=material.uniforms;
    u.spread.value=values.spread;u.blur.value=values.blur;
    u.dpr.value=values.dpr;u.fade.value=values.strength;
    material.uniformsNeedUpdate=true;
  }
  const order=-5-index*3;
  return <>
    <mesh ref={face} material={materials.face} onBeforeRender={bindFace} position={[0,0,a[2]]} renderOrder={order}>
      <planeGeometry args={[width*2,height*2.3]}/>
    </mesh>
    {points.length>0&&<mesh ref={lines} geometry={buffers.lines} material={materials.lines}
      onBeforeRender={()=>bindSoft(materials.lines)} renderOrder={order+1} frustumCulled={false}/>}
    {dots.length>0&&<points ref={haze} geometry={buffers.haze} material={materials.haze}
      onBeforeRender={()=>bindSoft(materials.haze)} renderOrder={order+2} frustumCulled={false}/>}
  </>;
}
