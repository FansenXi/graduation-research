import {Line3,Vector3} from 'three';

type PositionedNode={position:Vector3};
export type MemberEdge={source:string;target:string};

export function separateMembers(nodes:Map<string,PositionedNode>,pinned:ReadonlySet<string>,gap:number){
  const placed:Vector3[]=[];
  const ordered=[...nodes].sort(([a],[b])=>Number(pinned.has(b))-Number(pinned.has(a)));
  for(const [id,node] of ordered){
    const origin=node.position.clone();
    if(!pinned.has(id)){
      for(let ring=1;placed.some(point=>point.distanceTo(node.position)<gap);ring++){
        const candidates=ring*8;
        for(let i=0;i<candidates;i++){
          const angle=2*Math.PI*i/candidates;
          node.position.set(origin.x+Math.cos(angle)*ring*gap,origin.y+Math.sin(angle)*ring*gap,origin.z);
          if(placed.every(point=>point.distanceTo(node.position)>=gap))break;
        }
      }
    }
    placed.push(node.position);
  }
}

export function countCrossings(nodes:Map<string,PositionedNode>,edges:MemberEdge[]){
  const side=(a:Vector3,b:Vector3,c:Vector3)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  let count=0;
  for(const [index,edge] of edges.entries()){
    const a=nodes.get(edge.source)!.position,b=nodes.get(edge.target)!.position;
    for(const other of edges.slice(index+1)){
      const c=nodes.get(other.source)!.position,d=nodes.get(other.target)!.position;
      if(side(a,b,c)*side(a,b,d)<-1e-8&&side(c,d,a)*side(c,d,b)<-1e-8)count++;
    }
  }
  return count;
}

export function countNodeEdgeConflicts(nodes:Map<string,PositionedNode>,edges:MemberEdge[]){
  const line=new Line3();
  const closest=new Vector3();
  let count=0;
  for(const {source,target} of edges){
    line.set(nodes.get(source)!.position,nodes.get(target)!.position);
    for(const [id,node] of nodes){
      if(id===source||id===target)continue;
      line.closestPointToPoint(node.position,true,closest);
      if(closest.distanceToSquared(node.position)<.18**2)count++;
    }
  }
  return count;
}

export function refineComposition(nodes:Map<string,PositionedNode>,edges:MemberEdge[],pinned:ReadonlySet<string>,gap:number){
  const movable=[...nodes].filter(([id])=>!pinned.has(id)).map(([,node])=>node);
  const length=()=>edges.reduce((sum,{source,target})=>sum+nodes.get(source)!.position.distanceTo(nodes.get(target)!.position),0);
  const maxLength=length()*1.15;
  let conflicts=countNodeEdgeConflicts(nodes,edges),crossings=countCrossings(nodes,edges);
  for(let pass=0;pass<3;pass++){
    for(const node of movable){
      const origin=node.position.clone();
      const best=origin.clone();
      for(const radius of [gap,2*gap])for(let direction=0;direction<12;direction++){
        const angle=direction*Math.PI/6;
        node.position.set(origin.x+Math.cos(angle)*radius,origin.y+Math.sin(angle)*radius,origin.z);
        if([...nodes.values()].some(other=>other!==node&&other.position.distanceTo(node.position)<gap))continue;
        if(length()>maxLength)continue;
        const nextConflicts=countNodeEdgeConflicts(nodes,edges);
        const nextCrossings=countCrossings(nodes,edges);
        if(nextConflicts<=conflicts&&nextCrossings<=crossings&&(nextConflicts<conflicts||nextCrossings<crossings)){
          conflicts=nextConflicts;
          crossings=nextCrossings;
          best.copy(node.position);
        }
      }
      node.position.copy(best);
    }
  }
  for(const [index,a] of movable.entries())for(const b of movable.slice(index+1)){
    const original=a.position.clone();
    a.position.copy(b.position);
    b.position.copy(original);
    const next=countCrossings(nodes,edges);
    if(next<crossings&&countNodeEdgeConflicts(nodes,edges)===conflicts&&length()<=maxLength){
      crossings=next;
    }else{
      b.position.copy(a.position);
      a.position.copy(original);
    }
  }
  return {conflicts,crossings};
}
