import type {DomainSchema, ID, RecordEntity, RelationEntity, ViewDefinition} from '../../core-model/src/index.js';
import type {
  ConnectionExpansionConfig, EvidencePolicy, ExpansionValidationContext, FieldRoles, OrganizationViewConfig, PresentationConfig,
} from './types.js';
export * from './types.js';
export * from './authored-styles.js';

/**
 * Parse, validate and resolve the presentation-semantics contract.
 *
 * Sources, in precedence order:
 *   1. `view.presentation` — pack/view display policy (this file's primary input);
 *   2. `schema.presentation` + record type labels — domain-level display declarations;
 *   3. legacy renderer defaults — the pre-contract hardcoded behaviour, used when nothing is declared.
 *
 * An explicitly provided but invalid configuration fails loudly (same style as spatial config parsing);
 * missing configuration never throws and resolves to the legacy defaults.
 */

export const DEFAULT_FIELD_ROLES:Readonly<FieldRoles>={label:'name',date:'date_hint',tier:'tier',scope:'',evidenceStatus:'review',typeLabel:''};
export const DEFAULT_REVIEW_WEIGHT_BY_STATUS:Readonly<Record<string,number>>={candidate:.55,archival_metadata:.8,catalogued:1,verified:1};
export const DEFAULT_REVIEW_WEIGHT=.7;
export const DEFAULT_RELATION_STATUS_FIELD='status';
export const DEFAULT_DASHED_STATUSES:readonly string[]=['candidate','inference','contested','source_claim'];
export const DEFAULT_STATUS_LABELS:Readonly<Record<string,string>>={archival_metadata:'档案元数据'};

const isRecord=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);

function recordOf(value:unknown,label:string):Record<string,unknown> {
  if(!isRecord(value))throw Error(`${label} must be an object`);
  return value;
}

function nonEmptyString(value:unknown,label:string):string {
  if(typeof value!=='string'||!value.trim())throw Error(`${label} must be a non-empty string`);
  return value;
}

function stringRecord(value:unknown,label:string,allowEmptyValue=false):Record<string,string> {
  const raw=recordOf(value,label);
  const output:Record<string,string>={};
  for(const [key,entry] of Object.entries(raw)){
    if(!key.trim())throw Error(`${label} keys must be non-empty`);
    if(allowEmptyValue){if(typeof entry!=='string')throw Error(`${label}.${key} must be a string`);}
    else nonEmptyString(entry,`${label}.${key}`);
    output[key]=entry as string;
  }
  return output;
}

function finiteNumber(value:unknown,label:string,min?:number,max?:number):number {
  if(typeof value!=='number'||!Number.isFinite(value))throw Error(`${label} must be a finite number`);
  if(min!==undefined&&value<min)throw Error(`${label} must be >= ${min}`);
  if(max!==undefined&&value>max)throw Error(`${label} must be <= ${max}`);
  return value;
}

function stringArray(value:unknown,label:string,options:{nonEmpty?:boolean;unique?:boolean}={}):string[] {
  if(!Array.isArray(value))throw Error(`${label} must be an array`);
  const output=value.map((entry,index)=>nonEmptyString(entry,`${label}[${index}]`));
  if(options.nonEmpty===true&&!output.length)throw Error(`${label} must list at least one entry`);
  if(options.unique===true&&new Set(output).size!==output.length)throw Error(`${label} must not repeat entries`);
  return output;
}

const COLOR_HEX=/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const COLOR_TOKEN=/^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/;
/** Colour values are opaque token paths (`edge.drilldown`) or hex literals; the frontend resolves tokens. */
export function isColorSpec(value:unknown):boolean {
  return typeof value==='string'&&(COLOR_HEX.test(value)||COLOR_TOKEN.test(value));
}

