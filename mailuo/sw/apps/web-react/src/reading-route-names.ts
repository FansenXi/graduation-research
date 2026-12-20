import type {ViewDefinition} from '../../../packages/core-model/src/index.js';
import {diagnoseAuthoredDisplay,inspectAuthoredDisplay,resolveAuthoredTransitionDirection,
  type AuthoredDisplayGraph} from '../../../packages/view-engine/src/authored-display.js';
import {inspectAuthoredStyles} from '../../../packages/view-engine/src/authored-styles.js';
import type {AuthoredReadingRoute} from '../../../packages/view-engine/src/authored-reading-routes.js';

export type ReadingRouteSource={view:ViewDefinition;snapshot:AuthoredDisplayGraph;displayId:string;labelField:string};

/**
 * Some older views kept a relation's title on a branch outside its display's
 * layer. Such a branch cannot be drawn as an in-layer edge. Its title may
 * describe an existing transition, but cannot create one or amend its evidence.
 */
export function readingRouteNames(view:ViewDefinition,snapshot:AuthoredDisplayGraph,labelField:string){
  const authored=inspectAuthoredDisplay(view),styles=inspectAuthoredStyles(view);
  if(authored.status!=='authored'||styles.status!=='authored')return;
  const config=authored.config;
  const invalid=new Set<string>(),invalidTransitions=new Set<string>();
  for(const issue of diagnoseAuthoredDisplay(config,snapshot)){
    if(issue.transitionId)invalidTransitions.add(issue.transitionId);
    if(issue.displayId&&issue.reason!=='relation-display-layer-mismatch')invalid.add(issue.displayId);
  }
  const pair=(a:string,b:string)=>JSON.stringify([a,b].sort());
  const mappings=new Map((config.transitions??[]).filter(t=>!invalidTransitions.has(t.id))
    .map(t=>[pair(t.upperNodeDisplayId,t.lowerNodeDisplayId),t]));
  const nodes=new Map(config.nodeDisplays.map(n=>[n.id,n]));
  const displays=new Map(config.relationDisplays.map(d=>[d.id,d]));
  const captions=new Map<string,{name:string;relationId:string}|null>();
  for(const entry of styles.config.edge?.displays??[]){
    const display=displays.get(entry.displayId);
    if(!display||invalid.has(display.id))continue;
    const relation=snapshot.relations.get(display.relationId);
    if(!relation||relation.id!==display.relationId)continue;
    for(const saved of entry.branches??[]){
      const name=saved.style.name?.trim();
      if(!name)continue;
      const branch=display.branches.find(b=>b.id===saved.branchId);
      if(!branch||nodes.get(branch.nodeDisplayId)?.layerId===display.layerId)continue;
      if(display.mailuoVisibleSemanticIds&&branch.semanticId&&!display.mailuoVisibleSemanticIds.includes(branch.semanticId))continue;
      // A stale caption, a different assertion or an ambiguous second endpoint
      // must never supply a title for this pair of concrete displays.
      const assertion=branch.semanticId?relation.mailuoSemantics?.items.find(s=>s.id===branch.semanticId):relation;
      if(!assertion||assertion.fields[labelField]!==name||(!branch.semanticId&&relation.mailuoSemantics))continue;
      const anchors=display.branches.filter(b=>b.semanticId===branch.semanticId&&
        nodes.get(b.nodeDisplayId)?.layerId===display.layerId);
      if(anchors.length!==1||anchors[0].participantId===branch.participantId)continue;
      const mapping=mappings.get(pair(anchors[0].nodeDisplayId,branch.nodeDisplayId));
      if(!mapping)continue;
      captions.set(mapping.id,captions.has(mapping.id)?null:{name,relationId:relation.id});
    }
  }
  return (from:string,route:AuthoredReadingRoute)=>{
    const mapping=mappings.get(pair(from,route.node.id));
    if(!mapping||!route.mappingIds.includes(mapping.id)||
      resolveAuthoredTransitionDirection(mapping,from)?.direction!==route.direction)return;
    const caption=captions.get(mapping.id);
    if(caption&&route.evidence?.some(item=>item.relationId===caption.relationId))return caption.name;
  };
}

/** A saved transition may also have one unambiguous, named judgment about
 * its two records. This is context, never the cause or direction of travel. */
export function readingEvidenceName(source:ReadingRouteSource,fromId:string|undefined,route:AuthoredReadingRoute):string|undefined{
  if(!fromId||fromId===route.node.entityId||route.evidence?.length!==1)return;
  const evidence=route.evidence[0],relation=source.snapshot.relations.get(evidence.relationId);
  if(!relation||relation.typeId!==evidence.relationTypeId||relation.mailuoRelationCompletion)return;
  const semantics=relation.mailuoSemantics?.items;
  if(semantics&&(semantics.length!==1||semantics[0]?.completion))return;
  const assertion=semantics?.[0]??relation;
  const members=Object.values(assertion.roles).flat();
  if(members.length!==2||!members.includes(fromId)||!members.includes(route.node.entityId))return;
  const value=assertion.fields[source.labelField];
  return typeof value==='string'&&value.trim()?value.trim():undefined;
}
