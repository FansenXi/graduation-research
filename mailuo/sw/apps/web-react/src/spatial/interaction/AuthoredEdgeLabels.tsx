import {useEffect,useRef} from 'react';
import {Vector3,type Camera} from 'three';
import type {AuthoredEdgeFieldHandle} from '../scene/AuthoredEdgeField.js';
import {nextAuthoredLabelOffset} from '../../authored-edge-geometry.js';
import {labelOverlaps} from './label-collision.js';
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
  screenPositions:{current:ScreenPositionTable};
  runtime:SpatialRuntime;
}

/** A pointer-transparent label layer, positioned from the field's current visible branch geometry. */
export function AuthoredEdgeLabels({fieldRef,camera,selectedNodeRenderIds,semanticZoom,screenPositions,runtime}:AuthoredEdgeLabelsProps){
  const container=useRef<HTMLDivElement|null>(null);
  const selectedRef=useRef(selectedNodeRenderIds);
  selectedRef.current=selectedNodeRenderIds;
  const zoomRef=useRef(semanticZoom??1);
  zoomRef.current=semanticZoom??1;
  useEffect(()=>{
    const root=container.current;
    if(!root)return;
    const elements=new Map<string,HTMLSpanElement>(),measurements=new Map<string,{text:string;width:number;height:number}>(),projected=new Vector3();
    let raf=0,disposed=false;
    const frame=()=>{
      if(disposed)return;
      const width=root.clientWidth,height=root.clientHeight,keep=new Set<string>(),labelCounts=new Map<string,number>();
      const detail=(zoomRef.current??1)>=0.95;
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
      const obstacles=[...screenPositions.current.values()].filter(position=>position.visible)
        .map(position=>({x:position.x,y:position.y,width:position.width,height:position.height}));
      for(const node of runtime.projection?.nodes??[]){
        if(node.kind!=='record')continue;const frame=runtime.frames.get(node.renderId);
        if(!frame?.visible||frame.opacity<=0)continue;
        projected.fromArray(frame.position).project(camera);if(projected.z< -1||projected.z>1)continue;
        const x=(projected.x*.5+.5)*width,y=(-projected.y*.5+.5)*height,r=visualTokens.size.nodeSelectedPx;
        obstacles.push({x:x-r,y:y-r,width:2*r,height:2*r});
      }
      const rootRect=root.getBoundingClientRect();
      for(const ui of root.parentElement?.querySelectorAll<HTMLElement>('[data-spatial-ui]')??[]){
        const rect=ui.getBoundingClientRect();obstacles.push({x:rect.left-rootRect.left,y:rect.top-rootRect.top,width:rect.width,height:rect.height});
      }
      const lines=(fieldRef.current?.pickGeometry()??[]).map(line=>({renderId:line.renderId,relationId:line.relationId,displayId:line.displayId,from:line.from,to:line.to}));
      const placed=placeEdgeLabels(pending.filter(item=>!item.label.relationSelected&&item.width>0&&item.height>0).map(item=>({renderId:item.label.renderId,
        relationId:lines.find(line=>line.renderId===item.label.renderId)?.relationId??'',displayId:item.label.displayId,
        scope:item.label.captionScope,preferred:item.label.layoutPlacement,width:item.width,height:item.height})),lines,obstacles,width,height);
      const selectedLabels=[...screenPositions.current.values()].filter(item=>item.visible&&selected?.has(item.renderId));
      const fallbackBoxes:{x:number;centerY:number;width:number;height:number}[]=[];
      for(const {label,element,x,y} of pending){
        const placement=placed.get(label.renderId);
        // Selected curves are anchored by AuthoredEdgeField at the layout curve parameter t.
        // Their DOM box may be offset for readability, but that offset must never rewrite the
        // WebGL field's world anchor, so they do not enter the straight-line placement pass.
        const fieldPlacement=label.relationSelected&&label.layoutPlacement?'layout-preferred':undefined;
        element.dataset.layoutPlacement=label.layoutPlacement?JSON.stringify(label.layoutPlacement):'fallback';
        element.dataset.placementSource=placement
          ?placement.source==='layout'?'layout-preferred':'runtime-fallback'
          :fieldPlacement??'unresolved';
        if(placement){element.dataset.placement='clear';element.style.transform=`translate3d(${placement.rect.x.toFixed(1)}px,${placement.rect.y.toFixed(1)}px,0)`;}
        else{element.dataset.placement='fallback';const offset=nextAuthoredLabelOffset(labelCounts,x,y);
          const width=measurements.get(label.renderId)?.width??0,height=measurements.get(label.renderId)?.height??0;
          let top=y-7-offset;
          // Even a short segment with no layout slot must keep its caption off
          // the selected record title and metadata. Preserve the world anchor.
          for(let attempts=0;attempts<=fallbackBoxes.length+selectedLabels.length*3;attempts+=1){
            const centerY=top-height/2;
            const collides=fallbackBoxes.some(box=>Math.abs(x-box.x)<(width+box.width)/2+2&&Math.abs(centerY-box.centerY)<(height+box.height)/2+2);
            if(!collides&&!selectedLabels.some(box=>labelOverlaps({x:x-width/2,y:top-height,width,height},box,2)))break;
            top-=height+2;
          }
          fallbackBoxes.push({x,centerY:top-height/2,width,height});
          element.style.transform=`translate3d(${x.toFixed(1)}px,${top.toFixed(1)}px,0) translate(-50%,-100%)`;}
      }
      for(const [id,element] of elements)if(!keep.has(id)){element.remove();elements.delete(id);measurements.delete(id);}
      raf=requestAnimationFrame(frame);
    };
    raf=requestAnimationFrame(frame);
    return ()=>{disposed=true;cancelAnimationFrame(raf);for(const element of elements.values())element.remove();};
  },[fieldRef,camera,screenPositions,runtime]);
  return <div ref={container} aria-hidden="true" data-authored-edge-labels="1"
    style={{position:'absolute',inset:0,overflow:'hidden',pointerEvents:'none'}}/>;
}
