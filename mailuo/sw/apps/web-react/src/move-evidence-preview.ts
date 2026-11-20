import type {RelationEntity,RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import type {CitationEntity} from '../../../packages/citation-engine/src/index.js';
import type {ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import {collectRelationEvidence} from './RelationDetails';

export interface MoveRelationEvidence {
  sources:{id:string;name:string}[];
  citations:{id:string;sourceName:string;versionId:string;pageId:string;status:CitationEntity['status']}[];
  citationState:'available'|'unavailable'|'error';
}

/** List existing evidence without treating an unexamined citation as verified. */
export function moveRelationEvidence(input:{relation:RelationEntity;type?:RelationTypeDefinition;
  contexts:ResearchContextDocument[];citations?:readonly CitationEntity[];citationError?:string;
  sourceName:(id:string)=>string|undefined}):MoveRelationEvidence {
  const sourceName=(id:string)=>input.sourceName(id)||'找不到原来源';
  const direct=collectRelationEvidence(input.relation,input.type,input.contexts);
  return {
    sources:[...direct.sourceIds].map(id=>({id,name:sourceName(id)})),
    citations:(input.citations??[]).filter(citation=>citation.target.kind==='relation'&&citation.target.id===input.relation.id)
      .map(citation=>({id:citation.id,sourceName:sourceName(citation.locator.sourceId),versionId:citation.locator.versionId,
        pageId:citation.locator.pageId,status:citation.status})),
    citationState:input.citationError?'error':input.citations?'available':'unavailable',
  };
}
