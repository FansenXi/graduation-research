import type {ID, RecordEntity, RelationEntity} from '../../core-model/src/index.js';

/**
 * Display-semantics contract between data, schema, view and frontends.
 *
 * Nothing here changes historical facts: field roles say *where* a renderer reads a display value,
 * evidence policy maps already-stored review/relation statuses to visual weight or line style, and
 * tone/type maps only name existing schema types and visual tones. Missing configuration always
 * falls back to the pre-contract behaviour, so old packs and old view JSON keep working.
 */

/** Where display values come from. Historical records themselves are never rewritten. */
export interface FieldRoles {
  /** Record field used as the node label (default legacy: `name`). */
  label:string;
  /** Record field used as a historical date hint (default legacy: `date_hint`). */
  date:string;
  /** Record field used as the semantic tier/granularity (default legacy: `tier`). */
  tier:string;
  /** Record field used to scope the research level (empty = no scope policy). */
  scope:string;
  /** Record field carrying the evidence/review status (default legacy: `review`). */
  evidenceStatus:string;
  /** Optional record field whose value is displayed as the type label (empty = no field). */
  typeLabel:string;
}

/** Map already-stored evidence statuses to rendering policy. Never asserts evidence strength. */
export interface EvidencePolicy {
  /** Relation field carrying relation evidence status (default legacy: `status`). */
  relationStatusField:string;
  /** Review status -> node coverage weight 0..1 used for visual size/opacity hints. */
  reviewWeightByStatus:Record<string,number>;
  /** Weight for statuses not listed in `reviewWeightByStatus`. */
  defaultReviewWeight:number;
  /** Relation statuses rendered with the dashed evidence line style. */
  dashedStatuses:string[];
  /** Evidence status -> display label (for example archival metadata); empty means no extra label. */
  statusLabels:Record<string,string>;
}

/**
 * Declarative skeleton-edge expansion: instead of the direct macro relation A—B the detail layer
 * can later render A—a—b—…—B. This round only parses, validates and exposes the configuration;
 * it does not change the rendered scene yet.
 */
export interface ConnectionExpansionConfig {
  /** Stable view-policy id (unique inside one view). */
  id:string;
  label?:string;
  /** Macro skeleton relation being expanded (disambiguates pairs with several relations). */
  baseRelationId:ID;
  /** Macro record where the expanded path enters. */
  entryRecordId:ID;
  /** Macro record where the expanded path exits. */
  exitRecordId:ID;
  /** Relations forming the walkable detail path: entryRecordId -> spine[0] -> … -> spine[n] -> exitRecordId. */
  detailRelationIds:ID[];
  /** Detail-tier records on the path; `detailRelationIds` must contain `spineRecordIds.length + 1` relations. */
  spineRecordIds:ID[];
  /** Semantic zoom at which the expanded path opens. */
  enterScale:number;
  /** Semantic zoom at which the expanded path collapses again (must be below `enterScale`). */
  exitScale:number;
  /** Where this navigation policy comes from (for review/audit only). */
  provenance?:string;
  /** Known data gaps that keep this expansion incomplete; policy metadata, not historical claims. */
  coverageGaps?:string[];
}

/** Resolved presentation policy for one schema + view pair. */
export interface OrganizationViewConfig {
  /** Lineages this view is allowed to display (data organisation ids). */
  lineageIds?:string[];
  /** Optional default lineage; absent means the view starts without a lineage overlay. */
  defaultLineageId?:string;
  /** Presentation plane for lineage steps (geometry decision, not organization). */
  planeDepth?:number;
  skeletonEmphasis?:number;
  /** Target overview-layer weight while the lineage is displayed (presentation reading policy). */
  skeletonLayerWeight?:number;
  anchorLineOpacity?:number;
}

export interface PresentationConfig {
  version:number;
  fieldRoles:FieldRoles;
  /** Record type id -> display label (schema-declared labels win; the view fills in the rest). */
  typeLabels:Record<string,string>;
  evidencePolicy:EvidencePolicy;
  /** Visual tone -> colour token path (resolved by the frontend token table) or `#rrggbb` hex. */
  toneColors:Record<string,string>;
  connectionExpansions:ConnectionExpansionConfig[];
  /** Generic config for rendering data-level organization lineages (no domain ids in the frontend). */
  organizationView?:OrganizationViewConfig;
}

export interface ExpansionValidationContext {
  records:ReadonlyMap<ID,RecordEntity>;
  relations:readonly RelationEntity[];
  /** Optional tier policy: entry/exit must be overview records and spine records detail records. */
  tiers?:{granularityField:string;overviewTiers:string[];detailTiers:string[]};
}
