import type {AuthoredLayer,AuthoredViewNodeDisplay} from '../../core-model/src/index.js';
import {authoredNavigationEvidence,authoredTransitionDuplicateIds,resolveAuthoredTransitionDirection,type AuthoredNavigationEvidence} from './authored-display.js';
import type {CrossLayerRelationQuery} from './cross-layer-relation-candidates.js';

export interface AuthoredReadingRoute {
  node:AuthoredViewNodeDisplay;
  layer:AuthoredLayer;
  /** Entering a lower endpoint or exiting to an upper endpoint; never a relation's causal direction. */
  direction:'enter'|'exit';
  /** Explicit layer transition IDs that produced this reading destination. */
  mappingIds:string[];
  /** Historical relations between the two records, shown as context; they never create the route. */
  evidence?:AuthoredNavigationEvidence[];
}

/**
 * Reading destinations come only from explicit saved layer transitions. A transition's endpoint
 * decides direction; layer order, ID order, spatial distance and ordinary relations never do. An
 * ordinary relation display is in-layer history and never supplies a route, so a missing relation
 * cannot cancel a valid navigation mapping and a present relation cannot invent one.
 */
export function authoredReadingRoutes(input:CrossLayerRelationQuery):AuthoredReadingRoute[]{
  const {config,nodeDisplayId}=input;
  const source=config.nodeDisplays.find(node=>node.id===nodeDisplayId);
  if(!source||!input.graph.records.has(source.entityId))return [];
  const nodes=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  const layers=new Map(config.layers.map(layer=>[layer.id,layer]));
  const routes=new Map<string,AuthoredReadingRoute>();
  const group=(node:AuthoredViewNodeDisplay,direction:'enter'|'exit')=>{
    const existing=routes.get(node.id);
    if(existing)return existing;
    const layer=layers.get(node.layerId);
    if(!layer||node.layerId===source.layerId)return;
    const evidence=authoredNavigationEvidence(input,source.entityId,node.entityId);
    const route={node,layer,direction,mappingIds:[],...(evidence.length?{evidence}:{})};
    routes.set(node.id,route);
    return route;
  };
  const duplicates=authoredTransitionDuplicateIds(config);
  for(const mapping of config.transitions??[]){
    if(duplicates.has(mapping.id))continue;
    const resolved=resolveAuthoredTransitionDirection(mapping,nodeDisplayId);
    if(!resolved)continue;
    const node=nodes.get(resolved.targetNodeDisplayId);
    if(!node||node.layerId===source.layerId||!layers.has(node.layerId)||!input.graph.records.has(node.entityId))continue;
    group(node,resolved.direction)?.mappingIds.push(mapping.id);
  }
  return [...routes.values()];
}
