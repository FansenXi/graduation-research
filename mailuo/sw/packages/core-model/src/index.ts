export type ID = string;
export type JsonValue = string | number | boolean | null | JsonValue[] | {[key:string]:JsonValue};
export interface RecordEntity {id:ID;typeId:string;schemaVersion:number;fields:Record<string,unknown>;revision?:number;legacy?:unknown;}
export interface RelationEntity {id:ID;typeId:string;schemaVersion:number;roles:Record<string,ID[]>;fields:Record<string,unknown>;revision?:number;legacy?:unknown;}
export interface SourceEntity {id:ID;[key:string]:unknown;}
export interface ShardDescriptor {path:string;kind:'record'|'relation'|'source';count:number;sha256:string;}
export interface DatasetManifest {format:'mailuo-pack';formatVersion:string;id:string;version:string;files:ShardDescriptor[];indexes:{recordId:string};schemas:string[];views:string[];organization?:string[];contexts?:string[];}
export interface PackReader {getRecords():Promise<RecordEntity[]>;getRecord(id:ID):Promise<RecordEntity|null>;getRelations(ids?:ID[]):Promise<RelationEntity[]>;getSources():Promise<SourceEntity[]>;}
export type FieldValueType='string'|'text'|'number'|'boolean'|'date-range'|'enum'|'record-reference'|'source-reference'|'array'|'object'|'quantity';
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
export interface AuthoredRelationBranch {id:string;role:string;participantId:ID;nodeDisplayId:string;}
export interface AuthoredRelationDisplay {id:string;relationId:ID;layerId:string;branches:readonly AuthoredRelationBranch[];}
/** Optional, explicitly marked author-view extension; unrelated view fields remain opaque. */
export interface AuthoredLayer {id:string;name:string;visible:boolean;}
export interface AuthoredViewNodeDisplay extends AuthoredNodeDisplay {position?:{x:number;y:number};fixed?:boolean;}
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
  |'requires-reattachment';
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
  viewId:string;layerId:string;displayId:string;branchId:string;role:string;participantId:ID;nodeDisplayId:string;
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
