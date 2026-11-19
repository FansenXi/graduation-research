import {WorkspaceEditor, type EditOperation, type TransactionResult} from '../../command-engine/src/index.js';
import type {GraphSnapshot, RecordEntity, RelationEntity, SourceEntity, TypeDefinition, RelationTypeDefinition, ViewDefinition} from '../../core-model/src/index.js';
import {importWorkspaceJson} from '../../package-io/src/index.js';
import {ViewEditor,type ViewOp} from '../../view-engine/src/index.js';

/** Graph edits reuse the command engine and do not define a new package format. */
export type GraphOperation = Extract<EditOperation, {type:'record.upsert'|'relation.upsert'|'source.upsert'|'schema.publish'|'schema.relation.publish'|'schema.migrate'}>;
export type GraphKind = 'record'|'relation'|'source'|'record-type'|'relation-type';
export type GraphValue = RecordEntity|RelationEntity|SourceEntity|TypeDefinition|RelationTypeDefinition;
export type PresentValue = {present:false}|{present:true;value:GraphValue};
export interface GraphChange {kind:GraphKind;id:string;before:PresentValue;after:PresentValue;}
export interface ViewChange {kind:'view';id:string;before:{present:false}|{present:true;value:ViewDefinition};after:{present:true;value:ViewDefinition};}
export type WorkspaceChange = GraphChange|ViewChange;
export type ViewEditOperation = {type:'view.edit';viewId:string;operations:ViewOp[]};
export type WorkspaceOperation = GraphOperation|ViewEditOperation;
export interface PreparedWorkspace {workspace:Record<string,unknown>;changes:WorkspaceChange[];}

function object(value:unknown,where:string):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error(`${where} must be an object`);
  return value as Record<string,unknown>;
}
function nonempty(value:unknown,where:string):void{
  if(typeof value!=='string'||!value.trim())throw Error(`${where} must be a nonempty string`);
}
function integer(value:unknown,where:string,minimum:number):void{
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<minimum)throw Error(`${where} must be an integer >= ${minimum}`);
}
function fields(value:unknown,where:string,required:boolean):void{
  if(value===undefined&&!required)return;
  if(!Array.isArray(value))throw Error(`${where} must be an array`);
  value.forEach((entry,index)=>{
    const field=object(entry,`${where}[${index}]`);
    nonempty(field.id,`${where}[${index}].id`);
    nonempty(field.dataType,`${where}[${index}].dataType`);
  });
}
function schemaType(value:unknown,where:string,relation:boolean):void{
  const definition=object(value,where);
  nonempty(definition.id,`${where}.id`);
  integer(definition.version,`${where}.version`,1);
  fields(definition.fields,`${where}.fields`,!relation);
  if(relation){
    const roles=object(definition.roles,`${where}.roles`);
    for(const [id,raw] of Object.entries(roles)){
      const role=object(raw,`${where}.roles.${id}`);
      integer(role.min,`${where}.roles.${id}.min`,0);
      if(role.max!==undefined)integer(role.max,`${where}.roles.${id}.max`,0);
      if(role.allowedTypes!==undefined){
        if(!Array.isArray(role.allowedTypes))throw Error(`${where}.roles.${id}.allowedTypes must be an array`);
        role.allowedTypes.forEach((type,index)=>nonempty(type,`${where}.roles.${id}.allowedTypes[${index}]`));
      }
    }
  }
}

/** Check untrusted JSON before calling WorkspaceEditor; its TypeScript union is not a runtime parser. */
export function parseGraphOperations(raw:unknown):GraphOperation[]{
  if(!Array.isArray(raw)||raw.length===0)throw Error('operations must be a nonempty array');
  return raw.map((item,index)=>parseGraphOperation(item,`operations[${index}]`));
}
function parseGraphOperation(item:unknown,where:string):GraphOperation{
  const op=object(item,where);
  if(op.type!=='record.upsert'&&op.type!=='relation.upsert'&&op.type!=='source.upsert'&&
    op.type!=='schema.publish'&&op.type!=='schema.relation.publish'&&op.type!=='schema.migrate')
    throw Error(`${where}.type is not supported`);
  const keys=op.type==='record.upsert'||op.type==='relation.upsert'?['type','value','expectedRevision']:['type','value'];
  for(const key of Object.keys(op))if(!keys.includes(key))throw Error(`${where}.${key} is not supported`);
  const value=object(op.value,`${where}.value`);
  if(op.type==='schema.publish'||op.type==='schema.relation.publish'){
    schemaType(value,`${where}.value`,op.type==='schema.relation.publish');
    return structuredClone(op) as GraphOperation;
  }
  if(op.type==='schema.migrate'){
    for(const key of Object.keys(value))if(!['next','rename','drop','defaults'].includes(key))throw Error(`${where}.value.${key} is not supported`);
    schemaType(value.next,`${where}.value.next`,false);
    if(value.rename!==undefined){
      const rename=object(value.rename,`${where}.value.rename`);
      for(const [from,to] of Object.entries(rename)){
        nonempty(from,`${where}.value.rename key`);nonempty(to,`${where}.value.rename.${from}`);
      }
    }
    if(value.drop!==undefined){
      if(!Array.isArray(value.drop))throw Error(`${where}.value.drop must be an array`);
      value.drop.forEach((id,index)=>nonempty(id,`${where}.value.drop[${index}]`));
    }
    if(value.defaults!==undefined)object(value.defaults,`${where}.value.defaults`);
    return structuredClone(op) as GraphOperation;
  }
  nonempty(value.id,`${where}.value.id`);
  if(op.type!=='source.upsert'){
    nonempty(value.typeId,`${where}.value.typeId`);
    integer(value.schemaVersion,`${where}.value.schemaVersion`,1);
    object(value.fields,`${where}.value.fields`);
    if(op.expectedRevision!==undefined)integer(op.expectedRevision,`${where}.expectedRevision`,0);
  }
  if(op.type==='relation.upsert'){
    const roles=object(value.roles,`${where}.value.roles`);
    for(const [role,ids] of Object.entries(roles)){
      if(!Array.isArray(ids))throw Error(`${where}.value.roles.${role} must be an array`);
      ids.forEach((id,i)=>nonempty(id,`${where}.value.roles.${role}[${i}]`));
      if(new Set(ids).size!==ids.length)throw Error(`${where}.value.roles.${role} 含重复记录`);
    }
  }
  return structuredClone(op) as GraphOperation;
}

