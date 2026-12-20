import {assertSemanticIds,hasAllSemantics,primarySemanticId} from '../../core-model/src/relation-semantics.js';
import type {
  AuthoredDisplayProjectionInput,AuthoredGraphProjection,AuthoredNodeDisplay,AuthoredRelationBranch,
  AuthoredRelationDisplay,DisplayProjectionIssue,DisplayProjectionIssueReason,DisplayTarget,
  OrphanedDisplayOverride,ProjectedAuthoredBranch,ProjectedAuthoredHub,ProjectedAuthoredNode,
  RelationEntity,
} from '../../core-model/src/index.js';

// Render and target keys have distinct namespaces and use complete, escaped tuples. They never
// depend on relation IDs, coordinates, role order, or the current representation of a line.
const tuple=(...parts:string[])=>JSON.stringify(parts);
const nodeKey=(viewId:string,id:string)=>tuple('node-display',viewId,id);
const displayKey=(viewId:string,id:string)=>tuple('relation-display',viewId,id);
const branchKey=(viewId:string,displayId:string,branchId:string)=>tuple('relation-branch',viewId,displayId,branchId);
const targetKey=(viewId:string,target:DisplayTarget)=>target.branchId===undefined
  ?displayKey(viewId,target.displayId):branchKey(viewId,target.displayId,target.branchId);

function requireId(value:unknown,label:string):asserts value is string {
  if(typeof value!=='string'||!value.trim())throw Error(`${label} must be a non-empty string`);
}
function validateTarget(target:DisplayTarget,label:string):void {
  if(!target||typeof target!=='object')throw Error(`${label} must be an object`);
  requireId(target.displayId,`${label}.displayId`);
  if(target.branchId!==undefined)requireId(target.branchId,`${label}.branchId`);
}
function copyTarget(target:DisplayTarget):DisplayTarget {
  return target.branchId===undefined?{displayId:target.displayId}:{displayId:target.displayId,branchId:target.branchId};
}

/**
 * Project caller-owned display identities without editing the graph or choosing a storage format.
 * Each valid visible binding is a hub-to-participant branch, including two roles on the same
 * participant. A compact binary line may later render both branches but must retain both targets.
 * Missing bindings invalidate targets; visibility filters never do. Callers can pass the returned
 * invalidations back on subsequent calls until an explicit reattachment (or undo) clears them.
 */
