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

export function solveAuthoredLayout({viewId,config,graph,unitScale,labels}:AuthoredLayoutTask,previous?:AuthoredDisplayLayout){
  return layoutAuthoredDisplays(viewId,config,graph,{
    previous,refine:raw=>refineAuthoredLayout(config,graph,raw,unitScale,labels),
  });
}
