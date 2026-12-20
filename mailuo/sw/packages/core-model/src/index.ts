export type ID = string;
export type JsonValue = string | number | boolean | null | JsonValue[] | {[key:string]:JsonValue};
export interface FieldSources {format:'mailuo-field-sources';version:1;fields:{fieldId:string;sourceIds:string[]}[];}
export interface RecordEntity {id:ID;typeId:string;schemaVersion:number;fields:Record<string,unknown>;revision?:number;legacy?:unknown;mailuoFieldSources?:FieldSources;mailuoNote?:string;}
/** Versioned authoring state used only by workspaces that explicitly support incomplete relations. */
export interface RelationCompletion {
  format:'mailuo-relation-completion';version:1;status:'incomplete';
  missing:{role:string;minimum:number;actual:number}[];
}
export interface RelationSemantic {
  id:ID;
  relationTypeId:string;
  schemaVersion:number;
  roles:Record<string,ID[]>;
  fields:Record<string,unknown>;
  sourceIds?:ID[];
  legacy?:unknown;
  completion?:RelationCompletion;
}
export interface RelationSemantics {
  format:'mailuo-relation-semantics';
  version:1;
  items:RelationSemantic[];
  sourceRelationIds:ID[];
  /** Opaque data belonging to absorbed relations, keyed by original identity. */
  sourceExtensions?:{sourceRelationId:ID;properties:Record<string,unknown>;collection?:Record<string,unknown>}[];
  fusionSeed:number;
}
export interface RelationEntity {id:ID;typeId:string;schemaVersion:number;roles:Record<string,ID[]>;fields:Record<string,unknown>;revision?:number;legacy?:unknown;mailuoRelationCompletion?:RelationCompletion;mailuoSemantics?:RelationSemantics;}
export interface SourceEntity {id:ID;[key:string]:unknown;}
export interface ShardDescriptor {path:string;kind:'record'|'relation'|'source';count:number;sha256:string;}
export interface DatasetManifest {format:'mailuo-pack';formatVersion:string;id:string;version:string;files:ShardDescriptor[];indexes:{recordId:string};schemas:string[];views:string[];organization?:string[];contexts?:string[];}
export interface PackReader {getRecords():Promise<RecordEntity[]>;getRecord(id:ID):Promise<RecordEntity|null>;getRelations(ids?:ID[]):Promise<RelationEntity[]>;getSources():Promise<SourceEntity[]>;}
export type FieldValueType='string'|'text'|'number'|'boolean'|'date-range'|'enum'|'record-reference'|'source-reference'|'source-reference-list'|'array'|'object'|'quantity';
export interface FieldDefinition {id:string;label?:string;dataType:string;required?:boolean;defaultValue?:unknown;validation?:{min?:number;max?:number;minLength?:number;maxLength?:number;choices?:unknown[]};presentation?:{editorId?:string;rendererId?:string;group?:string;order?:number};}
export interface TypeDefinition {id:string;version:number;label?:string;fields:FieldDefinition[];}
export interface RelationTypeDefinition {id:string;version:number;label?:string;roles:Record<string,{min:number;max?:number;allowedTypes?:string[];label?:string}>;fields:FieldDefinition[];}
export interface OrganizationProvenance {sourceId?:ID;claim?:string;}
export interface OrganizationStep {
  /** Existing record that takes part in this lineage step (event, document, instrument, ...). */
  recordId:ID;
  /** Narrative role inside the lineage; data organisation, not a historical type. */
  role?:string;
  /** Base skeleton relation this step refines (its endpoints are the skeleton nodes). */
  baseRelationId?:ID;
  /** Order along the lineage (ascending). */
  order?:number;
  /** Position along the base edge, 0..1; geometry is still derived by layout. */
  placement?:number;
  /** Relations that justify the step or connect it to evidence. */
  relationIds?:ID[];
  provenance?:OrganizationProvenance[];
  coverageGaps?:string[];
}
export interface OrganizationLineage {
  id:string;
  label?:string;
  /** Skeleton macro records that frame this lineage. */
  skeletonIds:ID[];
  /** Base skeleton relations refined by the steps. */
  baseRelationIds?:ID[];
  steps:OrganizationStep[];
  provenance?:OrganizationProvenance[];
  coverageGaps?:string[];
}
export interface DataOrganization {version:number;lineages:OrganizationLineage[];}

