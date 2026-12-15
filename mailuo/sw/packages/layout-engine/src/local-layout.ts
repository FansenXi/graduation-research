import bundledElk from 'elkjs/lib/elk.bundled.js';
import type {ELK,ElkNode} from 'elkjs/lib/elk-api.js';
import type {Position} from './index.js';
import {boxWidth,boxHeight,componentAspect,componentSpacing} from './component-grid.js';

export type LayoutConstraint=
  | {kind:'fixed';id:string;position:Position}
  | {kind:'group';ids:string[]}
  | {kind:'order';ids:string[]}
  | {kind:'align';ids:string[];axis:'x'|'y'}
  | {kind:'relative';before:string;after:string;axis:'x'|'y'}
  | {kind:'preference';position:Position};

export interface LocalLayoutProblem {
  nodes:string[];
  edges:{source:string;target:string}[];
  constraints:LayoutConstraint[];
  /** Preserve intentionally coincident authored positions; automatic nodes still avoid them. */
  allowOverlappingFixed?:boolean;
}
export interface LocalLayoutResult {
  positions:Record<string,Position>;
  conflicts:string[];
}
export interface LocalLayoutAdapter {
  id:string;
  layout(problem:LocalLayoutProblem):Promise<LocalLayoutResult>;
}

export const layeredLayout:LocalLayoutAdapter={
  id:'elk-layered',
  async layout({nodes,edges,constraints,allowOverlappingFixed=false}){
    const ids=new Set(nodes),conflicts:string[]=[];
    const fixed=new Map<string,Position>();
    const links=edges.map(edge=>({...edge}));
    const orders:string[][]=[];
    let center:Position={x:0,y:0};
    if(ids.size!==nodes.length)conflicts.push('节点 ID 重复');
    const requireIds=(refs:string[])=>{
      for(const id of refs)if(!ids.has(id))conflicts.push('未知节点 '+id);
    };
    for(const edge of edges)requireIds([edge.source,edge.target]);
    for(const constraint of constraints){
      switch(constraint.kind){
        case 'fixed': {
          requireIds([constraint.id]);
          const old=fixed.get(constraint.id),next=constraint.position;
          if(!Number.isFinite(next.x)||!Number.isFinite(next.y))conflicts.push('固定坐标无效 '+constraint.id);
          if(old&&(old.x!==next.x||old.y!==next.y))conflicts.push('固定坐标冲突 '+constraint.id);
          fixed.set(constraint.id,next);
          break;
        }
        case 'order':
          requireIds(constraint.ids);
          orders.push(constraint.ids);
          links.push(...constraint.ids.slice(1).map((target,i)=>({source:constraint.ids[i]!,target})));
          break;
        case 'preference': center=constraint.position;break;
        default: conflicts.push('当前布局适配器暂不支持 '+constraint.kind);break;
      }
    }
    if(!Number.isFinite(center.x)||!Number.isFinite(center.y))conflicts.push('布局中心坐标无效');
    if(conflicts.length||!nodes.length)return {positions:{},conflicts};
    const Elk=bundledElk as unknown as new()=>ELK;
    const elk=new Elk();
    const result=await elk.layout<ElkNode & {children:ElkNode[]}>({id:'local',layoutOptions:{
      'elk.algorithm':'layered','elk.direction':'RIGHT','elk.layered.feedbackEdges':'true',
      'elk.aspectRatio':String(componentAspect),'elk.spacing.componentComponent':String(componentSpacing),
      'elk.spacing.nodeNode':'24','elk.layered.spacing.nodeNodeBetweenLayers':'44',
    },children:nodes.map(id=>({id,width:boxWidth,height:boxHeight})),edges:links.map((edge,index)=>({id:'edge-'+index,sources:[edge.source],targets:[edge.target]}))});
    const positions=Object.fromEntries((result.children??[]).map(node=>[
      node.id,fixed.get(node.id)??{x:center.x+(node.x??0)+boxWidth/2-(result.width??0)/2,y:center.y+(node.y??0)+boxHeight/2-(result.height??0)/2},
    ]));
    const overlaps=(first:Position,second:Position)=>Math.abs(first.x-second.x)<boxWidth&&Math.abs(first.y-second.y)<boxHeight;

/** Proper segment crossing; shared endpoints and collinear touching do not count as a crossing. */
function segmentsCross(a:Position,b:Position,c:Position,d:Position):boolean{
  const side=(p:Position,q:Position,r:Position)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);
  const ab1=side(a,b,c),ab2=side(a,b,d),cd1=side(c,d,a),cd2=side(c,d,b);
  if(((ab1>0&&ab2<0)||(ab1<0&&ab2>0))&&((cd1>0&&cd2<0)||(cd1<0&&cd2>0)))return true;
  return false;
}

/**
 * Displace one automatic node to the nearest free slot. Fixed nodes never move. Candidates are
 * searched along the adjacency centroid first, then orthogonally, preferring the smallest move
 * and the fewest new edge crossings instead of blindly pushing the node down by one grid step.
 */
function resolveOverlap(id:string,start:Position,occupied:readonly Position[],
  links:readonly {source:string;target:string}[],placed:ReadonlyMap<string,Position>):Position{
  if(!occupied.some(other=>overlaps(start,other)))return start;
  let sx=0,sy=0,neighbors=0;
  for(const link of links){
    const other=link.source===id?link.target:link.target===id?link.source:null;
    const position=other?placed.get(other):undefined;
    if(!position)continue;
    sx+=position.x;sy+=position.y;neighbors++;
  }
  let direction={x:0,y:-1};
  if(neighbors){
    const centroid={x:sx/neighbors,y:sy/neighbors};
    const dx=start.x-centroid.x,dy=start.y-centroid.y,length=Math.hypot(dx,dy);
    if(length>1e-6)direction={x:dx/length,y:dy/length};
  }
  const perpendicular={x:-direction.y,y:direction.x};
  const candidates:Position[]=[];
  for(let step=1;step<=12;step++){
    const along=step*52,across=step*76,down=step*48;
    candidates.push({x:start.x+direction.x*along,y:start.y+direction.y*along},
      {x:start.x-direction.x*along,y:start.y-direction.y*along},
      {x:start.x+perpendicular.x*across,y:start.y+perpendicular.y*across},
      {x:start.x-perpendicular.x*across,y:start.y-perpendicular.y*across},
      {x:start.x+across,y:start.y},{x:start.x-across,y:start.y},
      {x:start.x,y:start.y+down},{x:start.x,y:start.y-down});
  }
  const incident=links.filter(link=>link.source===id||link.target===id);
  const candidateCrossings=(point:Position)=>{
    let crossings=0;
    for(const link of incident){
      const other=link.source===id?link.target:link.source;
      const end=placed.get(other);if(!end)continue;
      for(const edge of links){
        if(edge.source===id||edge.target===id)continue;
        const from=placed.get(edge.source),to=placed.get(edge.target);
        if(!from||!to)continue;
        if(segmentsCross(point,end,from,to))crossings++;
      }
    }
    return crossings;
  };
  let best:{point:Position;score:number}|null=null;
  for(const candidate of candidates){
    if(occupied.some(other=>overlaps(candidate,other)))continue;
    const move=Math.hypot(candidate.x-start.x,candidate.y-start.y);
    const alignment=direction.x*(candidate.x-start.x)+direction.y*(candidate.y-start.y);
    const score=move*.2-alignment*.08+candidateCrossings(candidate)*10;
    if(!best||score<best.score-1e-9||(Math.abs(score-best.score)<1e-9&&move<Math.hypot(best.point.x-start.x,best.point.y-start.y)))
      best={point:candidate,score};
  }
  if(best)return best.point;
  // Dense fixed neighbourhoods can exhaust the ring search; keep a bounded deterministic fallback.
  for(let step=1;step<=256;step++){
    const point={x:start.x,y:start.y+step*48};
    if(!occupied.some(other=>overlaps(point,other)))return point;
  }
  return start;
}

    if(!allowOverlappingFixed)for(const [id,point] of fixed)for(const [other,candidate] of fixed){
      if(id<other&&overlaps(point,candidate))conflicts.push('固定位置发生重叠 '+id+' / '+other);
    }
    const occupied=[...fixed.values()];
    const placed=new Map<string,Position>(fixed);
    for(const id of nodes){
      if(fixed.has(id))continue;
      const point=positions[id]!;
      const resolved=resolveOverlap(id,point,occupied,links,placed);
      positions[id]=resolved;
      occupied.push(resolved);placed.set(id,resolved);
    }
    for(const order of orders){
      if(order.slice(1).some((id,index)=>positions[id]!.x<=positions[order[index]!]!.x))
        conflicts.push('布局无法满足阅读顺序 '+order.join(' → '));
    }
    return {positions:conflicts.length?{}:positions,conflicts};
  },
};
