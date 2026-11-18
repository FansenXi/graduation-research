import type {
  AnchorBasis, ClaimReviewStatus, ContextCrossScaleAnchor, ContextMembership, ContextProjectionConfig, ContextProjectionLevel, ContextReferenceContext,
  ContextRevision, ContextView, ContextViewLevel, HistoricalClaim, ProvenanceRef, ResearchContext,
  ResearchContextDocument, ResearchPath, ResearchSection,
} from './types.js';

const fail=(message:string):never=>{throw new Error(message);};
const recordOf=(value:unknown,where:string):Record<string,unknown>=>{
  if(!value||typeof value!=='object'||Array.isArray(value))fail(`${where} must be an object`);
  return value as Record<string,unknown>;
};
const stringOf=(value:unknown,where:string):string=>{
  if(typeof value!=='string'||!value.trim())fail(`${where} must be a non-empty string`);
  return value as string;
};
const stringArray=(value:unknown,where:string):string[]=>{
  if(!Array.isArray(value)||value.some(item=>typeof item!=='string'||!item.trim()))fail(`${where} must be an array of non-empty strings`);
  return [...new Set(value as string[])];
};
const optionalString=(value:unknown,where:string):string|undefined=>value===undefined?undefined:stringOf(value,where);
const booleanOf=(value:unknown,where:string,fallback=false):boolean=>{
  if(value===undefined)return fallback;
  if(typeof value!=='boolean')fail(`${where} must be a boolean`);
  return value as boolean;
};
const numberInRange=(value:unknown,where:string,min:number,max:number):number=>{
  if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)fail(`${where} must be a number within ${min}..${max}`);
  return value as number;
};
const provenanceOf=(value:unknown,where:string):ProvenanceRef[]=>{
  if(!Array.isArray(value)||value.length===0)fail(`${where} must contain at least one provenance reference`);
  const list=value as unknown[];
  return list.map((raw:unknown,index:number)=>{
    const item=recordOf(raw,`${where}[${index}]`);
    const kind=stringOf(item.kind,`${where}[${index}].kind`);
    if(!['source','relation','anchor','editorial'].includes(kind))fail(`${where}[${index}].kind is not recognised`);
    return {kind:kind as ProvenanceRef['kind'],id:optionalString(item.id,`${where}[${index}].id`),note:optionalString(item.note,`${where}[${index}].note`)};
  });
};
const statusOf=<T extends string>(value:unknown,where:string,allowed:readonly T[]):T=>{
  if(typeof value!=='string'||!allowed.includes(value as T))fail(`${where} must be one of ${allowed.join(', ')}`);
  return value as T;
};

export function parseResearchContextDocument(raw:unknown,refs:ContextReferenceContext):ResearchContextDocument{
  return parseContextResource(raw,refs);
}

/** Historic versions are structurally validated; external references are checked when restored. */
export function parseResearchContextVersion(raw:unknown):ResearchContextDocument{
  return parseContextResource(raw,undefined);
}

