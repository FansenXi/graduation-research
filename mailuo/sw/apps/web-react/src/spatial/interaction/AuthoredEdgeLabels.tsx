import {useEffect,useRef} from 'react';
import {Vector3,type Camera} from 'three';
import type {AuthoredEdgeFieldHandle} from '../scene/AuthoredEdgeField.js';
import {LabelCollisionIndex,type LabelRect} from './label-collision.js';
import {controlRects,LabelLineIndex,placeNodeTitle,placeParticipantRole} from './label-placement.js';
import {placeEdgeLabels} from './edge-label-placement.js';
import type {ScreenPositionTable} from './LabelLayer.js';
import {authoredRelationLabelFont,visualTokens} from '../visual-tokens.js';
import type {SpatialRuntime} from '../runtime.js';
import type {SelectRelationLine} from '../../network-display.js';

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
  focusedSelection?:boolean;
  onSelectRole?:SelectRelationLine;
  screenPositions:{current:ScreenPositionTable};
  runtime:Pick<SpatialRuntime,'frames'|'projection'>&Partial<Pick<SpatialRuntime,'overlays'|'requestFrame'>>;
}

/** Only focused roles take input. Other labels stay transparent to canvas gestures. */
export function AuthoredEdgeLabels({fieldRef,camera,selectedNodeRenderIds,semanticZoom,spaceSubject,focusedSelection,onSelectRole,screenPositions,runtime}:AuthoredEdgeLabelsProps){
  const container=useRef<HTMLDivElement|null>(null);
  const restrictToRelation=useRef(focusedSelection);
  restrictToRelation.current=focusedSelection;
  const selectRole=useRef(onSelectRole);
  selectRole.current=onSelectRole;
  const selectedRef=useRef(selectedNodeRenderIds);
  selectedRef.current=selectedNodeRenderIds;
  const detailRef=useRef(false);
  detailRef.current=!spaceSubject&&(semanticZoom??1)>=.95;
  useEffect(()=>{
    const root=container.current;
    if(!root)return;
    const elements=new Map<string,HTMLElement>(),measurements=new Map<string,{text:string;width:number;height:number}>(),projected=new Vector3();
    const roleButton=(renderId:string)=>{
      const button=document.createElement('button');
      button.type='button';
      button.dataset.spatialUi='1';
      button.onclick=()=>{
        // Resolve against the current projection, never a detached display
        // or a crossing reading link beneath the caption.
        const line=fieldRef.current?.pickGeometry().find(branch=>branch.renderId===renderId);
        if(!line||!selectRole.current)return;
        const host=root.getBoundingClientRect(),rect=button.getBoundingClientRect();
        selectRole.current(line.relationId,(rect.left+rect.width/2-host.left)/Math.max(1,host.width),
          [{relationId:line.relationId,renderId,distanceSquared:0}]);
      };
      return button;
    };

    const frame=()=>{
      // Titles were just written. A size read here can force layout of the
      // entire canvas even when no relationship has a caption this frame.
      const labels=fieldRef.current?.labels();
      if(!labels?.length&&!elements.size)return;
      let width=0,height=0,measured=false;
      const keep=new Set<string>();
      const detail=detailRef.current;
      const selected=selectedRef.current;
      const pending:{label:ReturnType<NonNullable<typeof fieldRef.current>['labels']>[number];element:HTMLElement;x:number;y:number;width:number;height:number;priority:boolean}[]=[];
      const namedDisplays=new Set<string>();
      for(const label of labels??[]){
        if(restrictToRelation.current&&!label.relationSelected&&!label.persistent)continue;
        const priority=!label.persistent&&(label.relationSelected||!!label.focusRole);
        if(!label.persistent&&!detail&&!priority&&!label.endpointRenderIds.some(id=>selected?.has(id)))continue;
        if(label.opacity<=0)continue;
        projected.fromArray(label.position).project(camera);
        if(projected.z< -1||projected.z>1)continue;
        if(!measured){
          width=root.clientWidth;height=root.clientHeight;measured=true;
        }
        const x=(projected.x*.5+.5)*width,y=(-projected.y*.5+.5)*height;
        if(x<0||x>width||y<0||y>height)continue;
        if(label.persistent&&label.displayId){if(namedDisplays.has(label.displayId))continue;namedDisplays.add(label.displayId);}
        keep.add(label.renderId);
        let element=elements.get(label.renderId);
        const interactive=priority&&!!selectRole.current;
        if(element&&interactive!==(element instanceof HTMLButtonElement)){
          element.remove();measurements.delete(label.renderId);element=undefined;
        }
        if(!element){
          element=interactive?roleButton(label.renderId):document.createElement('span');
          element.dataset.authoredEdgeLabel=label.renderId;
          if(!interactive)element.setAttribute('aria-hidden','true');
          Object.assign(element.style,{position:'absolute',whiteSpace:'nowrap',padding:'1px 3px',
            borderRadius:'2px',font:authoredRelationLabelFont},interactive
            ?{pointerEvents:'auto',minHeight:'20px'}:{pointerEvents:'none',color:'#dbe1dc',background:'rgba(16,24,32,.88)'});
          root.appendChild(element);elements.set(label.renderId,element);
        }
        if(element.textContent!==label.text)element.textContent=label.text;
        element.style.opacity=String(label.opacity);
        pending.push({label,element,x,y,width:0,height:0,priority});
      }
      for(const [id,element] of elements)if(!keep.has(id)){element.remove();elements.delete(id);measurements.delete(id);}
      if(!pending.length)return;
      // Insert and update all captions first. Alternating DOM writes and
      // offsetWidth reads forced a full layout for every new role.
      for(const item of pending){
        const {element,label}=item;
        let size=measurements.get(label.renderId);
        if(!size||size.text!==label.text||size.width<=0||size.height<=0){
          size={text:label.text,width:element.offsetWidth,height:element.offsetHeight};
          measurements.set(label.renderId,size);
        }
        item.width=size.width;
        item.height=size.height;
      }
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
      // Include the rest of the projected graph, including topic hierarchy lines.
      // Their geometry is drawn by another field but they can still make a
      // relation caption appear to belong to a neighbouring branch.
      const lines=[...(fieldRef.current?.pickGeometry()??[])];
      const lineKeys=new Set(lines.map(line=>line.renderId));
      for(const edge of runtime.projection?.edges??[]){
        if(lineKeys.has(edge.renderId))continue;
        const a=runtime.frames.get(edge.endpointRenderIds[0]!),b=runtime.frames.get(edge.endpointRenderIds[1]!);
        if(!a?.visible||!b?.visible||a.opacity<=0||b.opacity<=0)continue;
        projected.fromArray(a.position).project(camera);if(Math.abs(projected.z)>1)continue;
        const from={x:(projected.x*.5+.5)*width,y:(-.5*projected.y+.5)*height};
        projected.fromArray(b.position).project(camera);if(Math.abs(projected.z)>1)continue;
        const to={x:(projected.x*.5+.5)*width,y:(-.5*projected.y+.5)*height};
        lines.push({renderId:edge.renderId,relationId:edge.relationId,from,to,widthPx:1,pattern:'solid',patternOffsetPx:0,opacity:Math.min(a.opacity,b.opacity),arrows:[]});
      }
      for(const node of runtime.projection?.nodes??[]){
        const parent=node.topic?.parentRenderId;
        if(!parent)continue;
        const a=runtime.frames.get(parent),b=runtime.frames.get(node.renderId);
        if(!a?.visible||!b?.visible||a.opacity<=0||b.opacity<=0)continue;
        let previous:{x:number;y:number}|undefined;
        // Match TopicCurves' cubic, sampled at its rendered segment boundaries.
        for(let step=0;step<=16;step++){
          const t=step/16,s=t*t*(3-2*t),ax=a.position,bx=b.position;
          projected.set(ax[0]+(bx[0]-ax[0])*(.75*t+.25*s),ax[1]+(bx[1]-ax[1])*s,ax[2]+(bx[2]-ax[2])*t).project(camera);
          const current=Math.abs(projected.z)<=1?{x:(projected.x*.5+.5)*width,y:(-.5*projected.y+.5)*height}:undefined;
          if(previous&&current)lines.push({renderId:`topic:${node.renderId}:${step}`,relationId:'',from:previous,to:current,widthPx:1,pattern:'solid',patternOffsetPx:0,opacity:Math.min(a.opacity,b.opacity),arrows:[]});
          previous=current;
        }
      }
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
      const selectedBoxes=new Map<string,{rect:LabelRect;atParticipant:boolean}>();
      for(const item of pending)if(item.priority){
        const rect=placeNear(item);
        if(rect){selectedBoxes.set(item.label.renderId,{rect,atParticipant:false});occupied.add(rect);obstacles.push(rect);}
      }
      // Reserve every available branch anchor before using any participant's
      // remaining space. The marker can be visible when its own title is not.
      for(const {priority,label,x,y,width,height} of pending){
        if(!priority||selectedBoxes.has(label.renderId))continue;
        const participant=screenPositions.current.get(label.endpointRenderIds[1]!);
        if(participant?.kind!=='record')continue;
        const rect=placeParticipantRole({anchorX:x,anchorY:y,width,height},participant,space);
        if(rect){selectedBoxes.set(label.renderId,{rect,atParticipant:true});occupied.add(rect);obstacles.push(rect);}
      }
      const placed=placeEdgeLabels(pending.filter(item=>!item.priority&&item.width>0&&item.height>0).map(item=>({renderId:item.label.renderId,
        relationId:lineIds.get(item.label.renderId)??'',displayId:item.label.displayId,
        scope:item.label.captionScope,preferred:item.label.layoutPlacement,centered:item.label.persistent,width:item.width,height:item.height})),lines,obstacles,width,height);
      for(const choice of placed.values())occupied.add(choice.rect);
      for(const item of pending){
        const {label,element}=item;
        const placement=placed.get(label.renderId);
        const selectedBox=selectedBoxes.get(label.renderId);
        const rect=item.priority?selectedBox?.rect:placement?.rect??(label.persistent?undefined:placeNear(item));
        element.dataset.layoutPlacement=label.layoutPlacement?JSON.stringify(label.layoutPlacement):'fallback';
        // An off-canvas or fully obstructed caption must not obscure another
        // record. Keep the measured element for the next pan or zoom.
        element.style.visibility=rect?'visible':'hidden';
        element.dataset.placementSource=!rect?'unresolved':placement?.source==='layout'||selectedBox&&!selectedBox.atParticipant&&label.layoutPlacement
          ?'layout-preferred':'runtime-fallback';
        element.dataset.placement=placement?'clear':'fallback';
        if(rect){
          if(!placement&&!item.priority)occupied.add(rect);
          element.style.transform=`translate3d(${Math.round(rect.x)}px,${Math.round(rect.y)}px,0)`;
        }
      }
    };
    const detach=runtime.overlays?.register('roles',frame);
    // A standalone field may be driven by a separate WebGL clock.
    let raf=0;
    if(detach)runtime.requestFrame?.();
    else{
      const tick=()=>{frame();raf=requestAnimationFrame(tick);};
      raf=requestAnimationFrame(tick);
    }
    return ()=>{detach?.();cancelAnimationFrame(raf);for(const element of elements.values())element.remove();};
  },[fieldRef,camera,screenPositions,runtime]);
  return <div ref={container} data-authored-edge-labels="1"
    style={{position:'absolute',inset:0,overflow:'hidden',pointerEvents:'none'}}/>;
}
