import type {AuthoredGraphProjection} from '../../core-model/src/index.js';
import type {Position} from './index.js';

const distance=(a:Position,b:Position)=>Math.hypot(a.x-b.x,a.y-b.y);
function centroid(points:readonly Position[]):Position{
  if(!points.length)return {x:0,y:0};
  return {x:points.reduce((s,p)=>s+p.x,0)/points.length,y:points.reduce((s,p)=>s+p.y,0)/points.length};
}

/** Use a bounded offset perpendicular to the longest local axis for short, collinear
 * or competing branches. No unanchored ELK coordinate may replace a manual position. */
function localHub(members:Position[],records:Position[],placed:Position[]):Position{
  // Invalid legacy displays may have no local participant. Keep the diagnostic and
  // identities intact, and anchor their hub within the owning layer.
  const center=centroid(members.length?members:records);
  const farthest=(p:Position)=>members.reduce((best,q)=>distance(p,q)>distance(p,best)?q:best,center);
  const a=farthest(center),b=farthest(a),length=distance(a,b);
  const normal=length?{x:(a.y-b.y)/length,y:(b.x-a.x)/length}:{x:0,y:1};
  const collinear=members.length>2&&members.every(p=>Math.abs((p.x-a.x)*normal.x+(p.y-a.y)*normal.y)<12);
  const clearance=(p:Position)=>{
    let gap=24;
    for(const record of records)gap=Math.min(gap,distance(p,record));
    for(const hub of placed)gap=Math.min(gap,distance(p,hub));
    return gap;
  };
  if(length&&!collinear&&clearance(center)>=24)return center;
  let best=center,score=-1;
  // Try both sides of the participant axis first. Rotated alternatives allow several
  // relations sharing the same participant(s) to retain individually pickable arms.
  for(const radius of length?[32,48,60]:[48,60]){
    for(const angle of [0,Math.PI,Math.PI/4,-Math.PI/4,3*Math.PI/4,-3*Math.PI/4,Math.PI/2,-Math.PI/2]){
      const c=Math.cos(angle),s=Math.sin(angle);
      const point={x:center.x+radius*(normal.x*c-normal.y*s),y:center.y+radius*(normal.y*c+normal.x*s)};
      const gap=clearance(point);
      if(gap>=24)return point;
      if(gap>score){best=point;score=gap;}
    }
  }
  return best;
}

/** Caller supplies the full graph before visibility filters, both at preparation
 * and during automatic refinement. Every layer has its own independent XY frame. */
export function placeAuthoredHubs(graph:AuthoredGraphProjection,positions:Map<string,Position>):void{
  const layers=new Map<string,{records:Position[];placed:Position[]}>();
  const recordLayers=new Map<string,string>();
  const nodes=[...graph.nodes].sort((a,b)=>a.renderId<b.renderId?-1:a.renderId>b.renderId?1:0);
  for(const node of nodes){
    if(!layers.has(node.layerId))layers.set(node.layerId,{records:[],placed:[]});
    if(node.kind!=='record')continue;
    const position=positions.get(node.renderId);
    if(!position)throw Error(`missing layout position ${node.nodeDisplayId}`);
    layers.get(node.layerId)!.records.push(position);
    recordLayers.set(node.renderId,node.layerId);
  }
  for(const node of nodes){
    if(node.kind!=='aggregate')continue;
    const {records,placed}=layers.get(node.layerId)!;
    const local=[...node.memberRenderIds].sort().filter(id=>recordLayers.get(id)===node.layerId);
    const point=localHub(local.map(id=>positions.get(id)!),records,placed);
    if(!Number.isFinite(point.x)||!Number.isFinite(point.y))throw Error(`missing hub position ${node.displayId}`);
    placed.push(point);
    positions.set(node.renderId,point);
  }
}
