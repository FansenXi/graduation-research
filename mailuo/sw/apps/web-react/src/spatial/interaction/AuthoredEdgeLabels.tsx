import {projectTopicCurve} from '../scene/topic-curves.js';
import {useEffect,useRef} from 'react';
import {canvasButtonGroup} from './canvas-button-group.js';
import {Vector3,type Camera} from 'three';
import type {AuthoredEdgeFieldHandle} from '../scene/AuthoredEdgeField.js';
import {LabelCollisionIndex,type LabelRect} from './label-collision.js';
import {controlRects,LabelLineIndex,placeNodeTitle,placeParticipantRole} from './label-placement.js';
import {placeCrowdedCaptions,suppressBackgroundCaption,type CaptionPlacement} from './relation-captions.js';
import './relation-captions.css';
import type {SemanticGeometry} from '../../authored-edge-semantics.js';
import type {RelationPairs} from './relation-pairs.js';
import {linkMarkLayer,markCaption} from './relation-mark-layer.js';
import {placeLinkEnds} from './relation-marks.js';
import {captionTrace} from './relation-trace.js';
import type {LabelRecord} from '../contracts.js';
import {placeEdgeLabels,type EdgeLabelPlacement} from './edge-label-placement.js';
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
  /** Current reading subject in every reading mode, for caption placement. */
  readingSubject?:string;
  focusedSelection?:boolean;
  onSelectRole?:SelectRelationLine;
  onSelectTitle?:SelectRelationLine;
  activeLayerId?:string|null;
  pairs:RelationPairs;
  semantics?:SemanticGeometry['bySegment'];
  records:ReadonlyMap<string,LabelRecord>;
  screenPositions:{current:ScreenPositionTable};
  runtime:Pick<SpatialRuntime,'frames'|'projection'>&Partial<Pick<SpatialRuntime,'overlays'|'requestFrame'|'hoveredBranchRenderId'>>;
}

