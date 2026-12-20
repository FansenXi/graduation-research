import type {AuthoredDisplayConfig,AuthoredGraphProjection} from '../../../packages/core-model/src/index.js';
import type {CanvasSelectionItem} from '../../../packages/view-engine/src/index.js';

/** Use the actual layer projection, including off-screen nodes. Hidden layers,
 * collapsed topics and synthetic connectors do not become part of a bulk edit. */
export function projectedLayerSelection(nodes:Readonly<AuthoredGraphProjection['nodes']>|undefined,layerId?:string){
  const selection:CanvasSelectionItem[]=[];
  if(layerId)for(const node of nodes??[]){
    if(node.layerId===layerId&&node.kind==='record')
      selection.push({recordId:node.entityId,nodeDisplayId:node.nodeDisplayId,renderId:node.renderId});
  }
  return selection;
}

type DisplayTarget={layerId:string;nodeDisplayId:string};

/** A history change may remove one concrete display while other selections remain live.
 * Validate against the authored registry, not its temporarily visible projection. */
export function liveDisplaySelection(config:Pick<AuthoredDisplayConfig,'nodeDisplays'>|undefined,selection:readonly CanvasSelectionItem[]){
  const owners=new Map(config?.nodeDisplays.map(node=>[node.id,node.entityId]));
  return selection.filter(item=>!item.nodeDisplayId||owners.get(item.nodeDisplayId)===item.recordId);
}

/** A layer opened for editing is complete. Incidental selection only brings the specific
 * displays into the session. A selected topic retains its own tree, even if
 * it was reached by search. Links and navigation do not define hierarchy. */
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
  // Build the component only for a single topic on a partially shown layer.
  // Keep this separate from selection: fold visibility still uses just the
  // selected path, never all these neighbours as forced search hits.
  const subject=selection.length===1&&selection[0]?.nodeDisplayId;
  if(config&&subject&&editNodeDisplayIdsByLayer.size){
    const active=config.nodeDisplays.find(n=>n.id===subject&&n.entityId===selection[0]?.recordId);
    const scope=active&&editNodeDisplayIdsByLayer.get(active.layerId);
    if(active&&scope){
      const parents=new Map<string,string>(),children=new Map<string,string[]>();
      for(const node of config.nodeDisplays){
        if(node.layerId!==active.layerId||!node.mailuoParentDisplayId)continue;
        const parent=node.mailuoParentDisplayId;
        parents.set(node.id,parent);
        const group=children.get(parent);
        if(group)group.push(node.id);else children.set(parent,[node.id]);
      }
      const tree=new Set([subject]);
      for(const id of tree){
        const parent=parents.get(id);
        if(parent)tree.add(parent);
        for(const child of children.get(id)??[])tree.add(child);
        scope.add(id);
      }
    }
  }
  return {selectedHiddenLayers,editNodeDisplayIdsByLayer};
}
