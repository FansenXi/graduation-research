import type {NodeDisplayMoveConflict} from '../../../packages/view-engine/src/index.js';

type RelationConflict=Extract<NodeDisplayMoveConflict,{relationId:string}>;

// A layer policy and the ownership of a particular line are separate checks.
// A node-only move never changes the layer that owns a relation display.
export function relationMoveConflict(conflict:RelationConflict,name:string,layers:readonly {id:string;name:string}[]){
  if(conflict.kind==='relation-type-not-permitted')return `目标图层不允许「${name}」这类跨层关系。`;
  const owner=layers.find(layer=>layer.id===conflict.beforeLayerIds[0]);
  const where=owner?`「${owner.name}」层`:'原图层';
  if(conflict.afterLayerIds.length>1)return `「${name}」的其他端点和连线仍在${where}，无法单独移走部分端点。`;
  return `「${name}」的连线属于${where}，不能随节点移动。要在另一层显示这组节点和连线，请用“复制到图层”。`;
}
