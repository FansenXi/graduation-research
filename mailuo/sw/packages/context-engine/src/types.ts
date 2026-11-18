import type {ID, RelationEntity} from '../../core-model/src/index.js';

/** Research context is an independent, versioned resource; it never copies historical records. */
export interface ResearchContext {
  id: string;
  /** Context type declared by the context schema; custom types are allowed. */
  typeId: string;
  label: string;
  description?: string;
  scope?: {timeRange?: string; regions?: string[]; keywords?: string[]};
  /** Primary knowledge objects of this context. */
  focusRecordIds: ID[];
  /** Historical activity record ids (activity types declared by the domain schema). */
  activityRecordIds: ID[];
  claimIds: string[];
  sourceIds: ID[];
  sectionIds: string[];
  pathIds: string[];
  anchorIds: string[];
  viewIds: string[];
  /** Macro skeleton objects this context attaches to (at least two by contract). */
  macroAnchorIds: ID[];
  status: 'draft' | 'in_review' | 'published';
  author: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  revisionHistory: ContextRevision[];
  provenance?: ProvenanceRef[];
  coverageGaps?: string[];
}

export interface ContextRevision {
  revision: number;
  author: string;
  at: string;
  summary: string;
  ops: number;
}

export interface ResearchSection {
  id: string;
  contextId: string;
  /** Custom section type; the kernel must not hardcode domain names such as 制造/讨论/通信/观测. */
  typeId?: string;
  label: string;
  description?: string;
  order: number;
  parentSectionId?: string;
  membershipIds: string[];
  pathIds?: string[];
  coverageGaps?: string[];
}

export type MembershipSubjectKind = 'record' | 'activity' | 'claim';

/** An editorial unit that explains a research process using existing members and claims. */
export interface ResearchEpisode {
  id: string;
  sectionId: string;
  label: string;
  question: string;
  membershipIds: string[];
  claimIds: string[];
}

export interface ContextMembership {
  id: string;
  contextId: string;
  sectionId: string;
  subject: {kind: MembershipSubjectKind; id: string};
  /** Reading/narrative role inside this context, not a historical type. */
  role: string;
  reason: string;
  order: number;
  status: 'proposed' | 'reviewed' | 'rejected';
  provenance: ProvenanceRef[];
  addedBy: string;
  addedAt: string;
}

export type AnchorBasis = 'historical_relation' | 'researcher_defined' | 'view_navigation';

export interface ContextCrossScaleAnchor {
  id: string;
  contextId: string;
  subject: {kind: 'record' | 'activity' | 'section'; id: string};
  macroRecordId: ID;
  basis: AnchorBasis;
  /** For historical_relation, each relation must connect the record or activity subject to the macro object. */
  relationIds?: ID[];
  /** Required for researcher_defined. */
  reason?: string;
  /** Ordering hint only; never a historical association strength. */
  weight?: number;
  status: 'draft' | 'in_review' | 'published';
  provenance: ProvenanceRef[];
}

export interface ResearchPath {
  id: string;
  contextId: string;
  label: string;
  steps: {sectionId?: string; membershipId?: string; note?: string}[];
  order: number;
  provenance: ProvenanceRef[];
}

export type ContextViewLevel = 'topic_overview' | 'activity_view' | 'evidence_view';

export interface ContextView {
  id: string;
  contextId: string;
  label: string;
  level: ContextViewLevel;
  visibleSectionIds: string[];
  visibleMembershipIds?: string[];
  /** Presentation hints only; coordinates stay in view/layout resources. */
  layoutHints?: Record<string, unknown>;
}

export type ProvenanceKind = 'source' | 'relation' | 'anchor' | 'editorial';

export interface ProvenanceRef {
  kind: ProvenanceKind;
  id?: string;
  note?: string;
}

export type ClaimReviewStatus = 'source_claim' | 'catalogued' | 'verified' | 'contested' | 'inference';

/** A checkable historical claim; evidence references are stable ids, not copied text. */
export interface HistoricalClaim {
  id: string;
  contextId: string;
  subjectIds: ID[];
  activityIds: ID[];
  statement: string;
  evidence: {sourceIds: ID[]; relationIds: ID[]; note?: string};
  interpretation?: string;
  reviewStatus: ClaimReviewStatus;
  author: string;
  createdAt: string;
  provenance: ProvenanceRef[];
}

/** One independent context resource file. */
export interface ResearchContextDocument {
  format: 'mailuo-research-context';
  formatVersion: '0.1';
  context: ResearchContext;
  sections: ResearchSection[];
  memberships: ContextMembership[];
  anchors: ContextCrossScaleAnchor[];
  paths: ResearchPath[];
  views: ContextView[];
  claims: HistoricalClaim[];
  episodes?: ResearchEpisode[];
}

export interface ContextReferenceContext {
  recordIds: ReadonlySet<string>;
  relations: ReadonlyMap<ID, Pick<RelationEntity, 'roles'>>;
  sourceIds: ReadonlySet<string>;
}

export interface ContextProjectionLevel {
  id: string;
  label?: string;
  minScale: number;
  maxScale: number;
  contextVisible: boolean;
  sections: 'none' | 'headers' | 'all';
  memberships: 'none' | 'activities' | 'all';
  claims: boolean;
}

export interface ContextProjectionConfig {
  levels: ContextProjectionLevel[];
}

export interface ProjectedContextSection {
  id: string;
  label: string;
  order: number;
  membershipIds: string[];
}

export interface ContextProjectionState {
  contextId: string;
  levelId: string;
  contextVisible: boolean;
  sections: ProjectedContextSection[];
  visibleMembershipIds: string[];
  macroAnchorIds: ID[];
  claims: HistoricalClaim[];
  focusPath: {sectionId?: string; membershipId?: string; label: string}[];
  scale: number;
}

export interface MacroRegionDecision {
  macroIds: ID[];
  primaryMacroId?: ID;
  basis: AnchorBasis | 'context_macro_anchor';
  evidence: string[];
}

export interface HistoricalActivity {
  recordId: ID;
  typeId: string;
  participants: {role: string; recordIds: ID[]}[];
  inputs: ID[];
  outputs: ID[];
  sourceIds: ID[];
  timeHint?: string;
}

export interface ActivityIndex {
  activityTypeIds: ReadonlySet<string>;
  byRecordId: ReadonlyMap<ID, HistoricalActivity>;
}

export interface ContextIndex {
  byContextId: ReadonlyMap<string, ResearchContextDocument>;
  /** The same record/activity/claim may belong to many contexts; this does not copy it. */
  byRecordId: ReadonlyMap<ID, string[]>;
  bySectionId: ReadonlyMap<string, {document: ResearchContextDocument; section: ResearchSection}>;
  byMembershipId: ReadonlyMap<string, {document: ResearchContextDocument; membership: ContextMembership}>;
}
