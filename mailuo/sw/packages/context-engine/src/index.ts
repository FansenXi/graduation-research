export * from './types.js';
export {parseResearchContextDocument, parseResearchContextDocuments, parseResearchContextVersion, parseActivityTypeIds, parseContextProjectionConfig} from './validation.js';
export {buildActivityIndex, activityOf} from './activity.js';
export {buildRelationIndex, levelForScale, projectContextAtScale, resolveMacroRegion} from './projection.js';
export {ContextEditor, type ContextEditOp} from './editor.js';

import type {ResearchContextDocument, ContextIndex} from './types.js';

/** Build indexes from authoritative context resources; indexes are disposable, never hand-edited. */
export function buildContextIndex(documents:readonly ResearchContextDocument[]):ContextIndex{
  const byContextId=new Map<string,ResearchContextDocument>();
  const byRecordId=new Map<string,string[]>();
  const bySectionId=new Map<string,{document:ResearchContextDocument;section:ResearchContextDocument['sections'][number]}>();
  const byMembershipId=new Map<string,{document:ResearchContextDocument;membership:ResearchContextDocument['memberships'][number]}>();
  for(const document of documents){
    byContextId.set(document.context.id,document);
    const recordIds=new Set<string>([
      ...document.context.focusRecordIds,...document.context.activityRecordIds,...document.context.macroAnchorIds,
      ...document.memberships.map(membership=>membership.subject.id),
    ]);
    for(const recordId of recordIds){
      const bucket=byRecordId.get(recordId)??[];
      bucket.push(document.context.id);byRecordId.set(recordId,bucket);
    }
    for(const section of document.sections)bySectionId.set(section.id,{document,section});
    for(const membership of document.memberships)byMembershipId.set(membership.id,{document,membership});
  }
  return {byContextId,byRecordId,bySectionId,byMembershipId};
}
