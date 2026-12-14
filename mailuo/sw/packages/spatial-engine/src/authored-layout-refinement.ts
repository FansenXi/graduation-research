import type {AuthoredDisplayConfig,AuthoredGraphProjection} from '../../core-model/src/index.js';
import type {AuthoredDisplayLayout,EdgeLabelPlacement,LabelPlacement,LabelSide,Position} from '../../layout-engine/src/index.js';
import {lineIntersectsRect,placeEdgeLabels,type LabelLine,type LabelRect} from '../../layout-engine/src/edge-label-placement.js';
import {placeAuthoredHubs} from '../../layout-engine/src/authored-hubs.js';
import {classifyBranchIntersection} from '../../layout-engine/src/branch-intersections.js';
import {authoredLayerLayoutMode,inspectAuthoredLayerDepths} from '../../view-engine/src/index.js';
import type {LayoutLabels} from './authored-layout-labels.js';

type Point={x:number;y:number};
type Segment=LabelLine&{fromId?:string;toId?:string};
type Score={visible:string;visibleBranches:string;visibleCaptions:string;crossings:number;overlaps:number;bodyHits:number;
  unresolvedNodes:number;unresolvedEdges:number;textBodyHits:number;nodeNodeOverlaps:number;nodeEdgeOverlaps:number;edgeEdgeOverlaps:number;
  lineNodeTextHits:number;lineEdgeTextHits:number;ambiguous:number};
const PITCH=.4,VIEWPORTS=[{width:907,height:781},{width:606,height:649}] as const;
const rectsOverlap=(a:LabelRect,b:LabelRect,padding=2)=>a.x<b.x+b.width+padding&&a.x+a.width+padding>b.x&&a.y<b.y+b.height+padding&&a.y+a.height+padding>b.y;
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

