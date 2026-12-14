import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';
import {planAuthoredSpatial,resolveAuthoredLayoutLabels,type AuthoredLayoutPlan,type LayoutLabels} from '../../../packages/spatial-engine/src/index.js';
import {AUTHORED_DISPLAY_KEY} from '../../../packages/view-engine/src/index.js';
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

function sameLabels(a:LayoutLabels['nodes'],b:LayoutLabels['nodes']){
  if(a.size!==b.size)return false;
  for(const [id,label] of a){
    const next=b.get(id);
    if(!next||next.text!==label.text||next.width!==label.width||next.height!==label.height||next.scope!==label.scope)return false;
  }
  return true;
}

// The all-layer registry and placement include hidden and collapsed items.
// A change to visibility can use them unchanged. Prove that the entire
// ordered view still matches after substituting just the visible bits.
function visibilityPlan(previous:CanvasPlan,workspace:Workspace,measure:Measure):CanvasPlan|undefined{
  const {plan,labels,data,scope}=previous,{base,registry}=plan;
  const display=workspace.view[AUTHORED_DISPLAY_KEY] as AuthoredDisplayConfig|undefined;
  if(!Array.isArray(display?.layers)||display.layers.length!==base.config.layers.length||
    !display.layers.every(layer=>typeof layer?.visible==='boolean')||
    !sameOrderedJson(base.presentation,workspace.presentation))return;
  const layers=base.config.layers.map((layer,i)=>layer.visible===display.layers[i].visible?layer:{...layer,visible:display.layers[i].visible});
  const config={...base.config,layers},view={...base.view,[AUTHORED_DISPLAY_KEY]:config};
  if(!sameOrderedJson(view,workspace.view))return;

  // Font loading can change the footprint without changing a single record.
  const current=measure(resolveAuthoredLayoutLabels(layers,registry.projection,base.snapshot,base.presentation,registry.styles,data.definitions));
  if(!sameLabels(labels.nodes,current.nodes)||!sameLabels(labels.edges,current.edges))return;
  return {scope,data,labels,plan:{...plan,base:{...base,view,config}}};
}

/** The one previous plan belongs to a committed render of this canvas.
 * Only a service-issued, identical read model can reuse its registry. */
export function planCanvas(scope:string,workspace:Workspace,data:EditorPanelData,measure:Measure,previous?:CanvasPlan):CanvasPlan|undefined{
  if(workspace.editor!==data.editor)return;
  if(previous?.scope===scope&&previous.data===data&&isPublishedGraph(workspace.editor)){
    const refreshed=visibilityPlan(previous,workspace,measure);
    if(refreshed)return refreshed;
  }
  let labels:LayoutLabels|undefined;
  const plan=planAuthoredSpatial({view:workspace.view,snapshot:data.snapshot,schema:data.definitions,presentation:workspace.presentation,
    measureLabels:raw=>labels=measure(raw)});
  if(plan.status==='authored'&&labels)return {scope,data,plan,labels};
}