function parseContextResource(raw:unknown,refs:ContextReferenceContext|undefined):ResearchContextDocument{
  const doc=recordOf(raw,'research context document');
  if(doc.format!=='mailuo-research-context')fail('research context format must be mailuo-research-context');
  if(doc.formatVersion!=='0.1')fail(`unsupported research context version ${String(doc.formatVersion)}`);
  const contextRaw=recordOf(doc.context,'context');
  const context=parseContext(contextRaw,refs);
  const sections=arrayOf(doc.sections,'sections').map((item,index)=>parseSection(item,`sections[${index}]`,context));
  const memberships=arrayOf(doc.memberships,'memberships').map((item,index)=>parseMembership(item,`memberships[${index}]`,context));
  const claims=arrayOf(doc.claims,'claims').map((item,index)=>parseClaim(item,`claims[${index}]`,context,refs));
  const anchors=arrayOf(doc.anchors,'anchors').map((item,index)=>parseAnchor(item,`anchors[${index}]`,context,refs,sections));
  const paths=arrayOf(doc.paths,'paths').map((item,index)=>parsePath(item,`paths[${index}]`,context,sections,memberships));
  const views=arrayOf(doc.views,'views').map((item,index)=>parseView(item,`views[${index}]`,context,sections));

  const sectionIds=new Set(sections.map(section=>section.id));
  const membershipIds=new Set(memberships.map(membership=>membership.id));
  const claimIds=new Set(claims.map(claim=>claim.id));
  const pathIds=new Set(paths.map(path=>path.id));
  const viewIds=new Set(views.map(view=>view.id));
  const anchorIds=new Set(anchors.map(anchor=>anchor.id));
  uniqueOrFail(sections.map(section=>section.id),'section');
  uniqueOrFail(memberships.map(membership=>membership.id),'membership');
  uniqueOrFail(claims.map(claim=>claim.id),'claim');
  uniqueOrFail(paths.map(path=>path.id),'path');
  uniqueOrFail(views.map(view=>view.id),'context view');
  uniqueOrFail(anchors.map(anchor=>anchor.id),'context anchor');

  // Context may not be presented as if its sections were records/events.
  for(const id of context.sectionIds)requireRef(sectionIds,id,`context.sectionIds`);
  for(const id of context.anchorIds)requireRef(anchorIds,id,`context.anchorIds`);
  for(const id of context.pathIds)requireRef(pathIds,id,`context.pathIds`);
  for(const id of context.viewIds)requireRef(viewIds,id,`context.viewIds`);
  for(const id of context.claimIds)requireRef(claimIds,id,`context.claimIds`);
  for(const id of context.focusRecordIds)requireRecord(refs,id,'context.focusRecordIds');
  for(const id of context.activityRecordIds)requireRecord(refs,id,'context.activityRecordIds');
  for(const id of context.macroAnchorIds)requireRecord(refs,id,'context.macroAnchorIds');
  if(new Set(context.macroAnchorIds).size<2)fail('context.macroAnchorIds must contain at least two distinct macro skeleton objects');
  for(const id of context.sourceIds)requireSource(refs,id,'context.sourceIds');

  // Memberships must be attached to sections in the same context and referenced consistently.
  for(const section of sections){
    for(const id of section.membershipIds)requireRef(membershipIds,id,`section ${section.id} membershipIds`);
  }
  for(const membership of memberships){
    for(const ref of membership.provenance){
      if(ref.kind==='relation'&&ref.id)requireRelation(refs,ref.id,`membership ${membership.id} provenance`);
    }
    if(membership.subject.kind==='record'||membership.subject.kind==='activity')requireRecord(refs,membership.subject.id,`membership ${membership.id} subject`);
    const section=sections.find(candidate=>candidate.id===membership.sectionId);
    if(!section)throw new Error(`membership ${membership.id} references missing section ${membership.sectionId}`);
    if(!section.membershipIds.includes(membership.id))fail(`section ${section.id} does not list membership ${membership.id}`);
    if(context.sectionIds.length===0||!context.sectionIds.includes(membership.sectionId))fail(`context ${context.id} does not list section ${membership.sectionId}`);
  }
  for(const claim of claims){
    for(const id of claim.subjectIds)requireRecord(refs,id,`claim ${claim.id} subjectIds`);
    for(const id of claim.activityIds)requireRecord(refs,id,`claim ${claim.id} activityIds`);
    for(const id of claim.evidence.relationIds)requireRelation(refs,id,`claim ${claim.id} evidence.relationIds`);
    for(const id of claim.evidence.sourceIds)requireSource(refs,id,`claim ${claim.id} evidence.sourceIds`);
  }
  // Contexts may reference the same historical object, but may not reference claims from another context silently.
  for(const membership of memberships){
    if(membership.subject.kind==='claim'&&!claimIds.has(membership.subject.id))fail(`membership ${membership.id} references claim outside this context`);
  }
  const episodes=doc.episodes===undefined?undefined:arrayOf(doc.episodes,'episodes').map((raw,index)=>{
    const where=`episodes[${index}]`;
    const item=recordOf(raw,where);
    const sectionId=stringOf(item.sectionId,where+'.sectionId');
    const section=sections.find(candidate=>candidate.id===sectionId);
    if(!section)throw Error(where+' references missing section '+sectionId);
    const membershipIds=stringArray(item.membershipIds,where+'.membershipIds');
    for(const id of membershipIds)requireRef(new Set(section.membershipIds),id,where+'.membershipIds');
    const linkedClaims=stringArray(item.claimIds,where+'.claimIds');
    for(const id of linkedClaims)requireRef(claimIds,id,where+'.claimIds');
    return {id:stringOf(item.id,where+'.id'),sectionId,label:stringOf(item.label,where+'.label'),
      question:stringOf(item.question,where+'.question'),membershipIds,claimIds:linkedClaims};
  });
  if(episodes)uniqueOrFail(episodes.map(episode=>episode.id),'research episode');
  return {format:'mailuo-research-context',formatVersion:'0.1',context,sections,memberships,anchors,paths,views,claims,...(episodes?{episodes}:{})};
}

