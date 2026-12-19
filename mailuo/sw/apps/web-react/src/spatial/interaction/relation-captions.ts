import type {EdgeLabelPlacement,EdgeLabelRequest,LabelLine} from './edge-label-placement.js';
import {lineIntersectsRect} from '../../../../../packages/layout-engine/src/edge-label-placement.js';
import {LabelCollisionIndex,type LabelRect} from './label-collision.js';

type Point=LabelLine['from'];
export interface CaptionPlacement extends EdgeLabelPlacement {leaderEnd?:Point;margin?:boolean;}
const clamp=(n:number,a:number,b:number)=>Math.min(b,Math.max(a,n));

/** Keep the first pass's near-line placements. A crowded name can interrupt
 * its own stroke, or point back to an exposed spot on it. A branch role
 * must never follow another participant, even within the same display. */
export function placeCrowdedCaptions(requests:readonly EdgeLabelRequest[], lines:readonly LabelLine[],
  occupied:LabelCollisionIndex, width:number,height:number):Map<string,CaptionPlacement>{
  const result=new Map<string,CaptionPlacement>();
  if(!requests.length)return result;
  const byDisplay=new Map<string,LabelLine[]>();
  for(const line of lines){
    if(!line.displayId)continue;
    const list=byDisplay.get(line.displayId)??[];
    list.push(line);
    byDisplay.set(line.displayId,list);
  }
  const branches=lines.filter(line=>line.relationId);
  const order=[...requests].sort((a,b)=>b.width-a.width||(a.renderId<b.renderId?-1:a.renderId>b.renderId?1:0));
  const missing:EdgeLabelRequest[]=[];
  for(const request of order){
    if(!request.displayId||request.scope!=='relation'||request.width<=0||request.height<=0)continue;
    const sources=byDisplay.get(request.displayId);
    if(!sources?.length)continue;
    const w=request.width,h=request.height;
    const anchors:{line:LabelLine;point:Point}[]=[];
    for(const line of sources){
      const dx=line.to.x-line.from.x,dy=line.to.y-line.from.y;
      const length=Math.hypot(dx,dy);
      if(length<2)continue;
      // pickGeometry contains clipped screen segments. Sampling in CSS
      // pixels also finds narrow gaps missed by fixed fractions on long lines.
      const steps=clamp(Math.ceil(length/12),2,32);
      for(let i=0;i<steps;i++){
        if(i===0&&anchors.some(a=>a.point.x===line.from.x&&a.point.y===line.from.y))continue;
        const t=i/steps,x=line.from.x+t*dx,y=line.from.y+t*dy;
        if(x<4||x>width-4||y<4||y>height-4||occupied.collides({x:x-2,y:y-2,width:4,height:4}))continue;
        anchors.push({line,point:{x,y}});
      }
    }
    let best:CaptionPlacement|undefined,score=Infinity;
    const offer=(line:LabelLine,anchor:Point,x:number,y:number,cost:number,inline:boolean)=>{
      if(cost>=score)return;
      const rect={x:Math.round(x),y:Math.round(y),width:w,height:h};
      if(rect.x<4||rect.y<4||rect.x+w>width-4||rect.y+h>height-4||occupied.collides(rect))return;
      // A title can break its own stroke, never another relation's stroke.
      for(const other of branches){
        if(inline&&other.displayId===request.displayId)continue;
        if(lineIntersectsRect(other,rect))return;
      }
      const end={x:clamp(anchor.x,rect.x,rect.x+w),y:clamp(anchor.y,rect.y,rect.y+h)};
      if(!inline){
        // A clear corridor prevents a leader from crossing a title, control,
        // marker or another accepted leader. Leader paths are short and axial.
        if(occupied.collides(corridor(anchor,end)))return;
      }
      for(const other of lines)if(!other.relationId&&lineIntersectsRect(other,rect)){cost+=48;break;}
      if(cost>=score)return;
      score=cost;
      best={rect,anchor,anchorLineId:line.renderId,resolved:true,source:'fallback',...(!inline?{leaderEnd:end}:{})};
    };
    for(const {line,point} of anchors){
      offer(line,point,point.x-w/2,point.y-h/2,0,true);
      if(score===0)break;
    }
    if(score>0)for(const distance of [8,20,36,56,80]){
      if(score<=distance)break;
      for(const {line,point} of anchors){
        const {x,y}=point;
        for(const sign of [-1,1]){
          offer(line,point,x+sign*distance-(sign<0?w:0),y-h/2,distance,false);
          offer(line,point,x-w/2,y+sign*distance-(sign<0?h:0),distance,false);
        }
        if(score<=distance)break;
      }
    }
    if(best){
      result.set(request.renderId,best);occupied.add(best.rect);
      if(best.leaderEnd)occupied.add(corridor(best.anchor,best.leaderEnd));
    }else missing.push(request);
  }
  // The near-line pass processes wide names first. Restore display order
  // for a shared margin so the visible reference numbers scan left to right.
  if(missing.length){
    const missed=new Set(missing);
    placeInMargin(requests.filter(request=>missed.has(request)),byDisplay,lines,occupied,width,height,result);
  }
  return result;
}
function corridor(a:Point,b:Point):LabelRect {
  return {x:Math.min(a.x,b.x)-1,y:Math.min(a.y,b.y)-1,width:Math.abs(a.x-b.x)+2,height:Math.abs(a.y-b.y)+2};
}

