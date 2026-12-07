import type {AuthoredLayer,AuthoredViewNodeDisplay} from '../../core-model/src/index.js';
import {queryCrossLayerRelationCandidates,type CrossLayerRelationCandidate,type CrossLayerRelationQuery} from './cross-layer-relation-candidates.js';

export interface AuthoredReadingRoute {
  node:AuthoredViewNodeDisplay;
  layer:AuthoredLayer;
  direction:'enter'|'exit';
  mappingIds:string[];
  relations:CrossLayerRelationCandidate[];
}

/** Explicit saved mappings order targets when valid. Otherwise relation-display order is retained. */
export function authoredReadingRoutes(input:CrossLayerRelationQuery):AuthoredReadingRoute[]{
  const {config,nodeDisplayId}=input;
  const source=config.nodeDisplays.find(node=>node.id===nodeDisplayId);
  if(!source||!input.graph.records.has(source.entityId))return [];
  const sourceIndex=config.layers.findIndex(layer=>layer.id===source.layerId);
  if(sourceIndex<0)return [];
  const relations=queryCrossLayerRelationCandidates(input).candidates;
  const nodes=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  const routes=new Map<string,AuthoredReadingRoute>();
  const group=(node:AuthoredViewNodeDisplay)=>{
    let route=routes.get(node.id);
    if(route)return route;
    const index=config.layers.findIndex(layer=>layer.id===node.layerId);
    if(index<0||index===sourceIndex)return;
    route={node,layer:config.layers[index]!,direction:index>sourceIndex?'enter':'exit',mappingIds:[],relations:[]};
    routes.set(node.id,route);
    return route;
  };
  for(const mapping of config.transitions??[]){
    const otherId=mapping.upperNodeDisplayId===nodeDisplayId?mapping.lowerNodeDisplayId:
      mapping.lowerNodeDisplayId===nodeDisplayId?mapping.upperNodeDisplayId:undefined;
    const node=otherId?nodes.get(otherId):undefined;
    if(!node||!input.graph.records.has(node.entityId))continue;
    if(node.entityId!==source.entityId&&!relations.some(relation=>relation.to.nodeDisplayId===node.id))continue;
    group(node)?.mappingIds.push(mapping.id);
  }
  for(const relation of relations){
    const node=nodes.get(relation.to.nodeDisplayId);
    if(node)group(node)?.relations.push(relation);
  }
  return [...routes.values()];
}