export function parseResearchContextDocuments(raw:unknown, refs:ContextReferenceContext):ResearchContextDocument[]{
  const documents=arrayOf(raw,'context documents');
  const parsed=documents.map((item,index)=>parseResearchContextDocument(item,refs));
  uniqueOrFail(parsed.map(document=>document.context.id),'context id');
  return parsed;
}

function arrayOf(value:unknown,where:string):unknown[]{
  if(!Array.isArray(value))fail(`${where} must be an array`);
  return value as unknown[];
}
function uniqueOrFail(ids:string[],label:string){const set=new Set(ids);if(set.size!==ids.length)fail(`duplicate ${label} id`);}
function requireRef(ids:ReadonlySet<string>,id:string,where:string){if(!ids.has(id))fail(`${where} references missing ${id}`);}
function requireRecord(refs:ContextReferenceContext|undefined,id:string,where:string){if(refs&&!refs.recordIds.has(id))fail(`${where} references missing record ${id}`);}
function requireRelation(refs:ContextReferenceContext|undefined,id:string,where:string){if(refs&&!refs.relationIds.has(id))fail(`${where} references missing relation ${id}`);}
function requireSource(refs:ContextReferenceContext|undefined,id:string,where:string){if(refs&&!refs.sourceIds.has(id))fail(`${where} references missing source ${id}`);}

