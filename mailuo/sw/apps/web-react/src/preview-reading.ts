import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';
import type {AuthoredReadingRoute} from '../../../packages/view-engine/src/authored-reading-routes.js';
import type {ReadingContext} from './spatial/contracts';

export type {ReadingContext};
export type LayeredScope='pyramid'|'overhead';
export type ReadingScope='space'|LayeredScope|'layer'|'focus'|'all';
/** Opening a named location restricts the view to that layer. Only an
 * explicit Focus narrows it to one hop from a specific record. */
export function scopedReading(scope?:ReadingScope){
  return scope==='layer'||scope==='focus';
}
export function overviewReading(scope?:ReadingScope){
  return scope==='layer'||scope==='all';
}
export function layeredReading(scope?:ReadingScope):scope is LayeredScope{
  return scope==='pyramid'||scope==='overhead';
}
export function spatialReading(scope?:ReadingScope):scope is 'space'|LayeredScope{
  return scope==='space'||layeredReading(scope);
}

/** Only populated layers occupy terraces. A single populated layer retains its authored camera. */
export function hasReadingStack(config:AuthoredDisplayConfig):boolean{
  const first=config.nodeDisplays[0]?.layerId;
  return config.nodeDisplays.some(node=>node.layerId!==first);
}

/** Only a neighbouring authored step can take the reader deeper. Explicit
 * links to other layers remain clickable, irrespective of the history. */
export function nextReadingRoute(config:AuthoredDisplayConfig,sourceLayerId:string,
  routes:readonly AuthoredReadingRoute[]){
  const index=config.layers.findIndex(layer=>layer.id===sourceLayerId);
  const neighbour=index<0?undefined:config.layers[index+1];
  return neighbour&&routes.find(route=>route.mappingIds.length&&route.direction==='enter'&&route.layer.id===neighbour.id);
}

export const EMPTY_READING_LAYERS:ReadonlySet<string>=new Set();

export function nodeDisplayRenderId(viewId:string,displayId:string):string{
  return JSON.stringify(['node-display',viewId,displayId]);
}

export function relationDisplayRenderId(viewId:string,displayId:string):string{
  return JSON.stringify(['relation-display',viewId,displayId]);
}

export interface PreviewReadingPlan {
  readonly scope:ReadingScope;
  readonly layerId?:string;
  readonly subjectDisplayId?:string;
  readonly subjectRenderId?:string;
  readonly nextRenderId?:string;
  readonly upRenderId?:string;
  readonly targetDisplayIds:readonly string[];
  readonly targetRenderIds:ReadonlySet<string>;
  readonly mappingRenderIds:ReadonlySet<string>;
  readonly localRenderIds:ReadonlySet<string>;
  readonly inwardRenderIds:ReadonlySet<string>;
  readonly revealLayerIds:ReadonlySet<string>;
  readonly displaysByLayer?:ReadonlyMap<string,ReadonlySet<string>>;
  readonly relationDisplayIds?:ReadonlySet<string>;
}

/**
 * A reading neighbourhood is one hop from an actual display, never the transitive
 * closure of a layer. Local relations stay whole (including multi-role hubs).
 * Opening a named layer preserves its other members, even disconnected ones.
 * Only authored routes can cross a layer. Full view projects every display, including
 * partial relations. All spatial views reveal the same complete set of displays.
 * Only the canvas adapter decides whether to expand the reading planes.
 */
