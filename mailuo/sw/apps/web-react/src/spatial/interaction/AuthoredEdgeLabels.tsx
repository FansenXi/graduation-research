import {useEffect,useRef} from 'react';
import {Vector3,type Camera} from 'three';
import type {AuthoredEdgeFieldHandle} from '../scene/AuthoredEdgeField.js';
import {LabelCollisionIndex,type LabelRect} from './label-collision.js';
import {controlRects,LabelLineIndex,placeNodeTitle} from './label-placement.js';
import {placeEdgeLabels} from './edge-label-placement.js';
import type {ScreenPositionTable} from './LabelLayer.js';
import {authoredRelationLabelFont,visualTokens} from '../visual-tokens.js';
import type {SpatialRuntime} from '../runtime.js';

export interface AuthoredEdgeLabelsProps {
  fieldRef:{current:AuthoredEdgeFieldHandle|null};
  /** The same camera instance used by the WebGL scene. */
  camera:Camera;
  /** Canvas selection, used to keep the current letter's branch role labels visible at far zoom. */
  selectedNodeRenderIds?:ReadonlySet<string>;
  /** Semantic zoom; below the detail threshold only the selected branch keeps role labels. */
  semanticZoom?:number;
  /** Keep unrelated roles in the background when zooming along a spatial reading route. */
  spaceSubject?:string;
  screenPositions:{current:ScreenPositionTable};
  runtime:SpatialRuntime;
}

