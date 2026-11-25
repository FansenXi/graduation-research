import {indexWorkspaceIdentityOccurrences} from './deletion-opaque-references.js';
import type {IdentityDomain} from './workspace-identity-classification.js';

/** The same classifier used for deletions also identifies occupied and possibly
 * referenced identities for copy, cut and reconnect. */
export type AllocatedIdentityKind=Extract<IdentityDomain,'relation'|'citation'|'layer'|'node-display'|'relation-display'|'branch'|'transition'|'node-style-rule'|'edge-style-rule'>;
export interface IdentityScope {viewId?:string;displayId?:string;}
export function createIdentityReservations(workspace:Record<string,unknown>){
 const index=indexWorkspaceIdentityOccurrences(workspace),allocated=new Set<string>();
 const key=(kind:AllocatedIdentityKind,id:string,scope:IdentityScope)=>JSON.stringify([kind,kind==='relation'||kind==='citation'?null:scope.viewId,kind==='branch'?scope.displayId:null,id]);
 const has=(kind:AllocatedIdentityKind,id:string,scope:IdentityScope={}):boolean=>{
  if(typeof id!=='string'||!id.trim())return true;
  const global=kind==='relation'||kind==='citation';
  if(!global&&!scope.viewId)throw Error('view identity requires its view scope');
  if(kind==='branch'&&!scope.displayId)throw Error('branch identity requires its display scope');
  return allocated.has(key(kind,id,scope))||index.has(id,{domain:kind,viewId:global?undefined:scope.viewId,displayId:scope.displayId});
 };
 return {has,reserve(kind:AllocatedIdentityKind,id:string,scope:IdentityScope={}){if(has(kind,id,scope))return false;allocated.add(key(kind,id,scope));return true;}};
}
export function identityReserved(workspace:Record<string,unknown>,kind:AllocatedIdentityKind,id:string,scope:IdentityScope={}):boolean{return createIdentityReservations(workspace).has(kind,id,scope);}
