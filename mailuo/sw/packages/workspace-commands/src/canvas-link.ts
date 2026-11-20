import type {WorkspaceEditor,EditOperation} from '../../command-engine/src/index.js';
import type {RelationTypeDefinition,ViewDefinition} from '../../core-model/src/index.js';
import {inspectAuthoredDisplay} from '../../view-engine/src/index.js';
import {defaultRelationOperations} from './default-authoring.js';
import type {LayerCreationInput} from './layer-authoring.js';

export interface CanvasLinkInput {
  sourceDisplayId:string;targetDisplayId:string;relationId:string;typeId:string;
  displayId:string;sourceBranchId:string;targetBranchId:string;
}
/** Only explicitly compatible default types can be reused for a graphical two-endpoint link. */
export function isDefaultLinkType(type:RelationTypeDefinition|undefined):boolean{
  if(!type||type.label!=='待分类关系'||Object.keys(type.roles).sort().join(',')!=='source,target'||
    (type.fields??[]).some(field=>field.required))return false;
  return ['source','target'].every(role=>type.roles[role]?.min===1&&type.roles[role]?.max===1);
}

/** Resolve the two concrete appearances before preparing the graph and layer transaction. */
export function planCanvasLink(editor:WorkspaceEditor,view:ViewDefinition,input:CanvasLinkInput):LayerCreationInput{
  for(const [name,value] of Object.entries(input))if(typeof value!=='string'||!value.trim())throw Error(`${name} must be a nonempty ID`);
  const inspection=inspectAuthoredDisplay(view);
  if(inspection.status!=='authored')throw Error('a supported layer configuration is required');
  const config=inspection.config;
  const source=config.nodeDisplays.find(node=>node.id===input.sourceDisplayId);
  const target=config.nodeDisplays.find(node=>node.id===input.targetDisplayId);
  if(!source||!target)throw Error('the selected node display is missing');
  if(source.id===target.id)throw Error('choose two distinct node displays');
  if(source.layerId!==target.layerId)throw Error('choose node displays in the same layer');
  if(!config.layers.some(layer=>layer.id===source.layerId&&layer.visible))throw Error('the target layer is not visible');
  if(input.sourceBranchId===input.targetBranchId)throw Error('branch IDs must be distinct');
  if(editor.snapshot.relations.has(input.relationId))throw Error('relation ID already exists');
  const existing=editor.schema.getRelationType(input.typeId);
  let graphOperations:EditOperation[];
  if(existing){
    if(!isDefaultLinkType(existing))throw Error('the existing type is not a compatible default relation');
    graphOperations=[{type:'relation.upsert',value:{id:input.relationId,typeId:existing.id,schemaVersion:existing.version,
      roles:{source:[source.entityId],target:[target.entityId]},fields:{}}}];
  }else graphOperations=defaultRelationOperations(editor,{relationId:input.relationId,typeId:input.typeId,
    sourceId:source.entityId,targetId:target.entityId});
  return {graphOperations,display:{kind:'relation',id:input.displayId,relationId:input.relationId,layerId:source.layerId,branches:[
    {id:input.sourceBranchId,role:'source',participantId:source.entityId,nodeDisplayId:source.id},
    {id:input.targetBranchId,role:'target',participantId:target.entityId,nodeDisplayId:target.id},
  ]}};
}