/** A diagnostic switch permits a controlled comparison with identical candidate geometry. */
export interface RefinementDiagnostics {attempts:number;acceptedLayers:string[];decisions?:{layerId:string;changes:[string,Position][];baseline:Score[];candidate:Score[];eligible:boolean}[];}
/** Try a small, deterministic set of swaps; the incoming ELK arrangement is always a candidate. */
export function refineAuthoredLayout(config:AuthoredDisplayConfig,graph:AuthoredGraphProjection,
  original:AuthoredDisplayLayout,unitScale:number,labels:LayoutLabels,
  diagnostic?:{geometryOnly?:boolean;report?:RefinementDiagnostics}):AuthoredDisplayLayout {
  const inspection=inspectAuthoredLayerDepths(config);
  // Very large graphs retain the existing ELK result rather than delaying input.
  if(inspection.issues.length||config.nodeDisplays.length>200||graph.edges.length>400)return original;
  const records=graph.nodes.filter(node=>node.kind==='record');
  const nodes=new Map(original.nodePositions),render=new Map(original.positionsByRenderId);
  const depth=(layerId:string)=>inspection.depths.get(layerId)??0;
  const layers=config.layers;
  const layerOrder=new Map(layers.map((layer,index)=>[layer.id,index]));
  // Use stable, derived reference views rather than the reader's current camera.
  // Each arrangement must remain no worse at every layer's reference view.
  const references=layers.flatMap(layer=>{
    const positions=config.nodeDisplays.filter(node=>node.layerId===layer.id).map(node=>nodes.get(node.id)).filter((p):p is Position=>!!p);
    if(!positions.length)return [];
    const xs=positions.map(p=>p.x*unitScale),ys=positions.map(p=>-p.y*unitScale);
    const width=Math.max(...xs)-Math.min(...xs),height=Math.max(...ys)-Math.min(...ys);
    const tx=(Math.min(...xs)+Math.max(...xs))/2,ty=(Math.min(...ys)+Math.max(...ys))/2,tz=depth(layer.id);
    const referenceDistance=Math.max(8,Math.max(width/2/Math.tan(20*Math.PI/180)/(VIEWPORTS[0].width/VIEWPORTS[0].height),
      height/2/Math.tan(20*Math.PI/180))*1.28);
    const index=layerOrder.get(layer.id)!;
    const focus=[layer.id],neighbours=layers.filter((_item,i)=>Math.abs(i-index)<=1).map(item=>item.id);
    return VIEWPORTS.flatMap(viewport=>[focus,neighbours].map(visibleLayers=>({id:layer.id,tx:tx-width*.2,ty:ty+height*.12,tz,
      distance:referenceDistance,...viewport,visibleLayers:new Set(visibleLayers)})));
  });
  let attempts=0,changed=false;
  const currentScores=new Map<typeof references[number],Score>();
  function calculateRenderPositions():Map<string,Position>{
    const next=new Map(render);
    for(const record of records){const point=nodes.get(record.nodeDisplayId);if(point)next.set(record.renderId,point);}
    placeAuthoredHubs(graph,next);
    return next;
  }
  for(const layer of layers){
    const layerNodes=config.nodeDisplays.filter(node=>node.layerId===layer.id);
    const mode=authoredLayerLayoutMode(layer,layerNodes);
    // Swapping a parent and its child would invert the visible hierarchy.
    if(mode!=='auto'||layerNodes.some(node=>node.mailuoParentDisplayId))continue;
    const movable=layerNodes.slice().sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    if(movable.length<2)continue;
    if(layerNodes.some(node=>!nodes.has(node.id)))continue;
    const score=(points:ReadonlyMap<string,Position>,reference:typeof references[number]):Score=>{
      const {width,height}=reference,focal=height/(2*Math.tan(20*Math.PI/180));
      const project=(point:Position,layerId:string):Point|undefined=>{
        const dx=point.x*unitScale-reference.tx,dy=-point.y*unitScale-reference.ty,dz=depth(layerId)-reference.tz;
        const forward=reference.distance+dy*Math.sin(PITCH)-dz*Math.cos(PITCH);
        if(forward<=.1)return;
        return {x:width/2+focal*dx/forward,y:height/2-focal*(dy*Math.cos(PITCH)+dz*Math.sin(PITCH))/forward-44};
      };
      const projected=new Map<string,Point>();
      for(const node of graph.nodes){if(!reference.visibleLayers.has(node.layerId))continue;const pos=points.get(node.renderId);if(!pos)continue;const p=project(pos,node.layerId);if(p)projected.set(node.renderId,p);}
      const visible=records.filter(node=>{const p=projected.get(node.renderId);return !!p&&p.x>=0&&p.y>=0&&p.x<=width&&p.y<=height;})
        .map(node=>node.renderId).sort();
      const segments:Segment[]=[];
      for(const edge of graph.edges){const a=projected.get(edge.source),b=projected.get(edge.target);if(!a||!b)continue;const clipped=clip(a,b,width,height);if(clipped)segments.push({renderId:edge.renderId,displayId:edge.displayId,from:clipped[0],to:clipped[1],relationId:edge.relationId,
        fromId:Math.hypot(a.x-clipped[0].x,a.y-clipped[0].y)<1e-5?edge.source:undefined,
        toId:Math.hypot(b.x-clipped[1].x,b.y-clipped[1].y)<1e-5?edge.target:undefined});}
      let crossings=0,overlaps=0,bodyHits=0,unresolvedNodes=0,textBodyHits=0,nodeNodeOverlaps=0,nodeEdgeOverlaps=0,edgeEdgeOverlaps=0,lineNodeTextHits=0,lineEdgeTextHits=0,ambiguous=0;
      // Every consumer traverses these obstacles in the same order. Keep a
      // single array rather than materialising map entries per label option.
      const bodyBoxes=visible.map(id=>{const p=projected.get(id)!;return {id,x:p.x-9.5,y:p.y-9.5,width:19,height:19};});
      for(let i=0;i<segments.length;i++){
        const a=segments[i]!;
        for(let j=i+1;j<segments.length;j++){const intersection=classifyBranchIntersection(a,segments[j]!);if(intersection==='cross')crossings++;else if(intersection==='overlap')overlaps++;}
        for(const box of bodyBoxes){if(a.fromId===box.id||a.toId===box.id)continue;if(lineIntersectsRect(a,box))bodyHits++;}
      }
      const nodeOptions=visible.flatMap(id=>{
        const p=projected.get(id)!,label=labels.nodes.get(id);if(!label)return [];
        const boxes:LabelRect[]=[{x:p.x-label.width/2,y:p.y-label.height-7,width:label.width,height:label.height},
          {x:p.x-label.width/2,y:p.y+7,width:label.width,height:label.height},
          {x:p.x-label.width-7,y:p.y-label.height/2,width:label.width,height:label.height},
          {x:p.x+7,y:p.y-label.height/2,width:label.width,height:label.height}];
        const options=boxes.filter(box=>box.x>=4&&box.y>=4&&box.x+box.width<=width-4&&box.y+box.height<=height-4&&
          !bodyBoxes.some(body=>body.id!==id&&rectsOverlap(box,body))&&
          !segments.some(line=>line.fromId!==id&&line.toId!==id&&lineIntersectsRect(line,box)));
        return [{id,options,fallback:boxes[0]!}];
      }).sort((a,b)=>a.options.length-b.options.length||(a.id<b.id?-1:a.id>b.id?1:0));
      const nodeRects:{id:string;rect:LabelRect}[]=[];
      for(const item of nodeOptions){const rect=item.options.find(box=>!nodeRects.some(other=>rectsOverlap(box,other.rect)));
        if(!rect)unresolvedNodes++;nodeRects.push({id:item.id,rect:rect??item.fallback});}
      const requests=segments.flatMap(segment=>{const label=labels.edges.get(segment.renderId);return label?
        [{renderId:segment.renderId,relationId:segment.relationId,displayId:segment.displayId,scope:label.scope,width:label.width,height:label.height}]:[];});
      const placed=placeEdgeLabels(requests,segments,[...bodyBoxes,...nodeRects.map(item=>item.rect)],width,height);
      const edgeRects=requests.flatMap(request=>{const selected=placed.get(request.renderId);if(selected)return [{id:request.renderId,displayId:request.displayId,rect:selected.rect}];
        const line=segments.find(item=>item.renderId===request.renderId);if(!line)return [];
        // A failed reference placement keeps a visible fallback; it is counted,
        // never silently hidden to make the layout look better.
        const x=line.from.x+(line.to.x-line.from.x)*.7,y=line.from.y+(line.to.y-line.from.y)*.7;
        return [{id:request.renderId,displayId:request.displayId,rect:{x:x-request.width/2,y:y-request.height-7,width:request.width,height:request.height}}];});
      const texts=[...nodeRects.map(item=>({...item,displayId:undefined as string|undefined,kind:'node' as const})),...edgeRects.map(item=>({...item,kind:'edge' as const}))];
      for(let i=0;i<texts.length;i++){
        const text=texts[i]!;
        for(const body of bodyBoxes)if(body.id!==text.id&&rectsOverlap(text.rect,body))textBodyHits++;
        for(let j=i+1;j<texts.length;j++)if(rectsOverlap(text.rect,texts[j]!.rect)){
          const other=texts[j]!;if(text.kind==='node'&&other.kind==='node')nodeNodeOverlaps++;
          else if(text.kind==='edge'&&other.kind==='edge')edgeEdgeOverlaps++;else nodeEdgeOverlaps++;
        }
        for(const line of segments){const related=text.displayId?line.displayId===text.displayId:
          line.fromId===text.id||line.toId===text.id;
          if(!related&&lineIntersectsRect(line,text.rect)){if(text.kind==='node')lineNodeTextHits++;else lineEdgeTextHits++;}}
      }
      for(const text of edgeRects){const center={x:text.rect.x+text.rect.width/2,y:text.rect.y+text.rect.height/2};
        let own=Infinity,other=Infinity;
        for(const line of segments){
          const distance=pointDistance(center,line.from,line.to);
          if(line.displayId===text.displayId)own=Math.min(own,distance);
          else other=Math.min(other,distance);
        }
        if(other+1<own)ambiguous++;}
      return {visible:JSON.stringify(visible),visibleBranches:JSON.stringify(segments.map(item=>item.renderId).sort()),
        visibleCaptions:JSON.stringify(requests.map(item=>item.renderId).sort()),crossings,overlaps,bodyHits,unresolvedNodes,unresolvedEdges:requests.length-placed.size,
        textBodyHits,nodeNodeOverlaps,nodeEdgeOverlaps,edgeEdgeOverlaps,lineNodeTextHits,lineEdgeTextHits,ambiguous};
    };
    const before=calculateRenderPositions();
    const nearby=references.filter(reference=>Math.abs(layerOrder.get(reference.id)!-layerOrder.get(layer.id)!)<=1);
    // A hub only depends on records and earlier hubs in its own XY frame.
    // Reset the affected records for each trial and overwrite all local hubs
    // in order. No trial ever mutates the published or baseline coordinates.
    const ids=new Set(layerNodes.map(node=>node.id));
    const localRecords=records.filter(record=>ids.has(record.nodeDisplayId));
    const affected=new Set(localRecords.map(record=>record.layerId));
    const localGraph={nodes:graph.nodes.filter(node=>affected.has(node.layerId))};
    const next=new Map(before);
    const relevant=nearby.map(ref=>ref.id===layer.id||[...affected].some(id=>ref.visibleLayers.has(id)));
    // Most proposed moves either fail to improve their own layer or make it
    // worse. Score it first. Comparing adjacent layers is still mandatory for
    // any surviving move. A diagnostic trace requests every individual score.
    const baseline:Score[]=[];
    const baselineAt=(i:number)=>{
      if(baseline[i])return baseline[i]!;
      const ref=nearby[i]!;
      const prior=currentScores.get(ref)??score(before,ref);
      currentScores.set(ref,prior);
      return baseline[i]=prior;
    };
    const decisions=diagnostic?.report?.decisions;
    const ownIndex=nearby.findIndex(reference=>reference.id===layer.id);if(ownIndex<0)continue;
    let best:{changes:[string,Position][];score:Score;distance:number}|undefined;
    let layerAttempts=0;
    const violations=(value:Score)=>diagnostic?.geometryOnly?[value.bodyHits]:[value.bodyHits,value.unresolvedNodes,value.unresolvedEdges,value.textBodyHits,value.nodeNodeOverlaps,value.nodeEdgeOverlaps,value.edgeEdgeOverlaps,value.lineNodeTextHits,value.lineEdgeTextHits,value.ambiguous];
    const old=baselineAt(ownIndex);
    const priorProblems=violations(old);
    const perfect=!old.crossings&&!old.overlaps&&priorProblems.every(value=>!value);
    function worsens(result:Score,index:number){
      const prior=baselineAt(index);
      if(result.visible!==prior.visible||result.visibleBranches!==prior.visibleBranches||
        result.visibleCaptions!==prior.visibleCaptions||result.crossings>prior.crossings||result.overlaps>prior.overlaps)return true;
      const problems=violations(result),previous=violations(prior);
      if(!diagnostic?.geometryOnly&&nearby[index]!.id===layer.id&&nearby[index]!.visibleLayers.size===1&&
        (JSON.parse(result.visible) as string[]).length<=8&&problems.some(value=>value>0))return true;
      return problems.some((value,i)=>value>previous[i]!);
    }
    const bounds=layerNodes.map(node=>nodes.get(node.id)!);
    const minX=Math.min(...bounds.map(p=>p.x)),maxX=Math.max(...bounds.map(p=>p.x)),minY=Math.min(...bounds.map(p=>p.y)),maxY=Math.max(...bounds.map(p=>p.y));
    const consider=(changes:[string,Position][],distance:number)=>{
      if(attempts>=72||layerAttempts>=24)return;
      attempts++;layerAttempts++;
      // Preserve both attempt budgets even when no move can improve the score.
      if(perfect&&!decisions)return;
      const proposed=new Map(changes);
      for(const record of localRecords)next.set(record.renderId,proposed.get(record.nodeDisplayId)??nodes.get(record.nodeDisplayId)!);
      placeAuthoredHubs(localGraph,next);
      const candidate=score(next,nearby[ownIndex]!);
      const candidateProblems=violations(candidate);
      const unchanged=candidate.crossings===old.crossings&&candidate.overlaps===old.overlaps&&
        candidateProblems.every((value,i)=>value===priorProblems[i]);
      let rejected=unchanged||worsens(candidate,ownIndex);
      const scores:Score[]|undefined=decisions?[]:undefined;
      for(let i=0;i<nearby.length&&(!rejected||decisions);i++){
        if(!relevant[i]&&!decisions)continue;
        const result=i===ownIndex?candidate:score(next,nearby[i]!);
        if(scores)scores.push(result);
        if(i!==ownIndex&&worsens(result,i))rejected=true;
      }
      if(decisions&&scores)decisions.push({layerId:layer.id,changes:structuredClone(changes),baseline,candidate:scores,eligible:!rejected});
      if(rejected)return;
      const bestProblems=best?violations(best.score):[];
      const firstDifference=candidateProblems.findIndex((value,index)=>value!==bestProblems[index]);
      const preferable=!best||candidate.crossings<best.score.crossings||candidate.crossings===best.score.crossings&&
        (firstDifference>=0?candidateProblems[firstDifference]!<bestProblems[firstDifference]!:distance<best.distance);
      if(preferable)
        best={changes,score:candidate,distance};
    };
    // Keep the reference cameras fixed while testing a few modest expansions
    // around this layer's existing centre. Fixed displays do not move.
    const center={x:(minX+maxX)/2,y:(minY+maxY)/2};
    for(const [sx,sy] of [[1.12,1],[1,1.12],[1.1,1.1]]){
      const changes=movable.map(node=>{const p=nodes.get(node.id)!;return [node.id,{x:center.x+(p.x-center.x)*sx!,y:center.y+(p.y-center.y)*sy!}] as [string,Position];});
      if(changes.every(([id,p])=>p.x===nodes.get(id)!.x&&p.y===nodes.get(id)!.y))continue;
      const proposed=new Map(changes);
      if(layerNodes.some((node,index)=>layerNodes.slice(index+1).some(other=>{const a=proposed.get(node.id)??nodes.get(node.id)!,b=proposed.get(other.id)??nodes.get(other.id)!;return Math.abs(a.x-b.x)<72&&Math.abs(a.y-b.y)<44;})))continue;
      const displacement=changes.reduce((sum,[id,p])=>{const before=nodes.get(id)!;return sum+Math.hypot(p.x-before.x,p.y-before.y);},0);
      consider(changes,displacement);
    }
    for(let i=0;i<movable.length&&attempts<72&&layerAttempts<24;i++){
      const a=movable[i]!,pa=nodes.get(a.id)!;
      const near=movable.slice(i+1).map(b=>({b,d:Math.hypot(pa.x-nodes.get(b.id)!.x,pa.y-nodes.get(b.id)!.y)}))
        .filter(item=>item.d>0&&item.d<=200).sort((x,y)=>x.d-y.d||(x.b.id<y.b.id?-1:x.b.id>y.b.id?1:0)).slice(0,3);
      for(const {b,d} of near){
        if(attempts>=72||layerAttempts>=16)break;
        consider([[a.id,nodes.get(b.id)!],[b.id,pa]],d);
      }
    }
    // Small bounded offsets can make room for text without expanding the
    // existing layer bounds or moving fixed displays.
    for(const node of movable){
      const current=nodes.get(node.id)!;
      for(const [dx,dy] of [[16,0],[-16,0],[0,16],[0,-16]]){
        if(attempts>=72||layerAttempts>=24)break;
        const point={x:current.x+dx!,y:current.y+dy!};
        if(point.x<minX||point.x>maxX||point.y<minY||point.y>maxY)continue;
        if(layerNodes.some(other=>other.id!==node.id&&Math.abs(nodes.get(other.id)!.x-point.x)<72&&Math.abs(nodes.get(other.id)!.y-point.y)<44))continue;
        consider([[node.id,point]],Math.hypot(dx!,dy!));
      }
      if(attempts>=72||layerAttempts>=24)break;
    }
    if(best){
      for(const [id,point] of best.changes)nodes.set(id,point);
      changed=true;
      diagnostic?.report?.acceptedLayers.push(layer.id);
      currentScores.clear();
      for(const [id,point] of calculateRenderPositions())render.set(id,point);
    }
    if(attempts>=72)break;
  }
  if(diagnostic?.report)diagnostic.report.attempts=attempts;
  // Publish the label decisions made from the final geometry. The renderer still owns the
  // measured glyph box (fonts differ by selection/zoom), but it must consume this side and
  // caption anchor instead of running an independent placement heuristic.
  const labelPlacements=new Map<string,LabelPlacement>();
  const labelRects=new Map<string,LabelRect>();
  const sides:LabelSide[]=['above','below','right','left'];
  const rectFor=(point:Position,side:LabelSide,size:{width:number;height:number}):LabelRect=>{
    const gap=8;
    if(side==='above')return {x:point.x-size.width/2,y:point.y-size.height-gap,width:size.width,height:size.height};
    if(side==='below')return {x:point.x-size.width/2,y:point.y+gap,width:size.width,height:size.height};
    if(side==='right')return {x:point.x+gap,y:point.y-size.height/2,width:size.width,height:size.height};
    return {x:point.x-size.width-gap,y:point.y-size.height/2,width:size.width,height:size.height};
  };
  const recordNodes=graph.nodes.filter(node=>node.kind==='record').sort((a,b)=>a.renderId<b.renderId?-1:a.renderId>b.renderId?1:0);
  const orderedEdges=[...graph.edges].sort((a,b)=>a.renderId<b.renderId?-1:a.renderId>b.renderId?1:0);
  // Resolve geometry once, then let each candidate walk these compact
  // arrays. All penalties are non-negative and ties keep the first anchor.
  const bodies=recordNodes.flatMap(node=>{
    const p=render.get(node.renderId);
    return p?[{id:node.renderId,box:{x:p.x-10,y:p.y-10,width:20,height:20}}]:[];
  });
  const lines=orderedEdges.flatMap(edge=>{
    const from=render.get(edge.source),to=render.get(edge.target);
    return from&&to?[{from,to,renderId:edge.renderId,relationId:edge.relationId,source:edge.source,target:edge.target}]:[];
  });
  function penalty(rect:LabelRect,id:string,limit:number,occupied?:LabelRect[]){
    let score=0;
    for(const other of bodies)if((occupied||other.id!==id)&&rectsOverlap(rect,other.box,0)){
      score+=occupied?2:4;
      if(score>=limit)return score;
    }
    if(occupied)for(const other of occupied)if(rectsOverlap(rect,other,1)){
      score+=3;
      if(score>=limit)return score;
    }
    for(const line of lines){
      if(occupied?line.renderId===id:line.source===id||line.target===id)continue;
      if(lineIntersectsRect(line,rect)&&++score>=limit)return score;
    }
    return score;
  }
  for(const node of recordNodes){
    const point=render.get(node.renderId);const label=labels.nodes.get(node.renderId);if(!point||!label)continue;
    let best:{side:LabelSide;score:number}|undefined;
    for(const side of sides){
      const score=penalty(rectFor(point,side,label),node.renderId,best?.score??Infinity);
      if(!best||score<best.score)best={side,score};
      if(!score)break;
    }
    if(best){labelPlacements.set(node.renderId,{side:best.side});labelRects.set(node.renderId,rectFor(point,best.side,label));}
  }
  const edgeLabelPlacements=new Map<string,EdgeLabelPlacement>();
  const occupied=[...labelRects.values()];
  // Publish in the same stable order used to score earlier labels: occupied boxes
  // must not depend on the caller's graph.edges array order.
  for(const edge of orderedEdges){
    const label=labels.edges.get(edge.renderId);const from=render.get(edge.source),to=render.get(edge.target);if(!label||!from||!to)continue;
    let best:{t:number;side:'above'|'below';score:number}|undefined;
    anchors: for(const t of [.5,.35,.65,.25,.75])for(const side of ['above','below'] as const){
      const x=from.x+(to.x-from.x)*t,y=from.y+(to.y-from.y)*t;
      const rect=side==='above'?{x:x-label.width/2,y:y-label.height-7,width:label.width,height:label.height}:
        {x:x-label.width/2,y:y+7,width:label.width,height:label.height};
      const score=penalty(rect,edge.renderId,best?.score??Infinity,occupied);
      if(!best||score<best.score)best={t,side,score};
      if(!score)break anchors;
    }
    if(best){edgeLabelPlacements.set(edge.renderId,{t:best.t,side:best.side});occupied.push(best.side==='above'
      ?{x:from.x+(to.x-from.x)*best.t-label.width/2,y:from.y+(to.y-from.y)*best.t-label.height-7,width:label.width,height:label.height}
      :{x:from.x+(to.x-from.x)*best.t-label.width/2,y:from.y+(to.y-from.y)*best.t+7,width:label.width,height:label.height});}
  }
  const result={nodePositions:nodes,positionsByRenderId:render,hubMembers:original.hubMembers,
    labelPlacements,edgeLabelPlacements};
  return changed?result:{...original,...result};
}
