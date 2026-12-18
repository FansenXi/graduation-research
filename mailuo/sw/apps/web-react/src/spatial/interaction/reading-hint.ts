import type {LabelRect} from './label-collision.js';
import {controlRects} from './label-placement.js';
import type {ScreenPositionTable} from './LabelLayer.js';

type Size=Pick<LabelRect,'width'|'height'>;
const gap=5;
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,n));

/** A free rectangle can slide towards the target until it meets an obstacle
 * or the viewport edge. Inspect those rows, then the gaps between intervals. */
export function placeHint(anchor:LabelRect,size:Size,viewport:Size,obstacles:readonly LabelRect[]):LabelRect|undefined{
  const {width,height}=size;
  const right=viewport.width-gap-width,bottom=viewport.height-gap-height;
  if(width<=0||height<=0||right<gap||bottom<gap)return;
  const midX=anchor.x+(anchor.width-width)/2,midY=anchor.y+(anchor.height-height)/2;
  const rows=new Set([gap,bottom,clamp(Math.round(midY),gap,bottom)]);
  const boxes=[...obstacles,anchor].sort((a,b)=>a.x-b.x);
  for(const box of boxes){
    rows.add(Math.floor(box.y-height-gap));
    rows.add(Math.ceil(box.y+box.height+gap));
  }
  let best:LabelRect|undefined,distance=Infinity;
  for(const y of rows){
    if(y<gap||y>bottom||(y-midY)**2>=distance)continue;
    let left=gap;
    const offer=(limit:number)=>{
      if(left>limit)return;
      const x=clamp(Math.round(midX),left,limit);
      const d=(x-midX)**2+(y-midY)**2;
      if(d<distance){distance=d;best={x,y,width,height};}
    };
    for(const box of boxes){
      if(box.y>=y+height+gap||box.y+box.height+gap<=y)continue;
      offer(Math.min(right,Math.floor(box.x-width-gap)));
      left=Math.max(left,Math.ceil(box.x+box.width+gap));
      if(left>right)break;
    }
    offer(right);
  }
  return best;
}

/** Only measure the live text and the other overlays while a hint is open.
 * A narrow column of free space may need one extra line. Never move labels
 * to make room for transient UI, or let the hint intercept the next click. */
export function showHint(root:HTMLElement,tip:HTMLElement,text:string,anchor:LabelRect,positions:ScreenPositionTable){
  const host=root.closest('.spatial-canvas-host')??root.parentElement??root;
  const origin=root.getBoundingClientRect();
  const viewport={width:root.clientWidth,height:root.clientHeight};
  const obstacles=controlRects(root,true);
  const notice=root.ownerDocument.querySelector('.toast')?.getBoundingClientRect();
  if(notice)obstacles.push({x:notice.left-origin.left,y:notice.top-origin.top,width:notice.width,height:notice.height});
  const markers:LabelRect[]=[];
  for(const {anchorX,anchorY,markerRadius,kind} of positions.values()){
    if(kind!=='record')continue;
    const r=Math.max(10,markerRadius);
    markers.push({x:anchorX-r,y:anchorY-r,width:2*r,height:2*r});
  }
  for(const item of host.querySelectorAll<HTMLElement>(
    '.spatial-label[data-visible="true"],[data-authored-edge-label],[data-relation-key],.reading-plane-title,[data-reading-step]')){
    if(item.hidden||item.style.visibility==='hidden')continue;
    const r=item.getBoundingClientRect();
    if(r.width&&r.height)obstacles.push({x:r.left-origin.left,y:r.top-origin.top,width:r.width,height:r.height});
  }
  if(tip.textContent!==text)tip.textContent=text;
  if(!tip.parentNode)root.append(tip);
  let best:LabelRect|undefined,cost=Infinity;
  const all=obstacles.concat(markers);
  let previousWidth=Infinity;
  for(const limit of [320,224,156,112]){
    if(limit>=previousWidth)continue;
    tip.style.maxWidth=Math.min(limit,viewport.width-2*gap)+'px';
    const bounds=tip.getBoundingClientRect();
    const size={width:Math.ceil(bounds.width),height:Math.ceil(bounds.height)};
    previousWidth=size.width;
    const open=placeHint(anchor,size,viewport,all);
    const slot=open??placeHint(anchor,size,viewport,obstacles);
    if(slot){
      const score=Math.hypot(slot.x-anchor.x+(slot.width-anchor.width)/2,slot.y-anchor.y+(slot.height-anchor.height)/2)
        +slot.height*.45+(open?0:viewport.height+viewport.width);
      if(score<cost){cost=score;best=slot;}
    }
    if(cost<90)break;
  }
  if(!best){tip.remove();return;}
  tip.style.maxWidth=best.width+'px';
  tip.style.transform='translate('+best.x+'px,'+best.y+'px)';
}
