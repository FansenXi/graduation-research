import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay} from '../../../packages/core-model/src/index.js';
import {authoredLayerDestinations} from '../../../packages/view-engine/src/authored-display.js';
import type {ReadingContext} from './spatial/contracts';

export type {ReadingContext};

/** Reused whenever the preview must not temporarily reveal any extra layer. */
export const EMPTY_READING_LAYERS:ReadonlySet<string>=new Set();

/** Render id of one concrete node display in one view, matching the spatial scene. */
export function nodeDisplayRenderId(viewId:string,displayId:string):string{
  return JSON.stringify(['node-display',viewId,displayId]);
}

export interface PreviewReadingPlan {
  readonly layerId?:string;
  readonly subjectDisplayId?:string;
  readonly subjectRenderId?:string;
  /** Concrete displays this subject directly corresponds to, in authored transition order. */
  readonly targetDisplayIds:readonly string[];
  readonly targetRenderIds:ReadonlySet<string>;
  /** Layers the preview temporarily keeps complete in addition to the author's visible layers. */
  readonly revealLayerIds:ReadonlySet<string>;
}

interface DirectTarget {readonly display:AuthoredViewNodeDisplay;readonly layerId:string;}

/**
 * Concrete displays the subject directly corresponds to in either direction. Upper/lower is
 * decided by `authoredLayerDestinations`; two displays of the same record stay distinct.
 */
function directTargets(config:AuthoredDisplayConfig,displayId:string):DirectTarget[]{
  const seen=new Set<string>([displayId]),targets:DirectTarget[]=[];
  for(const direction of ['enter','exit'] as const){
    for(const destination of authoredLayerDestinations(config,displayId,direction)){
      if(seen.has(destination.node.id))continue;
      seen.add(destination.node.id);
      targets.push({display:destination.node,layerId:destination.layer.id});
    }
  }
  return targets;
}

/** Author-saved layer order decides every layer choice here; transition order never does. */
function revealAround(config:AuthoredDisplayConfig,layerId:string,extra:ReadonlySet<string>):Set<string>{
  const index=config.layers.findIndex(layer=>layer.id===layerId);
  const wanted=new Set<string>(extra);
  wanted.add(layerId);
  if(index>=0){
    const previous=config.layers[index-1],next=config.layers[index+1];
    if(previous)wanted.add(previous.id);
    if(next)wanted.add(next.id);
  }
  return new Set(config.layers.filter(layer=>wanted.has(layer.id)).map(layer=>layer.id));
}

/**
 * Preview reading context. The selected concrete display drives the reading layer; before any
 * layer is entered the author's first visible layer is the fallback. That layer and its
 * author-order neighbours always stay complete, every layer holding a direct correspondence of
 * the selected display stays complete too, and edges only ever come from the actually selected
 * display.
 */
export function planPreviewReading(input:{
  readonly config:AuthoredDisplayConfig;
  readonly viewId:string;
  /** Currently selected concrete display in this view, if the selection is one. */
  readonly selectedDisplayId?:string|undefined;
  /** Layer really entered through a correspondence route; undefined for the opening. */
  readonly enteredLayerId?:string|undefined;
}):PreviewReadingPlan{
  const {config,viewId}=input;
  const selected=input.selectedDisplayId?config.nodeDisplays.find(node=>node.id===input.selectedDisplayId):undefined;
  const fallbackLayer=input.enteredLayerId?undefined:(config.layers.find(layer=>layer.visible)??config.layers[0]);
  const layerId=selected?.layerId??input.enteredLayerId??fallbackLayer?.id;
  if(!layerId||!config.layers.some(layer=>layer.id===layerId))
    return {targetDisplayIds:[],targetRenderIds:new Set(),revealLayerIds:EMPTY_READING_LAYERS};
  if(!selected)
    // No concrete selection: the current layer and its author-order neighbours stay complete as a
    // faded background and no edge is drawn until a concrete display is actually selected.
    return {layerId,targetDisplayIds:[],targetRenderIds:new Set(),
      revealLayerIds:revealAround(config,layerId,EMPTY_READING_LAYERS)};
  const targets=directTargets(config,selected.id);
  return {
    layerId,
    subjectDisplayId:selected.id,
    subjectRenderId:nodeDisplayRenderId(viewId,selected.id),
    targetDisplayIds:targets.map(target=>target.display.id),
    targetRenderIds:new Set(targets.map(target=>nodeDisplayRenderId(viewId,target.display.id))),
    revealLayerIds:revealAround(config,layerId,new Set(targets.map(target=>target.layerId))),
  };
}

/** The prop shape consumed by the preview overlay; undefined outside the reading preview. */
export function readingContextOf(plan:PreviewReadingPlan|undefined):ReadingContext|undefined{
  const layerId=plan?.layerId;
  if(!layerId)return undefined;
  return {layerId,subjectRenderId:plan?.subjectRenderId,targetRenderIds:plan?.targetRenderIds??EMPTY_READING_LAYERS};
}