function parseFieldRoles(raw:unknown,label:string):Partial<FieldRoles> {
  const declared=recordOf(raw,label);
  const output:Partial<FieldRoles>={};
  for(const key of ['label','date'] as const){
    if(declared[key]!==undefined)output[key]=nonEmptyString(declared[key],`${label}.${key}`);
  }
  // Contract doc (docs/3d/06) names granularity/recordEvidenceStatus; V1 implementation names
  // tier/evidenceStatus. Accept both spellings so either declaration style resolves.
  const alias=(canonical:keyof FieldRoles,aliasName:string)=>{
    const canonicalValue=declared[canonical],aliasValue=declared[aliasName];
    if(canonicalValue!==undefined&&aliasValue!==undefined&&canonicalValue!==aliasValue)throw Error(`${label} declares both ${canonical} and ${aliasName} with different values`);
    const value=canonicalValue??aliasValue;
    if(value!==undefined)output[canonical]=nonEmptyString(value,`${label}.${canonical}`);
  };
  alias('tier','granularity');
  alias('evidenceStatus','recordEvidenceStatus');
  for(const key of ['scope','typeLabel'] as const){
    if(declared[key]!==undefined){
      if(typeof declared[key]!=='string')throw Error(`${label}.${key} must be a string`);
      output[key]=declared[key] as string;
    }
  }
  return output;
}

function parseTypeLabels(raw:unknown,label:string):Record<string,string> {
  return stringRecord(raw,label);
}

function parseToneColors(raw:unknown,label:string):Record<string,string> {
  const declared=recordOf(raw,label);
  const output:Record<string,string>={};
  for(const [tone,color] of Object.entries(declared)){
    if(!tone.trim())throw Error(`${label} tones must be non-empty`);
    if(!isColorSpec(color))throw Error(`${label}.${tone} must be a colour token path or #hex value`);
    output[tone]=color as string;
  }
  return output;
}

function parseEvidencePolicy(raw:unknown,label:string):Partial<EvidencePolicy> {
  const declared=recordOf(raw,label);
  const output:Partial<EvidencePolicy>={};
  if(declared.relationStatusField!==undefined)output.relationStatusField=nonEmptyString(declared.relationStatusField,`${label}.relationStatusField`);
  if(declared.reviewWeightByStatus!==undefined){
    const weights=recordOf(declared.reviewWeightByStatus,`${label}.reviewWeightByStatus`);
    const outputWeights:Record<string,number>={};
    for(const [status,weight] of Object.entries(weights)){
      if(!status.trim())throw Error(`${label}.reviewWeightByStatus statuses must be non-empty`);
      outputWeights[status]=finiteNumber(weight,`${label}.reviewWeightByStatus.${status}`,0,1);
    }
    output.reviewWeightByStatus=outputWeights;
  }
  if(declared.defaultReviewWeight!==undefined)output.defaultReviewWeight=finiteNumber(declared.defaultReviewWeight,`${label}.defaultReviewWeight`,0,1);
  if(declared.dashedStatuses!==undefined)output.dashedStatuses=stringArray(declared.dashedStatuses,`${label}.dashedStatuses`,{unique:true});
  if(declared.statusLabels!==undefined)output.statusLabels=stringRecord(declared.statusLabels,`${label}.statusLabels`);
  return output;
}

