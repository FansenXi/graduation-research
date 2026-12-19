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
  occupied:LabelCollisionIndex, width:number,height:number,
  endpointMarkers:ReadonlyMap<string,readonly LabelRect[]>=new Map()):Map<string,CaptionPlacement>{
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
    const endpointCandidates:{line:LabelLine;point:Point;endpoint:LabelRect;box:LabelRect}[]=[];
    for(const line of sources){
      const dx=line.to.x-line.from.x,dy=line.to.y-line.from.y;
      const length=Math.hypot(dx,dy);
      if(length<2)continue;
      const endpoint=endpointMarkers.get(request.displayId)?.find(box=>
        line.to.x>=box.x&&line.to.x<=box.x+box.width&&line.to.y>=box.y&&line.to.y<=box.y+box.height);
      // pickGeometry contains clipped screen segments. Sampling in CSS
      // pixels also finds narrow gaps missed by fixed fractions on long lines.
      const steps=clamp(Math.ceil(length/12),2,32);
      for(let i=0;i<steps;i++){
        const t=i/steps,x=line.from.x+t*dx,y=line.from.y+t*dy;
        if(x<4||x>width-4||y<4||y>height-4)continue;
        const box={x:x-2,y:y-2,width:4,height:4},anchor={line,point:{x,y}};
        if(!occupied.collides(box))anchors.push(anchor);
        else if(endpoint)endpointCandidates.push({...anchor,endpoint,box});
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
      // A short branch may be enclosed by its own endpoint markers. A
      // leader can leave through the marker belonging to this branch; all
      // titles, other markers, captions and controls remain obstacles.
      const endpoint=endpointMarkers.get(request.displayId!)?.find(box=>
        line.to.x>=box.x&&line.to.x<=box.x+box.width&&line.to.y>=box.y&&line.to.y<=box.y+box.height);
      if(!inline&&segmentBlocked(occupied,anchor,end,endpoint))return;
      for(const other of lines)if(!other.relationId&&lineIntersectsRect(other,rect)){cost+=48;break;}
      if(cost>=score)return;
      score=cost;
      best={rect,anchor,anchorLineId:line.renderId,resolved:true,source:'fallback',...(!inline?{leaderEnd:end}:{})};
    };
    const search=(candidates:typeof anchors)=>{
      for(const {line,point} of candidates){
        offer(line,point,point.x-w/2,point.y-h/2,0,true);
        if(score===0)break;
      }
      if(score>0)for(const distance of [8,17,20,36,56,80,112,152]){
        if(score<=distance)break;
        for(const {line,point} of candidates){
          const {x,y}=point;
          // Slide along each side of the anchor as well as moving away from
          // the stroke. Short links often have free space diagonally, while
          // their horizontal and vertical corridors end inside node titles.
          for(const offset of [0,-16,16,-32,32,-64,64,-96,96])for(const sign of [-1,1]){
            const dx=Math.max(0,Math.abs(offset)-w/2),dy=Math.max(0,Math.abs(offset)-h/2);
            offer(line,point,x+sign*distance-(sign<0?w:0),y-h/2+offset,Math.hypot(distance,dy),false);
            offer(line,point,x-w/2+offset,y+sign*distance-(sign<0?h:0),Math.hypot(distance,dx),false);
          }
          if(score<=distance)break;
        }
      }
      // Fixed offsets can skip a narrow but valid row beside a short link.
      // Only when those positions failed, try edges of nearby obstacles. The
      // collision index bounds this search to local cells; tiny sampled leader
      // boxes need not generate candidates but remain collision obstacles.
      if(!best)for(const {line,point} of candidates){
        const radius=152;
        const left=Math.max(0,point.x-radius-w),top=Math.max(0,point.y-radius-h);
        const right=Math.min(width,point.x+radius+w),bottom=Math.min(height,point.y+radius+h);
        const nearby=occupied.nearby({x:left,y:top,width:right-left,height:bottom-top})
          .filter(box=>box.width>3||box.height>3)
          .sort((a,b)=>distanceToRect(point,a)-distanceToRect(point,b)).slice(0,32);
        const xs=new Set<number>(),ys=new Set<number>();
        for(const box of nearby){
          xs.add(Math.floor(box.x-w-2));xs.add(Math.ceil(box.x+box.width+2));
          ys.add(Math.floor(box.y-h-2));ys.add(Math.ceil(box.y+box.height+2));
        }
        // Align to the viewport as well as to the anchor, retaining a bounded
        // set of offsets while accommodating a name close to a canvas edge.
        const offsets=[0,-16,16,-32,32,-64,64,-96,96];
        const rowXs=[4,width-4-w,...offsets.map(offset=>Math.round(point.x-w/2+offset))];
        const columnYs=[4,height-4-h,...offsets.map(offset=>Math.round(point.y-h/2+offset))];
        for(const y of ys)for(const x of rowXs){
          const cost=distanceToRect(point,{x,y,width:w,height:h});
          if(cost<=radius)offer(line,point,x,y,cost,false);
        }
        for(const x of xs)for(const y of columnYs){
          const cost=distanceToRect(point,{x,y,width:w,height:h});
          if(cost<=radius)offer(line,point,x,y,cost,false);
        }
      }
    };
    // Keep established unobstructed anchors first. Only enter the marker
    // when no free branch point can place the complete caption nearby.
    search(anchors);
    if(!best)search(endpointCandidates.filter(({box,endpoint})=>!occupied.collides(box,endpoint)));
    if(best){
      result.set(request.renderId,best);occupied.add(best.rect);
      if(best.leaderEnd)visitSegment(best.anchor,best.leaderEnd,box=>{occupied.add(box);return false;});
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
function distanceToRect(point:Point,rect:LabelRect):number {
  return Math.hypot(Math.max(rect.x-point.x,0,point.x-rect.x-rect.width),
    Math.max(rect.y-point.y,0,point.y-rect.y-rect.height));
}
// Small overlapping boxes follow the actual segment instead of treating its
// entire diagonal bounding box as occupied. Each pass is bounded in length.
function visitSegment(a:Point,b:Point,visit:(box:LabelRect)=>boolean):boolean {
  const steps=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/2));
  for(let i=0;i<=steps;i++){
    const t=i/steps;
    if(visit({x:a.x+(b.x-a.x)*t-1,y:a.y+(b.y-a.y)*t-1,width:2,height:2}))return true;
  }
  return false;
}
function segmentBlocked(index:LabelCollisionIndex,a:Point,b:Point,ignore?:LabelRect):boolean {
  return visitSegment(a,b,box=>index.collides(box,ignore));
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
  // Keep complete, ordered rows near the projected links. Starting every
  // row at the left edge made an isolated caption drift farther from its
  // endpoints as the window grew. The original left alignment remains a
  // candidate even when the nearest free interval is only a few pixels wide.
  const tiles:LabelRect[]=[];
  let x=12,y=0,row=0,span=0,shift=0;
  for(const request of missing){
    if(x+request.width>width-12){x=12;y+=row+4;row=0;}
    const sources=byDisplay.get(request.displayId!)!;
    const center=sources.reduce((sum,line)=>sum+(line.from.x+line.to.x)/2,0)/sources.length;
    shift+=center-x-request.width/2;
    tiles.push({x,y,width:request.width,height:request.height});
    span=Math.max(span,x+request.width);
    x+=request.width+6;
    row=Math.max(row,request.height);
  }
  const top=height-60-y-row;
  const lowestTop=height*.8-Math.max(...missing.map(r=>r.height));
  const marginLines=lines.filter(line=>Math.max(line.from.y,line.to.y)>=lowestTop&&Math.min(line.from.y,line.to.y)<=height-60);
  const blocked=(rect:LabelRect)=>occupied.collides(rect)||marginLines.some(line=>lineIntersectsRect(line,rect));
  for(const rect of tiles)rect.y+=top;
  const maxShift=Math.floor(width-12-span);
  if(top>=4&&tiles[0]!.y+tiles[0]!.height>=height*.8&&maxShift>=0){
    const preferred=clamp(Math.round(shift/missing.length),0,maxShift);
    const tryRow=(dx:number)=>{
      if(tiles.some(rect=>blocked({...rect,x:rect.x+dx})))return false;
      tiles.forEach((rect,i)=>store(missing[i]!,{...rect,x:rect.x+dx}));
      return true;
    };
    if(tryRow(preferred))return;
    for(let delta=8;delta<Math.max(preferred,maxShift-preferred);delta+=8){
      if(preferred>delta&&tryRow(preferred-delta))return;
      if(preferred+delta<maxShift&&tryRow(preferred+delta))return;
    }
    if(preferred!==0&&tryRow(0)||preferred!==maxShift&&tryRow(maxShift))return;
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
