import {layoutAuthoredDisplays,layoutWithoutSolver,type AuthoredDisplayLayout,type LayoutProjection,type LayoutSettings} from '../../layout-engine/src/authored-layout.js';
import type {ReusableAuthoredLayout} from './authored-spatial.js';
import {explicitAuthoredLayerLayoutMode} from '../../view-engine/src/authored-layer-layout.js';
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
    config.nodeDisplays.map(node=>[node.id,node.layerId,node.position,node.mailuoParentDisplayId,node.mailuoTopicSide]),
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

// Fully placed manual layers never need a solver. Legacy coordinates have
// the same meaning unless the author explicitly chose automatic placement.
// Empty layers impose no constraints.
export function allDisplaysPositioned(config:LayoutSettings){
  const occupied=new Set<string>();
  for(const node of config.nodeDisplays){
    if(!node.position)return false;
    occupied.add(node.layerId);
  }
  return config.layers.every(layer=>!occupied.has(layer.id)||explicitAuthoredLayerLayoutMode(layer)!=='auto');
}

// Always bind both placement functions to the new geometry. Sharing an
// unchanged projection never authorizes reusing a previous layout closure.
export function bindAuthoredLayout(task:AuthoredLayoutTask){
  const {viewId,config,graph,unitScale,labels}=task;
  const layoutKey=authoredLayoutKey(task);
  const refine=(raw:AuthoredDisplayLayout)=>refineAuthoredLayout(config,graph,raw,unitScale,labels);
  const layoutNow=()=>{
    // A small grid fits in the edit render. Caption refinement for large
    // sets of unlinked notes still belongs on the layout worker.
    const {layers,nodeDisplays}=config;
    const local=layers.length===1&&!graph.edges.length&&
      (nodeDisplays.length<=12||nodeDisplays.some(n=>n.mailuoParentDisplayId));
    if(!local&&!allDisplaysPositioned(config))return;
    const raw=layoutWithoutSolver(viewId,config,graph);
    return raw&&refine(raw);
  };
  const layout=async(previous?:ReusableAuthoredLayout)=>previous?.status==='authored'&&previous.layoutKey===layoutKey?previous.layout:
    await solveAuthoredLayout(task,previous?.status==='authored'?previous.layout:undefined);
  return {layoutKey,layoutNow,layout};
}
