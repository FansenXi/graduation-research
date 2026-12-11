import {closestRelationLines,segmentDistanceSquared,type RelationLineHit} from './network-display.js';

export type AuthoredLinePattern='solid'|'dashed'|'dotted';
export type AuthoredEdgePoint={x:number;y:number};
export interface AuthoredEdgePickGeometry {
  renderId:string;relationId:string;from:AuthoredEdgePoint;to:AuthoredEdgePoint;widthPx:number;
  displayId?:string;
  pattern:AuthoredLinePattern;patternOffsetPx:number;opacity:number;
  arrows:readonly {from:AuthoredEdgePoint;to:AuthoredEdgePoint}[];
  /** Actual rendered curve segments; picking follows these instead of the straight chord. */
  pickSegments?:readonly {from:AuthoredEdgePoint;to:AuthoredEdgePoint}[];
}
/** The same screen-space pattern and phase is used by both canvases and picking. */
export const AUTHORED_DASH_ON=10,AUTHORED_DASH_GAP=7;
export const authoredDotPeriod=(width:number)=>Math.max(6,width*2.5);

/** Separate coincident branch labels while retaining each branch's position and identity. */
export function nextAuthoredLabelOffset(counts:Map<string,number>,x:number,y:number):number{
  const key=`${Math.round(x/2)}:${Math.round(y/2)}`,index=counts.get(key)??0;
  counts.set(key,index+1);
  return index*16;
}

export {AUTHORED_COINCIDENT_OFFSET_PX,authoredCoincidentBranchGroups,authoredCurveControl,authoredCurvePoint,authoredEndpointPairKey} from './authored-edge-selection.js';

function patternedDistance(point:AuthoredEdgePoint,line:AuthoredEdgePickGeometry):number{
  if(line.pickSegments?.length){
    return Math.min(...line.pickSegments.map(segment=>patternedDistance(point,{
      ...line,from:segment.from,to:segment.to,patternOffsetPx:0,pickSegments:undefined
    })));
  }
  const dx=line.to.x-line.from.x,dy=line.to.y-line.from.y,length=Math.hypot(dx,dy);
  if(length<.001)return Infinity;
  if(line.pattern==='solid')return segmentDistanceSquared(point,line.from,line.to);
  const ux=dx/length,uy=dy/length,along=(point.x-line.from.x)*ux+(point.y-line.from.y)*uy;
  const period=line.pattern==='dashed'?AUTHORED_DASH_ON+AUTHORED_DASH_GAP:authoredDotPeriod(line.widthPx);
  const index=Math.floor((along+line.patternOffsetPx)/period);
  let best=Infinity;
  for(let i=index-1;i<=index+1;i++){
    const start=i*period-line.patternOffsetPx,end=line.pattern==='dotted'?start:start+AUTHORED_DASH_ON;
    const first=Math.max(0,start),last=Math.min(length,end);
    if(last<first)continue;
    best=Math.min(best,segmentDistanceSquared(point,{x:line.from.x+ux*first,y:line.from.y+uy*first},
      {x:line.from.x+ux*last,y:line.from.y+uy*last}));
  }
  return best;
}

/** Geometry uses canvas-local CSS pixels; faded/hidden render IDs are never selectable. */
export function pickAuthoredEdgeGeometry(point:AuthoredEdgePoint,lines:readonly AuthoredEdgePickGeometry[],
  visible:ReadonlySet<string>,accept:(relationId:string)=>boolean):RelationLineHit[]{
  const hits:RelationLineHit[]=[];let largestRadius=9;
  for(const line of lines){
    if(!visible.has(line.renderId)||!accept(line.relationId)||line.opacity<=0)continue;
    const radius=Math.max(9,line.widthPx/2+4);largestRadius=Math.max(largestRadius,radius);
    let distanceSquared=patternedDistance(point,line);
    for(const arrow of line.arrows)distanceSquared=Math.min(distanceSquared,segmentDistanceSquared(point,arrow.from,arrow.to));
    if(distanceSquared<radius*radius)hits.push({renderId:line.renderId,relationId:line.relationId,distanceSquared});
  }
  return closestRelationLines(hits,largestRadius);
}
