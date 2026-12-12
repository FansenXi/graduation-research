import {forwardRef,useEffect,useImperativeHandle,useMemo,useRef,useState} from 'react';
import * as THREE from 'three';
import type {SpatialNode} from '../../../../../packages/spatial-engine/src/index.js';
import type {SpatialAdapterResult} from '../contracts.js';
import type {RuntimeNodeFrame} from '../runtime.js';
import type {AuthoredCanvasNodeStyle} from '../../authored-node-styles.js';
import {resolveNodeToneColor} from '../../presentation.js';
import {visualTokens} from '../visual-tokens.js';

export interface AuthoredNodeFieldHandle {
  update(nodes:readonly SpatialNode[],frames:ReadonlyMap<string,RuntimeNodeFrame>,
    view:{pxPerWorld:number;zoom:number;focusDepth:number},selectedRenderIds?:ReadonlySet<string>,searchMatches?:ReadonlySet<string>):void;
  counts():number;
}
interface Props {adapter:SpatialAdapterResult;styles:ReadonlyMap<string,AuthoredCanvasNodeStyle>;}
type Buffers={capacity:number;geometry:THREE.InstancedBufferGeometry;offset:THREE.InstancedBufferAttribute;
  scale:THREE.InstancedBufferAttribute;fill:THREE.InstancedBufferAttribute;stroke:THREE.InstancedBufferAttribute;
  opacity:THREE.InstancedBufferAttribute;shape:THREE.InstancedBufferAttribute;strokeOn:THREE.InstancedBufferAttribute;
  radius:THREE.InstancedBufferAttribute;};
const color=(hex:string):[number,number,number]=>{
  const n=Number.parseInt(hex.slice(1),16);return [(n>>16&255)/255,(n>>8&255)/255,(n&255)/255];
};
const vertex=`
  attribute vec3 aOffset; attribute float aScale; attribute vec3 aFill; attribute vec3 aStroke;
  attribute float aOpacity; attribute float aShape; attribute float aStrokeOn; attribute float aRadius;
  uniform float uFocusDepth;
  varying vec2 vPoint; varying vec3 vFill; varying vec3 vStroke;
  varying float vOpacity; varying float vShape; varying float vStrokeOn; varying float vRadius;
  void main(){
    vec4 center=modelViewMatrix*vec4(aOffset,1.0);
    // Cancel the perspective divide once so the marker matches its CSS-pixel hit radius.
    float perspective=max(-center.z,.01)/max(uFocusDepth,.01);
    center.xy+=position.xy*aScale*perspective;
    gl_Position=projectionMatrix*center;
    vPoint=uv*2.0-1.0; vFill=aFill; vStroke=aStroke; vOpacity=aOpacity;
    vShape=aShape; vStrokeOn=aStrokeOn; vRadius=aRadius;
  }
`;
const fragment=`
  varying vec2 vPoint; varying vec3 vFill; varying vec3 vStroke;
  varying float vOpacity; varying float vShape; varying float vStrokeOn; varying float vRadius;
  void main(){
    float d=length(vPoint)-.86;
    if(vShape>.5&&vShape<1.5)d=max(abs(vPoint.x),abs(vPoint.y))-.78;
    else if(vShape>1.5&&vShape<2.5)d=(abs(vPoint.x)+abs(vPoint.y)-.95)*.707;
    else if(vShape>2.5)d=max(-vPoint.y-.75,abs(vPoint.x)*.9+vPoint.y*.5-.43);
    float aa=max(fwidth(d),.008);
    float outer=1.0-smoothstep(-aa,aa,d);
    float border=1.5/max(vRadius,1.0);
    float inside=1.0-smoothstep(-border-aa,-border+aa,d);
    vec3 rgb=mix(vStroke,vFill,mix(1.0,inside,vStrokeOn));
    float alpha=outer*vOpacity;
    if(alpha<.008)discard;
    gl_FragColor=vec4(rgb,alpha);
  }
`;
function allocate(base:THREE.BufferGeometry,capacity:number):Buffers{
  const geometry=new THREE.InstancedBufferGeometry();
  if(base.index)geometry.setIndex(base.index.clone());
  geometry.setAttribute('position',base.getAttribute('position').clone());
  geometry.setAttribute('uv',base.getAttribute('uv').clone());
  const attr=(name:string,size:number)=>{
    const result=new THREE.InstancedBufferAttribute(new Float32Array(capacity*size),size).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name,result);return result;
  };
  const offset=attr('aOffset',3),scale=attr('aScale',1),fill=attr('aFill',3),stroke=attr('aStroke',3);
  const opacity=attr('aOpacity',1),shape=attr('aShape',1),strokeOn=attr('aStrokeOn',1),radius=attr('aRadius',1);
  geometry.instanceCount=0;
  return {capacity,geometry,offset,scale,fill,stroke,opacity,shape,strokeOn,radius};
}