/** Display-semantics bag declared by a domain pack schema (validated by presentation-engine, never historical identity). */
export type PresentationBag=Record<string,unknown>;
export interface DomainSchema {recordTypes:TypeDefinition[];relationTypes:RelationTypeDefinition[];presentation?:PresentationBag;}
export interface GraphSnapshot {records:Map<ID,RecordEntity>;relations:Map<ID,RelationEntity>;sources:Map<ID,SourceEntity>;revision:number;}
export interface ValidationResult {ok:boolean;errors:string[];}
export interface ProjectionContext {focusIds:ID[];zoom:number;viewport:{width:number;height:number};expandedIds:Set<ID>;filters:Record<string,unknown>;}
export interface ProjectedNode {renderId:string;entityId?:ID;kind:'record'|'aggregate'|'portal';memberIds?:ID[];level?:number;}
export interface ProjectedEdge {renderId:string;relationId:string;source:string;target:string;}
export interface GraphProjection {nodes:ProjectedNode[];edges:ProjectedEdge[];hiddenCount?:number;level?:string;}
export interface ProjectionPlugin {id:string;project(records:ReadonlyMap<ID,RecordEntity>,relations:readonly RelationEntity[],context:ProjectionContext):GraphProjection;}

/** Transient author input for an identified projection; this is not a stored view format. */
export interface AuthoredNodeDisplay {id:string;entityId:ID;layerId:string;}
export interface AuthoredRelationBranch {id:string;role:string;participantId:ID;nodeDisplayId:string;semanticId?:ID;}
export interface AuthoredRelationDisplay {
  id:string;relationId:ID;layerId:string;branches:readonly AuthoredRelationBranch[];
  /** Absent follows every assertion, including future ones. An explicit
   * nonempty set pins this appearance even when all current IDs are listed. */
  mailuoVisibleSemanticIds?:readonly ID[];
}
/** Optional, explicitly marked author-view extension; unrelated view fields remain opaque. */
export interface AuthoredLayer {id:string;name:string;visible:boolean;
  /** Explicit author choice; absent means a legacy layer interpreted from saved positions. */
  mailuoLayoutMode?:'auto'|'manual';}
