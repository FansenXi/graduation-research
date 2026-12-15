import type {ProjectionPlugin,GraphProjection,ID,RecordEntity,RelationEntity,ProjectionContext,ProjectedNode} from '../../core-model/src/index.js';
import {addNeighbors,projectRelations} from './relation-projection.js';
export {projectAuthoredDisplays} from './authored-displays.js';
export {projectAuthoredView} from './authored-view.js';
export type {AuthoredViewProjectionOptions,AuthoredViewProjectionResult} from './authored-view.js';
/** Baseline plugin, not final LOD policy. Explicitly yields true records only. */
export const adjacencyProjection:ProjectionPlugin={
  id:'core.adjacency',
  project(records:ReadonlyMap<ID,RecordEntity>,relations:readonly RelationEntity[],context:ProjectionContext):GraphProjection {
    const visible=new Set(context.focusIds);
    for(const id of context.expandedIds)visible.add(id);
    if(context.focusIds.length)addNeighbors(relations,new Set(context.focusIds),visible);
    const nodes:ProjectedNode[]=[];
    for(const id of visible){
      if(records.has(id))nodes.push({renderId:`record:${id}`,entityId:id,kind:'record'});
      else visible.delete(id);
    }
    const edges=projectRelations(relations,visible,nodes);
    return {nodes,edges};
  }
};
