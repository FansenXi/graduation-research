import type {AuthoredRelationDisplay,RelationEntity} from '../../../packages/core-model/src/index.js';
import {hasAllSemantics,primarySemanticId,visibleSemantics} from '../../../packages/core-model/src/relation-semantics.ts';
import type {DisplaySemanticsOp} from '../../../packages/view-engine/src/semantic-display.js';

export interface SemanticLocation {
  name:string;
  viewId:string;
  display:AuthoredRelationDisplay;
}

export type VisibilityChoice={
  /** Set of concrete appearances whose automatic choice the user changed. */
  toggled:ReadonlySet<string>;
  onlyAdded:boolean;
};

export function appearanceKey({viewId,display}:SemanticLocation){
  return JSON.stringify([viewId,display.id]);
}

export function scopeEdit(display:AuthoredRelationDisplay,semanticIds:readonly string[]|null):DisplaySemanticsOp{
  return {type:'relation-display.semantics.set',id:display.id,relationId:display.relationId,semanticIds};
}

/** The form always starts at each appearance's stored policy. Unchecking
 * an automatic one pins its current items. Re-including one new item in a
 * pinned appearance never opts it into following future additions. */
export function changedAppearances(relation:RelationEntity,locations:readonly SemanticLocation[],addedId:string,choice:VisibilityChoice){
  const updates=new Map<string,DisplaySemanticsOp[]>();
  const current=relation.mailuoSemantics?.items.map(item=>item.id)??[primarySemanticId(relation)];
  for(const location of locations){
    if(!choice.toggled.has(appearanceKey(location)))continue;
    const {viewId,display}=location,pinned=display.mailuoVisibleSemanticIds;
    const operations=updates.get(viewId)??[];
    operations.push(scopeEdit(display,pinned?[...pinned,addedId]:current));
    updates.set(viewId,operations);
  }
  return [...updates].map(([viewId,operations])=>({type:'view.edit' as const,viewId,operations}));
}

/** Read-only material for a concrete line. Never write this result to the graph. */
export function relationAtDisplay(relation:RelationEntity,scope?:readonly string[]):RelationEntity|undefined{
  if(!scope)return relation;
  const collection=relation.mailuoSemantics;
  if(!collection)return hasAllSemantics(relation,scope)?relation:undefined;
  const items=visibleSemantics(collection.items,scope),first=items[0];
  if(!first||items.length!==scope.length)return;
  return {...relation,typeId:first.relationTypeId,schemaVersion:first.schemaVersion,fields:first.fields,roles:first.roles,
    mailuoRelationCompletion:first.completion,mailuoSemantics:{...collection,items}};
}
