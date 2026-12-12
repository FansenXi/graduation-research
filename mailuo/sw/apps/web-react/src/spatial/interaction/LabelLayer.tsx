import {useEffect, useRef} from 'react';
import {Vector3} from 'three';
import type {PerspectiveCamera} from 'three';
import type {CameraRigLike, LabelRecord, MotionConfig, QualitySettings, ReadingContext, SpatialAdapterResult} from '../contracts.js';
import type {SpatialProjection, SpatialNode, Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {SpatialRuntime} from '../runtime.js';
import {visualTokens} from '../visual-tokens.js';
import {READING_CONTEXT_LABEL_MIN_WEIGHT,READING_CONTEXT_LABEL_WEIGHT,READING_TARGET_LABEL_WEIGHT} from '../scene/reading-links.js';
import {LabelCollisionIndex,labelOverlaps} from './label-collision.js';

export interface ScreenPositionEntry {
  renderId:string;
  entityId?:string;
  /** Top-left corner of the label box in canvas CSS pixels. */
  x:number;
  y:number;
  width:number;
  height:number;
  /** Anchor (node centre) in canvas CSS pixels. */
  anchorX:number;
  anchorY:number;
  visible:boolean;
  priority:number;
  layerId:string;
  kind:LabelRecord['kind'];
  /** Kept legible even outside the focus layer so cross-layer links can be completed. */
  relationEndpoint:boolean;
}
export type ScreenPositionTable=Map<string,ScreenPositionEntry>;

export interface LabelLayerProps {
  projection:SpatialProjection|null;
  adapter:SpatialAdapterResult|null;
  labels:Map<string,LabelRecord>|null;
  camera:CameraRigLike|null;
  runtime:SpatialRuntime;
  motion:MotionConfig;
  quality:QualitySettings;
  selectedId:string|null;
  selectedNodeRenderId?:string|null;
  focusContextRenderIds?:ReadonlySet<string>;
  /** Cross-layer reading preview: dim unrelated text, keep subject/target names readable. */
  readingContext?:ReadingContext;
  hoveredRenderId:string|null;
  reducedMotion:boolean;
  /** Shared table filled every update; pointer picking / verification can read it without React state. */
  screenPositions:{current:ScreenPositionTable};
  onVisibleCount?:(count:number)=>void;
}

interface LabelElement {
  el:HTMLDivElement;
  leader:HTMLDivElement;
  text:HTMLSpanElement;
  sub:HTMLSpanElement;
  record:LabelRecord;
  node:SpatialNode;
  widths:Map<number,number>;
}

interface Rect {x:number;y:number;width:number;height:number;}

const MARGIN=8;
const LABEL_GAP_PX=visualTokens.size.labelGapPx;
const OVERLAP_PADDING=3;
const MIN_INTERVAL_MS=16;
const MAX_INTERVAL_MS=33;

const clamp=(value:number,min:number,max:number)=>value<min?min:value>max?max:value;
const finite=(value:number,fallback:number)=>Number.isFinite(value)?value:fallback;

const projectionScratch=new Vector3();
function projectToCanvas(camera:PerspectiveCamera,position:Vec3,width:number,height:number):{x:number;y:number;ndcZ:number;visible:boolean}|null{
  projectionScratch.set(position[0],position[1],position[2]).project(camera);
  const ndcX=projectionScratch.x,ndcY=projectionScratch.y,ndcZ=projectionScratch.z;
  if(!Number.isFinite(ndcZ)||!Number.isFinite(ndcX)||!Number.isFinite(ndcY))return null;
  return {
    x:(ndcX*.5+.5)*width,
    y:(-ndcY*.5+.5)*height,
    ndcZ,
    visible:ndcZ>-1&&ndcZ<1&&Math.abs(ndcX)<=1.06&&Math.abs(ndcY)<=1.06,
  };
}

let measureCanvas:HTMLCanvasElement|null=null;
let measureContext:CanvasRenderingContext2D|null=null;
function measureLabelWidth(element:LabelElement,text:string,fontSize:number,maxWidth:number,weight=400):number{
  const cached=element.widths.get(fontSize);
  if(cached!==undefined)return Math.min(cached,maxWidth)+LABEL_GAP_PX;
  let width=text.length*fontSize*.62;
  try{
    if(!measureCanvas){measureCanvas=document.createElement('canvas');measureContext=measureCanvas.getContext('2d');}
    const context=measureContext;
    if(context){
      context.font=`${weight} ${fontSize}px ${visualTokens.typography.family}`;
      width=context.measureText(text).width;
    }
  }catch{/* text metrics are best effort */}
  width=clamp(width,12,maxWidth);
  element.widths.set(fontSize,width);
  return width+LABEL_GAP_PX;
}

const LABEL_MAX_WIDTH_PX=180;

/**
 * DOM label overlay for the spatial canvas.
 *
 * Labels are plain DOM elements (constant screen size) positioned imperatively from the camera projection.
 * The layout pass is throttled to roughly 30 Hz and never touches React state, so the WebGL scene and the
 * camera can run at 60 fps without re-rendering the React tree. Priority ordering, greedy overlap
 * suppression, edge avoidance and layer-weight dimming keep the picture readable; long names are truncated
 * by CSS while `title` keeps the full text.
 *
 * The component also fills a shared screen-position table, so pointer tooling and verification scripts can
 * address labels without going through React.
 */
export function LabelLayer(props:LabelLayerProps){
  const containerRef=useRef<HTMLDivElement|null>(null);
  const propsRef=useRef(props);
  propsRef.current=props;
  const elementsRef=useRef(new Map<string,LabelElement>());
  const signatureRef=useRef<string|null>(null);

  // (Re)build one DOM node per label when the projection node set or label content changes.
  useEffect(()=>{
    const container=containerRef.current;
    if(!container)return;
    const {projection,labels}=props;
    const elements=elementsRef.current;
    const signature=projection&&labels
      ?projection.nodes.map(node=>node.renderId).join('|')
        +'##'+Array.from(labels.values()).map(record=>`${record.renderId}:${record.label}:${record.subLabel??''}:${record.priority}`).join('|')
      : '';
    if(signatureRef.current===signature){
      if(projection&&labels){
        for(const node of projection.nodes){
          const element=elements.get(node.renderId);
          if(element)element.node=node;
          const record=labels.get(node.renderId);
          if(element&&record)element.record=record;
        }
      }
      return;
    }
    signatureRef.current=signature;
    const renderIds=new Set<string>();
    if(projection&&labels){
      for(const node of projection.nodes){
        const record=labels.get(node.renderId);
        if(!record)continue;
        renderIds.add(node.renderId);
        const existing=elements.get(node.renderId);
        if(existing){
          existing.node=node;
          existing.record=record;
          if(existing.text.textContent!==record.label){
            existing.text.textContent=record.label;
            existing.widths.clear();
          }
          if(existing.sub.textContent!==(record.subLabel??'')){
            existing.sub.textContent=record.subLabel??'';
            existing.widths.clear();
          }
          existing.el.title=record.subLabel?`${record.label} · ${record.subLabel}`:record.label;
          continue;
        }
        const el=document.createElement('div');
        const leader=document.createElement('div');
        Object.assign(leader.style,{position:'absolute',height:'1px',background:'rgba(227,231,235,.45)',transformOrigin:'0 50%',pointerEvents:'none',display:'none'});
        el.className='spatial-label';
        el.style.fontFamily=visualTokens.typography.family;
        el.dataset.renderId=node.renderId;
        el.dataset.kind=record.kind;
        el.dataset.layer=record.layerId;
        el.style.whiteSpace='nowrap';
        el.style.overflow='hidden';
        el.style.textOverflow='ellipsis';
        el.style.pointerEvents='none';
        el.style.willChange='transform,opacity';
        el.style.display='none';
        const text=document.createElement('span');
        text.className='spatial-label-text';
        text.textContent=record.label;
        const sub=document.createElement('span');
        sub.className='spatial-label-sub';
        sub.textContent=record.subLabel??'';
        sub.style.display='none';
        el.appendChild(text);
        el.appendChild(sub);
        el.title=record.subLabel?`${record.label} · ${record.subLabel}`:record.label;
        container.appendChild(leader);container.appendChild(el);
        elements.set(node.renderId,{el,leader,text,sub,record,node,widths:new Map()});
      }
    }
    for(const [renderId,element] of elements){
      if(renderIds.has(renderId))continue;
      element.el.remove();
      element.leader.remove();
      elements.delete(renderId);
    }
  },[props.projection,props.labels]);

  // Placement loop: rAF + wall-clock throttle, all DOM writes imperative.
  useEffect(()=>{
    const container=containerRef.current;
    if(!container)return;
    let frameHandle=0;
    let disposed=false;
    let lastUpdate=0;

    const update=()=>{
      const current=propsRef.current;
      const {projection,camera,runtime,quality,selectedId,hoveredRenderId}=current;
      const width=container.clientWidth,height=container.clientHeight;
      if(width<=0||height<=0)return;
      const elements=elementsRef.current;
      const table=current.screenPositions.current;
      const truncation=LABEL_MAX_WIDTH_PX;
      const minWeight=quality.labelMinWeight;
      const hoveredLabel=hoveredRenderId?current.labels?.get(hoveredRenderId):undefined;
      const hoveredEntity=hoveredLabel?.entityId;
      const emphasized=runtime.emphasizedIds;
      const layerWeights=runtime.layerWeights;
      const fallbackLayerWeights=new Map((projection?.layers??[]).map(layer=>[layer.id,layer.weightTarget]));
      const frames=runtime.frames;
      const perspective=camera?.camera??null;
      const detailActive=!!projection&&projection.level!=='overview';
      const reading=current.readingContext;

      interface Candidate {
        key:string;
        element:LabelElement;
        node:SpatialNode;
        record:LabelRecord;
        priority:number;
        weight:number;
        anchorX:number;
        anchorY:number;
        ndcZ:number;
        selected:boolean;
        hovered:boolean;
        emphasized:boolean;
        relationEndpoint:boolean;
        /** Direct reading subject/target on another layer; gets collision-priority label positions. */
        readingTarget:boolean;
        fontSize:number;
        width:number;
        height:number;
      }

      // A neighbouring record can still cover the selected subtitle when its own
      // caption is suppressed. Use the projected bodies, independently of label culling.
      const bodies=new LabelCollisionIndex(1);
      if(reading&&selectedId&&perspective)for(const node of projection?.nodes??[]){
        const frame=frames.get(node.renderId);
        if(node.kind!=='record'||!frame?.visible||node.renderId===current.selectedNodeRenderId)continue;
        const point=projectToCanvas(perspective,frame.position,width,height);
        if(point?.visible)bodies.add({x:point.x-7,y:point.y-7,width:14,height:14});
      }
      const candidates:Candidate[]=[];
      for(const [key,element] of elements){
        const node=element.node;
        const record=element.record;
        const frame=frames.get(node.renderId);
        const entityId=node.entityId;
        const isSelected=current.adapter?.authoredLayers&&current.selectedNodeRenderId?node.renderId===current.selectedNodeRenderId:
          !!entityId&&!!selectedId&&entityId===selectedId;
        const isHovered=!!entityId&&!!hoveredEntity&&entityId===hoveredEntity;
        const isEmphasized=!!entityId&&emphasized.has(entityId);
        const isRelationEndpoint=!!frame?.relationEndpoint;
        const isFocusContext=!!current.focusContextRenderIds?.has(node.renderId);
        // Reading preview roles: only the other layers are re-dimmed, the current layer keeps its look.
        let readingTarget=false;
        let readingContextNode=false;
        if(reading&&node.layerId!==reading.layerId){
          readingTarget=node.renderId===reading.subjectRenderId||reading.targetRenderIds.has(node.renderId);
          readingContextNode=!readingTarget&&!isSelected&&!isHovered&&!isEmphasized;
        }
        const layerWeight=finite(layerWeights.get(node.layerId)??fallbackLayerWeights.get(node.layerId)??1,1);
        let opacity=1;
        let visible=true;
        let position:Vec3=node.position;
        if(frame){
          position=frame.position;
          opacity=clamp(frame.opacity,0,1);
          visible=frame.visible;
        }
        const layerFactor=clamp(.28+.72*layerWeight,0,1);
        opacity*=layerFactor;
        // Macro context labels in the research layer: keep only the anchor/selected labels and push them
        // visually back (the base layer weight is ~0.3 there). Everything else is suppressed entirely.
        const contextNode=detailActive&&node.semanticLevel===0;
        const anchorKeep=node.emphasis>=.4;
        if((contextNode||isFocusContext)&&!readingTarget&&!readingContextNode){
          const keep=isSelected||isHovered||isEmphasized||anchorKeep||isRelationEndpoint||isFocusContext;
          if(!keep)continue;
          // Fade with the node/layer instead of pinning text at a minimum brightness; route context
          // nodes are the exception because they carry the reading thread into the focus layer.
          if(!isFocusContext)opacity*=clamp(.25+.75*layerWeight,.18,1);
        }
        let weight=isRelationEndpoint||isFocusContext?1:clamp(opacity*(.55+.45*clamp(layerWeight,0,1)),0,1);
        if(readingTarget&&!isSelected&&!isHovered)weight=Math.min(Math.max(weight,READING_TARGET_LABEL_WEIGHT),.8);
        else if(readingContextNode){
          // Unrelated text stays as faint context (the 0.18–0.28 band), never as a competing label.
          weight=opacity>.04?clamp(weight,.2,READING_CONTEXT_LABEL_WEIGHT):Math.min(weight,READING_CONTEXT_LABEL_WEIGHT);
        }
        const candidateMinWeight=readingContextNode?Math.min(minWeight,READING_CONTEXT_LABEL_MIN_WEIGHT):minWeight;
        if(!isSelected&&!isHovered&&!isEmphasized&&!anchorKeep&&!isRelationEndpoint){
          if(!visible)continue;
          if(frame&&frame.weight===0)continue;
          if(weight<candidateMinWeight)continue;
        }
        if(!perspective)continue;
        const projected=projectToCanvas(perspective,position,width,height);
        if(!projected)continue;
        const outside=projected.x<MARGIN||projected.x>width-MARGIN||projected.y<MARGIN||projected.y>height-MARGIN;
        if(outside&&!isSelected&&!isHovered&&!isEmphasized)continue;
        if(!projected.visible&&!isSelected&&!isHovered&&!isEmphasized)continue;
        const anchorX=clamp(projected.x,MARGIN,width-MARGIN);
        const anchorY=clamp(projected.y,MARGIN,height-MARGIN);
        let priority=record.priority;
        if(isSelected)priority+=500;
        if(isRelationEndpoint)priority+=440;
        if(isHovered)priority+=420;
        if(isEmphasized)priority+=300;
        if(node.state==='related')priority+=120;
        if(node.semanticLevel>0)priority+=10;
        // Reading targets win label collisions; unrelated text yields to the current layer.
        if(readingTarget)priority+=460;
        else if(readingContextNode&&!isSelected&&!isHovered)priority-=120;
        priority+=weight*20;
        const fontSize=isSelected?13:isRelationEndpoint?12:isHovered?12:11.5;
        const titleWidth=measureLabelWidth(element,record.label,fontSize,truncation,isSelected?600:400);
        const showSub=isSelected&&!!record.subLabel;
        const measured=showSub?Math.max(titleWidth,measureLabelWidth(element,record.subLabel!,10,truncation)):titleWidth;
        const labelHeight=fontSize*1.3+(showSub?14:0);
        candidates.push({
          key,element,node,record,priority,weight,anchorX,anchorY,ndcZ:projected.ndcZ,
          selected:isSelected,hovered:isHovered,emphasized:isEmphasized,relationEndpoint:isRelationEndpoint,
          readingTarget,fontSize,width:measured,height:labelHeight,
        });
      }
      candidates.sort((left,right)=>{
        if(right.priority!==left.priority)return right.priority-left.priority;
        if(left.ndcZ!==right.ndcZ)return left.ndcZ-right.ndcZ;
        return (right.node.priority??0)-(left.node.priority??0);
      });

      const host=container.parentElement;
      const hostRect=host?host.getBoundingClientRect():container.getBoundingClientRect();
      const blocked:Rect[]=[];
      if(host){
        // Node labels are placed first; relation labels use this table to avoid
        // them. Mutual avoidance would make the two frame loops oscillate.
        for(const ui of host.querySelectorAll<HTMLElement>('[data-spatial-ui]')){
          const rect=ui.getBoundingClientRect();
          blocked.push({x:rect.left-hostRect.left,y:rect.top-hostRect.top,width:rect.width,height:rect.height});
        }
      }
      const placed=new LabelCollisionIndex(OVERLAP_PADDING);
      let visibleCount=0;
      table.clear();
      const placedKeys=new Set<string>();
      for(const candidate of candidates){
        const labelWidth=Math.min(candidate.width,Math.max(1,width-2*MARGIN));
        const above=candidate.anchorY-candidate.height-LABEL_GAP_PX;
        const left=clamp(candidate.anchorX-labelWidth/2,MARGIN,Math.max(MARGIN,width-MARGIN-labelWidth));
        const top=clamp(above<MARGIN?candidate.anchorY+LABEL_GAP_PX:above,MARGIN,Math.max(MARGIN,height-MARGIN-candidate.height));
        // Important labels may move around their own anchor to avoid controls and neighbouring labels.
        // Direct reading targets reuse the relation-endpoint candidate positions, but try the horizontal
        // sides before dropping to another row so two targets on the same screen line can both stay
        // readable instead of one default box colliding with the other.
        const movable=candidate.selected||candidate.relationEndpoint||candidate.readingTarget;
        const sideOffsets:number[][]=[[-labelWidth/2-LABEL_GAP_PX,candidate.height/2],[labelWidth/2+LABEL_GAP_PX,candidate.height/2]];
        // The layout owns the preferred side. Renderer offsets only refine the exact pixel
        // position for the measured glyph box; the first candidate must be the layout decision.
        const preferred=candidate.node.labelPlacement;
        const preferredOffset=preferred==='below'?[0,candidate.height+2*LABEL_GAP_PX]:
          preferred==='right'?[labelWidth/2+LABEL_GAP_PX,candidate.height/2]:
          preferred==='left'?[-labelWidth/2-LABEL_GAP_PX,candidate.height/2]:[0,0];
        const offsets:number[][]=movable
          ?[preferredOffset,[0,0],
            ...(candidate.readingTarget?sideOffsets:[[0,candidate.height+2*LABEL_GAP_PX]]),
            ...(candidate.readingTarget?[[0,candidate.height+2*LABEL_GAP_PX]]:sideOffsets),
            [-labelWidth-LABEL_GAP_PX,0],[labelWidth+LABEL_GAP_PX,0],
            [0,-candidate.height-LABEL_GAP_PX],[0,2*candidate.height+3*LABEL_GAP_PX]]
          :[preferredOffset,[0,candidate.height+2*LABEL_GAP_PX],...sideOffsets];
        const choices=offsets.map(([dx,dy])=>({x:clamp(left+dx!,MARGIN,Math.max(MARGIN,width-MARGIN-labelWidth)),
          y:clamp(top+dy!,MARGIN,Math.max(MARGIN,height-MARGIN-candidate.height)),width:labelWidth,height:candidate.height}));
        const clear=(choice:Rect)=>!blocked.some(other=>labelOverlaps(choice,other,2))&&!placed.collides(choice);
        const available=(candidate.selected&&reading?choices.find(choice=>clear(choice)&&!bodies.collides(choice)):undefined)
          ??choices.find(clear);
        const rect=available??choices[0]!;
        const allowed=!!available;
        table.set(candidate.key,{
          renderId:candidate.key,
          entityId:candidate.node.entityId,
          x:rect.x,y:rect.y,width:rect.width,height:rect.height,
          anchorX:candidate.anchorX,anchorY:candidate.anchorY,
          visible:allowed,priority:candidate.priority,
          layerId:candidate.record.layerId,kind:candidate.record.kind,relationEndpoint:candidate.relationEndpoint,
        });
        const {el,sub}=candidate.element;
        el.dataset.collision=available?'false':'true';
        if(!allowed){
          if(el.style.display!=='none')el.style.display='none';
          candidate.element.leader.style.display='none';
          if(el.dataset.visible!=='false')el.dataset.visible='false';
          continue;
        }
        visibleCount++;
        placed.add(rect);
        placedKeys.add(candidate.key);
        if(el.style.display!=='block')el.style.display='block';
        if(el.dataset.visible!=='true')el.dataset.visible='true';
        const transform=`translate3d(${(rect.x+rect.width/2).toFixed(1)}px, ${rect.y.toFixed(1)}px, 0) translateX(-50%)`;
        if(el.style.transform!==transform)el.style.transform=transform;
        const leader=candidate.element.leader;
        const fromX=clamp(candidate.anchorX,rect.x,rect.x+rect.width),fromY=clamp(candidate.anchorY,rect.y,rect.y+rect.height);
        const dx=candidate.anchorX-fromX,dy=candidate.anchorY-fromY,length=Math.hypot(dx,dy);
        if(length>16){
          leader.style.display='block';leader.style.width=`${length.toFixed(1)}px`;
          leader.style.transform=`translate3d(${fromX.toFixed(1)}px,${fromY.toFixed(1)}px,0) rotate(${Math.atan2(dy,dx)}rad)`;
        }else leader.style.display='none';
        const opacityScale=candidate.selected?1.15:candidate.hovered?1.08:candidate.emphasized?1.05:.95;
        const opacity=clamp(candidate.weight*opacityScale,0,1).toFixed(3);
        if(el.style.opacity===''||Number(el.style.opacity)!==Number(opacity))el.style.opacity=opacity;
        const foregroundBlur=candidate.node.semanticLevel>0||candidate.relationEndpoint||current.focusContextRenderIds?.has(candidate.key)?0:Math.max(0,(.6-(layerWeights.get(candidate.node.layerId)??1))*3.2);
        const filter=foregroundBlur>.05?`blur(${foregroundBlur.toFixed(2)}px)`:'';
        if(el.style.filter!==filter)el.style.filter=filter;
        const maxWidth=`${Math.min(truncation,labelWidth)}px`;
        if(el.style.maxWidth!==maxWidth)el.style.maxWidth=maxWidth;
        const selected=candidate.selected?'true':'false';
        if(el.dataset.selected!==selected)el.dataset.selected=selected;
        const state=candidate.selected?'selected':
          current.adapter?.authoredLayers&&current.selectedNodeRenderId&&candidate.node.state==='selected'?'default':candidate.node.state;
        if(el.dataset.state!==state)el.dataset.state=state;
        const isEmphasized=candidate.emphasized?'true':'false';
        if(el.dataset.emphasized!==isEmphasized)el.dataset.emphasized=isEmphasized;
        const relationEndpoint=String(candidate.relationEndpoint);
        if(el.dataset.relationEndpoint!==relationEndpoint)el.dataset.relationEndpoint=relationEndpoint;
        const fontSize=`${candidate.fontSize}px`;
        if(el.style.fontSize!==fontSize)el.style.fontSize=fontSize;
        const subDisplay=candidate.selected&&candidate.record.subLabel?'block':'none';
        if(sub.style.display!==subDisplay)sub.style.display=subDisplay;
        const zIndex=String(10+Math.round(candidate.priority));
        if(el.style.zIndex!==zIndex)el.style.zIndex=zIndex;
      }
      // Hide labels that were filtered out this frame (faded layers, context suppression, overlap).
      for(const [key,element] of elements){
        if(placedKeys.has(key))continue;
        if(element.el.style.display!=='none'){
          element.el.style.display='none';
          element.leader.style.display='none';
          element.el.dataset.visible='false';
          element.el.style.opacity='0';
        }
      }
      runtime.metrics.labels=visibleCount;
      current.onVisibleCount?.(visibleCount);
    };

    const loop=(now:number)=>{
      if(disposed)return;
      const interval=clamp(finite(propsRef.current.motion.labelThrottleMs,33),MIN_INTERVAL_MS,MAX_INTERVAL_MS);
      if(now-lastUpdate>=interval){
        lastUpdate=now;
        try{update();}catch{/* labels must never break the canvas */}
      }
      frameHandle=requestAnimationFrame(loop);
    };
    frameHandle=requestAnimationFrame(loop);
    return ()=>{
      disposed=true;
      cancelAnimationFrame(frameHandle);
      container.textContent='';
      elementsRef.current.clear();
      signatureRef.current=null;
      propsRef.current.screenPositions.current.clear();
      propsRef.current.runtime.metrics.labels=0;
    };
  },[]);

  return <div
    className="spatial-labels"
    ref={containerRef}
    data-spatial-label-layer="1"
    aria-hidden="true"
    style={{position:'absolute',inset:0,pointerEvents:'none',overflow:'hidden',zIndex:2}}
  />;
}
