import type {AuthoredDisplayConfig,AuthoredGraphProjection,AuthoredViewNodeDisplay} from '../../../packages/core-model/src/index.js';
import type {CanvasSelectionItem} from '../../../packages/view-engine/src/index.js';

// Only appearances sharing a record ID share edits. Count authored displays
// in all views, including folded branches and currently hidden layers.
export function recordAppearances(views:readonly (Pick<AuthoredDisplayConfig,'nodeDisplays'>|undefined)[]):ReadonlyMap<string,number>{
  const counts=new Map<string,number>();
  for(const view of views)for(const node of view?.nodeDisplays??[]){
    counts.set(node.entityId,(counts.get(node.entityId)??0)+1);
  }
  return counts;
}

export function selectedLayers(config:Pick<AuthoredDisplayConfig,'nodeDisplays'>|undefined,selection:readonly CanvasSelectionItem[]){
  const counts=new Map<string,number>();
  if(!config||!selection.length)return counts;
  const ids=new Set(selection.map(item=>item.nodeDisplayId));
  for(const node of config.nodeDisplays){
    if(!ids.delete(node.id))continue;
    counts.set(node.layerId,(counts.get(node.layerId)??0)+1);
    if(!ids.size)break;
  }
  return counts;
}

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

// Build a short-lived index of only the requested appearances. A selection from
// search can lack a display ID. A record ID alone must resolve uniquely across
// the authored view, including any currently hidden layers.
export function resolveEditSelection(config:Pick<AuthoredDisplayConfig,'nodeDisplays'>,
  projection:Readonly<AuthoredGraphProjection['nodes']>|undefined,selection:readonly CanvasSelectionItem[]){
  const requested=new Set<string>(),byRender=new Map<string,string>();
  const byRecord=new Map<string,AuthoredViewNodeDisplay|null|undefined>();
  const byDisplay=new Map<string,AuthoredViewNodeDisplay>();
  const unresolved=new Set<string>();
  for(const item of selection){
    if(item.nodeDisplayId)requested.add(item.nodeDisplayId);
    else if(item.renderId)unresolved.add(item.renderId);
    else byRecord.set(item.recordId,undefined);
  }
  if(unresolved.size)for(const node of projection??[]){
    if(node.kind!=='record'||!unresolved.has(node.renderId))continue;
    byRender.set(node.renderId,node.nodeDisplayId);requested.add(node.nodeDisplayId);
  }
  for(const display of config.nodeDisplays){
    if(requested.has(display.id))byDisplay.set(display.id,display);
    if(byRecord.has(display.entityId))byRecord.set(display.entityId,byRecord.get(display.entityId)===undefined?display:null);
    if(!byRecord.size&&byDisplay.size===requested.size)break;
  }
  const seen=new Set<string>();
  return selection.map(item=>{
    const id=item.nodeDisplayId??(item.renderId?byRender.get(item.renderId):undefined);
    const display=id?byDisplay.get(id):!item.renderId?byRecord.get(item.recordId):undefined;
    if(display===null)throw Error('这个对象有多处显示，请先在画布中选择具体的一处。');
    if(!display||display.entityId!==item.recordId)throw Error('选中的显示已变化，请重新选择。');
    if(seen.has(display.id))throw Error('选择中存在重复显示，请重新选择。');
    seen.add(display.id);
    return display;
  });
}

type DisplayTarget={layerId:string;nodeDisplayId:string};

/** A history change may remove one concrete display while other selections remain live.
 * Validate against the authored registry, not its temporarily visible projection. */
export function liveDisplaySelection(config:Pick<AuthoredDisplayConfig,'nodeDisplays'>|undefined,selection:readonly CanvasSelectionItem[]){
  if(selection.length<=1)return selection.filter(item=>!item.nodeDisplayId||
    config?.nodeDisplays.some(node=>node.id===item.nodeDisplayId&&node.entityId===item.recordId));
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
