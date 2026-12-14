import type {WorkspaceEditor,EditOperation} from '../../command-engine/src/index.js';
import type {RelationEntity,RelationTypeDefinition,ViewDefinition} from '../../core-model/src/index.js';
import {inspectAuthoredDisplay} from '../../view-engine/src/index.js';
import {defaultRelationOperations} from './default-authoring.js';
import type {LayerCreationInput} from './layer-authoring.js';

export interface CanvasLinkInput {
  sourceDisplayId:string;targetDisplayId:string;relationId:string;typeId:string;
  displayId:string;sourceBranchId:string;targetBranchId:string;
}
/** The named endpoint roles are explicit; the actual schema validates the proposed relation. */
export function canCompleteCanvasLink(editor:Pick<WorkspaceEditor,'snapshot'|'schema'>,type:RelationTypeDefinition|undefined,sourceId:string,targetId:string,relationId:string):boolean{
  if(!type||!Object.hasOwn(type.roles,'source')||!Object.hasOwn(type.roles,'target'))return false;
  const relation:RelationEntity={id:relationId,typeId:type.id,schemaVersion:type.version,roles:{source:[sourceId],target:[targetId]},fields:{}};
  return editor.schema.validateRelation(relation,editor.snapshot.records).ok;
}

/** Resolve the two concrete appearances before preparing the graph and layer transaction. */
export function planCanvasLink(editor:Pick<WorkspaceEditor,'snapshot'|'schema'>,view:ViewDefinition,input:CanvasLinkInput):LayerCreationInput{
  for(const [name,value] of Object.entries(input))if(typeof value!=='string'||!value.trim())throw Error(`${name} must be a nonempty ID`);
  const inspection=inspectAuthoredDisplay(view);
  if(inspection.status!=='authored')throw Error('a supported layer configuration is required');
  const config=inspection.config;
  const source=config.nodeDisplays.find(node=>node.id===input.sourceDisplayId);
  const target=config.nodeDisplays.find(node=>node.id===input.targetDisplayId);
  if(!source||!target)throw Error('the selected node display is missing');
  if(source.id===target.id||source.entityId===target.entityId)throw Error('choose displays of two distinct records');
  if(!config.layers.some(layer=>layer.id===source.layerId)||!config.layers.some(layer=>layer.id===target.layerId))
    throw Error('a selected node layer is missing');
  if(source.layerId!==target.layerId)
    throw Error('canvas links create ordinary relations and must connect displays in the same layer; use a layer transition for cross-layer navigation');
  if(input.sourceBranchId===input.targetBranchId)throw Error('branch IDs must be distinct');
  if(editor.snapshot.relations.has(input.relationId))throw Error('relation ID already exists');
  const existing=editor.schema.getRelationType(input.typeId);
  let graphOperations:EditOperation[];
  if(existing){
    if(!canCompleteCanvasLink(editor,existing,source.entityId,target.entityId,input.relationId))throw Error('the selected type is not compatible with a two-endpoint link');
    graphOperations=[{type:'relation.upsert',value:{id:input.relationId,typeId:existing.id,schemaVersion:existing.version,
      roles:{source:[source.entityId],target:[target.entityId]},fields:{}}}];
  }else graphOperations=defaultRelationOperations(editor,{relationId:input.relationId,typeId:input.typeId,
    sourceId:source.entityId,targetId:target.entityId});
  return {graphOperations,display:{kind:'relation',id:input.displayId,relationId:input.relationId,layerId:source.layerId,branches:[
    {id:input.sourceBranchId,role:'source',participantId:source.entityId,nodeDisplayId:source.id},
    {id:input.targetBranchId,role:'target',participantId:target.entityId,nodeDisplayId:target.id},
  ]}};
}
