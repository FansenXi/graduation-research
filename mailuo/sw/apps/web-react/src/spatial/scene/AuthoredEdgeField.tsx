import {relationOpacity} from './relation-opacity.js';
import {forwardRef,useEffect,useImperativeHandle,useMemo,useRef} from 'react';
import {useThree} from '@react-three/fiber';
import * as THREE from 'three';
import {LineMaterial} from 'three/addons/lines/LineMaterial.js';
import {EmptyField} from './empty-field.js';
import {clearUploadedRanges,sameFloat32,updateRange} from './attribute-updates.js';
import {LineSegments2} from 'three/addons/lines/LineSegments2.js';
import {LineSegmentsGeometry} from 'three/addons/lines/LineSegmentsGeometry.js';
import type {SpatialEdge,Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {RuntimeNodeFrame} from '../runtime.js';
import type {RelationLineHit} from '../../network-display.js';
import {visibleAuthoredBranches} from '../authored-edge-visibility.js';
import {AUTHORED_COINCIDENT_OFFSET_PX,AUTHORED_DASH_GAP,AUTHORED_DASH_ON,authoredCoincidentBranchGroups,authoredCurveControl,authoredCurvePoint,authoredEndpointPairKey,pickAuthoredEdgeGeometry,type AuthoredEdgePickGeometry,type AuthoredLinePattern} from '../../authored-edge-geometry.js';
import {authoredEdgeLabelT} from '../../authored-edge-selection.js';
export type {AuthoredEdgePickGeometry,AuthoredLinePattern} from '../../authored-edge-geometry.js';

/** Endpoints refer to the projected branch, not inferred historical direction. */
export type AuthoredArrow='none'|'to-source'|'to-target'|'both';
export interface ResolvedAuthoredEdgeStyle {
  /** Resolved sRGB #RRGGBB, independent of opacity. */
  color:string;
  /** Screen-space CSS pixels, independent of camera zoom and device pixel ratio. */
  widthPx:number;
  opacity:number;
  pattern:AuthoredLinePattern;
  arrow:AuthoredArrow;
  roleLabel?:string;
  /** A persistent authored semantic title, independent of transient role captions. */
  semanticTitle?:string;
  /** A relation name may use either branch of its own binary display. */
  captionScope?:'relation'|'branch';
  /** Role shown transiently when the relation is selected. */
  selectionRoleLabel?:string;
}
export interface AuthoredEdgeLabel {
  renderId:string;
  text:string;
  position:Vec3;
  opacity:number;
  /** Author opacity before focus and layer attenuation. */
  authoredOpacity:number;
  /** Endpoints let the host keep the selected node's branch labels while dropping the rest at far zoom. */
  endpointRenderIds:readonly string[];
  relationSelected:boolean;
  /** A local role preview does not select or highlight the underlying relation. */
  focusRole?:boolean;
  persistent?:boolean;
  layerId?:string;
  displayId?:string;
  captionScope:'relation'|'branch';
  /** Present only when the layout produced this caption position. */
  layoutPlacement?:{t:number;side:'above'|'below'};
}
export interface AuthoredEdgeFieldHandle {
  /** Include fading edges here when desired; visibleRenderIds controls interaction independently. */
  update(edges:readonly SpatialEdge[],frames:ReadonlyMap<string,RuntimeNodeFrame>,selectedRenderIds?:ReadonlySet<string>,selectedRenderId?:string|null,recordRenderIds?:ReadonlySet<string>,roleHub?:string,competing?:ReadonlyMap<string,ReadonlySet<string>>,attention?:{layerId:string;layerWeight:number;activeHubs:ReadonlySet<string>;crossLayerHubs?:ReadonlySet<string>}):void;
  /** CSS-pixel geometry with a minimum 9px tolerance; scene-depth occlusion is owned by the host. */
  pick(point:{x:number;y:number},accept:(relationId:string)=>boolean):RelationLineHit[];
  pickGeometry():readonly AuthoredEdgePickGeometry[];
  labels():readonly AuthoredEdgeLabel[];
  counts():number;
  /** IDs with missing or invalid style values; those branches are not drawn or picked. */
  stats():{branches:number;segments:number;missingStyles:string[]};
}
export interface AuthoredEdgeFieldProps {
  styles:ReadonlyMap<string,ResolvedAuthoredEdgeStyle>;
  /** The latest projection's IDs; fading or hidden edges must not remain interactive. */
  visibleRenderIds:ReadonlySet<string>;
}

type Point={x:number;y:number};
type Segment={from:Point;to:Point};
type Buffers={capacity:number;positions:Float32Array;colors:Float32Array;widths:Float32Array;
  opacities:Float32Array;patterns:Float32Array;kinds:Float32Array};
const validStyle=(style:ResolvedAuthoredEdgeStyle|undefined):style is ResolvedAuthoredEdgeStyle=>!!style&&
  /^#[\da-f]{6}$/i.test(style.color)&&Number.isFinite(style.widthPx)&&style.widthPx>0&&
  Number.isFinite(style.opacity)&&style.opacity>=0&&style.opacity<=1&&
  (style.pattern==='solid'||style.pattern==='dashed'||style.pattern==='dotted')&&
  (style.arrow==='none'||style.arrow==='to-source'||style.arrow==='to-target'||style.arrow==='both');

function replaceOnce(source:string,needle:string,replacement:string):string{
  const index=source.indexOf(needle);
  if(index<0||source.indexOf(needle,index+needle.length)>=0)throw Error(`unsupported Three.js line shader: ${needle}`);
  return source.slice(0,index)+replacement+source.slice(index+needle.length);
}

/** Use Three's screen-space line quads, with per-instance width, colour, opacity and pattern. */
function makeMaterial():LineMaterial{
  const material=new LineMaterial({color:0xffffff,linewidth:1,vertexColors:true,transparent:true,depthTest:true,depthWrite:false});
  material.worldUnits=false;
  material.toneMapped=false;
  material.uniforms.uPixelRatio={value:1};
  material.uniforms.uViewportOrigin={value:new THREE.Vector2()};
  material.vertexShader=replaceOnce(material.vertexShader,'attribute vec3 instanceEnd;',`attribute vec3 instanceEnd;
    attribute float instanceWidthPx;
    attribute float instanceOpacity;
    attribute float instancePattern;
    attribute float instanceKind;
    varying float vAuthoredWidth;
    varying float vAuthoredOpacity;
    varying float vAuthoredPattern;
    varying float vAuthoredKind;
    varying vec2 vAuthoredStart;
    varying vec2 vAuthoredEnd;`);
  material.vertexShader=replaceOnce(material.vertexShader,'vec3 ndcEnd = clipEnd.xyz / clipEnd.w;',`vec3 ndcEnd = clipEnd.xyz / clipEnd.w;
    vAuthoredStart = (ndcStart.xy * 0.5 + 0.5) * resolution;
    vAuthoredEnd = (ndcEnd.xy * 0.5 + 0.5) * resolution;
    vAuthoredWidth = instanceWidthPx;
    vAuthoredOpacity = instanceOpacity;
    vAuthoredPattern = instancePattern;
    vAuthoredKind = instanceKind;`);
  material.vertexShader=replaceOnce(material.vertexShader,'offset *= linewidth;','offset *= instanceWidthPx;');
  material.fragmentShader=replaceOnce(material.fragmentShader,'uniform vec3 diffuse;',`uniform vec3 diffuse;
    uniform float uPixelRatio;
    uniform vec2 uViewportOrigin;
    varying float vAuthoredWidth;
    varying float vAuthoredOpacity;
    varying float vAuthoredPattern;
    varying float vAuthoredKind;
    varying vec2 vAuthoredStart;
    varying vec2 vAuthoredEnd;`);
  material.fragmentShader=replaceOnce(material.fragmentShader,'gl_FragColor = vec4( diffuseColor.rgb, alpha );',`
    alpha *= vAuthoredOpacity;
    if (vAuthoredKind < 0.5 && vAuthoredPattern > 0.5) {
      vec2 axis = vAuthoredEnd - vAuthoredStart;
      float axisLength = length(axis);
      if (axisLength < 0.001) discard;
      vec2 direction = axis / axisLength;
      vec2 point = gl_FragCoord.xy / max(uPixelRatio, 0.001) - uViewportOrigin - vAuthoredStart;
      float along = dot(point, direction);
      if (vAuthoredPattern < 1.5) {
        if (mod(along, ${AUTHORED_DASH_ON+AUTHORED_DASH_GAP}.0) > ${AUTHORED_DASH_ON}.0) discard;
      } else {
        float period = max(6.0, vAuthoredWidth * 2.5);
        float phase = mod(along + period * 0.5, period) - period * 0.5;
        float across = abs(point.x * direction.y - point.y * direction.x);
        float radius = max(0.5, vAuthoredWidth * 0.5);
        alpha *= 1.0 - smoothstep(max(0.0, radius - 0.55), radius + 0.55, length(vec2(phase, across)));
      }
    }
    if (alpha <= 0.001) discard;
    gl_FragColor = vec4( diffuseColor.rgb, alpha );`);
  return material;
}

function allocate(capacity:number):Buffers{
  return {capacity,positions:new Float32Array(capacity*6),colors:new Float32Array(capacity*6),
    widths:new Float32Array(capacity),opacities:new Float32Array(capacity),patterns:new Float32Array(capacity),kinds:new Float32Array(capacity)};
}
function makeGeometry(data:Buffers):LineSegmentsGeometry{
  const geometry=new LineSegmentsGeometry();
  geometry.setPositions(data.positions);geometry.setColors(data.colors);
  for(const [name,array] of Object.entries({instanceWidthPx:data.widths,instanceOpacity:data.opacities,instancePattern:data.patterns,instanceKind:data.kinds}))
    geometry.setAttribute(name,clearUploadedRanges(new THREE.InstancedBufferAttribute(array,1).setUsage(THREE.DynamicDrawUsage)));
  clearUploadedRanges((geometry.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute).data.setUsage(THREE.DynamicDrawUsage));
  clearUploadedRanges((geometry.getAttribute('instanceColorStart') as THREE.InterleavedBufferAttribute).data.setUsage(THREE.DynamicDrawUsage));
  geometry.instanceCount=0;
  return geometry;
}

/** Clip the centerline against near and far planes before converting it to screen coordinates. */
function screenSegment(a:Vec3,b:Vec3,matrix:THREE.Matrix4,projection:THREE.Matrix4,width:number,height:number):{from:Point;to:Point;clipped:boolean;patternOffsetPx:number}|null{
  const m=matrix.elements;
  let sx=m[0]!*a[0]+m[4]!*a[1]+m[8]!*a[2]+m[12]!,sy=m[1]!*a[0]+m[5]!*a[1]+m[9]!*a[2]+m[13]!,
    sz=m[2]!*a[0]+m[6]!*a[1]+m[10]!*a[2]+m[14]!,sw=m[3]!*a[0]+m[7]!*a[1]+m[11]!*a[2]+m[15]!;
  let ex=m[0]!*b[0]+m[4]!*b[1]+m[8]!*b[2]+m[12]!,ey=m[1]!*b[0]+m[5]!*b[1]+m[9]!*b[2]+m[13]!,
    ez=m[2]!*b[0]+m[6]!*b[1]+m[10]!*b[2]+m[14]!,ew=m[3]!*b[0]+m[7]!*b[1]+m[11]!*b[2]+m[15]!;
  // LineMaterial trims an endpoint behind the camera to a conservative near estimate before its
  // screen-space line calculations. Retain that start for the dash/dot phase used in hit testing.
  let rawX=sx,rawY=sy,rawW=sw;
  if(sw<=0&&ew>0&&projection.elements[11]===-1){
    const p=projection.elements,a=p[10]!,b=p[14]!;
    const nearEstimate=a>0?-b/(a+1):-.5*b/a,trimW=-nearEstimate,t=(trimW-ew)/(sw-ew);
    rawX=ex+(sx-ex)*t;rawY=ey+(sy-ey)*t;rawW=ew+(sw-ew)*t;
  }
  let clipped=false;
  for(const sign of [-1,1]){
    const left=sw+sign*sz,right=ew+sign*ez;
    if(left<0&&right<0)return null;
    if(left<0||right<0){
      clipped=true;
      const t=left/(left-right),x=sx+(ex-sx)*t,y=sy+(ey-sy)*t,z=sz+(ez-sz)*t,w=sw+(ew-sw)*t;
      if(left<0){sx=x;sy=y;sz=z;sw=w;}else{ex=x;ey=y;ez=z;ew=w;}
    }
  }
  if(sw<=0||ew<=0)return null;
  const from={x:(sx/sw*.5+.5)*width,y:(-sy/sw*.5+.5)*height},to={x:(ex/ew*.5+.5)*width,y:(-ey/ew*.5+.5)*height};
  const dx=to.x-from.x,dy=to.y-from.y,length=Math.hypot(dx,dy);
  const raw=rawW>0?{x:(rawX/rawW*.5+.5)*width,y:(-rawY/rawW*.5+.5)*height}:from;
  const patternOffsetPx=length>0?((from.x-raw.x)*dx+(from.y-raw.y)*dy)/length:0;
  return {from,to,clipped,patternOffsetPx};
}

function arrowSegments(from:Vec3,to:Vec3,screen:{from:Point;to:Point},towards:'source'|'target',camera:THREE.Camera,width:number,height:number):{world:[Vec3,Vec3][];screen:Segment[]}{
  const dx=screen.to.x-screen.from.x,dy=screen.to.y-screen.from.y,length=Math.hypot(dx,dy);
  if(length<28)return {world:[],screen:[]};
  const unit={x:dx/length,y:dy/length},target=towards==='target';
  const t=target?1-10/length:10/length;
  const tip={x:screen.from.x+dx*t,y:screen.from.y+dy*t};
  const facing=target?unit:{x:-unit.x,y:-unit.y},normal={x:-facing.y,y:facing.x};
  const tails=[-1,1].map(sign=>({x:tip.x-facing.x*8+normal.x*sign*4,y:tip.y-facing.y*8+normal.y*sign*4}));
  const zFrom=new THREE.Vector3().fromArray(from).project(camera).z,zTo=new THREE.Vector3().fromArray(to).project(camera).z;
  const z=zFrom+(zTo-zFrom)*t;
  const unproject=(point:Point):Vec3=>{
    const result=new THREE.Vector3(point.x/width*2-1,1-point.y/height*2,z).unproject(camera);
    return [result.x,result.y,result.z];
  };
  const worldPoint=unproject(tip);
  return {world:tails.map(tail=>[unproject(tail),worldPoint]),screen:tails.map(tail=>({from:tail,to:tip}))};
}

/** Author styles are resolved outside this component; no view or shared relation is mutated here. */
export const AuthoredEdgeField=forwardRef<AuthoredEdgeFieldHandle,AuthoredEdgeFieldProps>(function AuthoredEdgeField(props,ref){
  const {size,gl,camera}=useThree();
  const styles=useRef(props.styles),visible=useRef(props.visibleRenderIds);
  styles.current=props.styles;visible.current=props.visibleRenderIds;
  const state=useMemo(()=>{
    const data=allocate(64),geometry=makeGeometry(data),material=makeMaterial(),line=new LineSegments2(geometry,material);
    const empty=new EmptyField();
    line.frustumCulled=false;line.renderOrder=1;
    line.onAfterRender=()=>empty.afterRender(line);
    return {data,geometry,material,line,empty,branches:0,segments:0,missingStyles:[] as string[],
      picking:[] as AuthoredEdgePickGeometry[],labels:[] as AuthoredEdgeLabel[],colors:new Map<string,THREE.Color>()};
  },[]);
  useEffect(()=>()=>{state.geometry.dispose();state.material.dispose();},[state]);
  useImperativeHandle(ref,()=>({
    update(edges,frames,selectedRenderIds,selectedRenderId,recordRenderIds,roleHub,competing,attention){
      const maxSegments=Math.max(1,edges.length*24+16);
      if(maxSegments>state.data.capacity){
        const old=state.geometry;
        state.data=allocate(Math.max(maxSegments,state.data.capacity*2));
        state.geometry=makeGeometry(state.data);state.line.geometry=state.geometry;old.dispose();
      }
      const width=Math.max(1,size.width),height=Math.max(1,size.height),data=state.data;
      const viewProjection=new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      const viewport=gl.getViewport(new THREE.Vector4());
      state.material.uniforms.uPixelRatio!.value=gl.getPixelRatio();
      (state.material.uniforms.uViewportOrigin!.value as THREE.Vector2).set(viewport.x,viewport.y);
      state.picking=[];state.labels=[];state.missingStyles=[];let count=0,branches=0;
      let posFirst=Infinity,posLast=-1,colorFirst=Infinity,colorLast=-1,widthFirst=Infinity,widthLast=-1;
      let opacityFirst=Infinity,opacityLast=-1,patternFirst=Infinity,patternLast=-1,kindFirst=Infinity,kindLast=-1;
      const selectedOrder=[...(selectedRenderIds??[])].sort();
      const coincidentGroups=authoredCoincidentBranchGroups(selectedOrder,edges);
      const coincident=new Map<string,{key:string;index:number;count:number}>();
      for(const [key,ids] of coincidentGroups){
        if(ids.length<2)continue;
        ids.forEach((renderId,index)=>coincident.set(renderId,{key,index,count:ids.length}));
      }
      /** Line ends sit 5px outside a record's nominal 7–9px radius; hub ends are not drawn at all. */
      const AUTHORED_ENDPOINT_INSET_PX=13;
      const write=(a:Vec3,b:Vec3,style:ResolvedAuthoredEdgeStyle,opacity:number,kind:number)=>{
        const color=state.colors.get(style.color)??new THREE.Color(style.color);
        if(state.colors.size>256)state.colors.clear();
        state.colors.set(style.color,color);
        const offset=count*6;
        if(!sameFloat32(data.positions[offset]!,a[0])||!sameFloat32(data.positions[offset+1]!,a[1])||!sameFloat32(data.positions[offset+2]!,a[2])||
          !sameFloat32(data.positions[offset+3]!,b[0])||!sameFloat32(data.positions[offset+4]!,b[1])||!sameFloat32(data.positions[offset+5]!,b[2])){
          data.positions[offset]=a[0];data.positions[offset+1]=a[1];data.positions[offset+2]=a[2];
          data.positions[offset+3]=b[0];data.positions[offset+4]=b[1];data.positions[offset+5]=b[2];
          if(posLast<0)posFirst=count;posLast=count;
        }
        if(!sameFloat32(data.colors[offset]!,color.r)||!sameFloat32(data.colors[offset+1]!,color.g)||!sameFloat32(data.colors[offset+2]!,color.b)||
          !sameFloat32(data.colors[offset+3]!,color.r)||!sameFloat32(data.colors[offset+4]!,color.g)||!sameFloat32(data.colors[offset+5]!,color.b)){
          data.colors[offset]=data.colors[offset+3]=color.r;data.colors[offset+1]=data.colors[offset+4]=color.g;
          data.colors[offset+2]=data.colors[offset+5]=color.b;
          if(colorLast<0)colorFirst=count;colorLast=count;
        }
        if(!sameFloat32(data.widths[count]!,style.widthPx)){data.widths[count]=style.widthPx;if(widthLast<0)widthFirst=count;widthLast=count;}
        if(!sameFloat32(data.opacities[count]!,opacity)){data.opacities[count]=opacity;if(opacityLast<0)opacityFirst=count;opacityLast=count;}
        const pattern=style.pattern==='solid'?0:style.pattern==='dashed'?1:2;
        if(!sameFloat32(data.patterns[count]!,pattern)){data.patterns[count]=pattern;if(patternLast<0)patternFirst=count;patternLast=count;}
        if(!sameFloat32(data.kinds[count]!,kind)){data.kinds[count]=kind;if(kindLast<0)kindFirst=count;kindLast=count;}
        count++;
      };
      const visiblePartialIds=new Set(visibleAuthoredBranches(edges.filter(edge=>visible.current.has(edge.renderId))).map(edge=>edge.renderId));
      for(const edge of edges){
        if('partial' in edge&&edge.partial&&!visiblePartialIds.has(edge.renderId))continue;
        const style=styles.current.get(edge.renderId);
        if(!validStyle(style)){state.missingStyles.push(edge.renderId);continue;}
        const a=frames.get(edge.endpointRenderIds[0]!),b=frames.get(edge.endpointRenderIds[1]!);
        if(!a||!b)continue;
        const baseOpacity=style.opacity*Math.max(0,Math.min(1,a.opacity,b.opacity));
        const incident=!!attention?.activeHubs.has(edge.endpointRenderIds[0]!);
        const inFocusLayer=!!attention&&a.visible&&b.visible&&'layerId' in edge&&edge.layerId===attention.layerId&&
          (!attention.crossLayerHubs||incident||!attention.crossLayerHubs.has(edge.endpointRenderIds[0]!));
        const readableWeight=inFocusLayer?Math.min(a.weight,b.weight,attention!.layerWeight):0;
        const opacity=relationOpacity(baseOpacity,style.opacity,readableWeight,incident,false);
        if(opacity<=0)continue;
        if(Math.hypot(a.position[0]-b.position[0],a.position[1]-b.position[1],a.position[2]-b.position[2])<1e-8)continue;
        const layoutPlacement=edge.edgeLabelPlacement;
        // One caption parameter per branch: selected curves and straight labels cannot disagree.
        const labelT=authoredEdgeLabelT(edge);
        // Selection must never invent a second path: only branches that share the very same display
        // pair get a soft symmetric curve, every other branch is highlighted along its own line.
        const relationSelected=!!selectedRenderIds?.has(edge.renderId);
        const branchSelected=edge.renderId===selectedRenderId;
        const screen=screenSegment(a.position,b.position,viewProjection,camera.projectionMatrix,width,height);
        const group=coincident.get(edge.renderId);
        let startWorld:Vec3=a.position,endWorld:Vec3=b.position;
        let trimmedScreen=screen?{from:screen.from,to:screen.to}:null;
        if(screen&&!screen.clipped){
          const sx=screen.to.x-screen.from.x,sy=screen.to.y-screen.from.y,screenLength=Math.hypot(sx,sy);
          const wx=b.position[0]-a.position[0],wy=b.position[1]-a.position[1],wz=b.position[2]-a.position[2];
          const worldLength=Math.hypot(wx,wy,wz);
          if(screenLength>1&&worldLength>1e-6){
            const perPixel=worldLength/screenLength;
            const insetA=recordRenderIds?.has(edge.endpointRenderIds[0]!)?Math.min(AUTHORED_ENDPOINT_INSET_PX,screenLength*.35):0;
            const insetB=recordRenderIds?.has(edge.endpointRenderIds[1]!)?Math.min(AUTHORED_ENDPOINT_INSET_PX,screenLength*.35):0;
            const ux=wx/worldLength,uy=wy/worldLength,uz=wz/worldLength;
            startWorld=[a.position[0]+ux*insetA*perPixel,a.position[1]+uy*insetA*perPixel,a.position[2]+uz*insetA*perPixel];
            endWorld=[b.position[0]-ux*insetB*perPixel,b.position[1]-uy*insetB*perPixel,b.position[2]-uz*insetB*perPixel];
            const uxScreen=sx/screenLength,uyScreen=sy/screenLength;
            trimmedScreen={from:{x:screen.from.x+uxScreen*insetA,y:screen.from.y+uyScreen*insetA},
              to:{x:screen.to.x-uxScreen*insetB,y:screen.to.y-uyScreen*insetB}};
          }
        }
        // Coincident branches are replaced by their curve; a straight baseline underneath would
        // read as a duplicate relation.
        if(!group)write(startWorld,endWorld,style,opacity,0);
        branches++;
        const arrows:Segment[]=[];
        if(screen){
          let selectedLabelPosition:Vec3|undefined,curveDrawn=false;
          if(group&&relationSelected&&!screen.clipped){
            const ids=group.key.split('\u0000'),first=frames.get(ids[0]!),second=frames.get(ids[1]!);
            if(first&&second){
              const cdx=second.position[0]-first.position[0],cdy=second.position[1]-first.position[1],clen=Math.hypot(cdx,cdy);
              if(clen>1e-6){
                let nx=-cdy/clen,ny=cdx/clen;
                if(edge.endpointRenderIds[0]!==ids[0]){nx=-nx;ny=-ny;}
                const wx=b.position[0]-a.position[0],wy=b.position[1]-a.position[1],wz=b.position[2]-a.position[2];
                const worldLength=Math.hypot(wx,wy,wz);
                const screenLength=Math.hypot(screen.to.x-screen.from.x,screen.to.y-screen.from.y);
                const perPixel=screenLength>1?worldLength/screenLength:0;
                const offsetPx=(group.index-(group.count-1)/2)*AUTHORED_COINCIDENT_OFFSET_PX;
                const control=authoredCurveControl({x:a.position[0],y:a.position[1]},{x:b.position[0],y:b.position[1]},
                  {x:nx,y:ny},offsetPx*perPixel);
                const guide={...style,color:branchSelected?'#dbe4f2':'#8fa4c4',widthPx:branchSelected?2.6:2.2,pattern:'solid' as const};
                const startPoint={x:startWorld[0],y:startWorld[1]},endPoint={x:endWorld[0],y:endWorld[1]};
                let previous=startWorld;
                const SEGMENTS=16;
                for(let step=1;step<=SEGMENTS;step++){
                  const t=step/SEGMENTS,p=authoredCurvePoint(startPoint,control,endPoint,t);
                  const point:Vec3=[p.x,p.y,a.position[2]+(b.position[2]-a.position[2])*t];
                  write(previous,point,guide,opacity*.92,0);previous=point;
                }
                const labelPoint=authoredCurvePoint(startPoint,control,endPoint,labelT);
                selectedLabelPosition=[labelPoint.x,labelPoint.y,a.position[2]+(b.position[2]-a.position[2])*labelT];
                curveDrawn=true;
              }
            }
          }else if(relationSelected){
            write(startWorld,endWorld,{...style,color:branchSelected?'#e7edf7':'#a9b8cf',widthPx:style.widthPx+3},opacity*.7,0);
          }
          if(group&&!curveDrawn)write(startWorld,endWorld,style,opacity,0);
          for(const end of ['source','target'] as const){
            if(screen.clipped)continue;
            if(style.arrow!=='both'&&style.arrow!==`to-${end}`)continue;
            const arrow=arrowSegments(startWorld,endWorld,trimmedScreen??screen,end,camera,width,height);
            for(const [from,to] of arrow.world)write(from,to,style,opacity,1);
            arrows.push(...arrow.screen);
          }
          // Defocused branches can still be drawn during an optical handoff.
          if(!a.visible||!b.visible)continue;
          state.picking.push({renderId:edge.renderId,relationId:edge.relationId,...('displayId' in edge&&typeof edge.displayId==='string'?{displayId:edge.displayId}:{}),from:screen.from,to:screen.to,widthPx:style.widthPx,pattern:style.pattern,patternOffsetPx:screen.patternOffsetPx,opacity,arrows});
          const focusRole=roleHub===edge.endpointRenderIds[0]&&(!selectedRenderIds?.size||relationSelected);
          const showRoles=relationSelected||focusRole;
          // Multiple 'recipient' captions at a shared person cannot identify
          // which letter they refer to. Present one complete set at a time.
          if(!style.semanticTitle&&!showRoles&&competing?.has(edge.endpointRenderIds[0]))continue;
          const label=style.semanticTitle??(showRoles?(style.selectionRoleLabel??style.roleLabel):style.roleLabel);
          if(label){
            const position:Vec3=selectedLabelPosition??[a.position[0]+(b.position[0]-a.position[0])*labelT,a.position[1]+(b.position[1]-a.position[1])*labelT,a.position[2]+(b.position[2]-a.position[2])*labelT];
            state.labels.push({renderId:edge.renderId,text:label,opacity:style.semanticTitle?relationOpacity(baseOpacity,style.opacity,readableWeight,incident,true):opacity,authoredOpacity:style.opacity,
              position,endpointRenderIds:edge.endpointRenderIds,relationSelected,focusRole,persistent:!!style.semanticTitle,
              ...('displayId' in edge&&typeof edge.displayId==='string'?{displayId:edge.displayId}:{}),
              ...('layerId' in edge&&typeof edge.layerId==='string'?{layerId:edge.layerId}:{}),
              captionScope:style.semanticTitle?'relation':showRoles?'branch':style.captionScope??'branch',
              ...(layoutPlacement?{layoutPlacement:{t:labelT,side:layoutPlacement.side}}:{})});
          }
        }
      }
      state.branches=branches;state.segments=count;state.geometry.instanceCount=count;
      state.empty.update(state.line,count);
      if(count){
        updateRange((state.geometry.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute).data,posFirst,posLast);
        updateRange((state.geometry.getAttribute('instanceColorStart') as THREE.InterleavedBufferAttribute).data,colorFirst,colorLast);
        updateRange(state.geometry.getAttribute('instanceWidthPx') as THREE.InstancedBufferAttribute,widthFirst,widthLast);
        updateRange(state.geometry.getAttribute('instanceOpacity') as THREE.InstancedBufferAttribute,opacityFirst,opacityLast);
        updateRange(state.geometry.getAttribute('instancePattern') as THREE.InstancedBufferAttribute,patternFirst,patternLast);
        updateRange(state.geometry.getAttribute('instanceKind') as THREE.InstancedBufferAttribute,kindFirst,kindLast);
      }
    },
    pick(point,accept){
      return pickAuthoredEdgeGeometry(point,state.picking,visible.current,accept);
    },
    pickGeometry:()=>state.picking.filter(line=>visible.current.has(line.renderId)),
    labels:()=>state.labels.filter(label=>visible.current.has(label.renderId)),
    counts:()=>state.branches,
    stats:()=>({branches:state.branches,segments:state.segments,missingStyles:[...state.missingStyles]}),
  }),[camera,gl,size.width,size.height,state]);
  return <primitive object={state.line}/>;
});
