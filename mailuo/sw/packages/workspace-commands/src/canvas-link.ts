import type {WorkspaceEditor,EditOperation} from '../../command-engine/src/index.js';
import type {RelationEntity,RelationTypeDefinition,ViewDefinition} from '../../core-model/src/index.js';
import {inspectAuthoredDisplay} from '../../view-engine/src/index.js';
import {defaultRelationOperations} from './default-authoring.js';
import type {LayerCreationInput} from './layer-authoring.js';
import {relationCandidatesFor} from './relation-candidates.js';
import {sameValue} from './value-equality.js';

export type CanvasLinkIntent={viewId:string;sourceDisplayId:string;targetDisplayId:string;selection:{kind:'type';id:string}|{kind:'new'}};

/** A single random request identity also identifies the created objects on replay. */
export function canvasLinkRequestIds(requestId:string){
  if(typeof requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId))
    throw Error('请求身份无效');
  return {typeId:`relation.default.${requestId}`,relationId:`user-relation:${requestId}`,displayId:`relation-display:${requestId}`,
    sourceBranchId:`branch:${requestId}`,targetBranchId:`branch:${requestId}.1`};
}

/** Only an uninterrupted, unambiguous default may skip the preview. */
export function planDirectCanvasLink(editor:Pick<WorkspaceEditor,'snapshot'|'schema'>,view:ViewDefinition,intent:CanvasLinkIntent,
  preferences:unknown,requestId:string):LayerCreationInput|undefined{
  if(view.id!==intent.viewId)return;
  const pref=preferences&&typeof preferences==='object'&&!Array.isArray(preferences)?preferences as Record<string,unknown>:undefined;
  if(preferences!==undefined&&(!pref||pref.format!=='mailuo-editor-preferences'||pref.version!==1||
    pref.defaultCanvasRelationTypeId!==undefined&&(typeof pref.defaultCanvasRelationTypeId!=='string'||!pref.defaultCanvasRelationTypeId.trim())))return;
  const saved=typeof pref?.defaultCanvasRelationTypeId==='string'?pref.defaultCanvasRelationTypeId:undefined;
  const selection=saved?{kind:'type',id:saved}:editor.schema.toJSON().relationTypes.length===0?{kind:'new'}:null;
  if(!selection||!sameValue(selection,intent.selection))return;
  const inspection=inspectAuthoredDisplay(view);if(inspection.status!=='authored')return;
  const source=inspection.config.nodeDisplays.find(node=>node.id===intent.sourceDisplayId);
  const target=inspection.config.nodeDisplays.find(node=>node.id===intent.targetDisplayId);
  if(!source||!target||source.id===target.id||source.entityId===target.entityId)return;
  if(relationCandidatesFor([...editor.snapshot.relations.values()],[source.entityId,target.entityId],true).length)return;
  const ids=canvasLinkRequestIds(requestId),existing=saved?editor.schema.getRelationType(saved):undefined;
  if(saved&&(!existing||!canCompleteCanvasLink(editor,existing,source.entityId,target.entityId,ids.relationId)))return;
  return planCanvasLink(editor,view,{...ids,sourceDisplayId:source.id,targetDisplayId:target.id,typeId:saved??ids.typeId});
}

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
