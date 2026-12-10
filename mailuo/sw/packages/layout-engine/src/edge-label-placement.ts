export interface LabelRect {x:number;y:number;width:number;height:number;}
const labelOverlaps=(a:LabelRect,b:LabelRect,padding:number)=>
  a.x<b.x+b.width+padding&&a.x+a.width+padding>b.x&&a.y<b.y+b.height+padding&&a.y+a.height+padding>b.y;

type Point={x:number;y:number};
export interface LabelLine {renderId:string;relationId:string;displayId?:string;from:Point;to:Point;}
export interface EdgeLabelRequest {renderId:string;relationId:string;displayId?:string;scope?:'relation'|'branch';width:number;height:number;}
export interface EdgeLabelPlacement {rect:LabelRect;anchor:Point;anchorLineId:string;resolved:boolean;}

function pointDistanceSquared(p:Point,a:Point,b:Point){
  const x=b.x-a.x,y=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));
  return (p.x-a.x-t*x)**2+(p.y-a.y-t*y)**2;
}
export function lineIntersectsRect(line:LabelLine,box:LabelRect){
  let lo=0,hi=1;const x=line.to.x-line.from.x,y=line.to.y-line.from.y;
  for(const [p,q] of [[-x,line.from.x-box.x],[x,box.x+box.width-line.from.x],[-y,line.from.y-box.y],[y,box.y+box.height-line.from.y]]){
    if(p===0&&q<0)return false;
    if(p!==0){const t=q/p;if(p<0)lo=Math.max(lo,t);else hi=Math.min(hi,t);if(lo>hi)return false;}
  }
  return true;
}

/** Place measured relation captions close to their own actual branch, without hiding any. */
export function placeEdgeLabels(requests:readonly EdgeLabelRequest[],lines:readonly LabelLine[],obstacles:readonly LabelRect[],
  width:number,height:number):Map<string,EdgeLabelPlacement>{
  const byId=new Map(lines.map(line=>[line.renderId,line]));
  const candidates=requests.flatMap(request=>{
    const line=byId.get(request.renderId);if(!line)return [];
    const sameDisplay=request.displayId?lines.filter(item=>item.displayId===request.displayId):[];
    const sources=request.scope==='relation'&&sameDisplay.length===2?[line,...sameDisplay.filter(item=>item.renderId!==line.renderId)]:[line];
    const options:{rect:LabelRect;anchor:Point;anchorLineId:string}[]=[];
    for(const source of sources){
      const dx=source.to.x-source.from.x,dy=source.to.y-source.from.y,length=Math.hypot(dx,dy);if(length<1)continue;
      const nx=-dy/length,ny=dx/length;
      for(const t of [.5,1/3,2/3])for(const side of [-1,1]){
      const anchor={x:source.from.x+dx*t,y:source.from.y+dy*t};
      // The nearest edge of the label remains within a short visual distance of its branch.
      const normalExtent=Math.abs(nx)*request.width/2+Math.abs(ny)*request.height/2+7;
      const center={x:anchor.x+nx*side*normalExtent,y:anchor.y+ny*side*normalExtent};
      const rect={x:center.x-request.width/2,y:center.y-request.height/2,width:request.width,height:request.height};
      if(rect.x<4||rect.y<4||rect.x+rect.width>width-4||rect.y+rect.height>height-4)continue;
      if(obstacles.some(box=>labelOverlaps(rect,box,2)))continue;
      const own=pointDistanceSquared(center,source.from,source.to);
      if(lines.some(other=>other.renderId!==source.renderId&&(!source.displayId||other.displayId!==source.displayId)&&
        (lineIntersectsRect(other,rect)||pointDistanceSquared(center,other.from,other.to)+1<own)))continue;
      options.push({rect,anchor,anchorLineId:source.renderId});
    }}
    return [{request,line,options}];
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
