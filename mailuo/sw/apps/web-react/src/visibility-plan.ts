import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';
import {planAuthoredSpatial,resolveAuthoredLayoutLabels,type AuthoredLayoutPlan,type LayoutLabels} from '../../../packages/spatial-engine/src/index.js';
import {bindAuthoredLayout} from '../../../packages/spatial-engine/src/authored-layout-task.js';
import {AUTHORED_DISPLAY_KEY,checkAuthoredDisplay} from '../../../packages/view-engine/src/index.js';
import {sameOrderedJson} from '../../../packages/workspace-commands/src/value-equality.js';
import type {EditorPanelData} from './editor-panel-data.js';
import {isPublishedGraph,type Workspace} from './workspace.js';

type Plan=Extract<AuthoredLayoutPlan,{status:'authored'}>;
type Measure=(labels:LayoutLabels)=>LayoutLabels;

export interface CanvasPlan {
  scope:string;
  data:EditorPanelData;
  plan:Plan;
  labels:LayoutLabels;
}

type Layer=AuthoredDisplayConfig['layers'][number];
type Node=AuthoredDisplayConfig['nodeDisplays'][number];

// Full projection and style targets depend on identity, membership, order
// and authored metadata. Only the placement and visibility fields below
// can change without invalidating those targets. Unknown data must match.
function layerContent(layer:Layer){
  const {visible,mailuoLayoutMode,mailuoLayerDepth,mailuoLayerSpace,...content}=layer as Layer&Record<string,unknown>;
  return content;
}
function nodeContent({position,fixed,...content}:Node){return content;}

function geometryPlan(previous:CanvasPlan,workspace:Workspace,measure:Measure):CanvasPlan|undefined{
  const {plan:{base,registry},data,scope}=previous;
  const display=workspace.view[AUTHORED_DISPLAY_KEY];
  if(!checkAuthoredDisplay(display)||display.layers.length!==base.config.layers.length||
      display.nodeDisplays.length!==base.config.nodeDisplays.length||!sameOrderedJson(base.presentation,workspace.presentation))return;
  if(!display.layers.every((layer,i)=>sameOrderedJson(layerContent(layer),layerContent(base.config.layers[i])))||
      !display.nodeDisplays.every((node,i)=>sameOrderedJson(nodeContent(node),nodeContent(base.config.nodeDisplays[i]))))return;
  const {layers,nodeDisplays}=display;
  const candidate={...base.config,layers,nodeDisplays};
  if(!sameOrderedJson({...base.view,[AUTHORED_DISPLAY_KEY]:candidate},workspace.view))return;
  const config={...base.config,...structuredClone({layers,nodeDisplays})};
  const view={...base.view,[AUTHORED_DISPLAY_KEY]:config};

  // Font loading can change the footprint without changing a single record.
  const labels=measure(resolveAuthoredLayoutLabels(config.layers,registry.projection,base.snapshot,base.presentation,registry.styles,data.definitions));
  const {layoutKey,layoutNow,layout}=bindAuthoredLayout({viewId:view.id,config,graph:registry.projection,unitScale:base.unitScale,labels});
  return {scope,data,labels,plan:{status:'authored',base:{...base,view,config,layoutKey},registry,layoutNow,layout}};
}

/** The one previous plan belongs to a committed render of this canvas.
 * Only a service-issued, identical read model can reuse its registry. */
export function planCanvas(scope:string,workspace:Workspace,data:EditorPanelData,measure:Measure,previous?:CanvasPlan):CanvasPlan|undefined{
  if(workspace.editor!==data.editor)return;
  if(previous?.scope===scope&&previous.data===data&&isPublishedGraph(workspace.editor)){
    const refreshed=geometryPlan(previous,workspace,measure);
    if(refreshed)return refreshed;
  }
  let labels:LayoutLabels|undefined;
  const plan=planAuthoredSpatial({view:workspace.view,snapshot:data.snapshot,schema:data.definitions,presentation:workspace.presentation,
    measureLabels:raw=>labels=measure(raw)});
  if(plan.status==='authored'&&labels)return {scope,data,plan,labels};
}
