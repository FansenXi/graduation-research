import type {AuthoredDisplayConfig,AuthoredGraphProjection} from '../../core-model/src/index.js';
import type {Position} from './index.js';
import {layoutTopicForest} from './topic-layout.js';
import {placeAuthoredHubs} from './authored-hubs.js';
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
 * hubs are resolved against same-layer participants after every layer has been prepared.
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
  for(const edge of fullGraph.edges){
    if(!keysByRenderId.has(edge.source)||!keysByRenderId.has(edge.target))
      throw Error(`authored edge ${edge.renderId} has a missing endpoint`);
  }
  const groups=new Map<string,string[]>();
  const add=(layerId:string,key:string)=>{const ids=groups.get(layerId)??[];ids.push(key);groups.set(layerId,ids);};
  for(const node of config.nodeDisplays)add(node.layerId,nodeKeys.get(node.id)!);
  for(const node of fullGraph.nodes)if(node.kind==='aggregate')add(node.layerId,hubKey(node.displayId));
  if(!groups.size)return {nodePositions:new Map(),positionsByRenderId:new Map(),hubMembers:new Map()};
  // In a fully positioned layer ELK has no record left to arrange. Its free hub
  // positions use an unrelated origin and are never a valid manual geometry fallback.
  const positions=new Map<string,Position>();
  for(const [layerId,group] of groups){
    const layerRecords=config.nodeDisplays.filter(node=>node.layerId===layerId);
    if(layerRecords.every(constrained)){
      for(const node of layerRecords)positions.set(nodeKeys.get(node.id)!,node.position!);
      continue;
    }
    // Ordinary graph components on the same layer keep their own ELK layout.
    // Hubs touching the tree are positioned from the final member coordinates.
    const tree=automatic.has(layerId)?layoutTopicForest(layerRecords):undefined;
    const excluded=new Set<string>();
    let treeBottom=0;
    if(tree?.size){
      for(const [id,point] of tree){
        const key=nodeKeys.get(id)!;
        excluded.add(key);positions.set(key,point);
        treeBottom=Math.max(treeBottom,point.y);
      }
      if(tree.size===layerRecords.length)continue;
      for(const edge of fullGraph.edges)if(excluded.has(keysByRenderId.get(edge.target)!))
        excluded.add(keysByRenderId.get(edge.source)!);
    }
    const nodes=group.filter(key=>!excluded.has(key)).sort(),ids=new Set(nodes);
    const edgeKeys=new Map<string,{source:string;target:string}>();
    for(const edge of fullGraph.edges){
      const source=keysByRenderId.get(edge.source)!,target=keysByRenderId.get(edge.target)!;
      if(ids.has(source)&&ids.has(target))edgeKeys.set(JSON.stringify([source,target]),{source,target});
    }
    const edges=[...edgeKeys.entries()].sort(([left],[right])=>left<right?-1:left>right?1:0).map(([,edge])=>edge);
    const constraints:LayoutConstraint[]=layerRecords.flatMap(node=>constrained(node)&&node.position
      ?[{kind:'fixed' as const,id:nodeKeys.get(node.id)!,position:{...node.position}}]:[]);
    constraints.sort((left,right)=>left.kind==='fixed'&&right.kind==='fixed'?left.id<right.id?-1:left.id>right.id?1:0:0);
    const {layeredLayout}=await import('./local-layout.js');
    const result=await layeredLayout.layout({nodes,edges,constraints,allowOverlappingFixed:true});
    if(result.conflicts.length)throw Error(`authored layout failed: ${result.conflicts.join('; ')}`);
    const free=Object.entries(result.positions);
    const offset=tree?.size?treeBottom+120-free.reduce((top,[,p])=>Math.min(top,p.y),Infinity):0;
    for(const [id,point] of free)positions.set(id,offset?{x:point.x,y:point.y+offset}:point);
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
    hubMembers.set(node.renderId,memberIds);
  }
  placeAuthoredHubs(fullGraph,positionsByRenderId);
  return {nodePositions,positionsByRenderId,hubMembers};
}
