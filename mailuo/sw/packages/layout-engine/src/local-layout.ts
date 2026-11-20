import bundledElk from 'elkjs/lib/elk.bundled.js';
import type {ELK,ElkNode} from 'elkjs/lib/elk-api.js';
import type {Position} from './index.js';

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
      'elk.spacing.nodeNode':'24','elk.layered.spacing.nodeNodeBetweenLayers':'44',
    },children:nodes.map(id=>({id,width:72,height:44})),edges:links.map((edge,index)=>({id:'edge-'+index,sources:[edge.source],targets:[edge.target]}))});
    const positions=Object.fromEntries((result.children??[]).map(node=>[
      node.id,fixed.get(node.id)??{x:center.x+(node.x??0)+36-(result.width??0)/2,y:center.y+(node.y??0)+22-(result.height??0)/2},
    ]));
    const overlaps=(first:Position,second:Position)=>Math.abs(first.x-second.x)<72&&Math.abs(first.y-second.y)<44;
    if(!allowOverlappingFixed)for(const [id,point] of fixed)for(const [other,candidate] of fixed){
      if(id<other&&overlaps(point,candidate))conflicts.push('固定位置发生重叠 '+id+' / '+other);
    }
    const occupied=[...fixed.values()];
    for(const id of nodes){
      if(fixed.has(id))continue;
      const point=positions[id]!;
      while(occupied.some(other=>overlaps(point,other)))point.y+=64;
      occupied.push(point);
    }
    for(const order of orders){
      if(order.slice(1).some((id,index)=>positions[id]!.x<=positions[order[index]!]!.x))
        conflicts.push('布局无法满足阅读顺序 '+order.join(' → '));
    }
    return {positions:conflicts.length?{}:positions,conflicts};
  },
};
