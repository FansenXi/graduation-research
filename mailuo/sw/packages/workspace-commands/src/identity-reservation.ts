import type {ViewDefinition} from '../../core-model/src/index.js';
import {inspectAuthoredDisplay} from '../../view-engine/src/index.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';

/** Reserve exact strings and keys when the caller cannot safely interpret extensions. */
export function reservedWorkspaceStrings(value:unknown,result=new Set<string>()):Set<string>{
  if(typeof value==='string')result.add(value);
  else if(Array.isArray(value))for(const item of value)reservedWorkspaceStrings(item,result);
  else if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)){
    result.add(key);reservedWorkspaceStrings(item,result);
  }
  return result;
}

export type CreationIdentityKind='record'|'relation'|'node-display'|'relation-display'|'branch'|'layer';
export interface CreationIdentity {kind:CreationIdentityKind;id:string;viewId?:string;}

/**
 * Detect declarations, dangling references and opaque references before a new ID
 * could bind to them. Graph entities are workspace-scoped, displays and layers
 * are view-scoped, and branch IDs are scoped to their relation display.
 */
export function assertCreationIdentityAvailable(workspace:Record<string,unknown>,identity:CreationIdentity):void{
  const {kind,id,viewId}=identity;
  if(typeof id!=='string'||!id.trim())throw Error(`invalid ${kind} identity`);
  const entity=kind==='record'||kind==='relation';
  const views=Array.isArray(workspace.views)?workspace.views as ViewDefinition[]:[];
  const view=views.find(item=>item.id===viewId),inspected=view?inspectAuthoredDisplay(view):undefined;
  if(entity){
    const values=workspace[kind==='record'?'records':'relations'];
    if(Array.isArray(values)&&values.some(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.id===id))
      throw Error(`${kind} identity ${id} is already reserved`);
  }else{
    if(!viewId)throw Error(`${kind} identity requires a view`);
    if(inspected?.status==='authored'){
      const config=inspected.config;
      if(kind==='node-display'&&config.nodeDisplays.some(item=>item.id===id)||
        kind==='relation-display'&&config.relationDisplays.some(item=>item.id===id)||
        kind==='layer'&&config.layers.some(item=>item.id===id))
        throw Error(`${kind} identity ${id} is already reserved in view ${viewId}`);
    }
  }
  const entityIds=entity?new Set([id]):new Set<string>();
  const scoped=entity?new Map<string,Set<string>>():new Map([[viewId!,new Set([id])]]);
  const branchIds=kind==='branch'?new Set([id]):new Set<string>();
  const nonBranchIds=kind==='branch'?new Set<string>():new Set([id]);
  const references=opaqueDeletionReferences(workspace,workspace,entityIds,scoped,branchIds,nonBranchIds,kind==='record'?id:'');
  if(references.length)throw Error(`${kind} identity ${id} is reserved by ${references[0]}`);
}