/** Structural validation for `connectionExpansions`; reference validation happens in `validateConnectionExpansions`. */
export function parseConnectionExpansions(raw:unknown,label='view.presentation.connectionExpansions'):ConnectionExpansionConfig[] {
  if(raw===undefined)return [];
  if(!Array.isArray(raw))throw Error(`${label} must be an array`);
  const seen=new Set<string>();
  return raw.map((entry,index)=>{
    const where=`${label}[${index}]`;
    const declared=recordOf(entry,where);
    const id=nonEmptyString(declared.id,`${where}.id`);
    if(seen.has(id))throw Error(`${label} duplicate id ${id}`);
    seen.add(id);
    const baseRelationId=nonEmptyString(declared.baseRelationId,`${where}.baseRelationId`);
    const entryRecordId=nonEmptyString(declared.entryRecordId,`${where}.entryRecordId`);
    const exitRecordId=nonEmptyString(declared.exitRecordId,`${where}.exitRecordId`);
    if(entryRecordId===exitRecordId)throw Error(`${where} entryRecordId and exitRecordId must differ`);
    const spineRecordIds=stringArray(declared.spineRecordIds,`${where}.spineRecordIds`,{nonEmpty:true,unique:true});
    const detailRelationIds=stringArray(declared.detailRelationIds,`${where}.detailRelationIds`,{nonEmpty:true});
    if(spineRecordIds.includes(entryRecordId)||spineRecordIds.includes(exitRecordId))throw Error(`${where} spineRecordIds must not repeat entry/exit records`);
    if(detailRelationIds.length!==spineRecordIds.length+1)throw Error(`${where}.detailRelationIds must contain spineRecordIds.length + 1 relations`);
    if(detailRelationIds.includes(baseRelationId))throw Error(`${where}.detailRelationIds must not reuse baseRelationId`);
    const enterScale=finiteNumber(declared.enterScale,`${where}.enterScale`,0);
    const exitScale=finiteNumber(declared.exitScale,`${where}.exitScale`,0);
    if(!(exitScale<enterScale))throw Error(`${where}.exitScale must be smaller than enterScale`);
    return {
      id,
      label:declared.label===undefined?undefined:nonEmptyString(declared.label,`${where}.label`),
      baseRelationId,entryRecordId,exitRecordId,
      detailRelationIds,spineRecordIds,enterScale,exitScale,
      provenance:declared.provenance===undefined?undefined:nonEmptyString(declared.provenance,`${where}.provenance`),
      coverageGaps:declared.coverageGaps===undefined?undefined:stringArray(declared.coverageGaps,`${where}.coverageGaps`),
    };
  });
}

export interface ParsedSchemaPresentation {fieldRoles:Partial<FieldRoles>;typeLabels:Record<string,string>;}

/** Read `schema.presentation` plus the standard `recordTypes[].label` display declarations. */
export function parseSchemaPresentation(schema:DomainSchema|undefined):ParsedSchemaPresentation {
  const declared:Record<string,unknown>={};
  if(schema?.presentation!==undefined)Object.assign(declared,recordOf(schema.presentation,'schema.presentation'));
  const fieldRoles=declared.fieldRoles===undefined?{}:parseFieldRoles(declared.fieldRoles,'schema.presentation.fieldRoles');
  const typeLabels:Record<string,string>={};
  if(declared.typeLabels!==undefined)Object.assign(typeLabels,parseTypeLabels(declared.typeLabels,'schema.presentation.typeLabels'));
  // Standard schema display declarations stay authoritative for type labels.
  for(const type of schema?.recordTypes??[]){if(typeof type.label==='string'&&type.label.trim())typeLabels[type.id]=type.label;}
  return {fieldRoles,typeLabels};
}

export interface ParsedViewPresentation {
  version?:number;
  fieldRoles:Partial<FieldRoles>;
  evidencePolicy:Partial<EvidencePolicy>;
  typeLabels:Record<string,string>;
  toneColors:Record<string,string>;
  connectionExpansions:ConnectionExpansionConfig[];
  organizationView?:OrganizationViewConfig;
}

const emptyViewPresentation=():ParsedViewPresentation=>({fieldRoles:{},evidencePolicy:{},typeLabels:{},toneColors:{},connectionExpansions:[]});

