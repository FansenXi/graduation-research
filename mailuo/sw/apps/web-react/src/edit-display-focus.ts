import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';
import type {CanvasSelectionItem} from '../../../packages/view-engine/src/index.js';

type DisplayTarget={layerId:string;nodeDisplayId:string};

/** A history change may remove one concrete display while other selections remain live.
 * Validate against the authored registry, not its temporarily visible projection. */
export function liveDisplaySelection(config:Pick<AuthoredDisplayConfig,'nodeDisplays'>|undefined,selection:readonly CanvasSelectionItem[]){
  const owners=new Map(config?.nodeDisplays.map(node=>[node.id,node.entityId]));
  return selection.filter(item=>!item.nodeDisplayId||owners.get(item.nodeDisplayId)===item.recordId);
}

/** A layer opened for editing is complete. Incidental selection only brings the specific
 * displays into the session, including a route landing or a pending link endpoint. */
export function planEditDisplayFocus(
  config:Pick<AuthoredDisplayConfig,'layers'|'nodeDisplays'>|undefined,
  selection:readonly CanvasSelectionItem[],
  wholeLayerId?:string,
  landing?:DisplayTarget,
  link?:DisplayTarget,
){
  const editNodeDisplayIdsByLayer=new Map<string,Set<string>>();
  const selectedHiddenLayers=new Set<string>();
  if(config&&(selection.length||landing||link)){
    const hidden=new Set(config.layers.filter(layer=>!layer.visible).map(layer=>layer.id));
    const chosen=new Map(selection.map(item=>[item.nodeDisplayId,item.recordId]));
    for(const node of config.nodeDisplays){
      if(!hidden.has(node.layerId))continue;
      if(chosen.get(node.id)!==node.entityId&&
        !(landing?.layerId===node.layerId&&landing.nodeDisplayId===node.id)&&
        !(link?.layerId===node.layerId&&link.nodeDisplayId===node.id))continue;
      selectedHiddenLayers.add(node.layerId);
      if(node.layerId===wholeLayerId)continue;
      const ids=editNodeDisplayIdsByLayer.get(node.layerId)??new Set<string>();
      ids.add(node.id);
      editNodeDisplayIdsByLayer.set(node.layerId,ids);
    }
  }
  return {selectedHiddenLayers,editNodeDisplayIdsByLayer};
}