/** A pointer-transparent label layer, positioned from the field's current visible branch geometry. */
export function AuthoredEdgeLabels({fieldRef,camera,selectedNodeRenderIds,semanticZoom,spaceSubject,screenPositions,runtime}:AuthoredEdgeLabelsProps){
  const container=useRef<HTMLDivElement|null>(null);
  const selectedRef=useRef(selectedNodeRenderIds);
  selectedRef.current=selectedNodeRenderIds;
  const detailRef=useRef(false);
  detailRef.current=!spaceSubject&&(semanticZoom??1)>=.95;
  useEffect(()=>{
    const root=container.current;
    if(!root)return;
    const elements=new Map<string,HTMLSpanElement>(),measurements=new Map<string,{text:string;width:number;height:number}>(),projected=new Vector3();
    let raf=0,disposed=false;
    const frame=()=>{
      if(disposed)return;
      const width=root.clientWidth,height=root.clientHeight,keep=new Set<string>();
      const detail=detailRef.current;
      const selected=selectedRef.current;
      const pending:{label:ReturnType<NonNullable<typeof fieldRef.current>['labels']>[number];element:HTMLSpanElement;x:number;y:number;width:number;height:number}[]=[];
      for(const label of fieldRef.current?.labels()??[]){
        // At far zoom the 43 role labels are the main noise. Keep the selected branch; let the rest
        // return as the camera reaches detail zoom. Focus-layer edges themselves stay drawn.
        if(!detail&&!label.relationSelected&&!label.endpointRenderIds.some(id=>selected?.has(id)))continue;
        projected.fromArray(label.position).project(camera);
        const x=(projected.x*.5+.5)*width,y=(-projected.y*.5+.5)*height;
        if(projected.z< -1||projected.z>1||x<0||x>width||y<0||y>height||label.opacity<=0)continue;
        keep.add(label.renderId);
        let element=elements.get(label.renderId);
        if(!element){
          element=document.createElement('span');element.dataset.authoredEdgeLabel=label.renderId;
          Object.assign(element.style,{position:'absolute',whiteSpace:'nowrap',pointerEvents:'none',color:'#dbe1dc',
            background:'rgba(16,24,32,.88)',padding:'1px 3px',borderRadius:'2px',font:authoredRelationLabelFont});
          root.appendChild(element);elements.set(label.renderId,element);
        }
        if(element.textContent!==label.text)element.textContent=label.text;
        element.style.opacity=String(label.opacity);
        let size=measurements.get(label.renderId);
        if(!size||size.text!==label.text||size.width<=0||size.height<=0){size={text:label.text,width:element.offsetWidth,height:element.offsetHeight};measurements.set(label.renderId,size);}
        pending.push({label,element,x,y,width:size.width,height:size.height});
      }
      for(const [id,element] of elements)if(!keep.has(id)){element.remove();elements.delete(id);measurements.delete(id);}
      if(!pending.length){raf=requestAnimationFrame(frame);return;}
      const obstacles=[...screenPositions.current.values()].filter(position=>position.visible)
        .map(position=>({x:position.x,y:position.y,width:position.width,height:position.height}));
      for(const node of runtime.projection?.nodes??[]){
        if(node.kind!=='record')continue;const frame=runtime.frames.get(node.renderId);
        if(!frame?.visible||frame.opacity<=0)continue;
        projected.fromArray(frame.position).project(camera);if(projected.z< -1||projected.z>1)continue;
        const x=(projected.x*.5+.5)*width,y=(-projected.y*.5+.5)*height;
        const r=Math.max(visualTokens.size.nodeSelectedPx,screenPositions.current.get(node.renderId)?.markerRadius??0);
        obstacles.push({x:x-r,y:y-r,width:2*r,height:2*r});
      }
      obstacles.push(...controlRects(root,true));
      const lines=fieldRef.current?.pickGeometry()??[];
      const lineIds=new Map(lines.map(line=>[line.renderId,line.relationId]));
      const occupied=new LabelCollisionIndex(2),segments=new LabelLineIndex(height);
      for(const box of obstacles)occupied.add(box);
      for(const line of lines)segments.add(line.from,line.to);
      const space={width,height,occupied,bodies:new LabelCollisionIndex(0),lines:segments};
      // A selected curve owns its anchor. Keep that world point unchanged and try
      // nearby boxes first, then reserve the resulting area for the straight pass.
      const placeNear=(item:typeof pending[number])=>placeNodeTitle({
        anchorX:item.x,anchorY:item.y,width:item.width,height:item.height,
        preferred:item.label.layoutPlacement?.side,important:true,active:false,gap:7,
      },space);
      const selectedBoxes=new Map<string,LabelRect>();
      for(const item of pending)if(item.label.relationSelected){
        const rect=placeNear(item);
        if(rect){selectedBoxes.set(item.label.renderId,rect);occupied.add(rect);obstacles.push(rect);}
      }
      const placed=placeEdgeLabels(pending.filter(item=>!item.label.relationSelected&&item.width>0&&item.height>0).map(item=>({renderId:item.label.renderId,
        relationId:lineIds.get(item.label.renderId)??'',displayId:item.label.displayId,
        scope:item.label.captionScope,preferred:item.label.layoutPlacement,width:item.width,height:item.height})),lines,obstacles,width,height);
      for(const choice of placed.values())occupied.add(choice.rect);
      for(const item of pending){
        const {label,element}=item;
        const placement=placed.get(label.renderId);
        const rect=label.relationSelected?selectedBoxes.get(label.renderId):placement?.rect??placeNear(item);
        element.dataset.layoutPlacement=label.layoutPlacement?JSON.stringify(label.layoutPlacement):'fallback';
        // An off-canvas or fully obstructed caption must not obscure another
        // record. Keep the measured element for the next pan or zoom.
        element.style.visibility=rect?'visible':'hidden';
        element.dataset.placementSource=!rect?'unresolved':placement?.source==='layout'||label.relationSelected&&label.layoutPlacement
          ?'layout-preferred':'runtime-fallback';
        element.dataset.placement=placement?'clear':'fallback';
        if(rect){
          if(!placement&&!label.relationSelected)occupied.add(rect);
          element.style.transform=`translate3d(${Math.round(rect.x)}px,${Math.round(rect.y)}px,0)`;
        }
      }
      raf=requestAnimationFrame(frame);
    };
    raf=requestAnimationFrame(frame);
    return ()=>{disposed=true;cancelAnimationFrame(raf);for(const element of elements.values())element.remove();};
  },[fieldRef,camera,screenPositions,runtime]);
  return <div ref={container} aria-hidden="true" data-authored-edge-labels="1"
    style={{position:'absolute',inset:0,overflow:'hidden',pointerEvents:'none'}}/>;
}