export function projectAuthoredDisplays(input:AuthoredDisplayProjectionInput):AuthoredGraphProjection {
  if(!input||typeof input!=='object')throw Error('projection input must be an object');
  const {viewId,records,relations,nodeDisplays,relationDisplays}=input;
  requireId(viewId,'viewId');
  if(!records||typeof records.has!=='function'||!relations||typeof relations.get!=='function')throw Error('records and relations must be maps');
  if(!Array.isArray(nodeDisplays)||!Array.isArray(relationDisplays))throw Error('display inputs must be arrays');
  if(input.overrides!==undefined&&!Array.isArray(input.overrides))throw Error('overrides must be an array');
  if(input.invalidatedTargets!==undefined&&!Array.isArray(input.invalidatedTargets))throw Error('invalidatedTargets must be an array');
  for(const [label,filter] of [['visibleNodeDisplayIds',input.visibleNodeDisplayIds],['visibleRelationDisplayIds',input.visibleRelationDisplayIds]] as const)
    if(filter!==undefined&&(!filter||typeof filter.has!=='function'))throw Error(`${label} must be a set`);

  const nodeByKey=new Map<string,AuthoredNodeDisplay>();
  const displayByKey=new Map<string,AuthoredRelationDisplay>();
  const branchByKey=new Map<string,AuthoredRelationBranch>();
  const invalidated=new Map<string,DisplayTarget>();
  for(const [index,target] of (input.invalidatedTargets??[]).entries()){
    validateTarget(target,`invalidatedTargets[${index}]`);
    invalidated.set(targetKey(viewId,target),copyTarget(target));
  }
  // Only explicitly supplied prior state prevents a later, structurally valid binding from
  // silently reattaching; callers that have no prior state get a fresh projection.
  const previouslyInvalidated=new Set(invalidated.keys());
  const invalidate=(target:DisplayTarget)=>invalidated.set(targetKey(viewId,target),copyTarget(target));

  const nodes:(ProjectedAuthoredNode|ProjectedAuthoredHub)[]=[];
  const edges:ProjectedAuthoredBranch[]=[];
  const issues:DisplayProjectionIssue[]=[];
  const displayReasons=new Map<string,DisplayProjectionIssueReason>();
  const branchReasons=new Map<string,DisplayProjectionIssueReason>();
  for(const [index,node] of nodeDisplays.entries()){
    if(!node||typeof node!=='object')throw Error(`nodeDisplays[${index}] must be an object`);
    requireId(node.id,`nodeDisplays[${index}].id`);
    requireId(node.entityId,`nodeDisplays[${index}].entityId`);
    requireId(node.layerId,`nodeDisplays[${index}].layerId`);
    const key=nodeKey(viewId,node.id);
    if(nodeByKey.has(key))throw Error(`duplicate node display ${node.id}`);
    nodeByKey.set(key,node);
    if(records.has(node.entityId)&&(input.visibleNodeDisplayIds?.has(node.id)??true))
      nodes.push({renderId:key,kind:'record',entityId:node.entityId,viewId,layerId:node.layerId,nodeDisplayId:node.id});
  }

  // Validate the complete registry before resolving overrides, regardless of visibility.
  for(const [index,display] of relationDisplays.entries()){
    if(!display||typeof display!=='object')throw Error(`relationDisplays[${index}] must be an object`);
    requireId(display.id,`relationDisplays[${index}].id`);
    requireId(display.relationId,`relationDisplays[${index}].relationId`);
    requireId(display.layerId,`relationDisplays[${index}].layerId`);
    if(!Array.isArray(display.branches))throw Error(`relationDisplays[${index}].branches must be an array`);
    const key=displayKey(viewId,display.id);
    if(displayByKey.has(key))throw Error(`duplicate relation display ${display.id}`);
    displayByKey.set(key,display);
    for(const [branchIndex,branch] of display.branches.entries()){
      const label=`relationDisplays[${index}].branches[${branchIndex}]`;
      if(!branch||typeof branch!=='object')throw Error(`${label} must be an object`);
      requireId(branch.id,`${label}.id`);
      requireId(branch.role,`${label}.role`);
      requireId(branch.participantId,`${label}.participantId`);
      requireId(branch.nodeDisplayId,`${label}.nodeDisplayId`);
      const branchId=branchKey(viewId,display.id,branch.id);
      if(branchByKey.has(branchId))throw Error(`duplicate branch ${branch.id} in display ${display.id}`);
      branchByKey.set(branchId,branch);
    }
  }

  for(const display of relationDisplays){
    const dkey=displayKey(viewId,display.id),relation=relations.get(display.relationId);
    if(relation&&relation.id!==display.relationId)throw Error(`relation map key does not match ${display.relationId}`);
    const scope=display.mailuoVisibleSemanticIds;
    if(scope!==undefined)assertSemanticIds(scope);
    const selected=scope&&new Set(scope);
    const visibleSemanticIds=selected&&[...selected];
    const primary=selected&&relation&&primarySemanticId(relation);
    const displayReason:DisplayProjectionIssueReason|undefined=!relation?'relation-missing':
      scope&&!hasAllSemantics(relation,scope)?'semantic-missing':
      previouslyInvalidated.has(dkey)?'requires-reattachment':undefined;
    if(displayReason){
      displayReasons.set(dkey,displayReason);
      issues.push({displayId:display.id,relationId:display.relationId,reason:displayReason});
      invalidate({displayId:display.id});
    }
    const visibleEdges:ProjectedAuthoredBranch[]=[];
    for(const branch of display.branches){
      if(!relation)continue;
      const bkey=branchKey(viewId,display.id,branch.id);
      const node=nodeByKey.get(nodeKey(viewId,branch.nodeDisplayId));
      let reason=bindingIssue(relation,branch,node,records);
      if(!reason&&previouslyInvalidated.has(bkey))reason='requires-reattachment';
      if(reason){
        branchReasons.set(bkey,reason);
        issues.push({displayId:display.id,branchId:branch.id,relationId:display.relationId,
          role:branch.role,participantId:branch.participantId,nodeDisplayId:branch.nodeDisplayId,reason});
        invalidate({displayId:display.id,branchId:branch.id});
        continue;
      }
      // Apply appearance visibility after checking every binding. An
      // intentionally hidden assertion cannot orphan its styles or IDs.
      if(selected&&!selected.has(branch.semanticId??primary!))continue;
      if(displayReason||!(input.visibleRelationDisplayIds?.has(display.id)??true)||
        !(input.visibleNodeDisplayIds?.has(branch.nodeDisplayId)??true))continue;
      visibleEdges.push({renderId:bkey,relationId:display.relationId,source:dkey,target:nodeKey(viewId,branch.nodeDisplayId),
        viewId,layerId:display.layerId,displayId:display.id,branchId:branch.id,role:branch.role,
        participantId:branch.participantId,nodeDisplayId:branch.nodeDisplayId,
        ...(visibleSemanticIds?{visibleSemanticIds}:{}),
        ...(branch.semanticId?{semanticId:branch.semanticId}:{})});
    }
    if(visibleEdges.length){
      const remaining=new Map<string,{role:string;participantId:string;count:number}>();
      const semanticRoleSets=new Map<string,Record<string,string[]>>();
      for(const edge of visibleEdges){
        const semantic=edge.semanticId===undefined?undefined:relation!.mailuoSemantics?.items.find(item=>item.id===edge.semanticId);
        semanticRoleSets.set(edge.semanticId??'__base__',semantic?.roles??relation!.roles);
      }
      for(const [semanticId,roles] of semanticRoleSets)for(const [role,participants] of Object.entries(roles))
        for(const participantId of participants){
          const key=JSON.stringify([semanticId,role,participantId]),old=remaining.get(key);
          remaining.set(key,{role,participantId,count:(old?.count??0)+1});
        }
      let extra=false;
      for(const edge of visibleEdges){
        const entry=remaining.get(JSON.stringify([edge.semanticId??'__base__',edge.role,edge.participantId]));
        if(!entry||entry.count===0)extra=true;else entry.count--;
      }
      const missing=[...remaining.values()].flatMap(({role,participantId,count})=>Array.from({length:count},()=>({role,participantId})));
      if(extra||missing.length)for(const edge of visibleEdges)edge.partial={missing:structuredClone(missing)};
      nodes.push({renderId:dkey,kind:'aggregate',viewId,layerId:display.layerId,displayId:display.id,relationId:display.relationId,
        memberIds:[...new Set(visibleEdges.map(edge=>edge.participantId))],memberRenderIds:[...new Set(visibleEdges.map(edge=>edge.target))]});
      edges.push(...visibleEdges);
    }
  }

  const orphanedOverrides:OrphanedDisplayOverride[]=[];
  for(const [overrideIndex,override] of (input.overrides??[]).entries()){
    validateTarget(override,`overrides[${overrideIndex}]`);
    const dkey=displayKey(viewId,override.displayId);
    const bkey=override.branchId===undefined?undefined:branchKey(viewId,override.displayId,override.branchId);
    let reason:DisplayProjectionIssueReason|undefined;
    if(!displayByKey.has(dkey))reason='display-missing';
    else if(displayReasons.has(dkey))reason=displayReasons.get(dkey);
    else if(bkey&&!branchByKey.has(bkey))reason='branch-missing';
    else if(bkey&&branchReasons.has(bkey))reason=branchReasons.get(bkey);
    else if(previouslyInvalidated.has(targetKey(viewId,override)))reason='requires-reattachment';
    if(!reason)continue;
    orphanedOverrides.push({...copyTarget(override),overrideIndex,reason});
    if(reason==='display-missing'||reason==='branch-missing')invalidate(override);
  }
  return {nodes,edges,issues,orphanedOverrides,invalidatedTargets:[...invalidated.values()]};
}

function bindingIssue(relation:RelationEntity,branch:AuthoredRelationBranch,node:AuthoredNodeDisplay|undefined,
  records:ReadonlyMap<string,unknown>):DisplayProjectionIssueReason|undefined {
  const semantic=branch.semanticId===undefined?undefined:relation.mailuoSemantics?.items.find(item=>item.id===branch.semanticId);
  if(branch.semanticId!==undefined&&!semantic)return 'role-missing';
  const roles=semantic?.roles??relation.roles;
  if(!Object.prototype.hasOwnProperty.call(roles,branch.role))return 'role-missing';
  const participants=roles[branch.role];
  if(!Array.isArray(participants))throw Error(`relation ${relation.id} role ${branch.role} must be an array`);
  const matches=participants.filter(id=>id===branch.participantId).length;
  if(!matches)return 'participant-removed';
  if(matches>1)return 'ambiguous-participant';
  if(!node)return 'node-display-missing';
  if(node.entityId!==branch.participantId)return 'node-display-mismatch';
  if(!records.has(branch.participantId))return 'record-missing';
  return;
}
