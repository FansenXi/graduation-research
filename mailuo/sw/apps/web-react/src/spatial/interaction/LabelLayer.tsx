import {textMeasurement} from '../text-canvas.js';
import {projectTopicCurve} from '../scene/topic-curves.js';
import {useEffect, useLayoutEffect, useRef} from 'react';
import {canvasButtonGroup} from './canvas-button-group.js';
import {Vector3} from 'three';
import type {PerspectiveCamera} from 'three';
import type {CameraRigLike, LabelRecord, MotionConfig, QualitySettings, ReadingContext, SpatialAdapterResult} from '../contracts.js';
import type {SpatialProjection, SpatialNode, Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import type {SpatialRuntime} from '../runtime.js';
import {visualTokens} from '../visual-tokens.js';
import {contextTitleWeight,editingPeerLabelWeight} from '../topic-readability.js';
import {layeredReading,spatialReading} from '../../preview-reading.js';
import {READING_CONTEXT_LABEL_MIN_WEIGHT,READING_TARGET_LABEL_WEIGHT} from '../scene/reading-links.js';
import {readingStop} from '../pyramid.js';
import {peerDistance,readingDate,readingMagnification,titleAllowance,titleCellWidth} from './pyramid-labels.js';
import {LabelCollisionIndex} from './label-collision.js';
import {TITLE_PADDING_X,TITLE_PADDING_Y,controlRects,draggedTitleRect,topicSideWidth,editingTopicTitleWidth,LabelLineIndex,markerLabelGap,placeEditingTopicTitle,fitEditingTopicGap,reserveEditingTopicTitle,relaxEditingTopicTitle,placeNodeTitle,placeReadAction,planeRuleWidth,stepDirection,titleAttention,topicTitleSizes,type TopicTitleSize} from './label-placement.js';
import {showHint} from './reading-hint.js';
import {markHeight,type KeyStrip,type RelationPairs} from './relation-pairs.js';
import './label-layer.css';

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
  markerRadius:number;
  visible:boolean;
  priority:number;
  layerId:string;
  kind:LabelRecord['kind'];
  /** Kept legible even outside the focus layer so cross-layer links can be completed. */
  relationEndpoint:boolean;
  /** Only complete editing titles retain their previous placement across selection. */
  titleTruncated?:boolean;
  /** The previous full title had to share space with a line. */
  overLine?:boolean;
  keyStrip?:KeyStrip;
}
export type ScreenPositionTable=Map<string,ScreenPositionEntry>;

export interface LabelLayerProps {
  workLayerId?:string;
  pairs?:RelationPairs;
  showNodeContentAction?:boolean;
  contentRecordIds?:ReadonlySet<string>;
  recordAppearances?:ReadonlyMap<string,number>;
  onOpenNodeContent?:(recordId:string,renderId:string)=>void;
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
  draggedTitle?:{current:ScreenPositionEntry|undefined};
  onVisibleCount?:(count:number)=>void;
}

interface LabelElement {
  el:HTMLDivElement;
  leader:HTMLDivElement;
  badge?:HTMLButtonElement;
  leadingWidth:number;
  text:HTMLSpanElement;
  sub:HTMLSpanElement;
  record:LabelRecord;
  node:SpatialNode;
  widths:Map<number,{text:string;width:number}>;
}

const MARGIN=8;
// Keep a whole CSS pixel inside the label culling boundary. Fractional
// viewports and projection rounding can land a marker just outside it.
export const EDIT_REVEAL_INSETS={peerInset:MARGIN+1,subjectInset:visualTokens.size.subjectRingPx+1};
const OVERLAP_PADDING=3;
const MIN_INTERVAL_MS=16;
const MAX_INTERVAL_MS=33;
const EDIT_TITLE_INSET=4;
const EDIT_TOPIC_PX=13;
// A narrow but readable column at fit leaves three full glyphs beside
// the selection ring and the same margins used for label collisions.
export const EDIT_TOPIC_GUTTER=3*EDIT_TOPIC_PX+2*TITLE_PADDING_X+
  markerLabelGap(visualTokens.size.subjectRingPx)+EDIT_TITLE_INSET+OVERLAP_PADDING;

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

function measureLabelWidth(element:LabelElement|undefined,text:string,fontSize:number,maxWidth:number,weight=400):number{
  const key=fontSize*1000+weight;
  const cached=element?.widths.get(key);
  if(cached?.text===text)return Math.min(cached.width,maxWidth);
  let width=text.length*fontSize*.62;
  const context=textMeasurement();
  if(context){
    context.font=`${weight} ${fontSize}px ${visualTokens.typography.family}`;
    width=context.measureText(text).width;
  }
  width=Math.max(12,Math.ceil(width)+2*TITLE_PADDING_X+1);
  element?.widths.set(key,{text,width});
  return Math.min(width,maxWidth);
}

const LABEL_MAX_WIDTH_PX=190;
const READING_MAX_WIDTH_PX=300;

function titleHeightFor(fontSize:number,fullWidth:number,titleWidth:number,wrapped:boolean){
  const rows=wrapped?Math.min(3,Math.ceil(fullWidth/Math.max(1,titleWidth-2*TITLE_PADDING_X-fontSize*2))):1;
  return Math.ceil(fontSize*1.3*rows)+2*TITLE_PADDING_Y;
}

/** The new display may not have a DOM label yet. Use the same selected-title
 * metrics as placement, without forcing a synchronous DOM measurement. */
export function selectedTitleMargin(label:string,root:boolean,width:number){
  const fontSize=root?17:15;
  const fullWidth=measureLabelWidth(undefined,label,fontSize,Infinity,600);
  const titleWidth=Math.min(fullWidth,READING_MAX_WIDTH_PX,Math.max(1,width-2*MARGIN));
  const height=titleHeightFor(fontSize,fullWidth,titleWidth,fullWidth>titleWidth);
  return {x:MARGIN+Math.ceil(titleWidth/2),y:MARGIN+markerLabelGap(10)+height};
}

/**
 * DOM label overlay for the spatial canvas.
 *
 * Labels are plain DOM elements (constant screen size) positioned imperatively from the camera projection.
 * Continuous reading uses the configured title throttle. Editing runs on demand
 * against the current geometry, including the final camera or drag position. Priority ordering, greedy overlap
 * suppression, edge avoidance and layer-weight dimming keep the picture readable. Reading titles can wrap
 * to fit; editor topics also get a two-line attempt before falling back to an ellipsis.
 *
 * The component also fills a shared screen-position table, so pointer tooling and verification scripts can
 * address labels without going through React.
 */
