import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';

export type AuthoringLayerFocusPlan={kind:'cached-camera'}|{kind:'node';nodeDisplayId:string}|
  {kind:'origin';reason:'no-linked-display'|'ambiguous-linked-displays'};

/** A cached pose belongs to its layer; otherwise use an explicit link or shared object. */
export function planAuthoringLayerFocus(config:AuthoredDisplayConfig,targetLayerId:string,
  selectedNodeDisplayId:string|undefined,hasCachedCamera:boolean):AuthoringLayerFocusPlan {
  if(!config.layers.some(layer=>layer.id===targetLayerId))throw Error(`unknown layer ${targetLayerId}`);
  if(hasCachedCamera)return {kind:'cached-camera'};
  const source=config.nodeDisplays.find(node=>node.id===selectedNodeDisplayId);
  if(!source)return {kind:'origin',reason:'no-linked-display'};
  const candidates=new Set<string>();
  for(const transition of config.transitions??[]){
    const other=transition.upperNodeDisplayId===source.id?transition.lowerNodeDisplayId:
      transition.lowerNodeDisplayId===source.id?transition.upperNodeDisplayId:undefined;
    if(other&&config.nodeDisplays.some(node=>node.id===other&&node.layerId===targetLayerId))candidates.add(other);
  }
  if(!candidates.size){
    for(const node of config.nodeDisplays)
      if(node.layerId===targetLayerId&&node.entityId===source.entityId)candidates.add(node.id);
  }
  if(candidates.size===1)return {kind:'node',nodeDisplayId:[...candidates][0]!};
  return {kind:'origin',reason:candidates.size?'ambiguous-linked-displays':'no-linked-display'};
}