function parseContext(raw:Record<string,unknown>,refs:ContextReferenceContext|undefined):ResearchContext{
  const context:ResearchContext={
    id:stringOf(raw.id,'context.id'),
    typeId:stringOf(raw.typeId,'context.typeId'),
    label:stringOf(raw.label,'context.label'),
    description:optionalString(raw.description,'context.description'),
    focusRecordIds:stringArray(raw.focusRecordIds,'context.focusRecordIds'),
    activityRecordIds:raw.activityRecordIds===undefined?[]:stringArray(raw.activityRecordIds,'context.activityRecordIds'),
    claimIds:raw.claimIds===undefined?[]:stringArray(raw.claimIds,'context.claimIds'),
    sourceIds:raw.sourceIds===undefined?[]:stringArray(raw.sourceIds,'context.sourceIds'),
    sectionIds:raw.sectionIds===undefined?[]:stringArray(raw.sectionIds,'context.sectionIds'),
    pathIds:raw.pathIds===undefined?[]:stringArray(raw.pathIds,'context.pathIds'),
    anchorIds:raw.anchorIds===undefined?[]:stringArray(raw.anchorIds,'context.anchorIds'),
    viewIds:raw.viewIds===undefined?[]:stringArray(raw.viewIds,'context.viewIds'),
    macroAnchorIds:stringArray(raw.macroAnchorIds,'context.macroAnchorIds'),
    status:statusOf(raw.status,'context.status',['draft','in_review','published'] as const),
    author:stringOf(raw.author,'context.author'),
    version:numberInRange(raw.version,'context.version',1,Number.MAX_SAFE_INTEGER),
    createdAt:stringOf(raw.createdAt,'context.createdAt'),
    updatedAt:stringOf(raw.updatedAt,'context.updatedAt'),
    revisionHistory:arrayOf(raw.revisionHistory??[],'context.revisionHistory').map((item,index)=>{
      const entry=recordOf(item,`context.revisionHistory[${index}]`);
      return {
        revision:numberInRange(entry.revision,`context.revisionHistory[${index}].revision`,1,Number.MAX_SAFE_INTEGER),
        author:stringOf(entry.author,`context.revisionHistory[${index}].author`),
        at:stringOf(entry.at,`context.revisionHistory[${index}].at`),
        summary:stringOf(entry.summary,`context.revisionHistory[${index}].summary`),
        ops:numberInRange(entry.ops,`context.revisionHistory[${index}].ops`,0,Number.MAX_SAFE_INTEGER),
      } as ContextRevision;
    }),
    provenance:raw.provenance===undefined?undefined:provenanceOf(raw.provenance,'context.provenance'),
    coverageGaps:raw.coverageGaps===undefined?undefined:stringArray(raw.coverageGaps,'context.coverageGaps'),
  };
  for(const id of context.focusRecordIds)requireRecord(refs,id,'context.focusRecordIds');
  for(const id of context.macroAnchorIds)requireRecord(refs,id,'context.macroAnchorIds');
  return context;
}

function parseSection(raw:unknown,where:string,context:ResearchContext):ResearchSection{
  const item=recordOf(raw,where);
  return {
    id:stringOf(item.id,`${where}.id`),contextId:stringOf(item.contextId,`${where}.contextId`),
    typeId:optionalString(item.typeId,`${where}.typeId`),label:stringOf(item.label,`${where}.label`),
    description:optionalString(item.description,`${where}.description`),
    order:numberInRange(item.order,`${where}.order`,0,Number.MAX_SAFE_INTEGER),
    parentSectionId:optionalString(item.parentSectionId,`${where}.parentSectionId`),
    membershipIds:item.membershipIds===undefined?[]:stringArray(item.membershipIds,`${where}.membershipIds`),
    pathIds:item.pathIds===undefined?undefined:stringArray(item.pathIds,`${where}.pathIds`),
    coverageGaps:item.coverageGaps===undefined?undefined:stringArray(item.coverageGaps,`${where}.coverageGaps`),
  };
}

function parseMembership(raw:unknown,where:string,context:ResearchContext):ContextMembership{
  const item=recordOf(raw,where);
  const subject=recordOf(item.subject,`${where}.subject`);
  const kind=statusOf(subject.kind,`${where}.subject.kind`,['record','activity','claim'] as const);
  const membership:ContextMembership={
    id:stringOf(item.id,`${where}.id`),contextId:stringOf(item.contextId,`${where}.contextId`),
    sectionId:stringOf(item.sectionId,`${where}.sectionId`),
    subject:{kind,id:stringOf(subject.id,`${where}.subject.id`)},
    role:stringOf(item.role,`${where}.role`),reason:stringOf(item.reason,`${where}.reason`),
    order:numberInRange(item.order,`${where}.order`,0,Number.MAX_SAFE_INTEGER),
    status:statusOf(item.status,`${where}.status`,['proposed','reviewed','rejected'] as const),
    provenance:provenanceOf(item.provenance,`${where}.provenance`),
    addedBy:stringOf(item.addedBy,`${where}.addedBy`),addedAt:stringOf(item.addedAt,`${where}.addedAt`),
  };
  if(membership.contextId!==context.id)fail(`${where}.contextId must match the document context`);
  return membership;
}

