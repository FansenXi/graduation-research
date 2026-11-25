import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,inspectAuthoredDisplay,type AuthoredDisplayGraph} from './authored-display.js';
import {previewNodeDisplayMove} from './node-display-move.js';
import type {NodeDisplayBatchMoveOp,NodeDisplayMoveConflict,NodeDisplayMovePolicy,NodeDisplayMovePreview,NodeDisplayMoveTransitionEffect} from './node-display-move-contract.js';

/** Plan the complete arrangement without publishing intermediate layer states. */
export function previewNodeDisplayBatchMove(view:ViewDefinition,graph:AuthoredDisplayGraph,op:NodeDisplayBatchMoveOp,policy?:NodeDisplayMovePolicy){
  if(op?.type!=='node-displays.move'||!Array.isArray(op.items)||!op.items.length)throw Error('display moves require a nonempty batch');
  const inspected=inspectAuthoredDisplay(view);if(inspected.status!=='authored')throw Error('the view has no editable authored layers');
  const original=inspected.config,items=new Map<string,NodeDisplayBatchMoveOp['items'][number]>();
  for(const item of op.items){
    if(!item||item.type!=='node-display.move'||typeof item.id!=='string'||!item.id.trim()||items.has(item.id))throw Error('invalid or duplicate display move');
    if(!original.nodeDisplays.some(node=>node.id===item.id))throw Error(`unknown node display ${item.id}`);
    if(!original.layers.some(layer=>layer.id===item.targetLayerId))throw Error(`unknown target layer ${item.targetLayerId}`);
    if(!Number.isFinite(item.x)||!Number.isFinite(item.y))throw Error('target position must have finite x and y');
    if(item.duplicate!==undefined&&item.duplicate!=='keep-both')throw Error('unsupported duplicate resolution');
    if(item.removeTransitions!==undefined&&(!Array.isArray(item.removeTransitions)||item.removeTransitions.some(id=>typeof id!=='string'||!id.trim())||new Set(item.removeTransitions).size!==item.removeTransitions.length))throw Error('removeTransitions must contain unique transition IDs');
    items.set(item.id,structuredClone(item));
  }
  const finalNodes=original.nodeDisplays.map((node):AuthoredViewNodeDisplay=>{const item=items.get(node.id);return item?{...node,layerId:item.targetLayerId,position:{...node.position,x:item.x,y:item.y},fixed:true}:node;});
  const oldNodes=new Map(original.nodeDisplays.map(node=>[node.id,node])),newNodes=new Map(finalNodes.map(node=>[node.id,node]));
  const affectedTransitions=new Map<string,NodeDisplayMoveTransitionEffect>();
  for(const route of original.transitions??[]){
    const ids=[route.upperNodeDisplayId,route.lowerNodeDisplayId];if(!ids.some(id=>items.has(id)))continue;
    const before=ids.map(id=>oldNodes.get(id)?.layerId),after=ids.map(id=>newNodes.get(id)?.layerId);
    if(before.some(id=>!id)||after.some(id=>!id))throw Error(`transition ${route.id} references a missing display`);
    affectedTransitions.set(route.id,{transitionId:route.id,beforeLayerIds:before as string[],afterLayerIds:after as string[],becomesSameLayer:before[0]!==before[1]&&after[0]===after[1]});
  }
  const removed=new Set<string>();
  for(const item of items.values())for(const id of item.removeTransitions??[]){
    const route=(original.transitions??[]).find(value=>value.id===id),effect=affectedTransitions.get(id);
    if(!route||!effect?.becomesSameLayer||![route.upperNodeDisplayId,route.lowerNodeDisplayId].includes(item.id))throw Error(`transition ${id} is not an affected same-layer transition`);
    removed.add(id);
  }
  const previews:NodeDisplayMovePreview[]=[];
  for(const item of items.values()){
    const node=oldNodes.get(item.id)!;
    const synthetic={...view,[AUTHORED_DISPLAY_KEY]:{...original,nodeDisplays:finalNodes.map(n=>n.id===item.id?node:n)}};
    const {removeTransitions:_,...check}=item;
    const preview=previewNodeDisplayMove(synthetic,graph,node.layerId===item.targetLayerId?{...check,duplicate:'keep-both'}:check,policy);
    const related=[...affectedTransitions.values()].filter(effect=>{const route=(original.transitions??[]).find(value=>value.id===effect.transitionId)!;return route.upperNodeDisplayId===item.id||route.lowerNodeDisplayId===item.id;});
    const conflicts:NodeDisplayMoveConflict[]=preview.conflicts.filter(conflict=>conflict.kind!=='transition-same-layer');
    for(const effect of related)if(effect.becomesSameLayer&&!removed.has(effect.transitionId))conflicts.push({kind:'transition-same-layer',transitionId:effect.transitionId,choices:['remove-transition','cancel']});
    const relations=preview.relations.map(effect=>{
      const display=original.relationDisplays.find(value=>value.id===effect.displayId)!;
      const layers=(nodes:typeof oldNodes)=>[...new Set(display.branches.map(branch=>{const value=nodes.get(branch.nodeDisplayId);if(!value)throw Error(`unknown node display ${branch.nodeDisplayId}`);return value.layerId;}))];
      return {...effect,beforeLayerIds:layers(oldNodes),afterLayerIds:layers(newNodes)};
    });
    previews.push({...preview,operation:structuredClone(item),sourceLayerId:node.layerId,sourceLayerLabel:original.layers.find(layer=>layer.id===node.layerId)!.name,
      ...(node.position?{beforePosition:structuredClone(node.position)}:{}),relations,transitions:related,conflicts,canCommit:conflicts.length===0});
  }
  const config:AuthoredDisplayConfig={...original,nodeDisplays:finalNodes,...(original.transitions?{transitions:original.transitions.filter(route=>!removed.has(route.id))}:{})};
  return {nodes:previews,transitions:[...affectedTransitions.values()],config,canCommit:previews.every(preview=>preview.canCommit)};
}

export function applyNodeDisplayBatchMove(view:ViewDefinition,graph:AuthoredDisplayGraph,op:NodeDisplayBatchMoveOp):AuthoredDisplayConfig{
  const plan=previewNodeDisplayBatchMove(view,graph,op);if(!plan.canCommit)throw Error(`node-displays.move has unresolved conflicts: ${JSON.stringify(plan.nodes.flatMap(node=>node.conflicts))}`);return plan.config;
}
