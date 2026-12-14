import type {RecordEntity,TypeDefinition} from '../../core-model/src/index.js';
import type {WorkspaceEditor,EditOperation} from '../../command-engine/src/index.js';

export interface DefaultNodeInput {recordId:string;typeId:string;name:string;}
export interface DefaultRelationInput {relationId:string;typeId:string;sourceId:string;targetId:string;}

function requireId(value:unknown,label:string):asserts value is string {
  if(typeof value!=='string'||!value.trim())throw Error(`${label} must be a non-empty string`);
}

/** Only the untouched default schema can safely be reused without asking for additional fields. */
function isReusableDefault(type:TypeDefinition):boolean{
  const field=type.fields[0];
  return type.id.startsWith('record.default.')&&type.label==='默认空类型'&&type.fields.length===1&&
    field?.id==='name'&&field.dataType==='string'&&!field.required&&!field.validation;
}

function emptyRecordType(id:string):TypeDefinition{
  return {id,version:1,label:'默认空类型',fields:[{id:'name',label:'名称',dataType:'string'}]};
}

/** Quick creation from the canvas and from a topic must choose the same
 * schema. Never allocate a new type when an existing default is usable. */
export function planQuickRecord(types:readonly TypeDefinition[],recordId:string,name:string,createType:()=>string):
  {record:RecordEntity;definition?:TypeDefinition}{
  const existing=types.find(isReusableDefault);
  const type=existing??emptyRecordType(createType());
  if(!existing&&types.some(item=>item.id===type.id))throw Error('record type ID already exists');
  return {record:{id:recordId,typeId:type.id,schemaVersion:type.version,fields:{name:name.trim()||'未命名节点'}},
    ...(existing?{}:{definition:type})};
}

/** Prepare a new default record type and its first record as one graph transaction. */
export function defaultNodeOperations(editor:Pick<WorkspaceEditor,'snapshot'|'schema'>,input:DefaultNodeInput):EditOperation[] {
  requireId(input.recordId,'record ID');requireId(input.typeId,'record type ID');
  if(typeof input.name!=='string')throw Error('node name must be a string');
  if(editor.snapshot.records.has(input.recordId))throw Error('record ID already exists');
  if(editor.schema.getRecordType(input.typeId))throw Error('record type ID already exists');
  return [
    {type:'schema.publish',value:emptyRecordType(input.typeId)},
    {type:'record.upsert',value:{id:input.recordId,typeId:input.typeId,schemaVersion:1,fields:{name:input.name.trim()||'未命名节点'}}},
  ];
}

/** Prepare a new unspecified relation type and relation; graph validation checks both endpoints. */
export function defaultRelationOperations(editor:Pick<WorkspaceEditor,'snapshot'|'schema'>,input:DefaultRelationInput):EditOperation[] {
  requireId(input.relationId,'relation ID');requireId(input.typeId,'relation type ID');
  requireId(input.sourceId,'source ID');requireId(input.targetId,'target ID');
  if(editor.snapshot.relations.has(input.relationId))throw Error('relation ID already exists');
  if(editor.schema.getRelationType(input.typeId))throw Error('relation type ID already exists');
  return [
    {type:'schema.relation.publish',value:{id:input.typeId,version:1,label:'待分类关系',
      roles:{source:{min:1,max:1,label:'起点'},target:{min:1,max:1,label:'终点'}},fields:[]}},
    {type:'relation.upsert',value:{id:input.relationId,typeId:input.typeId,schemaVersion:1,
      roles:{source:[input.sourceId],target:[input.targetId]},fields:{}}},
  ];
}
