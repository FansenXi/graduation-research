import type {LabelRect} from './label-collision.js';
import type {LabelLine} from './edge-label-placement.js';
import {lineIntersectsRect} from '../../../../../packages/layout-engine/src/edge-label-placement.js';

type Size=Pick<LabelRect,'width'|'height'>;
const clamp=(n:number,low:number,high:number)=>Math.max(low,Math.min(n,high));

/** Find a free rectangle for the measured participant names. The nearest
 * feasible rectangle is either centred on the caption or flush with an
 * obstacle. Sweeping the latter's vertical boundaries avoids a pixel grid. */
export function placeRelationPreview(anchor:LabelRect,size:Size,viewport:Size,obstacles:readonly LabelRect[],
  trace:readonly LabelLine[]=[]):LabelRect|undefined {
  const gap=5,{width,height}=size;
  const right=viewport.width-width-gap,bottom=viewport.height-height-gap;
  if(right<gap||bottom<gap||width<=0||height<=0)return;
  const x=anchor.x+(anchor.width-width)/2,y=anchor.y+(anchor.height-height)/2;
  const rows=new Set([gap,bottom,clamp(Math.round(y),gap,bottom)]);
  const boxes=[...obstacles,anchor].sort((a,b)=>a.x-b.x);
  for(const b of boxes){
    const above=Math.floor(b.y-height-gap),below=Math.ceil(b.y+b.height+gap);
    if(above>gap&&above<bottom)rows.add(above);
    if(below>gap&&below<bottom)rows.add(below);
  }
  let best:LabelRect|undefined,score=Infinity;
  const offer=(from:number,to:number,top:number)=>{
    if(to<from)return;
    const left=clamp(Math.round(x),from,to);
    let cost=(top-y)**2+(left-x)**2;
    if(cost>=score)return;
    const rect={x:left,y:top,width,height};
    // Prefer a slightly longer glance to hiding the branch under inspection.
    if(trace.some(line=>lineIntersectsRect(line,rect)))cost+=width*width;
    if(cost<score){best=rect;score=cost;}
  };
  for(const top of [...rows].sort((a,b)=>Math.abs(a-y)-Math.abs(b-y))){
    if((top-y)**2>=score)break;
    let start=gap;
    for(const b of boxes){
      if(top+height+gap<=b.y||top>=b.y+b.height+gap)continue;
      if(b.x>viewport.width)break;
      offer(start,Math.min(right,Math.floor(b.x-width-gap)),top);
      start=Math.max(start,Math.ceil(b.x+b.width+gap));
      if(start>right)break;
    }
    offer(start,right,top);
  }
  return best;
}
