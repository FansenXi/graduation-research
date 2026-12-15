type Point={x:number;y:number};
export type RelationLineHit={relationId:string;renderId:string;distanceSquared:number};
export type SelectRelationLine=(id:string,screenRatio:number,lines?:readonly RelationLineHit[])=>void;

/** Each visible line is a selectable occurrence, even when the geometry overlaps. */
export function closestRelationLines(lines:Iterable<RelationLineHit>,radius=9):RelationLineHit[]{
  const byRenderId=new Map<string,RelationLineHit>();
  for(const line of lines){
    if(!Number.isFinite(line.distanceSquared)||line.distanceSquared>=radius*radius)continue;
    const previous=byRenderId.get(line.renderId);
    if(!previous||line.distanceSquared<previous.distanceSquared)byRenderId.set(line.renderId,line);
  }
  const hits=[...byRenderId.values()].sort((left,right)=>left.distanceSquared-right.distanceSquared);
  if(!hits.length)return [];
  const limit=(Math.sqrt(hits[0]!.distanceSquared)+2.5)**2;
  return hits.filter(hit=>hit.distanceSquared<=limit);
}

export function relationWeight(detailWeight:number,fromLevel:number,toLevel:number,selected:boolean){
  if(selected||Math.min(fromLevel,toLevel)>=2)return 1;
  const background=1-Math.max(0,Math.min(1,detailWeight));
  if(Math.max(fromLevel,toLevel)<2)return background*background*background;
  return .42+.58*background;
}

export function segmentDistanceSquared(point:Point,from:Point,to:Point){
  const dx=to.x-from.x,dy=to.y-from.y;
  const length=dx*dx+dy*dy;
  const fraction=length===0?0:Math.max(0,Math.min(1,((point.x-from.x)*dx+(point.y-from.y)*dy)/length));
  return (from.x+fraction*dx-point.x)**2+(from.y+fraction*dy-point.y)**2;
}

type BranchTarget={displayId:string;participantId:string};
/** A direct link has two pick segments. At their shared hub neither role was specifically chosen.
 * Never infer this from coordinates or relation ID alone: views can contain multiple appearances. */
export function sharedDirectHit(lines:readonly RelationLineHit[],branchFor:(id:string)=>BranchTarget|undefined,
  isDirect:(id:string)=>boolean):{relationId:string;displayId:string}|undefined {
  if(lines.length!==2)return;
  const [a,b]=lines;
  if(a.relationId!==b.relationId||!isDirect(a.relationId))return;
  const left=branchFor(a.renderId),right=branchFor(b.renderId);
  if(left&&right&&left.displayId===right.displayId&&left.participantId!==right.participantId)
    return {relationId:a.relationId,displayId:left.displayId};
}
