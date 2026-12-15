import type {AuthoredGraphProjection} from '../../core-model/src/index.js';
import type {Position} from './index.js';
import {createAuthoredHubPositioner} from '../../view-engine/src/authored-hub-position.js';

/** Each layer has an independent XY frame. Supply every node of the layers
 * being positioned, including hidden nodes and the earlier hubs on each layer. */
export function placeAuthoredHubs(graph:Pick<AuthoredGraphProjection,'nodes'>,positions:Map<string,Position>):void{
  const layers=new Map<string,{records:Position[];placed:Position[]}>();
  const positioners=new Map<string,ReturnType<typeof createAuthoredHubPositioner>>();
  const recordLayers=new Map<string,string>();
  const nodes=[...graph.nodes].sort((a,b)=>a.renderId<b.renderId?-1:a.renderId>b.renderId?1:0);
  for(const node of nodes){
    if(!layers.has(node.layerId))layers.set(node.layerId,{records:[],placed:[]});
    if(node.kind!=='record')continue;
    const position=positions.get(node.renderId);
    if(!position)throw Error(`missing layout position ${node.nodeDisplayId}`);
    layers.get(node.layerId)!.records.push(position);
    recordLayers.set(node.renderId,node.layerId);
  }
  for(const node of nodes){
    if(node.kind!=='aggregate')continue;
    const {records,placed}=layers.get(node.layerId)!;
    let positionHub=positioners.get(node.layerId);
    if(!positionHub){positionHub=createAuthoredHubPositioner(records);positioners.set(node.layerId,positionHub);}
    const local=[...node.memberRenderIds].sort().filter(id=>recordLayers.get(id)===node.layerId);
    const point=positionHub(local.map(id=>positions.get(id)!),placed);
    if(!Number.isFinite(point.x)||!Number.isFinite(point.y))throw Error(`missing hub position ${node.displayId}`);
    placed.push(point);
    positions.set(node.renderId,point);
  }
}