export function LabelLayer(props:LabelLayerProps){
  const containerRef=useRef<HTMLDivElement|null>(null);
  const propsRef=useRef(props);
  useLayoutEffect(()=>{propsRef.current=props;});
  const elementsRef=useRef(new Map<string,LabelElement>());
  const budgetRef=useRef(new Map<string,{rect:NonNullable<ReturnType<typeof reserveEditingTopicTitle>>;anchorX:number;anchorY:number;label:string;entityId?:string;layerId:string}>());
  const actionRef=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{props.runtime.requestFrame();},[props.runtime,props.showNodeContentAction,props.contentRecordIds,props.recordAppearances]);

  // The first WebGL frame for this projection may also be its last. Install
  // the matching node and label inputs before it can consume the overlay.
  useLayoutEffect(()=>{
    const container=containerRef.current;
    if(!container)return;
    const {projection,labels}=props;
    const elements=elementsRef.current;
    const renderIds=new Set<string>();
    function makeBadge(renderId:string){
      const badge=document.createElement('button');
      badge.type='button';badge.tabIndex=-1;badge.className='spatial-content-badge';badge.dataset.spatialUi='';badge.title='读正文';
      badge.addEventListener('click',event=>{event.stopPropagation();const item=elementsRef.current.get(renderId);
        if(item?.node.entityId)propsRef.current.onOpenNodeContent?.(item.node.entityId,renderId);});
      container!.appendChild(badge);return badge;
    }
    if(projection&&labels){
      for(const node of projection.nodes){
        const original=labels.get(node.renderId);
        if(!original)continue;
        const hasContent=!!node.entityId&&!!props.contentRecordIds?.has(node.entityId);
        const shared=!!node.entityId&&(props.recordAppearances?.get(node.entityId)??0)>1;
        const entry=props.readingContext&&!props.readingContext.subjectRenderId&&node.layerId===props.readingContext.layerId;
        const leadingWidth=(hasContent?(entry?40:18):0)+(shared?16:0);
        const record=original;
        renderIds.add(node.renderId);
        const existing=elements.get(node.renderId);
        if(existing){
          const old=existing.record;
          existing.el.dataset.content=String(hasContent);
          existing.el.toggleAttribute('data-shared',shared);
          existing.leadingWidth=leadingWidth;
          if(hasContent&&!existing.badge)existing.badge=makeBadge(node.renderId);
          if(!hasContent&&existing.badge){existing.badge.remove();existing.badge=undefined;}
          existing.node=node;
          existing.record=record;
          if(old.kind!==record.kind)existing.el.dataset.kind=record.kind;
          if(old.layerId!==record.layerId)existing.el.dataset.layer=record.layerId;
          if(old.dateLabel!==record.dateLabel)existing.widths.clear();
          if(old.label!==record.label||old.subLabel!==record.subLabel){
            if(old.label!==record.label)existing.text.textContent=record.label;
            if(old.subLabel!==record.subLabel)existing.sub.textContent=record.subLabel??'';
            existing.el.title=record.subLabel?`${record.label} · ${record.subLabel}`:record.label;
            existing.widths.clear();
          }
          continue;
        }
        const el=document.createElement('div');
        const leader=document.createElement('div');
        const badge=hasContent?makeBadge(node.renderId):undefined;
        el.setAttribute('aria-hidden','true');
        Object.assign(leader.style,{position:'absolute',height:'1px',transformOrigin:'0 50%',pointerEvents:'none',display:'none'});
        el.className='spatial-label';
        el.dataset.content=String(hasContent);
        el.toggleAttribute('data-shared',shared);
        el.style.fontFamily=visualTokens.typography.family;
        el.dataset.renderId=node.renderId;
        el.dataset.kind=record.kind;
        el.dataset.layer=record.layerId;
        el.style.whiteSpace='nowrap';
        el.style.padding=`${TITLE_PADDING_Y}px ${TITLE_PADDING_X}px`;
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
        elements.set(node.renderId,{el,leader,badge,leadingWidth,text,sub,record,node,widths:new Map()});
      }
    }
    for(const [renderId,element] of elements){
      if(renderIds.has(renderId))continue;
      element.el.remove();
      element.leader.remove();
      element.badge?.remove();
      elements.delete(renderId);
    }
    props.runtime.requestFrame();
  },[props.projection,props.labels,props.contentRecordIds,props.recordAppearances,
    props.readingContext?.layerId,props.readingContext?.subjectRenderId]);

  // Run after the GL camera and routes. Reading mode throttles title placement;
  // editing sees each requested frame, including the final one after a drag.
  useEffect(()=>{
    const container=containerRef.current;
    if(!container)return;

    const books=canvasButtonGroup(container,'button.spatial-content-badge');
    let lastUpdate=0;

    const update=()=>{
      const current=propsRef.current;
      const {projection,camera,runtime,quality,selectedId,hoveredRenderId}=current;
      const width=container.clientWidth,height=container.clientHeight;
      if(width<=0||height<=0)return;
      const elements=elementsRef.current;
      const table=current.screenPositions.current;
      const reading=current.readingContext??current.adapter?.editAttention;
      const pyramid=reading&&layeredReading(reading.scope);
      const stacked=!!reading&&spatialReading(reading.scope);
      const planes=current.adapter?.readingPlanes;
      const magnification=pyramid&&planes&&camera
        ?readingMagnification(readingStop(planes,reading.layerId).distance,camera.getState()):1;
      const trail=new Set(reading?.trailRenderIds);
      const truncation=Math.min(LABEL_MAX_WIDTH_PX,Math.max(1,width-2*MARGIN));
      const readingWidth=Math.min(READING_MAX_WIDTH_PX,Math.max(1,width-2*MARGIN));
      const minWeight=quality.labelMinWeight;
      const emphasized=runtime.emphasizedIds;
      const layerWeights=runtime.layerWeights;
      const fallbackLayerWeights=new Map((projection?.layers??[]).map(layer=>[layer.id,layer.weightTarget]));
      const frames=runtime.frames;
      const perspective=camera?.camera??null;
      const detailActive=!!projection&&projection.level!=='overview';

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
        peer:boolean;
        editingTopic:boolean;
        previousTopic?:ScreenPositionEntry;
        fontSize:number;
        radius:number;
        wrapped:boolean;
        topicSizes?:TopicTitleSize[];
        fullWidth:number;
        outward?:'left'|'right';
        relaxedVertical?:'above'|'below';
        detail?:string;
        titleWidth:number;
        titleHeight:number;
        width:number;
        height:number;
      }

      // Project every live body once, including nodes without labels. A suppressed
      // name must not make its marker available for another node's title.
      const authored=!!current.adapter?.authoredLayers;
      const currentLayerId=pyramid?reading.layerId:current.adapter?.layers.find(layer=>layer.weightTarget===1)?.id;
      const bodies=new LabelCollisionIndex(1);
      const points=new Map<string,NonNullable<ReturnType<typeof projectToCanvas>>>();
      const lines=new LabelLineIndex(height);
      const foreground=pyramid?new LabelLineIndex(height):undefined;
      // A WebGL ring occupies screen space even when its node is very small.
      // Reserve its outer boundary for every title, including neighbouring labels.
      // Reserve the selection ring in the editable tree before the pointer arrives.
      // The ring then cannot push an otherwise clear title on entry or selection.
      const radiusFor=(node:SpatialNode)=>{
        const size=visualTokens.size;
        const body=node.renderId===current.selectedNodeRenderId?size.nodeSelectedPx:
          size.nodeBasePx*(current.adapter?.visuals.nodeTypes?.[node.visualType]?.size??1);
        return Math.max(body,node.renderId===reading?.subjectRenderId?size.subjectRingPx:
          trail.has(node.renderId)||node.renderId===reading?.previousRenderId||node.renderId===hoveredRenderId?size.previousRingPx:0,
          authored&&!current.readingContext&&!stacked&&node.topic&&node.layerId===currentLayerId?size.subjectRingPx:0);
      };
      let viewportRecords=0;
      if(perspective)for(const node of projection?.nodes??[]){
        const frame=frames.get(node.renderId);
        const point=projectToCanvas(perspective,frame?.position??node.position,width,height);
        if(!point||Math.abs(point.ndcZ)>1)continue;
        points.set(node.renderId,point);
        if(!point.visible||frame&&!frame.visible||node.kind!=='record')continue;
        // Projected visibility uses a small overscan for motion. Count only
        // marker centres inside the actual canvas rectangle in the HUD.
        if(point.x>=0&&point.x<width&&point.y>=0&&point.y<height)viewportRecords++;
        // Reserve the future highlight on every available destination. Adding
        // it on hover would displace neighbouring titles under the next click.
        const destination=reading?.targetRenderIds.has(node.renderId)||reading?.localRenderIds?.has(node.renderId);
        const radius=Math.max(radiusFor(node),destination?visualTokens.size.previousRingPx:0);
        bodies.add({x:point.x-radius,y:point.y-radius,width:2*radius,height:2*radius});
      }
      runtime.viewportRecordCount=current.adapter?.authoredLayers&&perspective?viewportRecords:undefined;
      const addSegment=(a:string,b:string,index=lines)=>{
        const from=points.get(a),to=points.get(b);
        if(from&&to&&frames.get(a)?.visible&&frames.get(b)?.visible)index.add(from,to);
      };
      for(const edge of current.adapter?.semanticGeometry?.edges??projection?.edges??[]){
        addSegment(edge.endpointRenderIds[0],edge.endpointRenderIds[1]);
      }
      // TopicLinkField draws its own curves, outside the semantic edge list.
      if(perspective){
        const segment=(from:{x:number;y:number},to:{x:number;y:number})=>lines.add(from,to);
        for(const node of projection?.nodes??[]){
          const parent=node.topic?.parentRenderId;
          if(!parent)continue;
          const a=frames.get(parent),b=frames.get(node.renderId);
          if(!a?.visible||!b?.visible||Math.min(a.opacity,b.opacity)<.02)continue;
          projectTopicCurve(a.position,b.position,perspective,width,height,projectionScratch,segment);
        }
      }
      const steps=new Map<string,{x:number;y:number}[]>();
      for(const link of [...runtime.readingLinks,...runtime.readingTrail]){
        const id=link.toRenderId;
        const highlighted=trail.has(id)||id===reading?.previousRenderId||id===reading?.nextRenderId||
          id===hoveredRenderId||reading?.relatedRenderIds?.has(id);
        const index=highlighted&&foreground?foreground:lines;
        const start=points.get(link.fromRenderId),target=points.get(id);
        if(!start||!target||!perspective)continue;
        const path=[start];
        for(const waypoint of link.via??[]){
          const point=projectToCanvas(perspective,waypoint,width,height);
          if(point)path.push(point);
        }
        path.push(target);
        for(let i=1;i<path.length;i++)index.add(path[i-1],path[i]);
        if(!pyramid)continue;
        // Direct links run out of the subject. The arrival travelled the
        // other way. Historical segments are already in traversal order.
        if(trail.has(link.fromRenderId))steps.set(link.fromRenderId,path);
        else if(id===reading.previousRenderId)steps.set(id,path.reverse());
        else if(id===reading.nextRenderId)steps.set(link.fromRenderId,path);
      }
      const subject=reading?.subjectRenderId?points.get(reading.subjectRenderId):undefined;
      const overview=authored&&!reading?.subjectRenderId&&
        (elements.size<=5||!!projection&&projection.nodes.filter(node=>node.kind==='record'&&node.layerId===currentLayerId).length<=5);
      const candidates:Candidate[]=[];
      for(const [key,element] of elements){
        const node=element.node;
        const receding=reading?.scope==='overhead'&&node.layerId!==reading.layerId&&
          key!==reading.subjectRenderId&&!reading.targetRenderIds.has(key);
        // Fade the names already on the departing layer without opening new
        // ones or giving them an interactive hit box during the handoff.
        if(receding&&(element.el.dataset.visible!=='true'||!(runtime.overheadFocus.get(node.layerId)?.sharp)))continue;
        const record=element.record;
        const frame=frames.get(node.renderId);
        const entityId=node.entityId;
        const attention=titleAttention(key,node.layerId,reading,frame?.attention);
        const selectedDisplay=reading?.subjectRenderId??current.selectedNodeRenderId;
        const isSelected=authored&&selectedDisplay?key===selectedDisplay:
          attention==='subject'||!!entityId&&!!selectedId&&entityId===selectedId;
        const isHovered=key===hoveredRenderId;
        const isEmphasized=!!entityId&&emphasized.has(entityId);
        const isRelationEndpoint=!!frame?.relationEndpoint;
        const isFocusContext=!!current.focusContextRenderIds?.has(node.renderId);
        const readingTarget=attention==='route'||attention==='local';
        // A temporarily opened layer owns the editing labels. Keep deliberate
        // comparisons and endpoints, without rewriting persistent visibility.
        if(current.workLayerId&&node.layerId!==current.workLayerId&&!isSelected&&!isHovered&&
          !isEmphasized&&!isRelationEndpoint&&!isFocusContext&&!readingTarget)continue;
        const peer=receding||stacked&&node.layerId===reading.layerId;
        const readingContextNode=attention==='context'&&!isSelected&&!isHovered&&!isEmphasized&&!isRelationEndpoint;
        const layerWeight=finite(layerWeights.get(node.layerId)??fallbackLayerWeights.get(node.layerId)??1,1);
        let opacity=clamp(frame?.opacity??1,0,1);
        const visible=receding||(frame?.visible??true);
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
        if(isSelected||isHovered)weight=1;
        else if(readingTarget)weight=Math.min(Math.max(weight,READING_TARGET_LABEL_WEIGHT),.8);
        else if(peer)weight=subject?.visible ? clamp(.68+.16*(magnification-1),.68,.84) : 1;
        else if(stacked&&readingContextNode)weight=pyramid ? (subject?.visible ? .56 : .7) : .37;
        else if(readingContextNode){
          // Colour contrast is independent from line opacity. Faint lines can
          // recede further than text while names remain readable on hover.
          weight=frame?.editingPeer
            ?editingPeerLabelWeight(frame?.weight??1,layerWeight):.43*clamp(frame?.weight??1,0,1);
        }
        const candidateMinWeight=readingContextNode?Math.min(minWeight,READING_CONTEXT_LABEL_MIN_WEIGHT):minWeight;
        if(!isSelected&&!isHovered&&!isEmphasized&&!anchorKeep&&!isRelationEndpoint){
          if(!visible)continue;
          if(frame&&frame.weight===0)continue;
          if(weight<candidateMinWeight)continue;
        }
        const projected=points.get(node.renderId);
        if(!projected?.visible)continue;
        const outside=projected.x<MARGIN||projected.x>width-MARGIN||projected.y<MARGIN||projected.y>height-MARGIN;
        if(outside&&!isSelected&&!isHovered&&!isEmphasized)continue;
        const anchorX=projected.x,anchorY=projected.y;
        let priority=record.priority;
        if(isSelected)priority+=4000;
        if(isRelationEndpoint)priority+=440;
        if(isHovered)priority+=1500;
        if(isEmphasized)priority+=300;
        if(node.state==='related')priority+=120;
        if(node.semanticLevel>0)priority+=10;
        // Reading targets win label collisions; unrelated text yields to the current layer.
        if(key===reading?.previousRenderId)priority+=700;
        else if(trail.has(key))priority+=650;
        else if(key===reading?.nextRenderId)priority+=600;
        else if(reading?.relatedRenderIds?.has(key))priority+=550;
        if(readingTarget)priority+=attention==='route'?460:350;
        else if(peer){
          // Nearby siblings remain discoverable when the subject changes.
          // Projected distance is independent of node insertion order.
          const distance=subject?(pyramid?peerDistance:Math.hypot)(anchorX-subject.x,anchorY-subject.y):0;
          priority+=110+150/(1+distance/32);
        }else if(readingContextNode&&!isSelected&&!isHovered)priority-=120;
        priority+=weight*20;
        if(readingContextNode)weight=contextTitleWeight(weight,frame?.weight??1,layerWeight,node.layerId,
          current.readingContext,current.adapter?.editAttention);
        // Keep the same type metrics under the pointer. Colour and a keyline
        // carry hover, so hovering a title cannot move it out from under a click.
        const root=!!node.topic&&!node.topic.parentRenderId;
        const editingTopic=authored&&!current.readingContext&&!stacked&&!!node.topic&&node.layerId===currentLayerId;
        const fontSize=root?17:editingTopic?EDIT_TOPIC_PX:isSelected?15:overview&&(!stacked||peer)?14:isRelationEndpoint||readingTarget||authored&&!current.readingContext&&node.layerId===currentLayerId?13:12;
        const strip=current.pairs?.nodes.get(key);
        const reserved=element.leadingWidth+(strip?.width??0);
        const fullWidth=measureLabelWidth(element,record.label,fontSize,Infinity,(isSelected&&!editingTopic)||root?600:400)+reserved;
        const parent=authored&&!current.readingContext&&!isFocusContext&&!isRelationEndpoint&&
          node.layerId===currentLayerId&&node.topic?.parentRenderId&&!node.topic.childCount
          ?points.get(node.topic.parentRenderId):undefined;
        const side=parent&&fullWidth-reserved>fontSize*6&&Math.abs(anchorX-parent.x)>fontSize?(anchorX<parent.x?'left':'right'):undefined;
        const allowWrapping=!!reading||isSelected||readingTarget||isHovered;
        const topicWidth=editingTopicTitleWidth({authored,reading:!!current.readingContext,topic:!!node.topic,
          active:!editingTopic&&(isSelected||readingTarget||isRelationEndpoint||isFocusContext),
          layerId:node.layerId,currentLayerId,fullWidth,singleWidth:truncation,maxWidth:readingWidth,fontSize});
        const titleWidth=topicWidth??Math.min(fullWidth,allowWrapping?readingWidth:truncation);
        const wrapped=topicWidth!==undefined||allowWrapping&&fullWidth>titleWidth;
        const titleHeight=Math.max(titleHeightFor(fontSize,fullWidth-reserved,Math.max(1,titleWidth-reserved),wrapped),
          strip?strip.height+2*TITLE_PADDING_Y:0);
        const detail=node.topic?.collapsed?'已折叠 · '+node.topic.foldedCount:pyramid?readingDate(record,magnification,isSelected,peer)
          :!authored&&isSelected?record.subLabel:undefined;
        const detailWidth=detail?measureLabelWidth(element,detail,pyramid?11:10,Infinity)+reserved:0;
        // Never abbreviate a date or drop its uncertainty to fit a title.
        const showDetail=!!detail&&(!pyramid||detailWidth<=truncation);
        const measured=showDetail?Math.max(titleWidth,Math.min(truncation,detailWidth)):titleWidth;
        const labelHeight=titleHeight+(showDetail?(pyramid?16:14):0);
        const topicSizes=authored&&node.topic&&!stacked&&node.layerId===currentLayerId
          ?topicTitleSizes(fullWidth,2*TITLE_PADDING_X+reserved,fontSize,readingWidth,showDetail?14:0,topicWidth,
            editingTopic?record.label:undefined):undefined;
        // The compact and wrapped candidates replace the measured box. Keep
        // the full folded count on its own line even for a one-glyph title.
        if(showDetail&&topicSizes)for(const size of topicSizes)size.width=Math.max(size.width,detailWidth);
        if(strip&&topicSizes){
          // A many-row block has fewer nearby slots than a single line.
          // Place it before its siblings, below active and selected records.
          if(strip.height>markHeight)priority+=1;
          for(const size of topicSizes)
            size.height=Math.max(size.height,strip.height+2*TITLE_PADDING_Y+(showDetail?14:0));
        }
        if(side&&parent&&topicSizes){
          const outer=topicSideWidth(anchorX,parent.x,width,markerLabelGap(radiusFor(node)),fontSize,readingWidth);
          // A wider, single-line box remains available when the outside
          // channel is too tight. Never prefer an abbreviation to a full title.
          // A full title above or below its anchor is preferable to a
          // three-row sliver at the outside edge, even when that sliver fits.
          const rank=(size:TopicTitleSize)=>size.truncated?10:(size.rows-1)*2+Number(size.width>outer);
          topicSizes.sort((a,b)=>rank(a)-rank(b));
        }
        candidates.push({
          key,element,node,record,priority,weight,anchorX,anchorY,ndcZ:projected.ndcZ,outward:side,
          relaxedVertical:side&&parent?(anchorY>parent.y+fontSize?'below':'above'):undefined,
          selected:isSelected,hovered:isHovered,emphasized:isEmphasized,relationEndpoint:isRelationEndpoint,
          readingTarget,peer,editingTopic,previousTopic:editingTopic?table.get(key):undefined,fontSize,wrapped,titleWidth,titleHeight,width:measured,height:labelHeight,
          radius:radiusFor(node),topicSizes,fullWidth,...(showDetail&&{detail}),
        });
      }
      candidates.sort((left,right)=>{
        if(right.priority!==left.priority)return right.priority-left.priority;
        // Equal-priority landmarks follow the author's order. A small change of
        // pitch must not replace them with the frontmost row of every plane.
        if(!pyramid&&left.ndcZ!==right.ndcZ)return left.ndcZ-right.ndcZ;
        return (right.node.priority??0)-(left.node.priority??0);
      });

      const occupied=new LabelCollisionIndex(OVERLAP_PADDING);
      for(const rect of controlRects(container,false))occupied.add(rect);
      // Every title belongs to a projected plane. Hide a caption when orbit
      // or zoom leaves no clear margin, never cover a record to keep it.
      const rules:{el:HTMLElement;x:number;y:number;end:number}[]=[];
      if(planes&&perspective){
        for(const el of container.querySelectorAll<HTMLElement>('[data-reading-plane]')){
          const plane=planes[Number(el.dataset.readingPlane)];
          const corner=plane&&projectToCanvas(perspective,plane.corners[0],width,height);
          const left=12,tw=el.offsetWidth;
          let visible=false;
          if(corner?.visible&&tw>0&&tw<=width*.3){
            const beside=corner.x>left+tw+22;
            const y=corner.y-(beside?0:15);
            const bounds={x:left,y:y-10,width:tw,height:20};
            if(y>14&&y<height-14&&!bodies.collides(bounds)&&!occupied.collides(bounds)){
              occupied.add(bounds);visible=true;
              el.style.transform='translateY('+Math.round(y-10)+'px)';
              rules.push({el,x:left+tw+7,y:Math.round(y),end:corner.x-4});
            }
          }
          el.style.visibility=visible?'visible':'hidden';
        }
      }
      const space={width,height,occupied,bodies,lines,foreground};
      const action=actionRef.current;
      let actionRect:ReturnType<typeof placeReadAction>;
      const reserveAction=(entry:ScreenPositionEntry|undefined)=>{
        if(!action||!current.showNodeContentAction||!entry?.visible||!entry.entityId||!current.onOpenNodeContent)return;
        actionRect=placeReadAction(entry,space);
        if(!actionRect)return;
        occupied.add(actionRect);
        const label=current.contentRecordIds?.has(entry.entityId)?'读正文':'查看详情';
        if(action.textContent!==label)action.textContent=label;
      };
      const markers=new LabelCollisionIndex(0);
      let visibleCount=0;
      const held=current.draggedTitle?.current;
      const lastHover=hoveredRenderId?table.get(hoveredRenderId):undefined;
      const focusingRoute=hoveredRenderId&&reading?.targetRenderIds.has(hoveredRenderId);
      const previousCount=table.size;
      table.clear();
      const placedKeys=new Set<string>();
      // Give every ordinary editing title its compact-first space before
      // relocating crossed labels. A relocation may use only unreserved
      // space, so an early large box cannot hide a later title.
      const reservations=new Map<string,NonNullable<ReturnType<typeof reserveEditingTopicTitle>>>();
      const budgetMode=!!(authored&&!current.readingContext&&!stacked&&candidates.length&&candidates.every(c=>c.editingTopic&&!current.pairs?.nodes.get(c.key)));
      // In a map with endpoint numbers, the title and its strip share one
      // rectangle. A priority change alone must not dislodge an already full
      // title that could not avoid a line. Re-evaluate when a marker moves.
      const sameAnchors=!budgetMode&&!held&&authored&&!current.readingContext&&!stacked&&candidates.length===previousCount&&
        candidates.every(c=>c.previousTopic&&c.previousTopic.entityId===c.node.entityId&&c.previousTopic.layerId===c.node.layerId&&
          Math.abs(c.previousTopic.anchorX-c.anchorX)<.5&&Math.abs(c.previousTopic.anchorY-c.anchorY)<.5);
      if(budgetMode){
        const baseSpace={...space,lines:new LabelLineIndex(height),foreground:undefined};
        const baseMarkers=new LabelCollisionIndex(0);
        const nextBudget=new Map<string,{rect:NonNullable<ReturnType<typeof reserveEditingTopicTitle>>;anchorX:number;anchorY:number;label:string;entityId?:string;layerId:string}>();
        for(const candidate of candidates){
          const anchor={x:candidate.anchorX-2,y:candidate.anchorY-2,width:4,height:4};
          if(baseMarkers.collides(anchor)||!candidate.topicSizes?.length)continue;
          const extra=2*TITLE_PADDING_X+candidate.element.leadingWidth,ink=candidate.fullWidth-extra;
          // A shortened hit target is stable during hover. On selection, give
          // the full title its first choice before reserving its neighbours.
          const sizes=candidate.selected?candidate.topicSizes.filter(size=>!size.truncated):
            candidate.topicSizes.filter(size=>size.rows<=3&&(size.rows!==3||ink>=3*1.75*candidate.fontSize));
          if(!sizes.length)continue;
          const previous=candidate.previousTopic,active=candidate.selected||candidate.hovered,budget=budgetRef.current.get(candidate.key);
          const pinned=active&&previous?.visible&&(!candidate.selected||!previous.titleTruncated)&&previous.entityId===candidate.node.entityId&&previous.layerId===candidate.node.layerId&&
            Math.abs(previous.anchorX-candidate.anchorX)<.5&&Math.abs(previous.anchorY-candidate.anchorY)<.5?previous:
            budget&&!budget.rect.truncated&&budget.label===candidate.record.label&&budget.entityId===candidate.node.entityId&&
            budget.layerId===candidate.node.layerId&&Math.abs(budget.anchorX-candidate.anchorX)<.5&&
            Math.abs(budget.anchorY-candidate.anchorY)<.5?budget.rect.rect:undefined;
          const near={pinned,stacked,inset:EDIT_TITLE_INSET,searchRows:true,anchorX:candidate.anchorX,anchorY:candidate.anchorY,
            width:candidate.width,height:candidate.height,preferred:candidate.outward??candidate.node.labelPlacement,
            important:true,active:!candidate.selected&&(active||!!overview),gap:markerLabelGap(candidate.radius)};
          let placed=reserveEditingTopicTitle(near,baseSpace,sizes);
          if(candidate.relaxedVertical&&placed)placed=relaxEditingTopicTitle(near,baseSpace,sizes,placed,candidate.relaxedVertical);
          if(!placed)continue;
          reservations.set(candidate.key,placed);occupied.add(placed.rect);baseMarkers.add(anchor);
          nextBudget.set(candidate.key,{rect:placed,anchorX:candidate.anchorX,anchorY:candidate.anchorY,label:candidate.record.label,
            entityId:candidate.node.entityId,layerId:candidate.node.layerId});
        }
        budgetRef.current=nextBudget;
      }else budgetRef.current.clear();
      // Measure title density per plane in CSS pixels. Foreground titles always
      // get a placement attempt and only successful placements use space. The
      // remaining width admits landmarks without filling every distant plane.
      const remaining=pyramid?new Map<string,number>():undefined;
      const topicCapacity=pyramid?planes?.find(plane=>plane.id===currentLayerId)?.topicTitleCapacity:undefined;
      for(const candidate of candidates){
        const reservation=reservations.get(candidate.key);
        if(reservation)occupied.remove(reservation.rect);
        const anchor={x:candidate.anchorX-2,y:candidate.anchorY-2,width:4,height:4};
        const active=candidate.selected||candidate.hovered;
        const layer=candidate.node.layerId;
        const allowance=remaining?.get(layer)??titleAllowance(width,candidate.peer,magnification,topicCapacity);
        const sparse=pyramid&&allowance<=0&&!active&&!candidate.relationEndpoint&&!candidate.readingTarget&&
          !candidate.emphasized&&!(candidate.peer&&overview);
        const important=active||candidate.relationEndpoint||candidate.readingTarget||candidate.peer||!stacked&&overview;
        const previousTopic=candidate.previousTopic;
        const stableTopic=previousTopic?.visible&&!previousTopic.titleTruncated&&previousTopic.entityId===candidate.node.entityId&&
          previousTopic.layerId===layer&&Math.abs(previousTopic.anchorX-candidate.anchorX)<.5&&
          Math.abs(previousTopic.anchorY-candidate.anchorY)<.5&&(candidate.selected||sameAnchors&&previousTopic.overLine||
          !lines.crosses(previousTopic)&&!foreground?.crosses(previousTopic))?previousTopic:undefined;
        const pinned=held&&held.renderId===candidate.key&&held.entityId===candidate.node.entityId&&held.layerId===layer
          ?draggedTitleRect(held,candidate)
          :candidate.hovered&&!candidate.selected&&lastHover?.visible&&
          Math.abs(lastHover.anchorX-candidate.anchorX)<.5&&Math.abs(lastHover.anchorY-candidate.anchorY)<.5?lastHover:stableTopic;
        const placement={
          pinned,stacked,searchRows:active||candidate.readingTarget,
          anchorX:candidate.anchorX,anchorY:candidate.anchorY,width:candidate.width,height:candidate.height,
          preferred:candidate.outward??candidate.node.labelPlacement,important,active:active||!stacked&&!!overview,
          gap:markerLabelGap(candidate.radius),
        };
        const compact=candidate.detail&&pyramid?{width:candidate.titleWidth,height:candidate.titleHeight}:undefined;
        // The first pass leaves out tall wraps. Try those in unclaimed
        // space after reserving every other marker's preferred title.
        const blocked=sparse||markers.collides(anchor);
        let strip=current.pairs?.nodes.get(candidate.key);
        const sizes=budgetMode&&!reservation&&!candidate.selected?candidate.topicSizes?.filter(size=>size.rows>=3):candidate.topicSizes;
        const preferRow=candidate.editingTopic&&!strip&&(!candidate.node.topic?.parentRenderId||
          !!candidate.relaxedVertical&&candidate.selected);
        const near={...placement,inset:EDIT_TITLE_INSET,important:true,searchRows:!strip&&!reservation,
          boundedSearch:!!reservation,preferSingleRow:preferRow,preferComplete:candidate.editingTopic&&candidate.selected};
        const initialStrip=strip;
        const belowSizes=(keys:KeyStrip)=>{
          if(!initialStrip||!sizes||candidate.detail)return [];
          const extra=2*TITLE_PADDING_X+candidate.element.leadingWidth;
          return topicTitleSizes(candidate.fullWidth-initialStrip.width,extra,candidate.fontSize,readingWidth,0)
            .filter(size=>!size.truncated)
            .map(size=>({...size,width:Math.max(size.width,keys.width+2*TITLE_PADDING_X),
              height:size.height+keys.height+2})).filter(size=>size.width<=readingWidth);
        };
        // A complete title with keys below has a different height from the
        // normal candidates. Retain that exact box before searching anew.
        let topicPlacement:ReturnType<typeof placeEditingTopicTitle>;
        if(!blocked&&strip&&pinned&&pinned===previousTopic&&previousTopic?.keyStrip?.placement==='below'){
          const prior=previousTopic.keyStrip;
          const keys=[strip,...strip.alternatives??[]].find(k=>k.width===prior.width&&k.height===prior.height);
          const size=keys&&belowSizes(keys).find(s=>s.width===pinned.width&&s.height===pinned.height);
          const retained=size&&placeEditingTopicTitle(near,space,size,[size]);
          if(keys&&retained&&retained.rect.x===pinned.x&&retained.rect.y===pinned.y){
            topicPlacement=retained;strip={...keys,placement:'below'};
          }
        }
        if(!blocked&&reservation&&(!preferRow||reservation.rows===1)&&!space.lines.crosses(reservation.rect)&&!space.foreground?.crosses(reservation.rect))topicPlacement=reservation;
        topicPlacement??=!blocked&&sizes?.length?placeEditingTopicTitle(near,space,sizes[0],sizes):undefined;
        if(candidate.editingTopic&&candidate.relaxedVertical&&!strip&&sizes&&topicPlacement){
          topicPlacement=relaxEditingTopicTitle(near,space,sizes,topicPlacement,candidate.relaxedVertical);
        }
        const retainedPin=pinned&&topicPlacement?.rect.x===pinned.x&&topicPlacement.rect.y===pinned.y&&
          topicPlacement.rect.width===pinned.width&&topicPlacement.rect.height===pinned.height;
        if(reservation&&!retainedPin&&(!topicPlacement||space.lines.crosses(topicPlacement.rect)||space.foreground?.crosses(topicPlacement.rect)||
          topicPlacement.truncated&&!reservation.truncated))topicPlacement=reservation;
        // Keep a truncated title under the pointer until hover ends.
        const keepHoveredAbbreviation=candidate.hovered&&!candidate.selected&&pinned===lastHover&&
          !!lastHover?.titleTruncated&&!!topicPlacement?.truncated;
        // Even a single key can make a short title too wide. Put it below
        // the complete title when that reserved block fits.
        if(!blocked&&strip&&sizes&&(!topicPlacement||topicPlacement.truncated)&&!candidate.detail&&!keepHoveredAbbreviation){
          for(const keys of [strip,...strip.alternatives??[]]){
            const below=belowSizes(keys);
            if(!below.length)continue;
            const alternate=placeEditingTopicTitle({...near,active:false,searchRows:true},space,below[0],below);
            if(alternate){topicPlacement=alternate;strip={...keys,placement:'below'};break;}
          }
        }
        // Keep the title even when the complete block will not fit. The
        // edge pass can still put numbers alongside the title or its marker.
        if(!blocked&&sizes&&!topicPlacement&&strip){
          const extra=2*TITLE_PADDING_X+candidate.element.leadingWidth;
          const plain=topicTitleSizes(candidate.fullWidth-strip.width,extra,candidate.fontSize,
            readingWidth,candidate.detail?14:0);
          if(plain.length)topicPlacement=placeEditingTopicTitle({...near,searchRows:true},space,plain[0],plain);
          strip=undefined;
        }
        if(!blocked&&candidate.editingTopic&&!initialStrip&&candidate.topicSizes&&
          (!topicPlacement||topicPlacement.truncated)&&!keepHoveredAbbreviation&&!held){
          topicPlacement=fitEditingTopicGap(near,space,candidate.topicSizes)??topicPlacement;
        }
        const available=blocked?undefined:sizes?topicPlacement?.rect:placeNodeTitle(placement,space,compact);
        const rect=available??{x:candidate.anchorX,y:candidate.anchorY,width:candidate.width,height:candidate.height};
        const optical=reading?.scope==='overhead'&&!candidate.selected&&!reading.targetRenderIds.has(candidate.key)
          ? runtime.overheadFocus.get(layer)?.sharp??1 : 1;
        const allowed=!!available&&optical>0;
        table.set(candidate.key,{
          renderId:candidate.key,keyStrip:strip,titleTruncated:topicPlacement?.truncated,
          overLine:!budgetMode&&candidate.editingTopic&&allowed&&lines.crosses(rect),
          entityId:candidate.node.entityId,
          x:rect.x,y:rect.y,width:rect.width,height:rect.height,
          anchorX:candidate.anchorX,anchorY:candidate.anchorY,markerRadius:candidate.radius,
          visible:allowed&&(reading?.scope!=='overhead'||!!frames.get(candidate.key)?.visible),priority:candidate.priority,
          layerId:candidate.record.layerId,kind:candidate.record.kind,relationEndpoint:candidate.relationEndpoint,
        });
        const {el,sub}=candidate.element;
        const collision=String(!available);
        if(el.dataset.collision!==collision)el.dataset.collision=collision;
        if(!allowed)continue;
        visibleCount++;
        remaining?.set(layer,allowance-Math.max(rect.width,titleCellWidth)-2*OVERLAP_PADDING);
        occupied.add(rect);
        // A reader's selected title and its action take priority over
        // background titles. Editing retains the existing title budget.
        if(current.readingContext&&candidate.key===current.selectedNodeRenderId)reserveAction(table.get(candidate.key));
        markers.add(anchor);
        placedKeys.add(candidate.key);
        if(el.style.display!=='block')el.style.display='block';
        if(el.dataset.visible!=='true')el.dataset.visible='true';
        const transform=`translate3d(${rect.x}px, ${rect.y}px, 0)`;
        if(el.style.transform!==transform)el.style.transform=transform;
        const badge=candidate.element.badge;
        const leftPadding=(TITLE_PADDING_X+candidate.element.leadingWidth)+'px';
        if(el.style.paddingLeft!==leftPadding)el.style.paddingLeft=leftPadding;
        const rightPadding=(TITLE_PADDING_X+(strip?.placement==='below'?0:strip?.width??0))+'px';
        if(el.style.paddingRight!==rightPadding)el.style.paddingRight=rightPadding;
        el.classList.toggle('has-relation-keys',!!strip);
        if(badge&&candidate.node.entityId&&current.contentRecordIds?.has(candidate.node.entityId)&&current.onOpenNodeContent&&
          (reading?.scope!=='overhead'||!!frames.get(candidate.key)?.visible)){
          if(badge.style.display!=='block')badge.style.display='block';badge.style.transform=`translate3d(${rect.x}px,${rect.y}px,0)`;
          books.visible(badge,candidate.selected||!!current.readingContext&&layer===reading?.layerId);
          const label=`读取 ${candidate.record.label} 的正文、笔记或引文`;
          if(badge.getAttribute('aria-label')!==label)badge.setAttribute('aria-label',label);
          // Give the opening plane a distinct, directly actionable book icon.
          const entry=!!current.readingContext&&!reading?.subjectRenderId&&layer===reading?.layerId;
          badge.toggleAttribute('data-reading-entry',entry);
          badge.toggleAttribute('data-reading-selected',!entry&&candidate.selected&&!!current.showNodeContentAction);
          el.toggleAttribute('data-reading-entry',entry);
        }else{
          if(el.hasAttribute('data-reading-entry'))el.removeAttribute('data-reading-entry');
          if(badge)badge.style.display='none';
        }
        const leader=candidate.element.leader;
        const fromX=clamp(candidate.anchorX,rect.x,rect.x+rect.width),fromY=clamp(candidate.anchorY,rect.y,rect.y+rect.height);
        const dx=candidate.anchorX-fromX,dy=candidate.anchorY-fromY,length=Math.hypot(dx,dy);
        const freeLength=length-candidate.radius;
        if(freeLength>8){
          const role=!stacked?'':candidate.selected?'subject':candidate.hovered?'hover':
            trail.has(candidate.key)?'trail':candidate.key===reading?.nextRenderId?'next':
            reading?.relatedRenderIds?.has(candidate.key)?'related':candidate.readingTarget?'route':'peer';
          if(leader.dataset.titleLeader!==role)leader.dataset.titleLeader=role;
          leader.style.display='block';leader.style.width=`${freeLength.toFixed(1)}px`;
          leader.style.transform=`translate3d(${fromX.toFixed(1)}px,${fromY.toFixed(1)}px,0) rotate(${Math.atan2(dy,dx)}rad)`;
        }else leader.style.display='none';
        const opacityScale=candidate.selected?1.15:candidate.hovered?1.08:candidate.readingTarget?1.23:candidate.emphasized?1.05:.95;
        const onTrail=trail.has(candidate.key);
        const fade=focusingRoute&&candidate.readingTarget&&!active&&!onTrail&&candidate.key!==reading?.previousRenderId ? .63 : 1;
        const opacity=(clamp(candidate.weight*opacityScale*fade,0,1)*optical).toFixed(3);
        leader.style.opacity=optical<1?String(optical):'';
        if(el.style.opacity===''||Number(el.style.opacity)!==Number(opacity))el.style.opacity=opacity;
        const foregroundBlur=authored||candidate.node.semanticLevel>0||candidate.relationEndpoint||current.focusContextRenderIds?.has(candidate.key)?0:Math.max(0,(.6-(layerWeights.get(candidate.node.layerId)??1))*3.2);
        const filter=foregroundBlur>.05?`blur(${foregroundBlur.toFixed(2)}px)`:'';
        if(el.style.filter!==filter)el.style.filter=filter;
        const boxWidth=`${rect.width}px`,boxHeight=`${rect.height}px`;
        if(el.style.width!==boxWidth)el.style.width=boxWidth;
        if(el.style.height!==boxHeight)el.style.height=boxHeight;
        const wrap=(topicPlacement?.wrapped??candidate.wrapped)?'normal':'nowrap';
        if(el.style.whiteSpace!==wrap)el.style.whiteSpace=wrap;
        const rows=topicPlacement?.rows;
        // A many-row number block should not make the title appear to
        // belong to the row above. Centre its text against the marker.
        const spare=strip&&strip.placement!=='below'&&rows?Math.max(0,strip.height-Math.ceil(candidate.fontSize*1.3*rows)):0;
        const topPadding=(TITLE_PADDING_Y+Math.floor(spare/2))+'px';
        if(el.style.paddingTop!==topPadding)el.style.paddingTop=topPadding;
        const clampLines=rows&&rows>1?String(rows):'';
        if(candidate.element.text.style.webkitLineClamp!==clampLines){
          candidate.element.text.style.webkitLineClamp=clampLines;
          candidate.element.text.classList.toggle('wrapped',!!clampLines);
        }
        const hover=String(candidate.hovered&&!candidate.selected);
        if(el.dataset.hovered!==hover)el.dataset.hovered=hover;
        const path=String(onTrail);
        if(el.dataset.readingTrail!==path)el.dataset.readingTrail=path;
        const related=String(!!reading?.relatedRenderIds?.has(candidate.key));
        if(el.dataset.readingRelated!==related)el.dataset.readingRelated=related;
        const previous=String(candidate.key===reading?.previousRenderId);
        if(el.dataset.readingPrevious!==previous)el.dataset.readingPrevious=previous;
        const next=String(candidate.key===reading?.nextRenderId);
        if(el.dataset.readingNext!==next)el.dataset.readingNext=next;
        const target=String(candidate.readingTarget);
        if(el.dataset.readingTarget!==target)el.dataset.readingTarget=target;
        const selected=candidate.selected?'true':'false';
        if(el.dataset.selected!==selected)el.dataset.selected=selected;
        const state=candidate.selected?'selected':
          current.adapter?.authoredLayers&&current.selectedNodeRenderId&&candidate.node.state==='selected'?'default':candidate.node.state;
        if(el.dataset.state!==state)el.dataset.state=state;
        const isEmphasized=candidate.emphasized?'true':'false';
        if(el.dataset.emphasized!==isEmphasized)el.dataset.emphasized=isEmphasized;
        const relationEndpoint=String(candidate.relationEndpoint);
        if(el.dataset.relationEndpoint!==relationEndpoint)el.dataset.relationEndpoint=relationEndpoint;
        const editTopic=String(candidate.editingTopic);
        if(el.dataset.editTopic!==editTopic)el.dataset.editTopic=editTopic;
        const topic=candidate.node.topic;
        if(topic){
          const role=topic.parentRenderId?(topic.childCount?'branch':'leaf'):'root';
          if(el.dataset.topic!==role)el.dataset.topic=role;
        }else if(el.dataset.topic)delete el.dataset.topic;
        const fontSize=`${candidate.fontSize}px`;
        if(el.style.fontSize!==fontSize)el.style.fontSize=fontSize;
        const titleHeight=rows?Math.max(Math.ceil(candidate.fontSize*1.3*rows),strip?.height??0)+2*TITLE_PADDING_Y:candidate.titleHeight;
        const showDetail=rect.height>titleHeight&&candidate.detail;
        if(showDetail&&sub.textContent!==showDetail)sub.textContent=showDetail;
        const subDisplay=showDetail?'block':'none';
        if(sub.style.display!==subDisplay)sub.style.display=subDisplay;
        const zIndex=String(10+Math.round(candidate.priority));
        if(el.style.zIndex!==zIndex)el.style.zIndex=zIndex;
      }
      // Hide labels that were filtered out this frame (faded layers, context suppression, overlap).
      for(const [key,element] of elements){
        if(placedKeys.has(key))continue;
        if(element.badge)element.badge.style.display='none';
        // A label can leave the viewport before its selection changes.
        if(element.el.style.display!=='none'){
          const data=element.el.dataset;
          data.selected=data.hovered=data.readingTrail=data.readingPrevious=data.readingRelated=data.readingNext=data.readingTarget='false';
          element.el.style.display='none';
          element.leader.style.display='none';
          element.el.dataset.visible='false';
          element.el.style.opacity='0';
        }
      }
      books.commit();
      if(!current.readingContext&&current.selectedNodeRenderId)reserveAction(table.get(current.selectedNodeRenderId));
      if(action){
        const display=actionRect?'block':'none';
        if(action.style.display!==display)action.style.display=display;
        if(actionRect)action.style.transform=`translate3d(${actionRect.x}px,${actionRect.y}px,0)`;
      }
      for(const el of container.querySelectorAll<HTMLElement>('[data-reading-step]')){
        const path=steps.get(el.dataset.readingStep!);
        const cue=path&&stepDirection(path,space);
        el.hidden=!cue;
        if(!cue)continue;
        occupied.add(cue.box);
        el.style.transform=`translate(${cue.x}px,${cue.y}px) rotate(${cue.angle}rad)`;
      }
      for(const {el,x,y,end} of rules){
        const width=planeRuleWidth(x,y,end,space)+'px';
        if(el.style.getPropertyValue('--rule')!==width)el.style.setProperty('--rule',width);
      }
      runtime.metrics.labels=visibleCount;
      current.onVisibleCount?.(visibleCount);
    };

    const detach=props.runtime.overlays.register('titles',(now,continuous)=>{
      const interval=clamp(finite(propsRef.current.motion.labelThrottleMs,33),MIN_INTERVAL_MS,MAX_INTERVAL_MS);
      if(!continuous||now-lastUpdate>=interval){
        lastUpdate=now;
        try{update();}catch{/* labels must never break the canvas */}
      }
    });
    // Labels deliberately have pointer-events:none. Use the canvas picker
    // and the actual clipped text instead of a native title hit target.
    const hint=document.createElement('div');
    hint.dataset.fullTitle='';
    hint.setAttribute('aria-hidden','true');
    const detachHint=props.runtime.overlays.register('hint',()=>{
      const {hoveredRenderId:id,screenPositions}=propsRef.current;
      const label=id&&elementsRef.current.get(id),rect=id&&screenPositions.current.get(id);
      if(label&&rect){
        const {text,el,record}=label;
        if(!rect.visible){
          showHint(container,hint,record.label,{x:rect.anchorX-10,y:rect.anchorY-10,width:20,height:20},screenPositions.current);
          return;
        }
        if(el.scrollWidth>el.clientWidth||el.scrollHeight>el.clientHeight||
          text.scrollWidth>text.clientWidth||text.scrollHeight>text.clientHeight){
          showHint(container,hint,record.label,rect,screenPositions.current);
          return;
        }
      }
      hint.remove();
    });
    props.runtime.requestFrame();
    return ()=>{
      books.dispose();
      detachHint();
      hint.remove();
      detach();
      container.textContent='';
      elementsRef.current.clear();
      propsRef.current.screenPositions.current.clear();
      propsRef.current.runtime.metrics.labels=0;
      propsRef.current.runtime.viewportRecordCount=undefined;
    };
  },[]);

  return <div
    className="spatial-labels" role="group" aria-label="画布记录" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End"
    data-reading-scope={props.readingContext?.scope}
    ref={containerRef}
    data-spatial-label-layer="1"
    style={{position:'absolute',inset:0,pointerEvents:'none',overflow:'hidden',zIndex:2}}
  >
    <button ref={actionRef} type="button" data-spatial-ui className="spatial-read-action"
      onClick={event=>{event.stopPropagation();
        const entry=props.selectedNodeRenderId?props.screenPositions.current.get(props.selectedNodeRenderId):undefined;
        if(entry?.entityId)props.onOpenNodeContent?.(entry.entityId,entry.renderId);}}>查看详情</button>
    {props.readingContext&&layeredReading(props.readingContext.scope)&&<>
      {props.readingContext.trailRenderIds?.map(id=><i key={id} data-reading-step={id} hidden/>)}
      {props.readingContext.nextRenderId&&props.readingContext.subjectRenderId&&
        <i data-reading-step={props.readingContext.subjectRenderId} data-forward hidden/>}
    </>}
    {props.readingContext?.scope!=='overhead'&&props.adapter?.readingPlanes?.map((plane,index)=>
      <span aria-hidden="true" className="reading-plane-title" key={plane.id} data-reading-plane={index}
        data-current={props.readingContext?.layerId===plane.id}>
        {props.adapter?.spatialConfig.layers.find(item=>item.id===plane.id)?.label}
      </span>)}
  </div>;
}
