export interface LabelRect {x:number;y:number;width:number;height:number;}
const labelOverlaps=(a:LabelRect,b:LabelRect,padding:number)=>
  a.x<b.x+b.width+padding&&a.x+a.width+padding>b.x&&a.y<b.y+b.height+padding&&a.y+a.height+padding>b.y;

type Point={x:number;y:number};
export interface LabelLine {renderId:string;relationId:string;displayId?:string;from:Point;to:Point;}
export interface EdgeLabelRequest {renderId:string;relationId:string;displayId?:string;scope?:'relation'|'branch';width:number;height:number;
  /** Layout-owned caption position for this exact branch. Runtime placement may still reject it. */
  preferred?:{t:number;side:'above'|'below'};
  /** Prefer the hub shared by the two branches of a direct relation. */
  centered?:boolean;}
export interface EdgeLabelPlacement {rect:LabelRect;anchor:Point;anchorLineId:string;resolved:boolean;
  /** Whether this caption used the layout-owned preferred anchor or a runtime fallback. */
  source:'layout'|'fallback';}

/** Fallback anchors are fixed so rendering order cannot silently choose a caption position. */
const fallbackOrder=[
  {t:.5,side:'above' as const},
  {t:.5,side:'below' as const},
  {t:1/3,side:'above' as const},
  {t:1/3,side:'below' as const},
  {t:2/3,side:'above' as const},
  {t:2/3,side:'below' as const},
  ...[.4,.6,.25,.75,.15,.85].flatMap(t=>[{t,side:'above' as const},{t,side:'below' as const}]),
];

/** The only conversion from layout side semantics to canvas normal direction. */
const sideDirection=(side:'above'|'below')=>side==='above'?-1:1;

function pointDistanceSquared(p:Point,a:Point,b:Point){
  const x=b.x-a.x,y=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));
  return (p.x-a.x-t*x)**2+(p.y-a.y-t*y)**2;
}
export function lineIntersectsRect(line:LabelLine,box:LabelRect){
  // Liang–Barsky clipping, with no temporary arrays per obstacle. The
  // rectangle boundary is inclusive, including zero-length segments.
  const {from,to}=line;
  const dx=to.x-from.x,dy=to.y-from.y,right=box.x+box.width,bottom=box.y+box.height;
  let lo=0,hi=1;
  if(dx===0){if(from.x<box.x||from.x>right)return false;}
  else{
    lo=Math.max(0,((dx>0?box.x:right)-from.x)/dx);
    hi=Math.min(1,((dx>0?right:box.x)-from.x)/dx);
    if(lo>hi)return false;
  }
  if(dy===0)return from.y>=box.y&&from.y<=bottom;
  lo=Math.max(lo,((dy>0?box.y:bottom)-from.y)/dy);
  hi=Math.min(hi,((dy>0?bottom:box.y)-from.y)/dy);
  return lo<=hi;
}

