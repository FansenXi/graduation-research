import {useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import {DoubleSide,type ShaderMaterial} from 'three';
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
  uniform float blur;
  uniform float dpr;
  attribute vec4 marker;
  varying vec4 style;
  varying float aperture;
  void main(){
    style=marker;
    aperture=1.-smoothstep(.55,1.,blur);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    gl_PointSize=mix(19.+blur*17.,17.,aperture)*dpr;
  }
`;
const softFragment=`
  ${markerDistance}
  uniform float blur;
  uniform float fade;
  varying vec4 style;
  varying float aperture;
  void main(){
    vec2 offset=gl_PointCoord*2.-1.;
    float spot=exp(-5.5*dot(offset,offset));
    float d=markerDistance(vec2(offset.x,-offset.y)*1.65,style.w);
    float silhouette=1.-smoothstep(-.54,.54,d);
    float alpha=mix(spot,silhouette,aperture)*fade*.54/(1.+blur*blur*.25);
    vec3 tint=mix(style.rgb,vec3(.56,.78,.86),min(.59,.18*blur));
    gl_FragColor=vec4(tint,alpha);
  }
`;

// A soft ribbon for each recorded same-plane branch. No cross-layer edges,
// arrowheads or labels enter the unfocused glass, including at a hyperedge.
const lineVertex=`
  varying float distanceToLine;
  attribute vec2 offset;
  attribute float side;
  uniform float blur;
  void main(){
    distanceToLine=side;
    vec3 p=position+vec3(offset*side*(.07+blur*.07),0.);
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
    return {dots:new Float32Array(g.dots),markers:new Float32Array(g.markers),points:new Float32Array(g.points),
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
  const active=Math.max(0,planes.findIndex(plane=>plane.id===reading.layerId));
  const layers=useMemo(()=>backgroundGeometry(planes,adapter,reading.targetRenderIds),
    [planes,adapter,reading.targetRenderIds]);
  return <>{planes.map((plane,index)=>index>=active-1&&index<=active+4&&
    <Deck key={plane.id} {...props} index={index} active={active} background={layers[index]}/>)}</>;
}

function Deck({planes,runtime,index,active,background}:Props&{index:number;active:number;background:ReturnType<typeof backgroundGeometry>[number]}){
  const {dots,markers,points,offsets,sides}=background;
  const [a,b,c]=planes[index].corners;
  const width=b[0]-a[0],height=a[1]-c[1];
  const spacing=Math.abs(planes[0].corners[0][2]-(planes[1]?.corners[0][2]??1))||1;
  const uniforms=useMemo(()=>({focus:{value:1},fade:{value:1}}),[]);
  const soft=useMemo(()=>({blur:{value:1},dpr:{value:1},fade:{value:0}}),[]);
  const face=useRef<ShaderMaterial>(null),haze=useRef<ShaderMaterial>(null),lines=useRef<ShaderMaterial>(null);
  useFrame(({gl})=>{
    const target=runtime.camera?.getState().readingDepth??planes[active].corners[0][2];
    // Use axial position, not elapsed time, so pausing or reversing the
    // wheel also pauses or reverses focus. Zoom and pan do not change depth.
    const delta=(target-a[2])/spacing;
    const blur=Math.max(0,delta);
    const fade=delta<0?Math.max(0,1+delta*1.35):Math.max(0,1-blur*.14);
    // R3F copies the uniforms into each material. Update the live GPU inputs.
    if(face.current){
      const u=face.current.uniforms;
      u.focus.value=Math.max(0,1-Math.abs(delta));
      u.fade.value=fade;
    }
    for(const material of [haze.current,lines.current]){
      if(!material)continue;
      const u=material.uniforms;
      u.blur.value=blur;
      u.dpr.value=gl.getPixelRatio();
      u.fade.value=fade*Math.min(1,blur*1.6);
    }
  });
  const order=-5-index*3;
  return <>
    <mesh position={[0,0,a[2]]} renderOrder={order}>
      <planeGeometry args={[width*2,height*2.3]}/>
      <shaderMaterial ref={face} uniforms={uniforms} vertexShader={vertex} fragmentShader={surface}
        transparent side={DoubleSide} depthTest={false} depthWrite={false} forceSinglePass/>
    </mesh>
    {index>active&&points.length>0&&<mesh renderOrder={order+1} frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[points,3]}/>
        <bufferAttribute attach="attributes-offset" args={[offsets,2]}/>
        <bufferAttribute attach="attributes-side" args={[sides,1]}/>
      </bufferGeometry>
      <shaderMaterial ref={lines} uniforms={soft} vertexShader={lineVertex} fragmentShader={lineFragment}
        transparent side={DoubleSide} depthTest={false} depthWrite={false} forceSinglePass/>
    </mesh>}
    {index>active&&dots.length>0&&<points renderOrder={order+2} frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[dots,3]}/>
        <bufferAttribute attach="attributes-marker" args={[markers,4]}/>
      </bufferGeometry>
      <shaderMaterial ref={haze} uniforms={soft} vertexShader={softVertex} fragmentShader={softFragment}
        transparent depthTest={false} depthWrite={false}/>
    </points>}
  </>;
}
