import type {AuthoredGraphProjection} from '../../core-model/src/index.js';
import type {Position} from '../../layout-engine/src/index.js';
import {lineIntersectsRect,placeEdgeLabels,type EdgeLabelRequest,type LabelLine,type LabelRect} from '../../layout-engine/src/edge-label-placement.js';
import {classifyBranchIntersection} from '../../layout-engine/src/branch-intersections.js';
import type {LayoutLabels} from './authored-layout-labels.js';

type Point={x:number;y:number};
type Segment=LabelLine&{fromId?:string;toId?:string};
export type ReferenceScore={visible:string[];visibleBranches:string[];visibleCaptions:string[];crossings:number;overlaps:number;bodyHits:number;
  unresolvedNodes:number;unresolvedEdges:number;textBodyHits:number;nodeNodeOverlaps:number;nodeEdgeOverlaps:number;edgeEdgeOverlaps:number;
  lineNodeTextHits:number;lineEdgeTextHits:number;ambiguous:number};
const PITCH=.4;
export const rectsOverlap=(a:LabelRect,b:LabelRect,padding=2)=>a.x<b.x+b.width+padding&&a.x+a.width+padding>b.x&&a.y<b.y+b.height+padding&&a.y+a.height+padding>b.y;
function pointDistance(p:Point,a:Point,b:Point){
  const x=b.x-a.x,y=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));
  return Math.hypot(p.x-a.x-t*x,p.y-a.y-t*y);
}
function clip(a:Point,b:Point,width:number,height:number):[Point,Point]|undefined{
  let lo=0,hi=1;const x=b.x-a.x,y=b.y-a.y;
  if(x===0){if(a.x<0||a.x>width)return;}
  else{
    lo=Math.max(lo,((x>0?0:width)-a.x)/x);
    hi=Math.min(hi,((x>0?width:0)-a.x)/x);
    if(lo>hi)return;
  }
  if(y===0){if(a.y<0||a.y>height)return;}
  else{
    lo=Math.max(lo,((y>0?0:height)-a.y)/y);
    hi=Math.min(hi,((y>0?height:0)-a.y)/y);
    if(lo>hi)return;
  }
  return [{x:a.x+lo*x,y:a.y+lo*y},{x:a.x+hi*x,y:a.y+hi*y}];
}

interface Reference {
  width:number;height:number;tx:number;ty:number;tz:number;distance:number;visibleLayers:ReadonlySet<string>;
}
interface Scene {
  graph:AuthoredGraphProjection;depths:ReadonlyMap<string,number>;unitScale:number;labels:LayoutLabels;
}
type Body=LabelRect&{id:string};
type Caption={id:string;displayId:string|undefined;rect:LabelRect};

// Within a refinement pass every trial visits the same graph arrays in
// order. Only the diagnostic report needs sorted, JSON-encoded identities.
export function sameIds(a:readonly string[],b:readonly string[]){
  return a.length===b.length&&a.every((id,i)=>id===b[i]);
}
export function describeScore({visible,visibleBranches,visibleCaptions,...counts}:ReferenceScore){
  return {visible:JSON.stringify(visible),visibleBranches:JSON.stringify([...visibleBranches].sort()),
    visibleCaptions:JSON.stringify([...visibleCaptions].sort()),...counts};
}

