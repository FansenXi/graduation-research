import {useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import {DoubleSide,Vector3,type BufferAttribute,type ShaderMaterial} from 'three';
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
  planes:readonly ReadingPlane[];
  adapter:SpatialAdapterResult;
  reading:ReadingContext;
  runtime:SpatialRuntime;
}

/** Only the front plane and one revealed destination participate in picking.
 * Background points are splats of actual displays, independent of text, edge
 * and selection buffers. They never add a second target to the scene. */
export function OverheadPlanes(props:Props){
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
    <Deck key={plane.id} grid={grid} plane={plane} runtime={props.runtime} index={index} background={layers[index]}/>)}</>;
}

function Deck({plane,runtime,index,background,grid}:{
  grid:OverheadClearance;
  plane:ReadingPlane;runtime:SpatialRuntime;index:number;background:ReturnType<typeof backgroundGeometry>[number];
}){
  const {dots,markers,points,offsets,sides}=background;
  const [a,b,c]=plane.corners;
  const width=b[0]-a[0],height=a[1]-c[1];
  const uniforms=useMemo(()=>({focus:{value:1},fade:{value:1}}),[]);
  const soft=useMemo(()=>({spread:{value:1},blur:{value:1},dpr:{value:1},fade:{value:0}}),[]);
  const face=useRef<ShaderMaterial>(null),haze=useRef<ShaderMaterial>(null),lines=useRef<ShaderMaterial>(null);
  const clearance=useRef<BufferAttribute>(null);
  const point=useMemo(()=>new Vector3(),[]);
  useFrame(({gl,camera,size})=>{
    const focus=runtime.overheadFocus.get(plane.id);
    const {delta,spread,glass,haze:strength}=focus??{delta:0,spread:0,glass:0,haze:0};
    const attr=clearance.current;
    if(strength>0&&attr){
      let changed=false;
      for(let i=0;i<dots.length;i+=3){
        point.fromArray(dots,i).project(camera);
        const gain=Math.fround(grid.transmission(point.x*size.width/2,point.y*size.height/2,index));
        if(attr.getX(i/3)!==gain){attr.setX(i/3,gain);changed=true;}
      }
      if(changed)attr.needsUpdate=true;
    }
    // R3F copies the uniforms into each material. Update the live GPU inputs.
    if(face.current){
      const u=face.current.uniforms;
      u.focus.value=Math.max(0,1-Math.abs(delta));
      face.current.visible=glass>0;
      u.fade.value=glass;
    }
    for(const material of [haze.current,lines.current]){
      if(!material)continue;
      material.visible=strength>0;
      if(!material.visible)continue;
      const u=material.uniforms;
      u.spread.value=spread;
      u.blur.value=Math.max(0,delta);
      u.dpr.value=gl.getPixelRatio();
      u.fade.value=strength;
    }
  });
  const order=-5-index*3;
  return <>
    <mesh position={[0,0,a[2]]} renderOrder={order}>
      <planeGeometry args={[width*2,height*2.3]}/>
      <shaderMaterial ref={face} uniforms={uniforms} vertexShader={vertex} fragmentShader={surface}
        transparent side={DoubleSide} depthTest={false} depthWrite={false} forceSinglePass/>
    </mesh>
    {points.length>0&&<mesh renderOrder={order+1} frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[points,3]}/>
        <bufferAttribute attach="attributes-offset" args={[offsets,2]}/>
        <bufferAttribute attach="attributes-side" args={[sides,1]}/>
      </bufferGeometry>
      <shaderMaterial ref={lines} uniforms={soft} vertexShader={lineVertex} fragmentShader={lineFragment}
        transparent side={DoubleSide} depthTest={false} depthWrite={false} forceSinglePass/>
    </mesh>}
    {dots.length>0&&<points renderOrder={order+2} frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[dots,3]}/>
        <bufferAttribute ref={clearance} attach="attributes-clearance" args={[background.clearance,1]}/>
        <bufferAttribute attach="attributes-marker" args={[markers,4]}/>
      </bufferGeometry>
      <shaderMaterial ref={haze} uniforms={soft} vertexShader={softVertex} fragmentShader={softFragment}
        transparent depthTest={false} depthWrite={false}/>
    </points>}
  </>;
}