/** Call this on the live GUI editor to keep its existing history and validation behavior. */
export function executeGraphBatch(editor:WorkspaceEditor,raw:unknown):TransactionResult{
  return editor.transact(parseGraphOperations(raw));
}

function parseViewOperations(raw:unknown,where:string):ViewOp[]{
  if(!Array.isArray(raw)||!raw.length)throw Error(`${where} must be a nonempty array`);
  return raw.map((item,index)=>{
    const location=`${where}[${index}]`,op=object(item,location);
    if(op.type!=='position.set'&&op.type!=='position.remove'&&op.type!=='view.setting')
      throw Error(`${location}.type is not supported`);
    const keys=op.type==='position.set'?['type','id','x','y']:op.type==='position.remove'?['type','id']:['type','key','value'];
    for(const key of Object.keys(op))if(!keys.includes(key))throw Error(`${location}.${key} is not supported`);
    if(op.type==='view.setting'){
      nonempty(op.key,`${location}.key`);
      if(op.key==='id'||op.key==='positions'||op.key==='__proto__')throw Error(`${location}.key is reserved`);
      if(!Object.hasOwn(op,'value'))throw Error(`${location}.value is required`);
    }else{
      nonempty(op.id,`${location}.id`);
      if(op.id==='__proto__')throw Error(`${location}.id is reserved`);
      if(op.type==='position.set')for(const coordinate of ['x','y'])
        if(typeof op[coordinate]!=='number'||!Number.isFinite(op[coordinate]))throw Error(`${location}.${coordinate} must be finite`);
    }
    return structuredClone(op) as ViewOp;
  });
}

/** Edit a live GUI view with the same runtime checks used by workspace previews. */
export function executeViewBatch(editor:ViewEditor,rawOps:unknown):void{
  editor.transact(parseViewOperations(rawOps,'operations'));
}

function parseWorkspaceOperations(raw:unknown):WorkspaceOperation[]{
  if(!Array.isArray(raw)||!raw.length)throw Error('operations must be a nonempty array');
  return raw.map((item,index)=>{
    const where=`operations[${index}]`,op=object(item,where);
    if(op.type!=='view.edit')return parseGraphOperation(op,where);
    for(const key of Object.keys(op))if(!['type','viewId','operations'].includes(key))throw Error(`${where}.${key} is not supported`);
    nonempty(op.viewId,`${where}.viewId`);
    return {type:'view.edit',viewId:op.viewId as string,operations:parseViewOperations(op.operations,`${where}.operations`)};
  });
}

function same(left:unknown,right:unknown):boolean{
  if(left===right)return true;
  if(Array.isArray(left)||Array.isArray(right))
    return Array.isArray(left)&&Array.isArray(right)&&left.length===right.length&&left.every((v,i)=>same(v,right[i]));
  if(!left||!right||typeof left!=='object'||typeof right!=='object')return false;
  const a=left as Record<string,unknown>,b=right as Record<string,unknown>;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(key=>Object.hasOwn(b,key)&&same(a[key],b[key]));
}
function value(snapshot:GraphSnapshot,schema:ReturnType<WorkspaceEditor['schema']['toJSON']>,kind:GraphKind,id:string):PresentValue{
  const entry=kind==='record'?snapshot.records.get(id):kind==='relation'?snapshot.relations.get(id):kind==='source'?snapshot.sources.get(id):
    kind==='record-type'?schema.recordTypes.find(item=>item.id===id):schema.relationTypes.find(item=>item.id===id);
  return entry===undefined?{present:false}:{present:true,value:structuredClone(entry)};
}