export function planPreviewReading(input:{
  readonly config:AuthoredDisplayConfig;
  readonly viewId:string;
  readonly selectedDisplayId?:string|undefined;
  readonly enteredLayerId?:string|undefined;
  /** A visit in another view may restore its camera but has no marker here. */
  readonly returnDisplayId?:string|undefined;
  readonly routes?:readonly AuthoredReadingRoute[];
  readonly scope?:ReadingScope;
}):PreviewReadingPlan{
  const {config,viewId,scope='focus'}=input;
  const byId=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  const selected=input.selectedDisplayId?byId.get(input.selectedDisplayId):undefined;
  const layerId=selected?.layerId??input.enteredLayerId??(config.layers.find(layer=>layer.visible)??config.layers[0])?.id;
  const layers=new Map(config.layers.map(layer=>[layer.id,new Set<string>()]));
  const targets=selected&&scope!=='layer'?(input.routes??[]).filter(route=>route.mappingIds.length&&route.node.layerId!==layerId&&
    layers.has(route.layer.id)&&byId.get(route.node.id)?.layerId===route.layer.id):[];
  const toRender=(target:AuthoredReadingRoute)=>nodeDisplayRenderId(viewId,target.node.id);
  const targetRenderIds=new Set(targets.map(toRender));
  const next=layeredReading(scope)&&layerId&&nextReadingRoute(config,layerId,targets);
  const up=layeredReading(scope)&&input.returnDisplayId&&byId.get(input.returnDisplayId);
  const identity={
    scope,...(layerId&&layers.has(layerId)?{layerId}:{}),
    ...(next&&{nextRenderId:toRender(next)}),...(up&&{upRenderId:nodeDisplayRenderId(viewId,up.id)}),
    ...(selected?{subjectDisplayId:selected.id,subjectRenderId:nodeDisplayRenderId(viewId,selected.id)}:{}),
    targetDisplayIds:targets.map(route=>route.node.id),targetRenderIds,mappingRenderIds:targetRenderIds,
    inwardRenderIds:new Set(targets.filter(route=>route.direction==='enter').map(toRender)),
  };


  const relationDisplayIds=new Set<string>();
  const local=layerId?layers.get(layerId):undefined;
  if(local){
    const neighbourhood=selected&&scope!=='layer';
    if(neighbourhood){
      local.add(selected.id);
      if(selected.mailuoParentDisplayId)local.add(selected.mailuoParentDisplayId);
      for(const node of config.nodeDisplays)if(node.mailuoParentDisplayId===selected.id)local.add(node.id);
    }else for(const node of config.nodeDisplays)if(node.layerId===layerId)local.add(node.id);
    for(const relation of config.relationDisplays){
      if(relation.layerId!==layerId||!relation.branches.length||
        neighbourhood&&!relation.branches.some(branch=>branch.nodeDisplayId===selected.id))continue;
      if(!relation.branches.every(branch=>byId.get(branch.nodeDisplayId)?.layerId===layerId))continue;
      relationDisplayIds.add(relation.id);
      for(const branch of relation.branches)local.add(branch.nodeDisplayId);
    }
    for(const target of targets)layers.get(target.layer.id)?.add(target.node.id);
  }
  const localRenderIds=new Set([...(local??[])].map(id=>nodeDisplayRenderId(viewId,id)));
  if(!scopedReading(scope))return {...identity,localRenderIds,revealLayerIds:new Set(layers.keys())};
  const revealLayerIds=new Set([...layers].filter(([id,ids])=>id===layerId||ids.size).map(([id])=>id));
  return {...identity,localRenderIds,revealLayerIds,displaysByLayer:layers,relationDisplayIds};
}

export function readingContextOf(plan:PreviewReadingPlan|undefined):ReadingContext|undefined{
  if(!plan?.layerId)return undefined;
  return {layerId:plan.layerId,subjectRenderId:plan.subjectRenderId,targetRenderIds:plan.targetRenderIds,
    ...(plan.nextRenderId&&{nextRenderId:plan.nextRenderId}),...(plan.upRenderId&&{upRenderId:plan.upRenderId}),
    mappingRenderIds:plan.mappingRenderIds,localRenderIds:plan.localRenderIds,inwardRenderIds:plan.inwardRenderIds,scope:plan.scope};
}

/** The inspector retains all authored destinations. The up step is history.
 * Only the exposed route is a live part of the overhead canvas. An explicit
 * preview can replace it temporarily without changing travel order. */
export function canvasReading(context:ReadingContext|undefined,preview?:string|null,held?:PreviewReadingPlan):ReadingContext|undefined{
  if(context?.scope!=='overhead')return context;
  const exposed=preview&&context.targetRenderIds.has(preview)?preview:context.nextRenderId;
  const targets=new Set(!held&&exposed?[exposed]:[]);
  // The selected landing stays sharp. Its outgoing links belong to the
  // next plane. The wheel may finish this step without drawing a self-link.
  const landing=held?.nextRenderId===context.subjectRenderId?context.subjectRenderId:undefined;
  return {...context,layerId:held?.layerId??context.layerId,nextRenderId:held?landing:context.nextRenderId,
    targetRenderIds:targets,mappingRenderIds:targets,
    previousRenderId:undefined,trailRenderIds:undefined,relatedRenderIds:undefined};
}
