import type {ID, RelationEntity} from '../../core-model/src/index.js';
import type {
  ContextMembership, ContextProjectionConfig, ContextProjectionLevel, ContextProjectionState, MacroRegionDecision,
  ResearchContextDocument, ResearchSection,
} from './types.js';

export function levelForScale(config:ContextProjectionConfig,scale:number):ContextProjectionLevel{
  if(!config.levels.length)throw Error('context projection needs at least one level');
  const sorted=[...config.levels].sort((left,right)=>left.minScale-right.minScale);
  let chosen=sorted[0]!;
  for(const level of sorted){if(scale>=level.minScale&&scale<level.maxScale){chosen=level;break;}if(scale>=level.maxScale)chosen=level;}
  return chosen;
}

/**
 * Project a research context at an observation scale. The levels come from view configuration;
 * the engine does not hardcode topic/activity/evidence labels or domain section names.
 */
export function projectContextAtScale(
  document:ResearchContextDocument,
  config:ContextProjectionConfig,
  scale:number,
  focusRecordId?:ID,
  viewId?:ID,
):ContextProjectionState{
  const level=levelForScale(config,scale);
  const view=document.views.find(candidate=>candidate.id===viewId);
  const sectionIds=view?new Set(view.visibleSectionIds):undefined;
  const membershipIds=view?.visibleMembershipIds?new Set(view.visibleMembershipIds):undefined;
  const documentSections=document.sections.filter(section=>!sectionIds||sectionIds.has(section.id))
    .sort((left,right)=>left.order-right.order);
  const included=(membership:ContextMembership)=>membership.status!=='rejected'
    &&(!sectionIds||sectionIds.has(membership.sectionId))&&(!membershipIds||membershipIds.has(membership.id));
  const focusMemberships=focusRecordId?document.memberships.filter(membership=>membership.subject.id===focusRecordId&&included(membership)):[];
  const visibleMembership=(membership:ContextMembership):boolean=>{
    if(level.memberships==='none'||!included(membership))return false;
    if(level.memberships==='activities')return membership.subject.kind==='activity'||membership.subject.kind==='record'&&document.context.activityRecordIds.includes(membership.subject.id);
    return true;
  };
  const sections:ResearchSection[]=level.sections==='none'?[]:level.sections==='headers'?documentSections.map(section=>({...section,membershipIds:[]})):documentSections;
  const sectionsProjected=sections.map(section=>({
    id:section.id,label:section.label,order:section.order,
    membershipIds:section.membershipIds.filter(id=>{
      const membership=document.memberships.find(candidate=>candidate.id===id);
      return !!membership&&visibleMembership(membership);
    }),
  }));
  const visibleMembershipIds=[...new Set(sectionsProjected.flatMap(section=>section.membershipIds))];
  const includedSubjects=view?new Set(document.memberships.filter(included).map(membership=>membership.subject.id)):undefined;
  const episodeClaims=sectionIds?new Set(document.episodes?.filter(episode=>sectionIds.has(episode.sectionId))
    .flatMap(episode=>episode.claimIds)):undefined;
  const claims=level.claims?document.claims.filter(claim=>
    !includedSubjects||includedSubjects.has(claim.id)||episodeClaims?.has(claim.id)
    ||[...claim.subjectIds,...claim.activityIds].some(id=>includedSubjects.has(id))):[];
  const focusPath=buildFocusPath(document,focusMemberships,level);
  return {
    contextId:document.context.id,levelId:level.id,contextVisible:level.contextVisible,sections:sectionsProjected,
    visibleMembershipIds,macroAnchorIds:[...document.context.macroAnchorIds],claims,focusPath,scale,
  };
}

function buildFocusPath(document:ResearchContextDocument,memberships:ContextMembership[],level:ContextProjectionLevel):ContextProjectionState['focusPath']{
  if(!memberships.length||level.sections==='none')return [];
  const membership=memberships[0]!;
  const section=document.sections.find(candidate=>candidate.id===membership.sectionId);
  return [{sectionId:section?.id,membershipId:membership.id,label:section?.label??membership.role}];
}

export function buildRelationIndex(relations:readonly RelationEntity[]):ReadonlyMap<ID,ReadonlySet<ID>>{
  const index=new Map<ID,Set<ID>>();
  for(const relation of relations){
    for(const id of Object.values(relation.roles).flat()){
      const bucket=index.get(id)??new Set<ID>();
      bucket.add(relation.id);
      index.set(id,bucket);
    }
  }
  return index;
}

/**
 * Compute the macro region for a focus object. Uses context anchors + historical-relation adjacency +
 * navigation history; never screen-space Euclidean distance and never a fixed entry fallback.
 */
export function resolveMacroRegion(
  document:ResearchContextDocument,
  focus:{kind:'record'|'activity'|'section';id:ID},
  history:readonly string[]=[],
  relationIndex?:ReadonlyMap<ID,ReadonlySet<ID>>,
):MacroRegionDecision{
  const evidence:string[]=[];
  const focusSectionIds=new Set(document.memberships.filter(membership=>membership.status!=='rejected'&&membership.subject.id===focus.id).map(membership=>membership.sectionId));
  const candidates=document.anchors.filter(anchor=>anchor.subject.id===focus.id||anchor.subject.kind==='section'&&focusSectionIds.has(anchor.subject.id));
  const scoreAnchor=(anchor:typeof document.anchors[number]):number=>{
    let score=anchor.basis==='historical_relation'?3:anchor.basis==='researcher_defined'?2:0;
    if(anchor.status==='published')score+=.5;else if(anchor.status==='in_review')score+=.25;
    const macroHistoryIndex=history.lastIndexOf(anchor.macroRecordId);
    if(macroHistoryIndex>=0)score+=1+macroHistoryIndex/history.length;
    if(anchor.weight!==undefined)score+=anchor.weight*.25;
    if(relationIndex&&anchor.relationIds?.length){
      const adjacent=relationIndex.get(focus.id);
      if(adjacent&&anchor.relationIds.some(id=>adjacent.has(id)))score+=1.5;
    }
    return score;
  };
  if(candidates.length){
    const ranked=[...candidates].sort((left,right)=>scoreAnchor(right)-scoreAnchor(left));
    evidence.push(...ranked.map(anchor=>`${anchor.id}:${anchor.basis}`));
    const primary=ranked[0]!;
    const macroIds=[...new Set(ranked.filter(anchor=>anchor.macroRecordId===primary.macroRecordId||ranked.indexOf(anchor)<3).map(anchor=>anchor.macroRecordId))];
    return {macroIds,primaryMacroId:primary.macroRecordId,basis:primary.basis,evidence:[...new Set(evidence)]};
  }
  // No subject/section anchor: context-level macro anchors are the only non-fabricated fallback.
  if(document.context.macroAnchorIds.length)evidence.push('context.macroAnchorIds (no subject anchor)');
  return {
    macroIds:[...document.context.macroAnchorIds],
    primaryMacroId:document.context.macroAnchorIds[0],
    basis:'context_macro_anchor',
    evidence,
  };
}
