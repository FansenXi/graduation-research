import type {GraphSnapshot,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {authoredTransitionDuplicateIds,inspectAuthoredDisplay} from '../../../packages/view-engine/src/authored-display.js';

/** A project file can open directly for reading when at least one real authored
 * route crosses layers. A draft stack or an ordinary relation does not opt in. */
export function openingReadingLayer(view:ViewDefinition,graph:Pick<GraphSnapshot,'records'>):string|undefined{
  const display=inspectAuthoredDisplay(view);
  if(display.status!=='authored'||!display.config.transitions?.length)return;
  const config=display.config;
  const layers=new Set(config.layers.map(layer=>layer.id));
  const nodes=new Map(config.nodeDisplays
    .filter(node=>layers.has(node.layerId)&&graph.records.has(node.entityId))
    .map(node=>[node.id,node.layerId]));
  const duplicates=authoredTransitionDuplicateIds(config);
  for(const mapping of display.config.transitions){
    if(duplicates.has(mapping.id))continue;
    const from=nodes.get(mapping.upperNodeDisplayId),to=nodes.get(mapping.lowerNodeDisplayId);
    if(from&&to&&from!==to){
      const populated=new Set(nodes.values());
      return config.layers.find(layer=>populated.has(layer.id))?.id;
    }
  }
}