/** Keep names whose strokes are surrounded by text together at the bottom.
 * Use only free runs, leaving a gap to the status bar and to the graph.
 * Distant names share their participants’ keys and still support tracing. */
function placeInMargin(missing:readonly EdgeLabelRequest[],byDisplay:Map<string,LabelLine[]>,
  lines:readonly LabelLine[],occupied:LabelCollisionIndex,width:number,height:number,result:Map<string,CaptionPlacement>){
  if(!missing.length)return;
  const store=(request:EdgeLabelRequest,rect:LabelRect)=>{
    const line=byDisplay.get(request.displayId!)![0]!;
    occupied.add(rect);
    result.set(request.renderId,{rect,anchor:line.from,anchorLineId:line.renderId,resolved:true,source:'fallback',margin:true});
  };
  const blocked=(rect:LabelRect)=>occupied.collides(rect)||lines.some(line=>lineIntersectsRect(line,rect));
  // Try complete, ordered rows first. Only use fragmented gaps when a
  // caption would collide with another part of the drawing.
  const tiles:LabelRect[]=[];
  let x=12,y=0,row=0;
  for(const request of missing){
    if(x+request.width>width-12){x=12;y+=row+4;row=0;}
    tiles.push({x,y,width:request.width,height:request.height});
    x+=request.width+6;
    row=Math.max(row,request.height);
  }
  const top=height-60-y-row;
  for(const rect of tiles)rect.y+=top;
  if(top>=4&&tiles[0]!.y+tiles[0]!.height>=height*.8&&
    tiles.every(rect=>rect.x+rect.width<=width-12&&!blocked(rect))){
    missing.forEach((request,i)=>store(request,tiles[i]!));
    return;
  }
  const remaining=[...missing].sort((a,b)=>b.width-a.width);
  const rowHeight=4+Math.min(...missing.map(r=>r.height));
  // Keep the transient save/open notification clear even after it fades.
  for(let bottom=height-60;bottom>=height*.8&&remaining.length;bottom-=rowHeight){
    let left=12;
    for(let i=0;i<remaining.length;i++){
      const request=remaining[i]!;
      const rect={x:left,y:bottom-request.height,width:request.width,height:request.height};
      if(rect.y<4)continue;
      for(;rect.x+rect.width<=width-12;rect.x+=8){
        if(blocked(rect))continue;
        store(request,rect);
        left=rect.x+rect.width+6;
        remaining.splice(i--,1);
        break;
      }
    }
  }
}

/** Suppress only a strong background attenuation, independent of the
 * author's chosen opacity. Selected relationships stay available. */
export function suppressBackgroundCaption(input:{focused:boolean;selected:boolean;opacity:number;authoredOpacity:number}):boolean{
  return input.focused&&!input.selected&&input.authoredOpacity>0&&input.opacity<input.authoredOpacity*.3;
}