function parseOrganizationView(raw:unknown):OrganizationViewConfig {
  const record=recordOf(raw,'view.presentation.organizationView');
  const output:OrganizationViewConfig={};
  if(record.lineageIds!==undefined){
    if(!Array.isArray(record.lineageIds))throw Error('view.presentation.organizationView.lineageIds must be an array');
    output.lineageIds=record.lineageIds.map(value=>nonEmptyString(value,'view.presentation.organizationView.lineageIds[]'));
  }
  if(record.defaultLineageId!==undefined)output.defaultLineageId=nonEmptyString(record.defaultLineageId,'view.presentation.organizationView.defaultLineageId');
  if(record.planeDepth!==undefined){if(typeof record.planeDepth!=='number'||!Number.isFinite(record.planeDepth))throw Error('view.presentation.organizationView.planeDepth must be a finite number');output.planeDepth=record.planeDepth;}
  if(record.skeletonEmphasis!==undefined){if(typeof record.skeletonEmphasis!=='number'||record.skeletonEmphasis<0||record.skeletonEmphasis>1)throw Error('view.presentation.organizationView.skeletonEmphasis must be within 0..1');output.skeletonEmphasis=record.skeletonEmphasis;}
  if(record.skeletonLayerWeight!==undefined){if(typeof record.skeletonLayerWeight!=='number'||record.skeletonLayerWeight<0||record.skeletonLayerWeight>1)throw Error('view.presentation.organizationView.skeletonLayerWeight must be within 0..1');output.skeletonLayerWeight=record.skeletonLayerWeight;}
  if(record.anchorLineOpacity!==undefined){if(typeof record.anchorLineOpacity!=='number'||record.anchorLineOpacity<0||record.anchorLineOpacity>1)throw Error('view.presentation.organizationView.anchorLineOpacity must be within 0..1');output.anchorLineOpacity=record.anchorLineOpacity;}
  return output;
}

/** Parse `view.presentation` plus the top-level `view.connectionExpansions`; malformed policy fails loudly. */
export function parseViewPresentation(view:ViewDefinition|undefined):ParsedViewPresentation {
  const raw=view?.presentation;
  const declared:Record<string,unknown>=raw===undefined?{}:recordOf(raw,'view.presentation');
  const output:ParsedViewPresentation={...emptyViewPresentation()};
  if(declared.version!==undefined){
    if(typeof declared.version!=='number'||!Number.isInteger(declared.version)||declared.version<1)throw Error('view.presentation.version must be a positive integer');
    output.version=declared.version;
  }
  output.fieldRoles=declared.fieldRoles===undefined?{}:parseFieldRoles(declared.fieldRoles,'view.presentation.fieldRoles');
  output.evidencePolicy=declared.evidencePolicy===undefined?{}:parseEvidencePolicy(declared.evidencePolicy,'view.presentation.evidencePolicy');
  // Contract doc names this role relationEvidenceStatus; map it onto the relation evidence policy.
  const relationStatusRole=declared.fieldRoles!==undefined&&isRecord(declared.fieldRoles)?declared.fieldRoles.relationEvidenceStatus:undefined;
  if(relationStatusRole!==undefined){
    const relationStatusField=nonEmptyString(relationStatusRole,'view.presentation.fieldRoles.relationEvidenceStatus');
    if(output.evidencePolicy.relationStatusField===undefined)output.evidencePolicy.relationStatusField=relationStatusField;
    else if(output.evidencePolicy.relationStatusField!==relationStatusField)throw Error('view.presentation declares conflicting relation evidence status fields');
  }
  output.typeLabels=declared.typeLabels===undefined?{}:parseTypeLabels(declared.typeLabels,'view.presentation.typeLabels');
  output.toneColors=declared.toneColors===undefined?{}:parseToneColors(declared.toneColors,'view.presentation.toneColors');
  // Connection expansions are a view-level declaration (docs/3d/06 §2.3). The nested
  // presentation.connectionExpansions spelling is accepted for early adopters and will be removed.
  const declaredExpansions=view?.connectionExpansions!==undefined?view.connectionExpansions:declared.connectionExpansions;
  output.connectionExpansions=parseConnectionExpansions(declaredExpansions);
  if(declared.organizationView!==undefined)output.organizationView=parseOrganizationView(declared.organizationView);
  return output;
}

interface SemanticProjectionLike {granularityField?:unknown;detailScopeField?:unknown;}

/**
 * Resolve the effective policy: view presentation > schema presentation > legacy renderer defaults.
 * `semanticProjection.granularityField/detailScopeField` remain projection policy and act as the
 * last configured fallback for the tier/scope field roles.
 */
