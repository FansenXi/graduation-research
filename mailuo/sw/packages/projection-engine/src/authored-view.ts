import type {AuthoredDisplayConfig,AuthoredGraphProjection,DisplayTarget,ViewDefinition} from '../../core-model/src/index.js';
import {collapsedTopicDisplays,diagnoseAuthoredDisplay,inspectAuthoredDisplay,type AuthoredDisplayGraph,type AuthoredDisplayIssue} from '../../view-engine/src/index.js';
import {projectAuthoredDisplays} from './authored-displays.js';

export interface AuthoredViewProjectionOptions {
  /** Temporary visibility changes are session inputs and never rewrite the authored layer. */
  sessionRevealedLayerIds?:ReadonlySet<string>;
  sessionHiddenLayerIds?:ReadonlySet<string>;
  /** Search/selection reveals ancestors within the current layer mask. */
  revealedNodeDisplayIds?:ReadonlySet<string>;
  /** Layout and style preparation require even currently folded descendants. */
  includeCollapsedTopics?:boolean;
  /** Include hidden layers for complete registries. Explicit session masks still win. */
  includeHiddenLayers?:boolean;
  visibleNodeDisplayIds?:ReadonlySet<string>;
  visibleRelationDisplayIds?:ReadonlySet<string>;
  invalidatedTargets?:readonly DisplayTarget[];
}
export type AuthoredViewProjectionResult=
  |{status:'absent'}
  |{status:'occupied';value:unknown}
  |{status:'authored';config:AuthoredDisplayConfig;projection:AuthoredGraphProjection;issues:AuthoredDisplayIssue[]};

/** Resolve an author view without mutating it; callers can fall back when the slot is absent or occupied. */
export function projectAuthoredView(view:ViewDefinition,graph:AuthoredDisplayGraph,
  options:AuthoredViewProjectionOptions={}):AuthoredViewProjectionResult {
  const inspected=inspectAuthoredDisplay(view);
  if(inspected.status!=='authored')return inspected;
  return projectCheckedDisplays(view.id,inspected.config,graph,options);
}

/** Internal projection of an already inspected view. The returned config
 * belongs to the caller. Visibility and topology are evaluated on every call. */
export function projectCheckedDisplays(viewId:string,config:AuthoredDisplayConfig,graph:AuthoredDisplayGraph,
  options:AuthoredViewProjectionOptions):Extract<AuthoredViewProjectionResult,{status:'authored'}>{
  const visibleLayers=new Set(config.layers.filter(layer=>
    (layer.visible||options.includeHiddenLayers||(options.sessionRevealedLayerIds?.has(layer.id)??false))&&!(options.sessionHiddenLayerIds?.has(layer.id)??false),
  ).map(layer=>layer.id));
  const folded=options.includeCollapsedTopics?undefined:collapsedTopicDisplays(config.nodeDisplays,options.revealedNodeDisplayIds);
  const visibleNodeDisplayIds=new Set(config.nodeDisplays.filter(node=>visibleLayers.has(node.layerId)&&
    !folded?.has(node.id)&&(options.visibleNodeDisplayIds?.has(node.id)??true)).map(node=>node.id));
  const visibleRelationDisplayIds=new Set(config.relationDisplays.filter(display=>visibleLayers.has(display.layerId)&&
    (options.visibleRelationDisplayIds?.has(display.id)??true)).map(display=>display.id));
  // Folding a participant must not leave a lone spoke ending in space.
  // A multi-party relation still links the remaining visible participants.
  if(folded?.size)for(const display of config.relationDisplays){
    if(!display.branches.some(b=>folded.has(b.nodeDisplayId)))continue;
    const endpoints=new Set(display.branches.filter(b=>visibleNodeDisplayIds.has(b.nodeDisplayId)).map(b=>b.nodeDisplayId));
    if(endpoints.size<2)visibleRelationDisplayIds.delete(display.id);
  }
  const projection=projectAuthoredDisplays({viewId,records:graph.records,relations:graph.relations,
    nodeDisplays:config.nodeDisplays,relationDisplays:config.relationDisplays,visibleNodeDisplayIds,visibleRelationDisplayIds,
    invalidatedTargets:options.invalidatedTargets});
  const issues=diagnoseAuthoredDisplay(config,graph);
  // A missing author layer is a lost target, not a visibility filter. Carry its affected display
  // or branch identities forward so an explicit prior state can prevent silent reattachment.
  const targets=new Map(projection.invalidatedTargets.map(target=>[targetKey(target),target]));
  for(const issue of issues){
    if(issue.kind==='relation-display'&&issue.reason==='layer-missing'&&issue.displayId){
      const target={displayId:issue.displayId};targets.set(targetKey(target),target);
    }else if(issue.kind==='branch'&&issue.reason==='node-layer-missing'&&issue.displayId&&issue.branchId){
      const target={displayId:issue.displayId,branchId:issue.branchId};targets.set(targetKey(target),target);
    }
  }
  projection.invalidatedTargets=[...targets.values()];
  return {status:'authored',config,projection,issues};
}

const targetKey=(target:DisplayTarget)=>JSON.stringify(target.branchId===undefined
  ?['display',target.displayId]:['branch',target.displayId,target.branchId]);
