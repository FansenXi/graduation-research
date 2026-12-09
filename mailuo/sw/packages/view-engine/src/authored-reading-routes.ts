import type {AuthoredLayer,AuthoredViewNodeDisplay} from '../../core-model/src/index.js';
import type {CrossLayerRelationQuery} from './cross-layer-relation-candidates.js';

export interface AuthoredReadingRoute {
  node:AuthoredViewNodeDisplay;
  layer:AuthoredLayer;
  direction:'enter'|'exit';
  /** Explicit layer transition IDs that produced this reading destination. */
  mappingIds:string[];
}

/**
 * Reading destinations come only from explicit saved layer transitions. An ordinary relation
 * display is in-layer history and never supplies a route, so a missing relation cannot cancel a
 * valid navigation mapping and a present relation cannot invent one.
 */
export function authoredReadingRoutes(input:CrossLayerRelationQuery):AuthoredReadingRoute[]{
  const {config,nodeDisplayId}=input;
  const source=config.nodeDisplays.find(node=>node.id===nodeDisplayId);
  if(!source||!input.graph.records.has(source.entityId))return [];
  const sourceIndex=config.layers.findIndex(layer=>layer.id===source.layerId);
  if(sourceIndex<0)return [];
  const nodes=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  const layers=new Map(config.layers.map(layer=>[layer.id,layer]));
  const routes=new Map<string,AuthoredReadingRoute>();
  const group=(node:AuthoredViewNodeDisplay)=>{
    let route=routes.get(node.id);
    if(route)return route;
    const index=config.layers.findIndex(layer=>layer.id===node.layerId);
    if(index<0||index===sourceIndex)return;
    route={node,layer:config.layers[index]!,direction:index>sourceIndex?'enter':'exit',mappingIds:[]};
    routes.set(node.id,route);
    return route;
  };
  for(const mapping of config.transitions??[]){
    const otherId=mapping.upperNodeDisplayId===nodeDisplayId?mapping.lowerNodeDisplayId:
      mapping.lowerNodeDisplayId===nodeDisplayId?mapping.upperNodeDisplayId:undefined;
    const node=otherId?nodes.get(otherId):undefined;
    if(!node||node.layerId===source.layerId||!layers.has(node.layerId)||!input.graph.records.has(node.entityId))continue;
    group(node)?.mappingIds.push(mapping.id);
  }
  return [...routes.values()];
}
