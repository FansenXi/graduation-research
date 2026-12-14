import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';
import {planAuthoredSpatial,resolveAuthoredLayoutLabels,type AuthoredLayoutPlan,type LayoutLabel,type LayoutLabels} from '../../../packages/spatial-engine/src/index.js';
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
  plan:Plan&{registry:{referenceLabels:LayoutLabels}};
  labels:LayoutLabels;
}

type Layer=AuthoredDisplayConfig['layers'][number];
type Node=AuthoredDisplayConfig['nodeDisplays'][number];

// Full projection includes hidden layers and folded descendants. Its
// targets depend on display order and membership, not the layer name,
// plane order or the topic tree. Unknown extensions must still match.
function layerContent(layer:Layer){
  const {visible,name,mailuoLayoutMode,mailuoLayerDepth,mailuoLayerSpace,...content}=layer as Layer&Record<string,unknown>;
  return content;
}
function nodeContent({position,fixed,mailuoParentDisplayId,mailuoCollapsed,...content}:Node){return content;}

// Measurement callbacks own and can change every scalar in their copy.
// Start from reference widths even if a newly loaded font is narrower.
function measureReference({nodes,edges}:LayoutLabels,measure:Measure){
  const copy=(source:Map<string,LayoutLabel>)=>{
    const result=new Map<string,LayoutLabel>();
    for(const [id,label] of source)result.set(id,{...label});
    return result;
  };
  return measure({nodes:copy(nodes),edges:copy(edges)});
}

function geometryPlan(previous:CanvasPlan,workspace:Workspace,measure:Measure):CanvasPlan|undefined{
  const {plan:{base,registry:old},data,scope}=previous;
  const display=workspace.view[AUTHORED_DISPLAY_KEY];
  if(!checkAuthoredDisplay(display)||display.layers.length!==base.config.layers.length||
      display.nodeDisplays.length!==base.config.nodeDisplays.length||!sameOrderedJson(base.presentation,workspace.presentation))return;
  const byId=new Map(base.config.layers.map(layer=>[layer.id,layer]));
  let relabel=false;
  for(const [i,layer] of display.layers.entries()){
    const prior=byId.get(layer.id);
    if(!prior||!sameOrderedJson(layerContent(layer),layerContent(prior)))return;
    if(prior.name!==layer.name||base.config.layers[i]!==prior)relabel=true;
  }
  if(!display.nodeDisplays.every((node,i)=>sameOrderedJson(nodeContent(node),nodeContent(base.config.nodeDisplays[i]))))return;
  const {layers,nodeDisplays}=display;
  const candidate={...base.config,layers,nodeDisplays};
  if(!sameOrderedJson({...base.view,[AUTHORED_DISPLAY_KEY]:candidate},workspace.view))return;
  const config={...base.config,...structuredClone({layers,nodeDisplays})};
  const view={...base.view,[AUTHORED_DISPLAY_KEY]:config};

  // Font loading can change the footprint without changing a single record.
  const registry=relabel?{...old,referenceLabels:resolveAuthoredLayoutLabels(
    config.layers,old.projection,base.snapshot,base.presentation,old.styles,data.definitions)}:old;
  const labels=measureReference(registry.referenceLabels,measure);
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
  let labels:LayoutLabels|undefined,referenceLabels:LayoutLabels|undefined;
  const plan=planAuthoredSpatial({view:workspace.view,snapshot:data.snapshot,schema:data.definitions,presentation:workspace.presentation,
    measureLabels:raw=>{referenceLabels=raw;return labels=measureReference(raw,measure);}});
  if(plan.status==='authored'&&labels&&referenceLabels)
    return {scope,data,plan:{...plan,registry:{...plan.registry,referenceLabels}},labels};
}