export function resolvePresentation(schema:DomainSchema|undefined,view:ViewDefinition|undefined):PresentationConfig {
  const schemaParsed=parseSchemaPresentation(schema);
  const viewParsed=parseViewPresentation(view);
  const viewRoles=viewParsed.fieldRoles,schemaRoles=schemaParsed.fieldRoles;
  const semantic=(view?.semanticProjection??{}) as SemanticProjectionLike;
  const semanticTier=typeof semantic.granularityField==='string'&&semantic.granularityField?semantic.granularityField:undefined;
  const semanticScope=typeof semantic.detailScopeField==='string'&&semantic.detailScopeField?semantic.detailScopeField:undefined;
  const fieldRoles:FieldRoles={
    label:viewRoles.label??schemaRoles.label??DEFAULT_FIELD_ROLES.label,
    date:viewRoles.date??schemaRoles.date??DEFAULT_FIELD_ROLES.date,
    tier:viewRoles.tier??schemaRoles.tier??semanticTier??DEFAULT_FIELD_ROLES.tier,
    scope:viewRoles.scope!==undefined?viewRoles.scope:(schemaRoles.scope!==undefined?schemaRoles.scope:semanticScope??DEFAULT_FIELD_ROLES.scope),
    evidenceStatus:viewRoles.evidenceStatus??schemaRoles.evidenceStatus??DEFAULT_FIELD_ROLES.evidenceStatus,
    typeLabel:viewRoles.typeLabel!==undefined?viewRoles.typeLabel:(schemaRoles.typeLabel!==undefined?schemaRoles.typeLabel:DEFAULT_FIELD_ROLES.typeLabel),
  };
  const declaredEvidence=viewParsed.evidencePolicy;
  const evidencePolicy:EvidencePolicy={
    relationStatusField:declaredEvidence.relationStatusField??DEFAULT_RELATION_STATUS_FIELD,
    reviewWeightByStatus:{...DEFAULT_REVIEW_WEIGHT_BY_STATUS,...declaredEvidence.reviewWeightByStatus},
    defaultReviewWeight:declaredEvidence.defaultReviewWeight??DEFAULT_REVIEW_WEIGHT,
    dashedStatuses:declaredEvidence.dashedStatuses?[...declaredEvidence.dashedStatuses]:[...DEFAULT_DASHED_STATUSES],
    statusLabels:{...DEFAULT_STATUS_LABELS,...declaredEvidence.statusLabels},
  };
  return {
    version:viewParsed.version??1,
    fieldRoles,
    organizationView:viewParsed.organizationView,
    // Schema display declarations win for type labels; view entries fill the gaps.
    typeLabels:{...viewParsed.typeLabels,...schemaParsed.typeLabels},
    evidencePolicy,
    toneColors:{...viewParsed.toneColors},
    connectionExpansions:viewParsed.connectionExpansions.map(expansion=>({...expansion})),
  };
}

/** Convenience for kernel consumers that only have a view (for example spatial layout). */
export function presentationForView(view:ViewDefinition|undefined):PresentationConfig {
  return resolvePresentation(undefined,view);
}

/**
 * Reference validation for connection expansions: ids must exist, the base relation must connect
 * entry/exit, and the detail relation sequence must walk entry -> spine -> exit, covering every spine record.
 * Explicitly invalid expansions fail loudly; valid ones are returned unchanged.
 */
