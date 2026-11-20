import type {ProjectionPlugin,GraphProjection,ID,RecordEntity,RelationEntity,ProjectionContext,ProjectedNode} from '../../core-model/src/index.js';
export {projectAuthoredDisplays} from './authored-displays.js';
export {projectAuthoredView} from './authored-view.js';
export type {AuthoredViewProjectionOptions,AuthoredViewProjectionResult} from './authored-view.js';
/** Baseline plugin, not final LOD policy. Explicitly yields true records only. */
export const adjacencyProjection:ProjectionPlugin={
  id:'core.adjacency',
  project(records:ReadonlyMap<ID,RecordEntity>,relations:readonly RelationEntity[],context:ProjectionContext):GraphProjection {
    const visible=new Set<ID>([...context.focusIds,...context.expandedIds]);
    const seeds=new Set(context.focusIds);
    for(const r of relations){
      const endpoints=Object.values(r.roles).flat();
      if(endpoints.some(id=>seeds.has(id)))endpoints.forEach(id=>visible.add(id));
    }
    const nodes:ProjectedNode[]=[...visible].filter(id=>records.has(id)).map(id=>({renderId:`record:${id}`,entityId:id,kind:'record' as const}));
    for(const r of relations){const ends=[...new Set(Object.values(r.roles).flat())].filter(id=>visible.has(id)&&records.has(id));if(ends.length>2)nodes.push({renderId:`relation-hub:${r.id}`,kind:'aggregate' as const,memberIds:ends});}
    return {
      nodes,
      edges:relations.flatMap(r=>{
        const ends=[...new Set(Object.values(r.roles).flat())].filter(id=>visible.has(id)&&records.has(id));
        if(ends.length===2)return [{renderId:`relation:${r.id}`,relationId:r.id,source:`record:${ends[0]}`,target:`record:${ends[1]}`}];
        if(ends.length>2){
          const hub=`relation-hub:${r.id}`;
          return ends.map(id=>({renderId:`relation-spoke:${r.id}:${id}`,relationId:r.id,source:hub,target:`record:${id}`}));
        }
        return [];
      })
    };
  }
};