export interface AuthoredViewNodeDisplay extends AuthoredNodeDisplay {
  position?:{x:number;y:number};fixed?:boolean;
  /** Local to a single layer of this view. This is a display ID, never a record or relation ID. */
  mailuoParentDisplayId?:string;
  /** Preferred side for a first-level topic branch in automatic layout; absent uses legacy ordering. */
  mailuoTopicSide?:'left'|'right';
  /** Suppress descendant displays in this view without deleting them or their relationships. */
  mailuoCollapsed?:boolean;
}
/** A transition between concrete displays in one view. */
export interface AuthoredLayerTransition {
  id:string;
  upperNodeDisplayId:string;
  lowerNodeDisplayId:string;
}
export interface AuthoredDisplayConfig {
  format:'mailuo-authored-display';version:1;
  layers:readonly AuthoredLayer[];
  nodeDisplays:readonly AuthoredViewNodeDisplay[];
  relationDisplays:readonly AuthoredRelationDisplay[];
  transitions?:readonly AuthoredLayerTransition[];
}
export type AuthoredLabelStage='overview'|'detail'|'selected';
export interface AuthoredLabelField {fieldId:string;fallback?:string;}
export interface AuthoredLabelSpec {fields:readonly AuthoredLabelField[];separator?:string;fallback?:string;}
/** Linear, clamped numeric mapping to screen CSS pixels; missing/non-finite inputs use fallback. */
export interface AuthoredWidthMapping {fieldId:string;domain:readonly [number,number];rangePx:readonly [number,number];fallback:number;}
/** Role endpoints describe arrow presentation only; they do not assert historical causality. */
export type AuthoredDirection='none'|{fromRole:string;toRole:string};
export interface AuthoredEdgeStyle {
  /** widthPx is in screen CSS pixels and does not scale with canvas zoom. */
  line?:'solid'|'dashed'|'dotted';widthPx?:number|AuthoredWidthMapping;color?:string;
  /** Absolute HSL lightness and separate alpha, both in [0,1]. Colours use #RRGGBB. */
  lightness?:number;opacity?:number;
  name?:string;direction?:AuthoredDirection;roleLabels?:boolean;
}
export interface AuthoredNodeStyle {
  shape?:'circle'|'square'|'diamond'|'triangle';fill?:string;stroke?:string;
  labels?:Partial<Record<AuthoredLabelStage,AuthoredLabelSpec>>;
}
/** Match all supplied selectors; field equality requires a present, scalar field value. */
export interface AuthoredStyleMatch {layerId?:string;typeId?:string;field?:{fieldId:string;equals:string|number|boolean|null};}
/** Lower priority applies first; ties follow author array order, with later rules winning. */
export interface AuthoredStyleRule<T> {id:string;priority:number;match:AuthoredStyleMatch;style:T;}
export interface AuthoredStyleLayer<T> {layerId:string;style:T;}
export interface AuthoredEdgeDisplayStyle {displayId:string;style?:AuthoredEdgeStyle;branches?:readonly {branchId:string;style:AuthoredEdgeStyle}[];}
export interface AuthoredNodeDisplayStyle {nodeDisplayId:string;style:AuthoredNodeStyle;}
/** Each property resolves view default -> layer -> matching rules -> display -> branch. */
export interface AuthoredStylesConfig {
  format:'mailuo-authored-styles';version:1;
  edge?:{defaults?:AuthoredEdgeStyle;layers?:readonly AuthoredStyleLayer<AuthoredEdgeStyle>[];
    rules?:readonly AuthoredStyleRule<AuthoredEdgeStyle>[];displays?:readonly AuthoredEdgeDisplayStyle[];};
  node?:{defaults?:AuthoredNodeStyle;layers?:readonly AuthoredStyleLayer<AuthoredNodeStyle>[];
    rules?:readonly AuthoredStyleRule<AuthoredNodeStyle>[];displays?:readonly AuthoredNodeDisplayStyle[];};
}
/** Branch IDs are scoped to a display, and display IDs are scoped to the input view. */
export interface DisplayTarget {displayId:string;branchId?:string;}
/** Override payload is opaque: the projector only checks its target. */
export interface DisplayOverride extends DisplayTarget {[key:string]:unknown;}
export interface AuthoredDisplayProjectionInput {
  viewId:string;
  records:ReadonlyMap<ID,RecordEntity>;
  relations:ReadonlyMap<ID,RelationEntity>;
  nodeDisplays:readonly AuthoredNodeDisplay[];
  relationDisplays:readonly AuthoredRelationDisplay[];
  /** Visibility filters do not invalidate targets or overrides. Omission means visible. */
  visibleNodeDisplayIds?:ReadonlySet<string>;
  visibleRelationDisplayIds?:ReadonlySet<string>;
  overrides?:readonly DisplayOverride[];
  /** Carry a previous result's invalidations to require explicit reattachment after restoration. */
  invalidatedTargets?:readonly DisplayTarget[];
}
export type DisplayProjectionIssueReason=
  |'display-missing'|'relation-missing'|'branch-missing'|'role-missing'|'participant-removed'
  |'ambiguous-participant'|'node-display-missing'|'node-display-mismatch'|'record-missing'
  |'semantic-missing'|'requires-reattachment';
export interface DisplayProjectionIssue extends DisplayTarget {
  reason:DisplayProjectionIssueReason;
  relationId?:ID;
  role?:string;
  participantId?:ID;
  nodeDisplayId?:string;
}
export interface OrphanedDisplayOverride extends DisplayTarget {overrideIndex:number;reason:DisplayProjectionIssueReason;}
export interface ProjectedAuthoredNode extends ProjectedNode {
  kind:'record';entityId:ID;viewId:string;layerId:string;nodeDisplayId:string;
}
export interface ProjectedAuthoredHub extends ProjectedNode {
  kind:'aggregate';viewId:string;layerId:string;displayId:string;relationId:ID;memberRenderIds:string[];
}
export interface ProjectedAuthoredBranch extends ProjectedEdge {
  viewId:string;layerId:string;displayId:string;branchId:string;role:string;participantId:ID;nodeDisplayId:string;semanticId?:ID;
  /** Shared by the projected branches of this appearance only. */
  visibleSemanticIds?:readonly ID[];
  /** Transient projection state; omitted when all participants of this display are visible. */
  partial?:{missing:{role:string;participantId:ID}[]};
}
export interface AuthoredGraphProjection extends GraphProjection {
  nodes:(ProjectedAuthoredNode|ProjectedAuthoredHub)[];
  edges:ProjectedAuthoredBranch[];
  issues:DisplayProjectionIssue[];
  /** Indexes point back to the original, unchanged override collection. */
  orphanedOverrides:OrphanedDisplayOverride[];
  invalidatedTargets:DisplayTarget[];
}
export interface ViewDefinition {id:string;positions:Record<string,{x:number;y:number}>;[key:string]:unknown;}
export interface RevisionEntry {id:string;revision:number;commandType:string;changedIds:string[];at:string;}

export * from './relation-semantics.js';
