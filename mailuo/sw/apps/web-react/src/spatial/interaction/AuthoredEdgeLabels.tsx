import {useEffect,useRef} from 'react';
import {Vector3,type Camera} from 'three';
import type {AuthoredEdgeFieldHandle} from '../scene/AuthoredEdgeField.js';
import {nextAuthoredLabelOffset} from '../../authored-edge-geometry.js';

export interface AuthoredEdgeLabelsProps {
  fieldRef:{current:AuthoredEdgeFieldHandle|null};
  /** The same camera instance used by the WebGL scene. */
  camera:Camera;
  /** Canvas selection, used to keep the current letter's branch role labels visible at far zoom. */
  selectedNodeRenderIds?:ReadonlySet<string>;
  /** Semantic zoom; below the detail threshold only the selected branch keeps role labels. */
  semanticZoom?:number;
}

/** A pointer-transparent label layer, positioned from the field's current visible branch geometry. */
export function AuthoredEdgeLabels({fieldRef,camera,selectedNodeRenderIds,semanticZoom}:AuthoredEdgeLabelsProps){
  const container=useRef<HTMLDivElement|null>(null);
  const selectedRef=useRef(selectedNodeRenderIds);
  selectedRef.current=selectedNodeRenderIds;
  const zoomRef=useRef(semanticZoom??1);
  zoomRef.current=semanticZoom??1;
  useEffect(()=>{
    const root=container.current;
    if(!root)return;
    const elements=new Map<string,HTMLSpanElement>(),projected=new Vector3();
    let raf=0,disposed=false;
    const frame=()=>{
      if(disposed)return;
      const width=root.clientWidth,height=root.clientHeight,keep=new Set<string>(),labelCounts=new Map<string,number>();
      const detail=(zoomRef.current??1)>=0.95;
      const selected=selectedRef.current;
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
            background:'rgba(16,24,32,.88)',padding:'1px 3px',borderRadius:'2px',font:'11px system-ui'});
          root.appendChild(element);elements.set(label.renderId,element);
        }
        if(element.textContent!==label.text)element.textContent=label.text;
        element.style.opacity=String(label.opacity);
        const offset=nextAuthoredLabelOffset(labelCounts,x,y);
        element.style.transform=`translate3d(${x.toFixed(1)}px,${(y-7-offset).toFixed(1)}px,0) translate(-50%,-100%)`;
      }
      for(const [id,element] of elements)if(!keep.has(id)){element.remove();elements.delete(id);}
      raf=requestAnimationFrame(frame);
    };
    raf=requestAnimationFrame(frame);
    return ()=>{disposed=true;cancelAnimationFrame(raf);for(const element of elements.values())element.remove();};
  },[fieldRef,camera]);
  return <div ref={container} aria-hidden="true" data-authored-edge-labels="1"
    style={{position:'absolute',inset:0,overflow:'hidden',pointerEvents:'none'}}/>;
}
