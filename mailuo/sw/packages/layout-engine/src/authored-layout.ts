import type {AuthoredDisplayConfig,AuthoredGraphProjection} from '../../core-model/src/index.js';
import type {Position} from './index.js';
import type {LayoutConstraint} from './local-layout.js';
import {authoredLayerLayoutMode} from '../../view-engine/src/authored-layer-layout.js';

export type LabelSide='above'|'below'|'left'|'right';
/** A deterministic label-side decision made by layout; the renderer measures the glyph box. */
export interface LabelPlacement {side:LabelSide;}
/** Edge captions keep their position along the branch, measured from the source endpoint. */
export interface EdgeLabelPlacement {t:number;side:'above'|'below';}

export interface AuthoredDisplayLayout {
  /** Includes every authored node, including hidden nodes and unresolved graph references. */
  nodePositions:ReadonlyMap<string,Position>;
  /** Keys are projected render IDs and include visible or hidden nodes and relation hubs. */
  positionsByRenderId:ReadonlyMap<string,Position>;
  /** The full member set used for each hub, before visibility or session filtering. */
  hubMembers:ReadonlyMap<string,readonly string[]>;
  /** Layout-owned node label side decisions, keyed by projected render ID. */
  labelPlacements?:ReadonlyMap<string,LabelPlacement>;
  /** Layout-owned edge caption anchor decisions, keyed by projected render ID. */
  edgeLabelPlacements?:ReadonlyMap<string,EdgeLabelPlacement>;
}

/**
 * Lay out each authored layer independently before applying visibility filters. Node display
 * IDs, not entity IDs, are the layout inputs; explicit positions always remain exact. Relation
 * hubs are resolved against all actual participants after every layer has been prepared.
 */