function parseClaim(raw:unknown,where:string,context:ResearchContext,refs:ContextReferenceContext|undefined):HistoricalClaim{
  const item=recordOf(raw,where);
  const evidence=recordOf(item.evidence,`${where}.evidence`);
  return {
    id:stringOf(item.id,`${where}.id`),contextId:stringOf(item.contextId,`${where}.contextId`),
    subjectIds:item.subjectIds===undefined?[]:stringArray(item.subjectIds,`${where}.subjectIds`),
    activityIds:item.activityIds===undefined?[]:stringArray(item.activityIds,`${where}.activityIds`),
    statement:stringOf(item.statement,`${where}.statement`),
    evidence:{
      sourceIds:item.evidence===undefined?[]:evidence.sourceIds===undefined?[]:stringArray(evidence.sourceIds,`${where}.evidence.sourceIds`),
      relationIds:item.evidence===undefined?[]:evidence.relationIds===undefined?[]:stringArray(evidence.relationIds,`${where}.evidence.relationIds`),
      note:evidence.note===undefined?undefined:optionalString(evidence.note,`${where}.evidence.note`),
    },
    interpretation:optionalString(item.interpretation,`${where}.interpretation`),
    reviewStatus:statusOf(item.reviewStatus,`${where}.reviewStatus`,['source_claim','catalogued','verified','contested','inference'] as const),
    author:stringOf(item.author,`${where}.author`),createdAt:stringOf(item.createdAt,`${where}.createdAt`),
    provenance:item.provenance===undefined?[]:provenanceOf(item.provenance,`${where}.provenance`),
  };
}

function parseAnchor(raw:unknown,where:string,context:ResearchContext,refs:ContextReferenceContext|undefined,sections:ResearchSection[]):ContextCrossScaleAnchor{
  const item=recordOf(raw,where);
  const subject=recordOf(item.subject,`${where}.subject`);
  const basis=statusOf(item.basis,`${where}.basis`,['historical_relation','researcher_defined','view_navigation'] as const) as AnchorBasis;
  const anchor:ContextCrossScaleAnchor={
    id:stringOf(item.id,`${where}.id`),contextId:stringOf(item.contextId,`${where}.contextId`),
    subject:{kind:statusOf(subject.kind,`${where}.subject.kind`,['record','activity','section'] as const),id:stringOf(subject.id,`${where}.subject.id`)},
    macroRecordId:stringOf(item.macroRecordId,`${where}.macroRecordId`),basis,
    relationIds:item.relationIds===undefined?undefined:stringArray(item.relationIds,`${where}.relationIds`),
    reason:optionalString(item.reason,`${where}.reason`),weight:item.weight===undefined?undefined:numberInRange(item.weight,`${where}.weight`,0,1),
    status:statusOf(item.status,`${where}.status`,['draft','in_review','published'] as const),
    provenance:provenanceOf(item.provenance,`${where}.provenance`),
  };
  if(anchor.contextId!==context.id)fail(`${where}.contextId must match the document context`);
  requireRecord(refs,anchor.macroRecordId,`${where}.macroRecordId`);
  if(anchor.subject.kind==='record'||anchor.subject.kind==='activity')requireRecord(refs,anchor.subject.id,`${where}.subject.id`);
  if(anchor.subject.kind==='section'&&!sections.some(section=>section.id===anchor.subject.id))fail(`${where}.subject section ${anchor.subject.id} does not exist`);
  if(basis==='historical_relation'){
    if(!anchor.relationIds?.length)fail(`${where}.relationIds is required for historical_relation anchors`);
    for(const id of anchor.relationIds??[])requireRelation(refs,id,`${where}.relationIds`);
  }
  if(basis==='researcher_defined'&&!anchor.reason)fail(`${where}.reason is required for researcher_defined anchors`);
  return anchor;
}