export function validateConnectionExpansions(expansions:readonly ConnectionExpansionConfig[],context:ExpansionValidationContext):ConnectionExpansionConfig[] {
  const relationsById=new Map(context.relations.map(relation=>[relation.id,relation]));
  const tierOf=(id:ID):string|undefined=>context.tiers?String(context.records.get(id)?.fields[context.tiers.granularityField]):undefined;
  for(const expansion of expansions){
    const where=`connection expansion ${expansion.id}`;
    const requireRecord=(id:ID,role:string)=>{
      if(!context.records.has(id))throw Error(`${where}: ${role} ${id} does not exist`);
    };
    requireRecord(expansion.entryRecordId,'entry record');
    requireRecord(expansion.exitRecordId,'exit record');
    for(const id of expansion.spineRecordIds)requireRecord(id,'spine record');
    const base=relationsById.get(expansion.baseRelationId);
    if(!base)throw Error(`${where}: base relation ${expansion.baseRelationId} does not exist`);
    const baseParticipants=new Set(Object.values(base.roles).flat());
    if(!baseParticipants.has(expansion.entryRecordId)||!baseParticipants.has(expansion.exitRecordId))
      throw Error(`${where}: base relation ${expansion.baseRelationId} does not connect ${expansion.entryRecordId} and ${expansion.exitRecordId}`);
    const path=[expansion.entryRecordId,...expansion.spineRecordIds,expansion.exitRecordId];
    for(const [index,relationId] of expansion.detailRelationIds.entries()){
      const relation=relationsById.get(relationId);
      if(!relation)throw Error(`${where}: detail relation ${relationId} does not exist`);
      const participants=new Set(Object.values(relation.roles).flat());
      const from=path[index]!,to=path[index+1]!;
      if(!participants.has(from)||!participants.has(to))
        throw Error(`${where}: detail relation ${relationId} does not connect ${from} and ${to}`);
    }
    if(context.tiers){
      const overview=new Set(context.tiers.overviewTiers),detail=new Set(context.tiers.detailTiers);
      if(!overview.has(String(tierOf(expansion.entryRecordId))))throw Error(`${where}: entry record ${expansion.entryRecordId} must be an overview-tier record`);
      if(!overview.has(String(tierOf(expansion.exitRecordId))))throw Error(`${where}: exit record ${expansion.exitRecordId} must be an overview-tier record`);
      for(const id of expansion.spineRecordIds)if(!detail.has(String(tierOf(id))))throw Error(`${where}: spine record ${id} must be a detail-tier record`);
    }
  }
  return [...expansions];
}

// ---------------- resolved-value helpers used by engine + frontend ----------------

export function resolveRecordLabel(record:RecordEntity|undefined,presentation:PresentationConfig):string {
  if(!record)return '';
  const field=presentation.fieldRoles.label;
  const raw=Object.hasOwn(record.fields,field)?record.fields[field]:undefined;
  if(raw===undefined||raw===null||raw==='')return record.id;
  return String(raw);
}

/** Numeric date hint; tolerates legacy string dates such as `1665-06` but never invents a date. */
export function resolveDateNumber(record:RecordEntity|undefined,presentation:PresentationConfig):number|undefined {
  if(!record)return undefined;
  const raw=record.fields[presentation.fieldRoles.date];
  if(typeof raw==='number')return Number.isFinite(raw)?raw:undefined;
  if(typeof raw==='string'){const match=/^(-?\d+)/.exec(raw.trim());return match?Number(match[1]):undefined;}
  return undefined;
}

/** Type display label: configured type map (schema labels first) then optional label field. */
export function resolveTypeLabel(record:Pick<RecordEntity,'typeId'|'fields'>|undefined,presentation:PresentationConfig):string|undefined {
  if(!record?.typeId)return undefined;
  const declared=presentation.typeLabels[record.typeId];
  if(declared)return declared;
  const field=presentation.fieldRoles.typeLabel;
  if(field){
    const raw=record.fields[field];
    if(typeof raw==='string'&&raw.trim())return raw.trim();
  }
  return undefined;
}

/**
 * Pre-contract type labels of the shipped historical corpora. This table preserves the legacy
 * renderer behaviour for old packs/views that have no `presentation` block yet; configured packs
 * must declare their labels in schema/view and never rely on it. Remove once every pack ships a
 * presentation block.
 */
export const LEGACY_TYPE_LABELS:Readonly<Record<string,string>>={
  'history.knowledge_topic':'知识主题',
  'history.knowledge_infrastructure':'知识基础设施',
  'history.instrument_technology':'仪器技术',
  'history.instrument':'仪器',
  'history.practice':'实践',
  'history.research_practice':'研究实践',
  'history.person':'人物',
  'history.document':'文献',
  'history.work':'著作',
  'history.event':'事件',
  'history.institution':'机构',
  'history.economic':'经济',
};

