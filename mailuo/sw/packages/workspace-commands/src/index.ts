import {WorkspaceEditor, type EditOperation, type TransactionResult} from '../../command-engine/src/index.js';
import type {GraphSnapshot, RecordEntity, RelationEntity, SourceEntity} from '../../core-model/src/index.js';
import {importWorkspaceJson} from '../../package-io/src/index.js';

/** The first graph-only slice uses existing operations and does not define a new package format. */
export type GraphOperation = Extract<EditOperation, {type:'record.upsert'|'relation.upsert'|'source.upsert'}>;
export type GraphKind = 'record'|'relation'|'source';
export type GraphValue = RecordEntity|RelationEntity|SourceEntity;
export type PresentValue = {present:false}|{present:true;value:GraphValue};
export interface GraphChange {kind:GraphKind;id:string;before:PresentValue;after:PresentValue;}
export interface PreparedWorkspace {workspace:Record<string,unknown>;changes:GraphChange[];}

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

/** Check untrusted JSON before calling WorkspaceEditor; its TypeScript union is not a runtime parser. */
export function parseGraphOperations(raw:unknown):GraphOperation[]{
  if(!Array.isArray(raw)||raw.length===0)throw Error('operations must be a nonempty array');
  return raw.map((item,index)=>{
    const where=`operations[${index}]`,op=object(item,where);
    if(op.type!=='record.upsert'&&op.type!=='relation.upsert'&&op.type!=='source.upsert')
      throw Error(`${where}.type is not supported`);
    const keys=op.type==='source.upsert'?['type','value']:['type','value','expectedRevision'];
    for(const key of Object.keys(op))if(!keys.includes(key))throw Error(`${where}.${key} is not supported`);
    const value=object(op.value,`${where}.value`);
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
  });
}

/** Call this on the live GUI editor to keep its existing history and validation behavior. */
export function executeGraphBatch(editor:WorkspaceEditor,raw:unknown):TransactionResult{
  return editor.transact(parseGraphOperations(raw));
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
function value(snapshot:GraphSnapshot,kind:GraphKind,id:string):PresentValue{
  const entry=kind==='record'?snapshot.records.get(id):kind==='relation'?snapshot.relations.get(id):snapshot.sources.get(id);
  return entry===undefined?{present:false}:{present:true,value:structuredClone(entry)};
}

/**
 * Prepare an isolated graph transaction. Only touched graph arrays are replaced; all other
 * JSON resources, including omitted properties, nulls and array order, remain as supplied.
 */
export function prepareWorkspaceBatch(base:unknown,raw:unknown):PreparedWorkspace{
  const input=object(base,'workspace');
  if(input.format!=='mailuo-workspace')throw Error('workspace must be a mailuo-workspace JSON object');
  const workspace=structuredClone(input);
  const {editor}=importWorkspaceJson(JSON.stringify(workspace),'local.workspace');
  const operations=parseGraphOperations(raw),before=editor.snapshot;
  executeGraphBatch(editor,operations);
  const after=editor.snapshot;
  const targets=new Map<string,{kind:GraphKind;id:string}>();
  for(const op of operations){
    const kind=op.type==='record.upsert'?'record':op.type==='relation.upsert'?'relation':'source';
    const id=op.value.id;
    targets.set(JSON.stringify([kind,id]),{kind,id});
  }
  const changes:GraphChange[]=[];
  for(const {kind,id} of targets.values()){
    const previous=value(before,kind,id),next=value(after,kind,id);
    if(!same(previous,next))changes.push({kind,id,before:previous,after:next});
  }
  if(operations.some(op=>op.type==='record.upsert'))workspace.records=[...after.records.values()];
  if(operations.some(op=>op.type==='relation.upsert'))workspace.relations=[...after.relations.values()];
  if(operations.some(op=>op.type==='source.upsert'))workspace.sources=[...after.sources.values()];
  return {workspace,changes};
}