function parsePath(raw:unknown,where:string,context:ResearchContext,sections:ResearchSection[],memberships:ContextMembership[]):ResearchPath{
  const item=recordOf(raw,where);
  const steps=arrayOf(item.steps,`${where}.steps`).map((stepRaw,index)=>{
    const step=recordOf(stepRaw,`${where}.steps[${index}]`);
    const sectionId=optionalString(step.sectionId,`${where}.steps[${index}].sectionId`);
    const membershipId=optionalString(step.membershipId,`${where}.steps[${index}].membershipId`);
    if(sectionId&&!sections.some(section=>section.id===sectionId))fail(`${where} step references missing section ${sectionId}`);
    if(membershipId&&!memberships.some(membership=>membership.id===membershipId))fail(`${where} step references missing membership ${membershipId}`);
    if(!sectionId&&!membershipId&&!step.note)fail(`${where} step needs sectionId, membershipId or note`);
    return {sectionId,membershipId,note:optionalString(step.note,`${where}.steps[${index}].note`)};
  });
  return {id:stringOf(item.id,`${where}.id`),contextId:stringOf(item.contextId,`${where}.contextId`),label:stringOf(item.label,`${where}.label`),steps,order:numberInRange(item.order,`${where}.order`,0,Number.MAX_SAFE_INTEGER),provenance:provenanceOf(item.provenance,`${where}.provenance`)};
}

function parseView(raw:unknown,where:string,context:ResearchContext,sections:ResearchSection[]):ContextView{
  const item=recordOf(raw,where);
  const level=statusOf(item.level,`${where}.level`,['topic_overview','activity_view','evidence_view'] as const) as ContextViewLevel;
  const visibleSectionIds=stringArray(item.visibleSectionIds,`${where}.visibleSectionIds`);
  for(const id of visibleSectionIds)if(!sections.some(section=>section.id===id))fail(`${where} references missing section ${id}`);
  return {
    id:stringOf(item.id,`${where}.id`),contextId:stringOf(item.contextId,`${where}.contextId`),label:stringOf(item.label,`${where}.label`),level,
    visibleSectionIds,visibleMembershipIds:item.visibleMembershipIds===undefined?undefined:stringArray(item.visibleMembershipIds,`${where}.visibleMembershipIds`),
    layoutHints:item.layoutHints===undefined?undefined:recordOf(item.layoutHints,`${where}.layoutHints`),
  };
}

export function parseActivityTypeIds(raw:unknown):string[]{
  if(raw===undefined)return [];
  if(!Array.isArray(raw))fail('activityTypeIds must be an array');
  return stringArray(raw,'activityTypeIds');
}


export function parseContextProjectionConfig(raw:unknown):ContextProjectionConfig{
  const record=recordOf(raw,'view.contextProjection');
  const levels=arrayOf(record.levels,'view.contextProjection.levels').map((item,index)=>{
    const where=`view.contextProjection.levels[${index}]`;
    const level=recordOf(item,where);
    const sections=stringChoice(level.sections,`${where}.sections`,['none','headers','all']);
    const memberships=stringChoice(level.memberships,`${where}.memberships`,['none','activities','all']);
    return {
      id:stringOf(level.id,`${where}.id`),label:optionalString(level.label,`${where}.label`),
      minScale:numberInRange(level.minScale,`${where}.minScale`,0,100),maxScale:numberInRange(level.maxScale,`${where}.maxScale`,0,100),
      contextVisible:booleanOf(level.contextVisible,`${where}.contextVisible`),sections,memberships,claims:booleanOf(level.claims,`${where}.claims`),
    } as ContextProjectionLevel;
  });
  if(!levels.length)throw Error('view.contextProjection.levels must not be empty');
  for(const level of levels)if(level.maxScale<=level.minScale)throw Error(`context projection level ${level.id} must have maxScale > minScale`);
  return {levels};
}

function stringChoice<T extends string>(value:unknown,where:string,allowed:readonly T[]):T{
  if(typeof value!=='string'||!allowed.includes(value as T))fail(`${where} must be one of ${allowed.join(', ')}`);
  return value as T;
}