/** Configured label first, then the pre-contract table; callers may still fall back to a type-id tail. */
export function resolveTypeLabelWithLegacy(record:Pick<RecordEntity,'typeId'|'fields'>|undefined,presentation:PresentationConfig):string|undefined {
  const configured=resolveTypeLabel(record,presentation);
  if(configured)return configured;
  if(!record?.typeId)return undefined;
  return LEGACY_TYPE_LABELS[record.typeId];
}

export function resolveEvidenceStatus(record:RecordEntity|undefined,presentation:PresentationConfig):string|undefined {
  if(!record)return undefined;
  const raw=record.fields[presentation.fieldRoles.evidenceStatus];
  if(raw===undefined||raw===null||raw==='')return undefined;
  return String(raw);
}

export function resolveEvidenceStatusLabel(record:RecordEntity|undefined,presentation:PresentationConfig):string|undefined {
  const status=resolveEvidenceStatus(record,presentation);
  if(!status)return undefined;
  return presentation.evidencePolicy.statusLabels[status];
}

export function resolveReviewWeight(record:RecordEntity|undefined,presentation:PresentationConfig):number {
  const status=resolveEvidenceStatus(record,presentation);
  if(!status)return presentation.evidencePolicy.defaultReviewWeight;
  return presentation.evidencePolicy.reviewWeightByStatus[status]??presentation.evidencePolicy.defaultReviewWeight;
}

export function resolveRelationStatus(relation:RelationEntity|undefined,presentation:PresentationConfig):string {
  const raw=relation?.fields[presentation.evidencePolicy.relationStatusField];
  return raw===undefined||raw===null||raw===''?'preferred':String(raw);
}

export function isDashedRelationStatus(relation:RelationEntity|undefined,presentation:PresentationConfig):boolean {
  return presentation.evidencePolicy.dashedStatuses.includes(resolveRelationStatus(relation,presentation));
}

/** Config-drift diagnostics: declared field roles / type labels that the schema does not define. */
export function describePresentationIssues(schema:DomainSchema|undefined,presentation:PresentationConfig):string[] {
  if(!schema)return [];
  const declaredFields=new Set<string>();
  for(const type of schema.recordTypes)for(const field of type.fields??[])declaredFields.add(field.id);
  const issues:string[]=[];
  for(const role of ['label','date','tier','scope','evidenceStatus','typeLabel'] as const){
    const field=presentation.fieldRoles[role];
    if(field&&!declaredFields.has(field))issues.push(`presentation.fieldRoles.${role} references undeclared field ${field}`);
  }
  const typeIds=new Set(schema.recordTypes.map(type=>type.id));
  for(const typeId of Object.keys(presentation.typeLabels))if(!typeIds.has(typeId))issues.push(`presentation.typeLabels references unknown record type ${typeId}`);
  return issues;
}

/**
 * Merge fresh pack policy into a cached workspace view without discarding cached values:
 * missing top-level / nested fields are added, existing cached values win. Used by the web
 * workspace to upgrade old IndexedDB sessions to the new presentation block.
 */
export function mergePresentationPolicy(cached:unknown,fresh:unknown):{value:unknown;changed:boolean} {
  if(fresh===undefined)return {value:cached,changed:false};
  if(cached===undefined)return {value:structuredClone(fresh),changed:true};
  if(!isRecord(cached)||!isRecord(fresh)){
    const changed=JSON.stringify(cached)!==JSON.stringify(fresh);
    return {value:changed?structuredClone(fresh):cached,changed};
  }
  const merged:Record<string,unknown>={...fresh,...cached};
  for(const key of ['fieldRoles','evidencePolicy','toneColors','typeLabels','organizationView']){
    const freshValue=fresh[key],cachedValue=cached[key];
    if(isRecord(freshValue)||isRecord(cachedValue))merged[key]={...(isRecord(freshValue)?freshValue:{}),...(isRecord(cachedValue)?cachedValue:{})};
  }
  if(cached.connectionExpansions===undefined&&fresh.connectionExpansions!==undefined)merged.connectionExpansions=structuredClone(fresh.connectionExpansions);
  const changed=JSON.stringify(merged)!==JSON.stringify(cached);
  return {value:merged,changed};
}
