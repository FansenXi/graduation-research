import type {AuthoredDisplayConfig,AuthoredGraphProjection} from '../../core-model/src/index.js';
import type {AuthoredDisplayLayout,EdgeLabelPlacement,LabelPlacement,LabelSide,Position} from '../../layout-engine/src/index.js';
import {lineIntersectsRect,type LabelRect} from '../../layout-engine/src/edge-label-placement.js';
import {placeAuthoredHubs} from '../../layout-engine/src/authored-hubs.js';
import {describeScore,rectsOverlap,sameIds,scoreReference,type ReferenceScore as Score} from './authored-layout-score.js';
import {authoredLayerLayoutMode,inspectAuthoredLayerDepths} from '../../view-engine/src/index.js';
import type {LayoutLabels} from './authored-layout-labels.js';

const VIEWPORTS=[{width:907,height:781},{width:606,height:649}] as const;
type DiagnosticScore=ReturnType<typeof describeScore>;

/** A diagnostic switch permits a controlled comparison with identical candidate geometry. */
export interface RefinementDiagnostics {attempts:number;acceptedLayers:string[];decisions?:{layerId:string;changes:[string,Position][];baseline:DiagnosticScore[];candidate:DiagnosticScore[];eligible:boolean}[];}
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
  const scene={graph,depths:inspection.depths,unitScale,labels};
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
      const prior=currentScores.get(ref)??scoreReference(scene,before,ref);
      currentScores.set(ref,prior);
      return baseline[i]=prior;
    };
    const decisions=diagnostic?.report?.decisions;
    let traceBaseline:DiagnosticScore[]|undefined;
    // Every penalty can only increase during evaluation. The comparison
    // trace and geometry-only experiments still request complete scores.
    const evaluate=(i:number)=>scoreReference(scene,next,nearby[i]!,
      decisions||diagnostic?.geometryOnly?undefined:baselineAt(i));
    const ownIndex=nearby.findIndex(reference=>reference.id===layer.id);if(ownIndex<0)continue;
    let best:{changes:[string,Position][];score:Score;distance:number}|undefined;
    let layerAttempts=0;
    const violations=(value:Score)=>diagnostic?.geometryOnly?[value.bodyHits]:[value.bodyHits,value.unresolvedNodes,value.unresolvedEdges,value.textBodyHits,value.nodeNodeOverlaps,value.nodeEdgeOverlaps,value.edgeEdgeOverlaps,value.lineNodeTextHits,value.lineEdgeTextHits,value.ambiguous];
    const old=baselineAt(ownIndex);
    const priorProblems=violations(old);
    const perfect=!old.crossings&&!old.overlaps&&priorProblems.every(value=>!value);
    function worsens(result:Score,index:number){
      const prior=baselineAt(index);
      if(!sameIds(result.visible,prior.visible)||!sameIds(result.visibleBranches,prior.visibleBranches)||
        !sameIds(result.visibleCaptions,prior.visibleCaptions)||result.crossings>prior.crossings||result.overlaps>prior.overlaps)return true;
      const problems=violations(result),previous=violations(prior);
      if(!diagnostic?.geometryOnly&&nearby[index]!.id===layer.id&&nearby[index]!.visibleLayers.size===1&&
        result.visible.length<=8&&problems.some(value=>value>0))return true;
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
      const candidate=evaluate(ownIndex);
      if(!candidate)return;
      const candidateProblems=violations(candidate);
      const unchanged=candidate.crossings===old.crossings&&candidate.overlaps===old.overlaps&&
        candidateProblems.every((value,i)=>value===priorProblems[i]);
      let rejected=unchanged||worsens(candidate,ownIndex);
      const scores:Score[]|undefined=decisions?[]:undefined;
      for(let i=0;i<nearby.length&&(!rejected||decisions);i++){
        if(!relevant[i]&&!decisions)continue;
        const result=i===ownIndex?candidate:evaluate(i);
        if(!result)return;
        if(scores)scores.push(result);
        if(i!==ownIndex&&worsens(result,i))rejected=true;
      }
      if(decisions&&scores){
        traceBaseline??=baseline.map(describeScore);
        decisions.push({layerId:layer.id,changes:structuredClone(changes),baseline:traceBaseline,
          candidate:scores.map(describeScore),eligible:!rejected});
      }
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
