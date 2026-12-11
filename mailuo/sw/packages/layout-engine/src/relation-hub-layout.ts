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
  optimizationSweeps:number;
}
export const DEFAULT_RELATION_HUB_LAYOUT:RelationHubLayoutOptions={
  nodeWidth:72,nodeHeight:44,hubClearance:12,candidateRings:4,candidatesPerRing:16,optimizationSweeps:4,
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
function overlapPenalty(a:Position,b:Position,o:RelationHubLayoutOptions):number{
  const dx=Math.max(0,o.nodeWidth/2+o.hubClearance-Math.abs(a.x-b.x));
  const dy=Math.max(0,o.nodeHeight/2+o.hubClearance-Math.abs(a.y-b.y));
  return dx*dy;
}
function orientation(a:Position,b:Position,c:Position):number{
  return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
}
function segmentsCross(a:Position,b:Position,c:Position,d:Position):boolean{
  const eps=1e-8;
  const ab1=orientation(a,b,c),ab2=orientation(a,b,d),cd1=orientation(c,d,a),cd2=orientation(c,d,b);
  return ((ab1>eps&&ab2< -eps)||(ab1< -eps&&ab2>eps))&&
    ((cd1>eps&&cd2< -eps)||(cd1< -eps&&cd2>eps));
}
function samePoint(a:Position,b:Position):boolean{return distance(a,b)<1e-6;}
function branchCrossingPenalty(candidate:Position,input:RelationHubInput,
  others:readonly RelationHubInput[],positions:ReadonlyMap<string,Position>):number{
  let crossings=0;
  for(const participant of input.participants){
    for(const other of others){
      const otherHub=positions.get(other.renderId);
      if(!otherHub)continue;
      for(const otherParticipant of other.participants){
        // Branches that meet at a genuinely shared entity are topologically connected, not crossings.
        if(samePoint(participant,otherParticipant))continue;
        if(segmentsCross(candidate,participant,otherHub,otherParticipant))crossings++;
      }
    }
  }
  return crossings*4000;
}
function localScore(candidate:Position,input:RelationHubInput,otherHubs:readonly Position[],
  options:RelationHubLayoutOptions):number{
  const participantPenalty=input.participants.reduce((sum,p)=>sum+overlapPenalty(candidate,p,options)*1000,0);
  const obstaclePenalty=input.obstacles.reduce((sum,p)=>sum+overlapPenalty(candidate,p,options)*1000,0);
  const hubPenalty=otherHubs.reduce((sum,p)=>sum+overlapPenalty(candidate,p,options)*1000,0);
  const lengths=input.participants.map(p=>distance(candidate,p));
  const mean=lengths.reduce((a,b)=>a+b,0)/lengths.length;
  const variance=lengths.reduce((a,d)=>a+(d-mean)**2,0)/lengths.length;
  return participantPenalty+obstaclePenalty+hubPenalty+variance+
    angularPenalty(candidate,input.participants)*mean*mean+
    mean*.08+distance(candidate,input.initial)*.015;
}
function candidatesFor(input:RelationHubInput,o:RelationHubLayoutOptions):Position[]{
  const cx=input.participants.reduce((sum,p)=>sum+p.x,0)/input.participants.length;
  const cy=input.participants.reduce((sum,p)=>sum+p.y,0)/input.participants.length;
  const radius=Math.max(o.nodeWidth,o.nodeHeight)+o.hubClearance;
  const candidates:Position[]=[{...input.initial},{x:cx,y:cy}];
  for(let ring=1;ring<=o.candidateRings;ring++)for(let index=0;index<o.candidatesPerRing;index++){
    const angle=TAU*index/o.candidatesPerRing;
    candidates.push({x:cx+Math.cos(angle)*radius*ring,y:cy+Math.sin(angle)*radius*ring});
  }
  const seen=new Set<string>();
  return candidates.filter(point=>{
    const key=point.x.toFixed(6)+':'+point.y.toFixed(6);
    if(seen.has(key))return false;seen.add(key);return true;
  });
}

/**
 * Jointly refine every relation hub within its own layer-local plane. Candidate scoring includes
 * record/hub clearance, branch balance, angular distribution and crossings against other relations.
 * Coordinate descent is deterministic and never compares positions from different layers.
 */
export function layoutRelationHubs(inputs:readonly RelationHubInput[],
  options:RelationHubLayoutOptions=DEFAULT_RELATION_HUB_LAYOUT):ReadonlyMap<string,Position>{
  const ordered=[...inputs].sort((a,b)=>a.layerId<b.layerId?-1:a.layerId>b.layerId?1:
    a.renderId<b.renderId?-1:a.renderId>b.renderId?1:0);
  for(const input of ordered)if(!input.participants.length)
    throw Error('relation hub requires at least one participant: '+input.renderId);
  const result=new Map<string,Position>();
  const byLayer=new Map<string,RelationHubInput[]>();
  for(const input of ordered){const list=byLayer.get(input.layerId)??[];list.push(input);byLayer.set(input.layerId,list);}
  for(const layerInputs of byLayer.values()){
    const candidates=new Map(layerInputs.map(input=>[input.renderId,candidatesFor(input,options)]));
    const positions=new Map(layerInputs.map(input=>[input.renderId,{...input.initial}]));
    for(let sweep=0;sweep<options.optimizationSweeps;sweep++){
      let changed=false;
      for(const input of layerInputs){
        const otherHubs=layerInputs.filter(other=>other.renderId!==input.renderId)
          .map(other=>positions.get(other.renderId)!);
        let best=positions.get(input.renderId)!;
        let bestScore=localScore(best,input,otherHubs,options)+
          branchCrossingPenalty(best,input,layerInputs.filter(other=>other.renderId!==input.renderId),positions);
        for(const candidate of candidates.get(input.renderId)!){
          const candidateScore=localScore(candidate,input,otherHubs,options)+
            branchCrossingPenalty(candidate,input,layerInputs.filter(other=>other.renderId!==input.renderId),positions);
          if(candidateScore<bestScore-1e-8){
            best=candidate;bestScore=candidateScore;
          }
        }
        const previous=positions.get(input.renderId)!;
        if(distance(previous,best)>1e-8){positions.set(input.renderId,{...best});changed=true;}
      }
      if(!changed)break;
    }
    for(const [id,point] of positions)result.set(id,point);
  }
  return result;
}
