import {forwardRef,useCallback,useEffect,useImperativeHandle,useMemo,useRef,useState} from 'react';
import * as THREE from 'three';
import type {SpatialNode} from '../../../../../packages/spatial-engine/src/index.js';
import type {SpatialAdapterResult} from '../contracts.js';
import type {RuntimeNodeFrame} from '../runtime.js';
import type {AuthoredCanvasNodeStyle} from '../../authored-node-styles.js';
import {resolveNodeToneColor} from '../../presentation.js';
import {color,markerDistance,shapeCode} from './marker-style.js';
import {visualTokens} from '../visual-tokens.js';
import {EmptyField} from './empty-field.js';
import {clearUploadedRanges,sameFloat32,updateRange} from './attribute-updates.js';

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
  ${markerDistance}
  varying vec2 vPoint; varying vec3 vFill; varying vec3 vStroke;
  varying float vOpacity; varying float vShape; varying float vStrokeOn; varying float vRadius;
  void main(){
    float d=markerDistance(vPoint,vShape);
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
    const result=clearUploadedRanges(new THREE.InstancedBufferAttribute(new Float32Array(capacity*size),size).setUsage(THREE.DynamicDrawUsage));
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
  const empty=useMemo(()=>new EmptyField(),[]);
  const rendered=useCallback(()=>empty.afterRender(mesh.current),[empty]);
  useEffect(()=>()=>{buffers.current.geometry.dispose();material.dispose();base.dispose();},[base,material]);
  useImperativeHandle(ref,()=>({
    update(nodes,frames,view,selectedRenderIds,searchMatches){
      if(nodes.length>buffers.current.capacity){
        const old=buffers.current;buffers.current=allocate(base,Math.max(nodes.length,Math.ceil(old.capacity*1.6)));
        if(mesh.current)mesh.current.geometry=buffers.current.geometry;old.geometry.dispose();
      }
      const data=buffers.current;material.uniforms.uFocusDepth!.value=view.focusDepth;let used=0;
      const offsets=data.offset.array as Float32Array,scales=data.scale.array as Float32Array;
      const fills=data.fill.array as Float32Array,strokes=data.stroke.array as Float32Array,opacities=data.opacity.array as Float32Array;
      const shapes=data.shape.array as Float32Array,strokeFlags=data.strokeOn.array as Float32Array,radii=data.radius.array as Float32Array;
      let offsetFirst=Infinity,offsetLast=-1,scaleFirst=Infinity,scaleLast=-1,fillFirst=Infinity,fillLast=-1,strokeFirst=Infinity,strokeLast=-1;
      let opacityFirst=Infinity,opacityLast=-1,shapeFirst=Infinity,shapeLast=-1,strokeOnFirst=Infinity,strokeOnLast=-1,radiusFirst=Infinity,radiusLast=-1;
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
        const at=used*3,position=frame.position;
        const scale=radius/Math.max(.5,view.pxPerWorld)*(.9+.2*(frame.weight??1))*(.55+.45*opacity);
        const shape=shapeCode(style.shape),strokeOn=style.stroke||selected?1:0;
        if(!sameFloat32(offsets[at]!,position[0])||!sameFloat32(offsets[at+1]!,position[1])||!sameFloat32(offsets[at+2]!,position[2])){
          data.offset.setXYZ(used,position[0],position[1],position[2]);if(offsetLast<0)offsetFirst=used;offsetLast=used;
        }
        if(!sameFloat32(scales[used]!,scale)){data.scale.setX(used,scale);if(scaleLast<0)scaleFirst=used;scaleLast=used;}
        if(!sameFloat32(fills[at]!,fill[0])||!sameFloat32(fills[at+1]!,fill[1])||!sameFloat32(fills[at+2]!,fill[2])){
          data.fill.setXYZ(used,fill[0],fill[1],fill[2]);if(fillLast<0)fillFirst=used;fillLast=used;
        }
        if(!sameFloat32(strokes[at]!,stroke[0])||!sameFloat32(strokes[at+1]!,stroke[1])||!sameFloat32(strokes[at+2]!,stroke[2])){
          data.stroke.setXYZ(used,stroke[0],stroke[1],stroke[2]);if(strokeLast<0)strokeFirst=used;strokeLast=used;
        }
        if(!sameFloat32(opacities[used]!,opacity)){data.opacity.setX(used,opacity);if(opacityLast<0)opacityFirst=used;opacityLast=used;}
        if(!sameFloat32(shapes[used]!,shape)){data.shape.setX(used,shape);if(shapeLast<0)shapeFirst=used;shapeLast=used;}
        if(!sameFloat32(strokeFlags[used]!,strokeOn)){data.strokeOn.setX(used,strokeOn);if(strokeOnLast<0)strokeOnFirst=used;strokeOnLast=used;}
        if(!sameFloat32(radii[used]!,radius)){data.radius.setX(used,radius);if(radiusLast<0)radiusFirst=used;radiusLast=used;}
        used++;
      }
      data.geometry.instanceCount=used;count.current=used;
      empty.update(mesh.current,used);
      if(used){
        updateRange(data.offset,offsetFirst,offsetLast);updateRange(data.scale,scaleFirst,scaleLast);
        updateRange(data.fill,fillFirst,fillLast);updateRange(data.stroke,strokeFirst,strokeLast);
        updateRange(data.opacity,opacityFirst,opacityLast);updateRange(data.shape,shapeFirst,shapeLast);
        updateRange(data.strokeOn,strokeOnFirst,strokeOnLast);updateRange(data.radius,radiusFirst,radiusLast);
      }
    },
    counts:()=>count.current,
  }),[adapter,styles,base,material,empty]);
  return <mesh ref={mesh} geometry={buffers.current.geometry} material={material} onAfterRender={rendered} frustumCulled={false} renderOrder={1}/>;
});
