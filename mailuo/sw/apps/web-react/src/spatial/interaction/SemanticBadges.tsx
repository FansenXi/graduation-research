import {useEffect,useRef} from 'react';
import {Vector3,type Camera} from 'three';
import type {SemanticGeometry} from '../../authored-edge-semantics.js';
import type {SelectRelationLine} from '../../network-display.js';
import type {AuthoredEdgeFieldHandle} from '../scene/AuthoredEdgeField.js';
import type {SpatialRuntime} from '../runtime.js';
import type {ScreenPositionTable} from './LabelLayer.js';
import {LabelCollisionIndex} from './label-collision.js';
import {isHitFocusEligible} from '../focus-layer.js';
import './semantic-badges.css';

interface BadgeProps {
  geometry:SemanticGeometry;
  fieldRef:{current:AuthoredEdgeFieldHandle|null};
  runtime:SpatialRuntime;
  camera:Camera;
  screenPositions:{current:ScreenPositionTable};
  focusLayerId?:string|null;
  selectedRelationId?:string|null;
  hoveredHub?:string;
  onSelect?:SelectRelationLine;
}

/** A single keyboard-accessible control at each visible multi-semantic hub. */
export function SemanticBadges({geometry,fieldRef,runtime,camera,screenPositions,focusLayerId,selectedRelationId,hoveredHub,onSelect}:BadgeProps){
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const host=root.current;
    if(!host)return;
    const point=new Vector3();
    const tick=()=>{
      // Selection and focus can remove all badges without removing this host.
      if(!host.firstElementChild)return;
      const width=host.clientWidth,height=host.clientHeight;
      const lines=fieldRef.current?.pickGeometry()??[];
      const visible=new Set(lines.map(line=>line.renderId));
      const occupied=new LabelCollisionIndex(3);
      for(const label of screenPositions.current.values())if(label.visible)occupied.add(label);
      for(const node of runtime.projection?.nodes??[]){
        const frame=runtime.frames.get(node.renderId);
        if(node.kind!=='record'||!frame?.visible)continue;
        point.fromArray(frame.position).project(camera);
        const radius=Math.max(10,screenPositions.current.get(node.renderId)?.markerRadius??0);
        occupied.add({x:(point.x*.5+.5)*width-radius,y:(.5-point.y*.5)*height-radius,width:2*radius,height:2*radius});
      }
      for(const child of host.children){
        const item=child as HTMLDivElement;
        const hub=item.dataset.hub!,display=geometry.displays.get(hub),frame=runtime.frames.get(hub);
        const segment=display&&[...display.segments.keys()].find(id=>visible.has(id));
        if(!segment||!frame?.visible){item.hidden=true;continue;}
        point.fromArray(frame.position).project(camera);
        const x=(point.x*.5+.5)*width,y=(.5-point.y*.5)*height;
        if(Math.abs(point.z)>1||x<0||y<0||x>width||y>height){item.hidden=true;continue;}
        const w=68,h=24;
        const slot=[0,-28,28].map(offset=>({x:Math.round(x-w/2),y:Math.round(y-h/2)+offset,width:w,height:h}))
          .find(rect=>rect.x>=0&&rect.x+w<=width&&rect.y>=0&&rect.y+h<=height&&!occupied.collides(rect));
        if(!slot){item.hidden=true;continue;}
        occupied.add(slot);
        item.hidden=false;
        item.dataset.segment=segment;
        item.dataset.below=String(slot.y<88);
        item.style.setProperty('--tooltip-offset',Math.max(0,112-x)-Math.max(0,x+112-width)+'px');
        item.style.transform=`translate3d(${slot.x}px,${slot.y}px,0)`;
      }
    };
    runtime.requestFrame();
    return runtime.overlays.register('badges',tick);
  },[geometry,fieldRef,runtime,camera,screenPositions,focusLayerId]);
  return <div className="semantic-badges" ref={root}>
    {[...geometry.displays.values()].filter(d=>isHitFocusEligible(d.layerId,focusLayerId)).map(display=>{
      const count=display.titles.length;
      const summary=display.titles.slice(0,4).join(' · ')+(count>4?' 等':'');
      return <div key={display.hub} data-hub={display.hub} data-spatial-ui="1" className="semantic-badge"
        data-highlight={hoveredHub===display.hub} data-selected={selectedRelationId===display.relationId}>
        <button type="button" data-semantic-count={count} disabled={!onSelect}
          aria-label={`查看 ${count} 条语义，${summary}`} onClick={event=>{
            const container=event.currentTarget.parentElement!,renderId=container.dataset.segment;
            if(!renderId||!display.segments.has(renderId)||!root.current)return;
            const host=root.current.getBoundingClientRect(),rect=container.getBoundingClientRect();
            onSelect?.(display.relationId,(rect.left+rect.width/2-host.left)/Math.max(1,host.width),
              [{relationId:display.relationId,renderId,distanceSquared:0}]);
          }}>{count} 条语义</button>
        <span role="tooltip">{summary}</span>
      </div>;
    })}
  </div>;
}