function projectReference({graph,depths,unitScale}:Scene,points:ReadonlyMap<string,Position>,ref:Reference){
  const {width,height}=ref,focal=height/(2*Math.tan(20*Math.PI/180));
  const projected=new Map<string,Point>(),visible:string[]=[];
  for(const node of graph.nodes){
    if(!ref.visibleLayers.has(node.layerId))continue;
    const pos=points.get(node.renderId);
    if(!pos)continue;
    const dx=pos.x*unitScale-ref.tx,dy=-pos.y*unitScale-ref.ty,dz=(depths.get(node.layerId)??0)-ref.tz;
    const forward=ref.distance+dy*Math.sin(PITCH)-dz*Math.cos(PITCH);
    if(forward<=.1)continue;
    const x=width/2+focal*dx/forward,y=height/2-focal*(dy*Math.cos(PITCH)+dz*Math.sin(PITCH))/forward-44;
    projected.set(node.renderId,{x,y});
    if(node.kind==='record'&&x>=0&&y>=0&&x<=width&&y<=height)visible.push(node.renderId);
  }
  visible.sort();
  const segments:Segment[]=[];
  for(const edge of graph.edges){
    const a=projected.get(edge.source),b=projected.get(edge.target);
    if(!a||!b)continue;
    const clipped=clip(a,b,width,height);
    if(!clipped)continue;
    const [from,to]=clipped;
    segments.push({renderId:edge.renderId,displayId:edge.displayId,relationId:edge.relationId,from,to,
      fromId:Math.hypot(a.x-from.x,a.y-from.y)<1e-5?edge.source:undefined,
      toId:Math.hypot(b.x-to.x,b.y-to.y)<1e-5?edge.target:undefined});
  }
  return {visible,projected,segments};
}

function nodeOptions(bodies:Body[],projected:ReadonlyMap<string,Point>,segments:Segment[],labels:LayoutLabels,{width,height}:Reference){
  const candidates:{id:string;options:LabelRect[];fallback:LabelRect}[]=[];
  for(const {id} of bodies){
    const p=projected.get(id)!,label=labels.nodes.get(id);
    if(!label)continue;
    const boxes:LabelRect[]=[
      {x:p.x-label.width/2,y:p.y-label.height-7,width:label.width,height:label.height},
      {x:p.x-label.width/2,y:p.y+7,width:label.width,height:label.height},
      {x:p.x-label.width-7,y:p.y-label.height/2,width:label.width,height:label.height},
      {x:p.x+7,y:p.y-label.height/2,width:label.width,height:label.height}];
    const options=boxes.filter(box=>box.x>=4&&box.y>=4&&box.x+box.width<=width-4&&box.y+box.height<=height-4&&
      !bodies.some(body=>body.id!==id&&rectsOverlap(box,body))&&
      !segments.some(line=>line.fromId!==id&&line.toId!==id&&lineIntersectsRect(line,box)));
    candidates.push({id,options,fallback:boxes[0]!});
  }
  return candidates.sort((a,b)=>a.options.length-b.options.length||(a.id<b.id?-1:a.id>b.id?1:0));
}

function ambiguousCaption(text:Caption,segments:Segment[]){
  const center={x:text.rect.x+text.rect.width/2,y:text.rect.y+text.rect.height/2};
  let own=Infinity,other=Infinity;
  for(const line of segments){
    const distance=pointDistance(center,line.from,line.to);
    if(line.displayId===text.displayId)own=Math.min(own,distance);
    else other=Math.min(other,distance);
  }
  return other+1<own;
}

export function scoreReference(scene:Scene,points:ReadonlyMap<string,Position>,ref:Reference):ReferenceScore;
export function scoreReference(scene:Scene,points:ReadonlyMap<string,Position>,ref:Reference,limit:ReferenceScore|undefined):ReferenceScore|undefined;
/** Stop only after a mandatory constraint has already failed. A call without
 * a limit evaluates every count and supplies the baseline or full trace. */
