import type {Position} from './index.js';

export interface RelationHubInput {
  renderId:string;
  layerId:string;
  initial:Position;
  participants:readonly Position[];
  obstacles:readonly Position[];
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
const overlaps=(a:Position,b:Position,o:RelationHubLayoutOptions)=>
  Math.abs(a.x-b.x)<o.nodeWidth/2+o.hubClearance&&Math.abs(a.y-b.y)<o.nodeHeight/2+o.hubClearance;

function angularPenalty(hub:Position,participants:readonly Position[]):number{
  const angles=participants.map(p=>Math.atan2(p.y-hub.y,p.x-hub.x)).sort((a,b)=>a-b);
  if(angles.length<2)return 0;
  const target=TAU/angles.length;
  let penalty=0;
  for(let i=0;i<angles.length;i++){
    const next=angles[(i+1)%angles.length]!+(i===angles.length-1?TAU:0);
    penalty+=(next-angles[i]!-target)**2;
  }
  return penalty;
}
function overlapPenalty(candidate:Position,point:Position,o:RelationHubLayoutOptions):number{
  const dx=Math.max(0,o.nodeWidth/2+o.hubClearance-Math.abs(candidate.x-point.x));
  const dy=Math.max(0,o.nodeHeight/2+o.hubClearance-Math.abs(candidate.y-point.y));
  return dx*dy;
}
function score(candidate:Position,input:RelationHubInput,otherHubs:readonly Position[],o:RelationHubLayoutOptions):number{
  const participantPenalty=input.participants.reduce((sum,p)=>sum+overlapPenalty(candidate,p,o)*1000,0);
  const obstaclePenalty=input.obstacles.reduce((sum,p)=>sum+overlapPenalty(candidate,p,o)*1000,0);
  const hubPenalty=otherHubs.reduce((sum,p)=>sum+overlapPenalty(candidate,p,o)*1000,0);
  const lengths=input.participants.map(p=>distance(candidate,p));
  const mean=lengths.reduce((a,b)=>a+b,0)/lengths.length;
  const variance=lengths.reduce((a,d)=>a+(d-mean)**2,0)/lengths.length;
  return participantPenalty+obstaclePenalty+hubPenalty+variance+
    angularPenalty(candidate,input.participants)*mean*mean+
    mean*.08+distance(candidate,input.initial)*.015;
}

/**
 * Place relation hubs independently per layer-local plane. Coordinates from different layers are
 * never compared. Every input carries obstacle positions already expressed in its own local space.
 */
export function layoutRelationHubs(inputs:readonly RelationHubInput[],
  o:RelationHubLayoutOptions=DEFAULT_RELATION_HUB_LAYOUT):ReadonlyMap<string,Position>{
  const ordered=[...inputs].sort((a,b)=>
    a.layerId<b.layerId?-1:a.layerId>b.layerId?1:
    a.renderId<b.renderId?-1:a.renderId>b.renderId?1:0);
  const result=new Map<string,Position>();
  const placedByLayer=new Map<string,Position[]>();
  for(const input of ordered){
    if(!input.participants.length)throw Error('relation hub requires at least one participant: '+input.renderId);
    const cx=input.participants.reduce((s,p)=>s+p.x,0)/input.participants.length;
    const cy=input.participants.reduce((s,p)=>s+p.y,0)/input.participants.length;
    const radius=Math.max(o.nodeWidth,o.nodeHeight)+o.hubClearance;
    const candidates:Position[]=[input.initial,{x:cx,y:cy}];
    for(let ring=1;ring<=o.candidateRings;ring++){
      for(let i=0;i<o.candidatesPerRing;i++){
        const angle=TAU*i/o.candidatesPerRing;
        candidates.push({x:cx+Math.cos(angle)*radius*ring,y:cy+Math.sin(angle)*radius*ring});
      }
    }
    let best:Position|undefined,bestScore=Infinity;
    for(const candidate of candidates){
      const value=score(candidate,input,placedByLayer.get(input.layerId)??[],o);
      if(value<bestScore-1e-9){best=candidate;bestScore=value;}
    }
    // Dense authored neighbourhoods may have no collision-free candidate. Keep the least-conflicting
    // deterministic candidate instead of failing the entire editor layout; the remaining overlap is
    // measurable and can be surfaced by the layout diagnostics.
    if(!best||!Number.isFinite(bestScore))best={...input.initial};
    result.set(input.renderId,best);
    const layerHubs=placedByLayer.get(input.layerId)??[];
    layerHubs.push(best);placedByLayer.set(input.layerId,layerHubs);
  }
  return result;
}