/** A title selects its own display even if an unrelated line lies behind it. */
export function AuthoredEdgeLabels({fieldRef,camera,selectedNodeRenderIds,semanticZoom,spaceSubject,readingSubject,focusedSelection,onSelectRole,onSelectTitle,activeLayerId,records,screenPositions,runtime,pairs,semantics}:AuthoredEdgeLabelsProps){
  const container=useRef<HTMLDivElement|null>(null);
  const restrictToRelation=useRef(focusedSelection);
  restrictToRelation.current=focusedSelection;
  const selectRole=useRef(onSelectRole);
  selectRole.current=onSelectRole;
  const titles=useRef({onSelectTitle,activeLayerId,records,pairs,semantics});
  titles.current={onSelectTitle,activeLayerId,records,pairs,semantics};
  const selectedRef=useRef(selectedNodeRenderIds);
  selectedRef.current=selectedNodeRenderIds;
  const spaceSubjectRef=useRef(spaceSubject);
  spaceSubjectRef.current=spaceSubject;
  const readingSubjectRef=useRef(readingSubject);
  readingSubjectRef.current=readingSubject;
  const detailRef=useRef(false);
  detailRef.current=!spaceSubject&&(semanticZoom??1)>=.95;
  useEffect(()=>{
    const root=container.current;
    if(!root)return;
    const elements=new Map<string,HTMLElement>(),measurements=new Map<string,{key?:number;text:string;width:number;height:number}>(),projected=new Vector3();
    const leaders=new Map<string,HTMLDivElement>();
    const captions=canvasButtonGroup(root,'button');
    const trace=captionTrace(root,()=>fieldRef.current?.pickGeometry()??[],screenPositions);
    const marks=linkMarkLayer(root,trace.bindEnd);
    const captionButton=(renderId:string,persistent:boolean)=>{
      const button=document.createElement('button');
      button.type='button';button.tabIndex=-1;
      button.dataset.spatialUi='1';
      if(persistent)trace.bind(button);
      button.onclick=()=>{
        // Resolve against the current projection, never a detached display
        // or a crossing reading link beneath the caption.
        const select=persistent?titles.current.onSelectTitle:selectRole.current;
        const line=fieldRef.current?.pickGeometry().find(branch=>branch.renderId===renderId);
        if(!line||!select)return;
        const host=root.getBoundingClientRect(),rect=button.getBoundingClientRect();
        select(line.relationId,(rect.left+rect.width/2-host.left)/Math.max(1,host.width),
          [{relationId:line.relationId,renderId,distanceSquared:0}]);
      };
      return button;
    };

    const frame=()=>{
      // Titles were just written. A size read here can force layout of the
      // entire canvas even when no relationship has a caption this frame.
      const labels=fieldRef.current?.labels();
      trace.begin();
      if(!labels?.length&&!elements.size){trace.refresh(runtime.hoveredBranchRenderId);return;}
      let width=0,height=0,measured=false;
      const keep=new Set<string>();
      const detail=detailRef.current;
      const selected=selectedRef.current;
      const pending:{label:ReturnType<NonNullable<typeof fieldRef.current>['labels']>[number];element:HTMLElement;x:number;y:number;width:number;height:number;priority:boolean;key?:number}[]=[];
      const namedDisplays=new Set<string>();
      const {activeLayerId:active,records,pairs:plan}=titles.current;
      const endpoints=new Map<string,string[]>(),participants=new Map<string,string[]>();
      for(const label of labels??[]){
        if(!label.persistent||!label.displayId||label.opacity<=0)continue;
        const id=label.endpointRenderIds[1]!;
        const participantsForDisplay=participants.get(label.displayId)??[];
        participantsForDisplay.push(id);participants.set(label.displayId,participantsForDisplay);
        if(!records.get(id)?.label)continue;
        const list=endpoints.get(label.displayId)??[];
        list.push(id);
        endpoints.set(label.displayId,list);
      }
      for(const label of labels??[]){
        if(restrictToRelation.current&&!label.relationSelected&&!label.persistent)continue;
        const priority=!label.persistent&&(label.relationSelected||!!label.focusRole);
        if(!label.persistent&&!detail&&!priority&&!label.endpointRenderIds.some(id=>selected?.has(id)))continue;
        if(label.opacity<=0)continue;
        projected.fromArray(label.position).project(camera);
        if(!label.persistent&&(projected.z< -1||projected.z>1))continue;
        // Selecting a node dims unrelated hubs in this same layer. Dimming
        // is not a visibility change. Use the display's layer, even when a
        // participant is drawn on a different layer.
        if(label.persistent&&active&&label.layerId&&label.layerId!==active)continue;
        if(!measured){
          width=root.clientWidth;height=root.clientHeight;measured=true;
        }
        const x=(projected.x*.5+.5)*width,y=(-projected.y*.5+.5)*height;
        if(!label.persistent&&(x<0||x>width||y<0||y>height))continue;
        if(label.persistent&&label.displayId){if(namedDisplays.has(label.displayId))continue;namedDisplays.add(label.displayId);}
        keep.add(label.renderId);
        let element=elements.get(label.renderId);
        const interactive=label.persistent?!!titles.current.onSelectTitle:priority&&!!selectRole.current;
        if(element&&(interactive!==(element instanceof HTMLButtonElement)||!!label.persistent!==element.hasAttribute('data-relation-caption'))){
          element.remove();measurements.delete(label.renderId);element=undefined;
        }
        if(!element){
          element=interactive?captionButton(label.renderId,!!label.persistent):document.createElement('span');
          element.dataset.authoredEdgeLabel=label.renderId;
          if(!interactive)element.setAttribute('aria-hidden','true');
          if(label.persistent){
            element.dataset.relationCaption=label.displayId??label.renderId;
            Object.assign(element.style,{position:'absolute',font:authoredRelationLabelFont,lineHeight:'16px'});
          }else Object.assign(element.style,{position:'absolute',whiteSpace:'nowrap',padding:'1px 3px',
            borderRadius:'2px',font:authoredRelationLabelFont},interactive
            ?{pointerEvents:'auto',minHeight:'20px'}:{pointerEvents:'none',color:'#dbe1dc',background:'rgba(16,24,32,.88)'});
          root.appendChild(element);elements.set(label.renderId,element);
        }
        if(element.textContent!==label.text)element.textContent=label.text;
        if(interactive&&label.persistent){
          const display=titles.current.semantics?.get(label.renderId);
          const names=display?.titles;
          const accessible=names?`查看 ${names.length} 条判断，${names.join(' · ')}`:label.text;
          const ends=endpoints.get(label.displayId??'');
          const directed=ends?.length===2?display?.directionHint:undefined;
          // Structured rows already include their semantic names.
          if(element.getAttribute('aria-label')!==accessible||names&&(element.dataset.semanticNames==='')!==!!directed){
            element.setAttribute('aria-label',accessible);
            if(names){
              element.dataset.semanticCount=String(names.length);
              element.dataset.semanticNames=directed?'':names.slice(0,4).join(' · ')+(names.length>4?' 等':'');
              element.removeAttribute('title');
            }else{
              delete element.dataset.semanticCount;delete element.dataset.semanticNames;
              element.title='查看关系 · '+label.text;
            }
          }
          const pressed=String(label.relationSelected);
          if(element.getAttribute('aria-pressed')!==pressed)element.setAttribute('aria-pressed',pressed);
          const description=directed??ends?.map(id=>records.get(id)!.label).join('\n')??'';
          if(element.getAttribute('aria-description')!==description)element.setAttribute('aria-description',description);
        }
        element.style.opacity=String(label.opacity);
        // Suppressed background captions retain trace metadata without
        // reserving space or publishing endpoint numbers.
        if(label.persistent&&suppressBackgroundCaption({focused:!!(spaceSubjectRef.current||selectedRef.current?.size),
          selected:label.relationSelected,opacity:label.opacity,authoredOpacity:label.authoredOpacity})){
          element.style.visibility='hidden';
          markCaption(element,undefined);
          leaders.get(label.renderId)?.remove();leaders.delete(label.renderId);
          if(label.displayId&&titles.current.onSelectTitle)trace.place(element,undefined,endpoints.get(label.displayId)??[]);
          continue;
        }
        pending.push({label,element,x,y,width:0,height:0,priority});
      }
      for(const [id,element] of elements)if(!keep.has(id)){element.remove();elements.delete(id);measurements.delete(id);}
      for(const [id,leader] of leaders)if(!keep.has(id)){leader.remove();leaders.delete(id);}
      if(!pending.length){captions.commit();marks.clear();trace.refresh(runtime.hoveredBranchRenderId);return;}
      const obstacles=[...screenPositions.current.values()].filter(position=>position.visible)
        .map(position=>({x:position.x,y:position.y,width:position.width,height:position.height}));
      const nodeMarkers=new Map<string,LabelRect>();
      for(const node of runtime.projection?.nodes??[]){
        if(node.kind!=='record')continue;const frame=runtime.frames.get(node.renderId);
        if(!frame?.visible||frame.opacity<=0)continue;
        projected.fromArray(frame.position).project(camera);if(projected.z< -1||projected.z>1)continue;
        const x=(projected.x*.5+.5)*width,y=(-projected.y*.5+.5)*height;
        const r=Math.max(visualTokens.size.nodeSelectedPx,screenPositions.current.get(node.renderId)?.markerRadius??0);
        const marker={x:x-r,y:y-r,width:2*r,height:2*r};
        obstacles.push(marker);nodeMarkers.set(node.renderId,marker);
      }
      obstacles.push(...controlRects(root,true));
      const occupied=new LabelCollisionIndex(2);
      for(const box of obstacles)occupied.add(box);
      // The projection plans stable numbers. This pass only publishes
      // numbers whose two concrete branches are present in the live frame.
      const pairs=placeLinkEnds(pending.flatMap(item=>{
        const {displayId,persistent}=item.label;
        if(!persistent||!displayId)return [];
        const pair=plan.displays.get(displayId),ends=endpoints.get(displayId);
        if(!pair||ends?.length!==2||!pair.nodes.every(id=>ends.includes(id)))return [];
        item.key=pair.number;
        return [{key:pair.number,ends}];
      }),screenPositions.current,width,height,occupied);
      for(const ends of pairs.values())for(const mark of ends){obstacles.push(mark);occupied.add(mark);}
      const shown=new Map<number,HTMLElement>();
      for(const item of pending)if(item.label.persistent){
        if(item.key&&!pairs.has(item.key))item.key=undefined;
        markCaption(item.element,item.key);
      }
      // Insert and update all captions first. Alternating DOM writes and
      // offsetWidth reads forced a full layout for every new role.
      for(const item of pending){
        const {element,label,key}=item;
        let size=measurements.get(label.renderId);
        if(!size||size.key!==key||size.text!==label.text||size.width<=0||size.height<=0){
          size={key,text:label.text,width:element.offsetWidth,height:element.offsetHeight};
          measurements.set(label.renderId,size);
        }
        item.width=size.width;
        item.height=size.height;
      }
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
        projectTopicCurve(a.position,b.position,camera,width,height,projected,(from,to,step)=>{
          lines.push({renderId:`topic:${node.renderId}:${step}`,relationId:'',from,to,widthPx:1,pattern:'solid',
            patternOffsetPx:0,opacity:Math.min(a.opacity,b.opacity),arrows:[]});
        });
      }
      const lineIds=new Map(lines.map(line=>[line.renderId,line.relationId]));
      const segments=new LabelLineIndex(height);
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
      const requests=pending.filter(item=>!item.priority&&item.width>0&&item.height>0).map(item=>({renderId:item.label.renderId,
        relationId:lineIds.get(item.label.renderId)??'',displayId:item.label.displayId,
        scope:item.label.captionScope,preferred:item.label.layoutPlacement,centered:item.label.persistent,width:item.width,height:item.height}));
      const number=(id?:string)=>id?plan.displays.get(id)?.number??Infinity:Infinity;
      const activeDisplays=new Set<string>();
      const subject=readingSubjectRef.current;
      for(const item of pending){
        const {label}=item;
        if(!label.persistent||!label.displayId)continue;
        if(label.relationSelected||participants.get(label.displayId)?.some(id=>id===subject||selected?.has(id)))
          activeDisplays.add(label.displayId);
      }
      const activeRequests=requests.filter(request=>request.scope==='relation'&&request.displayId&&activeDisplays.has(request.displayId));
      const placed=new Map<string,EdgeLabelPlacement>();
      const crowded=new Map<string,CaptionPlacement>();
      const placeGroup=(group:typeof requests,boxes:readonly LabelRect[])=>{
        const clear=placeEdgeLabels(group,lines,boxes,width,height);
        for(const [id,choice] of clear){placed.set(id,choice);occupied.add(choice.rect);}
        const unplaced=group.filter(request=>request.centered&&!clear.has(request.renderId));
        unplaced.sort((a,b)=>number(a.displayId)-number(b.displayId));
        const endpointMarkers=new Map<string,LabelRect[]>();
        for(const {displayId} of unplaced){
          if(!displayId||endpointMarkers.has(displayId))continue;
          const ends=endpoints.get(displayId);
          if(ends)endpointMarkers.set(displayId,ends.flatMap(id=>{
            const marker=nodeMarkers.get(id);return marker?[marker]:[];
          }));
        }
        for(const [id,choice] of placeCrowdedCaptions(unplaced,lines,occupied,width,height,endpointMarkers))crowded.set(id,choice);
      };
      if(activeRequests.length&&activeRequests.length<requests.length){
        const activeIds=new Set(activeRequests.map(request=>request.renderId));
        placeGroup(activeRequests,obstacles);
        // Include both accepted captions and their leader segments in the
        // second pass. The index already owns the same visible obstacles.
        placeGroup(requests.filter(request=>!activeIds.has(request.renderId)),
          occupied.nearby({x:0,y:0,width,height}));
      }else placeGroup(requests,obstacles);
      for(const item of pending){
        const {label,element}=item;
        const extra=crowded.get(label.renderId);
        let leader=leaders.get(label.renderId);
        if(extra?.leaderEnd){
          if(!leader){
            leader=document.createElement('div');
            leader.dataset.relationLeader=label.renderId;
            leaders.set(label.renderId,leader);root.prepend(leader);
          }
          const {anchor,leaderEnd}=extra,dx=leaderEnd.x-anchor.x,dy=leaderEnd.y-anchor.y;
          leader.style.transform=`translate(${anchor.x}px,${anchor.y-.5}px) rotate(${Math.atan2(dy,dx)}rad)`;
          leader.style.width=Math.hypot(dx,dy)+'px';leader.style.opacity=String(label.opacity);
        }else if(leader){leader.remove();leaders.delete(label.renderId);}
        const placement=placed.get(label.renderId)??extra;
        const selectedBox=selectedBoxes.get(label.renderId);
        const rect=item.priority?selectedBox?.rect:placement?.rect??(label.persistent?undefined:placeNear(item));
        element.dataset.layoutPlacement=label.layoutPlacement?JSON.stringify(label.layoutPlacement):'fallback';
        // An off-canvas or fully obstructed caption must not obscure another
        // record. Keep the measured element for the next pan or zoom.
        element.style.visibility=rect?'visible':'hidden';
        element.dataset.placementSource=!rect?'unresolved':placement?.source==='layout'||selectedBox&&!selectedBox.atParticipant&&label.layoutPlacement
          ?'layout-preferred':'runtime-fallback';
        element.dataset.placement=extra?.margin?'margin':extra?.leaderEnd?'leader':extra?'inline':placement?'clear':'fallback';
        if(label.persistent&&label.displayId&&titles.current.onSelectTitle)
          trace.place(element,rect,endpoints.get(label.displayId)??[]);
        if(rect){
          if(element instanceof HTMLButtonElement)captions.visible(element,!!label.relationSelected);
          if(item.key)shown.set(item.key,element);
          if(!placement&&!item.priority)occupied.add(rect);
          element.style.transform=`translate3d(${Math.round(rect.x)}px,${Math.round(rect.y)}px,0)`;
        }
      }
      captions.commit();
      marks.update(pairs,shown);
      trace.refresh(runtime.hoveredBranchRenderId);
    };
    const detach=runtime.overlays?.register('roles',frame);
    // A standalone field may be driven by a separate WebGL clock.
    let raf=0;
    if(detach)runtime.requestFrame?.();
    else{
      const tick=()=>{frame();raf=requestAnimationFrame(tick);};
      raf=requestAnimationFrame(tick);
    }
    return ()=>{captions.dispose();marks.clear();trace.remove();detach?.();cancelAnimationFrame(raf);for(const element of elements.values())element.remove();for(const leader of leaders.values())leader.remove();};
  },[fieldRef,camera,screenPositions,runtime]);
  return <div ref={container} data-authored-edge-labels="1" role="group" aria-label="画布关系"
    aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End"
    style={{position:'absolute',inset:0,overflow:'hidden',pointerEvents:'none'}}/>;
}