export function scoreReference(scene:Scene,points:ReadonlyMap<string,Position>,ref:Reference,limit?:ReferenceScore):ReferenceScore|undefined{
  const {visible,projected,segments}=projectReference(scene,points,ref);
  const visibleBranches=segments.map(line=>line.renderId);
  if(limit&&(!sameIds(visible,limit.visible)||!sameIds(visibleBranches,limit.visibleBranches)))return;
  const bodies=visible.map(id=>{const p=projected.get(id)!;return {id,x:p.x-9.5,y:p.y-9.5,width:19,height:19};});
  let crossings=0,overlaps=0,bodyHits=0;
  for(let i=0;i<segments.length;i++){
    const a=segments[i]!;
    for(let j=i+1;j<segments.length;j++){
      const intersection=classifyBranchIntersection(a,segments[j]!);
      if(intersection==='cross')crossings++;
      else if(intersection==='overlap')overlaps++;
    }
    for(const body of bodies){
      if(a.fromId!==body.id&&a.toId!==body.id&&lineIntersectsRect(a,body))bodyHits++;
    }
    if(limit&&(crossings>limit.crossings||overlaps>limit.overlaps||bodyHits>limit.bodyHits))return;
  }
  let unresolvedNodes=0;
  const texts:Caption[]=[];
  for(const item of nodeOptions(bodies,projected,segments,scene.labels,ref)){
    const rect=item.options.find(box=>!texts.some(other=>rectsOverlap(box,other.rect)));
    if(!rect)unresolvedNodes++;
    texts.push({id:item.id,displayId:undefined,rect:rect??item.fallback});
  }
  if(limit&&unresolvedNodes>limit.unresolvedNodes)return;
  const nodeCount=texts.length;
  const requests:(EdgeLabelRequest&{line:Segment})[]=[];
  for(const line of segments){
    const label=scene.labels.edges.get(line.renderId);
    if(label)requests.push({line,renderId:line.renderId,relationId:line.relationId,displayId:line.displayId,
      scope:label.scope,width:label.width,height:label.height});
  }
  const placed=placeEdgeLabels(requests,segments,[...bodies,...texts.map(t=>t.rect)],ref.width,ref.height);
  const unresolvedEdges=requests.length-placed.size;
  if(limit&&unresolvedEdges>limit.unresolvedEdges)return;
  for(const {renderId:id,displayId,line,width,height} of requests){
    let rect=placed.get(id)?.rect;
    if(!rect){
      // A failed placement still has a visible fallback. Score all collisions.
      const x=line.from.x+(line.to.x-line.from.x)*.7,y=line.from.y+(line.to.y-line.from.y)*.7;
      rect={x:x-width/2,y:y-height-7,width,height};
    }
    texts.push({id,displayId,rect});
  }
  let textBodyHits=0,nodeNodeOverlaps=0,nodeEdgeOverlaps=0,edgeEdgeOverlaps=0,lineNodeTextHits=0,lineEdgeTextHits=0,ambiguous=0;
  for(let i=0;i<texts.length;i++){
    const text=texts[i]!;
    for(const body of bodies)if(body.id!==text.id&&rectsOverlap(text.rect,body))textBodyHits++;
    for(let j=i+1;j<texts.length;j++)if(rectsOverlap(text.rect,texts[j]!.rect)){
      if(j<nodeCount)nodeNodeOverlaps++;
      else if(i>=nodeCount)edgeEdgeOverlaps++;
      else nodeEdgeOverlaps++;
    }
    for(const line of segments){
      const related=text.displayId?line.displayId===text.displayId:line.fromId===text.id||line.toId===text.id;
      if(!related&&lineIntersectsRect(line,text.rect)){
        if(i<nodeCount)lineNodeTextHits++;
        else lineEdgeTextHits++;
      }
    }
    if(limit&&(textBodyHits>limit.textBodyHits||nodeNodeOverlaps>limit.nodeNodeOverlaps||
      nodeEdgeOverlaps>limit.nodeEdgeOverlaps||edgeEdgeOverlaps>limit.edgeEdgeOverlaps||
      lineNodeTextHits>limit.lineNodeTextHits||lineEdgeTextHits>limit.lineEdgeTextHits))return;
  }
  for(let i=nodeCount;i<texts.length;i++)if(ambiguousCaption(texts[i]!,segments))ambiguous++;
  return {visible,visibleBranches,visibleCaptions:requests.map(item=>item.renderId),crossings,overlaps,bodyHits,unresolvedNodes,
    unresolvedEdges,textBodyHits,nodeNodeOverlaps,nodeEdgeOverlaps,edgeEdgeOverlaps,lineNodeTextHits,lineEdgeTextHits,ambiguous};
}
