import {layoutAuthoredDisplays,type AuthoredDisplayLayout,type LayoutProjection,type LayoutSettings} from '../../layout-engine/src/authored-layout.js';
import type {LayoutMetrics} from './authored-layout-labels.js';
import {refineAuthoredLayout} from './authored-layout-refinement.js';

/** Geometry and measured footprints only. All solver and refinement rules
 * are shared by the local, server and worker executions. */
export interface AuthoredLayoutTask {
  viewId:string;
  config:LayoutSettings;
  graph:LayoutProjection;
  unitScale:number;
  labels:LayoutMetrics;
}

export function authoredLayoutKey({viewId,config,graph,unitScale,labels}:AuthoredLayoutTask){
  // Recompute for topology, position or a changed label footprint; selection,
  // visibility and the reader's camera do not change the layout.
  return JSON.stringify([viewId,unitScale,
    config.layers.map(layer=>{const raw=layer as unknown as Record<string,unknown>;return [layer.id,raw.mailuoLayoutMode,raw.mailuoLayerDepth];}),
    config.nodeDisplays.map(node=>[node.id,node.layerId,node.position,node.mailuoParentDisplayId]),
    graph.nodes.map(node=>node.kind==='record'
      ?[node.kind,node.renderId,node.nodeDisplayId,node.layerId]
      :[node.kind,node.renderId,node.displayId,node.layerId,node.memberRenderIds]),
    graph.edges.map(edge=>[edge.renderId,edge.relationId,edge.displayId,edge.source,edge.target]),
    [...labels.nodes].map(([id,label])=>[id,label.width,label.height]),
    [...labels.edges].map(([id,label])=>[id,label.width,label.height,label.scope])]);
}

export function solveAuthoredLayout({viewId,config,graph,unitScale,labels}:AuthoredLayoutTask,previous?:AuthoredDisplayLayout){
  return layoutAuthoredDisplays(viewId,config,graph,{
    previous,refine:raw=>refineAuthoredLayout(config,graph,raw,unitScale,labels),
  });
}