export async function layoutAuthoredDisplays(viewId:string,config:AuthoredDisplayConfig,
  fullGraph:AuthoredGraphProjection):Promise<AuthoredDisplayLayout> {
  const nodeKey=(id:string)=>JSON.stringify(['authored-layout-node',viewId,id]);
  const hubKey=(id:string)=>JSON.stringify(['authored-layout-hub',viewId,id]);
  const automatic=new Set(config.layers.filter(layer=>authoredLayerLayoutMode(layer,
    config.nodeDisplays.filter(node=>node.layerId===layer.id))==='auto').map(layer=>layer.id));
  const constrained=(node:AuthoredDisplayConfig['nodeDisplays'][number])=>!!node.position&&!automatic.has(node.layerId);
  const nodeKeys=new Map(config.nodeDisplays.map(node=>[node.id,nodeKey(node.id)]));
  const keysByRenderId=new Map<string,string>();
  for(const node of fullGraph.nodes){
    const key=node.kind==='record'?nodeKeys.get(node.nodeDisplayId):hubKey(node.displayId);
    if(!key)throw Error(`missing authored node display ${node.kind==='record'?node.nodeDisplayId:node.displayId}`);
    keysByRenderId.set(node.renderId,key);
  }
  const groups=new Map<string,string[]>();
  const add=(layerId:string,key:string)=>{const ids=groups.get(layerId)??[];ids.push(key);groups.set(layerId,ids);};
  for(const node of config.nodeDisplays)add(node.layerId,nodeKeys.get(node.id)!);
  for(const node of fullGraph.nodes)if(node.kind==='aggregate')add(node.layerId,hubKey(node.displayId));
  if(!groups.size)return {nodePositions:new Map(),positionsByRenderId:new Map(),hubMembers:new Map()};
  // A fully authored arrangement keeps the previous ELK hub geometry exactly.
  // Independent layer layouts are needed only when automatic nodes exist.
  const allFixed=config.nodeDisplays.every(constrained);
  if(allFixed){const combined=[...groups.values()].flat();groups.clear();groups.set('',combined);}
  const {layeredLayout}=await import('./local-layout.js');
  const positions=new Map<string,Position>();
  for(const [layerId,group] of groups){
    const nodes=group.sort(),ids=new Set(nodes),edgeKeys=new Map<string,{source:string;target:string}>();
    for(const edge of fullGraph.edges){
      const source=keysByRenderId.get(edge.source),target=keysByRenderId.get(edge.target);
      if(!source||!target)throw Error(`authored edge ${edge.renderId} has a missing endpoint`);
      if(ids.has(source)&&ids.has(target))edgeKeys.set(JSON.stringify([source,target]),{source,target});
    }
    const edges=[...edgeKeys.entries()].sort(([left],[right])=>left<right?-1:left>right?1:0).map(([,edge])=>edge);
    const constraints:LayoutConstraint[]=config.nodeDisplays.flatMap(node=>(allFixed||node.layerId===layerId)&&constrained(node)&&node.position
      ?[{kind:'fixed' as const,id:nodeKeys.get(node.id)!,position:{...node.position}}]:[]);
    constraints.sort((left,right)=>left.kind==='fixed'&&right.kind==='fixed'?left.id<right.id?-1:left.id>right.id?1:0:0);
    const result=await layeredLayout.layout({nodes,edges,constraints,allowOverlappingFixed:true});
    if(result.conflicts.length)throw Error(`authored layout failed: ${result.conflicts.join('; ')}`);
    for(const [id,point] of Object.entries(result.positions))positions.set(id,point);
  }
  const nodePositions=new Map<string,Position>();
  for(const node of config.nodeDisplays){
    const position=positions.get(nodeKeys.get(node.id)!);
    if(!position||!Number.isFinite(position.x)||!Number.isFinite(position.y))throw Error(`missing layout position ${node.id}`);
    nodePositions.set(node.id,{x:position.x,y:position.y});
  }
  const positionsByRenderId=new Map<string,Position>();
  for(const node of fullGraph.nodes){
    if(node.kind!=='record')continue;
    const position=nodePositions.get(node.nodeDisplayId);
    if(!position)throw Error(`missing layout position ${node.nodeDisplayId}`);
    positionsByRenderId.set(node.renderId,{...position});
  }
  const hubMembers=new Map<string,readonly string[]>();
  for(const node of fullGraph.nodes){
    if(node.kind!=='aggregate')continue;
    const memberIds=[...node.memberRenderIds].sort();
    const members=memberIds.map(id=>positionsByRenderId.get(id));
    if(!members.length||members.some(position=>!position))throw Error(`missing hub members ${node.displayId}`);
    const points=members as Position[];
    const centroid={x:points.reduce((sum,point)=>sum+point.x,0)/points.length,
      y:points.reduce((sum,point)=>sum+point.y,0)/points.length};
    // A relation can have several roles on one displayed node. Use ELK's separated hub
    // when the centroid leaves too little room for a branch to be picked.
    const overlapsEndpoint=points.some(point=>Math.hypot(centroid.x-point.x,centroid.y-point.y)<24);
    let position=overlapsEndpoint?positions.get(hubKey(node.displayId)):centroid;
    if(!overlapsEndpoint&&points.length>2){
      // Near-collinear participants would make every branch share one axis: the centre vertex then
      // reads as a sharp fold. Nudge the hub along the normal so each branch keeps a visible angle.
      let widest={distance:-1,first:points[0]!,second:points[1]!};
      for(let i=0;i<points.length;i++)for(let j=i+1;j<points.length;j++){
        const distance=Math.hypot(points[i]!.x-points[j]!.x,points[i]!.y-points[j]!.y);
        if(distance>widest.distance)widest={distance,first:points[i]!,second:points[j]!};
      }
      const axisX=widest.second.x-widest.first.x,axisY=widest.second.y-widest.first.y;
      const axisLength=Math.hypot(axisX,axisY);
      if(axisLength>1e-6){
        const normal={x:-axisY/axisLength,y:axisX/axisLength};
        const spread=Math.max(...points.map(point=>Math.abs((point.x-widest.first.x)*normal.x+(point.y-widest.first.y)*normal.y)));
        if(spread<12){
          const clearance=(candidate:Position)=>Math.min(...points.map(point=>Math.hypot(candidate.x-point.x,candidate.y-point.y)));
          let chosen:Position|null=null,chosenClearance=-Infinity;
          for(const distance of [32,44,60])for(const sign of [1,-1]){
            const candidate={x:centroid.x+normal.x*distance*sign,y:centroid.y+normal.y*distance*sign};
            const clear=clearance(candidate);
            if(clear>chosenClearance+1e-9){chosen=candidate;chosenClearance=clear;}
          }
          if(chosen&&chosenClearance>=20)position=chosen;
        }
      }
    }
    if(!position||!Number.isFinite(position.x)||!Number.isFinite(position.y))throw Error(`missing hub position ${node.displayId}`);
    positionsByRenderId.set(node.renderId,{...position});
    hubMembers.set(node.renderId,memberIds);
  }
  return {nodePositions,positionsByRenderId,hubMembers};
}