/** Replace only changed type definitions, preserving unrelated schema data and array order. */
function updateTypes(original:unknown,definitions:(TypeDefinition|RelationTypeDefinition)[],changed:Set<string>):unknown[]{
  if(!Array.isArray(original))throw Error('workspace schema types must be an array');
  const lastIndex=new Map<string,number>();
  original.forEach((item,index)=>{if(item&&typeof item==='object'&&typeof item.id==='string')lastIndex.set(item.id,index);});
  const byId=new Map(definitions.map(item=>[item.id,item]));
  const result=original.map((item,index)=>{
    const id=item&&typeof item==='object'?item.id:undefined;
    return typeof id==='string'&&changed.has(id)&&lastIndex.get(id)===index?structuredClone(byId.get(id)!):item;
  });
  for(const definition of definitions)if(changed.has(definition.id)&&!lastIndex.has(definition.id))result.push(structuredClone(definition));
  return result;
}

/**
 * Prepare one isolated graph transaction and ordered view edits. Only changed resources
 * are replaced; omitted properties, nulls, non-target resources and array order remain as supplied.
 */
export function prepareWorkspaceBatch(base:unknown,raw:unknown):PreparedWorkspace{
  const input=object(base,'workspace');
  if(input.format!=='mailuo-workspace')throw Error('workspace must be a mailuo-workspace JSON object');
  const workspace=structuredClone(input);
  const {editor,views}=importWorkspaceJson(JSON.stringify(workspace),'local.workspace');
  const operations=parseWorkspaceOperations(raw);
  const graphOperations=operations.filter((op):op is GraphOperation=>op.type!=='view.edit');
  const before=editor.snapshot,beforeSchema=editor.schema.toJSON();
  if(graphOperations.length)executeGraphBatch(editor,graphOperations);
  const after=editor.snapshot,afterSchema=editor.schema.toJSON();
  const targets=new Map<string,{kind:GraphKind;id:string}>();
  for(const op of graphOperations){
    const kind:GraphKind=op.type==='record.upsert'?'record':op.type==='relation.upsert'?'relation':op.type==='source.upsert'?'source':
      op.type==='schema.relation.publish'?'relation-type':'record-type';
    const id=op.type==='schema.migrate'?op.value.next.id:op.value.id;
    targets.set(JSON.stringify([kind,id]),{kind,id});
  }
  // A migration changes every matching record even when there is no record.upsert operation.
  if(graphOperations.some(op=>op.type==='schema.migrate'))for(const id of new Set([...before.records.keys(),...after.records.keys()]))
    if(!same(before.records.get(id),after.records.get(id)))targets.set(JSON.stringify(['record',id]),{kind:'record',id});
  const changes:WorkspaceChange[]=[];
  for(const {kind,id} of targets.values()){
    const previous=value(before,beforeSchema,kind,id),next=value(after,afterSchema,kind,id);
    if(!same(previous,next))changes.push({kind,id,before:previous,after:next});
  }
  if(changes.some(change=>change.kind==='record'))workspace.records=[...after.records.values()];
  if(changes.some(change=>change.kind==='relation'))workspace.relations=[...after.relations.values()];
  if(changes.some(change=>change.kind==='source'))workspace.sources=[...after.sources.values()];
  const recordTypes=new Set(changes.filter(change=>change.kind==='record-type').map(change=>change.id));
  const relationTypes=new Set(changes.filter(change=>change.kind==='relation-type').map(change=>change.id));
  if(recordTypes.size||relationTypes.size){
    const schema=object(workspace.schema,'workspace.schema');
    if(recordTypes.size)schema.recordTypes=updateTypes(schema.recordTypes,afterSchema.recordTypes,recordTypes);
    if(relationTypes.size)schema.relationTypes=updateTypes(schema.relationTypes,afterSchema.relationTypes,relationTypes);
  }
  const viewOperations=operations.filter((op):op is ViewEditOperation=>op.type==='view.edit');
  if(viewOperations.length){
    const implicit=views.length===0;
    const startingViews=implicit?[{id:'default',positions:{}}]:views;
    const viewEditors=new Map(startingViews.map(view=>[view.id,new ViewEditor(view)]));
    const touched=new Set<string>();
    for(const op of viewOperations){
      const target=viewEditors.get(op.viewId);
      if(!target)throw Error(`view ${op.viewId} not found`);
      executeViewBatch(target,op.operations);
      touched.add(op.viewId);
    }
    const changedViews=new Map<string,ViewDefinition>();
    for(const id of touched){
      const previous=startingViews.find(view=>view.id===id)!;
      const next=viewEditors.get(id)!.view;
      if(same(previous,next))continue;
      changedViews.set(id,next);
      changes.push({kind:'view',id,before:implicit?{present:false}:{present:true,value:structuredClone(previous)},
        after:{present:true,value:structuredClone(next)}});
    }
    if(changedViews.size){
      if(implicit)workspace.views=[changedViews.get('default')!];
      else workspace.views=(workspace.views as ViewDefinition[]).map(view=>changedViews.get(view.id)??view);
    }
  }
  return {workspace,changes};
}