/** Place measured relation captions close to their own actual branch, without hiding any. */
export function placeEdgeLabels(requests:readonly EdgeLabelRequest[],lines:readonly LabelLine[],obstacles:readonly LabelRect[],
  width:number,height:number):Map<string,EdgeLabelPlacement>{
  if(!requests.length)return new Map();
  const byId=new Map<string,LabelLine>();
  for(const line of lines)byId.set(line.renderId,line);
  const candidates=requests.flatMap(request=>{
    const line=byId.get(request.renderId);if(!line)return [];
    const sameDisplay=request.scope==='relation'&&request.displayId?lines.filter(item=>item.displayId===request.displayId):[];
    const sources=request.scope==='relation'&&sameDisplay.length===2?[line,...sameDisplay.filter(item=>item.renderId!==line.renderId)]:[line];
    const options:{rect:LabelRect;anchor:Point;anchorLineId:string;source:'layout'|'fallback'}[]=[];
    // A wide chip offset along the normal of a steep stroke can look
    // disconnected, even with a small gap at the corner. Use the junction
    // as an inline label when both opposite arms stay long enough to see
    // and click, and it cannot conceal a different line or a marker.
    if(request.centered&&sources.length===2){
      const [a,b]=sources as [LabelLine,LabelLine];
      const anchor={x:(a.from.x+b.from.x)/2,y:(a.from.y+b.from.y)/2};
      const rect={x:anchor.x-request.width/2,y:anchor.y-request.height/2,width:request.width,height:request.height};
      const clearArm=(arm:LabelLine)=>{
        const dx=arm.to.x-anchor.x,dy=arm.to.y-anchor.y,length=Math.hypot(dx,dy);
        if(!length||!lineIntersectsRect(arm,rect))return false;
        const across=(Math.abs(dy)*rect.width+Math.abs(dx)*rect.height)/(2*length);
        const along=(Math.abs(dx)*rect.width+Math.abs(dy)*rect.height)/(2*length);
        return across>rect.height&&length>=along+rect.height;
      };
      if((a.to.x-anchor.x)*(b.to.x-anchor.x)+(a.to.y-anchor.y)*(b.to.y-anchor.y)<0&&
        rect.x>=4&&rect.y>=4&&rect.x+rect.width<=width-4&&rect.y+rect.height<=height-4&&
        clearArm(a)&&clearArm(b)&&!obstacles.some(box=>labelOverlaps(rect,box,2))&&
        !lines.some(other=>other.displayId!==request.displayId&&lineIntersectsRect(other,rect)))
        options.push({rect,anchor,anchorLineId:line.renderId,source:'fallback'});
    }
    for(const source of sources){
      const dx=source.to.x-source.from.x,dy=source.to.y-source.from.y,length=Math.hypot(dx,dy);
      if(length<1)continue;
      const nx=-dy/length,ny=dx/length;
      // All anchors on this branch share its unit normal and caption extent.
      const normalExtent=Math.abs(nx)*request.width/2+Math.abs(ny)*request.height/2+7;
      const preferred=!request.centered&&source===line?request.preferred:undefined;
      const tryAnchor=(t:number,side:'above'|'below',origin:'layout'|'fallback')=>{
        const direction=sideDirection(side);
        const anchor={x:source.from.x+dx*t,y:source.from.y+dy*t};
        const center={x:anchor.x+nx*direction*normalExtent,y:anchor.y+ny*direction*normalExtent};
        const rect={x:center.x-request.width/2,y:center.y-request.height/2,width:request.width,height:request.height};
        if(rect.x<4||rect.y<4||rect.x+rect.width>width-4||rect.y+rect.height>height-4)return;
        for(const box of obstacles)if(labelOverlaps(rect,box,2))return;
        const own=pointDistanceSquared(center,source.from,source.to);
        for(const other of lines){
          if(other.renderId===source.renderId||source.displayId&&other.displayId===source.displayId)continue;
          if(lineIntersectsRect(other,rect)||pointDistanceSquared(center,other.from,other.to)+1<own)return;
        }
        options.push({rect,anchor,anchorLineId:source.renderId,source:origin});
      };
      // Fallback pairs are unique per branch. Only a preferred anchor can
      // duplicate one, and it must pass exactly the same obstacle checks.
      if(preferred&&Number.isFinite(preferred.t)&&preferred.t>=0&&preferred.t<=1)
        tryAnchor(preferred.t,preferred.side,'layout');
      const order=request.centered?[0,.15,.3,.5,.7,.85].flatMap(t=>[{t,side:'above' as const},{t,side:'below' as const}]):fallbackOrder;
      for(const {t,side} of order){
        if(preferred?.t===t&&preferred.side===side)continue;
        tryAnchor(t,side,'fallback');
      }
    }
    return options.length?[{request,options}]:[];
  });
  // The fewest available positions gets first choice, then stable IDs break ties.
  candidates.sort((a,b)=>a.options.length-b.options.length||(a.request.renderId<b.request.renderId?-1:a.request.renderId>b.request.renderId?1:0));
  const result=new Map<string,EdgeLabelPlacement>(),occupied:{id:string;rect:LabelRect;options:typeof candidates[number]['options']}[]=[];
  for(const candidate of candidates){
    let chosen=candidate.options.find(option=>!occupied.some(item=>labelOverlaps(option.rect,item.rect,2)));
    if(!chosen){
      // At most one previously placed caption may be moved to another of its
      // own branch anchors. This bounds work and keeps IDs/ownership unchanged.
      for(const previous of occupied){
        const alternative=previous.options.find(option=>!occupied.some(item=>item!==previous&&labelOverlaps(option.rect,item.rect,2))&&
          candidate.options.some(next=>!labelOverlaps(next.rect,option.rect,2)&&!occupied.some(item=>item!==previous&&labelOverlaps(next.rect,item.rect,2))));
        if(!alternative)continue;
        const next=candidate.options.find(option=>!labelOverlaps(option.rect,alternative.rect,2)&&
          !occupied.some(item=>item!==previous&&labelOverlaps(option.rect,item.rect,2)))!;
        previous.rect=alternative.rect;result.set(previous.id,{...alternative,resolved:true});chosen=next;break;
      }
    }
    if(!chosen)continue;
    occupied.push({id:candidate.request.renderId,rect:chosen.rect,options:candidate.options});result.set(candidate.request.renderId,{...chosen,resolved:true});
  }
  return result;
}