/** The author field batches all four screen-facing shapes into one instanced draw. */
export const AuthoredNodeField=forwardRef<AuthoredNodeFieldHandle,Props>(function AuthoredNodeField({adapter,styles},ref){
  const base=useMemo(()=>new THREE.PlaneGeometry(2,2),[]);
  const material=useMemo(()=>new THREE.ShaderMaterial({vertexShader:vertex,fragmentShader:fragment,transparent:true,
    depthTest:true,depthWrite:true,uniforms:{uFocusDepth:{value:45}}}),[]);
  const [initialBuffers]=useState(()=>allocate(base,64));
  const buffers=useRef(initialBuffers),mesh=useRef<THREE.Mesh|null>(null),count=useRef(0);
  useEffect(()=>()=>{buffers.current.geometry.dispose();material.dispose();base.dispose();},[base,material]);
  useImperativeHandle(ref,()=>({
    update(nodes,frames,view,selectedRenderIds,searchMatches){
      if(nodes.length>buffers.current.capacity){
        const old=buffers.current;buffers.current=allocate(base,Math.max(nodes.length,Math.ceil(old.capacity*1.6)));
        if(mesh.current)mesh.current.geometry=buffers.current.geometry;old.geometry.dispose();
      }
      const data=buffers.current;material.uniforms.uFocusDepth!.value=view.focusDepth;let used=0;
      for(const node of nodes){
        const style=styles.get(node.renderId),frame=frames.get(node.renderId);
        if(!style||!frame)continue;
        const selected=selectedRenderIds?selectedRenderIds.has(node.renderId):node.state==='selected';
        const visual=adapter.visuals.nodeTypes?.[node.visualType],tone=visual?.tone??'unknown';
        const match=!frame?.attention&&!!searchMatches?.has(node.renderId);
        const fill=color(selected?'#ffca67':match?'#6d94bc':style.fill??resolveNodeToneColor(tone,adapter.presentation));
        const stroke=color(style.stroke??(selected?'#e3cda2':style.fill??resolveNodeToneColor(tone,adapter.presentation)));
        const growth=.92+.28*Math.max(0,Math.min(1,(view.zoom-.5)/1.6));
        const radius=selected?visualTokens.size.nodeSelectedPx:visualTokens.size.nodeBasePx*(visual?.size??1)*growth;
        const opacity=selected||match?1:Math.max(0,Math.min(1,frame.opacity*(node.state==='dimmed'&&!frame.relationEndpoint ? .48 : 1)));
        data.offset.setXYZ(used,...frame.position);
        data.scale.setX(used,radius/Math.max(.5,view.pxPerWorld)*(.9+.2*(frame.weight??1))*(.55+.45*opacity));
        data.fill.setXYZ(used,...fill);data.stroke.setXYZ(used,...stroke);data.opacity.setX(used,opacity);
        data.shape.setX(used,style.shape==='square'?1:style.shape==='diamond'?2:style.shape==='triangle'?3:0);
        data.strokeOn.setX(used,style.stroke||selected?1:0);data.radius.setX(used,radius);used++;
      }
      data.geometry.instanceCount=used;count.current=used;
      for(const key of ['offset','scale','fill','stroke','opacity','shape','strokeOn','radius'] as const)data[key].needsUpdate=true;
    },
    counts:()=>count.current,
  }),[adapter,styles,base,material]);
  return <mesh ref={mesh} geometry={buffers.current.geometry} material={material} frustumCulled={false} renderOrder={1}/>;
});
