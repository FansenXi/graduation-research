import type {Position} from './index.js';

export interface RelationHubInput {
  renderId:string;
  initial:Position;
  participants:readonly Position[];
}
export interface RelationHubLayoutOptions {
  nodeWidth:number;
  nodeHeight:number;
  hubClearance:number;
  candidateRings:number;
  candidatesPerRing:number;
}
export const DEFAULT_RELATION_HUB_LAYOUT:RelationHubLayoutOptions={
  nodeWidth:72,nodeHeight:44,hubClearance:12,candidateRings:4,candidatesPerRing:16,
};
const TAU=Math.PI*2;
const distance=(a:Position,b:Position)=>Math.hypot(a.x-b.x,a.y-b.y);
const overlaps=(a:Position,b:Position,options:RelationHubLayoutOptions)=>{
  const halfW=options.nodeWidth/2+options.hubClearance;
  const halfH=options.nodeHeight/2+options.hubClearance;
  return Math.abs(a.x-b.x)<halfW&&Math.abs(a.y-b.y)<halfH;
};
function angularPenalty(hub:Position,participants:readonly Position[]):number{
  const angles=participants.map(point=>Math.atan2(point.y-hub.y,point.x-hub.x)).sort((a,b)=>a-b);
  if(angles.length<2)return 0;
  let penalty=0;
  for(let index=0;index<angles.length;index++){
    const next=angles[(index+1)%angles.length]!+(index===angles.length-1?TAU:0);
    const gap=next-angles[index]!;
    if(gap<Math.PI/Math.max(2,angles.length))penalty+=Math.pow(Math.PI/Math.max(2,angles.length)-gap,2);
  }
  return penalty;
}
function candidateScore(candidate:Position,input:RelationHubInput,allNodes:readonly Position[],
  otherHubs:readonly Position[],options:RelationHubLayoutOptions):number{
  if(input.participants.some(point=>overlaps(candidate,point,options)))return Infinity;
  if(otherHubs.some(point=>distance(candidate,point)<options.nodeWidth+options.hubClearance))return Infinity;
  const lengths=input.participants.map(point=>distance(candidate,point));
  if(lengths.some(length=>length<options.hubClearance))return Infinity;
  const mean=lengths.reduce((sum,value)=>sum+value,0)/lengths.length;
  const variance=lengths.reduce((sum,value)=>sum+Math.pow(value-mean,2),0)/lengths.length;
  const obstaclePenalty=allNodes.reduce((sum,point)=>sum+(overlaps(candidate,point,options)?1e6:0),0);
  return obstaclePenalty+variance+angularPenalty(candidate,input.participants)*mean*mean+
    mean*0.08+distance(candidate,input.initial)*0.015;
}
/**
 * Deterministically refine relation hubs after record positions are final. It keeps each hub a
 * derived geometry object, avoids participant/record boxes and nearby hubs, and prefers balanced
 * branch lengths with usable angular separation. Authored record coordinates are never modified.
 */
export function layoutRelationHubs(inputs:readonly RelationHubInput[],recordPositions:readonly Position[],
  options:RelationHubLayoutOptions=DEFAULT_RELATION_HUB_LAYOUT):ReadonlyMap<string,Position>{
  const ordered=[...inputs].sort((a,b)=>a.renderId<b.renderId?-1:a.renderId>b.renderId?1:0);
  const result=new Map<string,Position>();
  for(const input of ordered){
    if(!input.participants.length)throw Error('relation hub requires at least one participant: '+input.renderId);
    const cx=input.participants.reduce((sum,point)=>sum+point.x,0)/input.participants.length;
    const cy=input.participants.reduce((sum,point)=>sum+point.y,0)/input.participants.length;
    const extent=Math.max(options.nodeWidth,options.nodeHeight)+options.hubClearance;
    const candidates:Position[]=[input.initial,{x:cx,y:cy}];
    for(let ring=1;ring<=options.candidateRings;ring++){
      const radius=extent*ring;
      for(let index=0;index<options.candidatesPerRing;index++){
        const angle=TAU*index/options.candidatesPerRing;
        candidates.push({x:cx+Math.cos(angle)*radius,y:cy+Math.sin(angle)*radius});
      }
    }
    let best:Position|undefined,bestScore=Infinity;
    for(const candidate of candidates){
      const score=candidateScore(candidate,input,recordPositions,
        [...result.values()],options);
      if(score<bestScore-1e-9){best=candidate;bestScore=score;}
    }
    if(!best||!Number.isFinite(bestScore))throw Error('unable to place relation hub: '+input.renderId);
    result.set(input.renderId,best);
  }
  return result;
}
