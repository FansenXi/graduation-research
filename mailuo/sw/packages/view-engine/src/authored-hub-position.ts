type Position={x:number;y:number};

const CLEARANCE=24,CELL=64,MAX_COLLISIONS=64;
const distance=(a:Position,b:Position)=>Math.hypot(a.x-b.x,a.y-b.y);
function centroid(points:readonly Position[]):Position{
  if(!points.length)return {x:0,y:0};
  return {x:points.reduce((s,p)=>s+p.x,0)/points.length,y:points.reduce((s,p)=>s+p.y,0)/points.length};
}

type RecordIndex={coordinates:Float64Array;cells:Map<string,number[]>};
const cellKey=(x:number,y:number)=>`${x}:${y}`;
function recordIndex(records:readonly Position[]):RecordIndex{
  const coordinates=new Float64Array(records.length*2),cells=new Map<string,number[]>();
  records.forEach((point,i)=>{
    coordinates[i*2]=point.x;coordinates[i*2+1]=point.y;
    const key=cellKey(Math.floor(point.x/CELL),Math.floor(point.y/CELL)),bucket=cells.get(key);
    if(bucket)bucket.push(i);else cells.set(key,[i]);
  });
  return {coordinates,cells};
}

/** Visit each record near a segment at most once. Very long segments scan the
 * records instead of walking an unbounded number of empty grid cells. */
function visitNear(index:RecordIndex,from:Position,to:Position,visit:(id:number,x:number,y:number)=>boolean):boolean{
  const {coordinates,cells}=index,count=coordinates.length/2;
  const dx=to.x-from.x,dy=to.y-from.y,steps=Math.ceil(Math.max(Math.abs(dx),Math.abs(dy))/CELL);
  const tryRecord=(id:number)=>visit(id,coordinates[id*2]!,coordinates[id*2+1]!);
  if((steps+1)*9>count*2){
    for(let id=0;id<count;id++)if(!tryRecord(id))return false;
    return true;
  }
  const seen=new Set<string>();
  for(let step=0;step<=steps;step++){
    const t=steps?step/steps:0,cx=Math.floor((from.x+dx*t)/CELL),cy=Math.floor((from.y+dy*t)/CELL);
    for(let ox=-1;ox<=1;ox++)for(let oy=-1;oy<=1;oy++){
      const key=cellKey(cx+ox,cy+oy);if(seen.has(key))continue;seen.add(key);
      for(const id of cells.get(key)??[])if(!tryRecord(id))return false;
    }
  }
  return true;
}

function segmentDistanceSquared(x:number,y:number,from:Position,to:Position):number{
  const dx=to.x-from.x,dy=to.y-from.y,length=dx*dx+dy*dy;
  const t=length?Math.max(0,Math.min(1,((x-from.x)*dx+(y-from.y)*dy)/length)):0;
  return (x-from.x-t*dx)**2+(y-from.y-t*dy)**2;
}

/** Build one immutable record index for a layer's current layout pass. */
export function createAuthoredHubPositioner(records:readonly Position[]){
  const index=recordIndex(records);
  return (members:readonly Position[],placed:readonly Position[]):Position=>{
  // Invalid legacy displays may have no local participant. Keep the diagnostic and
  // identities intact, and anchor their hub within the owning layer.
  const center=centroid(members.length?members:records);
  const farthest=(p:Position)=>members.reduce((best,q)=>distance(p,q)>distance(p,best)?q:best,center);
  const a=farthest(center),b=farthest(a),length=distance(a,b);
  const normal=length?{x:(a.y-b.y)/length,y:(b.x-a.x)/length}:{x:0,y:1};
  const collinear=members.length>2&&members.every(p=>Math.abs((p.x-a.x)*normal.x+(p.y-a.y)*normal.y)<12);
  const clearance=(p:Position)=>{
    let gap=24;
    visitNear(index,p,p,(_id,x,y)=>{gap=Math.min(gap,Math.hypot(p.x-x,p.y-y));return gap>0;});
    for(const hub of placed)gap=Math.min(gap,distance(p,hub));
    return gap;
  };
  const angles=[0,Math.PI,Math.PI/4,-Math.PI/4,3*Math.PI/4,-3*Math.PI/4,Math.PI/2,-Math.PI/2];
  const candidate=(radius:number,angle:number)=>{
    const c=Math.cos(angle),s=Math.sin(angle);
    return {x:center.x+radius*(normal.x*c-normal.y*s),y:center.y+radius*(normal.y*c+normal.x*s)};
  };
  let initial=center;
  if(!length||collinear||clearance(center)<CLEARANCE){
    let best=center,score=-1,done=false;
    // Keep the existing hub choice unless a branch actually crosses another record.
    for(const radius of length?[32,48,60]:[48,60]){
      for(const angle of angles){
        const point=candidate(radius,angle),gap=clearance(point);
        if(gap>=CLEARANCE){initial=point;done=true;break;}
        if(gap>score){best=point;score=gap;}
      }
      if(done)break;
    }
    if(!done)initial=best;
  }
  if(!length)return initial;

  // The virtual hub may be clear while one of its branches passes through a
  // different record. Preserve every collision-free branch when trying a new hub.
  const baseline: Set<number>[]=[];let total=0,overflow=false;
  for(const end of members){
    const hits=new Set<number>();
    visitNear(index,initial,end,(id,x,y)=>{
      // A record coincident with the endpoint cannot be avoided by moving the hub.
      if(x===end.x&&y===end.y)return true;
      if(segmentDistanceSquared(x,y,initial,end)<CLEARANCE**2){hits.add(id);total++;}
      if(total>MAX_COLLISIONS){overflow=true;return false;}
      return true;
    });
    baseline.push(hits);
    if(overflow)return initial;
  }
  if(!total)return initial;

  const candidates=[32,48,60,96,120].flatMap(radius=>angles.map(angle=>candidate(radius,angle)))
    .sort((left,right)=>distance(left,initial)-distance(right,initial));
  let best=initial,bestCount=total;
  for(const point of candidates){
    if(clearance(point)<CLEARANCE)continue;
    let count=0,valid=true;
    for(let i=0;i<members.length&&valid;i++){
      const end=members[i]!,previous=baseline[i]!;
      visitNear(index,point,end,(id,x,y)=>{
        if(x===end.x&&y===end.y)return true;
        if(segmentDistanceSquared(x,y,point,end)>=CLEARANCE**2)return true;
        // Never trade a collision for a new one, including on a clear branch.
        if(!previous.has(id)){valid=false;return false;}
        count++;return count<bestCount;
      });
      if(count>=bestCount)valid=false;
    }
    if(valid&&count<bestCount){best=point;bestCount=count;if(!count)break;}
  }
  return best;
  };
}

/** Use a bounded offset for short, collinear or competing branches. A single
 * call snapshots the records; layer layout reuses createAuthoredHubPositioner. */
export function authoredHubPosition(members:readonly Position[],records:readonly Position[],placed:readonly Position[]):Position{
  return createAuthoredHubPositioner(records)(members,placed);
}
