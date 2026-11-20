import type {AuthoredDisplayConfig,AuthoredGraphProjection} from '../../core-model/src/index.js';
import type {Position} from './index.js';
import type {LayoutConstraint} from './local-layout.js';

export interface AuthoredDisplayLayout {
  /** Includes every authored node, including hidden nodes and unresolved graph references. */
  nodePositions:ReadonlyMap<string,Position>;
  /** Keys are projected render IDs and include visible or hidden nodes and relation hubs. */
  positionsByRenderId:ReadonlyMap<string,Position>;
  /** The full member set used for each hub, before visibility or session filtering. */
  hubMembers:ReadonlyMap<string,readonly string[]>;
}

/**
 * Lay out the complete authored view with ELK before applying visibility filters. Node display
 * IDs, not entity IDs, are the layout inputs; explicit positions always remain exact.
 */
export async function layoutAuthoredDisplays(viewId:string,config:AuthoredDisplayConfig,
  fullGraph:AuthoredGraphProjection):Promise<AuthoredDisplayLayout> {
  const nodeKey=(id:string)=>JSON.stringify(['authored-layout-node',viewId,id]);
  const hubKey=(id:string)=>JSON.stringify(['authored-layout-hub',viewId,id]);
  const nodeKeys=new Map(config.nodeDisplays.map(node=>[node.id,nodeKey(node.id)]));
  const keysByRenderId=new Map<string,string>();
  for(const node of fullGraph.nodes){
    const key=node.kind==='record'?nodeKeys.get(node.nodeDisplayId):hubKey(node.displayId);
    if(!key)throw Error(`missing authored node display ${node.kind==='record'?node.nodeDisplayId:node.displayId}`);
    keysByRenderId.set(node.renderId,key);
  }
  const nodes=[...nodeKeys.values(),...fullGraph.nodes.filter(node=>node.kind==='aggregate').map(node=>hubKey(node.displayId))].sort();
  const edgeKeys=new Map<string,{source:string;target:string}>();
  for(const edge of fullGraph.edges){
    const source=keysByRenderId.get(edge.source),target=keysByRenderId.get(edge.target);
    if(!source||!target)throw Error(`authored edge ${edge.renderId} has a missing endpoint`);
    edgeKeys.set(JSON.stringify([source,target]),{source,target});
  }
  const edges=[...edgeKeys.entries()].sort(([left],[right])=>left<right?-1:left>right?1:0).map(([,edge])=>edge);
  const constraints:LayoutConstraint[]=config.nodeDisplays.flatMap(node=>node.position
    ?[{kind:'fixed' as const,id:nodeKeys.get(node.id)!,position:{...node.position}}]:[]);
  constraints.sort((left,right)=>left.kind==='fixed'&&right.kind==='fixed'?left.id<right.id?-1:left.id>right.id?1:0:0);
  if(!nodes.length)return {nodePositions:new Map(),positionsByRenderId:new Map(),hubMembers:new Map()};
  const {layeredLayout}=await import('./local-layout.js');
  const result=await layeredLayout.layout({nodes,edges,constraints,allowOverlappingFixed:true});
  if(result.conflicts.length)throw Error(`authored layout failed: ${result.conflicts.join('; ')}`);
  const nodePositions=new Map<string,Position>();
  for(const node of config.nodeDisplays){
    const position=result.positions[nodeKeys.get(node.id)!];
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
    const position=overlapsEndpoint?result.positions[hubKey(node.displayId)]!:centroid;
    positionsByRenderId.set(node.renderId,{...position});
    hubMembers.set(node.renderId,memberIds);
  }
  return {nodePositions,positionsByRenderId,hubMembers};
}
