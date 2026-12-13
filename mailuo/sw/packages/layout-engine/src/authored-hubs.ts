import type {AuthoredGraphProjection} from '../../core-model/src/index.js';
import type {Position} from './index.js';
import {authoredHubPosition} from '../../view-engine/src/authored-hub-position.js';

/** Caller supplies the full graph before visibility filters, both at preparation
 * and during automatic refinement. Every layer has its own independent XY frame. */
export function placeAuthoredHubs(graph:AuthoredGraphProjection,positions:Map<string,Position>):void{
  const layers=new Map<string,{records:Position[];placed:Position[]}>();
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
    const local=[...node.memberRenderIds].sort().filter(id=>recordLayers.get(id)===node.layerId);
    const point=authoredHubPosition(local.map(id=>positions.get(id)!),records,placed);
    if(!Number.isFinite(point.x)||!Number.isFinite(point.y))throw Error(`missing hub position ${node.displayId}`);
    placed.push(point);
    positions.set(node.renderId,point);
  }
}
